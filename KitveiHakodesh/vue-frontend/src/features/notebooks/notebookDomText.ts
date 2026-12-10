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
  const range = root.ownerDocument.createRange()
  const found = target as { node: Node; offset: number } | null
  if (found) range.setStart(found.node, found.offset)
  else { range.selectNodeContents(root); range.collapse(false) }
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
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
