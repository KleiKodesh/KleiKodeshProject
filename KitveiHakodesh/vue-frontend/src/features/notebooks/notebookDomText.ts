/**
 * A paragraph's text as the editor counts it, read from its drawn HTML: text nodes as they are, a <br> as '\n'.
 * Edit offsets are offsets in this text; the editor edits a paragraph only when it equals the service's
 * paragraph text (so a list label, a field result or other drawn-only text never shifts an offset).
 */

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
    return false
  })
  return text
}

/** The text offset of a DOM position (node, offset) inside `root`. */
export function domOffset(root: Node, container: Node, offset: number): number {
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
  else { range.selectNodeContents(root); range.collapse(false) }
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

/** The DOM position of text offset `offset` of `root`, or null past its end. */
function domPosition(root: Node, offset: number): { node: Node; offset: number } | null {
  let left = offset
  let target: { node: Node; offset: number } | null = null
  walk(root, (node) => {
    if (isOwnTextNode(node)) {
      const length = (node as Text).data.length
      if (left <= length) { target = { node, offset: left }; return true }
      left -= length
    } else if (node.nodeName === 'BR') {
      if (left === 0) { target = { node: node.parentNode!, offset: indexOf(node) }; return true }
      left -= 1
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

/** A join drawn by the page: the first block's paragraph with the second's content after its own, or null (see splitDrawnParagraph). */
export function joinDrawnParagraphs(first: HTMLElement, second: HTMLElement): string | null {
  const into = drawnParagraph(first.cloneNode(true) as HTMLElement)
  const from = drawnParagraph(second.cloneNode(true) as HTMLElement)
  if (!into || !from) return null
  into.append(...from.childNodes)
  return into.outerHTML
}

function textBefore(root: Node, stop: Node): number {
  let length = 0
  walk(root, (node) => {
    if (node === stop) return true
    if (isOwnTextNode(node)) length += (node as Text).data.length
    else if (node.nodeName === 'BR') length += 1
    return false
  }, stop)
  return length
}

/** Depth-first over `root`'s descendants; `visit` returns true to stop. Stops at `stop` before entering it. */
function walk(root: Node, visit: (node: Node) => boolean, stop?: Node): boolean {
  for (let child = root.firstChild; child; child = child.nextSibling) {
    if (child === stop) { visit(child); return true }
    if (visit(child)) return true
    if (child.firstChild && walk(child, visit, stop)) return true
  }
  return false
}

function indexOf(node: Node): number {
  let index = 0
  for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) index++
  return index
}
