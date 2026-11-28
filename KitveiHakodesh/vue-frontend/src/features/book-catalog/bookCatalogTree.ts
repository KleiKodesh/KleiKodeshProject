import type { BookRow, CategoryRow } from '@/webview-host/queries.types'

// Row shapes come FROM the data layer; this file only adds the tree view model below.
// Consumers import the rows from queries.types directly — no re-export here, so there
// is exactly one path to each type.

/** A file on disk under a user-space computer folder. The catalog itself never has these. */
export interface LocalFileItem {
  /** Absolute path - also the item's identity. */
  path: string
  /** File name with its extension. */
  name: string
  /** Hebrew name to show instead of the file name (Torat Emet books); absent = the file name. */
  title?: string
  /** The folder line with Hebrew folder names (Torat Emet books), in search results; absent = the real folder. */
  folderTitle?: string
}

export interface CategoryNode extends CategoryRow {
  children: CategoryNode[]
  books: BookRow[]
  /** UserSpace only: the openable files of a computer folder, listed after its subfolders. */
  files?: LocalFileItem[]
  /**
   * Ids of every book in this node's whole subtree, precomputed once at load.
   * The filter tree reads this for its checked/indeterminate/count state; without
   * it each node would re-flatten its subtree on every render, which is O(N·depth)
   * across the tree and froze the UI when "expand all" mounted every node at once.
   */
  subtreeBookIds?: number[]
  /** Browsed catalog folders: books in the folder's whole subtree (from Core; the ids are not held). */
  bookCount?: number
}

/** Custom (user-defined) entries have negative IDs and always sort after DB entries. */
function customLast(a: { id: number }, b: { id: number }): number {
  const aCustom = a.id < 0 ? 1 : 0
  const bCustom = b.id < 0 ? 1 : 0
  return aCustom - bCustom
}

export function buildTree(categories: CategoryRow[], books: BookRow[]): CategoryNode[] {
  const map = new Map<number, CategoryNode>()
  for (const cat of categories) map.set(cat.id, { ...cat, children: [], books: [] })

  const orphanedBooks: BookRow[] = []
  for (const book of books) {
    const node = map.get(book.categoryId)
    if (node) node.books.push(book)
    else orphanedBooks.push(book)
  }

  const roots: CategoryNode[] = []
  for (const node of map.values())
    node.parentId == null ? roots.push(node) : (map.get(node.parentId)?.children.push(node) ?? roots.push(node))

  // Sort custom entries (negative IDs) to the end at every level
  for (const node of map.values()) {
    node.children.sort(customLast)
    node.books.sort(customLast)
  }
  roots.sort(customLast)

  // Attach orphaned books (missing category row) to a synthetic node at the end
  if (orphanedBooks.length > 0) {
    roots.push({
      id: -999999,
      parentId: null,
      title: 'ספרים נוספים',
      level: 0,
      children: [],
      books: orphanedBooks,
    })
  }

  return roots
}

/**
 * Top-level categories the catalog does not browse. "אודות" holds the collection's
 * own about/credits material rather than seforim, so it is noise in a shelf the
 * user is browsing for a book.
 *
 * NEVER shown anywhere — neither the folder nor any book under it. Core owns the rule
 * (SeforimDbHiddenShelf.cs) and filters browsing, catalog/title search, full-text
 * search and book lists; this copy only keeps the shelf out of the booksDataStore
 * tree, which is built from Core's raw getAllCategories/getAllBooks. A link that
 * already points at one of its books still opens it (direct opens by id are not
 * filtered).
 */
const HIDDEN_ROOT_CATEGORY_PREFIX = 'אודות'

/**
 * The root's children minus the categories the catalog does not browse. Top level
 * only: this hides one shelf, and a category deeper in the tree that happens to
 * start with the same word is a real subject heading, not this one.
 *
 * Matched on the FIRST WORD, not the whole title: in the shipped database the
 * category is two words — the second names the program — so an exact-title test
 * silently matches nothing, and hard-coding the full title would break the moment
 * that second word is reworded. The word alone heads no real subject shelf.
 */
export function withoutHiddenCategories(children: CategoryNode[]): CategoryNode[] {
  return children.filter((node) => {
    const [firstWord] = node.title.trim().split(/\s+/)
    return firstWord !== HIDDEN_ROOT_CATEGORY_PREFIX
  })
}

/**
 * Bottom-up pass that fills `subtreeBookIds` on every node so the filter tree
 * never has to recursively flatten a subtree at render time. Returns the ids so
 * callers can reuse the top-level result if needed.
 */
export function assignSubtreeBookIds(nodes: CategoryNode[]): void {
  for (const node of nodes) {
    assignSubtreeBookIds(node.children)
    const ids: number[] = node.books.map((b) => b.id)
    for (const child of node.children) {
      if (child.subtreeBookIds) ids.push(...child.subtreeBookIds)
    }
    node.subtreeBookIds = ids
  }
}

/**
 * Fills `parentPath` on every book and returns all books sorted by `treeOrder`.
 *
 * `treeOrder` is NOT computed here. It is the library-wide precedence the service computes
 * once (SeforimDbBookTreeOrder.cs: a folder's base texts, then its subfolders, then its other
 * books) and ships on each row, so catalog search, full-text results and the commentary panel
 * all rank by the same number. A book without one (a custom, negative-id book the server never
 * saw) is numbered after the last server value, in tree position, so every book has one.
 */
export function assignFullPaths(nodes: CategoryNode[]): BookRow[] {
  const inTreePosition: BookRow[] = []
  walkPaths(nodes, '', inTreePosition)

  let next = 0
  for (const book of inTreePosition)
    if (book.treeOrder !== undefined && book.treeOrder >= next) next = book.treeOrder + 1
  for (const book of inTreePosition)
    if (book.treeOrder === undefined) book.treeOrder = next++

  return inTreePosition.sort((a, b) => a.treeOrder! - b.treeOrder!)
}

function walkPaths(nodes: CategoryNode[], parentPath: string, out: BookRow[]): void {
  for (const node of nodes) {
    const nodePath = parentPath ? `${parentPath} / ${node.title}` : node.title
    walkPaths(node.children, nodePath, out)
    for (const book of node.books) {
      book.parentPath = nodePath
      out.push(book)
    }
  }
}

const PERIOD_KEYWORDS: [string, string][] = [
  ['ראשונים', 'ראשונים'],
  ['אחרונים', 'אחרונים'],
  // Checked before the topical keywords below so a contemporary-authors subcategory wins
  // over an ancestor topic. The FTS chronological sort treats this as one of the only three
  // era labels it trusts (see ftsChronology.ts); without it that era is unreachable.
  ['מחברי זמננו', 'מחברי זמננו'],
  ['מדרש', 'מדרש'],
  ['תלמוד', 'תלמוד'],
  ['תוספתא', 'תוספתא'],
  ['תנ"ך', 'תנ"ך'],
  ['מקרא', 'תנ"ך'],
]

function detectPeriod(title: string): string | null {
  if (title === 'משנה') return 'משנה'
  for (const [keyword, period] of PERIOD_KEYWORDS) if (title.includes(keyword)) return period
  return null
}

/** Single-pass traversal: returns a meaningful commentary group label and root category.
 *  Mirrors the resolveGroupLabel logic so the result is computed once at catalog load. */
export function findCategoryMeta(
  categoryId: number,
  map: Map<number, CategoryNode>,
): {
  period: string | null
  root: string | null
} {
  const visited = new Set<number>()
  let rootCat: CategoryNode | undefined
  let mifarsheimParentTitle: string | null = null
  let fallbackPeriod: string | null = null

  let currentId: number | null | undefined = categoryId
  while (currentId != null) {
    if (visited.has(currentId)) break
    visited.add(currentId)
    const cat = map.get(currentId)
    if (!cat) break

    if (cat.parentId == null) {
      rootCat = cat
      break
    }

    const title = cat.title

    // חברותא
    if (title === 'ביאור חברותא' || title === 'הערות על ביאור חברותא')
      return { period: 'חברותא', root: rootCat?.title ?? null }

    // "על ה..." commentary buckets
    if (
      title.includes('על התנ״ך') ||
      title.includes('על התנ"ך') ||
      title.includes('על התלמוד') ||
      title.includes('על המשנה') ||
      title.includes('על המשניות') ||
      title.includes('על הש"ס') ||
      title.includes('על השס')
    )
      return { period: title, root: rootCat?.title ?? null }

    // Broad families
    if (title.includes('חסידות')) return { period: 'חסידות', root: rootCat?.title ?? null }
    if (title.includes('מילונים')) return { period: 'מילונים', root: rootCat?.title ?? null }
    if (title === 'מחברי זמננו') return { period: 'מחברי זמננו', root: rootCat?.title ?? null }
    if (title === 'ראשונים') return { period: 'ראשונים', root: rootCat?.title ?? null }

    // מפרשים → "מפרשים על <parent>" — capture once, keep walking for a more specific match
    if (title === 'מפרשים' && mifarsheimParentTitle === null) {
      const parent = cat.parentId != null ? map.get(cat.parentId) : null
      mifarsheimParentTitle = parent?.title ?? ''
    }

    // Classic period fallback
    if (!fallbackPeriod) fallbackPeriod = detectPeriod(title)

    currentId = cat.parentId
  }

  if (mifarsheimParentTitle !== null)
    return { period: `מפרשים על ${mifarsheimParentTitle}`, root: rootCat?.title ?? null }

  return {
    period: fallbackPeriod ?? (rootCat ? rootCat.title : null),
    root: rootCat?.title ?? null,
  }
}

/**
 * The chain of nodes from `root`'s children down to the category `categoryId`,
 * inclusive — the catalog's browse path minus the root. Null when the category is
 * not under `root` (deleted, or hidden from browsing).
 */
export function findCategoryChain(root: CategoryNode, categoryId: number): CategoryNode[] | null {
  for (const child of root.children) {
    if (child.id === categoryId) return [child]
    const below = findCategoryChain(child, categoryId)
    if (below) return [child, ...below]
  }
  return null
}
