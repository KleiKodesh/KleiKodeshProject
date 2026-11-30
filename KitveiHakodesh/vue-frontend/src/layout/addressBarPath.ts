import type { Tab } from '@/stores/tabStore'
import { bookCategoryPath, bookTitle } from '@/stores/bookSummaries'
import { resolveCatalogPath as resolveCatalogPathInCore } from '@/webview-host/seforimApi'
import { logError } from '@/utils/errorLog'

/**
 * The address bar's Explorer-style full path. Catalog books live in a SQLite db,
 * so their "path" is the catalog chain (category titles + book title) joined by
 * '\'; local files show their real disk path.
 */
const SEPARATOR = '\\'
const FILE_ROUTES = new Set<string>(['/pdf-view', '/html-view', '/fast-doc-view'])

export function addressBarPath(tab: Tab | undefined): string {
  const location = locationPath(tab)
  // The reader's current TOC section (book view, PDF, FastDocView publish it on the tab).
  const toc = tab?.tocPath?.trim()
  return location && toc ? `${location}${SEPARATOR}${toc}` : location
}

export function locationPath(tab: Tab | undefined): string {
  if (!tab) return ''
  // Navigating away leaves localFilePath on the tab, so only file routes may show it.
  if (FILE_ROUTES.has(tab.route)) return tab.localFilePath ?? ''
  if (tab.route !== '/book-view' || tab.bookId == null) return ''
  const title = bookTitle(tab.bookId)
  if (!title) return tab.title
  return [...bookCategoryPath(tab.bookId), title].join(SEPARATOR)
}

/** A drive path (C:\…) or UNC share (\\server\…). */
export function isDiskPath(text: string): boolean {
  return /^[a-zA-Z]:[\\/]|^\\\\/.test(text)
}

/**
 * Normalises pasted text into a disk path: strips quotes ("Copy as path") and
 * converts file:/// URLs. Returns the text trimmed when it is neither.
 */
export function normalizePastedPath(text: string): string {
  let s = text.trim().replace(/^"(.*)"$/, '$1').trim()
  if (/^file:\/\//i.test(s)) {
    try {
      const u = new URL(s)
      let p = decodeURIComponent(u.pathname).replace(/^\/(?=[a-zA-Z]:)/, '')
      if (u.host) p = `\\\\${u.host}${p}`
      s = p.replace(/\//g, '\\')
    } catch (err) { logError('addressBarPath: normalizePastedPath', err) /* keep as typed */ }
  }
  return s
}

/** Disk path ending in a file name with an extension — anything else is treated as a folder. */
export function looksLikeFile(path: string): boolean {
  const last = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
  return /\.[^.\s]{1,6}$/.test(last)
}

/** A catalog book as an address names it (its title is the matched address segment). */
export interface AddressBook { id: number; title: string }

/** Core's walk; a failed call matches nothing (the caller falls back as for an unknown path). */
async function walkCatalog(segments: string[]) {
  try {
    return await resolveCatalogPathInCore(segments)
  } catch (err) {
    console.error('[addressBarPath] resolveCatalogPath failed:', err)
    return { matchedDepth: 0 } as Awaited<ReturnType<typeof resolveCatalogPathInCore>>
  }
}

export type CatalogTarget = { kind: 'book'; book: AddressBook } | { kind: 'category'; categoryId: number }

/**
 * Walks the catalog by '\' or '/' separated titles (Core resolveCatalogPath). The last segment
 * may be a book in the reached category. Null when any segment doesn't match.
 */
export async function resolveCatalogPath(text: string): Promise<CatalogTarget | null> {
  const segments = text.split(/[\\/]/).map((s) => s.trim()).filter(Boolean)
  if (segments.length === 0) return null
  const match = await walkCatalog(segments)
  if (match.matchedDepth !== segments.length) return null
  if (match.bookId != null) return { kind: 'book', book: { id: match.bookId, title: segments[segments.length - 1]! } }
  return match.categoryId != null ? { kind: 'category', categoryId: match.categoryId } : null
}

/**
 * A copied address-bar address of a catalog book: category titles, the book title,
 * then the current TOC section, all joined by '\'. Null when the text does not walk
 * the catalog down to a book. `tocPath` is '' when the address stops at the book.
 */
export async function parseBookAddress(text: string): Promise<{ book: AddressBook; tocPath: string } | null> {
  if (!text.includes(SEPARATOR)) return null
  const segments = text.split(SEPARATOR).map((s) => s.trim())
  const match = await walkCatalog(segments)
  if (match.bookId == null || match.matchedDepth < 1) return null
  const i = match.matchedDepth - 1
  return { book: { id: match.bookId, title: segments[i]! }, tocPath: segments.slice(i + 1).filter(Boolean).join(SEPARATOR) }
}

/**
 * A copied address of a local file: the disk path, optionally followed by '\' and
 * the TOC section. Returns just the file path (cut after the first segment with an
 * extension), or null when the text is not a disk path to a file.
 */
export function fileFromAddress(text: string): string | null {
  if (!isDiskPath(text)) return null
  const segments = text.split(SEPARATOR)
  const fileIndex = segments.findIndex((s, i) => i > 0 && /\.[^.\s]{1,6}$/.test(s.trim()))
  return fileIndex < 0 ? null : segments.slice(0, fileIndex + 1).join(SEPARATOR)
}
