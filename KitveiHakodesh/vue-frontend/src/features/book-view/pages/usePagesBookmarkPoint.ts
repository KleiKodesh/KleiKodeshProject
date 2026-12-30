// A bookmark's or a note's exact point on the Pages view: the lines view's rules (useBookViewLinesBookmarkPoint - letters
// counted, never raw characters; a note's offsets without nikud and teamim), on page lines. A line cut by a page edge is
// drawn twice (each copy clipped to its part): the point is taken in the copy where it is SHOWN.
import { textRootOfRow } from '../lines/seifLabel'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { caretAt, positionAtLetterCount, positionAtStrippedOffset } from '../lines/useBookViewLinesBookmarkPoint'
import { countLetters, rowOf, selectionPointInRow, snippetOf, SNIPPET_LENGTH, textBefore, type BookViewLinesBookmarkPoint } from '../lines/bookmarkPoint'
import { LINK_PASSAGE_CLASS } from '../lines/linkPassage'
import { rangeInOneCopy } from '../lines/splitLineCopies'

export interface PagesBookmarkPointHost {
  container: () => HTMLElement | null
  /** Shows the line at the top (its page start). */
  jumpToLine: (lineIndex: number) => Promise<void> | undefined
  /** Brings a point of the shown pages to the top (PagedViewHost.revealRect). */
  revealRect: (rect: DOMRect) => void
}

/** Frames waited for a jumped-to line's page to fill (its text is fetched). */
const FILL_FRAMES = 120

export function usePagesBookmarkPoint(host: PagesBookmarkPointHost) {
  const hostWindow = useHostWindow()

  /** Every drawn copy of a line. */
  function copiesOf(lineIndex: number): HTMLElement[] {
    return [...(host.container()?.querySelectorAll<HTMLElement>(`[data-index="${lineIndex}"]`) ?? [])]
  }

  /**
   * Whether the rectangle shows inside its page's text area. A page's text runs on past the page in a hidden column to
   * the side (a cut line's rest, the lines filled ahead): those parts are inside the body's height but not its width.
   */
  function isShown(rect: DOMRect, row: HTMLElement): boolean {
    const body = row.closest<HTMLElement>('.paged-page-body')
    if (!body) return true
    const box = body.getBoundingClientRect()
    return rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1 && rect.left >= box.left - 1 && rect.right <= box.right + 1
  }

  /** The range `rangeIn` makes in the copy of the line where it SHOWS, once that page is drawn (pages fill after a jump). */
  function shownRange(lineIndex: number, rangeIn: (row: HTMLElement) => Range | null): Promise<{ range: Range; rect: DOMRect } | null> {
    return new Promise((resolve) => {
      let framesLeft = FILL_FRAMES
      const look = () => {
        for (const row of copiesOf(lineIndex)) {
          const range = rangeIn(row)
          if (!range) continue
          const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
          if (isShown(rect, row)) return resolve({ range, rect })
        }
        if (--framesLeft <= 0) return resolve(null)
        hostWindow.requestAnimationFrame(look)
      }
      look()
    })
  }

  /** Jumps to the line, then the range `rangeIn(row)` makes in the copy showing it to the top; selects it when `select`. */
  async function landRange(lineIndex: number, rangeIn: (row: HTMLElement) => Range | null, select: (range: Range) => boolean) {
    await host.jumpToLine(lineIndex)
    // Not shown on a drawn page (one page at a time, the word on the next page): the line's start stays at the top.
    const chosen = await shownRange(lineIndex, rangeIn)
    if (!chosen) return
    host.revealRect(chosen.rect)
    if (select(chosen.range)) {
      const selection = hostWindow.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(chosen.range)
    }
  }

  async function scrollToBookmarkPoint(lineIndex: number, letterOffset: number, selectionLetterCount = 0) {
    await landRange(lineIndex, (row) => {
      const start = positionAtLetterCount(row, letterOffset, 'start')
      if (!start) return null
      const range = row.ownerDocument.createRange()
      range.setStart(start.node, start.offset)
      const end = selectionLetterCount > 0 ? positionAtLetterCount(row, letterOffset + selectionLetterCount, 'end') : null
      if (end) range.setEnd(end.node, end.offset)
      else range.collapse(true)
      return range
    }, () => selectionLetterCount > 0)
  }

  /** The text a link opened, from its first marked word in the line. */
  async function scrollToLinkPassage(lineIndex: number) {
    await landRange(lineIndex, (row) => {
      const mark = row.querySelector(`.${LINK_PASSAGE_CLASS}`)
      if (!mark) return null
      const range = row.ownerDocument.createRange()
      range.selectNodeContents(mark)
      return range
    }, () => false)
  }

  async function scrollToNoteRange(lineIndex: number, startOffset: number, endOffset: number) {
    await landRange(lineIndex, (row) => {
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

  /** The selection (or the caret) in the pages; else the first word shown at the top of the first page in view. */
  function readBookmarkPoint(): BookViewLinesBookmarkPoint | null {
    const container = host.container()
    if (!container) return null
    const selection = hostWindow.getSelection()
    if (selection && selection.rangeCount > 0 && container.contains(selection.getRangeAt(0).startContainer)) {
      const point = selectionPointInRow(rangeInOneCopy(selection.getRangeAt(0)), container)?.point
      if (point) return point
    }
    const view = container.getBoundingClientRect()
    for (const body of container.querySelectorAll<HTMLElement>('.paged-page-body')) {
      const box = body.getBoundingClientRect()
      if (box.bottom <= view.top + 4 || box.top >= view.bottom) continue
      const caret = caretAt(container.ownerDocument, box.left + box.width / 2, Math.max(box.top, view.top) + 4)
      const row = caret ? rowOf(caret.node, container) : null
      if (!caret || !row) continue
      const rowText = textRootOfRow(row).textContent ?? ''
      let wordStart = textBefore(row, caret.node, caret.offset).length
      while (wordStart > 0 && !/\s/.test(rowText[wordStart - 1]!)) wordStart--
      return {
        lineIndex: Number(row.dataset.index),
        letterOffset: countLetters(rowText.slice(0, wordStart)),
        snippet: snippetOf(rowText.slice(wordStart, wordStart + SNIPPET_LENGTH * 2)),
      }
    }
    return null
  }

  return { scrollToBookmarkPoint, scrollToNoteRange, scrollToLinkPassage, readBookmarkPoint }
}
