/**
 * A paragraph's text as the editor counts it, read from its drawn HTML: text nodes as they are, a <br> as '\n'.
 * Edit offsets are offsets in this text; the editor edits a paragraph only when it equals the service's
 * paragraph text (so a list label, a field result or other drawn-only text never shifts an offset).
 *
 * Parts drawn, not typed (contenteditable="false", fastDocViewEditableParts: list labels, fields, note marks, pictures)
 * are not the paragraph's text and are skipped - except a tab's span, which is the tab character itself.
 */

import { FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR } from '@/features/fast-doc-view/fastDocViewEditableParts'

/**
 * A locked (drawn-only) element's share of the text ('' for most; a tab span is its tab), or null for any other node.
 * A drawn-only part counts as locked by what it is, not only by its contenteditable="false": a copy drawn without the
 * lock (a Pages-view block drawn from the typed HTML, a paragraph half split by an Enter) must not count a note mark's
 * number as text - that shifted every offset after it, and the service refused the typing there.
 */
function lockedText(node: Node): string | null {
  if (node.nodeType !== Node.ELEMENT_NODE) return null
  const element = node as Element
  if (element.getAttribute('contenteditable') !== 'false' && !element.matches(FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR)) return null
  return element.classList.contains('tab-space') ? '\t' : ''
}

/** Elements the drawing adds that are not the paragraph's own text (list labels, note marks are text too, so they fail the check). */
function isOwnTextNode(node: Node): boolean {
  return node.nodeType === Node.TEXT_NODE
}

/** The block's text: every text node in order, a <br> as '\n'. */
export function domText(root: Node): string {
  let text = ''
  walk(root, (node) => {
    if (isOwnTextNode(node)) text += (node as Text).data
    else if (node.nodeName === 'BR') text += '\n'
    else text += lockedText(node) ?? ''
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
    if (child) return textBefore(root, child)
    if (container === root) return domText(root).length
    return textBefore(root, container) + domText(container).length
  }
  return textBefore(root, container) + offset
}

/** Puts the caret at text offset `offset` of `root` (at its end when past it). */
export function placeCaret(root: HTMLElement, offset: number): void {
  const selection = root.ownerDocument.defaultView?.getSelection()
  if (!selection) return
  const range = root.ownerDocument.createRange()
  const found = domPosition(root, offset)
  if (found) range.setStart(found.node, found.offset)
  else {
    // past the text, or no text at all (an empty paragraph): inside the last element that is not drawn-only, in a text node
    let last: Element = root
    while (last.lastElementChild && lockedText(last.lastElementChild) === null && last.lastElementChild.nodeName !== 'BR') last = last.lastElementChild
    let text = last.lastChild?.nodeType === Node.TEXT_NODE ? last.lastChild as Text : null
    if (!text) {
      text = root.ownerDocument.createTextNode('')
      const lastChild = last.lastChild
      if (lastChild?.nodeName === 'BR') last.insertBefore(text, lastChild)
      else last.appendChild(text)
    }
    range.setStart(text, text.data.length)
  }
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

/** The DOM position of text offset `offset` of `root`, or null past its end. */
export function domPosition(root: Node, offset: number): { node: Node; offset: number } | null {
  let left = offset
  let target: { node: Node; offset: number } | null = null
  walk(root, (node) => {
    if (isOwnTextNode(node)) {
      const length = (node as Text).data.length
      if (left <= length) { target = { node, offset: left }; return true }
      left -= length
    } else {
      const length = node.nodeName === 'BR' ? 1 : lockedText(node)?.length ?? 0
      if (length > 0 && left === 0) { target = { node: node.parentNode!, offset: indexOf(node) }; return true }
      left -= length
    }
    return false
  })
  return target as { node: Node; offset: number } | null
}

/** The paragraph element a block draws (its only element child), or null when the drawing is another shape. */
function drawnParagraph(block: Element): Element | null {
  const children = [...block.childNodes].filter((node) => node.nodeType !== Node.TEXT_NODE || (node as Text).data.trim() !== '')
  return children.length === 1 && children[0]!.nodeType === Node.ELEMENT_NODE ? children[0] as Element : null
}

/**
 * Enter drawn by the page: the HTML of the two paragraphs a block's drawing becomes when split at text offset `offset`
 * (the second a copy of the paragraph element with the content after the place, its formatting kept), or null when the
 * block is not drawn as one paragraph element. The shown block is not changed.
 */
export function splitDrawnParagraph(block: HTMLElement, offset: number): [string, string] | null {
  const copy = block.cloneNode(true) as HTMLElement
  const paragraph = drawnParagraph(copy)
  if (!paragraph) return null
  const range = copy.ownerDocument.createRange()
  const at = domPosition(paragraph, offset)
  if (at) range.setStart(at.node, at.offset)
  else { range.selectNodeContents(paragraph); range.collapse(false) }
  range.setEnd(paragraph, paragraph.childNodes.length)
  const second = paragraph.cloneNode(false) as Element
  second.removeAttribute('id')
  second.append(range.extractContents())
  return [paragraph.outerHTML, second.outerHTML]
}

/**
 * A delete over paragraphs drawn by the page: the first block's paragraph up to `startOffset`, then the last block's
 * from `endOffset` (the first's formatting kept), or null (see splitDrawnParagraph).
 */
export function cutDrawnParagraphs(first: HTMLElement, startOffset: number, last: HTMLElement, endOffset: number): string | null {
  const into = drawnParagraph(first.cloneNode(true) as HTMLElement)
  const from = drawnParagraph(last.cloneNode(true) as HTMLElement)
  if (!into || !from) return null
  const after = into.ownerDocument.createRange()
  const start = domPosition(into, startOffset)
  if (!start) return null
  after.setStart(start.node, start.offset)
  after.setEnd(into, into.childNodes.length)
  after.deleteContents()
  const before = from.ownerDocument.createRange()
  before.setStart(from, 0)
  const end = domPosition(from, endOffset)
  if (end) before.setEnd(end.node, end.offset)
  else before.setEnd(from, from.childNodes.length)
  before.deleteContents()
  into.append(...from.childNodes)
  return into.outerHTML
}

/** A join drawn by the page: the first block's paragraph with the second's content after its own, or null (see splitDrawnParagraph). */
export function joinDrawnParagraphs(first: HTMLElement, second: HTMLElement): string | null {
  const into = drawnParagraph(first.cloneNode(true) as HTMLElement)
  const from = drawnParagraph(second.cloneNode(true) as HTMLElement)
  if (!into || !from) return null
  into.append(...from.childNodes)
  return into.outerHTML
}

/** The drawn-only element (up to `root`) holding `node`, or null. */
function lockedAncestor(root: Node, node: Node): Element | null {
  let found: Element | null = null
  for (let at: Node | null = node; at && at !== root; at = at.parentNode)
    if (lockedText(at) !== null) found = at as Element
  return found
}

function textBefore(root: Node, stop: Node): number {
  let length = 0
  walk(root, (node) => {
    if (node === stop) return true
    if (isOwnTextNode(node)) length += (node as Text).data.length
    else if (node.nodeName === 'BR') length += 1
    else length += lockedText(node)?.length ?? 0
    return false
  }, stop)
  return length
}

/** Depth-first over `root`'s descendants; `visit` returns true to stop. Stops at `stop` before entering it. */
function walk(root: Node, visit: (node: Node) => boolean, stop?: Node): boolean {
  for (let child = root.firstChild; child; child = child.nextSibling) {
    if (child === stop) { visit(child); return true }
    if (visit(child)) return true
    // a drawn-only part counts as a whole (lockedText), never its inside
    if (child.firstChild && lockedText(child) === null && walk(child, visit, stop)) return true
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
 * note's reference mark), with no text between. The model types at that text offset BEFORE such a mark (the service
 * joins the run before the place; at a paragraph's start a run of its own before the mark), so a key the browser would
 * type after it is the model's to type there, not the page's.
 */
export function afterEmptyDrawnPart(root: Node, node: Node, offset: number): boolean {
  return emptyDrawnPartBefore(root, node, offset) !== null
}

/** The drawn-only part with no text right before (node, offset) - no text between - or null. */
function emptyDrawnPartBefore(root: Node, node: Node, offset: number): Element | null {
  if (node.nodeType === Node.TEXT_NODE && offset > 0) return null
  // the node just before the position
  let previous: Node | null = node.nodeType === Node.TEXT_NODE ? node.previousSibling
    : offset > 0 ? node.childNodes[offset - 1] ?? null : node.previousSibling
  let at: Node | null = node.nodeType === Node.TEXT_NODE || offset === 0 ? node : null
  for (;;) {
    while (!previous && at && at !== root) { at = at.parentNode; previous = at && at !== root ? at.previousSibling : null }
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
 * VS Code's injected text with cursor stops on its left only (model.ts InjectedTextCursorStops.Left): a caret right after
 * a note's reference mark stands before it instead - before the mark and every wrapper that holds nothing but it (the
 * reference's superscript run), where the model types (the text goes before the mark, in a plain run). Null: the
 * position is not after such a mark.
 */
export function positionBeforeEmptyDrawnPart(root: Node, node: Node, offset: number): { node: Node; offset: number } | null {
  let part: Node | null = emptyDrawnPartBefore(root, node, offset)
  if (!part) return null
  while (part.parentNode && part.parentNode !== root && part.parentNode.nodeType === Node.ELEMENT_NODE
         && domText(part.parentNode) === '' && !(part.parentNode as Element).hasAttribute('data-fast-doc-view-text-root')
         && (part.parentNode as Element).tagName !== 'P' && !/^H[1-6]$/.test((part.parentNode as Element).tagName))
    part = part.parentNode
  const parent = part.parentNode
  if (!parent) return null
  // the end of the text just before, when there is one: the browser types into that text node (its run, as the model does)
  const before = part.previousSibling
  if (before?.nodeType === Node.TEXT_NODE) return { node: before, offset: (before as Text).data.length }
  return { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, part) }
}
