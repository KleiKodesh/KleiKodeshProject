/**
 * Where a caret position is drawn, and the lines around it. A page of the Pages view holds its first and last paragraphs
 * whole and the blocks after its end too, hidden beside it (pagedFlow.ts), and the browser's caret goes into those: a move
 * over a page's edge is made from the drawn lines here, as VS Code moves by view lines (cursorMoveOperations.ts vertical).
 */
import { FAST_DOC_VIEW_BREAK_SELECTOR, PAGE_LAST_MARK_LINE, PAGE_MARK_LINE_CLASS } from './fastDocViewEditableParts'
import { nextCharLength, prevCharLength } from './fastDocViewGraphemes'

const PARAGRAPHS = 'p, h1, h2, h3, h4, h5, h6'
const elementOf = (node: Node) => node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
const isRtl = (element: Element) => element.ownerDocument.defaultView!.getComputedStyle(element).direction === 'rtl'
export const paragraphOf = (node: Node) => elementOf(node)?.closest<HTMLElement>(PARAGRAPHS) ?? null

/**
 * The box of a caret position: its own, or an empty paragraph's start edge (right to left: its right one). Where a line wraps
 * one position has two boxes, the line's end first and then the next line's start: this is the first (drawnCaretBox: the second).
 */
export function caretBox(node: Node, offset: number): DOMRect | null {
  const range = node.ownerDocument!.createRange()
  range.setStart(node, offset)
  const own = range.getClientRects()[0]
  if (own) return own.width || own.height ? own : null
  const paragraph = elementOf(node)?.closest(PARAGRAPHS)
  // beside a break: the line a page draws for the paragraph's mark
  const marked = (node.nodeType === Node.TEXT_NODE ? [node.previousSibling] : [node.childNodes[offset - 1], node.childNodes[offset]])
    .find((one): one is Element => one?.nodeType === Node.ELEMENT_NODE && (one as Element).classList.contains(PAGE_MARK_LINE_CLASS))
  const rect = (marked ?? paragraph)?.getClientRects()[0]
  if (!paragraph || !rect?.height) return null
  return new DOMRect(isRtl(paragraph) ? rect.right : rect.left, rect.top, 0, rect.height)
}

/** Two boxes on one drawn line (the column of a page they are in told apart by the paragraph's own boxes). */
export function isSameLine(a: DOMRect, b: DOMRect, paragraph: Element): boolean {
  if (Math.abs(a.top + a.bottom - b.top - b.bottom) / 2 > Math.max(a.height, b.height) / 2) return false
  const parts = [...paragraph.getClientRects()]
  const partOf = (box: DOMRect) => parts.findIndex((part) => box.left >= part.left - 2 && box.left <= part.right + 2 && box.top >= part.top - 2 && box.top <= part.bottom + 2)
  return parts.length < 2 || partOf(a) === partOf(b)
}

/** The text nodes of `paragraph` from `node` on (backward: before it), the locked parts left out. */
function* textsFrom(paragraph: Element, node: Node, forward: boolean): Generator<Text> {
  const walker = paragraph.ownerDocument.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
  walker.currentNode = node
  for (let next = forward ? walker.nextNode() : walker.previousNode(); next; next = forward ? walker.nextNode() : walker.previousNode())
    if (!next.parentElement?.closest('[contenteditable="false"]')) yield next as Text
}

/** The place after the break that ends `paragraph`, on the line drawn for its mark (no text node is there), or null. */
export function markLinePlace(paragraph: Element): [Node, number] | null {
  const line = paragraph.querySelector(PAGE_LAST_MARK_LINE)
  if (!line?.previousElementSibling?.matches(FAST_DOC_VIEW_BREAK_SELECTOR)) return null
  return [line.parentNode!, [...line.parentNode!.childNodes].indexOf(line) + 1]
}

/** The caret positions of `paragraph` after (before) one in it, a character (grapheme) at a time, its mark's line last. */
function* positionsFrom(paragraph: Element, node: Node, offset: number, forward: boolean): Generator<[Node, number]> {
  const mark = markLinePlace(paragraph)
  const range = mark && paragraph.ownerDocument.createRange()
  range?.setStart(...mark!)
  const isBeforeMark = range?.comparePoint(node, offset) === -1
  yield* textPositionsFrom(paragraph, node, offset, forward)
  if (mark && forward && isBeforeMark) yield mark
}
function* textPositionsFrom(paragraph: Element, node: Node, offset: number, forward: boolean): Generator<[Text, number]> {
  function* inText(text: Text, from: number): Generator<[Text, number]> {
    let at = from
    while (forward ? at < text.data.length : at > 0) {
      at += forward ? Math.max(1, nextCharLength(text.data, at)) : -Math.max(1, prevCharLength(text.data, at))
      yield [text, at]
    }
  }
  let from = node
  if (node.nodeType === Node.TEXT_NODE) yield* inText(node as Text, offset)
  // between nodes: walked from the node the place is before
  else if (node.childNodes[offset]) from = node.childNodes[offset]!
  else if (forward) return
  else { let last: Node = node; while (last.lastChild) last = last.lastChild; from = last; if (last.nodeType === Node.TEXT_NODE && last !== node && !last.parentElement?.closest('[contenteditable="false"]')) yield* inText(last as Text, (last as Text).data.length) }
  if (forward && from !== node && from.nodeType === Node.TEXT_NODE) yield* inText(from as Text, 0)
  for (const text of textsFrom(paragraph, from, forward)) {
    const edge = forward ? 0 : text.data.length
    yield [text, edge]
    yield* inText(text, edge)
  }
}

/** The text that goes on right after the text node `node`, or null: a line or page break, or nothing, comes first. */
function textRightAfter(paragraph: Element, node: Node): Text | null {
  const walker = paragraph.ownerDocument.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  walker.currentNode = node
  for (let next = walker.nextNode(); next; next = walker.nextNode()) {
    if (next.nodeType === Node.ELEMENT_NODE) { if ((next as Element).matches(`br, ${FAST_DOC_VIEW_BREAK_SELECTOR}`)) return null }
    else if ((next as Text).data && !next.parentElement?.closest('[contenteditable="false"]')) return next as Text
  }
  return null
}

/**
 * The box the browser draws the caret of a position in. Where a line wraps, one position is the end of a line and the start
 * of the next; a range's box is the first, a caret put there is drawn at the second.
 */
export function drawnCaretBox(node: Node, offset: number): DOMRect | null {
  const box = caretBox(node, offset)
  const paragraph = paragraphOf(node)
  if (!box || !paragraph || node.nodeType !== Node.TEXT_NODE) return box
  const text = offset < (node as Text).data.length ? node as Text : textRightAfter(paragraph, node)
  if (!text?.data.length) return box
  const at = text === node ? offset : 0
  const range = text.ownerDocument.createRange()
  range.setStart(text, at)
  range.setEnd(text, Math.min(text.data.length, at + Math.max(1, nextCharLength(text.data, at))))
  const next = range.getClientRects()[0]
  // (a line break's own character has no box on the line after it)
  if (!next?.height || !next.width || isSameLine(box, next, paragraph)) return box
  return new DOMRect(isRtl(paragraph) ? next.right : next.left, next.top, 0, next.height)
}

/**
 * Whether the page plainly shows the paragraph's next (previous) line too: there is room for more than a line below (above)
 * `line` in the part of the paragraph it is drawn in and on the page. False near an edge, where the lines are to be looked at.
 */
export function hasLineBeside(node: Node, line: DOMRect, page: DOMRect, down: boolean): boolean {
  const paragraph = paragraphOf(node)
  // (a break leaves the rest of the page empty inside the paragraph's box)
  if (paragraph?.querySelector(FAST_DOC_VIEW_BREAK_SELECTOR)) return false
  const parts = [...paragraph?.getClientRects() ?? []]
  const part = parts.find((rect) => line.left >= rect.left - 2 && line.left <= rect.right + 2 && line.top >= rect.top - 2 && line.bottom <= rect.bottom + 2)
  if (!paragraph || !part) return false
  // a part that goes on to the next page may end with a line's room or two left empty (widow control)
  const room = (down && part !== parts.at(-1) ? 2 : 1) * Math.max(2 * line.height, parseFloat(paragraph.ownerDocument.defaultView!.getComputedStyle(paragraph).lineHeight) || 0)
  return down ? Math.min(part.bottom, page.bottom) - line.bottom > room : line.top - Math.max(part.top, page.top) > room
}

/**
 * How far down (up) from the block `root` its page plainly shows text only, as a screen y: its last (first) paragraph before
 * a table, the line of a paragraph's mark or what the page hides. A move by lines short of there is the browser's.
 */
export function shownTextEdge(root: HTMLElement, page: DOMRect, down: boolean): number | null {
  let edge: number | null = null
  for (let block: Element | null = root; block; block = down ? block.nextElementSibling : block.previousElementSibling) {
    const paragraph = block.querySelector(PARAGRAPHS)
    if (!paragraph || block.querySelector(`td, .${PAGE_MARK_LINE_CLASS}, ${FAST_DOC_VIEW_BREAK_SELECTOR}`)) break
    const parts = [...paragraph.getClientRects()]
    const shown = parts.filter((part) => part.left < page.right && part.right > page.left && part.bottom > page.top && part.top < page.bottom)
    if (shown.length !== 1) break
    edge = down ? Math.min(shown[0]!.bottom, page.bottom) : Math.max(shown[0]!.top, page.top)
    if (parts.length > 1 || shown[0]!.top < page.top - 2 || shown[0]!.bottom > page.bottom + 2) break      // goes on to another page
  }
  return edge
}

/** The first position after (before) the line `line` of the paragraph, from a position on it, or null: it is the last (first) line. */
export function positionOffLine(node: Node, offset: number, line: DOMRect, down: boolean): { node: Node; offset: number } | null {
  const paragraph = paragraphOf(node)
  if (!paragraph) return null
  const own = drawnCaretBox(node, offset)
  if (own && down && !isSameLine(line, own, paragraph)) return { node, offset }
  for (const [text, at] of positionsFrom(paragraph, node, offset, down)) {
    const box = drawnCaretBox(text, at)
    if (box && !isSameLine(line, box, paragraph)) return { node: text, offset: at }
  }
  return null
}

/** The position nearest to `x` on the line of the position given. */
export function nearestOnLine(node: Node, offset: number, x: number): { node: Node; offset: number } {
  const paragraph = paragraphOf(node)
  const line = drawnCaretBox(node, offset)
  let best = { node, offset }
  if (!paragraph || !line) return best
  let distance = Math.abs(line.left - x)
  for (const forward of [true, false]) for (const [text, at] of positionsFrom(paragraph, node, offset, forward)) {
    const box = drawnCaretBox(text, at)
    if (!box) continue
    if (!isSameLine(line, box, paragraph)) break
    if (Math.abs(box.left - x) < distance) { distance = Math.abs(box.left - x); best = { node: text, offset: at } }
  }
  return best
}
