import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'

/** The folder tree of a folder search's result files, for the filter panel: only folders holding results. */
export interface FolderSearchResultTree {
  roots: CategoryNode[]
  /** Result files per folder node, over its whole subtree. */
  totals: Map<number, number>
  /** The folder a node stands for. */
  folderPathOf: (node: CategoryNode) => string
}

type Display = { folderTitle: (path: string) => string; fileTitle: (path: string) => string }

/**
 * One id per folder path, kept by the caller for one search (the panel keeps rows and open folders by id,
 * and the tree is rebuilt as results arrive); a new search starts a new map.
 */
export type FolderIds = Map<string, number>
function folderId(ids: FolderIds, folderPath: string): number {
  const key = folderPath.toLowerCase()
  let id = ids.get(key)
  if (id === undefined) {
    id = -(ids.size + 1)
    ids.set(key, id)
  }
  return id
}

function splitPath(path: string): string[] {
  return path.split(/[\\/]/).filter((s) => s.length > 0)
}

/**
 * Groups the result files by their folders. The folders every result shares are left out (the tree starts
 * where the results part ways). Ids are negative and stable per folder, never clashing with UserSpace's own nodes.
 */
export function buildFolderSearchResultTree(paths: readonly string[], display: Display, ids: FolderIds, rootPaths: readonly string[] = []): FolderSearchResultTree {
  const makeNode = (title: string, folderPath: string): CategoryNode & { folderPath: string } => ({
    id: folderId(ids, folderPath), parentId: null, title, level: 0, children: [], books: [], files: [], folderPath,
  })
  const top = makeNode('', '')
  const childByKey = new Map<string, CategoryNode & { folderPath: string }>()
  for (const path of paths) {
    const parts = splitPath(path)
    const name = parts.pop() ?? path
    let node = top
    let folderPath = path.startsWith('\\\\') ? '\\\\' : ''
    for (const part of parts) {
      folderPath = folderPath && !folderPath.endsWith('\\') ? `${folderPath}\\${part}` : `${folderPath}${part}`
      const key = folderPath.toLowerCase()
      let child = childByKey.get(key)
      if (!child) {
        child = makeNode(part, folderPath)
        childByKey.set(key, child)
        node.children.push(child)
      }
      node = child
    }
    node.files!.push({ path, name, title: display.fileTitle(path) || undefined })
  }
  // The shared folders: down while there is one folder and no file.
  let start: CategoryNode = top
  while (start.children.length === 1 && !start.files!.length) start = start.children[0]!
  let roots = start === top ? top.children : start.files!.length ? [start] : start.children
  // The searched folders are the tree's roots (when they hold results), so the tree starts at the folder the
  // user searched, not where the results happen to part ways. Nested searched folders: the outer one covers them.
  const searched = rootPaths.map((r) => r.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase())
  const anchoredRoots = [...new Set(searched)]
    .filter((r) => !searched.some((o) => o !== r && r.startsWith(`${o}\\`)))
    // A searched folder without a result stays in the tree too (empty): the filter always lists the User Space folders.
    .map((r) => {
      const found = childByKey.get(r)
      if (found) return found
      const original = rootPaths.map((p) => p.replace(/\//g, '\\').replace(/\\+$/, '')).find((p) => p.toLowerCase() === r) ?? r
      return makeNode(splitPath(original).pop() ?? original, original)
    })
  // Only when they hold every result (a result outside them would vanish from the tree).
  const covered = paths.every((p) => anchoredRoots.some((n) => p.replace(/\//g, '\\').toLowerCase().startsWith(`${n.folderPath.toLowerCase()}\\`)))
  if (anchoredRoots.length && covered) roots = anchoredRoots

  const totals = new Map<number, number>()
  const visit = (node: CategoryNode, level: number, parentId: number | null): number => {
    node.level = level
    node.parentId = parentId
    const shown = display.folderTitle((node as CategoryNode & { folderPath: string }).folderPath)
    if (shown) node.title = shown
    let count = node.files!.length
    for (const child of node.children) count += visit(child, level + 1, node.id)
    totals.set(node.id, count)
    return count
  }
  roots.forEach((r) => visit(r, 0, null))
  return {
    roots,
    totals,
    folderPathOf: (node) => (node as CategoryNode & { folderPath?: string }).folderPath ?? '',
  }
}
