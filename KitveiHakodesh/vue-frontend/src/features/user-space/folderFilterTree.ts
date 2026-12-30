import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'
import { isSameOrUnder, norm } from './folderSearchScope'
import { catalogBookPath, isCatalogPath } from './catalogPaths'

/** What the filter's folder tree shows beside its boxes. Paths are compared as the search scope compares them (`norm`). */

/** Calls `visit` with every folder above a path (normalised), the nearest first. */
function eachFolderAbove(path: string, visit: (folder: string) => void) {
  const p = norm(path)
  for (let end = p.lastIndexOf('\\'); end > 0; end = p.lastIndexOf('\\', end - 1)) visit(p.substring(0, end))
}

export interface FolderHitCounts {
  ofFile: (path: string) => number
  /** Over the folder's whole subtree, opened in the tree or not. */
  ofFolder: (path: string) => number
}

/** A folder search's hits per file and per folder. */
export function folderHitCounts(hitsPerFile: ReadonlyMap<string, number>): FolderHitCounts {
  const files = new Map<string, number>()
  const folders = new Map<string, number>()
  for (const [path, hits] of hitsPerFile) {
    const key = norm(path)
    files.set(key, (files.get(key) ?? 0) + hits)
    eachFolderAbove(path, (folder) => folders.set(folder, (folders.get(folder) ?? 0) + hits))
  }
  return { ofFile: (path) => files.get(norm(path)) ?? 0, ofFolder: (path) => folders.get(norm(path)) ?? 0 }
}

/** Every folder above one of `paths`, normalised (`norm`). */
export function foldersAbove(paths: Iterable<string>): Set<string> {
  const above = new Set<string>()
  for (const path of paths) eachFolderAbove(path, (folder) => above.add(folder))
  return above
}

/**
 * The tree's folders above `path`, outermost first, down opened folders only (a closed one has no marks inside). Something checked inside an unchecked folder takes these out of the
 * unchecked ones: the search skips an unchecked folder whole. What else is in them stays unchecked by its own mark
 * (opening an unchecked folder marks everything in it).
 */
export function treeFoldersAbove(roots: readonly CategoryNode[], path: string, pathOf: (node: CategoryNode) => string | undefined): CategoryNode[] {
  const target = norm(path)
  /** The folders from `node` down to the item; null when it is not listed there. */
  const walk = (node: CategoryNode): CategoryNode[] | null => {
    const p = pathOf(node)
    if (!p || !isSameOrUnder(path, p)) return null
    if (norm(p) === target) return []
    if (node.files?.some((f) => norm(f.path) === target)) return [node]
    if (isCatalogPath(p) && node.books.some((b) => norm(catalogBookPath(p, b.id)) === target)) return [node]
    for (const child of node.children) {
      if (roots.includes(child)) continue   // a top row of its own
      const below = walk(child)
      if (below) return [node, ...below]
    }
    return null
  }
  return roots.flatMap((root) => walk(root) ?? [])
}
