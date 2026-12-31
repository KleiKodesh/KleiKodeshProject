import type { BookFontOverrides } from './bookFont'
import {
  idbTabsGet,
  idbTabsSet,
  idbTabsDelete,
  idbTabsDeleteByPrefix,
  idbTabsEntriesWithPrefix,
} from '@/utils/persistence'
import { useWorkspaceStore } from './workspaceStore'
import { useSearchCacheStore } from './searchCacheStore'
import { removeFolderSearchCache } from '@/features/user-space/folderSearchCacheStore'
import { hebrewBooksSearchOwner } from '@/features/hebrewbooks/hebrewBooksSearchOwner'

/**
 * Key layout for the `app-tabs` IndexedDB database — the record shape of this slice,
 * not a settings name. One record per workspace×tab, one per workspace×tab×book, and
 * a prefix that matches every book record beneath a tab so teardown can scan for it.
 */
const KEYS = {
  tab: (wsId: string, tabId: string) => `tab:${wsId}:${tabId}`,
  book: (wsId: string, tabId: string, bookId: number) => `book:${wsId}:${tabId}:${bookId}`,
  tabPrefix: (wsId: string, tabId: string) => `book:${wsId}:${tabId}:`,
} as const

export interface TabState {
  searchCheckedBookIds?: number[] // OLD (pre-rules) saves only; no longer read
  /** FTS filter selection rules [key 'c<id>'|'b<id>', checked, ancestor chain]; absent = all checked. */
  searchFilterRules?: [string, boolean, number[]][]
  searchAtFilters?: string[]      // @ tokens from the search input, e.g. ["בראשית", "בבלי"]
  /** What the results hold (query, settings, scopes searched): what the cached results are keyed
   *  by. The filter and settings may be narrower since; absent = the current ones. */
  searchHeld?: import('@/features/full-text-search/useFullTextSearch').HeldSearch
  searchZoom?: number             // per-tab zoom level for the search results page (50–200)
  searchScrollIndex?: number      // virtual scroller item index for scroll restore
  searchScrollOffset?: number     // virtual scroller item offset for scroll restore
  searchSortOrder?: import('@/features/full-text-search/fullTextSearchTypes').FullTextSearchSortOrder // per-tab FTS result sort (absent = the index's own order, the streamed one)
  /** The user-space search filter's unchecked files and folders, and the folder button's pick (UserSpaceSearchPage SavedFilter). */
  userSpaceSearchFilter?: { files: string[]; folders: string[]; included?: string[]; picked?: string; ownScope?: boolean }
  searchPerWord?: import('@/features/full-text-search/queryWordSyntax').PerWord // per-tab per-word option choices
  htmlViewScrollTop?: number      // scroll position (px) for /html-view tabs (HTML and TXT files)
  htmlViewFile?: string           // the file htmlViewScrollTop was saved for; another file starts at its top
  fastDocViewZoom?: number        // per-tab zoom level for /fast-doc-view tabs (the document text, as the book view's lines)
  fastDocViewNotesZoom?: number   // per-tab zoom of the notes pane (as a book-view commentary panel's own zoom)
  fastDocViewBlockIndex?: number  // first visible block of a /fast-doc-view tab (position restore)
  fastDocViewBlockOffset?: number // pixels the viewport sits below that block's top
  fastDocViewPendingSearch?: { query: string; maxWordDistance: number; requireOrdered: boolean; inNotes?: boolean; keepFocus?: boolean } // a folder search's query, put in the search bar once when the hit opens (the bar is never restored); cleared when read
  fastDocViewPendingBookmark?: string // a place to reach once the file is open (a Torat Emet cross-book link's anchor); cleared when reached
  fastDocViewPositionFile?: string // older saves' name of fastDocViewFile (read only, never written)
  fastDocViewFile?: string // the file the per-file fields (block position, fastDocViewToc) were saved for; another file starts fresh (fastDocViewFileKey)
  fastDocViewNotesVisible?: boolean // the notes pane open / closed (like the bottom commentary)
  fastDocViewNotesSync?: boolean // the notes pane follows the text (FastDocView default: on)
  fastDocViewNotesPlace?: 'bottom' | 'right' | 'left' // the notes pane's place (toolbar toggle; sides on a wide page)
  fastDocViewNotesFractions?: Partial<Record<'bottom' | 'right' | 'left', number>> // the text pane's share per place
  fastDocViewPagedAnchor?: { block: number; offset: number; delta: number } // the Pages view's exact reading position (page start at the top + px below it); valid while its block is fastDocViewBlockIndex
  fastDocViewPagesFit?: 'width' | 'page' | 'text' | 'actual' | 'auto' | 'manual' // the Pages view's zoom fit; 'manual' = the reader's own zoom
  fastDocViewPagesPaper?: string // the Pages view's paper: 'theme', 'white' or a custom colour ("#rrggbb")
  fastDocViewPagesScroll?: 'vertical' | 'wrapped' | 'page' | 'horizontal-rtl' | 'horizontal-ltr' // the Pages view's arrangement: one column, as many pages per row as fit, snapping to page tops, one row scrolled sideways
  fastDocViewPagesSpread?: 'none' | 'pair-first' | 'single-first' // one page, or two side by side (starting with a pair / starting with a single page)
  fastDocViewPagesView?: boolean // the document shown as pages (the paged view) instead of one continuous column
  fastDocViewTocVisible?: boolean   // the TOC panel open (book view: TocPersistState.visible)
  fastDocViewToc?: { searchQuery?: string; expanded?: number[]; scrollTop?: number } // TOC search, expanded headings, scroll
}

export interface BookState {
  scrollIndex: number
  scrollOffset: number
  selectedLineId?: number | null
  zoom?: number
  /** This book's clean-text options (CLEAN_TEXT bits); absent = the book follows the global last choice. */
  cleanTextOptions?: number
  /** This book's own font choices (the toolbar's font dropdown); absent = the global settings. */
  fontOverrides?: BookFontOverrides
  /** Both commentary panels' saved place, keyed by slot. */
  commentaryPanels?: import('@/features/book-view/bookViewTypes').CommentaryPanelPersistStates
  /** The TOC side panel, which survives tab switches the same way the panels do. */
  toc?: import('@/features/book-view/bookViewTypes').TocPersistState
  /**
   * The alternate version this tab is reading, by `book_version.versionTitle`.
   * Absent or null = the book's merged text. Stored by title rather than row id for
   * the reason given on `LastReadState.versionTitle`.
   */
  versionTitle?: string | null
  /** The book is shown as pages (the Pages view) in the lines view's place; absent = lines. */
  pagesView?: boolean
  /** The Pages view's fit ('manual' = the reader's own zoom) and arrangement; kept while the lines view is shown. `paper`: from before
   *  the paper was one for all books (settingsStore.bookPaper). */
  pages?: {
    fit?: 'width' | 'page' | 'text' | 'actual' | 'auto' | 'manual'
    paper?: string
    scroll?: 'vertical' | 'wrapped' | 'page' | 'horizontal-rtl' | 'horizontal-ltr'
    spread?: 'none' | 'pair-first' | 'single-first'
  }
}

/**
 * The `app-tabs` slice of persistence — everything keyed by workspace + tab.
 *
 * Two kinds of state live here, both scoped the same way:
 *   - `TabState`  per tab: search filters, scroll restore, per-tab zoom
 *   - `BookState` per tab *and* book: reading position, commentary layout
 *
 * Per-book state that is not tab-scoped (the global last-read position) lives in
 * `bookLastRead.ts` — separate database, separate lifetime, survives tab close.
 *
 * A plain module rather than a Pinia store: it holds no reactive state, and both
 * `tabStore` (for teardown) and feature composables (for read/write) use it, so it
 * cannot live in a feature folder. `tabStore` re-exports the read/write functions,
 * so callers reach it through the store as before.
 */

/**
 * The STORAGE id: the workspace the page loaded with, within this window (windowScope.ts).
 */
function workspaceId(): string {
  return useWorkspaceStore().storageId
}

// ── In-memory cache ───────────────────────────────────────────────────────────
// One entry per open tab×book. Bounded by what the user has open, and evicted by
// deleteAllStateForTab when a tab closes, so it needs no size cap. A closed tab's
// reading position is not lost with it — it was copied into the location record in
// `recentLocations` as the tab navigated away or closed.

const bookStateCache = new Map<string, BookState | null>()

/** The search cache pins the entry each open tab shows under this owner (see searchCacheStore). */
export function searchCachePinOwner(tabId: string): string {
  return `${workspaceId()}:${tabId}`
}

/**
 * Cache-key builders. Kept beside each other deliberately: the entry key and the
 * eviction prefix must agree on their separator, and a mismatch would silently
 * stop eviction from matching anything.
 */
function bookCacheKey(wsId: string, tabId: string, bookId: number): string {
  return `${wsId}:${tabId}:${bookId}`
}
function bookCacheKeyPrefixForTab(wsId: string, tabId: string): string {
  return `${wsId}:${tabId}:`
}

/**
 * Pending save promise. A tab being opened awaits this before reading, so the
 * outgoing tab's async IDB write is guaranteed to have committed first.
 */
let pendingBookStateSave: Promise<void> | null = null

/**
 * The id a content search page (user space, HebrewBooks) keeps its `TabState` under. Where every page
 * opens in the one tab (Word, dev) it is the page's own: one shared record would hand one search page's
 * sort and scroll to the next. Elsewhere the tab's, which also moves with the tab to another window.
 */
export function searchPageStateId(page: 'us' | 'hb', tabId: string, pagesShareTab: boolean): string {
  return pagesShareTab ? `${page}:${tabId}` : tabId
}

// ── TabState (per tab) ────────────────────────────────────────────────────────

export function getTabViewState(tabId: string): Promise<TabState | null> {
  return idbTabsGet<TabState>(KEYS.tab(workspaceId(), tabId))
}

export function setTabViewState(tabId: string, state: TabState): Promise<void> {
  tabStateCache.set(KEYS.tab(workspaceId(), tabId), state)
  if (useWorkspaceStore().isLoadedDeleted()) return Promise.resolve()
  return idbTabsSet(KEYS.tab(workspaceId(), tabId), state)
}

/**
 * The last `TabState` written this session, or null if none was. Synchronous by
 * design: callers that need it (capturing a location's position as a tab navigates
 * away) run inside the navigation itself and cannot await, and the value they want
 * was written moments earlier by the view they are leaving.
 */
export function peekTabViewState(tabId: string): TabState | null {
  return tabStateCache.get(KEYS.tab(workspaceId(), tabId)) ?? null
}

// Mirrors bookStateCache below: written through on save so a synchronous peek can
// see it. Bounded by the number of tabs, and dropped with the tab.
const tabStateCache = new Map<string, TabState>()

// ── BookState (per tab + book) ────────────────────────────────────────────────

export function getBookViewState(tabId: string, bookId: number): Promise<BookState | null> {
  const wsId = workspaceId()
  const cacheKey = bookCacheKey(wsId, tabId, bookId)
  if (bookStateCache.has(cacheKey)) return Promise.resolve(bookStateCache.get(cacheKey)!)
  const read = async () => {
    const value = await idbTabsGet<BookState>(KEYS.book(wsId, tabId, bookId))
    bookStateCache.set(cacheKey, value)
    return value
  }
  return pendingBookStateSave ? pendingBookStateSave.then(read) : read()
}

export function setBookViewState(tabId: string, bookId: number, state: BookState): Promise<void> {
  const wsId = workspaceId()
  bookStateCache.set(bookCacheKey(wsId, tabId, bookId), state)
  if (useWorkspaceStore().isLoadedDeleted()) return Promise.resolve()
  pendingBookStateSave = idbTabsSet(KEYS.book(wsId, tabId, bookId), state)
  return pendingBookStateSave
}

/** Synchronous counterpart to getBookViewState — see peekTabViewState for why. */
export function peekBookViewState(tabId: string, bookId: number): BookState | null {
  return bookStateCache.get(bookCacheKey(workspaceId(), tabId, bookId)) ?? null
}

export function clearBookViewState(tabId: string, bookId: number): Promise<void> {
  const wsId = workspaceId()
  bookStateCache.delete(bookCacheKey(wsId, tabId, bookId))
  return idbTabsDelete(KEYS.book(wsId, tabId, bookId))
}

// ── Moving a tab to another window ────────────────────────────────────────────

/** Everything this slice keeps for one tab: what a restart would read back for it. */
export interface TabStateRecords {
  tabState: TabState | null
  bookStates: { bookId: number; state: BookState }[]
}

/**
 * Reads every record this slice holds for a tab. The in-memory caches win over the
 * database: they are written synchronously on each save, while the put that follows
 * may still be in flight when a move asks.
 */
export async function readAllStateForTab(tabId: string): Promise<TabStateRecords> {
  const wsId = workspaceId()
  const [tabState, bookEntries] = await Promise.all([
    idbTabsGet<TabState>(KEYS.tab(wsId, tabId)),
    idbTabsEntriesWithPrefix<BookState>(KEYS.tabPrefix(wsId, tabId)),
  ])
  const books = new Map<number, BookState>()
  const prefix = KEYS.tabPrefix(wsId, tabId)
  for (const [key, state] of bookEntries) {
    const bookId = Number(key.slice(prefix.length))
    if (Number.isFinite(bookId) && state) books.set(bookId, state)
  }
  const cachePrefix = bookCacheKeyPrefixForTab(wsId, tabId)
  for (const [key, state] of bookStateCache) {
    if (!key.startsWith(cachePrefix) || !state) continue
    const bookId = Number(key.slice(cachePrefix.length))
    if (Number.isFinite(bookId)) books.set(bookId, state)
  }
  return {
    tabState: tabStateCache.get(KEYS.tab(wsId, tabId)) ?? tabState,
    bookStates: [...books].map(([bookId, state]) => ({ bookId, state })),
  }
}

/**
 * Writes a moved tab's records under THIS window's storage id. The caches are seeded
 * synchronously, so the tab's view finds its place the moment it mounts; the returned
 * promise settles when the database has them too.
 */
export function writeAllStateForTab(tabId: string, records: TabStateRecords): Promise<void> {
  const wsId = workspaceId()
  const writes: Promise<void>[] = []
  if (records.tabState) {
    tabStateCache.set(KEYS.tab(wsId, tabId), records.tabState)
    writes.push(idbTabsSet(KEYS.tab(wsId, tabId), records.tabState))
  }
  for (const { bookId, state } of records.bookStates) {
    bookStateCache.set(bookCacheKey(wsId, tabId, bookId), state)
    writes.push(idbTabsSet(KEYS.book(wsId, tabId, bookId), state))
  }
  return Promise.all(writes).then(() => {})
}

// ── Teardown ──────────────────────────────────────────────────────────────────

/**
 * Forget everything persisted for a closing tab: its `TabState`, every `BookState`
 * beneath it, and the matching in-memory cache entries.
 *
 * One call rather than three lines, because all three must happen together —
 * `closeTab`, `closePane2Tab`, and `closeAllTabs` previously each open-coded the
 * same sequence, and `closeAllTabs`'s copy recovered the tab id by splitting the
 * cache key on ':' (which assumes a workspace id containing no colon). Matching on
 * the prefix builder above removes that assumption.
 */
export function deleteAllStateForTab(tabId: string): void {
  const wsId = workspaceId()
  useSearchCacheStore().unpin(searchCachePinOwner(tabId)).catch(() => {/* non-fatal */})
  removeFolderSearchCache(tabId)   // the tab stops showing its stored folder search (the search stays stored for its next use)
  removeFolderSearchCache(hebrewBooksSearchOwner(tabId))   // and the HebrewBooks search page's own
  idbTabsDelete(KEYS.tab(wsId, tabId))
  idbTabsDeleteByPrefix(KEYS.tabPrefix(wsId, tabId))
  tabStateCache.delete(KEYS.tab(wsId, tabId))
  for (const page of ['us', 'hb'] as const) {
    const key = KEYS.tab(wsId, searchPageStateId(page, tabId, true))
    idbTabsDelete(key)
    tabStateCache.delete(key)
  }
  const prefix = bookCacheKeyPrefixForTab(wsId, tabId)
  for (const key of bookStateCache.keys()) {
    if (key.startsWith(prefix)) bookStateCache.delete(key)
  }
}

/** Tests only: the in-memory mirrors emptied (a test's book place must not reach the next test). */
export function resetTabStatePersistenceCachesForTests(): void {
  bookStateCache.clear()
  tabStateCache.clear()
}
