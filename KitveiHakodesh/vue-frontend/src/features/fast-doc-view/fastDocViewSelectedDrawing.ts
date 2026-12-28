/**
 * What is selected, taken from the drawing without anything a page adds to it (removePageDrawing). A page of the Pages view holds its first
 * and last paragraphs whole, their other lines hidden, and the blocks after its end; between two pages stand a footer and a header. So a
 * range over two pages holds text that is not selected, and the paragraph the page's edge cuts twice; and inside one page
 * the lines the page draws for its breaks. Every copy, drag, search and reading of the Pages view's text takes it from here.
 */
import { removePageDrawing } from '@fast-doc-view-paged'
import { htmlToPlainText } from '@/composables/useLineCopy'
import { domOffset, domPosition } from '@/features/notebooks/notebookDomText'
import { withBlanksKept } from './fastDocViewCopiedBlanks'
import { BLOCK_ROW, isOverRows, removeLastLines, rowBlock } from './fastDocViewEditableParts'
import { removePlaceMarks } from './fastDocViewPlaceMarks'

export interface DrawnPlace { node: Node; offset: number }

const elementOf = (node: Node) => node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
export const drawnRowOf = (node: Node) => elementOf(node)?.closest<HTMLElement>(BLOCK_ROW) ?? null

/** `place` of `row` in `copy`, a clone of it. */
function placeInClone(row: Element, copy: Element, { node, offset }: DrawnPlace): DrawnPlace {
  const path: number[] = []
  for (let at = node; at !== row; at = at.parentNode!) path.unshift([...at.parentNode!.childNodes].indexOf(at as ChildNode))
  return { node: path.reduce<Node>((at, index) => at.childNodes[index]!, copy), offset }
}

/** `copy` without what stands before `start` and after `end`: the paragraphs, runs and table cells around what is left stay. */
export function cutAround(copy: HTMLElement, start: DrawnPlace | null, end: DrawnPlace | null): void {
  const range = copy.ownerDocument.createRange()
  // the end first: `start` is before it, so its place holds
  if (end) {
    range.setStart(end.node, end.offset)
    range.setEnd(copy, copy.childNodes.length)
    range.deleteContents()
  }
  if (start) {
    range.setStart(copy, 0)
    range.setEnd(start.node, start.offset)
    range.deleteContents()
  }
}

/** `copy` without what only an edited page reads: the fillers that hold the empty line after a last break (another program would take one for a break more), and the marks of places. */
function withoutPageMarks(copy: HTMLElement): HTMLElement {
  removeLastLines(copy)
  removePlaceMarks(copy)
  return copy
}

/** The part of a drawn block from `start` to `end` (null: its own start or end), as the file draws it. `start` may stand in another page's copy of it. */
export function drawnPart(row: HTMLElement, start: DrawnPlace | null, end: DrawnPlace | null): HTMLElement {
  const copy = row.cloneNode(true) as HTMLElement
  const from = start && drawnRowOf(start.node)
  const startHere = !start || !from ? null
    : from === row ? placeInClone(row, copy, start)
      // (typing the other copy does not show yet: from the paragraph's start, never nothing)
      : domPosition(copy, domOffset(from, start.node, start.offset))
  cutAround(copy, startHere, end && placeInClone(row, copy, end))
  removePageDrawing(copy)
  withoutPageMarks(copy)
  // the row's own element is the page's (its place, its margin): what it holds is the block
  const part = copy.ownerDocument.createElement('div')
  part.append(...copy.childNodes)
  return part
}

/** The drawn part of what `range` selects, each block once, in an element of its own (blocks that are not drawn are left out). */
export function selectedDrawing(range: Range): HTMLElement {
  const holder = range.startContainer.ownerDocument!.createElement('div')
  const first = drawnRowOf(range.startContainer), last = drawnRowOf(range.endContainer)
  if (!first || !last || (!isOverRows(range) && !first.matches('.paged-block'))) { holder.append(range.cloneContents()); return withoutPageMarks(holder) }
  const start = { node: range.startContainer, offset: range.startOffset }, end = { node: range.endContainer, offset: range.endOffset }
  const from = rowBlock(first), to = rowBlock(last)
  if (from === to) {
    const part = drawnPart(last, start, end)
    // inside one cell: the cell's text, not a table around it
    const cells = [...part.querySelectorAll('td, th')]
    const isInCell = cells.every((cell, index) => index === 0 || cells[index - 1]!.contains(cell))
      && [start.node, end.node].every((node) => elementOf(node)?.closest('td, th'))
    if (isInCell && cells.length > 0) part.replaceChildren(...cells.at(-1)!.childNodes)
    holder.append(part)
    return holder
  }
  const between = new Map<number, HTMLElement>()
  for (const row of (range.commonAncestorContainer as Element).querySelectorAll<HTMLElement>(BLOCK_ROW)) {
    const block = rowBlock(row)
    if (block > from && block < to && !between.has(block)) between.set(block, row)
  }
  holder.append(drawnPart(first, start, null))
  for (const [, row] of [...between].sort(([a], [b]) => a - b)) holder.append(drawnPart(row, null, null))
  holder.append(drawnPart(last, null, end))
  return holder
}

/** The text of what `range` selects, a line each paragraph. */
export const selectedText = (range: Range) => htmlToPlainText(selectedDrawing(range).innerHTML, true)

const PARAGRAPH = 'p, h1, h2, h3, h4, h5, h6, li, .word-paragraph-block'
const LOOKS = ['font-family', 'font-size', 'font-weight', 'font-style', 'color'] as const

/** An element of the look the text at the start of `range` has: what it takes from outside a copy. */
function lookHolder(range: Range, tag: 'span' | 'div', from: Element): HTMLElement {
  const document = range.startContainer.ownerDocument!
  const whole = document.createElement(tag), looks = document.defaultView!.getComputedStyle(from)
  for (const look of LOOKS) whole.style.setProperty(look, looks.getPropertyValue(look))
  // what stands on the paragraph's element and is not inherited, only shown over its text
  if (tag === 'span') {
    whole.style.setProperty('white-space', 'pre-wrap')      // (a paragraph has it itself: withBlanksKept)
    const background = looks.getPropertyValue('background-color')
    if (looks.getPropertyValue('text-decoration-line') !== 'none') whole.style.setProperty('text-decoration', looks.getPropertyValue('text-decoration'))
    if (!/^(transparent|rgba\(.*, 0\))$/.test(background)) whole.style.setProperty('background-color', background)
  }
  return whole
}

/** Whole blocks of the service's HTML as a copy of `range` has them. */
export function copiedBlocks(range: Range, html: string): string {
  const whole = lookHolder(range, 'div', drawnRowOf(range.startContainer) ?? elementOf(range.startContainer)!).outerHTML
  const end = whole.lastIndexOf('</')
  return whole.slice(0, end) + withBlanksKept(html) + whole.slice(end)
}

/**
 * The HTML of a copy of `range`, `drawing` its blocks. The text's look stands on it where it comes from outside the copy, as the
 * browser's own copy has it. A part of one paragraph is a run and not a paragraph, over a page's edge too: put into a line it stays in the
 * line (useLineCopy.ts wrapRtlHtml, checked in Word; Chromium's own copy of one paragraph's text does the same).
 */
export function copiedHtml(range: Range, drawing: HTMLElement): string {
  const [first, last] = [range.startContainer, range.endContainer].map((node) => elementOf(node)?.closest<HTMLElement>(PARAGRAPH) ?? null)
  const [firstRow, lastRow] = [drawnRowOf(range.startContainer), drawnRowOf(range.endContainer)]
  const paragraphs = drawing.querySelectorAll(PARAGRAPH)
  const isRun = !!first && !!last && !!firstRow && !!lastRow && rowBlock(firstRow) === rowBlock(lastRow) && paragraphs.length === 1 && !drawing.querySelector('table')
  const whole = lookHolder(range, isRun ? 'span' : 'div', isRun ? first : firstRow ?? elementOf(range.startContainer)!)
  if (isRun) whole.append(...paragraphs[0]!.cloneNode(true).childNodes)
  // a block's own paragraph or table alone; inline content keeps its row's element (a line)
  else for (const row of drawing.cloneNode(true).childNodes) {
    if ((row as Element).tagName === 'DIV' && [...row.childNodes].every((one) => one.nodeType === Node.ELEMENT_NODE && (one as Element).matches('p, h1, h2, h3, h4, h5, h6, table, div, ul, ol, hr'))) whole.append(...row.childNodes)
    else whole.append(row.cloneNode(true))
  }
  return withBlanksKept(whole.outerHTML)
}
