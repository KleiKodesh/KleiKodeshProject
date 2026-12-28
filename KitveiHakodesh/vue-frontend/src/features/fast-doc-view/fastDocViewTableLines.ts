/**
 * Up / Down in a table, as Word and LibreOffice move: from a cell's last (first) line to the cell under (over) it, at the
 * same place across; from the last (first) row out of the table, to the paragraph after (before) it. The browser's own
 * "line" move goes over the cells in document order: Down went to the next cell of the same row.
 * Only the caret's cell, the row it goes to and one line of text are measured.
 */
import { domOffset, domPosition } from '@/features/notebooks/notebookDomText'
import { caretBox, isSameLine, markLinePlace, nearestOnLine } from './fastDocViewCaretLines'
import { nextCharLength, prevCharLength } from './fastDocViewGraphemes'
import { awayFrom, cellOver, cellsIn, type Cell, type Row } from './fastDocViewTableGrid'

const PARAGRAPHS = 'p, h1, h2, h3, h4, h5, h6'
const elementOf = (node: Node) => node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement

/** The text positions of a paragraph, a character (grapheme) at a time, from its start or its end. */
function* positionsOf(paragraph: Element, fromEnd: boolean): Generator<[Node, number]> {
  const mark = markLinePlace(paragraph)
  if (mark && fromEnd) yield mark
  const walker = paragraph.ownerDocument.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  while (walker.nextNode()) if (!walker.currentNode.parentElement?.closest('[contenteditable="false"]')) texts.push(walker.currentNode as Text)
  for (const text of fromEnd ? texts.reverse() : texts) {
    const length = text.data.length
    for (let at = fromEnd ? length : 0; ; at += fromEnd ? -Math.max(1, prevCharLength(text.data, at)) : Math.max(1, nextCharLength(text.data, at))) {
      yield [text, at]
      if (fromEnd ? at <= 0 : at >= length) break
    }
  }
  if (mark && !fromEnd) yield mark
}

/** Whether the caret's line is the paragraph's last (first) one. */
function isOnEdgeLine(paragraph: Element, box: DOMRect, last: boolean): boolean {
  for (const [node, offset] of positionsOf(paragraph, last)) {
    const edge = caretBox(node, offset)
    if (edge) return isSameLine(box, edge, paragraph)
  }
  return true
}

/** The text offset in `root` nearest to `x` on the first (last) line of `paragraph`. */
export function offsetAt(root: HTMLElement, paragraph: Element, x: number, lastLine: boolean): number {
  for (const [node, offset] of positionsOf(paragraph, lastLine)) {
    if (!caretBox(node, offset)) continue
    const nearest = nearestOnLine(node, offset, x)
    return domOffset(root, nearest.node, nearest.offset)
  }
  return domOffset(root, paragraph, 0)
}

export type TableLineStep =
  /** The caret has a line to go to inside its own cell (paragraph): the browser's move. */
  | { to: 'native' }
  /** A paragraph of the same block, by the text offset of its start. */
  | { to: 'paragraph'; start: number }
  /** Out of its cell, with a selection: over cells (useFastDocViewCellSelection.ts). */
  | { to: 'cells' }
  /** Out of the block. */
  | { to: 'out' }

const paragraphOfCell = (cell: Element, last: boolean) => [...cell.querySelectorAll(PARAGRAPHS)].at(last ? -1 : 0) ?? null

/** Where Up / Down goes from a caret at (node, offset) of `root`, a table block's text root. `x`: the place across to keep (LibreOffice goes from the middle of the cell left, trvlfrm.cxx lcl_UpDown; VS Code keeps the caret's own, cursor.ts leftoverVisibleColumns). */
export function tableLineStep(root: HTMLElement, node: Node, offset: number, down: boolean, x: number, extend: boolean): TableLineStep {
  const paragraph = elementOf(node)?.closest(PARAGRAPHS)
  const box = caretBox(node, offset)
  if (!paragraph || !box || !root.contains(paragraph)) return { to: 'native' }
  if (!isOnEdgeLine(paragraph, box, down)) return { to: 'native' }
  const toParagraph = (to: Element): TableLineStep => ({ to: 'paragraph', start: domOffset(root, to, 0) })
  let cell = paragraph.closest<Cell>('td, th')
  let from: Element = paragraph
  while (cell && root.contains(cell)) {
    // another paragraph of the cell (a table in the cell: its first (last) row's cell under the caret)
    const own = [...cell.querySelectorAll(PARAGRAPHS)].filter((one) => !from.contains(one))
    const next = down ? own.find((one) => from.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING)
      : own.filter((one) => from.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_PRECEDING).at(-1)
    if (next) {
      let nested = next.closest('table')
      while (nested && nested.parentElement?.closest('td, th') !== cell) nested = nested.parentElement?.closest('table') ?? null
      if (nested && extend) return { to: 'cells' }
      if (nested && cell.contains(nested)) return toParagraph(edgeRowParagraph(nested, x, !down) ?? next)
      return toParagraph(next)
    }
    if (extend) return { to: 'cells' }
    const table = cell.closest('table')
    if (!table) break
    const to = cellOver(cell, down, x), into = to && paragraphOfCell(to, !down)
    if (into) return toParagraph(into)
    from = table
    cell = table.parentElement?.closest<Cell>('td, th') ?? null
  }
  return { to: 'out' }
}

/** The paragraph a caret coming from outside `table` lands in: of the first (`last`: the last) row's cell at `x`. */
export function edgeRowParagraph(table: HTMLTableElement, x: number, last: boolean): Element | null {
  const rows = table.querySelectorAll<Row>(':scope > tr, :scope > tbody > tr'), cells = rows.length ? cellsIn(rows[last ? rows.length - 1 : 0]!) : []
  const cell = cells.length ? cells.reduce((best, one) => awayFrom(one, x) < awayFrom(best, x) ? one : best) : null
  return cell ? paragraphOfCell(cell, last) : null
}

/** Whether a caret in a body paragraph is on its last (first) line: the next line down (up) is the next block's. */
export function isOnBlockEdgeLine(root: HTMLElement, node: Node, offset: number, down: boolean): boolean {
  const box = caretBox(node, offset)
  return !!box && root.contains(node) && isOnEdgeLine(root.querySelector(PARAGRAPHS) ?? root, box, down)
}

/** The paragraph of `root` whose text starts at `start`. */
export function paragraphAt(root: HTMLElement, start: number): Element | null {
  const at = domPosition(root, start)
  if (!at) return [...root.querySelectorAll(PARAGRAPHS)].at(-1) ?? null      // the last one, empty: no position there
  return elementOf(at.node)?.closest(PARAGRAPHS) ?? null
}
