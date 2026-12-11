/**
 * Where ONE commentary panel gets its line and its commentary from.
 *
 * Normally that is the book: the line the reader picked there (and that the scroll
 * moves, in the mode of the first open panel), with the one commentary load every
 * such panel shares (`live`). A panel keeps an anchor of its OWN, with its own load, when
 *
 *   - its sync mode differs from the book's (useCommentarySyncMode): it still takes
 *     every line the reader picks, but the scroll moves it in its own mode;
 *   - it was told to stop following the book (a detached panel's toolbar button): it
 *     stays on the line it was on, and only its own section buttons move it.
 *
 * Everything a panel reads about "its line" comes through here, so nothing else
 * has to know which of the two it is on. `generation` changes on every switch:
 * the panel's view is keyed on it, because the list it shows is a different one.
 */
import type { CommentaryUserAnnotations } from './commentaryUserAnnotations'
import { computed, effectScope, onScopeDispose, ref, shallowRef, watch, type EffectScope, type Ref } from 'vue'
import { useCommentary, type CommentaryGroup } from './useCommentary'
import type { CommentarySlot } from '../bookViewTypes'
import { createCommentarySyncFollower, type CommentarySyncFollower, type CommentarySyncMode, type CommentarySyncRegistry } from '../useBookViewScrollSync'
import { logged } from '@/utils/errorLog'
import type { TocEntry } from '@/webview-host/queries.types'
import type { BookTocTitles } from '@/webview-host/seforimApi'

type SectionRange = { fromIndex: number; toIndex: number }

/** The book's own line and the commentary load shared by every panel that follows it. */
export interface LiveCommentarySource {
  groups: Ref<CommentaryGroup[]>
  loading: Ref<boolean>
  loadError: Ref<boolean>
  selectedLineId: Ref<number | null>
  commentaryLineId: Ref<number | null>
  /** The lines the commentary covers when a whole section or a range is picked. */
  sectionLineIds: () => number[] | null
  sectionRange: () => SectionRange | null
  ensureLineContents: (lineIds: number[], growFirst?: number[], growThen?: number[]) => Promise<void>
  trimLineContents: (panel: CommentarySlot, keep: ((lineId: number) => boolean) | null) => void
  /** Where every commentary source of this book view keeps the user's notes and highlights. */
  userAnnotations: CommentaryUserAnnotations
  /** The scroll sync's followers: a panel's own anchor joins them while it follows the book. */
  sync: CommentarySyncRegistry
  /** The mode the book's own line follows the scroll in (the first open panel's). */
  liveSyncMode: () => CommentarySyncMode
  /** The section a TOC heading line opens; null for any other line. */
  headingSectionRange: (lineId: number | null) => SectionRange | null
  /** A range's line ids, null until all of them are loaded (ensureLineIds fetches them). */
  sectionLineIdsIn: (range: SectionRange | null) => number[] | null
  ensureLineIds: (start: number, end: number) => Promise<void>
  /** The book's TOC (in the service): a panel's TOC tree loads the commentary of one section. */
  toc: CommentaryPanelToc
  /** Selects a TOC entry's line in the book, as a click on it would (no scroll). */
  selectTocEntryLine: (entry: TocEntry) => void
}

/** What a panel's TOC tab needs of the book's TOC; the rows come from the service by window. */
export interface CommentaryPanelToc {
  hasToc: () => boolean
  titles: () => BookTocTitles | undefined
  entryByLineId: (lineId: number) => Promise<TocEntry | null>
}

/** A panel's own line, held while it does not share the book's. */
export interface OwnCommentaryAnchor {
  selectedLineId: Ref<number | null>
  commentaryLineId: Ref<number | null>
  /** Back to a single line: the anchor moved off the section or range it was taken on. */
  clearSection: () => void
}

interface OwnSource extends OwnCommentaryAnchor {
  scope: EffectScope
  data: ReturnType<typeof useCommentary>
  follower: CommentarySyncFollower
}

export function useCommentaryPanelSource(
  slot: CommentarySlot,
  bookId: number | undefined,
  live: LiveCommentarySource,
  followsBook: Ref<boolean>,
  syncMode: Ref<CommentarySyncMode>,
  /** A closed panel needs no line of its own: nothing would show it. */
  visible: Ref<boolean>,
) {
  const own = shallowRef<OwnSource | null>(null)
  /**
   * The heading line of a TOC section picked in this panel's TOC tree: the panel shows that
   * section's commentary on a line of its own, and the scroll does not move it, until the
   * reader picks a line in the book or changes the panel's sync.
   */
  const tocPickLineId = ref<number | null>(null)
  const generation = ref(0)

  function createOwnSource(): OwnSource {
    // Its own scope: it lives until the panel shares the book's line again, not as long
    // as whatever happened to be running when it was created.
    const scope = effectScope(true)
    return scope.run(() => {
      const selectedLineId = ref(live.selectedLineId.value)
      const commentaryLineId = ref(live.commentaryLineId.value)
      // The book's section or shift-click range, taken with the line. It stays while the
      // anchor is still on that line; once the anchor moves on its own, the section is
      // the one its heading line opens (if it is one).
      const taken = shallowRef<{ lineId: number | null; range: SectionRange | null; ids: number[] | null } | null>(null)
      function take() {
        taken.value = { lineId: live.commentaryLineId.value, range: live.sectionRange(), ids: live.sectionLineIds() }
      }
      take()
      // The book's section ids arrive after its line: keep them while on that line.
      watch([live.sectionRange, live.sectionLineIds], () => {
        if (taken.value && taken.value.lineId === commentaryLineId.value && live.commentaryLineId.value === commentaryLineId.value) take()
      })
      function clearSection() {
        taken.value = null
      }
      const isTaken = () => taken.value != null && taken.value.lineId === commentaryLineId.value
      const headingRange = computed(() => (isTaken() ? null : live.headingSectionRange(commentaryLineId.value)))
      watch(headingRange, (range) => {
        if (range && !live.sectionLineIdsIn(range)) {
          void live.ensureLineIds(range.fromIndex, range.toIndex).catch(logged('useCommentaryPanelSource: ensureLineIds'))
        }
      }, { immediate: true })
      const data = useCommentary(
        () => commentaryLineId.value,
        () => (isTaken() ? taken.value!.ids : live.sectionLineIdsIn(headingRange.value)),
        () => bookId,
        () => (isTaken() ? taken.value!.range : headingRange.value),
        live.userAnnotations,
      )

      // Still following the book: every line the reader picks there comes here too (not
      // the book's scroll-sync loads - this panel follows the scroll in its own mode).
      function takeBookLine() {
        selectedLineId.value = live.selectedLineId.value
        commentaryLineId.value = live.commentaryLineId.value
        take()
        // Last: it may release this source (back to the book's line, which is the same now).
        tocPickLineId.value = null
      }
      watch(live.commentaryLineId, (id) => {
        if (!followsBook.value || id === live.sync.lastLiveCommit) return
        takeBookLine()
      })
      // The reader clicked the very line the scroll sync had loaded (no value changed).
      const onReaderPick = () => { if (followsBook.value) takeBookLine() }
      live.sync.readerPicks.add(onReaderPick)
      onScopeDispose(() => live.sync.readerPicks.delete(onReaderPick))
      const follower = createCommentarySyncFollower(
        live.sync,
        () => (followsBook.value && tocPickLineId.value == null ? syncMode.value : 'off'),
        commentaryLineId,
      )
      return { scope, selectedLineId, commentaryLineId, clearSection, data, follower }
    })!
  }

  function releaseOwnSource() {
    own.value?.scope.stop()
    own.value = null
  }

  // A panel that does not follow the book keeps its line while it is closed too; one
  // in another mode needs a line of its own only while it shows.
  const needsOwn = computed(() => !followsBook.value || tocPickLineId.value != null || (visible.value && syncMode.value !== live.liveSyncMode()))

  function switchSource(needs: boolean) {
    if (needs === (own.value != null)) return
    // The text this panel held in the source it is leaving is no longer needed there.
    trimLineContents(slot, null)
    if (needs) {
      own.value = createOwnSource()
    } else {
      releaseOwnSource()
    }
    generation.value++
  }

  /**
   * Called once every panel of the book view exists (the book's mode reads them all).
   * Sync flush: the panel's view is re-keyed in the same tick the source changes, so it
   * never renders one source's rows against the other's place.
   */
  function start() {
    switchSource(needsOwn.value)
    // No resync here: a panel that opens (or a mode of another panel) takes the book's
    // line as it is - a restored or clicked line is never overwritten. A mode chosen for
    // this panel moves it (the watcher below).
    watch(needsOwn, (needs) => switchSource(needs), { flush: 'sync' })
    // A panel already on its own line whose mode changes, or that follows the book
    // again, moves to the current place at once.
    // A TOC section picked in the panel gives way to the sync, too.
    watch([syncMode, followsBook], () => {
      tocPickLineId.value = null
      if (own.value && followsBook.value) live.sync.resync(own.value.follower)
    })
  }

  /**
   * Show the commentary of the TOC section this entry heads. A panel that follows the book
   * selects that line in the book (every following panel goes with it; the lines view does
   * not scroll); one that does not keeps it to itself, on a line of its own.
   */
  function loadTocEntry(entry: TocEntry) {
    if (entry.lineId == null) return
    if (followsBook.value) {
      tocPickLineId.value = null
      live.selectTocEntryLine(entry)
      return
    }
    tocPickLineId.value = entry.lineId
    const anchor = own.value // created at once: the needsOwn watcher runs on 'sync' flush
    if (!anchor) return
    anchor.clearSection()
    anchor.selectedLineId.value = entry.lineId
    anchor.commentaryLineId.value = entry.lineId
  }

  onScopeDispose(releaseOwnSource)

  function ensureLineContents(lineIds: number[], growFirst?: number[], growThen?: number[]): Promise<void> {
    return (own.value?.data ?? live).ensureLineContents(lineIds, growFirst, growThen)
  }

  function trimLineContents(panel: CommentarySlot, keep: ((lineId: number) => boolean) | null): void {
    ;(own.value?.data ?? live).trimLineContents(panel, keep)
  }

  return {
    groups: computed(() => (own.value ? own.value.data.groups.value : live.groups.value)),
    loading: computed(() => (own.value ? own.value.data.loading.value : live.loading.value)),
    loadError: computed(() => (own.value ? own.value.data.loadError.value : live.loadError.value)),
    selectedLineId: computed(() => (own.value ? own.value.selectedLineId.value : live.selectedLineId.value)),
    commentaryLineId: computed(() => (own.value ? own.value.commentaryLineId.value : live.commentaryLineId.value)),
    ensureLineContents,
    trimLineContents,
    /** The panel's own anchor while it does not share the book's line, else null. */
    ownAnchor: computed<OwnCommentaryAnchor | null>(() => own.value),
    generation,
    start,
    loadTocEntry,
    bookId,
    toc: live.toc,
    /** The TOC entry's heading line picked in this panel, while it shows that section. */
    tocPickLineId,
  }
}

export type CommentaryPanelSource = ReturnType<typeof useCommentaryPanelSource>
