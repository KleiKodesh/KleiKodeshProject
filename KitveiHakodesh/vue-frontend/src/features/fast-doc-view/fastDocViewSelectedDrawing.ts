/**
 * What is selected, taken from the drawing. A page of the Pages view holds its first and last paragraphs whole, their other lines hidden,
 * and the blocks after its end; between two pages stand a footer and a header. So a range over two pages holds text that is
 * not selected, and the paragraph the page's edge cuts twice.
 */
import { removePageDrawing } from '@fast-doc-view-paged'
import { domOffset, domPosition } from '@/features/notebooks/notebookDomText'
import { BLOCK_ROW, isOverRows, rowBlock } from './fastDocViewEditableParts'

const rowOf = (node: Node) => (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest<HTMLElement>(BLOCK_ROW) ?? null

/** `range`, whose ends stand in two copies of one block, inside the copy its end is in. */
export function rangeInOneCopy(range: Range, first: HTMLElement, last: HTMLElement): Range {
  const inside = range.cloneRange()
  const start = domPosition(last, domOffset(first, range.startContainer, range.startOffset))
  if (start) inside.setStart(start.node, start.offset)
  else inside.collapse(false)
  return inside
}

/** The drawn part of what `range` selects, each block once, in an element of its own (blocks that are not drawn are left out). */
export function selectedDrawing(range: Range): HTMLElement {
  const holder = range.startContainer.ownerDocument!.createElement('div')
  const first = rowOf(range.startContainer), last = rowOf(range.endContainer)
  if (!first || !last || !isOverRows(range)) { holder.append(range.cloneContents()); return holder }
  const start = rowBlock(first), end = rowBlock(last)
  if (start === end) holder.append(rangeInOneCopy(range, first, last).cloneContents())
  else {
    const head = range.cloneRange(), tail = range.cloneRange()
    head.setEnd(first, first.childNodes.length)
    tail.setStart(last, 0)
    const between = new Map<number, HTMLElement>()
    const root = range.commonAncestorContainer as Element
    for (const row of root.querySelectorAll<HTMLElement>(BLOCK_ROW)) {
      const block = rowBlock(row)
      if (block > start && block < end && !between.has(block)) between.set(block, row)
    }
    const add = (content: Node) => { const part = holder.ownerDocument.createElement('div'); part.append(content); holder.append(part) }
    add(head.cloneContents())
    for (const [, row] of [...between].sort(([a], [b]) => a - b)) add(row.cloneNode(true))
    add(tail.cloneContents())
  }
  removePageDrawing(holder)
  return holder
}
