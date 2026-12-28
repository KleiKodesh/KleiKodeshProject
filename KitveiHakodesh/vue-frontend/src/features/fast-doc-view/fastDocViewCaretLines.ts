/**
 * Where a caret position is drawn, and the lines around it. A page of the Pages view holds its first and last paragraphs
 * whole and the blocks after its end too, hidden beside it (pagedFlow.ts), and the browser's caret goes into those: a move
 * over a page's edge is made from the drawn lines here, as VS Code moves by view lines (cursorMoveOperations.ts vertical).
 */
import { FAST_DOC_VIEW_BREAK_SELECTOR, LAST_LINE_CLASS, PAGE_BREAK_JOINED_SELECTOR, PAGE_LAST_MARK_LINE, PAGE_MARK_LINE_CLASS } from './fastDocViewEditableParts'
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
  // before a break the pages hide: the place after it
  const hidden = node.nodeType === Node.ELEMENT_NODE && node.childNodes[offset]
  if (hidden && hidden.nodeType === Node.ELEMENT_NODE && (hidden as Element).matches(PAGE_BREAK_JOINED_SELECTOR)) {
    const text = textsFrom(elementOf(node)!, hidden, true).next().value
    if (text) return caretBox(text, 0)
  }
  const paragraph = elementOf(node)?.closest(PARAGRAPHS)
  // beside a break: the line drawn for the paragraph's mark
  const marked = (node.nodeType === Node.TEXT_NODE ? [node.previousSibling] : [node.childNodes[offset - 1], node.childNodes[offset]])
    .find((one): one is Element => one?.nodeType === Node.ELEMENT_NODE && (one as Element).matches(`.${PAGE_MARK_LINE_CLASS}, .${LAST_LINE_CLASS}`))
  const rect = (marked ?? paragraph)?.getClientRects()[0]
  if (!paragraph || !rect?.height) return null
  return new DOMRect(isRtl(paragraph) ? rect.right : rect.left, rect.top, 0, rect.height)
}

/** Two boxes on one drawn line (the column of a page they are in told apart by the paragraph's own boxes, `parts`). */
export function isSameLine(a: DOMRect, b: DOMRect, paragraph: Element, parts: readonly DOMRect[] = [...paragraph.getClientRects()]): boolean {
  if (Math.abs(a.top + a.bottom - b.top - b.bottom) / 2 > Math.max(a.height, b.height) / 2) return false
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
  const last = paragraph.querySelector(`.${LAST_LINE_CLASS}`)
  if (last) return [last.parentNode!, [...last.parentNode!.childNodes].indexOf(last as ChildNode)]
  const line = paragraph.querySelector(PAGE_LAST_MARK_LINE)
  if (!line?.previousElementSibling?.matches(FAST_DOC_VIEW_BREAK_SELECTOR)) return null
  return [line.parentNode!, [...line.parentNode!.childNodes].indexOf(line) + 1]
}

/** The texts of `paragraph` from a position in it on (backward: before it), each with the offset it is entered at. */
function* textsFromPosition(paragraph: Element, node: Node, offset: number, forward: boolean): Generator<[Text, number]> {
  const isTyped = (one: Node) => one.nodeType === Node.TEXT_NODE && !one.parentElement?.closest('[contenteditable="false"]')
  const enter = (text: Text): [Text, number] => [text, forward ? 0 : text.data.length]
  let from = node
  if (node.nodeType === Node.TEXT_NODE) yield [node as Text, offset]
  // between nodes: walked from the node the place is before
  else if (node.childNodes[offset]) { from = node.childNodes[offset]!; if (forward && isTyped(from)) yield enter(from as Text) }
  else if (forward) return
  else { while (from.lastChild) from = from.lastChild; if (from !== node && isTyped(from)) yield enter(from as Text) }
  for (const text of textsFrom(paragraph, from, forward)) yield enter(text)
}

/** The next caret place (grapheme) of `data` after `at`, and the one at or before it. */
const placeAfter = (data: string, at: number) => Math.min(data.length, at + Math.max(1, nextCharLength(data, at)))
export function placeAtOrBefore(data: string, at: number): number {
  if (at <= 0 || at >= data.length) return Math.max(0, Math.min(at, data.length))
  // (between the halves of one letter the length before it is not known: the rest of a joined emoji would be taken for one)
  if (/[\uDC00-\uDFFF]/.test(data[at]!) && /[\uD800-\uDBFF]/.test(data[at - 1]!)) at--
  const before = at - Math.max(1, prevCharLength(data, at))
  return placeAfter(data, before) === at ? at : before
}

/**
 * How far the drawn line goes on in `text` from the place `from` on it: the last place on it and the first one off it (null:
 * the text ends on the line). By steps that double, then by halving: a line is a run of the text's places, so a few boxes tell.
 */
function lineEdge(text: Text, from: number, forward: boolean, isOn: (text: Text, at: number) => boolean): { on: number; off: number | null } {
  const data = text.data, end = forward ? data.length : 0
  let on = from, off: number | null = null
  for (let step = 32; on !== end && off === null; step *= 2) {
    const to = forward ? Math.max(placeAfter(data, on), placeAtOrBefore(data, on + step)) : placeAtOrBefore(data, on - step)
    if (isOn(text, to)) on = to
    else off = to
  }
  while (off !== null) {
    const low = Math.min(on, off), middle = Math.max(placeAfter(data, low), placeAtOrBefore(data, (on + off) >> 1))
    if (middle >= Math.max(on, off)) break
    if (isOn(text, middle)) on = middle
    else off = middle
  }
  return { on, off }
}

/**
 * The drawn line `line` from a position on it to its end (start): the parts of the texts on it, and the first position off it, if any.
 * The place of a paragraph's mark after its last break is a position too, the last one.
 */
function lineFrom(paragraph: Element, node: Node, offset: number, forward: boolean, line: DOMRect, parts: readonly DOMRect[]) {
  // (a place without a box, in what is not drawn, is no line's: passed over)
  const isOn = (one: Node, at: number) => { const box = drawnCaretBox(one, at, parts); return !box || isSameLine(line, box, paragraph, parts) }
  const texts: { text: Text; from: number; to: number }[] = []
  let isFirst = node.nodeType === Node.TEXT_NODE
  for (const [text, from] of textsFromPosition(paragraph, node, offset, forward)) {
    if (!isFirst && !isOn(text, from)) return { texts, off: { node: text as Node, offset: from } }
    isFirst = false
    const { on, off } = lineEdge(text, from, forward, isOn)
    texts.push({ text, from: Math.min(from, on), to: Math.max(from, on) })
    if (off !== null) return { texts, off: { node: text as Node, offset: off } }
  }
  const mark = forward ? markLinePlace(paragraph) : null
  if (!mark) return { texts, off: null }
  const range = paragraph.ownerDocument.createRange()
  range.setStart(...mark)
  if (range.comparePoint(node, offset) !== -1) return { texts, off: null }
  return isOn(...mark) ? { texts, off: null, mark } : { texts, off: { node: mark[0], offset: mark[1] } }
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
export function drawnCaretBox(node: Node, offset: number, parts?: readonly DOMRect[]): DOMRect | null {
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
  if (!next?.height || !next.width || isSameLine(box, next, paragraph, parts)) return box
  return new DOMRect(isRtl(paragraph) ? next.right : next.left, next.top, 0, next.height)
}

/**
 * Whether the page plainly shows the paragraph's next (previous) line too: there is room for more than a line below (above)
 * `line` in the part of the paragraph it is drawn in and on the page. False near an edge, where the lines are to be looked at.
 */
export function hasLineBeside(node: Node, line: DOMRect, page: DOMRect, down: boolean): boolean {
  const paragraph = paragraphOf(node)
  const parts = [...paragraph?.getClientRects() ?? []]
  const isIn = (rect: DOMRect, box: DOMRect) => box.left >= rect.left - 2 && box.left <= rect.right + 2 && box.top >= rect.top - 2 && box.bottom <= rect.bottom + 2
  const part = parts.find((rect) => isIn(rect, line))
  if (!paragraph || !part) return false
  // a part that goes on to the next page may end with a line's room or two left empty (widow control)
  const room = (down && part !== parts.at(-1) ? 2 : 1) * Math.max(2 * line.height, parseFloat(paragraph.ownerDocument.defaultView!.getComputedStyle(paragraph).lineHeight) || 0)
  let end = down ? Math.min(part.bottom, page.bottom) : Math.max(part.top, page.top)
  // a break in this part ends its lines there: it leaves the rest of the page empty inside the paragraph's box. The break that ends
  // the part itself stands at the next one's top (pagedFlow.ts, break-before: column): the last line is not known from here
  const onward = down ? parts[parts.indexOf(part) + 1] : undefined
  for (const mark of paragraph.querySelectorAll(FAST_DOC_VIEW_BREAK_SELECTOR)) {
    const box = mark.getClientRects()[0]
    if (box && onward && isIn(onward, box) && box.top <= onward.top + 2) return false
    if (!box || !isIn(part, box)) continue
    if (down && box.top >= line.top + line.height / 2) end = Math.min(end, box.top)
    else if (!down && box.bottom <= line.top + line.height / 2) end = Math.max(end, box.bottom)
  }
  return down ? end - line.bottom > room : line.top - end > room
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
  const parts = [...paragraph.getClientRects()]
  const own = drawnCaretBox(node, offset, parts)
  if (own && down && !isSameLine(line, own, paragraph, parts)) return { node, offset }
  return lineFrom(paragraph, node, offset, down, line, parts).off
}

/**
 * The position nearest to `x` on the line of the position given. Found from the boxes of parts of the line, halved: a line may
 * hold text of both directions, so the places are not in order across, but the halves' boxes tell which holds `x`.
 * (LibreOffice asks the frame's line for the place at a point, itrcrsr.cxx SwTextCursor::GetModelPositionForViewPoint, portion by portion.)
 */
export function nearestOnLine(node: Node, offset: number, x: number): { node: Node; offset: number } {
  const paragraph = paragraphOf(node)
  const parts = [...paragraph?.getClientRects() ?? []]
  const line = drawnCaretBox(node, offset, parts)
  let best = { node, offset }
  if (!paragraph || !line) return best
  let distance = Math.abs(line.left - x)
  const consider = (one: Node, at: number) => {
    const box = drawnCaretBox(one, at, parts)
    if (box && Math.abs(box.left - x) < distance && isSameLine(line, box, paragraph, parts)) { distance = Math.abs(box.left - x); best = { node: one, offset: at } }
  }
  const range = paragraph.ownerDocument.createRange()
  /** How far `x` is from what is drawn of a part of a text. */
  const away = (text: Text, from: number, to: number) => {
    range.setStart(text, from)
    range.setEnd(text, to)
    return Math.min(...[...range.getClientRects()].map((box) => Math.max(box.left - x, x - box.right, 0)), Number.POSITIVE_INFINITY)
  }
  const onward = lineFrom(paragraph, node, offset, true, line, parts)
  let near: { text: Text; from: number; to: number } | null = null, least = Number.POSITIVE_INFINITY
  for (const part of [...onward.texts, ...lineFrom(paragraph, node, offset, false, line, parts).texts]) {
    if (part.from === part.to) { consider(part.text, part.from); continue }
    const far = away(part.text, part.from, part.to)
    if (far < least) { near = part; least = far }
  }
  if (near) {
    let { from, to } = near
    const { text } = near
    for (;;) {
      const middle = Math.max(placeAfter(text.data, from), placeAtOrBefore(text.data, (from + to) >> 1))
      if (middle >= to) break
      if (away(text, from, middle) <= away(text, middle, to)) to = middle
      else from = middle
    }
    consider(text, from)
    consider(text, to)
  }
  if (onward.mark) consider(...onward.mark)
  return best
}
