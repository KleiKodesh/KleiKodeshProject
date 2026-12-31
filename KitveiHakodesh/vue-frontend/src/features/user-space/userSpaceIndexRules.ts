import type { FolderIndexState } from '@/webview-host/bridge'
import { isSameOrUnder } from './folderSearchScope'

/**
 * The catalog is the one list of the user's folders; an index is something a folder in it can have. These rules keep the two
 * together. The HebrewBooks folder's own index belongs to the HebrewBooks search page: never adopted, never deleted from here.
 */
type Index = Pick<FolderIndexState, 'folder' | 'phase' | 'lastPassUtcMs' | 'connected' | 'isHebrewBooks'>

export function isSamePath(a: string, b: string): boolean {
  return isSameOrUnder(a, b) && isSameOrUnder(b, a)
}

/**
 * Indexed folders missing from the catalog, to be added to it. Left alone: one whose drive is not connected (its place is not known
 * now), one that never opened, and one the user removed while a folder inside it still uses its index (`indexesUnusedWithout`).
 */
export function indexesToAdopt(indexes: readonly Index[], rootPaths: readonly string[], isRemoved: (folder: string) => boolean): string[] {
  return indexes
    .filter((i) => !i.isHebrewBooks && i.connected !== false && !(i.phase === 'failed' && i.lastPassUtcMs === 0))
    .map((i) => i.folder)
    .filter((folder) => !rootPaths.some((r) => isSamePath(r, folder)))
    .filter((folder) => !(isRemoved(folder) && rootPaths.some((r) => isSameOrUnder(r, folder))))
}

/** The indexes to delete with the catalog folder `removed`: those that served it and that no other catalog folder needs. */
export function indexesUnusedWithout(removed: string, otherRootPaths: readonly string[], indexes: readonly Index[]): string[] {
  const own = indexes.filter((i) => !i.isHebrewBooks && isSameOrUnder(removed, i.folder))
  return own
    .filter((i) => !otherRootPaths.some((r) => isSameOrUnder(r, i.folder)
      && !indexes.some((o) => o !== i && !isSamePath(o.folder, i.folder) && isSameOrUnder(r, o.folder) && isSameOrUnder(o.folder, i.folder))))
    .map((i) => i.folder)
}

/**
 * The catalog folders the search filter lists: every one the user added is a top row, also one inside another (user, 2026-12-31);
 * the page ties the two boxes together (`innerRowsOf`). The same folder twice is listed once.
 */
export function filterRootsOf<T>(roots: readonly T[], pathOf: (root: T) => string | undefined): T[] {
  const paths: string[] = []
  return roots.filter((root) => {
    const path = pathOf(root)
    if (!path || paths.some((p) => isSamePath(p, path))) return false
    paths.push(path)
    return true
  })
}
