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
 * The catalog folders the search filter lists: every computer folder, with an index or without. One inside another listed folder
 * is reached through it, so it is no row of its own (unchecking it there really leaves it out of the search) - unless it has an
 * index and the one around it has none: that one starts unchecked, and must not take the indexed folder out of the search.
 */
export function filterRootsOf<T>(roots: readonly T[], pathOf: (root: T) => string | undefined, indexedFolders: readonly string[]): T[] {
  const isIndexed = (path: string) => indexedFolders.some((f) => isSameOrUnder(path, f))
  const shown: { root: T; path: string }[] = []
  for (const root of roots) {
    const path = pathOf(root)
    if (path && !shown.some((s) => isSamePath(s.path, path))) shown.push({ root, path })
  }
  return shown
    .filter((s) => !shown.some((o) => o !== s && isSameOrUnder(s.path, o.path) && (isIndexed(o.path) || !isIndexed(s.path))))
    .map((s) => s.root)
}
