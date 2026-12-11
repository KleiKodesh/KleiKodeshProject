import { computed, ref, shallowRef, watch } from 'vue'
import { setCurrentMark } from '../lines/useBookViewLineRenderer'
import type { WindowedScrollerApi, WindowedScrollerMoveSource } from 'vue-windowed-scroller'

/**
 * How much of the list's top a landing leaves clear (plus LANDING_GAP_PX): a landed
 * group or search hit sits below this, clear of what covers the top of the text.
 * That is the sticky group header (CommentaryHeader's height).
 */
const COVERED_TOP_PX = 36

/**
 * What covers the top of the text when a match is landed: the sticky header, plus a find bar
 * floating over the text when one is open (a detached panel's own bar sets
 * --commentary-find-inset on an ancestor while it is open).
 */
function coveredTopPx(element: HTMLElement | null | undefined): number {
  if (!element) return COVERED_TOP_PX
  const view = element.ownerDocument.defaultView ?? window
  const findInset = parseFloat(view.getComputedStyle(element).getPropertyValue('--commentary-find-inset')) || 0
  return COVERED_TOP_PX + findInset
}
const LANDING_GAP_PX = 8

/** A row and how far into it — what a WindowedScroller is created at, or told to go to. */
export interface CommentaryRow { index: number; offsetPx: number }

/** Something specific the reader asked to be shown (a toolbar pick, a search hit, section nav). */
type Request =
  | { kind: 'group'; bookId: number; sectionLabel?: string; subSectionLabel?: string }
  | { kind: 'flatIndex'; flatIndex: number; occurrence: number }

/**
 * Where a commentary panel is and where it opens, over a WindowedScroller.
 *
 * THE MODEL (see WindowedScroller.vue): the scroller shows "the rows from index N",
 * and N is an argument of its creation. Every loaded commentary list gets a NEW
 * scroller (CommentaryView drops it while loading), created AT the row this list
 * should open on — `startRow` below decides it, once, from what is known when the
 * list is ready: something the reader just asked for, the place they were (the same
 * line's list coming back), the pinned commentator, or the top.
 *
 * So there is NO positioning step after a list appears: no goal that waits for its
 * list, no restore that runs after mount, no mask over a list that opened in the
 * wrong place, no retry when something arrives late, and nothing that reader input
 * could cancel. All of those existed here while the list was a virtualizer that
 * could only open at its top and be scrolled afterwards. Do not bring them back: if
 * a list opens in the wrong place, the fix is in what `startRow` is given, or in
 * WHEN CommentaryView creates the scroller (it waits for the pin to be settled).
 *
 * What remains after creation is plain navigation on a live scroller — the reader
 * picks a commentator or steps to a search hit — and that is one `scrollToIndex`.
 */
export function useCommentaryScroll<Item extends { type: string }>(
  flatItems: () => Item[],
  /** Flat index of every group header, ascending — what every header lookup walks instead of the rows. */
  headerIndexes: () => number[],
  scroller: () => WindowedScrollerApi | null,
  /** The reader put this panel on a commentator: scrolled it there, or picked it by name. */
  onReaderCommentator: (group: { bookId: number; sectionLabel: string; subSectionLabel: string }) => void = () => {},
) {
  const scrollTop = ref(0)

  // ── Where the panel is ──────────────────────────────────────────────────────

  /** Position in `headers` of the last header at or before `index`, or -1. */
  function lastHeaderAtOrBefore(headers: number[], index: number): number {
    let low = 0
    let high = headers.length - 1
    let found = -1
    while (low <= high) {
      const mid = (low + high) >> 1
      if (headers[mid]! <= index) { found = mid; low = mid + 1 } else high = mid - 1
    }
    return found
  }

  /**
   * The header whose group the viewport's top is in: the last header that has reached
   * the top of the viewport — its top at or above the gap a group's header is given
   * below the nav, so a group just opened on is the active one. Mounted headers are
   * measured; a header above the mounted window is the last one before it in the list.
   */
  const stickyHeader = computed(() => {
    const api = scroller()
    const items = flatItems()
    const headers = headerIndexes()
    const top = scrollTop.value + LANDING_GAP_PX + 1
    if (!api) return null
    const { start, end } = api.renderedRange
    let active: any = null
    let h = lastHeaderAtOrBefore(headers, start - 1)
    if (h >= 0) active = items[headers[h]!]
    for (h = h + 1; h < headers.length && headers[h]! < end; h++) {
      const index = headers[h]!
      const row = api.rowElement(index)
      if (!row) continue
      if (row.offsetTop <= top) active = items[index]
      else break
    }
    return active
  })

  /**
   * Sticky group headers (the scroller is windowed, so no group element exists for CSS
   * sticky to stick in). CommentaryView draws, inside the scrolled content, one box per
   * group in the mounted window - from its header row (`topPx`; 0 for the group begun
   * above the window) to the next header (`heightPx`; null = to the end) - each holding
   * a `position: sticky` header. Every box exists before it is needed, so the browser
   * does each handover itself, in step with the native scroll.
   *
   * Measured AFTER the DOM is patched (measureStickyBoxes: on open, after the
   * window or list changes, on a content resize), never inside a render - there the rows
   * are still the previous ones. The array is replaced only when a box really changed:
   * it is read inside the scroller's render, so a new array per measure would
   * re-render every row.
   */
  type StickyBox = { item: Item & { type: 'header' }; flatIndex: number; topPx: number; heightPx: number | null }
  const stickyBoxes = shallowRef<StickyBox[]>([])

  function measureStickyBoxes() {
    // A new list is being swapped in: while the old rows stay on screen, so do their boxes.
    // Once the rows show the new list (before the scroller has opened it), a box may never
    // hold the old list's header - that flashed another commentator's header.
    if (!rowsLaidOut) {
      const items = flatItems()
      if (stickyBoxes.value.some((box) => items[box.flatIndex] !== box.item)) stickyBoxes.value = []
      return
    }
    const api = scroller()
    if (!api) { stickyBoxes.value = []; return }
    const items = flatItems()
    const headers = headerIndexes()
    const { start, end } = api.renderedRange
    const tops: { flatIndex: number; topPx: number }[] = []
    const before = lastHeaderAtOrBefore(headers, start - 1)
    if (before >= 0) tops.push({ flatIndex: headers[before]!, topPx: 0 })
    for (let h = before + 1; h < headers.length && headers[h]! < end; h++) {
      const row = api.rowElement(headers[h]!)
      if (row) tops.push({ flatIndex: headers[h]!, topPx: row.offsetTop })
    }
    const next: StickyBox[] = tops.map((box, i) => {
      const following = tops[i + 1]
      return {
        // headerIndexes lists header rows only.
        item: items[box.flatIndex] as Item & { type: 'header' },
        flatIndex: box.flatIndex,
        topPx: box.topPx,
        heightPx: following ? Math.max(0, following.topPx - box.topPx) : null,
      }
    })
    const previous = stickyBoxes.value
    const same = previous.length === next.length && previous.every((box, i) =>
      box.item === next[i]!.item && box.topPx === next[i]!.topPx && box.heightPx === next[i]!.heightPx)
    if (!same) stickyBoxes.value = next
  }

  const activeHeader = computed(() => {
    if (stickyHeader.value) return stickyHeader.value
    const first = headerIndexes()[0]
    return first == null ? null : (flatItems()[first] as any) ?? null
  })

  const activePinnedGroup = computed<any>(() => {
    const header = activeHeader.value
    if (!header) return null
    return {
      bookId: header.bookId,
      sectionLabel: header.sectionLabel ?? '',
      subSectionLabel: header.subSectionLabel ?? '',
    }
  })

  const topVisibleFlatIndex = computed(() => {
    void scrollTop.value
    const api = scroller()
    if (!api) return 0
    void api.renderedRange
    return api.readFirstVisible(COVERED_TOP_PX)?.index ?? 0
  })

  function onScroll(emitScroll: (scrollIndex: number, scrollOffset: number) => void) {
    scrollTop.value = scroller()?.scrollerElement?.scrollTop ?? 0
    const pos = captureScrollPos()
    if (pos) emitScroll(pos.scrollIndex, pos.scrollOffset)
  }

  /** The scroller stopped moving (its moveend): if the READER moved it, the commentator at the top is theirs. */
  function onMoveEnd(source: WindowedScrollerMoveSource) {
    if (source === 'reader' && isOpen && stickyHeader.value) onReaderCommentator(activePinnedGroup.value)
  }

  function captureScrollPos(): { scrollIndex: number; scrollOffset: number } | null {
    const first = scroller()?.readFirstVisible(0)
    if (!first) return null
    return { scrollIndex: first.index, scrollOffset: Math.max(0, first.offsetWithinRow) }
  }

  // ── Rows ────────────────────────────────────────────────────────────────────

  function resolveGroupIndex(bookId: number, sectionLabel?: string, subSectionLabel?: string): number {
    const items = flatItems()
    const headers = headerIndexes()
    const findHeader = (matches: (item: any) => boolean): number => {
      for (const index of headers) if (matches(items[index])) return index
      return -1
    }
    const exact = findHeader(
      (item) =>
        item?.bookId === bookId &&
        (sectionLabel == null || item.sectionLabel === sectionLabel) &&
        (subSectionLabel == null || item.subSectionLabel === subSectionLabel),
    )
    if (exact !== -1 || (sectionLabel == null && subSectionLabel == null)) return exact
    // The labels only disambiguate a book that appears in several sections; the
    // reader asked for a COMMENTATOR. A pin carries the labels captured on the
    // PREVIOUS line, and the same book can sit under a different section there.
    // Fall back to book identity.
    return findHeader((item) => item?.bookId === bookId)
  }

  /** The row a request names in the CURRENT list, or null when it is not in it. */
  function rowOf(request: Request): CommentaryRow | null {
    if (request.kind === 'flatIndex') {
      return request.flatIndex < flatItems().length
        ? { index: request.flatIndex, offsetPx: -(coveredTopPx(scroller()?.scrollerElement) + LANDING_GAP_PX) }
        : null
    }
    const index = resolveGroupIndex(request.bookId, request.sectionLabel, request.subSectionLabel)
    return index < 0 ? null : { index, offsetPx: -LANDING_GAP_PX }
  }

  // ── Where a new scroller is created ─────────────────────────────────────────

  /**
   * Something the reader asked for while no scroller could take it: the list was
   * loading, or its scroller's first window was still being built. The next scroller
   * is created there (startRow), and its follow-up runs once the rows are in the DOM
   * (scrollerOpened). One slot — the latest request is the one that counts.
   */
  let requestForNextScroller: Request | null = null

  /**
   * The row a NEW scroller is created at, for the list as it is now. Called once per
   * scroller, by CommentaryView, when the list is ready. In order:
   *   1. what the reader asked for while there was no scroller to show it;
   *   2. `samePlace` — the place this panel was at, when the caller says the list
   *      coming up is the one that was there (a remount, a reopen, the same line
   *      loading again). An index past the end of a list that has since shortened
   *      opens on the last row;
   *   3. the pinned commentator's header;
   *   4. the top.
   */
  function startRow(
    samePlace: { scrollIndex: number; scrollOffset: number } | null,
    pinned: { bookId: number; sectionLabel?: string; subSectionLabel?: string } | null | undefined,
  ): CommentaryRow {
    const count = flatItems().length
    const requested = requestForNextScroller ? rowOf(requestForNextScroller) : null
    if (requested) return requested
    requestForNextScroller = null // it names nothing in this list
    if (samePlace && count > 0) {
      const index = Math.min(samePlace.scrollIndex, count - 1)
      return { index, offsetPx: index === samePlace.scrollIndex ? samePlace.scrollOffset : 0 }
    }
    if (pinned) {
      const index = resolveGroupIndex(pinned.bookId, pinned.sectionLabel, pinned.subSectionLabel)
      if (index >= 0) return { index, offsetPx: -LANDING_GAP_PX }
    }
    return { index: 0, offsetPx: 0 }
  }

  /** The scroller's first window is on screen (its `opened` event): rows can be measured and navigated. */
  let isOpen = false
  /** The rows in the DOM are the current list's (false while `restart` swaps a new one in). */
  let rowsLaidOut = false
  /** The scrolled content changed size (CommentaryView's resize observer): rows moved. */
  function contentResized() { measureStickyBoxes() }
  /** The current list's scroller has opened: what is at its top is real from now on. */
  const isScrollerOpen = ref(false)
  function scrollerOpened() {
    isOpen = true
    rowsLaidOut = true
    isScrollerOpen.value = true
    scrollTop.value = scroller()?.scrollerElement?.scrollTop ?? 0
    const request = requestForNextScroller
    requestForNextScroller = null
    // The scroller was created at this request's row; going there again moves
    // nothing and runs the request's follow-up (the search mark).
    if (request) void goTo(request)
  }
  /**
   * A new list is being swapped into the same scroller (its `restart`): a request made
   * now is for the new list, so it waits and is run when the scroller opens it. The old
   * list stays on screen meanwhile, so what the header shows (isScrollerOpen) stays too.
   */
  function listChanging() {
    isOpen = false
    rowsLaidOut = false
  }
  // The scroller went with its list: nothing is on screen until the next one opens.
  watch(scroller, (api) => { if (!api) { isOpen = false; rowsLaidOut = false; isScrollerOpen.value = false; stickyBoxes.value = [] } }, { flush: 'sync' })

  // The mounted window or the list changed: measure once the DOM shows it.
  watch([() => scroller()?.renderedRange, flatItems, headerIndexes], measureStickyBoxes, { flush: 'post' })

  // ── Navigation on a live scroller ───────────────────────────────────────────

  /**
   * Shows what the reader asked for. On an open scroller it goes there now; with no
   * scroller, or one still building its first window, the request becomes where the
   * next scroller is created (see requestForNextScroller). False when the list is
   * showing and does not contain it.
   */
  async function goTo(request: Request): Promise<boolean> {
    const api = scroller()
    if (!api || !isOpen) {
      requestForNextScroller = request
      return true
    }
    const row = rowOf(request)
    if (!row) return false
    // False when a newer navigation superseded this one: the follow-up is the newer one's.
    if (!(await api.scrollToIndex(row.index, { offsetPx: row.offsetPx }))) return true
    const element = api.scrollerElement
    if (request.kind === 'flatIndex' && element) {
      // The row is mounted with its text, marks included. Bring the current one
      // into view when the row's own position left it off screen.
      setCurrentMark(element, request.flatIndex, request.occurrence)
      const mark = element.querySelector('mark.search-match.current') as HTMLElement | null
      if (mark) {
        const markRect = mark.getBoundingClientRect()
        const scrollerRect = element.getBoundingClientRect()
        const relativeTop = markRect.top - scrollerRect.top
        const relativeBottom = markRect.bottom - scrollerRect.top
        const coveredTop = coveredTopPx(element)
        const visible = relativeTop >= coveredTop + 4 && relativeBottom <= scrollerRect.height - 4
        // Through the scroller's nudge: part of this landing, so its end is not taken
        // for the reader moving (which would re-pin the panel to the hit's commentator).
        if (!visible) api.nudge(relativeTop - coveredTop - LANDING_GAP_PX)
      }
    }
    scrollTop.value = element?.scrollTop ?? 0
    return true
  }

  /**
   * The reader wants this commentator shown: a toolbar pick, the filter tree, section
   * navigation. (A pinned commentator following a line change is NOT a call to this —
   * the new list's scroller is simply created at the pin.)
   */
  function scrollToGroup(
    bookId: number,
    sectionLabel?: string,
    subSectionLabel?: string,
    reason = 'unknown',
  ): void {
    // A pick from the header toolbar IS the reader's commentator choice.
    if (reason === 'header-nav-picker') {
      onReaderCommentator({ bookId, sectionLabel: sectionLabel ?? '', subSectionLabel: subSectionLabel ?? '' })
    }
    void goTo({ kind: 'group', bookId, sectionLabel, subSectionLabel })
  }

  function scrollToFlatIndex(flatIndex: number, occurrence = 0) {
    void goTo({ kind: 'flatIndex', flatIndex, occurrence })
  }

  return {
    scrollTop,
    activeHeader,
    activePinnedGroup,
    stickyBoxes,
    isScrollerOpen,
    contentResized,
    onMoveEnd,
    startRow,
    scrollerOpened,
    listChanging,
    onScroll,
    scrollToGroup,
    scrollToFlatIndex,
    captureScrollPos,
    topVisibleFlatIndex,
  }
}
