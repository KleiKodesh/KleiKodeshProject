/**
 * Section navigation for the commentary panel — next/prev section buttons.
 *
 * Supports three modes:
 *   - Multi-select mode: the user has shift-selected a range of lines; navigates to
 *     the single line immediately after the last selected line (next) or before the
 *     first selected line (prev), then clears the multi-select.
 *   - TOC mode: the selected line is a TOC entry line; navigates to the next/prev
 *     TOC entry at the same level that has commentary for the given book.
 *   - Normal mode: navigates to the next/prev line that has commentary for the book.
 *
 * After navigating, the main text scrolls to the target line via scrollToLineId.
 * The commentary panel opens on the target book's group: the new list's scroller is created at the pin
 * in useCommentaryScroll — the same path that fires when a user clicks a line.
 * No manual watch(commentaryLoading) is needed here.
 */
import {
  findNextCommentarySection,
  findPrevCommentarySection,
  findTocCommentarySection,
  type TocSectionCandidate,
} from './commentaryNavigation'
import type { Ref } from 'vue'
import type { LinesTable } from '../lines/linesTable'
interface LinesContentRef {
  scrollToLineId: (
    lineId: number,
    lineIndex?: number,
    options?: { skipIfVisible?: boolean },
  ) => void
}

export function useCommentaryNavigation(
  bookId: number | undefined,
  selectedLineId: Ref<number | null>,
  commentaryLineId: Ref<number | null>,
  commentaryVisible: Ref<boolean>,
  lines: () => LinesTable,
  /** The TOC entries at the level of the entry on a line, after / before it (the service's); null: the line is no entry. */
  tocCandidates: (lineId: number, direction: 'next' | 'previous') => Promise<TocSectionCandidate[] | null>,
  linesContentRef: () => LinesContentRef | null,
  manualSelectionLineIds: () => number[] | null,
  onClearManualSelection: () => void,
  /**
   * Called synchronously the instant before commentaryLineId changes, i.e. at the
   * only moment when every panel's currently-shown group is still valid AND the
   * change is certain to happen.
   *
   * Section navigation runs DB queries first, so a caller that staged its pins
   * before awaiting left them staged across the round trip: any other path that
   * changed commentaryLineId meanwhile (a line tap, the auto-select timer) consumed
   * them, and a navigation that found no target left them staged indefinitely for
   * some later unrelated change to pick up. Staging here closes both windows.
   */
  onBeforeNavigate: (
    targetLineId: number,
    commentaryBookId: number,
    /**
     * False when the resolved target IS the current anchor, so no watcher will
     * fire: the caller must then apply the pin itself instead of staging one that
     * nothing would consume.
     */
    anchorChanges: boolean,
  ) => void = () => {},
) {
  // Navigations are serialized. Each run reads the CURRENT anchor to decide where
  // "next" is, so two fast clicks that overlap both read the pre-click anchor,
  // resolve to the SAME target, and the user advances one section instead of two.
  // Worse, the second afterNavigate then assigns commentaryLineId a value it
  // already holds - no watcher fires, and the pin it staged is left behind for
  // some later, unrelated anchor change to consume. Chaining makes each click
  // start from where the previous one landed.
  let navChain: Promise<void> = Promise.resolve()
  let queued = 0
  // A held-down or hammered button must not build an unbounded backlog that keeps
  // scrolling after the user stops; a few queued steps is all that stays useful.
  const MAX_QUEUED = 4

  function onNavigateSection(direction: 'next' | 'prev', commentaryBookId: number): Promise<void> {
    if (queued >= MAX_QUEUED) return navChain
    queued += 1
    navChain = navChain
      .then(() => runNavigation(direction, commentaryBookId))
      .catch(() => { /* a failed step must not break the chain for later clicks */ })
      .then(() => { queued -= 1 })
    return navChain
  }

  async function runNavigation(direction: 'next' | 'prev', commentaryBookId: number) {
    if (selectedLineId.value == null || bookId == null) return
    // A panel with no active group reports bookId 0; navigating "the sections of
    // book 0" can only fail, and staging a pin for it would poison the panel.
    if (!commentaryBookId) return

    function afterNavigate(targetLineId: number) {
      onBeforeNavigate(targetLineId, commentaryBookId, commentaryLineId.value !== targetLineId)
      onClearManualSelection()
      selectedLineId.value = targetLineId
      commentaryLineId.value = targetLineId
      commentaryVisible.value = true
      // Only needs the line on screen — leave the reader where they are if it already is.
      linesContentRef()?.scrollToLineId(targetLineId, undefined, { skipIfVisible: true })
    }

    // Multi-select mode: navigate to the line immediately after the last selected
    // line (next) or before the first selected line (prev), ignoring commentary
    // availability — the user explicitly chose this range.
    const multiIds = manualSelectionLineIds()
    if (multiIds != null && multiIds.length > 0) {
      const allLines = lines()
      if (direction === 'next') {
        const lastSelectedId = multiIds[multiIds.length - 1]!
        const lastLineIndex = allLines.indexOfId(lastSelectedId)
        if (lastLineIndex == null) return
        const targetLine = allLines.at(lastLineIndex + 1)
        if (targetLine == null || targetLine.content === null) return
        afterNavigate(targetLine.id)
      } else {
        const firstSelectedId = multiIds[0]!
        const firstLineIndex = allLines.indexOfId(firstSelectedId)
        if (firstLineIndex == null) return
        const targetLine = allLines.at(firstLineIndex - 1)
        if (targetLine == null || targetLine.content === null) return
        afterNavigate(targetLine.id)
      }
      return
    }

    // TOC mode: navigate to next/prev toc entry at same level that has commentary
    const candidates = selectedLineId.value == null ? null : await tocCandidates(selectedLineId.value, direction === 'next' ? 'next' : 'previous')
    if (candidates) {
      const entry = await findTocCommentarySection(bookId, commentaryBookId, direction === 'next' ? 'next' : 'previous', candidates)
      if (entry == null || entry.lineId == null) return
      afterNavigate(entry.lineId)
      return
    }

    // Normal mode: navigate to next/prev line with commentary for this book
    const currentLineIndex = selectedLineId.value == null ? undefined : lines().indexOfId(selectedLineId.value)
    if (currentLineIndex == null) return
    const fn = direction === 'next' ? findNextCommentarySection : findPrevCommentarySection
    const result = await fn(bookId, commentaryBookId, currentLineIndex)
    if (result == null) return
    afterNavigate(result.id)
  }

  return { onNavigateSection }
}
