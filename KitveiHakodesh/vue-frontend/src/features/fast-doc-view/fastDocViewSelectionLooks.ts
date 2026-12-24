/** What the selection looks like in an editing host: read by the text's editor and by a note being typed in. */
import { domPosition } from '@/features/notebooks/notebookDomText'
import { PARAGRAPH_SELECTOR } from './fastDocViewTabs'
import type { PendingFormat } from './sentFormats'

/** Bold / italic / underline once `pending` is on them. */
export function looksWith(drawn: { bold: boolean; italic: boolean; underline: boolean }, pending: PendingFormat | null) {
  if (!pending) return drawn
  const base = pending.clear ? { bold: false, italic: false, underline: false } : drawn
  const { bold, italic, underline, underlineStyle } = pending.format
  return { bold: bold ?? base.bold, italic: italic ?? base.italic, underline: underline ?? (underlineStyle ? underlineStyle !== 'none' : base.underline) }
}

/**
 * The element holding the first character inside the selection (document order, whichever way it was made; a run
 * boundary at its start skipped), or the caret's element when it is collapsed.
 */
export function firstTextInSelectionOf(hostWindow: Window, root: HTMLElement | null): Element | null {
  const selection = hostWindow.getSelection()
  if (!selection || selection.rangeCount === 0 || !root) return null
  const range = selection.getRangeAt(0)
  const start = range.startContainer
  const parentOf = (node: Node) => node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
  if (range.collapsed) return parentOf(start)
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

/** The size, in half-points, the character at text offset `offset` of `root` is drawn in; `ofParagraph`: its paragraph's own size. */
export function drawnSizeAt(hostWindow: Window, root: HTMLElement, offset: number, ofParagraph = false): number | null {
  // the character's node: at a run's end a place is still in that run
  const node = (domPosition(root, offset + 1) ?? domPosition(root, offset))?.node
  const element = (node?.nodeType === Node.TEXT_NODE ? node.parentElement : node as Element | undefined) ?? root
  const paragraph = element.closest(PARAGRAPH_SELECTOR) ?? root.querySelector(PARAGRAPH_SELECTOR)
  const px = parseFloat(hostWindow.getComputedStyle(ofParagraph && paragraph ? paragraph : element).fontSize)
  return px > 0 ? Math.round(px * 0.75 * 2) : null
}
