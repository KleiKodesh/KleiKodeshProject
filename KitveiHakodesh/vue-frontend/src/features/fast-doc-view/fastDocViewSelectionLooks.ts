/** What the selection looks like in an editing host: read by the text's editor and by a note being typed in. */
import type { PendingFormat } from './sentFormats'
import { CELLS_ROW, SELECTED_CELL } from './useFastDocViewCellSelection'

/** Bold / italic / underline once `pending` is on them. */
export function looksWith(drawn: { bold: boolean; italic: boolean; underline: boolean }, pending: PendingFormat | null) {
  if (!pending) return drawn
  const base = pending.clear ? { bold: false, italic: false, underline: false } : drawn
  const { bold, italic, underline, underlineStyle } = pending.format
  return { bold: bold ?? base.bold, italic: italic ?? base.italic, underline: underline ?? (underlineStyle ? underlineStyle !== 'none' : base.underline) }
}

/**
 * The element holding the first character inside the selection (document order, whichever way it was made; a run
 * boundary at its start skipped), or the caret's element when it is collapsed. Over cells of a table: the first in a selected cell.
 */
export function firstTextInSelectionOf(hostWindow: Window, root: HTMLElement | null): Element | null {
  const selection = hostWindow.getSelection()
  if (!selection || selection.rangeCount === 0 || !root) return null
  const range = selection.getRangeAt(0)
  const start = range.startContainer
  const parentOf = (node: Node) => node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
  if (range.collapsed) return parentOf(start)
  const row = parentOf(start)?.closest(`.${CELLS_ROW}`)
  if (row && parentOf(range.endContainer)?.closest(`.${CELLS_ROW}`)) {
    for (let at: Element | null = row; at?.classList.contains(CELLS_ROW); at = at.nextElementSibling)
      for (const cell of at.children) if (cell.classList.contains(SELECTED_CELL)) {
        const texts = hostWindow.document.createTreeWalker(cell, NodeFilter.SHOW_TEXT, (node) => (node as Text).data.length && !node.parentElement!.closest('.list-marker, .te-label') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP)
        if (texts.nextNode()) return texts.currentNode.parentElement
      }
    return parentOf(start)
  }
  if (start.nodeType === Node.TEXT_NODE && range.startOffset < (start as Text).data.length) return start.parentElement
  const walker = hostWindow.document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node === start || !(node as Text).data.length || !range.intersectsNode(node)) continue
    if (range.comparePoint(node, 0) >= 0) return node.parentElement
  }
  return parentOf(start)
}

/** Bold / italic / underline as the selection's first character is drawn. */
export function drawnLooksOf(hostWindow: Window, root: HTMLElement | null): { bold: boolean; italic: boolean; underline: boolean } {
  const element = firstTextInSelectionOf(hostWindow, root)
  if (!element || !root?.contains(element)) return { bold: false, italic: false, underline: false }
  const style = hostWindow.getComputedStyle(element)
  let underline = false
  for (let at: Element | null = element; at && at !== root; at = at.parentElement)
    if (hostWindow.getComputedStyle(at).textDecorationLine.includes('underline')) { underline = true; break }
  return { bold: Number(style.fontWeight) >= 600, italic: style.fontStyle === 'italic', underline }
}
