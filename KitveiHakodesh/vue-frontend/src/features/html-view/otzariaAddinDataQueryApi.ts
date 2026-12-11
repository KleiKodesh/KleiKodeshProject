/**
 * Data-query API surface for Otzaria addins.
 *
 * Implements the official Otzaria plugin API (docs/plugin-sdk/API_REFERENCE.md in
 * the otzaria/otzaria repository) restricted to data-query methods only. Everything
 * with side effects on the app — reader.*, navigation.*, ui.*, network.*, database.*,
 * notes.*, history.*, fs.* and the rest — is rejected with PERMISSION_DENIED so
 * addins degrade gracefully instead of hanging.
 *
 * Allowed surface and the permissions reported for it:
 *   app.info.read           app.getInfo / getTheme / getLocale / getGrantedPermissions / getConnectivity
 *   library.books.read      library.findBooks / getBookMetadata / getBookProtections / getTree
 *   library.content.read    library.getBookToc / getBookContent
 *   settings.read           settings.get / getMany (safe read-only key allowlist)
 *   plugin.storage.read/write  storage.* — per-addin sandboxed IndexedDB, no app data access
 *
 * Library access goes through seforimApi so it works in BOTH runtimes: dev routes
 * through the KitveiHakodesh service, hosted through the __webviewQuery bridge.
 *
 * Return shapes follow the official reference: `bookId` is the human-readable book
 * title, `id` is our numeric database id, book content is a plain-text string.
 */

import {
  getBookById,
  getAllTocEntries,
  getLinesPaged,
  findCatalogBooks,
  resolveCatalogBook,
  getCatalogTree,
} from '@/webview-host/seforimApi'
import type { BookSummary, CatalogTreeNode } from '@/webview-host/seforimApi'
import type { BookProtection } from '@/webview-host/queries.types'
import { useSettingsStore } from '@/stores/settingsStore'
import {
  addinStorageGet,
  addinStorageSet,
  addinStorageRemove,
  addinStorageListKeys,
} from './otzariaAddinStorage'

export const GRANTED_PERMISSIONS: readonly string[] = [
  'app.info.read',
  'library.books.read',
  'library.content.read',
  'settings.read',
  'plugin.storage.read',
  'plugin.storage.write',
]

export class OtzariaBridgeError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

const DENIED_METHOD_PREFIXES = [
  'reader.', 'navigation.', 'ui.', 'network.', 'search.', 'database.',
  'notes.', 'history.', 'calendar.', 'notifications.', 'fs.',
  'publishedData.', 'feedback.', 'shortcut.', 'plugin.',
]
const DENIED_APP_METHODS = ['app.openUrl', 'app.getUserEmail']

const MAX_CONTENT_CHARS = 5000
const MAX_CONTENT_LINES = 500

// ── Theme ─────────────────────────────────────────────────────────────────────

/** Builds the official theme shape ({ mode, colorScheme, typography }) from the app's CSS variables. */
export function buildAddinTheme() {
  const rootStyle = document.documentElement.style
  const isDark = document.documentElement.getAttribute('data-theme-preset')?.includes('dark') ?? true
  const readVariable = (name: string, fallback: string) =>
    rootStyle.getPropertyValue(name).trim() || fallback

  const background = readVariable('--bg-primary-custom', isDark ? '#1e1e1e' : '#ffffff')
  const surface = readVariable('--bg-secondary-custom', isDark ? '#252526' : '#f3f3f3')
  const textPrimary = readVariable('--text-primary-custom', isDark ? '#d4d4d4' : '#616161')
  const textSecondary = readVariable('--text-secondary-custom', isDark ? '#858585' : '#999999')
  const settingsStore = useSettingsStore()

  return {
    mode: isDark ? 'dark' : 'light',
    colorScheme: {
      primary: '#0078d4',
      onPrimary: '#ffffff',
      secondary: textSecondary,
      onSecondary: '#ffffff',
      secondaryContainer: surface,
      onSecondaryContainer: textPrimary,
      surface,
      onSurface: textPrimary,
      surfaceContainerHigh: surface,
      surfaceContainerHighest: surface,
      background,
      onBackground: textPrimary,
      error: '#d13438',
      onError: '#ffffff',
      outline: textSecondary,
    },
    typography: {
      fontFamily: settingsStore.textFont,
      fontSize: settingsStore.fontSize,
      lineHeight: settingsStore.linePadding,
      commentatorsFontFamily: settingsStore.commentaryTextFont,
      commentatorsFontSize: settingsStore.commentaryFontSize,
    },
  }
}

function buildConnectivity() {
  return { isOfflineMode: false, hasNetwork: navigator.onLine, isOnline: navigator.onLine }
}

// ── Settings allowlist ────────────────────────────────────────────────────────

const SAFE_SETTING_READERS: Record<string, () => unknown> = {
  // Official Otzaria setting keys
  'key-dark-mode': () => document.documentElement.getAttribute('data-theme-preset')?.includes('dark') ?? true,
  'key-font-size': () => useSettingsStore().fontSize,
  'key-font-family': () => useSettingsStore().textFont,
  'key-line-height': () => useSettingsStore().linePadding,
  'key-commentators-font-size': () => useSettingsStore().commentaryFontSize,
  'key-commentators-font-family': () => useSettingsStore().commentaryTextFont,
  // Legacy keys from the first bridge version
  'reading.fontSize': () => useSettingsStore().fontSize,
  'reading.lineSpacing': () => useSettingsStore().linePadding,
  'app.isDark': () => document.documentElement.getAttribute('data-theme-preset')?.includes('dark') ?? true,
}

function readSafeSetting(key: string): unknown {
  return SAFE_SETTING_READERS[key]?.() ?? null
}

// ── Book resolution ───────────────────────────────────────────────────────────
//
// Every lookup is one Core command (findCatalogBooks / resolveCatalogBook / getCatalogTree):
// catalog order, the hidden shelf and the tree are Core's; nothing of the catalog is held here.

function toBookMeta(row: { id: number; title: string }) {
  return { id: row.id, bookId: row.title, title: row.title, type: 'text', source: 'library' }
}

/** Resolves { bookId } (title string, or a numeric id for legacy callers) / { id } to a catalog book. */
async function resolveBook(payload: Record<string, unknown>): Promise<BookSummary> {
  const numericId =
    typeof payload.id === 'number' ? payload.id
    : typeof payload.bookId === 'number' ? payload.bookId
    : null
  const bookTitle = typeof payload.bookId === 'string' ? payload.bookId.trim() : ''
  if (numericId === null && !bookTitle)
    throw new OtzariaBridgeError('INVALID_PARAMS', 'bookId (title) or id is required')

  const book = await resolveCatalogBook(numericId, numericId !== null ? null : bookTitle)
  if (!book) throw new OtzariaBridgeError('NOT_FOUND', 'book not found')
  return book
}

// ── Library methods ───────────────────────────────────────────────────────────

async function findBooks(payload: Record<string, unknown>) {
  const searchText = typeof payload.query === 'string' ? payload.query.trim() : ''
  const limit = Math.min(Number(payload.limit) || 20, 200)
  // A fractional limit took ceil(limit) books in the old loop; a negative one took none.
  const books = await findCatalogBooks(searchText, Math.max(0, Math.ceil(limit)))
  return books.map(toBookMeta)
}

/**
 * The publisher's limits as Otzaria hands them to plugins (plugin_bridge_adapter.dart
 * _protectionJson): what is allowed, not just the level. Null = no limit.
 */
function toAddinProtection(protection: BookProtection | null | undefined) {
  const level = protection?.level ?? 0
  return {
    level,
    textAvailable: level <= 0,
    editableExport: protection?.allowsEditableExport ?? true,
    pdfExport: protection?.allowsPdfExport ?? true,
    copyLimit: protection?.maxCopyLines ?? null,
    printLimit: protection?.maxPrintLines ?? null,
  }
}

/**
 * A book with a publisher restriction gives plugins none of its text - as Otzaria does
 * (plugin_bridge_adapter.dart _ensureBookTextAvailable, error.forbidden).
 */
async function ensureBookTextAvailable(bookId: number): Promise<void> {
  const bookInfo = await getBookById(bookId)
  if ((bookInfo?.protection?.level ?? 0) > 0)
    throw new OtzariaBridgeError('FORBIDDEN', "The publisher restricted access to this book's text")
}

async function getBookMetadata(payload: Record<string, unknown>) {
  const book = await resolveBook(payload)
  const bookInfo = await getBookById(book.id)
  return {
    ...toBookMeta(book),
    categoryPath: book.categoryPath.join('/'),
    totalLines: bookInfo?.totalLines ?? null,
    protection: toAddinProtection(bookInfo?.protection),
    ...(book.authors ? { author: book.authors } : {}),
  }
}

const MAX_PROTECTION_ITEMS = 500

/**
 * library.getBookProtections: the publisher's limits of many books in one call, in order;
 * null for a book not found - as Otzaria (plugin_bridge_adapter.dart getBookProtections).
 * An item names its book by id, bookId (title or number), bookUid ('id:N') or title.
 * categoryId is accepted but not matched: this catalog resolves a title to one book.
 */
async function getBookProtections(payload: Record<string, unknown>) {
  const items = payload.items
  if (!Array.isArray(items) || items.length > MAX_PROTECTION_ITEMS)
    throw new OtzariaBridgeError('INVALID_PARAMS', `items must be an array with at most ${MAX_PROTECTION_ITEMS} entries`)
  const results: (ReturnType<typeof toAddinProtection> | null)[] = []
  for (const item of items) {
    if (item === null || typeof item !== 'object' || Array.isArray(item))
      throw new OtzariaBridgeError('INVALID_PARAMS', 'items must be objects')
    const fields = item as Record<string, unknown>
    const uidMatch = typeof fields.bookUid === 'string' ? /^id:(\d+)$/.exec(fields.bookUid.trim()) : null
    const numericId =
      typeof fields.id === 'number' ? fields.id
      : typeof fields.bookId === 'number' ? fields.bookId
      : uidMatch ? Number(uidMatch[1])
      : null
    const titleField = typeof fields.bookId === 'string' ? fields.bookId : fields.title
    const title = typeof titleField === 'string' ? titleField.trim() : ''
    if (numericId === null && !title) { results.push(null); continue }
    const book = await resolveCatalogBook(numericId, numericId !== null ? null : title)
    results.push(book ? toAddinProtection((await getBookById(book.id))?.protection) : null)
  }
  return results
}

async function getBookToc(payload: Record<string, unknown>) {
  const book = await resolveBook(payload)
  const entries = await getAllTocEntries(book.id)
  return entries.map((entry) => ({ text: entry.text, index: entry.lineIndex, level: entry.level }))
}

async function getBookContent(payload: Record<string, unknown>) {
  const book = await resolveBook(payload)
  await ensureBookTextAvailable(book.id)
  const offset = Math.max(Number(payload.offset) || 0, 0)
  const characterLimit = Math.min(Number(payload.limit) || 1000, MAX_CONTENT_CHARS)
  const lines = await getLinesPaged(book.id, MAX_CONTENT_LINES, offset)
  const text = lines.map((line) => line.content).join('\n')
  return text.length > characterLimit ? text.slice(0, characterLimit) : text
}

/** The official shape omits `author` for a book without one; the wire carries it as null. */
function dropEmptyAuthors(node: CatalogTreeNode): CatalogTreeNode {
  for (const book of node.books) if (!book.author) delete book.author
  for (const child of node.categories) dropEmptyAuthors(child)
  return node
}

async function getTree(payload: Record<string, unknown>) {
  const includeBooks = payload.includeBooks !== false
  const requestedPath = typeof payload.path === 'string' ? payload.path : ''
  const tree = await getCatalogTree(requestedPath, includeBooks)
  return tree ? dropEmptyAuthors(tree) : null
}

// ── Routing ───────────────────────────────────────────────────────────────────

/**
 * Routes one addin API call. Returns the `data` half of the official envelope;
 * throws OtzariaBridgeError for denied, unknown or failed calls.
 */
export async function routeDataQueryCall(
  method: string,
  payload: unknown,
  addinId: string,
): Promise<unknown> {
  if (DENIED_APP_METHODS.includes(method) || DENIED_METHOD_PREFIXES.some((prefix) => method.startsWith(prefix)))
    throw new OtzariaBridgeError(
      'PERMISSION_DENIED',
      `${method} is not available here: only data-query APIs are enabled`,
    )

  const parameters = (payload ?? {}) as Record<string, unknown>

  switch (method) {
    case 'app.getInfo':
      return { version: '1.0.0', buildNumber: '1', platform: 'windows' }
    case 'app.getTheme':
      return buildAddinTheme()
    case 'app.getLocale':
      return { locale: 'he', textDirection: 'rtl' }
    case 'app.getGrantedPermissions':
      return { permissions: [...GRANTED_PERMISSIONS] }
    case 'app.getConnectivity':
      return buildConnectivity()

    case 'library.findBooks':
      return findBooks(parameters)
    case 'library.getBookMetadata':
      return getBookMetadata(parameters)
    case 'library.getBookToc':
      return getBookToc(parameters)
    case 'library.getBookContent':
      return getBookContent(parameters)
    case 'library.getBookProtections':
      return getBookProtections(parameters)
    case 'library.getTree':
      return getTree(parameters)

    case 'settings.get':
      return readSafeSetting(String(parameters.key ?? ''))
    case 'settings.getMany': {
      const values: Record<string, unknown> = {}
      for (const key of (parameters.keys as string[]) ?? []) values[key] = readSafeSetting(key)
      return values
    }

    case 'storage.get':
      return addinStorageGet(addinId, String(parameters.key ?? ''))
    case 'storage.set':
      await addinStorageSet(addinId, String(parameters.key ?? ''), parameters.value)
      return true
    case 'storage.remove':
      await addinStorageRemove(addinId, String(parameters.key ?? ''))
      return true
    case 'storage.list':
      return addinStorageListKeys(addinId)
  }

  throw new OtzariaBridgeError('NOT_FOUND', `unknown method: ${method}`)
}

/** Official plugin.boot event payload. */
export function buildBootPayload(addinId: string) {
  return {
    plugin: { id: addinId, name: addinId, version: '' },
    app: { version: '1.0.0', buildNumber: '1', platform: 'windows', runMode: 'foreground' },
    theme: buildAddinTheme(),
    locale: { locale: 'he', textDirection: 'rtl' },
    permissions: [...GRANTED_PERMISSIONS],
    connectivity: buildConnectivity(),
  }
}
