import type { LinkPassage } from '@/utils/appDeepLink'
import { defineStore } from 'pinia'
import { ref, computed, watch, nextTick, toRaw } from 'vue'
import { lsGet, lsSet } from '@/utils/persistence'
import { announceSharedChange, onSharedChange, withSharedLock } from '@/webview-host/sharedData'
import { useCoalescedWrite } from '@/composables/useCoalescedWrite'
import { capturePositionsForTab } from '@/webview-host/persistenceFlush'
import { isSavedForFile } from '@/features/fast-doc-view/fastDocViewFileKey'
import { tabsListKey } from './workspaceStore'
import { mergeTabLists, showsSame, type SavedTab } from './mergeTabLists'
import { hasTabStrip, opensPagesInPlace, showsTabStrip } from '@/webview-host/tabMode'
import { useWorkspaceStore } from './workspaceStore'
import {
  getTabViewState,
  setTabViewState,
  peekTabViewState,
  getBookViewState,
  setBookViewState,
  peekBookViewState,
  clearBookViewState,
  deleteAllStateForTab,
} from './tabStatePersistence'
import { getLastReadPos, setLastReadPos } from './bookLastRead'
import { useLocalFileStore } from './localFileStore'
import { bookTitle } from './bookSummaries'
import { trackTabFileRegistrations } from './tabFileRegistrations'
import { clearSettingsViewState } from '@/features/settings/settingsViewMemory'
import {
  loadRecentLocations,
  saveRecentLocations,
  recordVisit,
  togglePin,
  isLibraryDependent,
  type RecentLocation,
  type RecentSyncBase,
  mergeRecentLocations,
  recentSyncBase,
} from './recentLocations'
import { addVisit, patchLatestVisit } from './visitHistory'
import {
  isHistoryWorthy,
  isRecentsWorthy,
  locationFromTab,
  locationKey,
  tabPatchForLocation,
  type LocationPosition,
  type NavLocation,
} from './navLocation'
import {
  pushLocation,
  updateCurrentLocation,
  stepHistory,
  jumpHistory,
  dropHistory,
  popCurrentAndGoBack,
  clearHistory,
  copyHistory,
  canGoBack as historyCanGoBack,
  canGoForward as historyCanGoForward,
} from './navHistory'
import { useBookViewStore, type UnsavedFile } from './bookViewStore'
import {
  hasNativeChromeTabs,
  isVstoEnvironment,
} from '@/webview-host/bridge'
import { useFrequentFoldersStore } from '@/stores/frequentFoldersStore'
import { parentFolder } from '@/utils/filePath'
import {
  dropUncheckedCommentaryForTab,
  pruneUncheckedCommentary,
} from '@/features/book-view/commentary/uncheckedCommentaryBooks'
import { t } from '@/i18n'
import { isHostQuitting } from '@/webview-host/persistenceFlush'
import { websiteForUrl, websitesRef } from '@/features/websites/websitesList'

export type TabRoute =
  | '/'
  | '/pdf-view'
  | '/html-view'
  | '/fast-doc-view'
  | '/settings'
  | '/books'
  | '/book-view'
  | '/hebrewbooks'
  | '/search'
  | '/websites'
  | '/web-view'
  | '/file-search'
  | '/widget'
  | '/user-space'
  | '/file-explorer'
  | '/user-space-search'
  | '/notebooks'
  | '/hebrewbooks-search'

export interface Tab {
  id: string
  title: string
  route: TabRoute
  // Local file state (PDF, HTML, Word)
  localFileVirtualUrl?: string // in-memory only — not persisted, reconstructed on restore
  localFileHbPath?: string // in-memory only — a HebrewBooks PDF's file on disk (the in-document search reads it)
  localFileName?: string
  localFilePath?: string // persisted — local file path (for local PDF / Word / HTML files)
  editingFile?: string // persisted — the .docx this tab edits (fastDocViewFileEditing.ts); another file in the tab is read
  readingFile?: string // persisted — the .docx this tab was left reading, though another tab may edit it
  localFileHbBookId?: string // persisted — HebrewBooks book ID (for cache restore / re-download)
  localFileHbBookTitle?: string // persisted — HebrewBooks book title (used as cache filename)
  localFileConverting?: boolean // in-memory only — true while Word conversion is in progress
  localFileLoadingType?: 'converting' | 'downloading' // in-memory only — drives placeholder message
  localFileDownloadProgress?: string // in-memory only — live HB download progress text (e.g. "6.2 / 13.2 MB · 47%")
  // Outline entry a /pdf-view tab opens at, as a book-view breadcrumb path - set when a
  // HebrewBooks edition is opened from a text book. One-shot: meant for the PDF reader
  // (features/pdf-reader) to open on the tab's first load and clear. Deliberately NOT a position field: the
  // download flow that follows changes the tab's identity, which would wipe it. Not persisted.
  pdfInitialOutlineTarget?: string
  // 1-based page a /pdf-view tab opens at (an indexed folder search's PDF hit). One-shot like
  // pdfInitialOutlineTarget: the PDF reader takes it on the first load and clears it. Not persisted.
  pdfInitialPage?: number
  // A folder search's query, put in the PDF's search bar once when its hit opens (marked through the bar, dismissed by
  // closing it), with that search's word distance and order. One-shot like pdfInitialPage. Not persisted.
  // keepFocus: opened beside the results (side panel, split view), which keep the focus.
  pdfInitialSearch?: { query: string; maxWordDistance: number; requireOrdered: boolean; keepFocus?: boolean }
  // A folder search's hit in a /fast-doc-view document: the block it opens at and the query for its search bar. One-shot
  // like pdfInitialPage: the page takes it when it mounts, into its own saved view state. Not persisted.
  fastDocViewInitialHit?: { blockIndex: number; search?: { query: string; maxWordDistance: number; requireOrdered: boolean; inNotes?: boolean; keepFocus?: boolean } }
  // Persisted - a /pdf-view tab opened as a scanned edition of a text book: that book, so the PDF's toolbar offers
  // its related books; and its top line when the PDF opened (where a related book opens when the book is not beside it).
  // Dropped when the tab leaves the PDF view.
  pdfSourceBookId?: number
  pdfSourceLineIndex?: number
  // Kiwix ZIM state — removed; feature deferred to a later stage
  // Book reader state
  bookId?: number
  openTocEntryId?: number
  openTocLineIndex?: number
  /** Pixels into `openTocLineIndex`: set when returning to an exact place (Back, recents). */
  openTocLineOffsetPx?: number
  /** A file (/fast-doc-view, /html-view) opens at this place: a return to it (Back, a recents row). Its page takes it once and clears it. */
  openFilePlace?: LocationPosition
  // Bumped to force a book-view remount when navigating within the SAME book.
  // BookView reads openTocEntryId/openTocLineIndex once at setup, and AppPageView's
  // pageKey is tabId:bookId — unchanged for the same book — so a same-book jump
  // (a recents row, a catalog TOC hit, Back to an earlier spot) would otherwise do
  // nothing. Not persisted: it only matters for the navigation that sets it.
  navNonce?: number
  // Set when the book is opened from a VSTO host deep link (otzaria:// / zayit://).
  // Triggers a momentary background flash on the target line, then fades. Consumed
  // and cleared on open like the openToc* fields.
  flashOpenLine?: boolean
  // The exact text a link opened: landed on and lit briefly. Consumed on open.
  openPassage?: LinkPassage
  searchHighlightLineIndex?: number
  // A library search's query, opened in the book view's search bar (marked through the bar,
  // dismissed by closing it), with that search's word distance and order. Consumed on open.
  searchHighlightQuery?: string
  searchHighlightMaxWordDistance?: number
  searchHighlightRequireOrdered?: boolean
  /** Opened beside the results (side panel, split view): the focus stays there, not in the search bar. */
  searchHighlightKeepFocus?: boolean
  // Where in the line's raw text the clicked result's snippet sits (its first marked
  // word): the view lands there, not at the line's first mark - in a long line the
  // search words can appear pages apart.
  searchHighlightOffset?: number
  // The clicked result's snippet marks in the line's raw text, flat (start, length) pairs:
  // that line marks only these words, as the snippet did, not every match of the query.
  searchHighlightMarks?: number[]
  searchHighlightTerms?: string[]
  // A search hit on a footnote (issue #13): the note of the opened line to pop open on
  // arrival (its index in line_note). Consumed and cleared on open.
  openNoteIndex?: number
  searchQuery?: string
  // Where in the RESULTS LIST an incoming /search navigation should land, carried
  // from the location record that supplied searchQuery (a recents row, or Back).
  // The FTS page keys on tabId and does NOT remount for an in-place /search →
  // /search navigation, so this is how a position reaches it: the page watches the
  // field, seeds its restore target from it, and clears it once consumed — exactly
  // like openTocLineIndex for book view. Not persisted: per-tab scroll already is
  // (TabState.searchScroll*), and this only describes one navigation.
  searchRestore?: { index: number; offset: number; nonce: number }
  // Text typed into the FTS box but not searched, saved when the page unmounts on a tab switch so the
  // box shows it again on return (issue #416). Persisted; dropped by a fresh navigation to /search.
  searchDraft?: string
  // What the search page and the notebooks page showed when the tab last left them. Where every page
  // opens in the one tab (Word, dev), the nav button brings it back (applyTabPatch). Persisted.
  lastSearchQuery?: string
  lastNotebook?: { bookId: number; title: string }
  // Text left in a page's search box, by box (useTabText `persist`). Persisted.
  boxTexts?: Record<string, string>
  // Seed query for the book-catalog page (route '/books'), pushed from the VSTO
  // host's "חיפוש ספר בכתבי הקודש" context menu. BookCatalogPage reads this on mount
  // into its reactive searchQuery. Kept separate from searchQuery, which the FTS page owns.
  catalogQuery?: string
  // Category id the book-catalog page (route '/books') opens at, stamped by a home
  // folder card. One-shot: BookCatalogPage consumes and clears it. Transient.
  catalogCategoryId?: number
  // Computer folder the UserSpace page (route '/user-space') opens at, stamped by a home
  // folder card. One-shot: UserSpacePage consumes and clears it. Transient.
  userSpaceFolderPath?: string
  // The folder the catalog page (route '/books') was left in, saved when the page unmounts so a tab
  // switch, Back/Forward or a session reload returns to it. Persisted. A fresh navigation to the page
  // (nav button, home tile) clears it (applyTabPatch), and a new tab never has it.
  catalogBrowseCategoryId?: number
  // The same two for the notebooks page (route '/notebooks', the catalog too): one tab can show both.
  notebooksBrowseCategoryId?: number
  notebooksSearchQuery?: string
  // The commentary panels around a PDF or a document (useDocumentCommentaryPanels): open, linked
  // book, commentator, place. Persisted with the tab (session restore, tab switch); cleared when
  // the tab shows another file or page.
  documentCommentaryPanels?: import('@/features/book-view/bookViewTypes').CommentaryPanelPersistStates
  // The same for the UserSpace page (route '/user-space'): one step key per folder on the path
  // (useUserSpace.pathKeys).
  userSpaceBrowsePath?: string[]
  // The folder the open-file page (route '/file-explorer') stands in; '' = This PC.
  explorerPath?: string
  // And the root pills its search was narrowed to (userSpaceRootKey).
  userSpaceRootKeys?: string[]
  // The User Space search page (or the HebrewBooks search page, the same model) was opened fresh and has not searched since: a reload shows it blank, not with the tab's stored search. Persisted; cleared by a search, Back/Forward and a recent entry.
  userSpaceSearchBlank?: boolean
  // Query for the local-file-search page (route '/file-search'), saved so the input
  // survives navigating away and back. Kept separate from searchQuery, which the FTS
  // page owns — sharing that field leaked an FTS query into the file-search input.
  fileSearchQuery?: string
  // Query typed into the book-catalog page (route '/books'), saved so the input
  // survives a tab switch and back. Cleared when the tab navigates in place to a
  // book (see BookCatalogPage) — distinct from catalogQuery, which is a one-shot
  // seed pushed from the VSTO host.
  booksSearchQuery?: string
  // Query typed into the HebrewBooks page (route '/hebrewbooks'), saved so the
  // input survives a tab switch and back. Cleared when the tab navigates in place.
  hebrewBooksSearchQuery?: string
  tocPath?: string
  /** Persisted — true when this /html-view tab is hosting an Otzaria addin (manifest.json detected next to the HTML file). */
  isOtzariaAddin?: boolean
  /** Persisted — the address a /web-view tab shows (a site from public/websites.json). */
  webUrl?: string
  /** Persisted — the widget a /widget tab shows (a widget window dragged onto the tab strip). */
  widgetId?: string
  /**
   * The app window that shows this tab: absent for the main window, else the key of a
   * window this page opened and draws itself (AppWindowLayer.vue - the VS Code model).
   */
  windowKey?: string
  /** Persisted - pinned on the strip: icon only, kept at the start of its window's tabs, spared by "close others". */
  pinned?: boolean
  /**
   * Persisted - this tab is the SECOND PANE of a split tab: the id of the tab it is drawn beside
   * (the host). Never on the strip; it lives, closes, moves and is copied with its host (split view,
   * layout/README.md). A host has at most one.
   */
  splitOf?: string
  /** Persisted - a split tab's first pane width, as a fraction of the content area (default 0.5). */
  splitRatio?: number
  /**
   * Persisted - what this tab's second pane showed when its split was last closed: splitting
   * the tab again brings it back (the pane itself is disposed on close, nothing kept alive).
   */
  lastSplit?: SplitPaneSnapshot
}

/** A split tab's second pane as saved: enough to open it again beside a host (tabStore splitSnapshotOf). */
export interface SplitPaneSnapshot { entry: Tab; position?: LocationPosition }

/**
 * The fields above split into two groups with OPPOSITE lifetimes, and the split is
 * what the three constants below make enforceable instead of conventional.
 *
 * IDENTITY says WHICH document the tab shows. POSITION says WHERE INSIDE it the
 * reader is — a breadcrumb, a line to open at, a highlight to paint. Position is
 * only ever meaningful relative to one identity: the moment a tab points at a
 * different document, every position field describes a document that is no longer
 * on screen.
 *
 * Tabs are written by merging (`Object.assign` in applyTabPatch), and a merge keeps
 * whatever the patch omits. So that rule cannot be left to the ~15 call sites that
 * navigate — each would have to remember to null out fields it never mentions, and
 * a site that forgets leaks the previous document's state into the next one. It was
 * exactly that leak that kept a book's breadcrumb in the title bar after the address
 * bar navigated the tab to search results. applyTabPatch enforces it centrally now,
 * so a call site cannot get this wrong by omission.
 */
const IDENTITY_FIELDS = [
  'route',
  'bookId',
  'localFilePath',
  'localFileHbBookId',
  'localFileName',
  'searchQuery',
  'webUrl',
  'widgetId',
] as const satisfies readonly (keyof Tab)[]

/**
 * The tab fields that spell "show the home page". Every identity field is named
 * explicitly as undefined rather than omitted: these go through a merge, and a
 * merge keeps what a patch leaves out, so an omitted field would strand the
 * outgoing document's identity on the tab.
 */
const HOME_PATCH = {
  route: '/' as TabRoute,
  title: t('stores.tabTitle.home'),
  bookId: undefined,
  localFilePath: undefined,
  localFileName: undefined,
  localFileHbBookId: undefined,
  localFileHbBookTitle: undefined,
  isOtzariaAddin: undefined,
  searchQuery: undefined,
  webUrl: undefined,
  tocPath: undefined,
} satisfies Partial<Omit<Tab, 'id'>>

/**
 * Cleared automatically whenever a patch changes identity. A patch that sets one of
 * these itself still wins — navigating to a specific line means supplying the line.
 */
const POSITION_FIELDS = [
  'tocPath',
  'openTocEntryId',
  'openTocLineIndex',
  'openTocLineOffsetPx',
  'openFilePlace',
  'flashOpenLine',
  'openPassage',
  'searchHighlightLineIndex',
  'searchHighlightQuery',
  'searchHighlightMaxWordDistance',
  'searchHighlightRequireOrdered',
  'searchHighlightKeepFocus',
  'searchHighlightOffset',
  'searchHighlightMarks',
  'searchHighlightTerms',
  'openNoteIndex',
  'searchRestore',
] as const satisfies readonly (keyof Tab)[]

/**
 * Never written to storage. Position state describes one navigation and is consumed
 * on arrival, so persisting it would replay a stale jump on the next session; the
 * rest are live handles (a virtual URL, an in-flight conversion) that mean nothing
 * outside the process that made them. `tocPath` is the one exception — it is the
 * tab's caption, not a pending jump, so it persists and is listed as such below.
 */
const TRANSIENT_FIELDS = [
  ...POSITION_FIELDS.filter((f) => f !== 'tocPath'),
  'navNonce',
  'catalogCategoryId',
  'userSpaceFolderPath',
  'localFileVirtualUrl',
  'localFileHbPath',
  'localFileConverting',
  'localFileLoadingType',
  'localFileDownloadProgress',
  'pdfInitialOutlineTarget',
  'pdfInitialPage',
  'pdfInitialSearch',
  'fastDocViewInitialHit',
] as const satisfies readonly (keyof Tab)[]

/**
 * The persisted fields the save watcher TRACKS, and the ONLY list that has to be kept in
 * step by hand. It is deliberately narrower than "everything except TRANSIENT_FIELDS":
 * reading a whole tab would also track the live handles above, so a save would fire on
 * every download-progress tick. The cost of the narrowing is that a persisted field left
 * out of it never triggers a save at all - which is exactly what happened to
 * catalogQuery and the three page search queries. persistTabs
 * asserts the list is complete in dev.
 */
const WATCHED_FIELDS = [
  'id',
  'windowKey',
  'pinned',
  'title',
  'route',
  'localFileName',
  'localFilePath',
  'editingFile',
  'readingFile',
  'localFileHbBookId',
  'localFileHbBookTitle',
  'isOtzariaAddin',
  'webUrl',
  'widgetId',
  'bookId',
  'searchQuery',
  'searchDraft',
  'lastSearchQuery',
  'lastNotebook',
  'boxTexts',
  'catalogQuery',
  'booksSearchQuery',
  'hebrewBooksSearchQuery',
  'fileSearchQuery',
  'catalogBrowseCategoryId',
  'notebooksBrowseCategoryId',
  'notebooksSearchQuery',
  'documentCommentaryPanels',
  'userSpaceBrowsePath',
  'explorerPath',
  'userSpaceRootKeys',
  'userSpaceSearchBlank',
  'tocPath',
  'splitOf',
  'splitRatio',
  'lastSplit',
  'pdfSourceBookId',
  'pdfSourceLineIndex',
] as const satisfies readonly (keyof Tab)[]

/** Drops every field that must not outlive the process. */
export function withoutTransientFields(tab: Tab): Tab {
  const copy = { ...tab }
  for (const field of TRANSIENT_FIELDS) delete copy[field]
  return copy
}

interface PersistedTabList {
  tabs: Omit<Tab, 'localFileVirtualUrl'>[]
  activeTabId: string
  /** Each extra window's active tab, by window key (the main window's is activeTabId). */
  activeByWindow?: Record<string, string>
  nextId: number
  /** The Word panes' shared list: the tabs closed lately in any of them, newest last (mergeTabLists.ts). */
  closed?: string[]
  /**
   * Tab-id → access stamp, most-recently-active = highest. Optional: a list saved
   * by an older build restores with no recency and falls back to strip order.
   */
  accessOrder?: Record<string, number>
}

const DEFAULT_TAB: Tab = { id: '1', title: t('stores.tabTitle.home'), route: '/' }

/**
 * Dev guard for the one list that must be maintained by hand: anything that survives
 * withoutTransientFields but is missing from WATCHED_FIELDS is a field that persists yet
 * never triggers a save. Warns once per field name.
 */
const unwatchedWarned = new Set<string>()

function assertWatched(saved: Tab): void {
  for (const key of Object.keys(saved)) {
    if ((WATCHED_FIELDS as readonly string[]).includes(key)) continue
    if (unwatchedWarned.has(key)) continue
    unwatchedWarned.add(key)
    console.warn(
      `[tabStore] persisted tab field '${key}' is not in WATCHED_FIELDS - changing it alone will not save the tab list`,
    )
  }
}

export const useTabStore = defineStore('tabs', () => {
  const tabs = ref<Tab[]>([DEFAULT_TAB])
  // Each tab's host registration is given back exactly once, when the tab really drops its file (tabFileRegistrations.ts).
  trackTabFileRegistrations(tabs)
  let nextId = 1
  // Word's panes (and the dev browser's pages) show one tab list, kept in sync; the desktop app is one page with a list of its own.
  const sharesTabList = !hasNativeChromeTabs
  /** Never used before, in any pane that shares the list: there the clock is in it. */
  function newTabId(): string {
    nextId = sharesTabList ? Math.max(nextId + 1, Date.now() * 1000 + Math.floor(Math.random() * 1000)) : nextId + 1
    return String(nextId)
  }

  // ── Windows ───────────────────────────────────────────────────────────────
  // The page can draw more than one app window (AppWindowLayer.vue): '' is the main
  // window, any other key a window it opened. Each has its own active tab. `activeTabId`
  // is the active tab of the window the reader is working in (`focusedWindow`); setting
  // it activates that tab in its own window and makes that window the focused one.
  const activeByWindow = ref<Record<string, string>>({ '': '1' })
  const focusedWindow = ref('')
  // A new extra window takes the lowest number not in use: a closed window's number is free
  // again (each number keeps its window's size and place in the saved settings).
  // First a number held for the window to come: the last window's that closed, or the one the waiting tabs
  // were saved in. It gets back what is kept by window number (the side panel's pages, the window's place).
  let heldWindowKey = ''
  function freeWindowKey(): string {
    const held = heldWindowKey
    heldWindowKey = ''
    if (held && !(held in activeByWindow.value)) return held
    let n = 1
    while (String(n) in activeByWindow.value) n++
    return String(n)
  }
  // The desktop app: the page's own window ('') only hosts it and never shows. Every window the
  // reader sees is one this page opened, so '' holds no tabs - only tabs waiting for a window
  // (a launch that opened none: the calendar alone).
  const isPageHost = hasNativeChromeTabs && !!window.__khsPageHost
  // '' takes no tabs and never gets the focus.
  let mainWindowClosed = isPageHost

  function windowOf(tabId: string): string {
    return tabs.value.find((t) => t.id === tabId)?.windowKey ?? ''
  }

  /** Every tab kept for the window, the ones single tab mode hides too. */
  function allTabsIn(windowKey: string): Tab[] {
    return tabs.value.filter((t) => (t.windowKey ?? '') === windowKey && !t.splitOf)
  }

  /**
   * The window's tabs in strip order. A split tab's second pane is not one of them (it belongs to its host).
   * In single tab mode only the tab on screen: the others wait in `tabs` until tabs are turned on again.
   */
  function tabsIn(windowKey: string): Tab[] {
    const all = allTabsIn(windowKey)
    if (hasTabStrip()) return all
    const shown = activeIdIn(windowKey)
    return all.filter((t) => t.id === shown)
  }

  /** The tabs, second panes included, the reader can get to now (see tabsIn). Look here for an open tab to go back to. */
  function reachableTabs(): Tab[] {
    if (hasTabStrip()) return tabs.value
    const shown = activeIdIn('')
    return tabs.value.filter((t) => t.id === shown || t.splitOf === shown)
  }

  function activeIdIn(windowKey: string): string {
    const id = activeByWindow.value[windowKey]
    if (id && tabs.value.some((t) => t.id === id && (t.windowKey ?? '') === windowKey && !t.splitOf)) return id
    return allTabsIn(windowKey)[0]?.id ?? ''
  }

  const activeTabId = computed<string>({
    get: () => activeIdIn(focusedWindow.value) || activeIdIn(''),
    /**
     * The one way another tab takes a window's place (a click, a tab just opened, moved in or come from another program). The tab shown there unmounts:
     * its unsaved PDF edits ask first. After Cancel it stays shown, and a tab just opened waits in the strip.
     */
    set: (target) => {
      // A split tab's second pane is shown by activating its host.
      const id = tabs.value.find((t) => t.id === target)?.splitOf ?? target
      const windowKey = windowOf(id)
      const leaving = activeIdIn(windowKey)
      if (leaving && leaving !== id && guardPageGone(leaving, () => switchTab(id))) return
      activeByWindow.value = { ...activeByWindow.value, [windowKey]: id }
      focusedWindow.value = windowKey
    },
  })

  /** The extra windows open now (not the main one). */
  const extraWindowKeys = computed(() => Object.keys(activeByWindow.value).filter((k) => k !== ''))

  /** The reader is working in this window now (its page got the focus). */
  function focusWindow(windowKey: string) {
    if (windowKey === '' && mainWindowClosed) return
    if (windowKey === '' || windowKey in activeByWindow.value) focusedWindow.value = windowKey
  }

  /**
   * Moves a tab into another window of this page - live, nothing reloads. `toWindow`
   * null opens a new window for it. Returns the window's key. The window the tab left
   * closes when it was its last tab (the main window gets a home tab instead). '' while
   * unsaved PDF edits in it are asked about: its page starts anew in the other window.
   */
  function moveTabToWindow(tabId: string, toWindow: string | null, position = -1): string {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (!tab) return ''
    const from = tab.windowKey ?? ''
    if (from === toWindow) return from
    if (guardPageGone(tabId, () => moveTabToWindow(tabId, toWindow, position))) return ''
    const to = toWindow ?? freeWindowKey()
    // One change of the list, never "removed, then added": the tab's file registration (tabFileRegistrations, which
    // sees every change on its own) would take a removal as the tab going away and release its file - a moved PDF
    // tab then got 404 for its own file in the new window.
    const rest = tabs.value.filter((t) => t !== tab)
    const moved: Tab = { ...tab }
    // A tab carried to another window leaves its pin behind, and lands after that window's pinned tabs.
    delete moved.pinned
    if (to === '') delete moved.windowKey
    else moved.windowKey = to
    const inTarget = rest.filter((t) => (t.windowKey ?? '') === to)
    const pinnedInTarget = inTarget.filter((t) => t.pinned).length
    if (position >= 0) position = Math.max(position, pinnedInTarget)
    const before = position >= 0 && position < inTarget.length ? inTarget[position] : undefined
    rest.splice(before ? rest.indexOf(before) : rest.length, 0, moved)
    tabs.value = rest
    if (!(to in activeByWindow.value)) activeByWindow.value = { ...activeByWindow.value, [to]: tabId }      // (a new window)
    leaveWindowIfEmpty(from, tabId)
    activeTabId.value = tabId
    return to
  }

  /** Moves a tab to place `position` among its own window's tabs (a drag on the strip). */
  function reorderTab(tabId: string, position: number) {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (!tab) return
    const windowKey = tab.windowKey ?? ''
    const siblings = tabsIn(windowKey).filter((t) => t !== tab)
    // Pinned tabs stay at the start: each kind moves only among its own.
    const pinnedCount = siblings.filter((t) => t.pinned).length
    const clamped = tab.pinned
      ? Math.max(0, Math.min(position, pinnedCount))
      : Math.max(pinnedCount, Math.min(position, siblings.length))
    if (tabsIn(windowKey).indexOf(tab) === clamped) return
    const rest = tabs.value.filter((t) => t !== tab)
    const before = siblings[clamped]
    rest.splice(before ? rest.indexOf(before) : rest.indexOf(siblings[siblings.length - 1]!) + 1, 0, tab)
    tabs.value = rest
  }

  /** Pins or unpins a tab: a pinned tab goes to the end of its window's pinned tabs, an unpinned one right after them. */
  function togglePinTab(tabId: string) {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (!tab) return
    const pinnedCount = tabsIn(tab.windowKey ?? '').filter((t) => t.pinned && t !== tab).length
    if (tab.pinned) delete tab.pinned
    else tab.pinned = true
    reorderTab(tabId, pinnedCount)
  }

  /** Settings and the like hold app-wide state: one tab each, never a copy. */
  function canDuplicateTab(tabId: string): boolean {
    const tab = tabs.value.find((t) => t.id === tabId)
    return !!tab && !SINGLE_TAB_ROUTES.includes(tab.route)
  }

  /**
   * Opens `entry` (a tab's saved fields) as a new tab in `windowKey`, at `index` among its tabs, where its reader
   * left it; `keepPin` keeps it pinned (placed among the pinned tabs). Only with a tab strip: without one (or in
   * fullscreen) openTab would replace the tab being read.
   */
  function openTabAt(entry: Tab, position: LocationPosition | undefined, windowKey: string, index: number, keepPin = false, split?: SplitPaneSnapshot) {
    if (!showsTabStrip(windowKey)) return
    const { id: _id, pinned, windowKey: _window, ...fields } = entry
    const patch: Omit<Tab, 'id'> = { ...fields, windowKey }
    if (keepPin && pinned) patch.pinned = true
    if (position) applyLocationPosition(patch, locationFromTab(entry, 0, position))
    const tab = openTab(patch)
    reorderTab(tab.id, index)
    restoreLocalFile(tab)
    if (split) openSplitPaneFrom(tab.id, split)
    return tab
  }

  // A local file is served under a per-tab address (not saved with the tab): a new tab gets its own.
  function restoreLocalFile(tab: Tab) {
    if ((tab.route === '/pdf-view' || tab.route === '/html-view') && (tab.localFilePath || tab.localFileHbBookId))
      void useLocalFileStore().restoreTab(tab.id)
  }

  // ── Split view: a second pane inside one tab ──────────────────────────────
  // The second pane is a tab of its own in `tabs` (so every page works in it as in any tab:
  // its own route, title, history, per-tab state and file registration), marked `splitOf`
  // its host. tabsIn/mruTabs/the strip never list it; it closes, moves windows and persists
  // with its host (reconcileSplitPanes), and a copy or a reopened tab brings it back.

  /** A split tab's second pane, or undefined. */
  function splitPaneOf(hostId: string): Tab | undefined {
    return tabs.value.find((t) => t.splitOf === hostId)
  }

  /** The second pane as it would be saved: enough to open it again beside another host. */
  function splitSnapshotOf(hostId: string): SplitPaneSnapshot | undefined {
    const pane = splitPaneOf(hostId)
    return pane ? { entry: withoutTransientFields(toRaw(pane)), position: capturePosition(pane) } : undefined
  }

  /**
   * Opens `hostId`'s second pane showing `partial` (a tab's fields), or - already split - shows
   * `partial` in it (a navigation of that pane). Never through openTab: a host without a tab strip
   * would take that as a navigation of the tab itself. Returns the pane's id.
   */
  function openSplitPane(hostId: string, partial: Omit<Tab, 'id'>): string {
    const host = tabs.value.find((t) => t.id === hostId && !t.splitOf)
    if (!host) return ''
    const existing = splitPaneOf(hostId)
    const { id: _id, pinned: _pinned, splitOf: _splitOf, splitRatio: _ratio, windowKey: _window, ...fields } = partial as Tab
    if (existing) {
      applyTabPatch(existing, { ...fields, navNonce: nextNavNonce() })
      return existing.id
    }
    const pane: Tab = { ...fields, id: newTabId(), splitOf: hostId }
    if (host.windowKey) pane.windowKey = host.windowKey
    tabs.value.push(pane)
    recordNavigation(pane)
    return pane.id
  }

  function openSplitPaneFrom(hostId: string, split: SplitPaneSnapshot) {
    const patch: Omit<Tab, 'id'> = { ...split.entry }
    if (split.position) applyLocationPosition(patch, locationFromTab(split.entry, 0, split.position))
    const id = openSplitPane(hostId, patch)
    const pane = tabs.value.find((t) => t.id === id)
    if (pane) restoreLocalFile(pane)
  }

  /**
   * Splits `hostId` (the split button, Ctrl+\, the tab menu): the second pane shows what it showed
   * when this tab's split was last closed (`lastSplit`), else a notebook's own book, else a home page.
   */
  function splitTab(hostId: string): string {
    const existing = splitPaneOf(hostId)
    if (existing) return existing.id
    const host = tabs.value.find((t) => t.id === hostId)
    const last = host?.lastSplit
    if (last?.entry?.route) openSplitPaneFrom(hostId, last)
    else if (host?.route === '/notebooks' && host.bookId !== undefined)
      openSplitPane(hostId, { title: bookTitle(host.bookId), route: '/book-view', bookId: host.bookId })
    else openSplitPane(hostId, { title: t('stores.tabTitle.home'), route: '/' })
    const id = splitPaneOf(hostId)?.id ?? ''
    if (id) setKeyPane(id)
    return id
  }

  /** Closes `hostId`'s second pane (its unsaved edits ask first; `hasWaited`: after its running save). */
  function closeSplitPane(hostId: string, hasWaited = false) {
    const pane = splitPaneOf(hostId)
    if (!pane) return
    if (useBookViewStore().afterReplaces([pane.id], () => closeSplitPane(hostId, hasWaited))) return
    if (!hasWaited && waitsForSave([pane], () => closeSplitPane(hostId, true))) return
    if (guardPdfClose([pane], () => closeSplitPane(hostId, true))) return
    // The host remembers what the pane showed; the pane itself is disposed.
    const snapshot = splitSnapshotOf(hostId)
    if (snapshot) updateTabWithoutHistory(hostId, { lastSplit: snapshot })
    releasePdfCloseState(pane.id)
    disposeClosedTab(pane.id)
    tabs.value = tabs.value.filter((t) => t !== pane)
  }

  /** The tab in the OTHER pane of `tabId`'s split tab (where showBeside lands); undefined when it is not split. */
  function otherPaneOf(tabId: string): string | undefined {
    return tabs.value.find((t) => t.id === tabId)?.splitOf ?? splitPaneOf(tabId)?.id
  }

  /**
   * Shows `partial` beside the tab `tabId`'s pane: in the OTHER pane of the same tab. From the
   * first pane that is the second one (split now if need be, else its content replaced); from
   * the second pane it is the first. Returns the id of the tab the content lands in.
   */
  function showBeside(tabId: string, partial: Omit<Tab, 'id'>): string {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (!tab) return ''
    if (tab.splitOf) {
      updateTab(tab.splitOf, { ...partial, navNonce: nextNavNonce() })
      return tab.splitOf
    }
    return openSplitPane(tab.id, partial)
  }

  // Which pane of a split tab takes the keyboard (the one the reader last clicked or focused):
  // page shortcuts (find, zoom, panels, Back/Forward) act on it alone, never on both. Transient.
  const keyPaneByHost = ref<Record<string, string>>({})

  /** The pane of `hostId` that takes the keys: its second pane when the reader is in it, else the host. */
  function keyTabOf(hostId: string): string {
    const pane = splitPaneOf(hostId)
    return pane && keyPaneByHost.value[hostId] === pane.id ? pane.id : hostId
  }

  /** The reader is in `tabId`'s pane (a click or focus there). */
  function setKeyPane(tabId: string) {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (!tab) return
    const hostId = tab.splitOf ?? tab.id
    if (keyPaneByHost.value[hostId] === tabId) return
    keyPaneByHost.value = { ...keyPaneByHost.value, [hostId]: tabId }
  }

  /** True when `tabId` takes the page keys: any unsplit tab, or the split pane the reader is in. */
  function takesKeys(tabId: string): boolean {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (!tab) return false
    return keyTabOf(tab.splitOf ?? tab.id) === tabId
  }

  /** The first pane's share of a split tab's width. */
  function setSplitRatio(hostId: string, ratio: number) {
    updateTabWithoutHistory(hostId, { splitRatio: Math.min(0.9, Math.max(0.1, ratio)) })
  }

  /**
   * Keeps every second pane with its host: one whose host is gone (closed, never restored,
   * stripped on save) closes too, and one whose host moved to another window follows it.
   */
  function reconcileSplitPanes() {
    const byId = new Map(tabs.value.map((t) => [t.id, t]))
    const seen = new Set<string>()
    const orphans: Tab[] = []
    for (const pane of tabs.value) {
      if (!pane.splitOf) continue
      const host = byId.get(pane.splitOf)
      if (!host || host.splitOf || seen.has(host.id)) { orphans.push(pane); continue }
      seen.add(host.id)
      if ((pane.windowKey ?? '') !== (host.windowKey ?? '')) {
        if (host.windowKey) pane.windowKey = host.windowKey
        else delete pane.windowKey
      }
    }
    if (orphans.length === 0) return
    for (const pane of orphans) {
      releasePdfCloseState(pane.id)
      disposeClosedTab(pane.id)
    }
    tabs.value = tabs.value.filter((t) => !orphans.includes(t))
  }
  watch(() => tabs.value.map((t) => `${t.id}:${t.splitOf ?? ''}:${t.windowKey ?? ''}`).join('|'), reconcileSplitPanes)

  /** Opens a copy of the tab right after it, at the same place in the same document (its second pane too). */
  function duplicateTab(tabId: string) {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (!tab || !canDuplicateTab(tabId)) return
    const windowKey = tab.windowKey ?? ''
    const copy = openTabAt(withoutTransientFields(toRaw(tab)), capturePosition(tab), windowKey, tabsIn(windowKey).indexOf(tab) + 1, false, splitSnapshotOf(tabId))
    // Back/Forward come along, as in a browser.
    if (copy) copyHistory(tabId, copy.id)
  }

  // What the reader closed, newest last: each step is one tab, or the tabs one "close others / to the
  // start / to the end" closed together. "Reopen closed tab" brings a whole step back.
  interface ClosedTab { entry: Tab; position?: LocationPosition; windowKey: string; index: number; split?: SplitPaneSnapshot }
  const closedTabs = ref<ClosedTab[][]>([])
  const MAX_CLOSED_STEPS = 25
  /** Set while several tabs close together (asOneClosedStep): they go into this one step. */
  let closingGroup: ClosedTab[] | null = null

  function rememberClosedTab(tab: Tab) {
    // A blank home tab is nothing to bring back; settings is reached from its own button.
    if ((tab.route === '/' && !tab.pinned) || SINGLE_TAB_ROUTES.includes(tab.route)) return
    const windowKey = tab.windowKey ?? ''
    const closed: ClosedTab = { entry: withoutTransientFields(toRaw(tab)), position: capturePosition(tab), windowKey, index: tabsIn(windowKey).indexOf(tab), split: splitSnapshotOf(tab.id) }
    if (closingGroup) closingGroup.push(closed)
    else closedTabs.value = [...closedTabs.value.slice(-(MAX_CLOSED_STEPS - 1)), [closed]]
  }

  /** The tabs remembered while `remember` runs are one step for "Reopen closed tab". */
  function asOneClosedStep(remember: () => void) {
    const group: ClosedTab[] = []
    closingGroup = group
    try {
      remember()
    } finally {
      closingGroup = null
    }
    if (group.length > 0) closedTabs.value = [...closedTabs.value.slice(-(MAX_CLOSED_STEPS - 1)), group]
  }

  /** The reader closes several tabs at once: one step for "Reopen closed tab". */
  function closeTabs(ids: string[]) {
    const closing = withPanes(ids)
    if (ids.length > 1 && (useBookViewStore().runningReplacesOf(closing).length > 0 || ids.some((id) => tabs.value.some((t) => t.id === id && isUnsaved(t, closing))))) {
      void allAnswered(ids).then((givenUp) => {
        if (!givenUp) return
        for (const id of givenUp) approvedPdfClose.add(id)
        try { closeTogether(ids) } finally { for (const id of givenUp) approvedPdfClose.delete(id) }
      }).catch((error) => console.error('[tabs] the tabs stay open', error))
    } else closeTogether(ids)
  }
  /** The tabs, and their second panes, which close with them. */
  const withPanes = (ids: string[]) => ids.flatMap((id) => [id, splitPaneOf(id)?.id ?? []].flat())
  /** Something in the tab, or in its second pane, is in no file yet. `closing`: a file that only these have is one. */
  const isUnsaved = (tab: Tab, closing: string[]) => unsavedIn(tab.id, closing).length > 0
  function unsavedIn(id: string, closing: string[]): UnsavedFile[] {
    const { unsavedPdf, unsavedDocuments } = useBookViewStore()
    return withPanes([id]).flatMap((one) => [...unsavedPdf(one), ...unsavedDocuments(one, closing)])
  }
  /**
   * Asks about each of several tabs closed together, one after the other, before any closes, about a replace that runs in it too. Null at the first Cancel, or
   * "Save" that left something unsaved: none closes, and what was answered before stays done, saved or taken back to the file (VS Code: editorGroupView.ts
   * closeEditors, handleCloseConfirmation, doHandleCloseConfirmation, a custom `closeHandler.confirm` among them). Else the tabs whose edits could not be
   * taken back: they close all the same (there: a soft revert, "a user can always close a dirty editor even when reverting fails").
   */
  async function allAnswered(ids: string[]): Promise<Set<string> | null> {
    const closing = withPanes(ids), bookViewStore = useBookViewStore()
    // (one file in two of the tabs is one)
    const nameOf = (file: UnsavedFile) => 'key' in file ? `document ${file.key}` : `pdf ${file.tabId}`
    const givenUp = new Set<string>(), isGivenUp = (file: UnsavedFile) => givenUp.has(nameOf(file))
    for (const id of ids) {
      let goOn = () => {}, stays = () => {}
      const replaceOver = new Promise<boolean>((answer) => { goOn = () => answer(true); stays = () => answer(false) })
      if (bookViewStore.afterReplaces(withPanes([id]), goOn, stays) && !(await replaceOver)) return null
      const tab = tabs.value.find((t) => t.id === id)
      if (!tab || unsavedIn(id, closing).every(isGivenUp)) continue
      const pane = splitPaneOf(id)
      const isAnswered = await new Promise<boolean>((answer) => {
        if (!guardPdfClose(pane ? [tab, pane] : [tab], () => answer(true), { staysTill: { closing, stays: () => answer(false), gaveUp: (files) => { for (const file of files) givenUp.add(nameOf(file)) } } })) answer(true)
      })
      if (!isAnswered) return null
    }
    return new Set(closing.filter((id) => [...bookViewStore.unsavedPdf(id), ...bookViewStore.unsavedDocuments(id, closing)].some(isGivenUp)))
  }
  function closeTogether(ids: string[]) {
    asOneClosedStep(() => { for (const id of ids) closeTab(id, false, true, ids.length > 1) })
  }

  /** Brings back the last closed step, each tab into its own window when that is still open, else the one in use. */
  function reopenClosedTab() {
    const last = closedTabs.value[closedTabs.value.length - 1]
    if (!last) return
    closedTabs.value = closedTabs.value.slice(0, -1)
    // Lowest place first, so each lands where it was among the ones before it.
    for (const closed of [...last].sort((a, b) => a.index - b.index)) {
      const windowKey = closed.windowKey in activeByWindow.value && !(closed.windowKey === '' && mainWindowClosed) ? closed.windowKey : focusedWindow.value
      openTabAt(closed.entry, closed.position, windowKey, closed.index, true, closed.split)
    }
  }

  // After `goneTabId` left `windowKey`: an emptied extra window closes; an emptied main
  // window gets a home tab; otherwise a window whose active tab left picks its neighbour.
  function leaveWindowIfEmpty(windowKey: string, goneTabId: string, neighbourIndex = -1) {
    // Single tab mode: the shown tab closed, so a home tab takes its place, never one of the hidden tabs.
    const left = !hasTabStrip() && activeByWindow.value[windowKey] === goneTabId ? [] : tabsIn(windowKey)
    const next = { ...activeByWindow.value }
    if (left.length === 0) {
      if (windowKey !== '' || mainWindowClosed) {
        if (windowKey !== '') {
          delete next[windowKey]
          if (Object.keys(next).every((k) => k === '')) heldWindowKey = windowKey
        }
        else next[''] = ''
        activeByWindow.value = next
        // The reader carries on in another window still open.
        if (focusedWindow.value === windowKey)
          focusedWindow.value = mainWindowClosed ? (Object.keys(next).find((k) => k !== '') ?? '') : ''
        return
      }
      const home: Tab = { id: newTabId(), title: t('stores.tabTitle.home'), route: '/' }
      tabs.value.push(home)
      next[''] = home.id
    } else if (next[windowKey] === goneTabId || !next[windowKey]) {
      next[windowKey] = left[Math.min(Math.max(neighbourIndex, 0), left.length - 1)]!.id
    }
    activeByWindow.value = next
  }

  /** Opens another window of this page with a new home tab in it. Returns its key. */
  function openNewWindow(): string {
    const key = freeWindowKey()
    openTab({ title: t('stores.tabTitle.home'), route: '/', windowKey: key })
    return key
  }

  /**
   * A window for the tabs waiting in '' (a page host's own window never shows): they all move
   * into one new window, or it gets a home tab when none wait. Returns its key.
   */
  function openWindowForWaitingTabs(): string {
    const waiting = tabsIn('')
    if (waiting.length === 0) return openNewWindow()
    const key = freeWindowKey()
    const active = activeIdIn('')
    tabs.value = tabs.value.map((tab) => ((tab.windowKey ?? '') === '' ? { ...tab, windowKey: key } : tab))
    activeByWindow.value = { ...activeByWindow.value, '': '', [key]: active }
    focusedWindow.value = key
    return key
  }

  /**
   * The reader closed this window: its tabs close with it, and the window goes with its last
   * tab (leaveWindowIfEmpty). A tab with unsaved work asks first and keeps the window open.
   */
  function closeWindow(windowKey: string) {
    if (!(windowKey in activeByWindow.value)) return
    // The app is quitting (the host's final flush ran): the window closing is not the reader's
    // close, and closing its tabs now would save an empty list over the session.
    if (isHostQuitting()) return
    const closing = tabsIn(windowKey)
    // Their second panes close with them: their unsaved PDF edits ask too.
    const panes = closing.map((t) => splitPaneOf(t.id)).filter((p): p is Tab => !!p)
    if (guardPdfClose([...closing, ...panes], () => closeWindow(windowKey))) return
    // The main window: the host asks only while other windows of the page stay (extra app
    // windows, or tool windows such as the calendar).
    if (windowKey === '') {
      mainWindowClosed = true
      if (focusedWindow.value === '' && extraWindowKeys.value.length > 0) focusedWindow.value = extraWindowKeys.value[0]!
    }
    for (const tab of closing) closeTab(tab.id, true)
  }

  // Access order (MRU) — see the mruTabs section below. Declared up here
  // because init() restores it alongside the tab list.
  const accessOrder = ref(new Map<string, number>())
  let accessTick = 0

  // ── Recent locations — where the reader has been ──────────────────────────
  // Persisted, LRU, deduped by document, and DECOUPLED from tabs: an entry is a
  // self-describing location (navLocation.ts), not a tab snapshot. Selecting one
  // navigates the current tab; removing one touches no tab. Per-tab Back/Forward
  // lives separately again in navHistory.ts.
  const recentLocations = ref<RecentLocation[]>([])
  let recentStampTick = 0
  /** The recents list as this page last synced it: the base of syncRecents' three-way merge. */
  let recentSyncBaseMap = new Map<string, RecentSyncBase>()

  function nextRecentStamp(): number {
    // Clock-based (still strictly rising): the recents list is shared with the Word pane, a
    // separate page with its own counter, and both must order visits on one timeline.
    recentStampTick = Math.max(recentStampTick + 1, Date.now())
    return recentStampTick
  }

  // Monotonic counter for Tab.navNonce — see its declaration.
  let navNonceCounter = 0
  function nextNavNonce(): number {
    return ++navNonceCounter
  }

  // ── Init (called once from main.ts before mount) ──────────────────────────

  // Synchronous — tab list is in localStorage
  function init() {
    const wsStore = useWorkspaceStore()
    // This window's storage id for the active workspace (windowScope.ts).
    const wsId = wsStore.storageId
    const saved = lsGet<PersistedTabList>(tabsListKey(wsId))
    // The plain-text viewer is gone: a tab saved on it reopens in FastDocView, which reads
    // the same localFilePath itself.
    if (saved) saved.tabs = saved.tabs.map((t) => ((t.route as string) === '/txt-view' ? { ...t, route: '/fast-doc-view' as const } : t))
    if (saved && saved.tabs.length > 0) {
      // Single tab mode shows the tab left off in; the others come back too, hidden (tabsIn), for when tabs are turned on.
      // `pane` was the in-app split view's field. Split view is gone (windows side by side
      // replaced it), so those tabs simply come back as ordinary tabs.
      tabs.value = saved.tabs.map((t) => {
        const { pane: _oldPane, ...tab } = t as Tab & { pane?: unknown }
        return tab
      })
      // Normally the saved active tab; only when it was dropped above (or was already
      // missing from the list) does the survivor take over.
      // Extra windows come back with their tabs (each tab names its window); a host without
      // a tab strip shows one window only.
      // A host without a tab strip shows one window only; a launch that starts with the main
      // window hidden (the calendar on its own, window.__khsStartHidden) opens no other window -
      // their tabs wait in the main window for when it is shown.
      if (window.__khsStartHidden) heldWindowKey = tabs.value.map((tab) => tab.windowKey ?? '').filter(Boolean).sort((a, b) => Number(a) - Number(b))[0] ?? ''
      if (!hasNativeChromeTabs || window.__khsStartHidden) for (const tab of tabs.value) delete tab.windowKey
      const windows: Record<string, string> = { '': '' }
      for (const tab of tabs.value) {
        if (tab.splitOf) continue
        const key = tab.windowKey ?? ''
        if (!windows[key]) windows[key] = saved.activeByWindow?.[key] ?? tab.id
      }
      if (!windows['']) {
        // Every saved tab was in an extra window (the main window had been closed before the
        // app quit): the first of those windows comes back as the main one.
        const first = Object.keys(windows).filter((k) => k !== '').sort((a, b) => Number(a) - Number(b))[0]!
        for (const tab of tabs.value) if (tab.windowKey === first) delete tab.windowKey
        windows[''] = windows[first]!
        delete windows[first]
        heldWindowKey = first
      }
      activeByWindow.value = windows
      // A second pane whose host did not come back (or was saved in another window) is settled now, before the first render.
      reconcileSplitPanes()
      const mainTabs = tabs.value.filter((t) => !t.windowKey && !t.splitOf)
      if (mainTabs.some((t) => t.id === saved.activeTabId)) windows[''] = saved.activeTabId
      focusedWindow.value = ''
      activeTabId.value = windows['']!
      nextId = saved.nextId
      if (saved.accessOrder) {
        // Drop stamps for tabs that no longer exist (singletons were stripped on
        // save), and rebase the tick above the highest restored stamp so new
        // accesses still sort on top.
        const live = new Map<string, number>()
        for (const t of saved.tabs) {
          const stamp = saved.accessOrder[t.id]
          if (stamp !== undefined) live.set(t.id, stamp)
        }
        accessOrder.value = live
        accessTick = live.size > 0 ? Math.max(...live.values()) : 0
      }
    } else if (sharesTabList) {
      // Nothing saved: a home tab with an id of its own, so that two panes' first tabs are not taken for one.
      const home: Tab = { ...DEFAULT_TAB, id: newTabId() }
      tabs.value = [home]
      activeByWindow.value = { '': home.id }
    }
    if (sharesTabList) startTabSync(saved)

    // The page host's tabs come back in windows it opens; the first takes the main window's
    // tabs (an older session's too). A launch that opens no window leaves them waiting.
    if (isPageHost && !window.__khsStartHidden) openWindowForWaitingTabs()

    // Recents live in IDB, so they arrive after the synchronous restore above. They
    // are locations, not tabs, so there is nothing to reconcile against the live
    // list — only the stamp counter has to resume above the highest one loaded.
    // Keyed by the workspace, not the window: the Word pane and the desktop app share one list.
    void loadRecentLocations(wsStore.loadedId).then((saved) => {
      recentLocations.value = saved
      recentSyncBaseMap = recentSyncBase(saved)
      recentStampTick = saved.reduce((max, l) => Math.max(max, l.recentStamp ?? 0), 0)

      // Seed each restored tab's Back/Forward stack with where it currently is, so
      // the first navigation in a restored tab has something to go back TO. History
      // itself is per-session (see navHistory), so this is the whole restoration.
      for (const tab of tabs.value) {
        if (isHistoryWorthy(tab)) {
          pushLocation(tab.id, locationFromTab(tab, nextRecentStamp(), capturePosition(tab)))
        }
      }
    })
  }

  // ── Destination routes — tool pages, never persisted across sessions ─────
  // These used to be "singletons", enforced as one-tab-per-route. Almost none are
  // now: a tab shows one thing at a time, so a destination is unique within a tab
  // for free, and across tabs most should not be unique at all — two tabs may each
  // hold their own search. The exception is SINGLE_TAB_ROUTES (settings), which is
  // app-wide state rather than a view. What survives here is this list, which
  // decides what is stripped from the persisted tab list and what stays out of
  // recents — membership here says nothing about one-tab-per-route.

  const DESTINATION_ROUTES: TabRoute[] = [
    '/settings',
    '/books',
    '/hebrewbooks',
    '/websites',
    '/file-search',
    '/user-space',
    '/file-explorer',
    '/user-space-search',
    '/notebooks',
    '/hebrewbooks-search',
  ]
  /** Saved across reloads: documents, Settings, a split's second pane, and an open notebook (the notebooks page with a book). */
  const isPersistedTab = (t: Tab) => !!t.splitOf || t.route === '/settings' || !DESTINATION_ROUTES.includes(t.route)
    || (t.route === '/notebooks' && t.bookId !== undefined)
  const DESTINATION_TITLES: Record<string, string> = {
    '/settings': t('stores.tabTitle.settings'),
    '/books': t('stores.tabTitle.catalog'),
    '/hebrewbooks': t('stores.tabTitle.hebrewbooks'),
    '/websites': t('stores.tabTitle.websites'),
    '/file-search': t('stores.tabTitle.fileSearch'),
    '/user-space': t('stores.tabTitle.userSpace'),
    '/file-explorer': t('stores.tabTitle.fileExplorer'),
    '/user-space-search': t('stores.tabTitle.userSpaceSearch'),
    '/notebooks': t('stores.tabTitle.notebooks'),
    '/hebrewbooks-search': t('stores.tabTitle.hebrewBooksSearch'),
  }

  // ── Tab list persistence ──────────────────────────────────────────────────

  // `storageId` is the workspace the page loaded with, so a write between a workspace
  // switch and the reload still goes to the workspace these tabs belong to.
  function persistTabs() {
    const wsId = useWorkspaceStore().storageId
    // A workspace deleted while its write was pending must not come back as an orphan key.
    // Checked against the shared list, so a workspace another window deleted stays deleted.
    // Workspace ids never contain '@' (windowScope.ts), so the part before it is the workspace.
    if (!useWorkspaceStore().existsInSharedList(wsId.split('@')[0]!)) return
    // Settings is the one destination that survives a restart: reopening on the
    // settings page (and its scroll, see settingsViewMemory) is where the user left off.
    // A split tab's second pane is saved whatever it shows: it is part of its host tab.
    if (sharesTabList) return syncTabs(wsId, true)
    const persistable = tabs.value.filter(isPersistedTab)
    // A window with only unsaved pages (the catalog, a search) comes back too, with a home tab.
    for (const key of extraWindowKeys.value) {
      if (persistable.some((t) => t.windowKey === key && !t.splitOf)) continue
      const id = activeIdIn(key)
      if (id) persistable.push({ id, title: t('stores.tabTitle.home'), route: '/', windowKey: key })
    }
    lsSet<PersistedTabList>(tabsListKey(wsId), {
      tabs: persistable.map(savedFormOf),
      activeTabId: persistable.some((t) => t.id === activeIdIn(''))
        ? activeIdIn('')
        : (persistable.find((t) => !t.windowKey && !t.splitOf)?.id ?? activeIdIn('')),
      activeByWindow: Object.fromEntries(extraWindowKeys.value.map((k) => [k, activeIdIn(k)])),
      nextId,
      // Only for tabs actually being saved — a stamp for a stripped singleton would
      // be dead weight that init() discards anyway.
      accessOrder: Object.fromEntries(
        persistable
          .map((t) => [t.id, accessOrder.value.get(t.id)] as const)
          .filter((e): e is readonly [string, number] => e[1] !== undefined),
      ),
    })
  }

  /** The tab as it is saved. */
  function savedFormOf(tab: Tab): Tab {
    const saved = withoutTransientFields(tab)
    if (import.meta.env.DEV) assertWatched(saved)
    return saved
  }

  // ── One tab list in all Word panes ────────────────────────────────────────
  // In tabs mode every pane has the same tabs, whatever they show, and each pane chooses which one is on its screen. In
  // single tab mode a pane is on its own: it saves its tab into the list and takes nothing from the others.

  /** The tabs as this pane last saved them: what differs now was changed here. Null until init. */
  let syncBase: Map<string, SavedTab> | null = null
  /** Every tab this pane had then, the unsaved ones too: one missing now was closed here. */
  let syncedIds = new Set<string>()
  /** Told with every save until it is read back from the list: another pane's save in the same moment may have missed it. */
  const closedHere = new Set<string>()
  const MAX_CLOSED_IDS = 1000
  let savedOwnView = ''
  /** Local files of tabs taken from another pane: served to this page once the tab is shown here. */
  const filesToRestore = new Set<string>()

  /** The workspace these tabs belong to: a switch names the next one before the page reloads into it. */
  let syncedWorkspaceId = ''

  function startTabSync(saved: PersistedTabList | null) {
    syncedWorkspaceId = useWorkspaceStore().storageId
    syncBase = new Map((saved?.tabs ?? []).map((tab) => [tab.id, toPlainTab(tab as Tab)]))
    syncedIds = new Set(tabs.value.map((tab) => tab.id))
  }
  const toPlainTab = (tab: Tab) => JSON.parse(JSON.stringify(savedFormOf(tab))) as SavedTab

  /** What this pane saves. A single tab on a page that is not kept (the catalog, a search) starts again on a home tab. */
  function tabsToSync(): SavedTab[] {
    const shownId = activeIdIn('')
    return tabs.value.map((tab) => toPlainTab(
      hasTabStrip() || tab.id !== shownId || isPersistedTab(tab) ? tab : { id: tab.id, title: t('stores.tabTitle.home'), route: '/' },
    ))
  }

  /**
   * Brings this pane's changes into the stored list and, in tabs mode, takes the others'. `ownChange` false: another pane
   * saved. Then only a difference in the tabs themselves is written: which tab is on screen differs from pane to pane, and
   * they would answer each other for ever.
   */
  function syncTabs(wsId: string, ownChange: boolean) {
    if (!syncBase || wsId !== syncedWorkspaceId) return
    // Another page deleted the workspace: its list must not come back.
    if (!useWorkspaceStore().existsInSharedList(wsId.split('@')[0]!)) return
    const stored = lsGet<PersistedTabList>(tabsListKey(wsId))
    const mine = tabsToSync()
    const present = new Set(tabs.value.map((tab) => tab.id))
    for (const id of syncedIds) if (!present.has(id)) closedHere.add(id)
    for (const id of stored?.closed ?? []) closedHere.delete(id)
    // In single tab mode the tab on screen is this pane's own, also when another pane closed the one it began as.
    const isOwnTab = (id: string) => !hasTabStrip() && id === activeIdIn('')
    const closed = [...new Set([...(stored?.closed ?? []), ...closedHere])].filter((id) => !isOwnTab(id))
    const merged = mergeTabLists(syncBase, mine, stored?.tabs as SavedTab[] | undefined ?? [], new Set(closed), IDENTITY_FIELDS)

    const closedToKeep = closed.slice(-MAX_CLOSED_IDS)
    const isChanged = JSON.stringify([merged, closedToKeep]) !== JSON.stringify([stored?.tabs ?? [], stored?.closed ?? []])
    // Which tab is on screen and the order of use: saved when they changed here, never because another pane's list was taken.
    const ownView = JSON.stringify([activeIdIn(''), [...accessOrder.value]])
    if (isChanged || (ownChange && ownView !== savedOwnView)) {
      const order = { ...stored?.accessOrder, ...Object.fromEntries(accessOrder.value) }
      const shownId = activeIdIn('')
      const isSaved = lsSet<PersistedTabList>(tabsListKey(wsId), {
        tabs: merged as unknown as Tab[],
        activeTabId: merged.some((tab) => tab.id === shownId) ? shownId : (merged.find((tab) => !tab.splitOf)?.id ?? shownId),
        nextId,
        closed: closedToKeep,
        accessOrder: Object.fromEntries(merged.filter((tab) => order[tab.id] !== undefined).map((tab) => [tab.id, order[tab.id]!])),
      })
      // Storage full: this pane's changes stay its own, for the next save.
      if (isSaved === false) return
      savedOwnView = ownView
      if (isChanged) announceSharedChange('tabs')
    }
    if (hasTabStrip()) adoptSharedTabs(merged)
    syncBase = new Map(tabsToSync().map((tab) => [tab.id, tab]))
    syncedIds = new Set(tabs.value.map((tab) => tab.id))
  }

  /** Edits or a save under way in the tab or its second pane: another pane neither closes it here nor moves it to another page. */
  function isHeldHere(tab: Tab): boolean {
    const hostId = tab.splitOf ?? tab.id
    const pane = splitPaneOf(hostId)
    return hasUnsavedEdits(hostId) || useBookViewStore().pendingSaves(pane ? [hostId, pane.id] : [hostId]).length > 0
  }

  /** Makes this pane's tabs the shared list. Which tab is on screen here stays, unless another pane closed it. */
  function adoptSharedTabs(shared: readonly SavedTab[]) {
    const shownId = activeIdIn('')
    const isOnScreen = (tab: Tab) => (tab.splitOf ?? tab.id) === shownId
    const own = new Map(tabs.value.map((tab) => [tab.id, tab]))
    const next = shared.map((saved) => {
      const tab = own.get(saved.id)
      if (tab) {
        if (!isHeldHere(tab)) takeSharedFields(tab, saved, isOnScreen(tab))
        return tab
      }
      filesToRestore.add(saved.id)
      const added = { ...saved } as unknown as Tab
      // Its first history entry, as for a tab restored at start: something to go back to.
      if (isHistoryWorthy(added)) pushLocation(added.id, locationFromTab(added, nextRecentStamp(), undefined))
      return added
    })
    const sharedIds = new Set(shared.map((saved) => saved.id))
    tabs.value.forEach((tab, at) => {
      if (sharedIds.has(tab.id)) return
      if (isHeldHere(tab)) next.splice(Math.min(at, next.length), 0, tab)
      else forgetTabClosedElsewhere(tab.id)
    })
    if (!next.some((tab) => !tab.splitOf)) next.push({ ...DEFAULT_TAB, id: newTabId() })
    if (next.length === tabs.value.length && next.every((tab, at) => tab.id === tabs.value[at]!.id)) return
    const wasAt = tabsIn('').findIndex((tab) => tab.id === shownId)
    tabs.value = next
    const left = tabsIn('')
    // Closed in another pane while it was on screen here: its neighbour, as when it is closed here.
    if (!left.some((tab) => tab.id === shownId))
      activeByWindow.value = { ...activeByWindow.value, '': left[Math.min(Math.max(wasAt, 0), left.length - 1)]!.id }
  }

  /** The pane that closed the tab deleted what is stored for it; here only this page's memory of it goes. */
  function forgetTabClosedElsewhere(id: string) {
    releasePdfCloseState(id)
    dropHistory(id)
    filesToRestore.delete(id)
    nextTick(() => dropUncheckedCommentaryForTab(id))
  }

  /**
   * Another pane's changes to a tab. On screen here with the same page, only its name and pin are taken: the place in the
   * text, the open folder and the like are this pane's own.
   */
  function takeSharedFields(tab: Tab, saved: SavedTab, onScreen: boolean) {
    const now = toPlainTab(tab)
    const isMoved = !showsSame(now, saved, IDENTITY_FIELDS)
    const fields: readonly (keyof Tab)[] = isMoved || !onScreen ? WATCHED_FIELDS : ['title', 'pinned']
    const changed = fields.filter((field) => JSON.stringify(now[field]) !== JSON.stringify(saved[field]))
    if (changed.length === 0) return
    if (isMoved) {
      leaveLocation(tab.id)
      useLocalFileStore().releaseTabFile(tab.id)
      for (const field of TRANSIENT_FIELDS) delete tab[field]
      tab.navNonce = nextNavNonce()
      filesToRestore.add(tab.id)
    }
    for (const field of changed) {
      if (saved[field] === undefined) delete tab[field]
      else Object.assign(tab, { [field]: saved[field] })
    }
    if (!isMoved) return
    if (isHistoryWorthy(tab)) pushLocation(tab.id, locationFromTab(tab, nextRecentStamp(), undefined))
    if (onScreen) restoreSharedFile(tab)
  }

  function restoreSharedFile(tab: Tab) {
    if (!filesToRestore.delete(tab.id) || tab.localFileVirtualUrl || tab.localFileConverting) return
    if ((tab.route === '/pdf-view' || tab.route === '/html-view') && (tab.localFilePath || tab.localFileHbBookId))
      void useLocalFileStore().restoreTab(tab.id, true)
  }

  /**
   * A file that could not be loaded in this pane: true when its tab is every pane's, so it stays as it is and the file is
   * asked for again the next time the tab is shown here.
   */
  function keepsTabForLater(tabId: string): boolean {
    if (!sharesTabList || !hasTabStrip()) return false
    filesToRestore.add(tabId)
    return true
  }

  if (sharesTabList) {
    watch(() => [activeIdIn(''), splitPaneOf(activeIdIn(''))?.id], (shown) => {
      for (const id of shown) {
        const tab = tabs.value.find((one) => one.id === id)
        if (tab) restoreSharedFile(tab)
      }
    })
    // Tabs turned on: panes that each went their own way in one tab come together. The page on screen here stays, in a tab of its own.
    watch(hasTabStrip, (on) => {
      if (!on || !syncBase || useWorkspaceStore().storageId !== syncedWorkspaceId) return
      const shown = tabs.value.find((tab) => tab.id === activeIdIn(''))
      const base = shown && syncBase.get(shown.id)
      const stored = shown && lsGet<PersistedTabList>(tabsListKey(useWorkspaceStore().storageId))?.tabs.find((tab) => tab.id === shown.id)
      const isTheirs = !!shown && !!base && (!stored
        || (!showsSame(stored as unknown as SavedTab, base, IDENTITY_FIELDS) && !showsSame(stored as unknown as SavedTab, toPlainTab(shown), IDENTITY_FIELDS)))
      if (isTheirs) {
        if (canDuplicateTab(shown.id)) duplicateTab(shown.id)
        else openTab({ title: shown.title, route: shown.route })
      }
      syncTabs(useWorkspaceStore().storageId, true)
    })
    onSharedChange('tabs', () => {
      if (!hasTabStrip()) return
      // A save still waiting here goes along (its own timer finds nothing left to change).
      syncTabs(useWorkspaceStore().storageId, false)
    }, (key) => key === tabsListKey(useWorkspaceStore().storageId))
  }

  // ── Recording where the reader has been ───────────────────────────────────

  /**
   * Reads the tab's live position so a location record can describe itself. Which
   * fields matter depends on the route, hence the per-route branches.
   */
  function capturePosition(tab: Tab): LocationPosition | undefined {
    if (tab.route === '/book-view' && tab.bookId !== undefined) {
      const saved = peekBookViewState(tab.id, tab.bookId)
      if (!saved) return undefined
      return {
        scrollIndex: saved.scrollIndex,
        scrollOffset: saved.scrollOffset,
      }
    }
    const tabState = peekTabViewState(tab.id)
    if (!tabState) return undefined
    // One saved place per tab, of the file it names: it may still be (or a late save makes it again) the file just left.
    const isOfThisFile = (savedFile: string | undefined) =>
      savedFile != null && isSavedForFile(savedFile, tab.localFilePath ?? null)
    if (tab.route === '/html-view') {
      return tabState.htmlViewScrollTop != null && isOfThisFile(tabState.htmlViewFile)
        ? { htmlViewScrollTop: tabState.htmlViewScrollTop }
        : undefined
    }
    if (tab.route === '/fast-doc-view') {
      return tabState.fastDocViewBlockIndex != null && isOfThisFile(tabState.fastDocViewFile)
        ? {
            documentBlock: tabState.fastDocViewBlockIndex,
            documentBlockOffset: tabState.fastDocViewBlockOffset,
            documentPagedAnchor: tabState.fastDocViewPagedAnchor,
          }
        : undefined
    }
    if (tab.route === '/search') {
      return tabState.searchScrollIndex != null
        ? {
            searchScrollIndex: tabState.searchScrollIndex,
            searchScrollOffset: tabState.searchScrollOffset,
          }
        : undefined
    }
    return undefined
  }

  /**
   * Records a visit to wherever the tab now is.
   *
   * The two collections take DIFFERENT rules, which is the whole point of them
   * being separate: history records nearly everything, because Back must work from
   * anywhere — including הגדרות, מילון and home — while recents keeps only real
   * documents, so its capped list is not crowded out by tool pages.
   *
   * Called ONLY when a tab's document identity changes — never on a scroll or a
   * title refresh. `tocPath` updates arrive on every scroll event, and a frame per
   * scroll would make Back useless.
   */
  function recordNavigation(tab: Tab) {
    const stamp = nextRecentStamp()
    // A search keeps ONE scroll position per tab, not per query, and at this point it
    // still holds the query being left. A new search's frame starts with none; a frame
    // that restores a position gets it from the page when the tab leaves it.
    const position = tab.route === '/search' ? undefined : capturePosition(tab)
    const location = locationFromTab(tab, stamp, position)

    if (isHistoryWorthy(tab)) pushLocation(tab.id, location)
    if (isRecentsWorthy(tab) && !isUnlistedSite(tab)) {
      recentLocations.value = recordVisit(recentLocations.value, location)
      addVisit(location)
    }
    trackFolderVisit(tab)
  }

  /**
   * Folds the tab's CURRENT position into the records that already describe it,
   * without creating a new entry. Called as a tab leaves a location, so Back and
   * the recents row both return to where the reader actually stopped.
   */
  function captureCurrentPosition(tabId: string) {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (!tab) return
    const position = capturePosition(tab)
    // The breadcrumb is worth recording even with no scroll position yet — it is what
    // gives the row its "בראשית · פרק יג" caption — so only bail when there is
    // nothing at all to fold in.
    if (!position && !tab.tocPath) return

    const patch: Partial<NavLocation> = { tocPath: tab.tocPath }
    if (position) patch.position = position

    // The history frame takes it whatever the route is — a tool page has nothing to
    // capture, so this is a no-op there rather than a special case.
    updateCurrentLocation(tabId, patch)

    if (!isRecentsWorthy(tab)) return
    const docKey = locationKey(tab)
    const idx = recentLocations.value.findIndex((l) => locationKey(l) === docKey)
    if (idx !== -1) {
      recentLocations.value[idx] = { ...recentLocations.value[idx]!, ...patch }
    }
  }

  // ── Back / Forward within a tab ───────────────────────────────────────────

  function canGoBack(tabId: string): boolean {
    return historyCanGoBack(tabId)
  }

  function canGoForward(tabId: string): boolean {
    return historyCanGoForward(tabId)
  }

  /**
   * Moves a tab back or forward through its own history. The position the tab is
   * leaving is folded into the frame it leaves, so returning lands where the reader
   * actually was — and the move itself records NO new frame, which is what stops
   * Back from being its own forward journey.
   */
  function goHistory(tabId: string, direction: -1 | 1) {
    moveThroughHistory(tabId, () => stepHistory(tabId, direction))
  }

  /** Jumps straight to a history entry — the back/forward hold-to-show list path. */
  function goHistoryToIndex(tabId: string, index: number) {
    moveThroughHistory(tabId, () => jumpHistory(tabId, index))
  }

  /**
   * Points a tab at a location WITHOUT recording a frame — the one primitive behind
   * every cursor move and every page close. Recording here would push the frame we
   * just stepped off (or deleted) back onto the stack, which is the whole thing
   * these callers exist to avoid.
   */
  function showLocationWithoutRecording(tab: Tab, location: NavLocation) {
    const patch = tabPatchForLocation(location)
    applyLocationPosition(patch, location)
    dropPlaceOfShownFile(tab, patch)
    rememberLeftPage(tab)
    dropDraftOfOtherSearch(tab, patch)
    // Same rule as applyTabPatch: the outgoing document's pending jump must not
    // survive into the location we step to. Without this, Back from a book opened
    // at a line (commentary header, word link) applied THAT book's line index to
    // the previous book whenever the frame had no captured scroll index.
    if (changesIdentity(tab, patch)) {
      for (const field of POSITION_FIELDS) delete tab[field]
    }
    dropPdfSourceBookIfLeaving(tab, patch)
    // A file location carries only its path: the served URL the tab holds belongs to the
    // document it is leaving. Kept, the view went on showing that document while the tab
    // (and so the saved session) named the target - a reload then opened the other file.
    // Re-serve it, as the address bar's file rows do.
    const isFileRoute = patch.route === '/pdf-view' || patch.route === '/html-view'
    const fileChanged =
      isFileRoute &&
      (tab.localFilePath !== patch.localFilePath || tab.localFileHbBookId !== patch.localFileHbBookId)
    if (fileChanged) {
      patch.localFileVirtualUrl = undefined
      patch.localFileHbPath = undefined
    }
    delete tab.userSpaceSearchBlank   // Back/Forward shows that frame's own search
    Object.assign(tab, patch)
    if (fileChanged) {
      void useLocalFileStore().restoreTab(tab.id, true)
    }
  }

  /** Sends a tab home without recording a frame — the "nothing left to show" fallback. */
  function showHomeWithoutRecording(tab: Tab) {
    rememberLeftPage(tab)
    Object.assign(tab, HOME_PATCH)
  }

  function moveThroughHistory(tabId: string, move: () => NavLocation | null) {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (!tab) return
    if (guardPdfLeave(tabId, () => moveThroughHistory(tabId, move))) return
    // The page still showing saves where the reader is NOW (see leaveLocation).
    leaveLocation(tabId)

    const target = move()
    if (!target) return

    showLocationWithoutRecording(tab, target)
    // Back and Forward are visits in Chrome's history too (history_tab_helper.cc DidFinishNavigation has no exception for them).
    if (isRecentsWorthy(tab) && !isUnlistedSite(tab)) addVisit(target)
  }

  /**
   * The position writers, wrapped so a save also folds the new position into the
   * records that describe where the tab is.
   *
   * Without this, a book being READ never updates its recents row: the row is
   * created when the tab arrives, and captureCurrentPosition only runs when the tab
   * navigates away or closes. Scroll saves land in `bookViewState` and nothing tells
   * recents, so the row keeps the position the reader had on arrival — usually none
   * at all. Wrapping the writer is the narrowest hook: every position save in the
   * app already goes through it.
   *
   * A save for a tab that has left the list is dropped. A closing tab's view unmounts
   * after the tab is gone — by then disposeClosedTab has captured that same position
   * and deleted the tab's state, so a write would only resurrect one orphan
   * `book:`/`tab:` record that nothing ever reads or deletes. The book view's own
   * unmount save already skips a closed tab (useBookViewLinesScroll, by isOpenTab);
   * this is the backstop for every other writer.
   */
  function isOpenTab(tabId: string): boolean {
    return tabs.value.some((t) => t.id === tabId)
  }

  function setBookViewStateTracked(tabId: string, bookId: number, state: Parameters<typeof setBookViewState>[2]) {
    if (!isOpenTab(tabId)) return Promise.resolve()
    const result = setBookViewState(tabId, bookId, state)
    captureCurrentPosition(tabId)
    return result
  }

  function setTabViewStateTracked(tabId: string, state: Parameters<typeof setTabViewState>[1]) {
    if (!isOpenTab(tabId)) return Promise.resolve()
    const result = setTabViewState(tabId, state)
    captureCurrentPosition(tabId)
    return result
  }

  /** Removes a location from the recents list. Touches no tab — they are decoupled. */
  function forgetLocation(id: string) {
    recentLocations.value = recentLocations.value.filter((l) => l.id !== id)
  }

  /** Documents deleted from the history leave recents too, as Chrome's address bar forgets them; a pinned one stays. */
  function forgetDeletedVisits(keys: ReadonlySet<string>) {
    recentLocations.value = recentLocations.value.filter((l) => l.pinned || !keys.has(l.route === '/web-view' && l.webUrl ? `web:${l.webUrl}` : locationKey(l)))
  }

  /** Pins / unpins a recents entry (home page card). */
  function toggleLocationPin(id: string) {
    const loc = recentLocations.value.find((l) => l.id === id)
    if (loc) recentLocations.value = togglePin(recentLocations.value, locationKey(loc))
  }

  /**
   * Stores what the book view learned once the book opened: its catalog path, and its
   * title when the entry was recorded without one (home card caption).
   */
  function recordBookDetails(bookId: number, title: string, categoryPath: string[]) {
    const idx = recentLocations.value.findIndex((l) => l.route === '/book-view' && l.bookId === bookId)
    if (idx === -1) return
    const loc = recentLocations.value[idx]!
    recentLocations.value[idx] = { ...loc, categoryPath, ...(loc.title ? {} : { title }) }
    patchLatestVisit(loc, (visit) => ({ categoryPath, title: visit.title || title }))
  }

  /** A better title for a recents entry (an HTML page's own <title>), without a new visit. */
  function renameLocation(tab: Tab, title: string) {
    patchLatestVisit(locationFromTab(tab, 0), () => ({ title }))
    const docKey = locationKey(tab)
    const idx = recentLocations.value.findIndex((l) => locationKey(l) === docKey)
    if (idx !== -1) recentLocations.value[idx] = { ...recentLocations.value[idx]!, title }
  }

  /** Library switch: drops entries pointing into the old library; files, HebrewBooks and sites stay. */
  function pruneLibraryLocations() {
    recentLocations.value = recentLocations.value.filter((l) => !isLibraryDependent(l))
  }

  /**
   * "Close current page" for environments without a native tab strip (VSTO, dev).
   *
   * Removes the current entry from the per-tab history stack and navigates back
   * to the previous entry. Also removes the page from recentLocations so it
   * disappears from the address-bar dropdown. If there is no previous entry
   * (the reader is at the very beginning of their history), navigates home instead.
   */
  function closeCurrentPage(tabId: string) {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (!tab) return
    if (guardPdfLeave(tabId, () => closeCurrentPage(tabId))) return

    // Remove from recentLocations before moving — captureCurrentPosition would
    // just update it, but we want it gone. A pinned entry stays: the pin is the
    // reader's own choice, made on the home page.
    const docKey = locationKey(tab)
    recentLocations.value = recentLocations.value.filter((l) => l.pinned || locationKey(l) !== docKey)

    // Remove from the per-tab history stack and step back.
    const target = popCurrentAndGoBack(tabId)
    forgetClosedPageState(tab)
    if (target) showLocationWithoutRecording(tab, target)
    // No history to go back to — the reader is at the very beginning.
    else showHomeWithoutRecording(tab)
  }

  /**
   * Drops the position state that described the page being closed. The page is gone
   * for good, so a pending jump or a search highlight belonging to it must not ride
   * along onto whatever the tab shows next. This is hygiene, not the fix for the
   * reopening book — that lives in popCurrentAndGoBack, which purges every frame for
   * the closed document, not just the one under the cursor.
   */
  function forgetClosedPageState(tab: Tab) {
    for (const field of POSITION_FIELDS) delete tab[field]
  }

  /**
   * "Close all pages" (Alt+X; without a native tab strip Ctrl+Shift+X too).
   *
   * Clears the entire per-tab history stack and all unpinned recentLocations, then
   * navigates home.
   */
  function closeAllPages(tabId: string) {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (!tab) return
    if (guardPdfLeave(tabId, () => closeAllPages(tabId))) return

    clearHistory(tabId)
    recentLocations.value = recentLocations.value.filter((l) => l.pinned)

    forgetClosedPageState(tab)
    showHomeWithoutRecording(tab)
    // A tab that showed home already keeps its page: this tells it to focus its search field (HomePage).
    tab.navNonce = nextNavNonce()
  }


  /**
   * Everything a closing tab must give up. Its final position is folded into the
   * recents entry FIRST — that is the last chance to read it, and it is what lets
   * the reader return to where they actually stopped — and only then is the per-tab
   * state destroyed. Recents itself is untouched: the location outlives the tab.
   */
  function disposeClosedTab(id: string) {
    // The tab's view is still mounted: have it save where the reader is NOW, so the
    // capture below folds the closing position into the recents row. The view's own
    // unmount save runs after the tab has left the list - too late for recents - and
    // skips itself for a closed tab (isOpenTab), so it neither repeats the last-read
    // put nor brings back the state deleted below.
    capturePositionsForTab(id)
    captureCurrentPosition(id)
    deleteAllStateForTab(id)
    dropHistory(id)
    // Settings keeps its view state (search query, scroll position) in module
    // variables rather than per-tab state (it is unique per pane, so there is only
    // ever one), which means deleteAllStateForTab cannot reach it. Read the route
    // BEFORE the tab is gone.
    if (tabs.value.find((t) => t.id === id)?.route === '/settings') clearSettingsViewState()
    // Deferred: closing a tab unmounts its book view, and that unmount may run one
    // last savePos() which reads the commentary check-trees. Dropping them inline
    // would make that final save write an empty filter over the last-read record,
    // so the reader's ticks would vanish on reopening the book.
    // nextTick, not queueMicrotask: the unmount happens in Vue's flush job, and a
    // bare microtask can be scheduled ahead of it when nothing has dirtied a
    // render dep yet. nextTick chains off the flush promise, so it always lands
    // after. The trees are keyed by tab id, and ids are never reused.
    nextTick(() => dropUncheckedCommentaryForTab(id))
  }

  // Only watch the fields that are actually persisted — avoids IDB writes on every
  // in-memory-only mutation (pdfVirtualUrl, pdfConverting, etc.)
  // Hand-listed on purpose (tracking every field would save on live handles like
  // localFileDownloadProgress), which makes it the one place that can silently drift
  // from what withoutTransientFields actually writes: the
  // three page search queries and catalogQuery were all missing here, so changing them
  // never woke the watcher and they were lost on exit. Any NEW persisted Tab field must
  // be added here too - the dev assertion in persistTabs shouts if one is forgotten.
  const _persistedSnapshot = computed(() =>
    tabs.value
      .filter((t) => sharesTabList || isPersistedTab(t))
      .map((t) => WATCHED_FIELDS.map((f) => t[f])),
  )
  // accessOrder is included so a recency change (which changes neither the snapshot
  // nor activeTabId) still persists the new recency.
  // Both writes are coalesced (trailing ~300ms, flushed on hide/unload): a scroll moves
  // the breadcrumb on every tick, and each move used to rewrite the whole tab list and
  // the whole recents list.
  const tabsWrite = useCoalescedWrite(persistTabs)
  // The tab mode too: what is saved for the shown tab depends on it (persistTabs).
  watch([_persistedSnapshot, activeByWindow, accessOrder, hasTabStrip], () => tabsWrite.schedule())

  // Locations are plain data, so the list persists whole. Deep watch: positions are
  // folded into existing entries in place by captureCurrentPosition.
  // The list is shared with the Word pane (another page on the same profile), which writes it
  // too: every save merges into what is stored (mergeRecentLocations) instead of replacing it,
  // and takes the merged list back, so a visit in either place lands on top in both.
  const recentsSignature = (list: RecentLocation[]) =>
    list.map((l) => `${locationKey(l)}|${l.lastVisitedAt}|${l.pinned ? 1 : 0}`).join('\n')
  // One page at a time: the list is read, merged and saved in steps.
  const syncRecents = (write: boolean) => withSharedLock('recents', () => syncRecentsLocked(write))
  async function syncRecentsLocked(write: boolean): Promise<void> {
    // The workspace's id, not this window's: every window and the Word pane share one list.
    const wsId = useWorkspaceStore().loadedId
    if (useWorkspaceStore().isLoadedDeleted()) return
    const before = recentLocations.value
    const stored = await loadRecentLocations(wsId)
    const merged = mergeRecentLocations(before, stored, recentSyncBaseMap)
    if (write) {
      await saveRecentLocations(wsId, merged)
      // Only a real difference: the save that follows taking another page's list must not answer it back.
      if (recentsSignature(merged) !== recentsSignature(stored)) announceSharedChange('recents')
    }
    // The base is what this page holds from now on: the merged list when it takes it, else
    // its own (then the stored list already has this page's changes, and the next merge adds
    // only what this page does after this point).
    const take = recentLocations.value === before
      && recentsSignature(merged) !== recentsSignature(before)
    recentSyncBaseMap = recentSyncBase(take ? merged : before)
    // A change made meanwhile is left alone: its own save merges again.
    if (!take) return
    recentLocations.value = merged
    recentStampTick = Math.max(recentStampTick, merged.reduce((max, l) => Math.max(max, l.recentStamp ?? 0), 0))
  }
  // The put's promise is handed back so a host flush can wait for it to land.
  const recentsWrite = useCoalescedWrite(() => syncRecents(true))
  watch(
    recentLocations,
    () => recentsWrite.schedule(),
    { deep: true },
  )

  // Another page's visits are picked up when it says so (its own pending save merges them).
  async function reloadSharedRecents(): Promise<void> {
    const flushed = recentsWrite.flush()
    if (flushed) await flushed
    else await syncRecents(false)
  }
  onSharedChange('recents', reloadSharedRecents)

  const activeTab = computed(
    (): Tab => tabs.value.find((t) => t.id === activeTabId.value) ?? tabs.value[0]!,
  )

  // ── Access order (MRU) ────────────────────────────────────────────────────
  // The `tabs` array stays in stable strip order (see switchTab) — sequential
  // navigation depends on it. Recency is tracked separately (accessOrder, declared
  // at the top), as a monotonic stamp per tab id, so views that want a
  // most-recently-used order (the address bar dropdown) can sort by it without
  // touching the real tab order. Persisted with the tab list, so the order
  // survives a restart; tabs never visited fall back to strip order.

  function markAccessed(id: string) {
    accessOrder.value.set(id, ++accessTick)
    // Reassign so the ref's own dependents (mruTabs) re-evaluate — Map
    // mutation alone isn't tracked by Vue's reactivity for a plain ref.
    accessOrder.value = new Map(accessOrder.value)
    // Deliberately does NOT touch recents: switching to an already-open tab is not
    // a visit to a new location, and bumping it would reorder the address-bar list
    // every time the user changed tabs.
  }

  /** The tabs ordered most-recently-active first. Unvisited tabs keep their strip order behind the visited ones. */
  function mruTabs(): Tab[] {
    const order = accessOrder.value
    return reachableTabs()
      .filter((t) => !t.splitOf)
      .map((t, i) => ({ t, i }))
      .sort((a, b) => {
        const sa = order.get(a.t.id)
        const sb = order.get(b.t.id)
        if (sa !== undefined && sb !== undefined) return sb - sa
        if (sa !== undefined) return -1
        if (sb !== undefined) return 1
        return a.i - b.i
      })
      .map(({ t }) => t)
  }

  // Stamp whichever tab the window switches to. Deliberately NOT immediate: these
  // watchers are created during store setup, before init() runs, so an immediate
  // call would stamp the placeholder default tab and persist it before the saved
  // list is even read. The restored active tab already carries the highest saved
  // stamp, so it starts on top without a re-stamp.
  watch(activeTabId, (id) => id && markAccessed(id))

  // ── Recents helpers ───────────────────────────────────────────────────────

  /**
   * Only a site on the websites list is a place worth returning to; an address that is
   * not allowed only shows the "not allowed" message. (While the list is still loading -
   * a tab restored at startup - the visit is kept.)
   */
  function isUnlistedSite(tab: Tab): boolean {
    return tab.route === '/web-view' && !!tab.webUrl && websitesRef.value.length > 0 && !websiteForUrl(tab.webUrl)
  }

  /**
   * Folder popularity (home page folder cards) counts only folders the user actually
   * browsed to. A HebrewBooks download lands in our own cache directory, which the user
   * never chose and could not usefully reopen, so those are left out.
   */
  function trackFolderVisit(tab: Tab) {
    if (tab.localFileConverting || !tab.localFilePath || tab.localFileHbBookId) return
    const folder = parentFolder(tab.localFilePath)
    if (folder) useFrequentFoldersStore().trackFolderVisit(folder)
  }

  // ── Tab lifecycle ─────────────────────────────────────────────────────────

  /**
   * Opens a tab and focuses it.
   *
   * Single tab mode (Word's pane, dev browser) paints no tab list, so a second tab
   * would be a document with no way back to it. The desktop app's full screen hides
   * the strip too, so it behaves the same.
   * There, this navigates the current tab instead of adding one. The
   * nonce mirrors openBookTarget's in-place path — AppPageView keys on tabId:bookId,
   * so re-opening the same book would otherwise not remount.
   *
   * This is the single funnel for new tabs, so gating here also covers the paths that
   * do not go through a click: host push events (local files, host search) and session
   * restore both land in one tab as a result.
   */
  function openTab(partial: Omit<Tab, 'id'>) {
    if (!showsTabStrip(partial.windowKey ?? focusedWindow.value)) {
      // In a split tab: the pane the reader is in, not always the first one.
      const target = tabs.value.find((t) => t.id === keyTabOf(activeTabId.value)) ?? activeTab.value
      applyTabPatch(target, { ...partial, navNonce: nextNavNonce() })
      return target
    }

    const tab: Tab = { id: newTabId(), ...partial }
    // A new tab opens in the window the reader is working in, unless the caller named one.
    if (!('windowKey' in partial) && focusedWindow.value !== '') tab.windowKey = focusedWindow.value
    if (tab.windowKey === '') delete tab.windowKey
    tabs.value.push(tab)
    activeTabId.value = tab.id
    recordNavigation(tab)
    return tab
  }

  /**
   * Folds a location's saved position into the patch that navigates to it. Each
   * route carries its position in its own unit, so each gets its own translation:
   *
   *  - book view: `scrollIndex` is a line index, the same unit openTocLineIndex
   *    takes, so the tab lands where the reader stopped. BookView reads its target
   *    once at setup and AppPageView keys on tabId:bookId, so a same-book jump needs
   *    the nonce to force a remount.
   *  - search: `searchScroll*` index into the RESULTS list. The FTS page keys on
   *    tabId alone and so does NOT remount for /search → /search; it watches
   *    `searchRestore` instead. The nonce here is what makes returning to the SAME
   *    row twice register as two navigations rather than an unchanged object.
   *  - a file (document, HTML / TXT): the place itself, taken by its page as it opens. No
   *    nonce: a row of the file already shown leaves the reader where they are
   *    (dropPlaceOfShownFile).
   */
  function applyLocationPosition(patch: Partial<Omit<Tab, 'id'>>, location: NavLocation) {
    const index = location.position?.scrollIndex
    if (index != null) {
      patch.openTocLineIndex = index
      // The exact place, not just the line: the pixels into it travel too.
      patch.openTocLineOffsetPx = location.position?.scrollOffset ?? 0
      patch.navNonce = nextNavNonce()
    }
    const searchIndex = location.position?.searchScrollIndex
    if (location.route === '/search' && searchIndex != null) {
      patch.searchRestore = {
        index: searchIndex,
        offset: location.position?.searchScrollOffset ?? 0,
        nonce: nextNavNonce(),
      }
    }
    const position = location.position
    if (position && ((location.route === '/fast-doc-view' && position.documentBlock != null) ||
        (location.route === '/html-view' && position.htmlViewScrollTop != null))) {
      patch.openFilePlace = position
    }
  }

  /** The tab shows this very file already: its page does not open again, so nothing would take the place. */
  function dropPlaceOfShownFile(tab: Tab, patch: Partial<Omit<Tab, 'id'>>) {
    if (patch.openFilePlace && !changesIdentity(tab, patch)) delete patch.openFilePlace
  }

  /**
   * The patch that navigates a tab to a recents location, including the position it
   * was left at. Callers apply it with updateActiveTab (navigate in place, the
   * address-bar default) or openTab (Ctrl-click, a new tab) — the choice belongs to
   * the caller, exactly as a browser link does.
   */
  function locationPatch(locationId: string): Partial<Omit<Tab, 'id'>> | undefined {
    const location = recentLocations.value.find((l) => l.id === locationId)
    if (!location) return undefined
    const patch = tabPatchForLocation(location)
    applyLocationPosition(patch, location)
    // The caller applies this patch at once: a recent search page comes back with its last
    // search, like Back (applyTabPatch must not treat the route change as a fresh visit).
    restoringLocation = true
    queueMicrotask(() => { restoringLocation = false })
    return patch
  }

  function switchTab(id: string) {
    // Keep the array in stable tab-strip order — do NOT reorder on switch.
    // Sequential navigation (Ctrl+Tab, swipe) cycles by index, which only works
    // if a tab keeps its position; MRU reordering made "next" oscillate between
    // the two most-recent tabs instead of advancing through the list.
    if (tabs.value.some((t) => t.id === id)) activeTabId.value = id
  }

  function closeAllTabs(windowKey = focusedWindow.value) {
    // The tabs of one window (by default the one the reader is working in); other windows keep theirs.
    const closing = tabsIn(windowKey)
    // Their second panes go too (reconcileSplitPanes): their unsaved PDF edits ask with them.
    const panes = closing.map((t) => splitPaneOf(t.id)).filter((p): p is Tab => !!p)
    if (guardPdfClose([...closing, ...panes], () => closeAllTabs(windowKey), { asksAgain: true })) return
    // One step for "Reopen closed tab", as in a browser. Read before any tab's state is dropped.
    asOneClosedStep(() => { for (const tab of closing) rememberClosedTab(tab) })
    for (const pane of panes) releasePdfCloseState(pane.id)
    for (const tab of closing) {
      releasePdfCloseState(tab.id)
      disposeClosedTab(tab.id)
    }
    const home: Tab = { id: newTabId(), title: t('stores.tabTitle.home'), route: '/' }
    if (windowKey !== '') home.windowKey = windowKey
    tabs.value = [...tabs.value.filter((t) => !closing.includes(t)), home]
    activeTabId.value = home.id
    // Deferred for the same reason as the drop in disposeClosedTab: the closing
    // views have not unmounted yet, and a final savePos() may still need to read
    // the check-trees. Snapshot the live ids now — by the time this runs the tab
    // list may have moved on.
    const liveIds = tabs.value.map((t) => t.id)
    nextTick(() => pruneUncheckedCommentary(liveIds))
  }

  // ── PDF unsaved-edits close guard ──────────────────────────────────────────
  // Tabs whose close was explicitly confirmed in the dialog. Consulted (and
  // consumed) by guardPdfClose so the re-run after confirmation passes through.
  const approvedPdfClose = new Set<string>()

  /**
   * Returns true when the close must WAIT for user confirmation — the caller
   * bails out, and `retry` re-runs it with the tabs pre-approved if the user
   * confirms. Synchronous by design: every close path (UI buttons, Ctrl+W, the
   * native chrome-tabs mirror, close-all) stays a plain function call, and the
   * guard lives here at the single chokepoint they all funnel through.
   *
   * The dirty check asks the tab's live PDF viewer (its registered bridge); a tab
   * whose page is not mounted has nothing unsaved.
   *
   * After "Save", what is unsaved still (a letter typed meanwhile, a save that failed) keeps the tabs open, with no second question (editorGroupView.ts
   * doHandleCloseConfirmation: `return editor.isDirty()`). `asksAgain`: Close All alone asks about those (editorActions.ts AbstractCloseAllAction, "Finally close all editors").
   * `staysTill`: one of several closed together (`closing`), asked before any closes: "Don't save" takes it back to the file, it stays till all are answered; `stays`: it is not closed; `gaveUp`: the files whose edits could not be taken back.
   */
  function guardPdfClose(candidates: Tab[], retry: () => void, { leavingOnly = false, asksAgain = false, staysTill }: { leavingOnly?: boolean; asksAgain?: boolean; staysTill?: { closing: string[]; stays: () => void; gaveUp: (files: UnsavedFile[]) => void } } = {}): boolean {
    const bookViewStore = useBookViewStore()
    const closing = staysTill?.closing ?? candidates.map((t) => t.id)
    // a replace runs in one of the pages, also when the tab is only left: its page unmounts
    if (bookViewStore.afterReplaces(candidates.map((t) => t.id), retry, staysTill?.stays)) return true
    // A .docx's edits stay held while the tab shows something else: only closing the tab asks about them.
    const documentsOf = (t: Tab) => leavingOnly ? [] : bookViewStore.unsavedDocuments(t.id, closing)
    const isDirty = (t: Tab) => bookViewStore.hasUnsavedPdfChanges(t.id) || documentsOf(t).length > 0
    const dirty = candidates.filter((t) => !approvedPdfClose.has(t.id) && isDirty(t))
    if (dirty.length === 0) return false
    // the question about them is up already: its answer is this close's too, which then goes on (editorGroupView.ts mapEditorToPendingConfirmation).
    // Not when that one asks only about leaving a PDF and this one closes a .docx held behind it as well.
    const rounds = dirty.map((t) => askedAbout.get(t.id))
    if (rounds.every((round, i) => round && !(round.leavingOnly && documentsOf(dirty[i]!).length > 0))) {
      rounds.at(-1)!.joined.push({ goOn: retry, stays: staysTill?.stays })
      return true
    }
    // One file in several of the tabs is named (and saved) once; the answer still holds for each of them.
    const named = new Set<string>()
    const files = dirty.flatMap((t) => [...bookViewStore.unsavedPdf(t.id), ...documentsOf(t).filter(({ key }) => !named.has(key) && named.add(key))])
    const round = { leavingOnly, joined: [] as Joined[] }
    for (const t of dirty) askedAbout.set(t.id, round)
    const answered = () => { for (const t of dirty) if (askedAbout.get(t.id) === round) askedAbout.delete(t.id) }
    const goOn = () => { for (const one of [retry, ...round.joined.map((joined) => joined.goOn)]) one() }
    const stay = () => { answered(); for (const one of [staysTill, ...round.joined]) one?.stays?.() }
    const closeIfSaved = () => { if (asksAgain || !dirty.some(isDirty)) { answered(); goOn() } else stay() }
    bookViewStore.requestPdfCloseConfirm(
      files,
      {
        proceed: () => {
          if (staysTill) {
            void bookViewStore.noteAnswered((async () => {
              const failed: UnsavedFile[] = []
              for (const file of files) await file.revert().catch((error) => { failed.push(file); console.error('[tabs] taking the unsaved edits back failed', file.title, error) })
              if (failed.length === 0) return closeIfSaved()
              staysTill.gaveUp(failed)
              answered()
              goOn()
            })())
            return
          }
          answered()
          for (const t of dirty) approvedPdfClose.add(t.id)
          try {
            goOn()
          } finally {
            // The re-run is synchronous; anything still approved afterwards was
            // NOT closed by it (e.g. the tab moved panes while the dialog was
            // up and the recomputed close set no longer includes it). A stale
            // approval would let a later dirty close of that tab skip the
            // prompt entirely — release the whole round.
            for (const t of dirty) approvedPdfClose.delete(t.id)
          }
        },
        saved: closeIfSaved,
        cancelled: stay,
      },
    )
    return true
  }
  /** The tabs a question about their unsaved edits is up for, and the closes that wait for its answer besides the one that asked. */
  interface Joined { goOn: () => void; stays?: () => void }
  const askedAbout = new Map<string, { leavingOnly: boolean; joined: Joined[] }>()

  /** The tabs whose close waits for a running save. */
  const waitingToClose = new Set<string>()
  /**
   * True when the close of one tab (with its second pane) waits for its files' running saves: `retry` closes it once they are over, and asks only
   * if something is unsaved still (a failed save, a letter typed meanwhile). VS Code's editorGroupView.ts handleCloseConfirmation: a single
   * editor's joinPendingSave is awaited, with no limit of time, before the question, and nothing more is done when the editor left the group meanwhile
   * (here: the tab closed, moved to another window, or shows something else).
   * Closing several at once asks without waiting, as there (closeEditors). Nothing shows the wait; a second close meanwhile joins this one.
   */
  function waitsForSave(closing: Tab[], retry: () => void): boolean {
    const ids = closing.map((t) => t.id), id = ids[0]!
    if (waitingToClose.has(id)) return true
    if (ids.some((id) => approvedPdfClose.has(id))) return false      // answered already
    const saves = useBookViewStore().pendingSaves(ids)
    if (saves.length === 0) return false
    const shown = (tab: Tab | undefined) => tab && JSON.stringify([tab.windowKey, tab.route, tab.localFilePath, tab.bookId])
    const wasShown = shown(closing[0])
    waitingToClose.add(id)
    void Promise.all(saves)
      .finally(() => waitingToClose.delete(id))
      .then(() => { if (shown(tabs.value.find((t) => t.id === id)) === wasShown) retry() })
      .catch((error) => console.error('[tabs] the tab stays open', error))
    return true
  }

  /** The same guard for a tab that stays open but leaves its PDF (navigate, Back). */
  function guardPdfLeave(tabId: string, retry: () => void): boolean {
    const tab = tabs.value.find((t) => t.id === tabId)
    return !!tab && guardPdfClose([tab], retry, { leavingOnly: true })
  }

  /** The same for a tab whose whole page goes, its second pane's with it (another tab shown, the tab moved to another window). */
  function guardPageGone(tabId: string, retry: () => void): boolean {
    return guardPdfClose(tabs.value.filter((t) => t.id === tabId || t.splitOf === tabId), retry, { leavingOnly: true })
  }

  /** Post-close cleanup shared by every close path. */
  function releasePdfCloseState(id: string) {
    useBookViewStore().releaseDocumentGuards(id, approvedPdfClose.has(id))
    approvedPdfClose.delete(id)
  }

  /**
   * `withWindow`: the tab closes because its window was closed (closeWindow), not on its own.
   * `byReader`: the reader closed it (strip, menu, Ctrl+W): "Reopen closed tab" can bring it back.
   * `hasWaited`: not to wait for a running save (waited already, or one of several closed together).
   */
  function closeTab(id: string, withWindow = false, byReader = false, hasWaited = withWindow) {
    const idx = tabs.value.findIndex((t) => t.id === id)
    if (idx === -1) return
    const tab = tabs.value[idx]!
    // Its second pane closes with it (reconcileSplitPanes), so its unsaved PDF edits ask too.
    const pane = splitPaneOf(id)
    const closing = pane ? [tab, pane] : [tab]
    // (before the save, which waits behind it)
    if (useBookViewStore().afterReplaces(closing.map((t) => t.id), () => closeTab(id, withWindow, byReader, hasWaited))) return
    if (!hasWaited && waitsForSave(closing, () => closeTab(id, withWindow, byReader, true))) return
    if (guardPdfClose(closing, () => closeTab(id, withWindow, byReader, true))) return
    if (pane) releasePdfCloseState(pane.id)
    releasePdfCloseState(id)
    // Read the tab's place before its per-tab state is dropped.
    if (byReader) rememberClosedTab(tab)
    disposeClosedTab(id)
    // The next active tab is the closed tab's neighbour in its own window.
    const windowKey = tab.windowKey ?? ''
    // The app's last tab, closed on its own: its window stays and shows a home tab (closing
    // the window is what quits the app). One change of the list, so the window never empties.
    if (!withWindow && windowKey !== '' && tabs.value.filter((t) => !t.splitOf).length === 1) {
      const home: Tab = { id: newTabId(), title: t('stores.tabTitle.home'), route: '/', windowKey }
      if (pane) disposeClosedTab(pane.id)
      tabs.value = [home]
      activeByWindow.value = { ...activeByWindow.value, [windowKey]: home.id }
      return
    }
    const visIdx = tabsIn(windowKey).indexOf(tab)
    tabs.value.splice(idx, 1)
    leaveWindowIfEmpty(windowKey, id, visIdx)
  }

  /**
   * True when a patch mentions WHICH DOCUMENT the tab shows, as opposed to updating
   * the tab in place. This is the line between a navigation and a state sync, and
   * everything hangs off it: `tocPath` arrives on every scroll event and `title` on
   * every rename, so treating those as navigations would push a history frame per
   * scroll and make Back useless. Empty strings and undefined are "not mentioned" —
   * a blank path or query names no document.
   */
  function isNavigationPatch(patch: Partial<Omit<Tab, 'id'>>): boolean {
    return IDENTITY_FIELDS.some((field) => statesIdentity(patch, field))
  }

  function statesIdentity(patch: Partial<Omit<Tab, 'id'>>, field: (typeof IDENTITY_FIELDS)[number]) {
    const value = patch[field]
    return value !== undefined && value !== ''
  }

  /**
   * True when the patch moves the tab to a DIFFERENT document — the test that decides
   * whether position state carries over.
   *
   * Distinct from isNavigationPatch, which asks only whether identity was mentioned.
   * Re-stating the same book id (a title refresh, a re-open of the tab's current book)
   * is a navigation worth recording but not a change of document, and clearing position
   * there would throw away the reader's place for no reason.
   */
  function changesIdentity(tab: Tab, patch: Partial<Omit<Tab, 'id'>>): boolean {
    return IDENTITY_FIELDS.some(
      (field) => statesIdentity(patch, field) && patch[field] !== tab[field],
    )
  }

  /**
   * A scanned edition's text book belongs to that one PDF: dropped when the tab leaves the PDF view or
   * replaces the document it shows (unless the patch names a source book itself). A placeholder getting its
   * first document (a HebrewBooks download stamping its book id) is not a replacement. Back/Forward does
   * not bring it back.
   */
  function dropPdfSourceBookIfLeaving(tab: Tab, patch: Partial<Omit<Tab, 'id'>>) {
    if (patch.pdfSourceBookId !== undefined || tab.pdfSourceBookId === undefined) return
    const leavesPdf = patch.route !== undefined && patch.route !== '/pdf-view'
    const replacesDocument = IDENTITY_FIELDS.some(
      (field) => statesIdentity(patch, field) && tab[field] !== undefined && patch[field] !== tab[field],
    )
    if (leavesPdf || replacesDocument) {
      delete tab.pdfSourceBookId
      delete tab.pdfSourceLineIndex
    }
  }

  /**
   * Applies a patch to a tab and, when it is a real navigation, records it: the
   * position the tab is LEAVING is folded into the records that describe the old
   * location first, then the new location is pushed onto that tab's history and
   * into recents.
   */
  /**
   * The tab is about to leave its location: its page saves where the reader is NOW,
   * then that position is folded into the records describing the location. A page that
   * stays mounted across the navigation (a search tab running a new search, the FTS page
   * keyed by tab alone) has saved nothing since it last hid, so without the save the
   * history entry would keep a stale position — or none, and Back would land at the top.
   */
  function leaveLocation(tabId: string) {
    capturePositionsForTab(tabId)
    captureCurrentPosition(tabId)
  }

  /** Tabs that just entered a search page by a fresh navigation: the page starts blank (consumed once, at its setup). */
  const freshSearchTabs = new Set<string>()
  let restoringLocation = false
  function consumeFreshSearch(tabId: string): boolean {
    return freshSearchTabs.delete(tabId)
  }

  /** The tab is about to show something else: keep what its search or notebooks page showed. */
  function rememberLeftPage(tab: Tab) {
    if (tab.route === '/search') tab.lastSearchQuery = tab.searchQuery
    else if (tab.route === '/notebooks')
      tab.lastNotebook = tab.bookId === undefined ? undefined : { bookId: tab.bookId, title: tab.title }
  }

  /** Unsearched text belongs to the search it was typed over: arriving at another search drops it. */
  function dropDraftOfOtherSearch(tab: Tab, patch: Partial<Omit<Tab, 'id'>>) {
    if (patch.route === '/search' && tab.route !== '/search' && patch.searchQuery !== tab.lastSearchQuery) delete tab.searchDraft
  }

  /**
   * Word and dev: every page opens in the one tab, so a nav button returns to a page as a tab switch
   * does elsewhere - as it was left. The pages restore the rest from the tab's saved fields.
   */
  function returnToLeftPage(tab: Tab, patch: Partial<Omit<Tab, 'id'>>): Partial<Omit<Tab, 'id'>> {
    delete tab.userSpaceSearchBlank
    if (patch.route === '/search' && !patch.searchQuery) return { ...patch, searchQuery: tab.lastSearchQuery }
    if (patch.route === '/notebooks' && patch.bookId === undefined && tab.lastNotebook) return { ...patch, ...tab.lastNotebook }
    return patch
  }

  function applyTabPatch(tab: Tab, patch: Partial<Omit<Tab, 'id'>>) {
    const remounts = (patch.route !== undefined && patch.route !== tab.route) || patch.navNonce !== undefined || changesIdentity(tab, patch)
    const isRestoring = restoringLocation
    if (remounts && useBookViewStore().afterReplaces([tab.id], () => {
      const now = tabs.value.find((t) => t.id === tab.id)      // (closed meanwhile, or moved to another window: another object)
      if (!now) return
      restoringLocation = isRestoring
      try { applyTabPatch(now, patch) } finally { restoringLocation = false }
    })) return
    // A PDF tab moving to another document or page type, or showing its file anew (AppPageView.vue pageKey): its unsaved edits ask first.
    if (remounts && tab.route === '/pdf-view' && guardPdfLeave(tab.id, () => applyTabPatch(tab, patch))) return
    const navigating = isNavigationPatch(patch)
    if (navigating) leaveLocation(tab.id)
    const changesPage = patch.route !== undefined && patch.route !== tab.route
    if (changesPage) {
      rememberLeftPage(tab)
      if (opensPagesInPlace() && !restoringLocation) patch = returnToLeftPage(tab, patch)
      dropDraftOfOtherSearch(tab, patch)
    }

    dropPlaceOfShownFile(tab, patch)
    // Identity changed, so the outgoing document's position state is stale by
    // definition (see IDENTITY_FIELDS / POSITION_FIELDS). Clear it before the merge
    // rather than asking every caller to — a merge preserves what a patch omits, and
    // a caller that omits a field is saying nothing about it, not asking to keep it.
    // Fields the patch DOES set survive: they are written by the Object.assign below.
    if (changesIdentity(tab, patch)) {
      for (const field of POSITION_FIELDS) delete tab[field]
    }
    dropPdfSourceBookIfLeaving(tab, patch)

    // Entering a search page by a fresh navigation (nav menu, home tile, address bar) shows it
    // blank; Back/Forward and tab switches never come through here, so they restore the last search.
    // Not where pages open in place (returnToLeftPage).
    if (!opensPagesInPlace() && !restoringLocation && patch.route !== undefined && patch.route !== tab.route && !patch.searchQuery
        && (patch.route === '/search' || patch.route === '/user-space-search' || patch.route === '/hebrewbooks-search')) {
      freshSearchTabs.add(tab.id)
      // The old query would keep the page out of its blank (options card) state.
      delete tab.searchQuery
      delete tab.searchDraft
      if (patch.route === '/user-space-search' || patch.route === '/hebrewbooks-search') tab.userSpaceSearchBlank = true
    } else if (restoringLocation && (patch.route === '/user-space-search' || patch.route === '/hebrewbooks-search')) {
      delete tab.userSpaceSearchBlank
    }

    // Entering a catalogue page by a fresh navigation (nav button, home tile) opens it at the top;
    // Back/Forward and tab switches never come through here, so they keep the saved folder.
    // Another file or page: the panels belonged to the one before.
    if ((patch.route !== undefined && patch.route !== tab.route) || (patch.localFilePath !== undefined && patch.localFilePath !== tab.localFilePath)) {
      delete tab.documentCommentaryPanels
    }
    if (changesPage && !opensPagesInPlace()) {
      if (patch.route === '/books') delete tab.catalogBrowseCategoryId
      if (patch.route === '/notebooks') delete tab.notebooksBrowseCategoryId
      if (patch.route === '/user-space') {
        delete tab.userSpaceBrowsePath
        delete tab.userSpaceRootKeys
        // A new object: a duplicated or closed tab's copy shares this one.
        if (tab.boxTexts) tab.boxTexts = { ...tab.boxTexts, 'user-space': '' }
      }
    }
    // A folder to open the catalog at: the query left in the catalog's box would cover it.
    if (patch.catalogCategoryId !== undefined) delete tab.booksSearchQuery
    // The notebooks page shows a notebook when the tab has a bookId: arriving without one (nav button, home tile, the
    // notebook's back button - also from a notebook on the same route) opens the notebooks' catalog.
    if (patch.route === '/notebooks' && patch.bookId === undefined) delete tab.bookId

    Object.assign(tab, patch)

    // Stable order — see switchTab: navigating in place must not move the tab.
    if (navigating) {
      recordNavigation(tab)
    } else if (patch.tocPath !== undefined) {
      // Not a navigation, so it records no frame — but the breadcrumb is what gives
      // a row its "בראשית · פרק יג" caption, so fold it into the records the tab is
      // already described by. Cheap: an in-place field update on one entry.
      captureCurrentPosition(tab.id)
    }
  }

  function updateActiveTab(patch: Partial<Omit<Tab, 'id'>>) {
    const tab = tabs.value.find((t) => t.id === activeTabId.value)
    if (tab) applyTabPatch(tab, patch)
  }

  // Tabs a page is drawn on outside the tab list (the rail's side panel, navSidePanelTabs): what the
  // page saves on its tab by id reaches them, and nothing else here ever sees them.
  const standInTabs = new Map<string, Tab>()
  function addStandInTab(tab: Tab) {
    standInTabs.set(tab.id, tab)
  }
  function removeStandInTab(tabId: string) {
    standInTabs.delete(tabId)
  }
  /** The tab a page is drawn on: an open tab or a side panel stand-in; undefined once closed. */
  function tabOrStandIn(tabId: string): Tab | undefined {
    return tabs.value.find((t) => t.id === tabId) ?? standInTabs.get(tabId)
  }

  function updateTab(tabId: string, patch: Partial<Omit<Tab, 'id'>>) {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (tab) applyTabPatch(tab, patch)
    else if (standInTabs.has(tabId)) Object.assign(standInTabs.get(tabId)!, patch)
  }

  /**
   * Applies a patch WITHOUT recording history or recents. For patches that
   * COMPLETE a navigation the tab already recorded — a restore result arriving
   * with the served URL and route — where applyTabPatch would see the route key
   * and push a second frame at the same location, making Back need two presses.
   *
   * Bypassing applyTabPatch also bypasses its position-clearing: right, for the
   * same reason. The document is not changing — the patch finishes opening the one
   * the tab already points at — so its position state (a session-restored tocPath,
   * a pending open-at line) must survive.
   */
  function updateTabWithoutHistory(tabId: string, patch: Partial<Omit<Tab, 'id'>>) {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (tab) Object.assign(tab, patch)
  }

  /**
   * A placeholder tab learns which file it shows (a download's book id, the downloaded file's path): the tab's
   * CURRENT history frame and its recents row take the file too, with no new frame. So Back from the placeholder's
   * navigation is one step, and Forward / the recents row reopen the file, not an empty page. `inRecents` false:
   * the file is not known yet (a download's name only), so no recents row that could not reopen it.
   */
  function stampPlaceholderFile(tabId: string, patch: Partial<Omit<Tab, 'id'>>, inRecents = true) {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (!tab) return
    Object.assign(tab, patch)
    const location = locationFromTab(tab, nextRecentStamp(), capturePosition(tab))
    updateCurrentLocation(tabId, location)
    if (inRecents && isRecentsWorthy(tab) && !isUnlistedSite(tab)) {
      recentLocations.value = recordVisit(recentLocations.value, location)
      addVisit(location)
    }
  }

  /**
   * The book a tab shows turned out to be a file: the tab goes on as that file's tab, in the SAME history frame (Back
   * leaves it in one step, never returning to the book that would send it here again), and its recents row takes the
   * book's place, with the pin and score when the file has no row of its own yet.
   */
  function turnBookIntoFile(tabId: string, file: Omit<Tab, 'id'>) {
    const tab = tabs.value.find((t) => t.id === tabId)
    if (!tab) return
    const { bookId } = tab
    for (const field of POSITION_FIELDS) delete tab[field]
    delete tab.bookId
    Object.assign(tab, file)
    const location = locationFromTab(tab, nextRecentStamp())
    // The frame is merged into, and a location leaves out what is empty: what the book's frame held is cleared by name.
    updateCurrentLocation(tabId, {
      bookId: undefined, tocPath: undefined, position: undefined,
      localFileHbBookId: undefined, localFileHbBookTitle: undefined, isOtzariaAddin: undefined, ...location,
    })
    const isBookRow = (l: RecentLocation) => l.route === '/book-view' && l.bookId === bookId
    const hasFileRow = recentLocations.value.some((l) => locationKey(l) === locationKey(location))
    const rows = hasFileRow
      ? recentLocations.value.filter((l) => !isBookRow(l))
      : recentLocations.value.map((l) => isBookRow(l)
        ? { ...location, score: l.score, scoredAt: l.scoredAt, lastVisitedAt: l.lastVisitedAt, ...(l.pinned ? { pinned: true } : {}) }
        : l)
    recentLocations.value = recordVisit(rows, location)
  }

  // ── Moving a tab to another desktop window (webview-host/tabMove.ts) ─────────
  // A moved tab arrives exactly like a tab restored after a restart: the entry it
  // carries is what persistTabs would write for it, and nothing transient travels.

  /** The tab's entry as persistTabs writes it, or null when there is no such tab. */
  function persistedEntryOf(id: string): Tab | null {
    const tab = tabs.value.find((t) => t.id === id)
    return tab ? withoutTransientFields(toRaw(tab)) : null
  }

  /**
   * Opens a tab that came from another window: a new id here, placed at `position`
   * among this window's tabs, and active.
   * `seedState` writes its per-tab state under the new id before the tab is listed, so
   * the view finds its place on mount and the history seed below reads it. Back/Forward does not
   * travel; the stack starts where the tab is, as after a restart.
   */
  function adoptMovedTab(entry: Tab, position: number, seedState: (newTabId: string) => void): Tab {
    // Settings holds app-wide state, so one per pane: a moved one becomes the one here.
    if (SINGLE_TAB_ROUTES.includes(entry.route)) {
      const existing = tabs.value.find((t) => t.route === entry.route)
      if (existing) {
        switchTab(existing.id)
        markAccessed(existing.id)
        return existing
      }
    }
    // A moved tab arrives on its own, never as part of a pair (and drops the old model's `pane`).
    const { pane: _oldPane, windowKey: _theirWindow, ...moved } = withoutTransientFields(entry) as Tab & { pane?: unknown }
    const tab: Tab = { ...moved, id: newTabId() }
    // Into the window the reader is working in (never a main window that was closed).
    if (focusedWindow.value !== '') tab.windowKey = focusedWindow.value
    seedState(tab.id)
    // `position` counts the strip's tabs: a split tab's second pane is not one of them.
    const visible = tabsIn(tab.windowKey ?? '')
    const before = position >= 0 && position < visible.length ? visible[position] : undefined
    const at = before ? tabs.value.indexOf(before) : tabs.value.length
    tabs.value.splice(at < 0 ? tabs.value.length : at, 0, tab)
    activeTabId.value = tab.id
    markAccessed(tab.id)
    if (isHistoryWorthy(tab)) pushLocation(tab.id, locationFromTab(tab, nextRecentStamp(), capturePosition(tab)))
    return tabs.value.find((t) => t.id === tab.id) ?? tab
  }

  /** True when the tab (or its second pane) has edits that would be lost, a PDF's or a .docx's: such a tab does not move. */
  function hasUnsavedEdits(id: string): boolean {
    const bookViewStore = useBookViewStore()
    const pane = splitPaneOf(id)
    return [id, ...(pane ? [pane.id] : [])].some((one) => bookViewStore.unsavedTitles(one).length > 0 || bookViewStore.runningReplacesOf([one]).length > 0)
  }

  // Home is not unique: every "new tab" gesture gets its own home tab, exactly as a
  // browser opens a fresh new-tab page each time rather than switching to the one
  // already open. Home holds no app-wide state, so copies cannot go stale.
  function openNewHomeTab() {
    openTab({ title: t('stores.tabTitle.home'), route: '/' })
  }

  // Destination pages (the tool routes listed in DESTINATION_ROUTES). Never
  // persisted across sessions — always stripped before saving.
  //
  // openInNewTab (default false):
  //   false — replace the current tab in place (home tiles)
  //   true  — open a new tab (nav dropdown, Alt+1..9, F1), unless the current tab is
  //           home, in which case replace it rather than leaving an empty home behind
  //
  // Settings is the ONE route unique across tabs — see SINGLE_TAB_ROUTES below.
  // Every other destination may be opened any number of times: each tab may hold
  // its own מילון or לוח שנה.
  //
  // In single tab mode (Word's pane, dev) every destination navigates in place instead:
  // the pane shows a single tab, so there is nowhere for a new one to go. That
  // overrides openInNewTab — it is the only way the single-tab pane can honour it.

  // Routes that may exist in at most one tab per pane. Opening one while it is
  // already open switches to that tab instead of making a second copy.
  //
  // Settings is here because it is app-wide state, not a document: two settings tabs
  // show the same values and edits in one silently make the other stale. Every other
  // destination is a view you may legitimately want two of, so keep this list at
  // exactly the routes that are app-wide state — do not grow it for tidiness.
  const SINGLE_TAB_ROUTES: TabRoute[] = ['/settings']

  function navigateToDestination(route: TabRoute, openInNewTab = false) {
    const patch = { route, title: DESTINATION_TITLES[route] ?? route }

    // A tab shows one thing at a time, so a destination is inherently unique WITHIN
    // a tab and needs no enforcing. Across tabs only SINGLE_TAB_ROUTES are unique:
    // two tabs may each hold their own מילון, exactly as a browser lets you open
    // two dictionary tabs.
    if (SINGLE_TAB_ROUTES.includes(route)) {
      const existing = reachableTabs().find((t) => t.route === route)
      // Already the active tab: switching would be a no-op, but falling through
      // would open a second copy, so stop here either way.
      if (existing) {
        switchTab(existing.id)
        return
      }
    }

    // Replacing an empty home tab is never worth a new tab — there is nothing to lose.
    const onHome = activeTab.value.route === '/'

    if (openInNewTab && !onHome && !opensPagesInPlace()) {
      openTab(patch)
      return
    }
    updateActiveTab(patch)
  }

  return {
    tabs,
    activeTabId,
    activeTab,
    focusedWindow,
    extraWindowKeys,
    tabsIn,
    reachableTabs,
    keepsTabForLater,
    activeIdIn,
    focusWindow,
    moveTabToWindow,
    togglePinTab,
    canDuplicateTab,
    duplicateTab,
    splitPaneOf,
    splitTab,
    openSplitPane,
    closeSplitPane,
    otherPaneOf,
    showBeside,
    setSplitRatio,
    keyTabOf,
    setKeyPane,
    guardPdfLeave,
    takesKeys,
    splitSnapshotOf,
    openSplitPaneFrom,
    destinationTitle: (route: TabRoute) => DESTINATION_TITLES[route] ?? route,
    closedTabs,
    closeTabs,
    reopenClosedTab,
    reorderTab,
    openNewWindow,
    openWindowForWaitingTabs,
    closeWindow,
    mruTabs,
    init,
    nextNavNonce,
    openTab,
    switchTab,
    closeTab,
    closeAllTabs,
    recentLocations,
    locationPatch,
    forgetLocation,
    forgetDeletedVisits,
    toggleLocationPin,
    recordBookDetails,
    renameLocation,
    pruneLibraryLocations,
    closeCurrentPage,
    closeAllPages,
    canGoBack,
    canGoForward,
    goHistory,
    goHistoryToIndex,
    captureCurrentPosition,
    updateActiveTab,
    updateTab,
    addStandInTab,
    removeStandInTab,
    tabOrStandIn,
    updateTabWithoutHistory,
    stampPlaceholderFile,
    turnBookIntoFile,
    openNewHomeTab,
    navigateToDestination,
    consumeFreshSearch,
    getLastReadPos,
    setLastReadPos,
    // The panes of a shared list have one stored record a tab: this pane's own place comes first.
    getTabViewState: (tabId: string) => {
      const own = sharesTabList ? peekTabViewState(tabId) : null
      return own ? Promise.resolve(own) : getTabViewState(tabId)
    },
    setTabViewState: setTabViewStateTracked,
    getBookViewState,
    setBookViewState: setBookViewStateTracked,
    isOpenTab,
    clearBookViewState,
    persistedEntryOf,
    adoptMovedTab,
    hasUnsavedEdits,
  }
})
