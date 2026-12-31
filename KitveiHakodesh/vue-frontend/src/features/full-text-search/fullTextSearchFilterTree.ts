import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'
import type { BookRow } from '@/webview-host/queries.types'
import type { TreeNodeItem } from '@/components/treeTypes'

/**
 * The FTS filter tree as TreeView rows: one flat list in tree order (a category, its
 * subcategories, its books, its computer files), and the per-category totals and check
 * states the rows show - each worked out ONCE per change, in one pass over the tree,
 * never per row.
 */

type ComputerFile = NonNullable<CategoryNode['files']>[number]

export type FilterTreeItem =
  | { kind: 'category'; category: CategoryNode }
  | { kind: 'book'; book: BookRow; parent: CategoryNode }
  | { kind: 'file'; file: ComputerFile }

/** A row of the filter tree. `item` is the live catalog object behind it. */
export interface FilterTreeRow extends TreeNodeItem {
  /** Stable for the life of the tree: the same category, book or file keeps its row object. */
  key: string
  item: FilterTreeItem
}

/** Results per category, summed over its whole subtree. */
export function categoryResultTotals(roots: readonly CategoryNode[], resultCounts: ReadonlyMap<number, number>): Map<number, number> {
  const totals = new Map<number, number>()
  const visit = (node: CategoryNode): number => {
    let total = 0
    for (const child of node.children) total += visit(child)
    for (const book of node.books) total += resultCounts.get(book.id) ?? 0
    totals.set(node.id, total)
    return total
  }
  for (const root of roots) visit(root)
  return totals
}

export interface CategoryCheckState {
  checked: boolean
  indet: boolean
}

/**
 * The tri-state box of every category: its subtree's books plus its own computer files
 * (a computer folder's files count only once it has been opened). A computer folder not
 * opened yet has nothing to count: its own checked state stands (any unloaded folder when
 * `uncheckedFolderIds` is passed), partial when it is in `partialFolderIds` (something inside it is unchecked).
 */
export function categoryCheckStates(
  roots: readonly CategoryNode[],
  checkedBookIds: ReadonlySet<number>,
  checkedFilePaths?: ReadonlySet<string>,
  uncheckedFolderIds?: ReadonlySet<number>,
  partialFolderIds?: ReadonlySet<number>,
  /** Folders with a top row of their own: they count for their own box only, not for the folder around them. */
  topRows: readonly CategoryNode[] = roots,
): Map<number, CategoryCheckState> {
  const states = new Map<number, CategoryCheckState>()
  // Counts books, files AND unopened folders (one item each, by their own box), so a file
  // or folder unchecked deep down makes every folder above it partial, not just its parent.
  const visit = (node: CategoryNode): { items: number; checkedItems: number } => {
    let items = node.books.length
    let checkedItems = 0
    for (const book of node.books) if (checkedBookIds.has(book.id)) checkedItems++
    for (const child of node.children) {
      if (topRows.includes(child)) continue
      const sub = visit(child)
      items += sub.items
      checkedItems += sub.checkedItems
    }
    const files = node.files ?? []
    items += files.length
    for (const file of files) if (checkedFilePaths?.has(file.path)) checkedItems++
    // With uncheckedFolderIds given (UserSpace, whose catalog folders also load when opened),
    // any folder with nothing loaded keeps its own state; without it (the catalog FTS page)
    // only computer folders do.
    if ((node.files !== undefined || uncheckedFolderIds !== undefined) && items === 0) {
      const checked = !uncheckedFolderIds?.has(node.id)
      if (checked && partialFolderIds?.has(node.id)) {
        states.set(node.id, { checked: false, indet: true })
        return { items: 2, checkedItems: 1 }   // some of it: every folder above is partial too
      }
      states.set(node.id, { checked, indet: false })
      return { items: 1, checkedItems: checked ? 1 : 0 }
    }
    states.set(node.id, {
      checked: items > 0 && checkedItems === items,
      indet: checkedItems > 0 && checkedItems < items,
    })
    return { items, checkedItems }
  }
  for (const root of roots) visit(root)
  return states
}

/** The boxes as shown: a folder's box also counts the folders inside it that have a top row of their own (`innerRows`, by folder id). */
export function withInnerRows(states: ReadonlyMap<number, CategoryCheckState>, innerRows: ReadonlyMap<number, readonly CategoryNode[]>): Map<number, CategoryCheckState> {
  const shown = new Map(states)
  for (const [id, rows] of innerRows) {
    const all = [id, ...rows.map((row) => row.id)].flatMap((folder) => states.get(folder) ?? [])
    const checked = all.every((s) => s.checked)
    shown.set(id, { checked, indet: !checked && all.some((s) => s.checked || s.indet) })
  }
  return shown
}

/** The categories with results - what "expand all" opens after a search. */
export function expandableCategoryRowIds(rows: readonly FilterTreeRow[], totals: ReadonlyMap<number, number>): number[] {
  return rows
    .filter((row) => row.item.kind === 'category' && row.hasChildren && (totals.get(row.item.category.id) ?? 0) > 0)
    .map((row) => row.id)
}

/**
 * Builds the filter tree's rows, reusing row objects across calls so an update (new
 * counts, a folder loaded) changes only the rows it shows or hides.
 */
export function createFilterTreeRows() {
  const rowsByKey = new Map<string, FilterTreeRow>()
  let nextId = 1

  function row(key: string, parentId: number | null, level: number, hasChildren: boolean, text: string, item: FilterTreeItem): FilterTreeRow {
    const known = rowsByKey.get(key)
    if (known && known.parentId === parentId && known.level === level && known.hasChildren === hasChildren && known.text === text) {
      // The live object can be a new one with the same identity (a reloaded folder).
      known.item = item
      return known
    }
    const made: FilterTreeRow = { id: known?.id ?? nextId++, key, parentId, level, hasChildren, text, item }
    rowsByKey.set(key, made)
    return made
  }

  /**
   * Every node is listed, with results or without (the filter never hides what can be checked;
   * the rows only show counts), collapsed or not (TreeView shows what its expanded ancestors reveal).
   */
  return function build(
    roots: readonly CategoryNode[],
    /** False for lazily titled books (summaryBook rows): the row reads the title when drawn, so only drawn rows fetch it. */
    bookTitlesInText = true,
  ): FilterTreeRow[] {
    const rows: FilterTreeRow[] = []
    const topRows = new Set(roots)
    const visit = (node: CategoryNode, parentId: number | null, level: number) => {
      // `files` is set on every computer folder, loaded or not: it can always be opened.
      const hasChildren = node.children.length > 0 || node.books.length > 0 || node.files !== undefined || (node.bookCount ?? 0) > 0
      const own = row(`c${node.id}`, parentId, level, hasChildren, node.title, { kind: 'category', category: node })
      rows.push(own)
      // A folder with a top row of its own is not listed a second time inside the folder around it.
      for (const child of node.children) if (!topRows.has(child)) visit(child, own.id, level + 1)
      for (const book of node.books) {
        rows.push(row(`b${node.id}/${book.id}`, own.id, level + 1, false, bookTitlesInText ? book.title : '', { kind: 'book', book, parent: node }))
      }
      for (const file of node.files ?? []) {
        rows.push(row(`f${node.id}/${file.path}`, own.id, level + 1, false, file.title || file.name, { kind: 'file', file }))
      }
    }
    for (const root of roots) visit(root, null, 0)
    return rows
  }
}
