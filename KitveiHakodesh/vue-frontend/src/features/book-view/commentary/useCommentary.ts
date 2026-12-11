import { computed, nextTick, onScopeDispose, ref, shallowReactive, shallowRef, watch } from 'vue'
import { getCommentaryFilterGroups, getCommentaryLineContents, getCommentaryList } from '@/webview-host/seforimApi'
import type { CommentaryUserAnnotations } from './commentaryUserAnnotations'
import type { BookLineRange, BookProtection } from '@/webview-host/queries.types'
import { isCommentaryItemVisible } from '../bookViewTypes'
import type { CommentaryVisibilityItem } from '../bookViewTypes'
import { isCommentaryBookUnchecked } from './uncheckedCommentaryBooks'
import {
  getPrimaryConnectionType,
  isStaticFilterConnectionType,
} from './commentaryConnectionTypes'
import { logged } from '@/utils/errorLog'

export interface CommentaryLine {
  lineId: number
  lineIndex: number
  content: string
}

export interface CommentaryGroup {
  bookId: number
  bookTitle: string
  path: string
  connectionTypes: string[]
  lines: CommentaryLine[]
  category?: string
  sectionLabel?: string
  subSectionLabel?: string
  /** The chapter path beside the title in the group's header, resolved by Core with the list. */
  tocPath?: string
  /** The publisher's limits on the book (the multi-book copy check reads them); null = none. */
  protection?: BookProtection | null
}

/**
 * Identity of a group within a load. A single book yields one group per
 * connection type / category (SOURCE, TARGUM, COMMENTARY·ראשונים …), each with
 * its own line subset — so bookId alone does NOT identify a group, and anything
 * keyed by it silently collapses those groups together.
 */
export function commentaryGroupKey(group: {
  bookId: number
  sectionLabel?: string
  subSectionLabel?: string
}): string {
  return `${group.bookId}::${group.sectionLabel ?? ''}::${group.subSectionLabel ?? ''}`
}

export {
  STATIC_FILTER_CONNECTION_TYPES,
  SECTION_LABEL_TO_CONNECTION_TYPE,
} from './commentaryConnectionTypes'

/** Tree node used by buildCommentaryTree — sections hold child nodes, books are leaves. */
export interface CommentaryTreeNode {
  label: string
  bookId?: number
  firstLineIndex?: number
  children: CommentaryTreeNode[]
}

export function buildCommentaryTree(groups: CommentaryGroup[]): CommentaryTreeNode[] {
  const root: CommentaryTreeNode[] = []
  let currentSection: CommentaryTreeNode | null = null
  let currentSubSection: CommentaryTreeNode | null = null

  for (const group of groups) {
    const sectionLabel = group.sectionLabel ?? group.bookTitle
    const subLabel = group.subSectionLabel ?? null

    if (!currentSection || currentSection.label !== sectionLabel) {
      currentSection = { label: sectionLabel, children: [] }
      currentSubSection = null
      root.push(currentSection)
    }

    const effectiveSubLabel = subLabel && subLabel !== sectionLabel ? subLabel : null

    if (effectiveSubLabel) {
      if (!currentSubSection || currentSubSection.label !== effectiveSubLabel) {
        currentSubSection = { label: effectiveSubLabel, children: [] }
        currentSection.children.push(currentSubSection)
      }
      currentSubSection.children.push({
        label: group.bookTitle,
        bookId: group.bookId,
        firstLineIndex: group.lines[0]?.lineIndex,
        children: [],
      })
    } else {
      currentSubSection = null
      currentSection.children.push({
        label: group.bookTitle,
        bookId: group.bookId,
        firstLineIndex: group.lines[0]?.lineIndex,
        children: [],
      })
    }
  }

  return root
}

const NO_TEXT_PLACEHOLDER_CONTENT = 'אין טקסט לשורה זו'

/**
 * Loads the commentary of the current line. ONE instance per book view, shared by
 * both commentary panels: with a single anchor line the two panels would issue
 * byte-identical queries, and commentary is the app's heaviest payload.
 *
 * Everything that differs per panel - pin, filter, scroll, search - is layered on
 * top of `groups` by `useGroupsForDisplay` / `filterVisibleGroups` below.
 */
export function useCommentary(
  selectedLineId: () => number | null,
  selectedLineIds: () => number[] | null = () => null,
  sourceBookId: () => number | undefined = () => undefined,
  /** selectedLineIds as an index range of sourceBookId, when they are exactly one. */
  selectedLineRange: () => { fromIndex: number; toIndex: number } | null = () => null,
  /** Where the user's notes and highlights of the fetched lines go (shared by the book view's
   *  commentary sources); held while this instance holds the lines' text. */
  userAnnotations: CommentaryUserAnnotations | null = null,
) {
  // This instance, as a holder in the shared user-annotations store.
  const holder = {}
  // Shallow: a load REPLACES the array, it is never edited in place, and deep
  // reactivity over a whole-book range (~50k line objects) only cost proxies and
  // tracking in every computed that walks it. The one in-place change - a line's text
  // arriving or being released - is reactive through the line object itself
  // (shallowReactive, see load()).
  const groups = shallowRef<CommentaryGroup[]>([])
  const staticFilterGroups = shallowRef<CommentaryGroup[]>([])
  const staticFilterGroupsLoaded = ref(false)
  const loading = ref(false)
  // Set when load() fails (DB/bridge error, e.g. a seforim DB missing the links
  // tables) — the panel shows an error message instead of a silent empty state.
  const loadError = ref(false)
  let staticFilterLoadToken = 0

  const filterGroups = computed(() => {
    if (!staticFilterGroupsLoaded.value) return groups.value
    const staticBookIds = new Set(staticFilterGroups.value.map((group) => group.bookId))
    return [
      ...staticFilterGroups.value,
      ...groups.value.filter((group) => {
        const primaryType = getPrimaryConnectionType(group.connectionTypes)
        // A static-type live group is normally a duplicate of its static entry. Not
        // always: a commentary the catalogue shelves under this book but whose links
        // are stored the other way round (Pilpula Charifta on the Rosh) is only found
        // per line, so it joins the list the first time a linked line is selected.
        return !isStaticFilterConnectionType(primaryType) || !staticBookIds.has(group.bookId)
      }),
    ]
  })

  let loadedForLineId: number | null = null
  /**
   * The newest load: only its answer is installed. Two loads can be for the SAME line - the
   * line alone, then its section once the section's range is known - and the first one's
   * answer can come back after the second has started; installing it ended the loading
   * phase early, so the section's list then arrived as an in-place change of the list.
   */
  let loadToken = 0
  // Signature of the exact line-ID set the current groups were loaded for. Lets the
  // fallback watcher below detect when the effective query changes (e.g. ctrl-click
  // extends the manual selection while commentaryLineId — the anchor — stays put).
  let loadedIdsSignature: string | null = null

  /** What the current selection loads: its range when it is one, else its ids. */
  function selectionSignature(lineId: number): string {
    const range = (sourceBookId() ?? 0) > 0 ? selectedLineRange() : null
    return range ? `${lineId}|range:${range.fromIndex}-${range.toIndex}` : idsSignature(lineId, selectedLineIds())
  }

  function idsSignature(lineId: number, ids: number[] | null): string {
    return ids != null && ids.length > 0 ? ids.join(',') : String(lineId)
  }

  // Line text is fetched ON DEMAND only: the windowed scroller asks for the lines it is
  // about to show (ensureLineContents). Nothing downloads the panel's text in the
  // background — the panel's search has sources of its own (useCommentarySearch).

  // The fetch each requested line rides on, so ensureLineContents can await a line
  // that another window's fetch already has in flight. Reset on every load().
  const contentFetches = new Map<number, Promise<void>>()
  // Lines whose fetch has returned, with or without text: never waited for again
  // (until trimLineContents releases them).
  const contentSettled = new Set<number>()
  // Every line object carrying a line id, for the CURRENT groups. The same line can
  // sit in two groups (one book linked under two connection types), and each copy
  // gets the text. Built once per load instead of scanning the groups per id.
  let linesById = new Map<number, CommentaryLine[]>()
  // The list that was on screen before the current one: its rows stay mounted while the new
  // list is staged (CommentaryView.openList), and a row scrolled into view in that time still
  // has to get its text. Held WEAKLY: it serves exactly as long as the view still holds those
  // line objects, and once the swap has dropped the old list the garbage collector frees it
  // with all its text - nothing has to be told when the swap is done.
  let previousLinesById: Map<number, WeakRef<CommentaryLine>[]> | null = null
  function weakIndexOf(index: Map<number, CommentaryLine[]>): Map<number, WeakRef<CommentaryLine>[]> {
    const weak = new Map<number, WeakRef<CommentaryLine>[]>()
    for (const [id, lines] of index) weak.set(id, lines.map((line) => new WeakRef(line)))
    return weak
  }
  /** The previous list's line objects with this id that are still alive. */
  function previousLinesOf(id: number): CommentaryLine[] {
    const alive: CommentaryLine[] = []
    for (const ref of previousLinesById?.get(id) ?? []) {
      const line = ref.deref()
      if (line) alive.push(line)
    }
    return alive
  }
  /** True once the previous list has been collected: a sample of its entries holds no live line. */
  function isPreviousListGone(): boolean {
    if (!previousLinesById) return true
    let sampled = 0
    for (const id of previousLinesById.keys()) {
      if (previousLinesOf(id).length > 0) return false
      if (++sampled >= 8) break
    }
    return true
  }
  // Bumped each time a list is installed. A text fetch belongs to the generation it started in
  // and may still write when that list has become the previous one, never when it is older.
  let listGeneration = 0

  function indexLines(builtGroups: CommentaryGroup[]): Map<number, CommentaryLine[]> {
    const byId = new Map<number, CommentaryLine[]>()
    for (const group of builtGroups) {
      for (const line of group.lines) {
        if (line.lineId <= 0) continue
        const list = byId.get(line.lineId)
        if (list) list.push(line)
        else byId.set(line.lineId, [line])
      }
    }
    return byId
  }

  // ── Bounded text cache ──────────────────────────────────────────────────────
  // The groups hold a line object for every linked line (a whole-book range has
  // ~50k), but only the text NEAR the scroller's window is kept: settled fetches are
  // remembered in arrival order, and once more than TEXT_BUDGET lines hold text the
  // oldest are released (content back to '', not settled) unless the panel says it
  // still shows them. A released line comes back through ensureLineContents like
  // any line the scroller has not shown yet.
  const TEXT_BUDGET = 3000
  // The newest settled batches are never released: the landing a goal or restore
  // just fetched is the newest batch, and it may still be a tick from mounting.
  const PROTECTED_NEWEST_BATCHES = 2
  let settledBatches: number[][] = []
  let settledCount = 0
  // What each panel still shows, by panel: the two panels share this instance, so a
  // trim asked by one must not release the rows the other has on screen.
  const keepByPanel = new Map<string, (lineId: number) => boolean>()

  /** Fetches content for one batch of lines and writes it into every line object with that id. */
  function fetchContentsInto(ids: number[]): Promise<void> {
    const generation = listGeneration
    const fetching = (async () => {
      const { rows, userNotes, userHighlights } = await getCommentaryLineContents(ids)
      // Two lists were installed since this started: its lines are gone, and marking the ids
      // settled would leave the newer rows without text. (One install is fine: the list it
      // was fetched for is then the previous one, still on screen while the new list is staged.)
      if (generation < listGeneration - 1) return
      const contentById = new Map(rows.map((row) => [row.id, row.content ?? '']))
      for (const id of ids) {
        const content = contentById.get(id)
        if (content === undefined) continue
        for (const line of linesById.get(id) ?? []) if (line.content === '') line.content = content
        for (const line of previousLinesOf(id)) if (line.content === '') line.content = content
      }
      userAnnotations?.put(holder, ids, userNotes, userHighlights)
      for (const id of ids) contentSettled.add(id)
      settledBatches.push(ids)
      settledCount += ids.length
    })()
    for (const id of ids) {
      contentFetches.set(id, fetching)
    }
    void fetching.catch(logged('useCommentary: for')).finally(() => {
      for (const id of ids) if (contentFetches.get(id) === fetching) contentFetches.delete(id)
    })
    return fetching
  }

  // One request per this many lines (the service binds one parameter per id, under SQLite's
  // 999 limit): a select-all copy asks for every line at once.
  const FETCH_CHUNK = 500
  // The fewest lines a request asks for once a range has a miss: 3x the scroller's largest
  // extension step (MAX_EXTEND_ROWS = 120, vue-windowed-scroller useWindowedScrollerWindow.ts),
  // i.e. 3 to 30 extensions per request. Far under TEXT_BUDGET, so a fresh request is never
  // what a trim releases (and the newest batches are protected anyway).
  const MIN_FETCH_LINES = 360

  // Lines asked for this tick and not sent yet, with the request that will bring them: every
  // ask in the same tick (both panels, a swap and the scroller) goes out as one request.
  let queued: number[] = []
  let flush: Promise<void> | null = null

  function queueFetch(id: number): Promise<void> {
    queued.push(id)
    flush ??= Promise.resolve().then(() => {
      const ids = queued
      queued = []
      flush = null
      const sends: Promise<void>[] = []
      for (let i = 0; i < ids.length; i += FETCH_CHUNK) sends.push(fetchContentsInto(ids.slice(i, i + FETCH_CHUNK)))
      return Promise.all(sends).then(() => {})
    })
    contentFetches.set(id, flush)
    return flush
  }

  /**
   * Resolves once every one of these lines has its text (or is known to have
   * none): the windowed scroller's row source. It asks for exactly the range it is
   * about to mount, BEFORE mounting it, so a row is never on screen without its text
   * and only a miss causes a request (grown as below). Lines another fetch already
   * has queued or in flight are awaited, not requested again. Rejects when a fetch
   * fails, so the scroller mounts nothing rather than empty rows.
   *
   * On a miss the request GROWS (as the lines view does, useBookViewLinesTable
   * ensureRange) into the missing lines next to the range: `growFirst` (the side the
   * scroller moves to, nearest first), then `growThen` (the other side), each only while
   * its lines are contiguously missing, until MIN_FETCH_LINES are asked. A range with no
   * miss causes no request, so scrolling costs one request per ~MIN_FETCH_LINES lines.
   */
  async function ensureLineContents(lineIds: number[], growFirst: number[] = [], growThen: number[] = []): Promise<void> {
    if (previousLinesById && isPreviousListGone()) previousLinesById = null
    if (!linesById.size && !previousLinesById?.size) return
    const hasLine = (id: number) => linesById.has(id) || previousLinesOf(id).length > 0
    const waits = new Set<Promise<void>>()
    const seen = new Set<number>()
    let asked = 0
    for (const id of lineIds) {
      if (id <= 0 || contentSettled.has(id) || seen.has(id)) continue
      seen.add(id)
      const inFlight = contentFetches.get(id)
      if (inFlight) waits.add(inFlight)
      else if (hasLine(id)) {
        waits.add(queueFetch(id))
        asked++
      }
    }
    if (asked > 0) {
      for (const side of [growFirst, growThen]) {
        for (const id of side) {
          if (asked >= MIN_FETCH_LINES) break
          if (seen.has(id)) continue
          // Contiguous missing lines only: the first one held or on its way ends this side.
          if (id <= 0 || contentSettled.has(id) || contentFetches.has(id) || !hasLine(id)) break
          seen.add(id)
          queueFetch(id)
          asked++
        }
      }
    }
    if (waits.size) await Promise.all(waits)
  }

  /**
   * Records what `panel` still shows (its mounted and pinned rows; null when the
   * panel unmounts), then releases the text of the lines fetched longest ago until
   * the held text is within budget. A line either panel still shows is never
   * released, whatever its age. Called by a panel after its window moves; a no-op
   * while the held text is within budget.
   */
  function trimLineContents(panel: string, keep: ((lineId: number) => boolean) | null): void {
    if (keep) keepByPanel.set(panel, keep)
    else keepByPanel.delete(panel)
    if (!keep || settledCount <= TEXT_BUDGET) return
    const keeps = [...keepByPanel.values()]
    const shown = (lineId: number) => keeps.some((k) => k(lineId))
    const survivors: number[][] = []
    let count = settledCount
    const lastEvictable = settledBatches.length - PROTECTED_NEWEST_BATCHES
    for (let b = 0; b < settledBatches.length; b++) {
      const batch = settledBatches[b]!
      if (count <= TEXT_BUDGET || b >= lastEvictable) {
        survivors.push(batch)
        continue
      }
      const kept: number[] = []
      for (const id of batch) {
        if (shown(id)) {
          kept.push(id)
          continue
        }
        contentSettled.delete(id)
        userAnnotations?.release(holder, [id])
        for (const line of linesById.get(id) ?? []) line.content = ''
        count--
      }
      if (kept.length) survivors.push(kept)
    }
    settledBatches = survivors
    settledCount = count
  }

  function resetContents() {
    contentFetches.clear()
    userAnnotations?.release(holder, [...contentSettled])
    contentSettled.clear()
    settledBatches = []
    settledCount = 0
    linesById = new Map()
    listGeneration++
  }

  async function load(lineId: number) {
    const token = ++loadToken
    loadedForLineId = lineId
    const multiIds = selectedLineIds()
    const bookId = sourceBookId() ?? 0
    // A section (or shift-click range) loads by its range, known at once - never first as
    // the single line while its ids are still being fetched.
    const range = bookId > 0 ? selectedLineRange() : null
    const isMulti = range != null || (multiIds != null && multiIds.length > 0)
    loadedIdsSignature = selectionSignature(lineId)
    // The previous groups STAY, with their text bookkeeping: the panel keeps showing them until
    // this line's list is ready and swaps it in (CommentaryView.openList). They are cleared
    // below only when the answer is empty or failed - clearing here would blank the panel for
    // the wait, and rows scrolled into view meanwhile would get no text.
    loading.value = true
    loadError.value = false
    try {
      // ONE call: Core finds the books linked to the line(s), reads their titles, sections and
      // order, and answers the whole structure in display order. The page holds no catalog and
      // none of the grouping rules. Two-phase for both single-line and section clicks: the
      // structure is ids and line indexes only (a whole-book range is a few hundred KB), so it
      // renders at once; line text is fetched for the rows shown.
      // A range goes to Core as (book, from, to): no ids needed, none sent.
      const queryLines: number[] | BookLineRange = range
        ? { bookId, ...range }
        : isMulti ? multiIds! : [lineId]

      const list = await getCommentaryList(queryLines, bookId)
      if (token !== loadToken) return
      if (!list.length) {
        groups.value = []
        resetContents()
        previousLinesById = null
        return
      }

      const built: CommentaryGroup[] = list.map((group) => ({
        bookId: group.bookId,
        bookTitle: group.bookTitle,
        path: group.path,
        connectionTypes: group.connectionTypes,
        lines: group.lineIds.map((id, index) => ({ lineId: id, lineIndex: group.lineIndexes[index] ?? 0, content: '' })),
        category: group.category,
        sectionLabel: group.sectionLabel,
        ...(group.subSectionLabel != null ? { subSectionLabel: group.subSectionLabel } : {}),
        ...(group.tocPath ? { tocPath: group.tocPath } : {}),
        protection: group.protection ?? null,
      }))

      // The structure (which commentators, which lines) is all the panel needs to
      // open: the windowed scroller asks for exactly the lines it will show, before
      // it shows them. Each line object is made reactive (shallowly - its fields are
      // plain values) and the line index holds those, so a fetch writes text the rows see.
      for (const group of built) {
        for (let index = 0; index < group.lines.length; index++) group.lines[index] = shallowReactive(group.lines[index]!)
      }
      // Installed: the list that was on screen becomes the previous one (see previousLinesById).
      previousLinesById = linesById.size ? weakIndexOf(linesById) : null
      resetContents()
      groups.value = built
      linesById = indexLines(groups.value)
    } catch {
      // Link/content queries failed (older or mismatched seforim DB, service
      // error). Without this catch the rejection was unhandled and the panel
      // stayed empty forever with no indication anything went wrong.
      if (token === loadToken) {
        groups.value = []
        resetContents()
        previousLinesById = null
        loadError.value = true
      }
    } finally {
      // Keep the spinner up if the effective ID set has already changed since this
      // load started — the fallback watcher is about to fire another load().
      // A newer load owns `loading` now: it ends it when its own answer is in.
      const refetchImminent =
        token !== loadToken ||
        selectionSignature(lineId) !== loadedIdsSignature
      if (!refetchImminent) loading.value = false
    }
  }

  // The filter tree's groups are a per-book constant built by Core in one request. The
  // request in flight is held by THIS instance (one per book view, shared by its panels),
  // so panels opening their filters together share it; it goes with the instance.
  let staticFilterRequest: { bookId: number; pending: Promise<CommentaryGroup[]> } | null = null

  async function loadStaticFilterGroups(bookId: number, token: number) {
    if (staticFilterRequest?.bookId !== bookId) {
      const pending = getCommentaryFilterGroups(bookId).then((rows) =>
        rows.map((row): CommentaryGroup => ({
          bookId: row.bookId,
          bookTitle: row.bookTitle,
          path: row.path,
          connectionTypes: row.connectionTypes,
          lines: [],
          category: row.category,
          sectionLabel: row.sectionLabel,
          ...(row.subSectionLabel != null ? { subSectionLabel: row.subSectionLabel } : {}),
        })),
      )
      const request = { bookId, pending }
      staticFilterRequest = request
      // A failed request is dropped so the next filter open retries.
      pending.catch(() => {
        if (staticFilterRequest === request) staticFilterRequest = null
      })
    }
    const nextGroups = await staticFilterRequest.pending
    if (token !== staticFilterLoadToken) return

    staticFilterGroups.value = nextGroups
    staticFilterGroupsLoaded.value = true
  }

  watch(
    selectedLineId,
    async (id) => {
      if (id == null) {
        loadedForLineId = null
        loadToken++ // an answer still on its way is for a line no longer asked for
        loading.value = false // that answer's load would have ended it; it now never will
        loadedIdsSignature = null
        groups.value = []
        resetContents()
        previousLinesById = null
        loadError.value = false
        return
      }
      if (selectedLineIds() == null && selectedLineRange() == null) await nextTick()
      if (selectedLineId() !== id) return
      void load(id)
    },
    { immediate: true },
  )

  // Re-fetch when the effective set of query line IDs changes while the anchor
  // (selectedLineId / commentaryLineId) stays the same. This covers two cases:
  //   1. selectedLineIds arriving after the initial load (lines/TOC took >1 tick).
  //   2. ctrl-click / shift-click extending the manual selection — the anchor is
  //      unchanged so watch(selectedLineId) never fires, yet the ID set differs.
  // Comparing signatures (not a loadUsedSectionRange flag) is what makes case 2
  // work: a plain click on a line inside a TOC section already loads with a
  // section range, so the old !loadUsedSectionRange guard suppressed the reload.
  watch([selectedLineIds, selectedLineRange], () => {
    const lineId = selectedLineId()
    if (lineId == null || lineId !== loadedForLineId) return
    if (selectionSignature(lineId) === loadedIdsSignature) return
    void load(lineId)
  })

  // A load still in flight when this instance's component unmounts (tab switch away)
  // must not publish into a dead panel: load() checks loadToken after its awaits.
  onScopeDispose(() => {
    loadedForLineId = null
    loadToken++
    userAnnotations?.release(holder, [...contentSettled])
  })

  // Lazy — called when a commentary filter panel first opens. Safe to call multiple times;
  // staticFilterRequest prevents redundant requests for the same book.
  async function ensureStaticFilterGroupsLoaded() {
    const id = sourceBookId()
    if (id == null || staticFilterGroupsLoaded.value) return
    staticFilterLoadToken += 1
    await loadStaticFilterGroups(id, staticFilterLoadToken)
  }

  // Reset state when the book changes so stale groups are never shown.
  watch(
    sourceBookId,
    () => {
      staticFilterLoadToken += 1
      staticFilterGroups.value = []
      staticFilterGroupsLoaded.value = false
    },
    { immediate: true },
  )

  return {
    groups,
    filterGroups,
    staticFilterGroups,
    loading,
    loadError,
    staticFilterGroupsLoaded,
    ensureStaticFilterGroupsLoaded,
    ensureLineContents,
    trimLineContents,
  }
}

/**
 * One panel's view of the loaded commentary: the shared groups, plus a placeholder
 * for THIS panel's pinned book when the current line has no commentary from it, so
 * the reader still sees the book they were following instead of a silent jump.
 *
 * Per panel rather than per book view: the two commentary panels pin different
 * books (and start on different default commentators), so each needs its own list.
 */
export function useGroupsForDisplay(
  groups: () => CommentaryGroup[],
  pinnedBookId: () => number | null,
  staticFilterGroups: () => CommentaryGroup[],
  // No `loading` input: while the next line's list loads, `groups` is still the list on
  // screen, and its placeholder must stay with it. Dropping it the moment loading began
  // pulled a row out from under the panel, which showed the next commentator until the
  // new list swapped in (CommentaryView.openList).
  selectedLineId: () => number | null,
  /**
   * Whether staticFilterGroups has finished loading. The placeholder's POSITION
   * comes from that ordering, so injecting one before it lands puts the row at
   * index 0 and then moves it when the real order arrives - two reshuffles of
   * every row below it. Better to inject nothing for those few ms: a missing row
   * settles into place, a misplaced one drags the whole list twice.
   */
  staticFilterGroupsLoaded: () => boolean = () => true,
  /**
   * The line the commentary is anchored to, null while it is not anchored yet. A
   * reopened tab has its selected line and its pin back before the commentary has
   * even been asked for: `groups` is empty then because nothing is loaded, NOT
   * because the pinned book has no text on the line. A placeholder there would be a
   * two-row "list" that a panel creates its scroller for, only to drop it when the
   * real list arrives.
   */
  commentaryLineId: () => number | null = selectedLineId,
  /** The pinned book's title, kept on the pin when it was made (for a book that has no static group). */
  pinnedTitle: () => string | undefined = () => undefined,
) {
  return computed<CommentaryGroup[]>(() => {
    const pinned = pinnedBookId()
    const currentGroups = groups()
    if (
      !pinned ||
      selectedLineId() == null ||
      commentaryLineId() == null ||
      !staticFilterGroupsLoaded() ||
      currentGroups.some((g) => g.bookId === pinned)
    )
      return currentGroups

    // staticFilterGroups is the canonical ordering of every book that ever links
    // to this one, so it decides where the placeholder slots in.
    const staticOrder = staticFilterGroups()
    const pinnedRank = staticOrder.findIndex((g) => g.bookId === pinned)
    const staticGroup = pinnedRank !== -1 ? staticOrder[pinnedRank] : undefined
    // Must match how the real group this placeholder stands in for is titled (Core's list title).
    const bookTitle = staticGroup?.bookTitle ?? pinnedTitle() ?? String(pinned)

    const placeholder: CommentaryGroup = {
      bookId: pinned,
      bookTitle,
      path: staticGroup?.path ?? bookTitle,
      connectionTypes: staticGroup?.connectionTypes ?? [],
      lines: [{ lineId: -1, lineIndex: -1, content: NO_TEXT_PLACEHOLDER_CONTENT }],
      category: staticGroup?.category ?? '',
      sectionLabel: staticGroup?.sectionLabel,
      subSectionLabel: staticGroup?.subSectionLabel,
    }

    if (pinnedRank === -1 || !staticOrder.length) return [placeholder, ...currentGroups]

    const insertBefore = currentGroups.findIndex((g) => {
      const rank = staticOrder.findIndex((s) => s.bookId === g.bookId)
      return rank !== -1 && rank > pinnedRank
    })
    if (insertBefore === -1) return [...currentGroups, placeholder]

    const result = [...currentGroups]
    result.splice(insertBefore, 0, placeholder)
    return result
  })
}

/**
 * The groups one panel actually renders: its own check-tree exclusions first, then
 * its own filter-tree search result.
 *
 * Shared deliberately between CommentaryView (what it draws) and that panel's
 * in-panel search (what a flat index means), so the two can never disagree about
 * which rows exist - they used to, because search scanned the unfiltered groups.
 */
export function filterVisibleGroups(
  groups: CommentaryGroup[],
  scopeKey: string,
  visibilityList: CommentaryVisibilityItem[],
): CommentaryGroup[] {
  // Unchecked books/categories are excluded unconditionally - this applies even
  // when the filter tree was never opened for this panel, and the section rules
  // cover books that first appear on a later line.
  const base = groups.filter(
    (group) =>
      !isCommentaryBookUnchecked(
        scopeKey,
        group.sectionLabel ?? '',
        group.subSectionLabel ?? '',
        group.bookId,
      ),
  )
  if (!visibilityList.length) return base
  const visibleKeys = new Set(visibilityList.filter(isCommentaryItemVisible).map(commentaryGroupKey))
  return base.filter((group) => visibleKeys.has(commentaryGroupKey(group)))
}
