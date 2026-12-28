/**
 * Syncs the active TOC entry, the tab's tocPath (the breadcrumb), and commentary
 * auto-select to the book's scroll position.
 *
 * Reader scrolls sync immediately. Programmatic jumps (TOC click, search match,
 * restore) sync where they come to rest: the lines scroller's moveend.
 *
 * The auto-selected commentary (not the line highlight) loads once per scroll:
 * where a reader scroll stops (the lines scroller's moveend) or where a jump settles.
 *
 * Each commentary panel picks how it follows the scroll (its toolbar's sync menu):
 *
 *   'line'    - the commentary follows the top line. TOC lines are skipped while the
 *               reader scrolls (the next non-TOC line is used).
 *   'section' - the commentary stays on the TOC section the top line is in, and moves
 *               to the next (or previous) entry only when the text crosses into it.
 *               Lines above the first TOC entry have no section: the line itself.
 *   'off'     - only the reader's own clicks move it.
 *
 * What follows is a CommentarySyncFollower: the book's own line (its highlight and the
 * commentary load the panels share, in the mode of the first open panel), and every
 * panel that keeps a line of its own because its mode differs (useCommentaryPanelSource).
 */
import { onScopeDispose, ref, watch } from 'vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import type { Ref } from 'vue'
import type { LinesTable } from './lines/linesTable'
import type { TocEntry } from '@/webview-host/queries.types'

export type CommentarySyncMode = 'line' | 'section' | 'off'

/** One line that follows the scroll: the book's own, or a panel's own (see the header). */
export interface CommentarySyncFollower {
  mode: () => CommentarySyncMode
  /** What the commentary loads for: set where the scroll stops. */
  commentaryLineId: Ref<number | null>
  /**
   * The line whose commentary is owed, once the reader's scroll stops. Loading on every
   * scroll step reloaded the panel ~30 times for 30 wheel steps; the reader only reads
   * the commentary where the scroll comes to rest.
   */
  pending: number | null
  /** The TOC level being followed, and the entry line the commentary landed on at that level. */
  followedLevel: { lineId: number; level: number } | null
}

/** Every follower of one book view, and the scroll sync's hooks into them. */
export interface CommentarySyncRegistry {
  followers: Set<CommentarySyncFollower>
  /** The last line the scroll sync loaded for the book's own follower (not the reader's choice). */
  lastLiveCommit: number | null
  /** The panels on a line of their own: each takes the book's line when the reader picks it. */
  readerPicks: Set<() => void>
  /** Moves a follower to the current place at once (a mode was just chosen). Set by the scroll sync. */
  resync: (follower: CommentarySyncFollower) => void
  /** The lines the view's opening landing put the followers on (not the reader's move). */
  openingLineIds: Set<number>
}

export function createCommentarySyncRegistry(): CommentarySyncRegistry {
  return { followers: new Set(), lastLiveCommit: null, readerPicks: new Set(), resync: () => {}, openingLineIds: new Set() }
}

/**
 * A follower over these two lines, registered for as long as the calling scope lives.
 * The reader's own selection (any change of commentaryLineId the scroll sync did not
 * make) wins over an owed load and sets the level to follow from scratch.
 */
export function createCommentarySyncFollower(
  registry: CommentarySyncRegistry,
  mode: () => CommentarySyncMode,
  commentaryLineId: Ref<number | null>,
): CommentarySyncFollower {
  // The sync moves only what the commentary shows; the reader's selected line is never touched.
  const follower: CommentarySyncFollower = { mode, commentaryLineId, pending: null, followedLevel: null }
  // Sync flush: the next scroll step must already see the cancelled value. Our own
  // commit clears `pending` BEFORE it assigns, so it never cancels itself.
  watch(commentaryLineId, (id) => {
    if (follower.pending != null && id !== follower.pending) follower.pending = null
    if (follower.followedLevel != null && id !== follower.followedLevel.lineId) follower.followedLevel = null
  }, { flush: 'sync' })
  watch(mode, (value) => {
    if (value === 'off') follower.pending = null
  })
  registry.followers.add(follower)
  onScopeDispose(() => {
    follower.pending = null
    registry.followers.delete(follower)
  })
  return follower
}

export function useBookViewScrollSync(
  lines: () => LinesTable,
  activeTocEntryId: Ref<number | undefined>,
  activeAltTocEntryId: Ref<number | undefined>,
  sync: CommentarySyncRegistry,
  /** The book's own follower: its commit is not a reader's choice (lastLiveCommit). */
  liveFollower: CommentarySyncFollower,
  getActiveTocEntry: (lineIndex: number) => TocEntry | null,
  getTocEntryById: (id: number) => TocEntry | null,
  getActiveAltTocEntry: (lineIndex: number) => TocEntry | null,
  getTocPath: (entry: TocEntry) => string,
  /**
   * Fresh read of which line is at the top of the book view RIGHT NOW, straight
   * from the scroller — null while it has no rendered rows. The settle pass below
   * reads it rather than the indices recorded from the last event, so it syncs
   * where the jump came to rest (see readCurrentPosition in useBookViewLinesScroll).
   */
  readLivePosition: () => { lineIndex: number; fullLineIndex: number } | null,
  tocEntries: () => TocEntry[],
) {
  const paneNavigation = usePaneNavigation()

  const currentScrollLineIndex = ref(0)
  const currentFullLineIndex = ref(0)

  function commitPending(follower: CommentarySyncFollower) {
    const lineId = follower.pending
    follower.pending = null
    if (lineId == null || follower.mode() === 'off') return
    if (follower === liveFollower) sync.lastLiveCommit = lineId
    follower.commentaryLineId.value = lineId
  }

  /**
   * The lines scroller stopped moving (its moveend). A jump syncs where it came to
   * rest, read fresh from the scroller; a reader scroll has synced as it went, and
   * auto-select now loads the commentary where they stopped.
   */
  function onLinesMoveEnd() {
    const isOpeningLanding = isOpening
    isOpening = false
    if (isJumpPending) {
      isSettled = true
      isJumpPending = false
      const live = readLivePosition()
      if (live) applyPositionSync(live.lineIndex, live.fullLineIndex, false)
    }
    for (const follower of sync.followers) {
      commitPending(follower)
      if (isOpeningLanding && follower.mode() !== 'off' && follower.commentaryLineId.value != null) sync.openingLineIds.add(follower.commentaryLineId.value)
    }
  }

  /**
   * Bumped every time the READER moves the view (not when the app jumps it).
   * The search panel watches this to re-anchor Enter/Shift+Enter to wherever the
   * reader has scrolled to — see useBookViewSearchPanel.
   */
  const userScrollTick = ref(0)

  /** Until the view's first landing (its opening) ends, or the reader moves first. */
  let isOpening = true
  /** A programmatic jump moved the view and its resting place is not synced yet. */
  let isJumpPending = false
  /**
   * A jump came to rest, or the reader moved the view: its live position is a real place. Not set
   * by an opening that scrolled nothing, nor by the Pages view's jumps (no moveend: it reports the
   * first line of the page, which can be in the section before the target's).
   */
  let isSettled = false

  /**
   * A position-derived sync must never move the highlight BETWEEN entries that
   * start on the same line — a parent header and its first child often do (a
   * parasha and its first daf, say), and the position alone cannot tell them
   * apart: getActiveTocEntry always resolves to the last of them. Overwriting
   * here would flip every click on such a parent to its child once the jump rests. When
   * the reader's current entry shares the derived entry's line, their choice
   * stands.
   */
  function derivedEntrySupersedesActive(derived: TocEntry): boolean {
    if (activeTocEntryId.value == null) return true
    const active = getTocEntryById(activeTocEntryId.value)
    return !(active && active.lineIndex != null && active.lineIndex === derived.lineIndex)
  }

  /**
   * The entry whose section holds `lineIndex`, at the level a follower follows: the
   * last entry at that level or higher that starts at or before it. Null above every
   * such entry (then the plain-line behaviour applies).
   *
   * The level is the level of the TOC line the follower is anchored on (a TOC line the
   * reader picked, or one an earlier step landed on), and it is kept while the
   * commentary moves along: crossing into a higher-level heading (a chapter, while
   * following sections) lands on that heading, but the next step follows sections
   * again (followedLevel). A follower anchored on a plain line follows the deepest
   * entry the line is in.
   */
  function sectionAt(follower: CommentarySyncFollower, lineIndex: number): { entry: TocEntry; level: number } | null {
    const anchorId = follower.pending ?? follower.commentaryLineId.value
    const entries = tocEntries()
    const anchor = anchorId == null ? undefined : entries.find((e) => e.lineId === anchorId)
    const level = anchor
      ? (follower.followedLevel?.lineId === anchorId ? follower.followedLevel.level : anchor.level)
      : getActiveTocEntry(lineIndex)?.level
    if (level == null) return null
    let found: TocEntry | null = null
    for (const e of entries) {
      if (e.lineIndex == null || e.lineIndex > lineIndex) continue
      if (e.level <= level) found = e
    }
    return found ? { entry: found, level } : null
  }

  // The ids of the lines that are TOC entries, rebuilt only when the TOC changes.
  let tocLineIdsFor: TocEntry[] | null = null
  let tocLineIdSet = new Set<number>()
  function tocLineIds(): Set<number> {
    const entries = tocEntries()
    if (entries !== tocLineIdsFor) {
      tocLineIdsFor = entries
      tocLineIdSet = new Set(entries.flatMap((e) => (e.lineId != null ? [e.lineId] : [])))
    }
    return tocLineIdSet
  }

  /** The line a follower in this mode moves to for the top line `lineIndex`; null when none. */
  function targetFor(follower: CommentarySyncFollower, lineIndex: number, fullLineIndex: number, isUserScroll: boolean): number | null {
    if (follower.mode() === 'section') {
      // The commentary stays on the section until the text crosses into another entry,
      // then moves to THAT entry - never to a single line.
      const section = sectionAt(follower, lineIndex)
      const lineId = section?.entry.lineId
      if (section && lineId != null) {
        follower.followedLevel = { lineId, level: section.level }
        return lineId
      }
      // Above the first heading there is no section: the line itself.
    }
    // By line: while the READER scrolls, a TOC line is skipped - passing over a heading
    // must not load its whole section. A jump that comes to rest ON a TOC line (a click
    // in the TOC panel) is the opposite: the reader chose that entry.
    const headingIds = tocLineIds()
    let line = lines().at(fullLineIndex)
    for (let i = fullLineIndex + 1; line && isUserScroll && headingIds.has(line.id) && i < lines().length; i++) {
      line = lines().at(i)
    }
    if (!line || line.content === null || (isUserScroll && headingIds.has(line.id))) return null
    return line.id
  }

  /** Sync everything that tracks the reading position to this line index. */
  function applyPositionSync(lineIndex: number, fullLineIndex: number, isUserScroll: boolean) {
    const entry = getActiveTocEntry(lineIndex)
    if (entry && entry.id !== activeTocEntryId.value && derivedEntrySupersedesActive(entry)) {
      activeTocEntryId.value = entry.id
      paneNavigation.updateActiveTab({ tocPath: getTocPath(entry) })
    } else if (!entry && activeTocEntryId.value != null) {
      // Above the first heading (Home on a book with an intro): no entry covers
      // this line, so the old highlight must go rather than linger.
      activeTocEntryId.value = undefined
      paneNavigation.updateActiveTab({ tocPath: undefined })
    }

    // The alt tree tracks the reader independently — it has its own entries, so
    // the main entry's id means nothing to it. The breadcrumb stays on the main TOC.
    const altEntry = getActiveAltTocEntry(lineIndex)
    if (altEntry?.id !== activeAltTocEntryId.value) {
      activeAltTocEntryId.value = altEntry?.id
    }

    for (const follower of sync.followers) {
      if (follower.mode() === 'off') continue
      const lineId = targetFor(follower, lineIndex, fullLineIndex, isUserScroll)
      if (lineId == null) continue
      follower.pending = lineId
      // A reader scroll loads where it stops (onLinesMoveEnd); a programmatic
      // jump reaches here only once it has settled, so it IS the stop.
      if (!isUserScroll) commitPending(follower)
    }
  }

  /** A follower's mode was just chosen: it moves to the place the view is at now, without waiting for a scroll. */
  sync.resync = (follower) => {
    if (follower.mode() === 'off') return
    const live = readLivePosition()
    if (!live) return
    follower.pending = null
    follower.followedLevel = null
    const lineId = targetFor(follower, live.lineIndex, live.fullLineIndex, true)
    if (lineId == null) return
    follower.pending = lineId
    commitPending(follower)
  }

  function onLinesScrolled(lineIndex: number, fullLineIndex: number, isUserScroll = false) {
    currentScrollLineIndex.value = lineIndex
    currentFullLineIndex.value = fullLineIndex

    // A reader scroll is a real position the moment it happens — sync now, and
    // drop any pending programmatic settle so a stale jump position cannot land
    // on top of where the reader just moved.
    if (isUserScroll) {
      userScrollTick.value++
      isOpening = false
      isSettled = true
      isJumpPending = false
      applyPositionSync(lineIndex, fullLineIndex, true)
      return
    }

    // A programmatic jump is only a real position where it comes to rest (a landing,
    // then perhaps the nudge that brings a search mark into view): synced at the
    // scroller's moveend, so the TOC never flicks through an intermediate place.
    isJumpPending = true
  }

  /**
   * The book's opening place, synced once its TOC is there. The TOC and the text load side
   * by side: a landing that ends first finds no entries, and opening at the top scrolls
   * nothing, so no scroll event can be relied on for the first breadcrumb.
   *
   * `openingLineIndex` is undefined until the opening line is known. Runs in the view's
   * setup, so it goes with the view.
   */
  function syncOpeningPlace(openingLineIndex: () => number | undefined) {
    let isDone = false
    watch(
      () => (tocEntries().length > 0 ? openingLineIndex() : undefined),
      (lineIndex) => {
        if (isDone || lineIndex == null) return
        isDone = true
        syncTocPathFrom(lineIndex)
      },
      { immediate: true },
    )
  }

  /**
   * Once the view has settled, where it is NOW decides: the reader may have moved on while
   * the TOC loaded. Before that the opening line does, and the landing's own moveend
   * corrects it (the Pages view has none: the opening line stands). A read at the opening row or the one after it is taken early too: the
   * saved index is the first row with ANY pixel showing, while the live read skips a top
   * sliver, whose entry can be the previous section (the other amud).
   */
  function syncTocPathFrom(openingLineIndex: number) {
    const live = readLivePosition()
    const useLive = live != null
      && (isSettled || (live.lineIndex >= openingLineIndex && live.lineIndex <= openingLineIndex + 1))
    const lineIndex = useLive ? live.lineIndex : openingLineIndex
    const entry = getActiveTocEntry(lineIndex)
    // A TOC entry the book was opened at stays, though a child starts on the same line.
    if (entry && derivedEntrySupersedesActive(entry)) {
      activeTocEntryId.value = entry.id
      paneNavigation.updateActiveTab({ tocPath: getTocPath(entry) })
    }
    activeAltTocEntryId.value = getActiveAltTocEntry(lineIndex)?.id
  }

  /**
   * The reader selected a line themselves (a click in the text): the level to follow
   * starts from scratch, even when the commentary already sits on that very line and
   * nothing in the followers' watchers fires.
   */
  function forgetFollowedLevel() {
    for (const follower of sync.followers) follower.followedLevel = null
  }

  /**
   * The reader chose a TOC entry in the TOC panel. That click only scrolls — it never
   * selects a line — so the choice is recorded here as the owed anchor: the jump that
   * follows reads it, takes the entry's own level, and lands on its section.
   */
  function onTocEntryChosen(lineId: number | null) {
    isOpening = false
    for (const follower of sync.followers) {
      follower.followedLevel = null
      if (lineId != null && follower.mode() !== 'off') follower.pending = lineId
    }
  }

  // The owed loads must not outlive the view: firing after teardown sets a line and
  // starts a commentary fetch for a panel that no longer exists.
  onScopeDispose(() => {
    for (const follower of sync.followers) follower.pending = null
  })

  return {
    forgetFollowedLevel,
    onTocEntryChosen,
    currentScrollLineIndex,
    currentFullLineIndex,
    userScrollTick,
    onLinesScrolled,
    onLinesMoveEnd,
    syncOpeningPlace,
  }
}
