import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'

/** The folder tree of a folder search's result files, for the filter panel: only folders holding results. */
export interface FolderSearchResultTree {
  roots: CategoryNode[]
  /** Result files per folder node, over its whole subtree. */
  totals: Map<number, number>
  /** Every result file path under a folder node (its subtree). */
  filePathsOf: (node: CategoryNode) => string[]
  /** The folder a node stands for. */
  folderPathOf: (node: CategoryNode) => string
}

type Display = { folderTitle: (path: string) => string; fileTitle: (path: string) => string }

// One id per folder path for the app's life: the panel keeps rows and open folders by id, and the tree is
// rebuilt as results arrive.
const idByFolder = new Map<string, number>()
function folderId(folderPath: string): number {
  const key = folderPath.toLowerCase()
  let id = idByFolder.get(key)
  if (id === undefined) {
    id = -(idByFolder.size + 1)
    idByFolder.set(key, id)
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
export function buildFolderSearchResultTree(paths: readonly string[], display: Display): FolderSearchResultTree {
  const makeNode = (title: string, folderPath: string): CategoryNode & { folderPath: string } => ({
    id: folderId(folderPath), parentId: null, title, level: 0, children: [], books: [], files: [], folderPath,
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
  const roots = start === top ? top.children : start.files!.length ? [start] : start.children

  const totals = new Map<number, number>()
  const filesUnder = new Map<number, string[]>()
  const visit = (node: CategoryNode, level: number, parentId: number | null): string[] => {
    node.level = level
    node.parentId = parentId
    const shown = display.folderTitle((node as CategoryNode & { folderPath: string }).folderPath)
    if (shown) node.title = shown
    const all = [...node.files!.map((f) => f.path)]
    for (const child of node.children) all.push(...visit(child, level + 1, node.id))
    totals.set(node.id, all.length)
    filesUnder.set(node.id, all)
    return all
  }
  roots.forEach((r) => visit(r, 0, null))
  return {
    roots,
    totals,
    filePathsOf: (node) => filesUnder.get(node.id) ?? [],
    folderPathOf: (node) => (node as CategoryNode & { folderPath?: string }).folderPath ?? '',
  }
}
