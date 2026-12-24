import type { TreeNodeItem } from '@/components/treeTypes'
import type { FastDocViewHeading } from '@/webview-host/fastDocViewApi'
import type { PdfOutlineEntry } from '@/stores/bookViewStore'

/** A TOC tree row for one heading. Its `id` stays the heading's own while the document is edited (see `previous` below). */
export interface FastDocViewOutlineNode extends TreeNodeItem {
  blockIndex: number
}

/**
 * The document's headings as TreeView rows: a heading's parent is the nearest earlier
 * heading of a lower outline level (levels may skip, e.g. 1 then 3). `level` on the
 * row is its tree depth.
 *
 * `previous`: the rows before an edit. A heading the edit did not touch keeps its id and its object (only its block moves),
 * so the panel changes the edited rows alone and stays where the reader left it; nothing changed gives `previous` itself.
 * (VS Code likewise keeps its outline model and swaps the new contents in: documentSymbolsOutline.ts _setOutlineModel -> outlineModel.ts merge.)
 */
export function buildFastDocViewOutline(headings: readonly FastDocViewHeading[], previous: FastDocViewOutlineNode[] = []): FastDocViewOutlineNode[] {
  const nodes: FastDocViewOutlineNode[] = []
  const open: { node: FastDocViewOutlineNode; outlineLevel: number }[] = []
  for (const heading of headings) {
    while (open.length && open[open.length - 1]!.outlineLevel >= heading.level) open.pop()
    const parent = open[open.length - 1]?.node ?? null
    const node: FastDocViewOutlineNode = {
      id: 0,
      parentId: null,
      level: open.length,
      hasChildren: false,
      text: heading.text,
      blockIndex: heading.blockIndex,
    }
    if (parent) parent.hasChildren = true
    nodes.push(node)
    open.push({ node, outlineLevel: heading.level })
  }

  // the rows alike at both ends are the same headings; as many between them as before: those with their text or level edited
  const alike = (before: FastDocViewOutlineNode | undefined, after: FastDocViewOutlineNode) => before?.text === after.text && before.level === after.level
  const shorter = Math.min(previous.length, nodes.length)
  let start = 0
  while (start < shorter && alike(previous[start], nodes[start]!)) start++
  let tail = 0
  while (tail < shorter - start && alike(previous[previous.length - 1 - tail], nodes[nodes.length - 1 - tail]!)) tail++
  const shift = previous.length - nodes.length
  const sameCount = shift === 0
  let nextId = 1
  for (const node of previous) if (node.id >= nextId) nextId = node.id + 1

  let isSame = sameCount
  const ancestors: FastDocViewOutlineNode[] = []
  nodes.forEach((made, position) => {
    const before = position < start || sameCount ? previous[position] : position >= nodes.length - tail ? previous[position + shift] : undefined
    made.id = before?.id ?? nextId++
    ancestors.length = made.level
    made.parentId = ancestors.at(-1)?.id ?? null
    if (before && alike(before, made) && before.parentId === made.parentId && before.hasChildren === made.hasChildren) {
      if (before.blockIndex !== made.blockIndex) { before.blockIndex = made.blockIndex; isSame = false }
      nodes[position] = before
    } else isSame = false
    ancestors.push(nodes[position]!)
  })
  return isSame ? previous : nodes
}

export const OUTLINE_SEPARATOR = ' · '

/**
 * The headings as the title bar's breadcrumb reads them, each with its path. An edit that only moved headings (an Enter above
 * them) gives `previous` itself: the title bar does nothing.
 */
export function outlineBreadcrumb(nodes: readonly FastDocViewOutlineNode[], previous?: PdfOutlineEntry[]): PdfOutlineEntry[] {
  const pathById = new Map<number, string>()
  const entries = nodes.map((node) => {
    const parentPath = node.parentId == null ? '' : (pathById.get(node.parentId as number) ?? '')
    const fullPath = parentPath ? parentPath + OUTLINE_SEPARATOR + node.text : node.text
    pathById.set(node.id as number, fullPath)
    return { id: node.id as number, text: node.text, fullPath, parentPath }
  })
  const isSame = previous?.length === entries.length
    && entries.every((entry, at) => entry.id === previous[at]!.id && entry.text === previous[at]!.text && entry.fullPath === previous[at]!.fullPath)
  return isSame ? previous : entries
}
