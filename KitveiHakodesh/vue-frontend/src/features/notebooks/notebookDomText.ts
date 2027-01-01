/**
 * A paragraph's text as the editor counts it, read from its drawn HTML: text nodes as they are, a <br> as '\n'.
 * Edit offsets are offsets in this text; the editor edits a paragraph only when it equals the service's
 * paragraph text (so a list label, a field result or other drawn-only text never shifts an offset).
 *
 * Parts drawn, not typed (contenteditable="false", fastDocViewEditableParts: list labels, fields, note marks, pictures)
 * are not the paragraph's text and are skipped - except a tab's span, which is the tab character itself, and a page or
 * column break, which is one '\n' as a <br> is (every w:br is one character of the service's text, DocxRunEditor.Segments).
 * What the service counts no text for but gives a place (a picture, a note's mark, a symbol, a content control: PLACE_SELECTOR) has none here
 * either, whatever letters it shows; which side of one a place is on is told by a count beside the offset (placesBefore).
 * A field is one character too, U+FFFC, whatever it shows (the service's DocxNoteFields.FieldCharacter).
 *
 * A table's text is its cell paragraphs' texts in the order they are drawn, with one character between two of them:
 * PARAGRAPH_MARK inside one cell, CELL_MARK from a cell to the next (the service's DocxTableText counts the same). A content
 * control's own paragraphs count as one cell's.
 */

import { FAST_DOC_VIEW_BREAK_SELECTOR, FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR, FAST_DOC_VIEW_FIELD_CLASS, FAST_DOC_VIEW_RANGE_FIELD_CLASS, LAST_LINE_CLASS, MARK_LINE_CLASS, PAGE_BREAK_JOINED_SELECTOR, PAGE_MARK_LINE_CLASS, removeLastLines } from '@/features/fast-doc-view/fastDocViewEditableParts'
import { KEPT_PLACE_SELECTOR, PLACE_SELECTOR } from '@/features/fast-doc-view/fastDocViewPlaceMarks'
import { nextCharLength, prevCharLength } from '@/features/fast-doc-view/fastDocViewGraphemes'
import { drawOwnLines } from '@/features/fast-doc-view/fastDocViewFormatDrawing'
import { removePageDrawing } from '@fast-doc-view-paged'

/** A field, in the service's text (LibreOffice's CH_TXTATR_BREAKWORD). */
export const FIELD_CHARACTER = '\uFFFC'
/** For a thing with a place and no letter (ThingInText), where a text is read with them (LibreOffice's CH_TXTATR_BREAKWORD, hintids.hxx: a character no text holds). */
export const THING = '\u0001'
/** Between two paragraphs of one table cell. */
export const PARAGRAPH_MARK = '\r'
/** Between the last paragraph of a table cell and the first of the next (a nested table's cells too). */
export const CELL_MARK = '\x07'
const isMark = (char: string | undefined) => char === PARAGRAPH_MARK || char === CELL_MARK

/** Whether `text` (a part of a block's text) goes over a cell paragraph's edge. */
export const crossesCellParagraph = (text: string) => text.includes(PARAGRAPH_MARK) || text.includes(CELL_MARK)

/** The line `offset` is in: the cell paragraph of a table's text, the whole text of a paragraph. */
export function lineAround(text: string, offset: number): { start: number; end: number } {
  let start = Math.min(offset, text.length), end = start
  while (start > 0 && !isMark(text[start - 1])) start--
  while (end < text.length && !isMark(text[end])) end++
  return { start, end }
}

const isParagraphName = (name: string) => name === 'P' || (name.length === 2 && name[0] === 'H' && name !== 'HR')
/**
 * The table cell whose paragraph `node` is, or null for any other node. A block that is a content control draws its paragraphs
 * side by side with no cell around them (DocxBlockHtmlRenderer.RenderBlock, w:sdt): what holds them all is their cell
 * (the service's DocxTableText counts the same). A paragraph alone in its block is no cell's.
 */
function cellOfParagraph(node: Node): Element | null {
  if (!isParagraphName(node.nodeName)) return null
  const cell = node.parentElement?.closest('td, th')
  if (cell) return cell
  const { previousElementSibling: before, nextElementSibling: after } = node as Element
  return [before, after].some((beside) => beside && (isParagraphName(beside.nodeName) || beside.nodeName === 'TABLE')) ? node.parentElement : null
}

/** The cell paragraphs under `node` (itself included), a page's repeated header rows left out. */
function cellParagraphs(node: Node): Element[] {
  if (node.nodeType !== Node.ELEMENT_NODE) return []
  const element = node as Element
  if (cellOfParagraph(element)) return [element]
  return [...element.querySelectorAll('p, h1, h2, h3, h4, h5, h6')].filter((one) => cellOfParagraph(one) && !lockedAncestor(element, one))
}

/**
 * A locked (drawn-only) element's share of the text ('' for most; a tab span is its tab, a page or column break its '\n', a field its one character),
 * or null for any other node.
 * A drawn-only part counts as locked by what it is, not only by its contenteditable="false": a copy drawn without the
 * lock (a Pages-view block drawn from the typed HTML, a paragraph half split by an Enter) must not count a note mark's
 * number as text - that shifted every offset after it, and the service refused the typing there.
 */
function lockedText(node: Node): string | null {
  if (node.nodeType !== Node.ELEMENT_NODE) return null
  const element = node as Element
  if (element.getAttribute('contenteditable') !== 'false' && !element.matches(FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR)) return null
  return element.classList.contains(FAST_DOC_VIEW_FIELD_CLASS) ? FIELD_CHARACTER : isThing(element) ? '' : element.classList.contains('tab-space') ? '\t' : element.matches(FAST_DOC_VIEW_BREAK_SELECTOR) ? '\n' : ''
}

/** What stands in a drawn-only part. */
const DRAWN_PART = `[contenteditable="false"], ${FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR}`
const PARAGRAPHS = 'p, h1, h2, h3, h4, h5, h6'
/**
 * The cell paragraphs of `root` that lines `from` to `to` of its `text` are, by their number alone: the letters of the cells before are not read (the elements are counted by the
 * browser: 15,000 cells, 2 to 4 ms). A paragraph's text is one line, `root` itself.
 */
function paragraphsAt(root: Element, text: string, offset: number, around = 0): { paragraph: Element; start: number; end: number }[] {
  if (!crossesCellParagraph(text)) return [{ paragraph: root, start: 0, end: text.length }]
  const lines = [lineAround(text, offset)]
  for (let i = 0; i < around; i++) {
    if (lines[0]!.start > 0) lines.unshift(lineAround(text, lines[0]!.start - 1))
    if (lines.at(-1)!.end < text.length) lines.push(lineAround(text, lines.at(-1)!.end + 1))
  }
  let first = 0, count = 1
  for (let at = 0; at < text.length; at++) if (isMark(text[at])) { count++; if (at < lines[0]!.start) first++ }
  let drawn: ArrayLike<Element> = root.querySelectorAll(PARAGRAPHS)
  // (a box with paragraphs of its own, the header rows a page repeats)
  if (drawn.length !== count) {
    const apart = new Set<Element>()
    for (const part of root.querySelectorAll(DRAWN_PART)) if (part.firstElementChild) for (const paragraph of part.querySelectorAll(PARAGRAPHS)) apart.add(paragraph)
    drawn = Array.from(drawn).filter((paragraph) => !apart.has(paragraph) && cellOfParagraph(paragraph))
  }
  return lines.flatMap((line, i) => { const paragraph = drawn[first + i]; return paragraph ? [{ paragraph, ...line }] : [] })
}

const isLastLine = (node: Node): node is Element => node.nodeName === 'BR' && (node as Element).classList.contains(LAST_LINE_CLASS)
/** A manual line break of the text (not the filler that holds the empty line after the last one). */
const isBreak = (node: Node): node is Element => node.nodeName === 'BR' && !isLastLine(node)

/** Whether text offset `offset` of `root` is after the break that ends the paragraph, the empty line there drawn outside the break's run (its height is not that run's). */
export function isOnMarksLine(root: Element, offset: number): boolean {
  const line = root.getElementsByClassName(LAST_LINE_CLASS)[0]
  return !!line && line.parentElement!.classList.contains(MARK_LINE_CLASS) && textBefore(root, line) === offset
}

/**
 * The caret on the empty line outside the break's run (isOnMarksLine) goes, with the line, into that run: what the browser writes there has the run's look, as the file's
 * text (the service's DocxRunEditor), and the line its height. False: the break is a link's or a field's, and the file's text stands after that.
 */
export function moveIntoBreaksRun(root: Element): boolean {
  const line = root.getElementsByClassName(LAST_LINE_CLASS)[0]
  const last = [...root.querySelectorAll('br')].filter((one) => !one.classList.contains(LAST_LINE_CLASS)).at(-1)
  if (!line || !last || last.closest(`a, .${FAST_DOC_VIEW_FIELD_CLASS}, .${FAST_DOC_VIEW_RANGE_FIELD_CLASS}`)) return false
  const apart = line.parentElement!
  const stretched = last.closest('.justified-lines')
  if (stretched) {
    // the lines after the last break are a box of their own, not stretched: the run goes on there, as the service opens it again
    let run: Node = line
    for (let one = last.parentElement!; one !== stretched; one = one.parentElement!) { const again = one.cloneNode(false); again.appendChild(run); run = again }
    apart.replaceWith(run)
  } else {
    last.after(line)
    apart.remove()
  }
  root.ownerDocument.defaultView?.getSelection()?.collapse(line.parentNode, indexOf(line))
  return true
}

/** `paragraph`, put together from drawn parts, with the empty line after a break that ends it, and none elsewhere. */
function withLastLine(paragraph: Element): Element {
  let end: Node | null = null
  walk(paragraph, (node, locked) => { if (isBreak(node) || locked !== null || (isOwnTextNode(node) && (node as Text).data !== '')) end = node; return false })
  const lines = [...paragraph.getElementsByClassName(LAST_LINE_CLASS)]
  const last = end && isBreak(end) ? end as Element : null
  const kept = last && lines.find((line) => last.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING)
  removeLastLines(paragraph, kept || undefined)
  if (last && !kept) {
    const line = paragraph.ownerDocument.createElement('br')
    line.className = LAST_LINE_CLASS
    last.after(line)
  }
  return paragraph
}

/** Elements the drawing adds that are not the paragraph's own text (list labels, note marks are text too, so they fail the check). */
function isOwnTextNode(node: Node): boolean {
  return node.nodeType === Node.TEXT_NODE
}

/**
 * The cell paragraph `offset` of a table's text `from` is in, found in `to` - the same table's text read another way (the
 * drawing leaves a field's text out, the file's text counts it): where it starts and ends in `to`, the place as far into it as it
 * goes, and whether the paragraph reads the same in both. Null when the two do not have the same cells and paragraphs.
 */
export function cellParagraphIn(from: string, to: string, offset: number): { start: number; end: number; offset: number; isSame: boolean; length: number } | null {
  const marks = (text: string) => text.replace(/[^\r\x07]/g, '')
  if (from !== to && marks(from) !== marks(to)) return null
  const index = marks(from.slice(0, offset)).length
  const own = lineAround(from, offset)
  const paragraphs = to.split(/[\r\x07]/)
  const start = paragraphs.slice(0, index).reduce((length, paragraph) => length + paragraph.length + 1, 0)
  const end = start + paragraphs[index]!.length
  return { start, end, offset: Math.min(start + offset - own.start, end), isSame: from.slice(own.start, own.end) === paragraphs[index], length: own.end - own.start }
}
/** The place of {@link cellParagraphIn} alone. */
export function sameCellParagraph(from: string, to: string, offset: number): number | null {
  const at = cellParagraphIn(from, to, offset)
  if (!at) return null
  const own = lineAround(from, offset)
  return at.start + placeInOther(from.slice(own.start, own.end), to.slice(at.start, at.end), offset - own.start)
}

/**
 * The place of `offset` of a paragraph's text `from` in `to`, the same text with one part more or less (a tracked insertion the file does not count): the
 * same distance from the start before that part, from the end after it; in it, where it starts. Always inside `to`.
 */
export function placeInOther(from: string, to: string, offset: number): number {
  const shorter = Math.min(from.length, to.length)
  let before = 0
  while (before < shorter && from[before] === to[before]) before++
  let after = 0
  while (after < shorter - before && from[from.length - 1 - after] === to[to.length - 1 - after]) after++
  return offset <= before ? offset : offset >= from.length - after ? to.length - (from.length - offset) : before
}

/** A field's drawing (a page number, a date): no text in the drawing, its saved result in the file's. */
const FIELD_PART = '[data-field], [class^="field-"], [class*=" field-"]'
const isFieldPart = (node: Node): node is Element => lockedText(node) === '' && (node as Element).matches(FIELD_PART)

/** How many field parts come before a drawn place: text offsets alone do not tell the two sides of one. */
export function fieldPartsBefore(root: Element, node: Node, offset: number): number {
  const parts = [...root.querySelectorAll(FIELD_PART)].filter((part) => isFieldPart(part) && lockedAncestor(root, part) === part)
  if (parts.length === 0) return 0
  const locked = lockedAncestor(root, node)
  const at = root.ownerDocument.createRange()
  at.setStart(node, offset)
  return parts.filter((part) => part === locked ? offset > 0 : at.comparePoint(part.parentNode!, indexOf(part) + 1) <= 0).length
}

/** One the service gives a place and no text (the library's DocxRangeContent.Item.HasPlace); a field is a character. */
const isThing = (element: Element) => (element.hasAttribute('data-place') || element.localName === 'fdv-place') && !element.classList.contains(FAST_DOC_VIEW_FIELD_CLASS)

/** How much of the text `node` is itself, what is in it apart; `locked`: its lockedText. */
const ownLength = (node: Node, locked: string | null): number => isOwnTextNode(node) ? (node as Text).data.length : isBreak(node) ? 1 : locked?.length ?? 0
/** Whether any thing is drawn in `root`: nothing below walks a text without one. */
const holdsThing = (root: ParentNode) => root.querySelector(PLACE_SELECTOR) !== null
/** Told of every thing of `root`'s text in order, with the text before it; true to stop. */
function eachThing(root: Element, visit: (thing: Element, offset: number) => boolean, upTo = Infinity): void {
  let length = 0
  walk(root, (node, locked) => {
    const own = ownLength(node, locked)
    if (own === 0 && node.nodeType === Node.ELEMENT_NODE && isThing(node as Element) && visit(node as Element, length)) return true
    length += own
    return length > upTo
  }, undefined, () => { length += 1; return length > upTo })
}
/** From a paragraph's drawn text to its text as it is now: what changed is worked out once, then asked for each place. */
export type MovedInText = (drawn: string, now: string) => (offset: number) => number
/**
 * The things standing at `offset` of `root`'s text, in order. `text`, that text: in a table only the paragraph there is looked in. With `moved` it may have another change than the
 * drawing (a word composed there, typing on its way): the things stand with their letters.
 */
function thingsAt(root: Element, offset: number, text = '', moved?: MovedInText): Element[] {
  const found: Element[] = [], at = paragraphsAt(root, text, offset)[0]
  if (!at || !holdsThing(at.paragraph)) return found
  const now = moved && text.slice(at.start, at.end), drawn = moved && domText(at.paragraph)
  if (moved && drawn !== now) {
    const placeNow = moved(drawn!, now!)
    eachThing(at.paragraph, (thing, before) => { if (at.start + placeNow(before) === offset) found.push(thing); return false })
  } else eachThing(at.paragraph, (thing, before) => { if (before + at.start === offset) found.push(thing); return false }, offset - at.start)
  return found
}
/** Where each thing of `root`'s text stands, whether anything of it is drawn, and whether a press beside it leaves it (KEPT_PLACE_SELECTOR): in one walk, for a word's move or delete, which goes over many letters. */
export interface ThingInText { offset: number; isSeen: boolean; isKept: boolean }
export function thingsInText(root: Element): ThingInText[] {
  const found: ThingInText[] = []
  if (holdsThing(root)) eachThing(root, (thing, offset) => { found.push({ offset, isSeen: drawnIn(thing).length > 0, isKept: thing.matches(KEPT_PLACE_SELECTOR) }); return false })
  return found
}
/**
 * The same as far as `root`, a table with the text `text`, has them beside `offset`: in the paragraph there and the ones before and after it, no further than a word's move goes. `text` may have
 * another change than the drawing: each paragraph's things stand with their letters (`moved`, from the drawn text to the paragraph's).
 */
export function thingsNear(root: Element, text: string, offset: number, moved: MovedInText): ThingInText[] {
  return paragraphsAt(root, text, offset, 1).flatMap(({ paragraph, start, end }) => {
    const things = thingsInText(paragraph)
    if (things.length === 0) return things
    const drawn = domText(paragraph), now = text.slice(start, end), placeNow = drawn === now ? (at: number) => at : moved(drawn, now)
    return things.map((thing) => ({ ...thing, offset: start + placeNow(thing.offset) }))
  })
}
/** A hidden run's element (the library's WordRunFormatting.IsHidden). */
const HIDDEN_RUN = '[style*="display:none"]'
/** Drawn as they are, whatever is in them. */
const WHOLE_DRAWING = /^(img|svg|math|br|canvas)$/i
/** Classes of a span that only holds what is in it (the library's DocxBlockHtmlRenderer.cs HoldsOnly), and the page's own. */
const HOLDING_CLASS = /^(bookmark|mark-line|(after-)?justified-lines|range-field|field-.*|paged-.*)$/
/** An element that shows nothing by itself. Any other is seen, one with nothing in it too: a box with its lines, a line, a break. */
const holdsOnly = (element: Element) => /^(a|fdv-place|wbr)$/i.test(element.localName) || (element.localName === 'span' && [...element.classList].every((name) => HOLDING_CLASS.test(name)))
/** What a thing draws, in order: letters, pictures, and the elements with nothing of those in them that are seen; those of a hidden run not (DocxBlockHtmlRenderer.cs DrawsSomething tells the same). */
function drawnIn(thing: Element): Node[] {
  const drawn: Node[] = []
  if (thing.closest(HIDDEN_RUN)) return drawn
  const read = (element: Element) => {
    if (element.matches(HIDDEN_RUN)) return
    const before = drawn.length
    if (!WHOLE_DRAWING.test(element.localName)) for (const child of element.childNodes)
      if (child.nodeType === Node.ELEMENT_NODE) read(child as Element)
      else if (child.nodeType === Node.TEXT_NODE && (child as Text).data !== '') drawn.push(child)
    if (drawn.length === before && !holdsOnly(element)) drawn.push(element)
  }
  read(thing)
  return drawn
}
/** Whether a thing with a place (PLACE_SELECTOR) is seen. */
export const drawsSomething = (thing: Element) => drawnIn(thing).length > 0
/** How many of `things` a caret behind the first `count` of them has before it: what draws nothing there is left behind the caret, or two places would look alike. */
function seenPlaces(things: Element[], count: number): number {
  let seen = Math.max(0, Math.min(count, things.length))
  while (seen > 0 && drawnIn(things[seen - 1]!).length === 0) seen--
  return seen
}
/** The text of `root` with `character` for each thing that has a place and no letter. */
export function textWithThings(root: Element, character: string): string {
  if (!holdsThing(root)) return domText(root)
  const copy = root.cloneNode(true) as Element
  for (const one of [...copy.querySelectorAll(PLACE_SELECTOR)]) if (copy.contains(one) && isThing(one)) one.replaceWith(character)
  return domText(copy)
}
/** How many are before the caret after a step over one of `things` from behind `places` of them: never a second place that looks as this one does; null: none is there on that side. */
function stepOver(things: Element[], places: number, forward: boolean): number | null {
  const from = Math.min(places, things.length)
  for (let to = from + (forward ? 1 : -1); to >= 0 && to <= things.length; to += forward ? 1 : -1) if (seenPlaces(things, to) === to) return to
  return null
}
export const stepOverThing = (root: Element, offset: number, places: number, forward: boolean, text?: string, moved?: MovedInText): number | null => stepOver(thingsAt(root, offset, text, moved), places, forward)
/**
 * Where a step from `node`, `offset` over the thing beside it leaves the caret: the browser's own stops twice between two that touch (two pictures); null: none is
 * beside it, or the place is between a thing's own letters.
 */
export function placeOverThing(root: Element, node: Node, offset: number, forward: boolean): { offset: number; places: number } | null {
  const beside = besideDrawn(root, node, offset)
  if (!beside || beside.within !== undefined) return null
  const to = stepOver(beside.things, beside.places, forward)
  return to === null ? null : { offset: (beside.scope === root ? 0 : textBefore(root, beside.scope)) + beside.offset, places: to }
}
/** What the browser itself takes no caret into, though it has a place: a box, a shape, a note's mark. */
const LOCKED_THING = '[data-place][contenteditable="false"], [data-place] [contenteditable="false"], fdv-place [contenteditable="false"]'
/** The paragraph `node` is in when such a thing stands in it (moveToLineEnd): there the browser's own Home and End go wrong. */
export function paragraphWithLocked(root: Element, node: Node): Element | null {
  const paragraph = (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest('p, h1, h2, h3, h4, h5, h6'), own = paragraph && root.contains(paragraph) ? paragraph : root
  return own.querySelector(LOCKED_THING) ? own : null
}
/**
 * Home (`forward`: End) with the caret in `paragraph`, where such a thing stands. The browser puts the caret into a box that begins the line, where no key types, and past a box that ends the
 * paragraph into the next one. LibreOffice: such a thing is a character of the line, the caret before or behind it (ndtxt.cxx SwTextNode::InsertText, CH_TXTATR).
 */
export function moveToLineEnd(selection: Selection, paragraph: Element, forward: boolean, extend: boolean): void {
  const from = selection.anchorNode!, fromOffset = selection.anchorOffset
  selection.modify(extend ? 'extend' : 'move', forward ? 'forward' : 'backward', 'lineboundary')
  let node: Node = paragraph, offset = forward ? paragraph.childNodes.length : 0
  if (paragraph.contains(selection.focusNode)) {
    let thing: Node | null = null
    for (let at = selection.focusNode; at && at !== paragraph; at = at.parentNode) if (at.nodeType === Node.ELEMENT_NODE && (at as Element).matches(LOCKED_THING)) thing = at
    node = thing ? thing.parentNode! : selection.focusNode!
    offset = thing ? Array.prototype.indexOf.call(node.childNodes, thing) + (forward ? 1 : 0) : selection.focusOffset
  }
  // (the other end stays where it was: the browser moves that one off a box too)
  if (extend) selection.setBaseAndExtent(from, fromOffset, node, offset)
  else selection.collapse(node, offset)
}
/**
 * The place on the other side of what stands beside `node`, `offset` and draws nothing (an empty content control), from which the browser's step then goes over a letter: its
 * own stops on both sides of it, which look alike; null: nothing such is there.
 */
export function placeOverUndrawn(root: Element, node: Node, offset: number, forward: boolean): DomPosition | null {
  const beside = besideDrawn(root, node, offset)
  if (!beside || beside.within !== undefined || beside.places !== (forward ? seenPlaces(beside.things, beside.things.length) : 0)) return null
  return drawnIn(beside.things[forward ? beside.things.length - 1 : 0]!).length > 0 ? null : positionBeside(beside.scope, beside.things, forward ? beside.things.length : 0)
}
/** Whether the place is after what stands before it (`at`), or in the middle of what it draws. */
function sideOfThing(thing: Element, at: Range): 'before' | 'inside' | 'after' {
  const parent = thing.parentNode!, index = indexOf(thing)
  if (at.comparePoint(parent, index) >= 0) return 'before'
  if (at.comparePoint(parent, index + 1) <= 0) return 'after'
  const drawn = drawnIn(thing), first = drawn[0], last = drawn.at(-1)
  if (!first || !last) return 'before'
  const isText = (node: Node) => node.nodeType === Node.TEXT_NODE
  if (at.comparePoint(isText(first) ? first : first.parentNode!, isText(first) ? 0 : indexOf(first)) >= 0) return 'before'
  return at.comparePoint(isText(last) ? last : last.parentNode!, isText(last) ? (last as Text).data.length : indexOf(last) + 1) <= 0 ? 'after' : 'inside'
}

/** The part of `root` a place's things are looked for in: in a table the caret's own cell paragraph, never the whole table. */
function scopeOf(root: Element, node: Node): Element {
  const paragraph = (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest('p, h1, h2, h3, h4, h5, h6')
  return paragraph && paragraph !== root && root.contains(paragraph) && cellOfParagraph(paragraph) && !lockedAncestor(root, paragraph) ? paragraph : root
}
/** The things beside a drawn place, and how many are before it (placesBefore), all in `scope`, `offset` its text's; null: none is there. */
function besideDrawn(root: Element, node: Node, offset: number): { scope: Element; offset: number; things: Element[]; places: number; within?: number } | null {
  const scope = scopeOf(root, node)
  if (!holdsThing(scope)) return null
  const own = domOffset(scope, node, offset), things = thingsAt(scope, own)
  if (things.length === 0) return null
  const at = root.ownerDocument.createRange()
  at.setStart(node, offset)
  const sides = things.map((thing) => sideOfThing(thing, at))
  const inside = sides.indexOf('inside')
  const count = sides.filter((side) => side !== 'before').length
  if (inside < 0) return { scope, offset: own, things, places: seenPlaces(things, count) }
  at.setStart(things[inside]!, 0)
  return { scope, offset: own, things, places: count, within: at.toString().length }
}

/**
 * How many of the things standing at a drawn place's text offset are before it (the service's DocxParagraphEdit.PlacesBefore): offsets alone do not
 * tell the two sides of one; undefined: nothing stands there. `within`: the place is between letters a thing shows, after so many of them, where nothing is
 * typed; that thing is counted.
 */
export function placesBefore(root: Element, node: Node, offset: number): { places?: number; within?: number } {
  const beside = besideDrawn(root, node, offset)
  return beside ? { places: beside.places, ...(beside.within !== undefined && { within: beside.within }) } : {}
}
/**
 * A text of its own for a word an input method composes at the caret `at`, which stands beside a thing: Chromium has no caret place beside a box, a line or a note's mark that ends or begins a line,
 * and composes at the next one it has, in the paragraph before or after too. The caret is put in it; what is returned takes it away again (a character that shows nothing: an empty text takes no caret).
 * Null: nothing stands there, the word is composed where the caret is.
 */
export function heldForWord(root: Element, at: Range): (() => void) | null {
  const { places, within } = at.collapsed ? placesBefore(root, at.startContainer, at.startOffset) : {}
  if (places === undefined || within !== undefined) return null
  const text = root.ownerDocument.createTextNode('\u200B'), { startContainer: node, startOffset: offset } = at
  if (node.nodeType !== Node.TEXT_NODE) node.insertBefore(text, node.childNodes[offset] ?? null)
  else if (offset === 0) (node as Text).before(text)
  else (node as Text).after(text)      // (a thing stands beside a text's end alone)
  root.ownerDocument.getSelection()!.collapse(text, 1)
  return () => {
    if (text.data.startsWith('\u200B')) text.deleteData(0, 1)
    if (!text.data) text.remove()
  }
}
/** How many things stand at `offset` of `root`'s text. `text`: as for thingsAt, here and below. */
export const placesAt = (root: Element, offset: number, text?: string): number => thingsAt(root, offset, text).length
/** How many of those are before a caret put behind them all (seenPlaces). */
export function placesBehindAll(root: Element, offset: number, text?: string, moved?: MovedInText): number {
  const things = thingsAt(root, offset, text, moved)
  return seenPlaces(things, things.length)
}
/**
 * Where a delete key at a caret behind `places` of the things at `offset` acts from: the side of what draws nothing where the thing or the letter is that the user sees beside
 * the caret (an empty content control, one of hidden text). `isThing`: it is a thing, no letter.
 */
export function deletedBeside(root: Element, offset: number, places: number, forward: boolean, text?: string): { places: number; isThing: boolean } {
  const things = thingsAt(root, offset, text)
  let from = seenPlaces(things, places)
  if (!forward) return { places: from, isThing: from > 0 }
  while (from < things.length && drawnIn(things[from]!).length === 0) from++
  return { places: from, isThing: from < things.length }
}

/** The DOM position behind the first `places` of `things`, which stand together. */
function positionBeside(root: Element, things: Element[], places: number): DomPosition {
  if (places <= 0) return positionBefore(root, things[0]!)
  const last = things[Math.min(places, things.length) - 1]!
  const next = last.nextSibling
  return next?.nodeType === Node.TEXT_NODE ? { node: next, offset: 0 } : { node: last.parentNode!, offset: indexOf(last) + 1 }
}

function linkOf(root: Node, node: Node, selector = 'a'): Element | null {
  const link = (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest(selector) ?? null
  return link && link !== root && root.contains(link) ? link : null
}

/**
 * linkOf, for a link a page break cuts: the page draws it as two with the break between them (pagedFlow.ts liftBreak), but it is one,
 * `open`, the break in it.
 */
function drawnLinkOf(root: Node, node: Node, open: Element | null): Element | null {
  if (node.nodeType === Node.ELEMENT_NODE && (node as Element).hasAttribute('data-paged-in-link')) return open ?? node as Element
  const link = linkOf(root, node)
  return open && link?.hasAttribute('data-paged-link-goes-on') ? open : link
}

/** Text drawn as the file holds it, or (`part`) a field or a link, whose text in the file is another or none. */
export interface DrawnPiece { text: string; part: 'field' | 'link' | null; start: number; fields: number; inFile: { start: number; end: number } | null }

/**
 * A drawing lined up with the file's `text` of the same paragraph or table, where fields and some links read otherwise: the
 * plain text between them is found in the file's, in order, and only where it fits in one way. A link's text is the
 * paragraph's (the service's DocxLinks) and is lined up as plain text; only where that does not fit (a reference drawn as a
 * link, a link holding text the file does not count) is a link a part of its own.
 */
export const alignDrawing = (root: Element, text: string): DrawingInFile => alignDrawn(readDrawing(root), text)

export interface DrawingInFile {
  /** The drawn place in `text`; `fields`: fieldPartsBefore. Null: inside a link, or not known for certain. */
  placeAt(offset: number, fields?: number): number | null
  /** The other way: the place `offset` of `text` in the drawing; one in a field's result is before the field. Null: not known for certain. */
  drawnAt(offset: number): number | null
  /** The last drawn place known for certain up to `offset` of `text`, else the start; null: no field and no link is drawn, so the drawing is of another text. */
  nearestBefore(offset: number): number | null
  /** A link whose text the file's does not count is drawn in from..to (with the fields in it: one piece). */
  hasLinkIn(from: number, to: number): boolean
  /**
   * The drawn end of a copy: `offset` in `text`, and whether it is past a link or a field there whose text the file's does not count (it
   * has no length in the file: the offset alone does not tell its two sides). Inside one the end goes out of it: it
   * is taken whole. Null: not known for certain.
   */
  copyEnd(offset: number, fields: number | undefined, isEnd: boolean): { offset: number; isPastNested: boolean } | null
}

/** A paragraph's or table's drawing as its pieces, one list for each (cell) paragraph: what is left of it when its row is taken out of the page. */
export type DrawnText = DrawnPiece[][]
/** The text of the drawing (domText of the element it was read from), a table's marks as one kind. */
const paragraphTextOf = (pieces: DrawnPiece[]) => pieces.map((piece) => piece.text).join('')
/** Whether the drawing reads as the file's `text`, no field or link in it aside. */
export const readsAs = (drawn: DrawnText, text: string) => text.length === drawn.reduce((length, pieces) => length + paragraphTextOf(pieces).length, drawn.length - 1)
  && text.split(/[\r\x07]/).every((paragraph, index) => !!drawn[index] && paragraphTextOf(drawn[index]) === paragraph)

/** The drawing's text as domText reads it, a table's marks taken from the file's `text` (null: not as many paragraphs). */
export function drawnTextBeside(drawn: DrawnText, text: string): string | null {
  const marks = text.replace(/[^\r\x07]/g, '')
  if (marks.length !== drawn.length - 1) return null
  return drawn.map((pieces, index) => paragraphTextOf(pieces) + (marks[index] ?? '')).join('')
}

export function readDrawing(root: Element): DrawnText {
  const paragraphs: DrawnPiece[][] = []
  let length = 0, fields = 0, link: Element | null = null
  const open = (part: DrawnPiece['part']) => {
    paragraphs.at(-1)!.push({ text: '', part, start: length, fields, inFile: null })
  }
  // a paragraph starts and ends with plain text, empty too
  const endParagraph = () => { if (paragraphs.at(-1)!.at(-1)!.part) open(null) }
  const startParagraph = () => { paragraphs.push([]); link = null; open(null) }
  const add = (more: string) => { paragraphs.at(-1)!.at(-1)!.text += more; length += more.length }
  startParagraph()
  walk(root, (node, locked) => {
    const own = isOwnTextNode(node) ? (node as Text).data : isBreak(node) ? '\n' : locked
    if (own === null) return false
    const isField = isFieldPart(node)
    if (own === '' && !isField) return false
    const inLink = drawnLinkOf(root, node, link)
    if (inLink !== link) {
      if (link && inLink) open(null)      // between two links
      link = inLink
      open(inLink ? 'link' : null)
    }
    if (isField) { open('field'); fields++; open(inLink ? 'link' : null) }
    else add(own)
    return false
  }, undefined, () => { endParagraph(); length++; startParagraph(); return false })
  endParagraph()
  return paragraphs
}

/** alignDrawing over a drawing read before. */
export function alignDrawn(drawn: DrawnText, text: string): DrawingInFile {
  const paragraphs = drawn.map((pieces) => pieces.map((piece) => ({ ...piece })))
  const fields = paragraphs.at(-1)!.at(-1)!.fields
  const inFile = text.split(/[\r\x07]/)
  if (inFile.length === paragraphs.length) {
    let start = 0
    paragraphs.forEach((pieces, index) => {
      const withLinks = linksAsText(pieces)
      if (pieces.some((one) => one.part === 'link') && fit(withLinks, inFile[index]!, start)) paragraphs[index] = withLinks
      else fit(pieces, inFile[index]!, start)
      start += inFile[index]!.length + 1
    })
  }
  const pieces = paragraphs.flat()
  // a link with the fields in it, or a field (w:fldSimple), none of whose text the file's counts: from its first piece to the plain text after it
  const left: { isLink: boolean; start: number; end: number; fieldsBefore: number; fieldsAfter: number; inFile: number }[] = []
  for (let i = 0; i < pieces.length; i++) {
    if (!pieces[i]!.part) continue
    let next = i
    while (pieces[next]!.part) next++
    const parts = pieces.slice(i, next), first = parts[0]!, after = pieces[next]!
    if (first.inFile && first.inFile.start === first.inFile.end)
      left.push({ isLink: parts.some((one) => one.part === 'link'), start: first.start, end: after.start, fieldsBefore: first.fields, fieldsAfter: after.fields, inFile: first.inFile.start })
    i = next
  }
  return {
    placeAt(offset, before) {
      const piece = pieces.find((one) => !one.part && offset >= one.start && offset <= one.start + one.text.length && (before === undefined || one.fields === Math.min(before, fields)))
      return piece?.inFile ? piece.inFile.start + offset - piece.start : null
    },
    drawnAt(offset) {
      const holds = (one: DrawnPiece) => !!one.inFile && offset >= one.inFile.start && offset <= one.inFile.end
      const piece = pieces.find((one) => !one.part && holds(one)) ?? pieces.find((one) => one.part === 'field' && holds(one))
      return piece ? piece.start + (piece.part ? 0 : offset - piece.inFile!.start) : null
    },
    nearestBefore(offset) {
      if (!pieces.some((one) => one.part)) return null
      const before = pieces.filter((one) => !one.part && one.inFile && one.inFile.end <= offset).at(-1)
      return before ? before.start + before.text.length : 0
    },
    hasLinkIn: (from, to) => from < to && left.some((one) => one.isLink && one.start >= from && one.end <= to),
    copyEnd(offset, before, isEnd) {
      // (a link that is a field alone, a page number, has no length in the drawing either: its fields tell the sides)
      const isAfter = (one: typeof left[number]) => offset > one.start || (offset === one.start && one.start === one.end && before !== undefined && before >= one.fieldsAfter)
      const inside = left.find((one) => offset > one.start && offset < one.end)
      if (inside) return { offset: inside.inFile, isPastNested: isEnd }
      const at = this.placeAt(offset, before)
      return at === null ? null : { offset: at, isPastNested: left.some((one) => one.inFile === at && isAfter(one)) }
    },
  }
}

/** The pieces with the links' text joined to the plain text around it: plain text and fields in turn. */
function linksAsText(pieces: DrawnPiece[]): DrawnPiece[] {
  const joined: DrawnPiece[] = []
  for (const piece of pieces) {
    const last = joined.at(-1)
    if (last && last.part !== 'field' && piece.part !== 'field') last.text += piece.text
    else joined.push({ ...piece, part: piece.part === 'field' ? 'field' : null })
  }
  return joined
}

/** Where each of a paragraph's pieces is in its `text` of the file (at `base`): plain ones where they fit in one way, a part between them. False: they do not fit. */
function fit(pieces: DrawnPiece[], text: string, base: number): boolean {
  const plain = pieces.filter((piece) => !piece.part)
  const first: number[] = [], last: number[] = []
  let at = 0
  for (let i = 0; i < plain.length; i++) {
    const found = i === 0 ? (text.startsWith(plain[0]!.text) ? 0 : -1) : text.indexOf(plain[i]!.text, at)
    if (found < 0) return false
    first.push(found)
    at = found + plain[i]!.text.length
  }
  let end = text.length
  for (let i = plain.length - 1; i >= 0; i--) {
    const from = end - plain[i]!.text.length
    const found = from < 0 ? -1 : i === plain.length - 1 ? (text.endsWith(plain[i]!.text) ? from : -1) : text.lastIndexOf(plain[i]!.text, from)
    if (found < 0) return false
    last[i] = end = found
  }
  // the first is at the start and the last at the end; they may not overlap
  if (last[0] !== 0 && plain.length === 1) return false
  first[plain.length - 1] = last[plain.length - 1]!
  last[0] = 0
  if (plain.length > 1 && plain[0]!.text.length > last[1]!) return false
  plain.forEach((piece, i) => { if (first[i] === last[i]) piece.inFile = { start: base + first[i]!, end: base + first[i]! + piece.text.length } })
  // the parts between two plain pieces (a link with the fields in it: several) are there together
  for (let i = 0; i < pieces.length; i++) {
    if (!pieces[i]!.part) continue
    let next = i
    while (pieces[next]!.part) next++
    const before = pieces[i - 1]!.inFile, after = pieces[next]!.inFile
    if (before && after) for (; i < next; i++) pieces[i]!.inFile = { start: before.end, end: after.start }
    i = next
  }
  return true
}

/** The block's text: every text node in order, a <br> or a page / column break as '\n'. */
export function domText(root: Node): string {
  let text = ''
  walk(root, (node, locked) => {
    if (isOwnTextNode(node)) text += (node as Text).data
    else if (isBreak(node)) text += '\n'
    else text += locked ?? ''
    return false
  }, undefined, (previous, next) => {
    text += cellOfParagraph(previous) === cellOfParagraph(next) ? PARAGRAPH_MARK : CELL_MARK
    return false
  })
  return text
}

/** The text offset of a DOM position (node, offset) inside `root`. */
export function domOffset(root: Node, container: Node, offset: number): number {
  // inside a drawn-only part: its boundary - its start for the place before its content, else its end
  const locked = lockedAncestor(root, container)
  if (locked) return textBefore(root, locked) + (container === locked && offset === 0 ? 0 : lockedText(locked)!.length)
  // A position between children: the text before the child at `offset`.
  if (container.nodeType !== Node.TEXT_NODE) {
    const child = container.childNodes[offset]
    // beside a table's rows or cells: the start of the first cell paragraph after the place, else the end of the last before
    const inside = cellParagraphs(child ?? container)
    if (inside.length > 0) {
      const at = child ? inside[0]! : inside[inside.length - 1]!
      return (at === root ? 0 : textBefore(root, at)) + (child ? 0 : domText(at).length)
    }
    if (child) return textBefore(root, child)
    if (container === root) return domText(root).length
    return textBefore(root, container) + domText(container).length
  }
  return textBefore(root, container) + offset
}

/** Puts the caret at text offset `offset` of `root` (at its end when past it), behind the first `places` of the things there (placesBefore): behind how many it is then. */
export function placeCaret(root: HTMLElement, offset: number, places = 0): number {
  const selection = root.ownerDocument.defaultView?.getSelection()
  if (!selection) return places
  const range = root.ownerDocument.createRange()
  const letter = domPosition(root, offset), things = thingsBeside(root, offset, letter), seen = seenPlaces(things, places)
  const found = things.length > 0 ? positionBeside(root, things, seen) : letter
  if (found && !found.emptyParagraph) range.setStart(found.node, found.offset)
  else {
    // past the text, or no text at all (an empty paragraph): inside the last element that is not drawn-only, in a text node
    let last: Element = found?.emptyParagraph ?? cellParagraphs(root).at(-1) ?? root
    while (last.lastElementChild && lockedText(last.lastElementChild) === null && last.lastElementChild.nodeName !== 'BR') last = last.lastElementChild
    let text = last.lastChild?.nodeType === Node.TEXT_NODE ? last.lastChild as Text : null
    // a bare empty paragraph: in it itself, as a click puts it. A text node with no letter left alone there makes Chromium's arrows go over the paragraph
    const isBare = !last.hasChildNodes() && (last === root || last.matches(PARAGRAPHS))
    if (isBare) range.setStart(last, 0)
    else if (!text) {
      text = root.ownerDocument.createTextNode('')
      const lastChild = last.lastChild
      // after a break that ends the paragraph there is no line for the caret, the browser would put it in the next
      // paragraph: the line of the paragraph's mark, as the Pages view draws it (pagedFlow.ts markLine)
      if (lastChild?.nodeType === Node.ELEMENT_NODE && (lastChild as Element).matches(FAST_DOC_VIEW_BREAK_SELECTOR)) {
        const line = root.ownerDocument.createElement('span')
        line.className = PAGE_MARK_LINE_CLASS
        line.contentEditable = 'false'
        line.textContent = '\u200B'
        last.appendChild(line)
      }
      if (lastChild?.nodeName === 'BR') last.insertBefore(text, lastChild)
      else last.appendChild(text)
    }
    if (text) range.setStart(text, text.data.length)
  }
  // a drawn part with no place of its own (a floating picture): the caret stands before it, never after (positionBeforeEmptyDrawnPart)
  for (let before; (before = positionBeforeEmptyDrawnPart(root, range.startContainer, range.startOffset));) range.setStart(before.node, before.offset)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
  return seen
}

/** The things standing at `offset` of `root`'s text, whose letters are found at `letter`: read in that cell paragraph alone. */
function thingsBeside(root: Element, offset: number, letter: DomPosition | null): Element[] {
  const scope = letter && holdsThing(root) ? scopeOf(root, letter.node) : root
  return thingsAt(scope, scope === root ? offset : domOffset(scope, letter!.node, letter!.offset))
}
/** domPosition behind the first `places` of the things there (placesBefore). */
export function domPositionBeside(root: Element, offset: number, places: number): DomPosition | null {
  const letter = domPosition(root, offset), things = thingsBeside(root, offset, letter)
  return things.length > 0 ? positionBeside(root, things, places) : letter
}

/** The DOM position of text offset `offset` of `root`, or null past its end: beside its letters, on whichever side of the things there. */
export function domPosition(root: Node, offset: number): DomPosition | null {
  let left = offset
  let target: DomPosition | null = null
  // behind hidden letters that end at the place, when nothing seen begins there
  let behindHidden: DomPosition | null = null
  walk(root, (node, locked) => {
    if (isOwnTextNode(node)) {
      const length = (node as Text).data.length
      if (left <= length) {
        // at the edge of hidden letters the caret is on the side that is seen, or what is typed there would not be
        const hidden = length > 0 && (left === 0 || left === length) ? hiddenRunOf(root, node) : null
        if (!hidden) { target = { node, offset: left }; return true }
        if (left < length) { target = behindHidden ?? { node: hidden.parentNode!, offset: indexOf(hidden) }; return true }
        behindHidden = { node: hidden.parentNode!, offset: indexOf(hidden) + 1 }
      }
      left -= length
    } else {
      const length = ownLength(node, locked)
      if ((length > 0 || isLastLine(node)) && left === 0) { target = { node: node.parentNode!, offset: indexOf(node) }; return true }
      left -= length
    }
    return false
  }, undefined, (previous) => {
    // the end of the cell paragraph before: no text node of it took the place (empty, or ending in a break or a drawn part)
    if (left === 0) {
      target = { node: previous, offset: previous.childNodes.length, ...(domText(previous) === '' ? { emptyParagraph: previous } : {}) }
      return true
    }
    left--
    return false
  })
  return target ?? behindHidden as DomPosition | null
}
/** The outermost hidden run `node` is in, inside `root`. */
function hiddenRunOf(root: Node, node: Node): Element | null {
  let hidden: Element | null = null
  for (let one = node.parentElement?.closest(HIDDEN_RUN); one && one !== root && root.contains(one); one = one.parentElement?.closest(HIDDEN_RUN)) hidden = one
  // (a paragraph hidden whole is no run: nothing beside it in its line is seen)
  return hidden?.matches(PARAGRAPHS) ? null : hidden
}

/** `emptyParagraph`: the place is in a table cell's paragraph with no text (placeCaret makes the text node to type in). */
interface DomPosition { node: Node; offset: number; emptyParagraph?: Element }

/** The paragraph element a block draws (its only element child), or null when the drawing is another shape. */
function drawnParagraph(block: Element): HTMLElement | null {
  const children = [...block.childNodes].filter((node) => node.nodeType !== Node.TEXT_NODE || (node as Text).data.trim() !== '')
  return children.length === 1 && children[0]!.nodeType === Node.ELEMENT_NODE ? children[0] as HTMLElement : null
}

/** A block's drawing to make new HTML of: a copy without what one page added to it. */
function drawnCopy(block: HTMLElement): HTMLElement {
  const copy = block.cloneNode(true) as HTMLElement
  removePageDrawing(copy)
  return copy
}

/** On a list item the page's own Enter made, until it is drawn from the file with its label. */
export const UNLABELLED_ITEM_ATTRIBUTE = 'data-unlabelled-item'

/** `data-enter-read` (FastDocView, DocxBlockHtmlRenderer.AfterEnterAttributes): "always" - only the file tells how what an Enter or a join here makes looks; "end" - so where nothing stands after an Enter. */
const READ_FROM_FILE_ATTRIBUTE = 'data-enter-read'
/** Drawn paragraphs that are not all the file will draw: a note's text, a new list item's label, and what only the file tells. */
export const isDrawnAsFile = (html: string) => !html.includes('note-reference') && !html.includes(UNLABELLED_ITEM_ATTRIBUTE) && !html.includes(`${READ_FROM_FILE_ATTRIBUTE}="always"`)
/** What stays with the first half of a paragraph that says it itself (FastDocView DocxParagraphEditor.WithoutKept; LibreOffice ndtxt.cxx SwTextNode::MakeNewTextNode). */
const PAGINATION = ['keep-next', 'keep-lines', 'page-break-before']

/** The second half of a paragraph gets its own place on the page: what `data-enter-*` says it has otherwise than the first. */
function givePlaceAfterEnter(second: HTMLElement): void {
  const pagination = second.getAttribute('data-enter-pagination'), space = second.getAttribute('data-enter-space')
  if (pagination !== null) for (const name of PAGINATION) second.toggleAttribute(`data-${name}`, pagination.split(' ').includes(name))
  if (space !== null) second.style.marginTop = space
  second.removeAttribute('data-enter-pagination')
  second.removeAttribute('data-enter-space')
}

/**
 * A half with no text takes its line from the run it was cut in, as the file's empty paragraph takes it from its mark: where the runs carry the line heights the
 * paragraph has none of its own (WordParagraphLineBoxes), and a run with nothing in it makes no line. False: that run does not tell it.
 */
function giveLineOfRun(half: HTMLElement): boolean {
  if (half.textContent !== '' || half.querySelector('img, svg, math, br')) return true
  const runs = [...half.querySelectorAll<HTMLElement>('span[style]')].reverse()          // the innermost first
  if (runs.some((run) => run.style.verticalAlign)) return false
  const size = runs.find((run) => run.style.fontSize)?.style.fontSize, height = runs.find((run) => run.style.lineHeight)?.style.lineHeight
  const hasNoLine = Number.parseFloat(half.style.lineHeight) === 0
  if (hasNoLine && !(Number.parseFloat(height ?? '') > 0)) return false
  if ((size || hasNoLine) && !half.hasAttribute(LINE_OF_RUN_ATTRIBUTE)) half.setAttribute(LINE_OF_RUN_ATTRIBUTE, [half.style.lineHeight, half.style.fontSize].join('|'))
  if (size) half.style.fontSize = size
  if (hasNoLine) half.style.lineHeight = height!
  return true
}

/**
 * The second half of an Enter at a paragraph's end is as high as its mark (Word: scripts/word-emptied-runs-probe.ps1 "Enter beside the word"), whose look is the paragraph's own here
 * (`data-enter-read` "end" tells another): its runs make no line. False: where the runs carry the lines, none tells the paragraph's.
 */
function giveLineOfMark(half: HTMLElement): boolean {
  if (half.textContent !== '' || half.querySelector('img, svg, math, br')) return true
  if (Number.parseFloat(half.style.lineHeight) === 0) {
    const run = [...half.querySelectorAll<HTMLElement>('span[style]')].find((one) => one.style.lineHeight && !one.style.fontFamily && !one.style.verticalAlign)
    if (!run || !(Number.parseFloat(run.style.lineHeight) > 0)) return false
    half.style.lineHeight = run.style.lineHeight === STYLESHEET_LINE ? '' : run.style.lineHeight
  }
  return true
}

/** The runs a cut left without text: the file draws none (WordEmptyRunHtml), as each would make its line as high as its own size. In a paragraph without any text the run stays that the
 * next letter goes into (DocxBlockHtmlRenderer.AppendTypedLook). */
function dropEmptyRuns(paragraph: Element): void {
  if (!paragraph.textContent && !paragraph.querySelector('img, svg, math, br')) {
    for (const run of paragraph.querySelectorAll<HTMLElement>('span[style]')) run.style.removeProperty('line-height')
    for (const link of paragraph.querySelectorAll('a')) link.remove()
    return
  }
  for (const run of [...paragraph.querySelectorAll('span[style]:not([class]), a')].reverse())
    if (!run.textContent && [...run.childNodes].every((node) => node.nodeType === Node.TEXT_NODE)) run.remove()
}

/** On a half with no text: the line height and font size the paragraph has of its own, by which it is drawn again once it has text (takeOwnLine). */
const LINE_OF_RUN_ATTRIBUTE = 'data-line-of-run'

/** A paragraph that was an empty half (giveLineOfRun) and has text again, joined or typed: its runs carry the lines, as in the file. */
function takeOwnLine(paragraph: HTMLElement): void {
  const own = paragraph.getAttribute(LINE_OF_RUN_ATTRIBUTE)?.split('|')
  if (!own || paragraph.textContent === '') return
  paragraph.style.lineHeight = own[0]!
  paragraph.style.fontSize = own[1]!
  paragraph.removeAttribute(LINE_OF_RUN_ATTRIBUTE)
}

/**
 * The browser types beside an element that holds nothing, not in it (its caret has no place there): the text goes into the run that stood ready for it, the caret with it. Not a run that holds a
 * picture alone: a letter put into that is not shown, and the caret behind it is read as before it once the row is drawn again.
 */
function moveIntoReadyRun(paragraph: HTMLElement): void {
  const text = [...paragraph.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && (node as Text).data !== '')
  const run = text.length === 1 ? [...paragraph.children].find((one) => one.matches('span[style]:not([class])')) : undefined
  if (!run || run.textContent || holdsThing(run) || run.querySelector('img, svg, math, br') || paragraph.textContent !== [...paragraph.querySelectorAll(LABEL)].map((one) => one.textContent).join('') + (text[0] as Text).data) return
  const selection = paragraph.ownerDocument.defaultView?.getSelection(), at = selection?.focusNode === text[0] ? selection!.focusOffset : null
  let inner: Element = run
  while (inner.firstElementChild) inner = inner.firstElementChild
  inner.append(text[0]!)
  if (at !== null) selection!.collapse(text[0]!, at)
}

/**
 * Text typed into a paragraph that had none, in the run that stood ready for it (dropEmptyRuns): a run of a size or face of its own carries the line and the paragraph none, as the service draws it
 * (WordParagraphLineBoxes). Not where the line is exact or at least, or the run has a face whose line no HTML tells: the service's answer draws those.
 */
export function takeOwnLineOfTyped(block: HTMLElement): void {
  const paragraph = drawnParagraph(block)
  if (paragraph) moveIntoReadyRun(paragraph)
  const run = paragraph?.childNodes.length === 1 && paragraph.firstChild!.nodeName === 'SPAN' ? paragraph.firstChild as HTMLElement : null
  if (!paragraph || !run?.textContent || run.className || run.style.lineHeight || !(run.style.fontSize || run.style.fontFamily) || run.style.verticalAlign) return
  const own = paragraph.getAttribute(LINE_OF_RUN_ATTRIBUTE)?.split('|'), line = paragraph.style.lineHeight || STYLESHEET_LINE
  if (!/^[\d.]+$/.test(line) || Number(line) === 0 || !own && run.style.fontFamily) return
  run.setAttribute('style', `line-height:${line};${run.getAttribute('style')}`)
  paragraph.style.lineHeight = '0'
  if (!own) return
  paragraph.style.fontSize = own[1]!
  paragraph.removeAttribute(LINE_OF_RUN_ATTRIBUTE)
}

/**
 * Enter drawn by the page: the HTML of the two paragraphs a block's drawing becomes when split at text offset `offset`, behind the first `places` of the things there,
 * (the second a copy of the paragraph element with the content after the place, its formatting kept), or null when the
 * block is not drawn as one paragraph element. The shown block is not changed.
 */
export function splitDrawnParagraph(block: HTMLElement, offset: number, places = 0): [string, string] | null {
  const copy = drawnCopy(block)
  const paragraph = drawnParagraph(copy)
  if (!paragraph) return null
  takeOwnLine(paragraph)
  const whole = paragraph.outerHTML
  const range = copy.ownerDocument.createRange()
  const at = domPositionBeside(paragraph, offset, places)
  if (at) range.setStart(at.node, at.offset)
  else { range.selectNodeContents(paragraph); range.collapse(false) }
  range.setEnd(paragraph, paragraph.childNodes.length)
  // breaks and the stretched lines before a manual break belong to one half or the other as the file reads them
  let isKnown = !paragraph.querySelector('.page-break, .column-break, .justified-lines')
  const second = paragraph.cloneNode(false) as HTMLElement
  second.removeAttribute('id')
  second.append(range.extractContents())
  givePlaceAfterEnter(second)
  for (const half of [paragraph, second]) {
    // only blanks, in runs that carry the lines: the file draws them as a line of the paragraph's
    if (half.textContent !== '' && half.textContent!.trim() === '' && Number.parseFloat(half.style.lineHeight) === 0) isKnown = false
    if (!(half === second ? giveLineOfMark(half) : giveLineOfRun(half))) isKnown = false
    dropEmptyRuns(half)
  }
  if (second.textContent === '' && second.getAttribute(READ_FROM_FILE_ATTRIBUTE) === 'end') isKnown = false
  if (!isKnown) second.setAttribute(READ_FROM_FILE_ATTRIBUTE, 'always')
  // a new list item has no label until the file draws it: the keys typed meanwhile know it by this (a half of a half keeps it)
  if (paragraph.querySelector('.list-marker')) second.setAttribute(UNLABELLED_ITEM_ATTRIBUTE, '')
  return [drawOwnLines(withLastLine(paragraph).outerHTML, [whole]), drawOwnLines(withLastLine(second).outerHTML, [whole])]
}

const LABEL = '.list-marker, .te-label'
/** Whether a paragraph's drawing holds nothing, its label aside (the service's DocxParagraphEditor.HoldsNothing). */
const holdsNothing = (paragraph: Element) => [...paragraph.childNodes].every((node) => node.nodeType === Node.ELEMENT_NODE && (node as Element).matches(LABEL)
  || node.textContent === '' && (node.nodeType !== Node.ELEMENT_NODE || !(node as Element).matches('img, svg, math, br, [contenteditable="false"]') && !(node as Element).querySelector('img, svg, math, br, [contenteditable="false"]')))

/** What the stylesheet gives a paragraph that says no line height (WordParagraphFormatting.SetAutoLineHeight). */
const STYLESHEET_LINE = '1.15'
/** The runs of a paragraph that has one line height of its own carry it: they stand among runs of several from now on (WordParagraphLineBoxes.ApplyRuns). Blanks set no line, a raised run has its own. */
function giveLineToRuns(paragraph: HTMLElement, line: string): void {
  const isBlank = (node: Node) => node.textContent!.trim() === ''
  // spaces beside a run that looks the same are of it (DocxBlockHtmlRenderer.PlanRunLines, SpacesOfText)
  const isOfText = (node: Node) => node instanceof node.ownerDocument!.defaultView!.HTMLElement && (['previousSibling', 'nextSibling'] as const).some((side) => {
    let other = node[side]
    while (other && isBlank(other) && other.isEqualNode(node)) other = other[side]
    return other !== null && !isBlank(other) && other.nodeName === node.nodeName && (other as Element).getAttribute('style') === node.getAttribute('style')
  })
  const into = (element: Element) => {
    const nodes = [...element.childNodes], runs = nodes.filter((node) => !isBlank(node) || isOfText(node))
    for (const node of runs) {
      if (node.nodeType === Node.TEXT_NODE) {
        const run = element.ownerDocument.createElement('span')
        run.style.lineHeight = line
        node.replaceWith(run)
        run.append(node)
      } else if (node.nodeName !== 'SPAN') into(node as Element)
      else if (!(node as HTMLElement).style.lineHeight) (node as HTMLElement).style.lineHeight = line
    }
  }
  into(paragraph)
}

/** An empty paragraph looks as its mark does: its font size, and the run that stands ready for a letter (DocxBlockHtmlRenderer.AppendTypedLook). `first` gets those of `last`, the run with what `last` holds. */
function giveMarkOf(first: HTMLElement, last: HTMLElement): void {
  if (first.style.fontSize !== last.style.fontSize) first.style.fontSize = last.style.fontSize
  for (const run of first.querySelectorAll(':scope > span[style]:not([class])')) run.remove()
}

/**
 * Two paragraphs' drawings as one, as the service joins them (DocxParagraphEditor.JoinContents): the first's look, or, where nothing is left in it but something in the
 * last, the last's (its label too), the page break before staying the first's; with nothing left in either, the first's with the last's mark (giveMarkOf). `typed`: text put between them, in a look of the first's (`isInFirst`) or the last's, which
 * does not count for that. Where the runs of one carry their lines, those of the other do too.
 */
function joinedDrawing(first: HTMLElement, last: HTMLElement, lastLabel: Element | null, typed: Node | null = null, isInFirst = true): HTMLElement {
  takeOwnLine(first)
  takeOwnLine(last)
  const isLasts = holdsNothing(first) && !holdsNothing(last)
  for (const label of last.querySelectorAll(LABEL)) label.remove()
  if (typed && isInFirst) first.append(typed)
  else if (typed) last.prepend(typed)
  const [own, other] = isLasts ? [last, first] : [first, last]
  const line = own.style.lineHeight || STYLESHEET_LINE, otherLine = other.style.lineHeight || STYLESHEET_LINE
  const areMultiples = [line, otherLine].every((one) => /^[\d.]+$/.test(one))
  if (areMultiples && Number(line) === 0 && Number(otherLine) !== 0) giveLineToRuns(other, otherLine)
  else if (areMultiples && Number(line) !== 0 && Number(otherLine) === 0) {
    giveLineToRuns(own, line)
    own.style.lineHeight = '0'
  }
  if (!isLasts) {
    if (!typed && holdsNothing(first)) giveMarkOf(first, last)
    first.append(...last.childNodes)
    return first
  }
  for (const label of first.querySelectorAll(LABEL)) label.remove()
  last.toggleAttribute('data-page-break-before', first.hasAttribute('data-page-break-before'))
  last.prepend(...(lastLabel ? [lastLabel] : []), ...first.childNodes)
  return last
}

/**
 * `text` in the look of the paragraph's character at `offset`, the first of what it is typed over (the service's DocxParagraphEditor.LookAt; Word: scripts/word-emptied-runs-probe.ps1 "typed over
 * paragraphs"); null: what stands there is no run's text, or a link's or a field's.
 */
function inLookAt(paragraph: HTMLElement, offset: number, text: string): Node | null {
  const at = domPosition(paragraph, offset + 1)
  if (!at || at.node.nodeType !== Node.TEXT_NODE || at.offset === 0) return null
  if (at.node.parentElement!.closest(`.${FAST_DOC_VIEW_FIELD_CLASS}, .${FAST_DOC_VIEW_RANGE_FIELD_CLASS}, a`)) return null
  let made: Node = paragraph.ownerDocument.createTextNode(text)
  for (let run = at.node.parentElement!; run !== paragraph; run = run.parentElement!) {
    const look = run.cloneNode(false)
    look.appendChild(made)
    made = look
  }
  return made
}

/**
 * A delete over paragraphs drawn by the page: the first block's paragraph up to `startOffset`, `typed` over it, then the last block's
 * from `endOffset`, each behind so many of the things there (whose formatting: joinedDrawing), or null (see splitDrawnParagraph). `isNext`: no paragraph is between them.
 */
export function cutDrawnParagraphs(first: HTMLElement, startOffset: number, last: HTMLElement, endOffset: number, typed = '', isNext = true, startPlaces = 0, endPlaces = 0): string | null {
  const into = drawnParagraph(drawnCopy(first))
  const from = drawnParagraph(drawnCopy(last))
  if (!into || !from) return null
  const whole = [into.outerHTML, from.outerHTML]
  const isInFirst = startOffset < domText(into).length
  const over = !typed ? null : isInFirst ? inLookAt(into, startOffset, typed) : isNext ? inLookAt(from, 0, typed) : null
  if (typed && !over) return null
  const after = into.ownerDocument.createRange()
  const start = domPositionBeside(into, startOffset, startPlaces)
  if (!start) return null
  after.setStart(start.node, start.offset)
  after.setEnd(into, into.childNodes.length)
  after.deleteContents()
  const label = from.querySelector(LABEL)
  const before = from.ownerDocument.createRange()
  before.setStart(from, 0)
  const end = domPositionBeside(from, endOffset, endPlaces)
  if (end) before.setEnd(end.node, end.offset)
  else before.setEnd(from, from.childNodes.length)
  // (an empty one keeps the run that stands ready in it: its mark's look)
  if (!holdsNothing(from)) before.deleteContents()
  const joined = joinedDrawing(into, from, label, over, isInFirst)
  if (typed) {
    // the text's direction, and the run it makes where that is not the run's, are the file's to say (DocxTextDirection.Directed)
    joined.setAttribute(READ_FROM_FILE_ATTRIBUTE, 'always')
  }
  dropEmptyRuns(joined)
  return drawOwnLines(withLastLine(joined).outerHTML, whole)
}

/** A join drawn by the page: the first block's paragraph with the second's content after its own (joinedDrawing), or null (see splitDrawnParagraph). */
export function joinDrawnParagraphs(first: HTMLElement, second: HTMLElement): string | null {
  const into = drawnParagraph(drawnCopy(first))
  const from = drawnParagraph(drawnCopy(second))
  if (!into || !from) return null
  return withLastLine(joinedDrawing(into, from, from.querySelector(LABEL))).outerHTML
}

/** The drawn-only element, or the thing (isThing), (up to `root`) holding `node`, or null. */
function lockedAncestor(root: Node, node: Node): Element | null {
  let found: Element | null = null
  for (let at: Node | null = node; at && at !== root; at = at.parentNode)
    if (lockedText(at) !== null) found = at as Element
  return found
}

function textBefore(root: Node, stop: Node): number {
  let length = 0
  walk(root, (node, locked) => {
    if (node === stop) return true
    length += ownLength(node, locked)
    return false
  }, stop, () => { length += 1; return false })
  return length
}

/**
 * Depth-first over `root`'s descendants; `visit`, told each one's lockedText, returns true to stop. Stops at `stop` before entering it. `between`: told
 * before each table cell paragraph after the first (the mark between two of them), true to stop.
 */
function walk(root: Node, visit: (node: Node, locked: string | null) => boolean, stop?: Node, between?: (previous: Element, next: Element) => boolean,
              seen: { paragraph: Element | null } = { paragraph: null }): boolean {
  for (let child = root.firstChild; child; child = child.nextSibling) {
    if (between && cellOfParagraph(child)) {
      if (seen.paragraph && between(seen.paragraph, child as Element)) return true
      seen.paragraph = child as Element
    }
    const locked = lockedText(child)
    if (visit(child, locked) || child === stop) return true
    // a drawn-only part counts as a whole (lockedText), never its inside
    if (child.firstChild && locked === null && walk(child, visit, stop, between, seen)) return true
  }
  return false
}

function indexOf(node: Node): number {
  let index = 0
  for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) index++
  return index
}

/**
 * True when the DOM position (node, offset) in `root` comes right after a drawn-only part with no text of its own (a
 * note's reference mark), with no text between, or in one. What is typed behind such a mark is a run of the service's making, so a key
 * the browser would type after it is the model's to type there, not the page's.
 */
export function afterEmptyDrawnPart(root: Node, node: Node, offset: number): boolean {
  return lockedAncestor(root, node) !== null || emptyDrawnPartBefore(root, node, offset) !== null
}

/**
 * True when text typed over [from, to) of `root`'s text (from === to: at the caret (node, offset)) meets the edge of a link, or of a field
 * that is a range of text. The model types outside one before its first character and after its last (the service's DocxLinks.OutsideAt, as LibreOffice),
 * where the browser types into the link's element: the key is the model's to type there, not the page's.
 */
export function meetsLinkEdge(root: Element, node: Node, offset: number, from: number, to: number): boolean {
  if (root.getElementsByTagName('a').length === 0 && root.getElementsByClassName(FAST_DOC_VIEW_RANGE_FIELD_CLASS).length === 0) return false
  if (from === to) {
    // a caret (every key typed): its own link's text alone, or the text just before it
    const own = linkOf(root, node, LINK_OR_RANGE_FIELD)
    if (!own) return linkEndsBefore(root, node, offset)
    const at = domOffset(own, node, offset)
    return at === 0 || at === domText(own).length
  }
  // a selection: the links' places in one walk
  let length = 0, link: Element | null = null, start = 0, meets = false
  const close = () => { if (link && from <= length && to >= start && !(from > start && to < length)) meets = true }
  walk(root, (one, locked) => {
    const own = isOwnTextNode(one) ? (one as Text).data : isBreak(one) ? '\n' : locked
    if (!own) return false
    const inLink = linkOf(root, one, LINK_OR_RANGE_FIELD)
    if (inLink !== link) { close(); link = inLink; start = length }
    length += own.length
    return meets
  }, undefined, () => { close(); link = null; length += 1; return meets })
  close()
  return meets
}

const LINK_OR_RANGE_FIELD = `a, .${FAST_DOC_VIEW_RANGE_FIELD_CLASS}`

/** The last text before (node, offset), in its own cell paragraph, is a link's or a range field's. */
function linkEndsBefore(root: Element, node: Node, offset: number): boolean {
  if (node.nodeType === Node.TEXT_NODE && offset > 0) return false
  const isText = node.nodeType === Node.TEXT_NODE
  let before = isText ? node.previousSibling : offset > 0 ? node.childNodes[offset - 1] ?? null : null
  let parent = isText ? node.parentNode : node      // whose child `before` is
  for (;;) {
    while (!before) {
      if (!parent || parent === root || cellOfParagraph(parent)) return false
      before = parent.previousSibling
      parent = parent.parentNode
    }
    if (cellOfParagraph(before)) return false
    if (domText(before) !== '') break
    before = before.previousSibling
  }
  // its last text (what is drawn whole, a tab, counts as one)
  let last: Node = before
  while (lockedText(last) === null && last.firstChild) {
    let child: Node = last.lastChild!
    while (domText(child) === '' && child.previousSibling) child = child.previousSibling
    last = child
  }
  return linkOf(root, last, LINK_OR_RANGE_FIELD) !== null
}

/** Whether a field that is a range of text begins (`forward`) or ends at `offset` of `root`'s text: the caret there stands outside it. */
export function rangeFieldBeside(root: Element, offset: number, forward: boolean): boolean {
  for (const field of root.getElementsByClassName(FAST_DOC_VIEW_RANGE_FIELD_CLASS)) {
    const length = domText(field).length
    if (length > 0 && textBefore(root, field) + (forward ? 0 : length) === offset) return true
  }
  return false
}

/** The drawn-only part with no text right before (node, offset) - no text between - or null. */
function emptyDrawnPartBefore(root: Node, node: Node, offset: number): Element | null {
  if (node.nodeType === Node.TEXT_NODE && offset > 0) return null
  // the node just before the position
  let previous: Node | null = node.nodeType === Node.TEXT_NODE ? node.previousSibling
    : offset > 0 ? node.childNodes[offset - 1] ?? null : node.previousSibling
  let at: Node | null = node.nodeType === Node.TEXT_NODE || offset === 0 ? node : null
  for (;;) {
    while (!previous && at && at !== root) {
      if (cellOfParagraph(at)) return null       // a cell paragraph's start: what is before it is another paragraph's
      at = at.parentNode; previous = at && at !== root ? at.previousSibling : null
    }
    if (!previous) return null
    const locked = lockedText(previous)
    // a list label is not in the text: the item's start is after it, never before
    if (locked !== null && (previous as Element).classList.contains('list-marker')) return null
    if (locked !== null) return locked.length === 0 ? previous as Element : null
    if (previous.nodeType === Node.TEXT_NODE) {
      if ((previous as Text).data.length > 0) return null
    } else if (previous.nodeName === 'BR') return null
    else if (previous.lastChild) { previous = previous.lastChild; continue }
    at = previous
    previous = previous.previousSibling
  }
}

/**
 * One character on from text offset `offset` of `root`, over the breaks there that the pages hide (LibreOffice counts them with the one beside
 * them: no place of its own on either side), so that the step is seen; nor does it end between two breaks. Null: only such breaks are left on that side.
 */
export function stepOverBreak(root: Element, offset: number, forward: boolean): number | null {
  const text = domText(root)
  const hidden = new Set([...root.querySelectorAll(PAGE_BREAK_JOINED_SELECTOR)].map((mark) => textBefore(root, mark)))
  const overHidden = (at: number) => { while (forward ? hidden.has(at) : at > 0 && hidden.has(at - 1)) at += forward ? 1 : -1; return at }
  const at = overHidden(offset)
  if (forward ? at >= text.length : at <= 0) return null
  const to = at + (forward ? Math.max(1, nextCharLength(text, at)) : -Math.max(1, prevCharLength(text, at)))
  return text[forward ? at : to] === '\n' ? overHidden(to) : to
}

/**
 * Whether a drawn part that is one character of the text - a page or column break, a field - is the next thing after (`forward`) or before the
 * DOM position (node, offset) in `root`: no text and no other drawn part between. The browser has no caret stop of its own for it and no range
 * that deletes it alone.
 */
export function drawnCharacterBeside(root: Node, node: Node, offset: number, forward: boolean): boolean {
  if (node.nodeType === Node.TEXT_NODE && (forward ? offset < (node as Text).data.length : offset > 0)) return false
  let at = node
  let next: Node | null = node.nodeType === Node.TEXT_NODE ? null : node.childNodes[forward ? offset : offset - 1] ?? null
  for (;;) {
    while (!next) {
      if (at === root || cellOfParagraph(at)) return false      // the paragraph's edge
      next = forward ? at.nextSibling : at.previousSibling
      if (!next) at = at.parentNode!
    }
    if (lockedText(next) !== null) {
      if ((next as Element).matches(`${FAST_DOC_VIEW_BREAK_SELECTOR}, .${FAST_DOC_VIEW_FIELD_CLASS}`)) return true
      if (!(next as Element).classList.contains(PAGE_MARK_LINE_CLASS)) return false
    } else if (next.nodeType === Node.TEXT_NODE) {
      if ((next as Text).data.length > 0) return false
    } else if (next.nodeName === 'BR') return false
    else {
      const child: Node | null = forward ? next.firstChild : next.lastChild
      if (child) { next = child; continue }
    }
    at = next
    next = null
  }
}

/**
 * VS Code's injected text with cursor stops on its left only (model.ts InjectedTextCursorStops.Left): a caret right after
 * a drawn part that has no place in the text (a floating picture) stands before it instead - before the part and every wrapper that
 * holds nothing but it, where the model types. Null: the position is not after such a part; behind one that has a place
 * (a note's mark, a picture in the line) the caret stays.
 */
export function positionBeforeEmptyDrawnPart(root: Node, node: Node, offset: number): { node: Node; offset: number } | null {
  const part = emptyDrawnPartBefore(root, node, offset)
  return part && !isThing(part) ? positionBefore(root, part) : null
}

/** The place before a drawn part and every wrapper that holds nothing but it. */
function positionBefore(root: Node, part: Node): { node: Node; offset: number } {
  while (part.parentNode && part.parentNode !== root && part.parentNode.nodeType === Node.ELEMENT_NODE
         && domText(part.parentNode) === '' && !(part.parentNode as Element).hasAttribute('data-fast-doc-view-text-root')
         && (part.parentNode as Element).tagName !== 'P' && !/^H[1-6]$/.test((part.parentNode as Element).tagName))
    part = part.parentNode
  const parent = part.parentNode!
  // the end of the text just before, when there is one: the browser types into that text node (its run, as the model does)
  const before = part.previousSibling
  if (before?.nodeType === Node.TEXT_NODE) return { node: before, offset: (before as Text).data.length }
  return { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, part) }
}
