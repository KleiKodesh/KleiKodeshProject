/**
 * Catalog folders and books as paths, so that the UserSpace text search's scope, filter, hit counts and kept results treat them
 * as they treat computer folders and files: `catalog:\<category ids, root first>\b<book id>`. `catalog:` alone is the whole catalog.
 */
const CATALOG = 'catalog:'

export function catalogFolderPath(categoryIds: readonly number[]): string {
  return [CATALOG, ...categoryIds].join('\\')
}

export function catalogBookPath(folder: string, bookId: number): string {
  return `${folder}\\b${bookId}`
}

export function isCatalogPath(path: string): boolean {
  return path === CATALOG || path.startsWith(`${CATALOG}\\`)
}

/** The book a catalog path names; null for a folder. */
export function bookIdOfPath(path: string): number | null {
  const match = isCatalogPath(path) ? /\\b(-?\d+)$/.exec(path) : null
  return match ? Number(match[1]) : null
}

/** The category a catalog folder's path names; null for the whole catalog. */
export function categoryIdOfPath(path: string): number | null {
  const last = path.substring(path.lastIndexOf('\\') + 1)
  return path === CATALOG ? null : Number(last)
}
