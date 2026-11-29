import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
/**
 * A bookmark's exact point in the book view lines: a line plus a position in its text,
 * not just the line - a line can run for pages.
 *
 * Reading: the reader's text selection when it sits in the lines (the bookmark then
 * covers exactly that text), otherwise the word at the top of the view.
 * Restoring: the line is landed by the ONE line scroller, then nudged so the point sits
 * at the top edge, and a bookmarked selection is selected again.
 *
 * Positions count LETTERS AND DIGITS only, never raw characters. The rendered text is
 * the content after the clean-text options (nikud, teamim, punctuation, maqaf) and the
 * divine-name censor ran, and every one of those adds or drops marks and punctuation -
 * a raw character offset taken with nikud shown lands short once nikud is hidden. The
 * letters survive all of them, so a count of letters points at the same word either way.
 * Counting text nodes, not pixels, also makes it survive zoom and pane width.
 */
import type { WindowedScrollerApi } from 'vue-windowed-scroller'
import { SCROLL_LANDING_GAP_PX, SEARCH_BAR_INSET_PX } from './useBookViewLinesNavigation'
import {
  LETTER, SNIPPET_LENGTH, countLetters, rowOf, selectionPointInRow, snippetOf, textBefore,
  type BookViewLinesBookmarkPoint,
} from './bookmarkPoint'

export type { BookViewLinesBookmarkPoint }

/**
 * The DOM position of a letter count. 'start' = just before the next letter (where a
 * point or a selection begins), 'end' = just after the last counted one (where a
 * selection ends). Clamped to the row's end.
 */
function positionAtLetterCount(
  row: HTMLElement, letterCount: number, edge: 'start' | 'end',
): { node: Text; offset: number } | null {
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  let remaining = letterCount
  let last: Text | null = null
  for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
    const content = text.textContent ?? ''
    for (let index = 0; index < content.length; index++) {
      if (!LETTER.test(content[index]!)) continue
      if (edge === 'start' && remaining === 0) return { node: text, offset: index }
      remaining--
      if (edge === 'end' && remaining === 0) return { node: text, offset: index + 1 }
    }
    last = text
  }
  return last ? { node: last, offset: last.textContent?.length ?? 0 } : null
}

const MARK = /[֑-ׇ]/

/** The DOM position after `offset` characters that are not nikud / teamim; clamped to the end. */
function positionAtStrippedOffset(line: HTMLElement, offset: number): { node: Text; offset: number } | null {
  const walker = line.ownerDocument.createTreeWalker(line, NodeFilter.SHOW_TEXT)
  let remaining = offset
  let last: Text | null = null
  for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
    const content = text.textContent ?? ''
    for (let index = 0; index < content.length; index++) {
      if (MARK.test(content[index]!)) continue
      if (remaining === 0) return { node: text, offset: index }
      remaining--
    }
    last = text
  }
  return last ? { node: last, offset: last.textContent?.length ?? 0 } : null
}

function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const withPosition = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  const position = withPosition.caretPositionFromPoint?.(x, y)
  if (position) return { node: position.offsetNode, offset: position.offset }
  const range = document.caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}

export function useBookViewLinesBookmarkPoint(
  scroller: () => WindowedScrollerApi | null,
  searchBarVisible: () => boolean,
  scrollToLine: (lineIndex: number, options: { force?: boolean }) => Promise<boolean>,
  lineIndexForId: (lineId: number, fallbackLineIndex?: number) => Promise<number | undefined>,
) {
  const hostWindow = useHostWindow()
  function readSelectionPoint(scrollerElement: HTMLElement): BookViewLinesBookmarkPoint | null {
    const selection = hostWindow.getSelection()
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
    return selectionPointInRow(selection.getRangeAt(0), scrollerElement)?.point ?? null
  }

  function readTopOfViewPoint(scrollerElement: HTMLElement): BookViewLinesBookmarkPoint | null {
    const api = scroller()
    const reserved = searchBarVisible() ? SEARCH_BAR_INSET_PX : 0
    const first = api?.readFirstVisible(reserved + SCROLL_LANDING_GAP_PX + 4) ?? api?.readFirstVisible(0)
    if (!first) return null
    const row = api?.rowElement(first.index)
    if (!row) return { lineIndex: first.index, letterOffset: 0 }
    const rowText = row.textContent ?? ''
    const pointAt = (characterOffset: number): BookViewLinesBookmarkPoint => ({
      lineIndex: first.index,
      letterOffset: countLetters(rowText.slice(0, characterOffset)),
      snippet: snippetOf(rowText.slice(characterOffset, characterOffset + SNIPPET_LENGTH * 2)),
    })
    const scrollerRect = scrollerElement.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    // The first text line showing below the top edge (or the search bar), probed mid-row.
    const y = Math.max(rowRect.top, scrollerRect.top + reserved + SCROLL_LANDING_GAP_PX) + 4
    const caret = caretAt(rowRect.left + rowRect.width / 2, y)
    if (!caret || rowOf(caret.node, scrollerElement) !== row) return pointAt(0)
    // Back to the start of the word the caret landed in, so the point is a whole word.
    let wordStart = textBefore(row, caret.node, caret.offset).length
    while (wordStart > 0 && !/\s/.test(rowText[wordStart - 1]!)) wordStart--
    return pointAt(wordStart)
  }

  /** Where a bookmark made now should point. */
  function readBookmarkPoint(): BookViewLinesBookmarkPoint | null {
    const scrollerElement = scroller()?.scrollerElement
    if (!scrollerElement) return null
    return readSelectionPoint(scrollerElement) ?? readTopOfViewPoint(scrollerElement)
  }

  /**
   * Lands the line (found by id first: a version switch or a replaced library can move it to
   * another index, the stored index is only the fallback), then the range `rangeIn(row)` makes
   * at the top edge, and selects it when `select`. False = superseded or not found.
   */
  async function landRange(
    lineId: number, fallbackLineIndex: number | undefined,
    rangeIn: (row: HTMLElement) => Range | null, select: (range: Range) => boolean,
  ) {
    const lineIndex = await lineIndexForId(lineId, fallbackLineIndex)
    if (lineIndex == null) return
    // False when a later jump (another bookmark, the TOC, section keys) superseded this
    // landing: its follow-up must not act on that view. True = the row is mounted.
    if (!(await scrollToLine(lineIndex, { force: true }))) return
    const api = scroller()
    const scrollerElement = api?.scrollerElement
    const row = api?.rowElement(lineIndex)
    if (!scrollerElement || !row) return
    const range = rangeIn(row)
    if (!range) return

    const pointRect = range.getClientRects()[0] ?? range.getBoundingClientRect()
    const reserved = searchBarVisible() ? SEARCH_BAR_INSET_PX : 0
    const shift = pointRect.top - scrollerElement.getBoundingClientRect().top - reserved - SCROLL_LANDING_GAP_PX
    // Part of the landing (the scroller's nudge), so not taken for the reader moving.
    if (shift > 0) scroller()?.nudge(shift)
    if (select(range)) {
      const selection = hostWindow.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    }
  }

  /** Lands the bookmark's point at the top edge; reselects a bookmarked selection. */
  async function scrollToBookmarkPoint(
    lineId: number, fallbackLineIndex: number, letterOffset: number, selectionLetterCount = 0,
  ) {
    await landRange(lineId, fallbackLineIndex, (row) => {
      const start = positionAtLetterCount(row, letterOffset, 'start')
      if (!start) return null
      const range = row.ownerDocument.createRange()
      range.setStart(start.node, start.offset)
      const end = selectionLetterCount > 0
        ? positionAtLetterCount(row, letterOffset + selectionLetterCount, 'end')
        : null
      if (end) range.setEnd(end.node, end.offset)
      else range.collapse(true)
      return range
    }, () => selectionLetterCount > 0)
  }

  /**
   * Lands a user note's text and selects it. A note's offsets count the characters of the
   * line's text without nikud and teamim (U+0591-U+05C7), as the note was made
   * (useBookViewAnnotations' countStrippedOffset).
   */
  async function scrollToNoteRange(lineId: number, startOffset: number, endOffset: number) {
    await landRange(lineId, undefined, (row) => {
      const line = row.querySelector<HTMLElement>('.line') ?? row
      const start = positionAtStrippedOffset(line, startOffset)
      const end = positionAtStrippedOffset(line, Math.max(startOffset, endOffset))
      if (!start || !end) return null
      const range = row.ownerDocument.createRange()
      range.setStart(start.node, start.offset)
      range.setEnd(end.node, end.offset)
      return range
    }, (range) => !range.collapsed)
  }

  /** Where a point (line + letters before it) is on screen, while its row is drawn - the
   *  bookmark name popup points at it. Null when the row is not mounted. */
  function bookmarkPointRect(lineIndex: number, letterOffset: number): DOMRect | null {
    const row = scroller()?.rowElement(lineIndex)
    if (!row) return null
    const position = positionAtLetterCount(row, letterOffset, 'start')
    if (!position) return row.getBoundingClientRect()
    const range = row.ownerDocument.createRange()
    range.setStart(position.node, position.offset)
    range.collapse(true)
    return range.getClientRects()[0] ?? range.getBoundingClientRect()
  }

  return { readBookmarkPoint, scrollToBookmarkPoint, scrollToNoteRange, bookmarkPointRect }
}
