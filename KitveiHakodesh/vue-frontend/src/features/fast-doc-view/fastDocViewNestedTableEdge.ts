/**
 * The places beside a table that stands in a table's cell, before it and after it: Chromium's arrows stop there and its caret stands in no paragraph. They are no places of the text (VS Code's cursor is
 * always on a text position): a letter typed there would be drawn in a line of its own. Read in the paragraph the caret is in and the one beside it alone.
 */
import { PARAGRAPH_SELECTOR } from '@fast-doc-view-paged'
import { domOffset, domText } from '@/features/notebooks/notebookDomText'
import { FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR } from './fastDocViewEditableParts'
import { elementOfNode } from './fastDocViewEditorParts'

/** A paragraph's start or its end; no paragraph: the text beside the whole block. */
export interface ParagraphEdge { paragraph: HTMLElement | null; isEnd: boolean }

const DRAWN_ONLY = `[contenteditable="false"], ${FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR}`

/** The paragraph after `from` in the text (before it). */
function paragraphBeyond(root: Element, from: Element, forward: boolean): HTMLElement | null {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, (node) => (node as Element).matches(DRAWN_ONLY) ? NodeFilter.FILTER_REJECT : (node as Element).matches(PARAGRAPH_SELECTOR) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP)
  walker.currentNode = from
  let found: Node | null
  do found = forward ? walker.nextNode() : walker.previousNode()
  while (found && (from.contains(found) || found.contains(from)))
  return found as HTMLElement | null
}

/** Where a step from the caret at `node`, `offset` goes over the edge of a table in a cell: into the text beside it. Null: no such edge is there. */
export function stepOverTableEdge(root: Element, node: Node, offset: number, forward: boolean): ParagraphEdge | null {
  const paragraph = elementOfNode(node)?.closest(PARAGRAPH_SELECTOR), table = paragraph?.closest('table')
  if (!paragraph || !table || !root.contains(table) || domOffset(paragraph, node, offset) !== (forward ? domText(paragraph).length : 0)) return null
  const beside = paragraphBeyond(root, paragraph, forward)
  // (none beside it in the block: the table stands first in the first cell)
  const isOver = beside ? beside.closest('table') !== table : root.contains(table.parentElement!.closest('table'))
  return isOver ? { paragraph: beside, isEnd: !forward } : null
}

/** The paragraph whose start a caret beside a table in a cell counts as (domOffset: the first after the place). Null: the caret is not beside one. */
export function paragraphBesideTable(root: Element, node: Node, offset: number): HTMLElement | null {
  if (node.nodeType !== Node.ELEMENT_NODE || !root.contains(node)) return null
  const element = node as Element, child = element.childNodes[offset]
  if (child?.nodeName !== 'TABLE' && element.childNodes[offset - 1]?.nodeName !== 'TABLE') return null
  // (in a cell; or before a whole table that begins with one: the browser stops there on its way in)
  if (child?.nodeType !== Node.ELEMENT_NODE || !(element.closest('td, th') || child.nodeName === 'TABLE') || element.closest(`${PARAGRAPH_SELECTOR}, ${DRAWN_ONLY}`)) return null
  return (child as Element).matches(PARAGRAPH_SELECTOR) ? child as HTMLElement : (child as Element).querySelector<HTMLElement>(PARAGRAPH_SELECTOR)
}
