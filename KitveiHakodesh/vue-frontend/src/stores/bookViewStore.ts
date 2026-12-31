import type { OpenedSearch } from '@/composables/useReaderSearchOptions'
import { defineStore } from 'pinia'
import { ref, shallowReactive, shallowRef, computed, watch, nextTick } from 'vue'
import { useTabStore } from './tabStore'
import { useSettingsStore } from './settingsStore'
import { BOOK_FONT_FIELDS, type BookFontField, type BookFontOverrides } from './bookFont'
import {
  ZOOM_CONFIG,
  zoomIn as zoomInUtil,
  zoomOut as zoomOutUtil,
  resetZoom as resetZoomUtil,
} from '@/composables/useZoom'
import type { TocEntry } from '@/webview-host/queries.types'
import { COMMENTARY_SLOTS } from '@/features/book-view/bookViewTypes'
import type { CommentarySlot } from '@/features/book-view/bookViewTypes'

// The toolbar preferences this store used to persist itself now live in
// settingsStore, so one reset() covers them along with the fonts they sit beside in the
// settings UI. This store reads them through that store and keeps only the session
// state built on top.
export type { ToolbarPosition } from './settingsStore'
import type { ToolbarPosition } from './settingsStore'

/**
 * Bridge registered by each mounted book-view tab so the title bar can read
 * the TOC entry tree and navigate to a TOC entry without querying the database.
 * Never persisted — in-memory only; cleaned up on unmount.
 */
export interface TocBridge {
  tocEntries: TocEntry[]
  navigateToEntry: (entry: TocEntry) => void
}

/**
 * A single entry in the PDF outline, shaped for breadcrumb navigation.
 * Derived from the PDF reader's flat outline (features/pdf-reader/usePdfOutline.ts).
 */
export interface PdfOutlineEntry {
  id: number        // index in the flat outline list — stable unique key
  text: string      // the last path segment (leaf label)
  fullPath: string  // the full " · "-joined path, used to match the active tocPath
  parentPath: string // all segments except the last, or "" for root entries
}

/**
 * A path-keyed outline for the title-bar breadcrumb: the PDF view and the FastDocView page
 * register one (the PDF's is part of its PdfBridge). In memory only; unregistered on unmount.
 */
export interface OutlineBridge {
  /** Flat outline in document order (the title-bar breadcrumb). */
  outlineEntries: PdfOutlineEntry[]
  navigateToEntry: (entry: PdfOutlineEntry) => void
}

/**
 * Registered by the mounted PDF view of a /pdf-view tab (features/pdf-reader/PdfReaderView):
 * the title bar reads the outline and navigates through it, and the close / leave guards ask
 * about unsaved changes and save. In memory only; unregistered on unmount.
 *
 * Only a tab's ACTIVE page is mounted, so a tab without a registered viewer has nothing
 * unsaved: leaving a dirty viewer (close, switch tab, navigate) goes through the guard first.
 */
export interface PdfBridge extends OutlineBridge {
  /** Edits not yet in the file (annotations, outline). */
  hasUnsavedChanges: () => boolean
  /** Save in place (Save As when the tab has no file). Resolves true once the file was written. While one runs it is joined, and what changed since is saved after it. */
  save: () => Promise<boolean>
  /** Its save asks the user something: a place for a file that has none, or it asks right now about a read-only one. */
  asksUser: () => boolean
  /** The edits were given up (closed without saving): the recovery draft of them goes too. */
  discardDraft?: () => Promise<void> | void
  /** The edits given up, the tab staying: the file as it is on the disk is shown again. */
  revert: () => Promise<void>
}

/**
 * A file a tab edits outside a PdfBridge (a .docx): closing the tab or the app asks about its unsaved edits. Unlike a PDF's
 * viewer it stays registered when the page unmounts - the edits stay held, so leaving the tab never asks.
 */
export interface DocumentGuard {
  /** The file: while another tab has it too, closing one asks nothing. */
  key: string
  title: string
  hasUnsavedChanges: () => boolean
  /**
   * The save asked for and not over yet, or an input the editor has not given yet; null: neither. Resolved when they are over, however they end, and what was typed meanwhile counts in `hasUnsavedChanges`.
   * Rejected when something typed meanwhile was lost (the user was told): its tab stays.
   */
  pendingSave: () => Promise<void> | null
  /** Its edits are saved without a question (AutoSave). */
  savesByItself: () => boolean
  /** True once the file was written. */
  save: () => Promise<boolean>
  discard: () => Promise<void>
  /** The edits given up, its tab staying: it shows the file as it is on the disk. */
  revert: () => Promise<void>
}

/** A file with unsaved edits as a question names it, and what its answer does to it. */
export interface UnsavedFile {
  tabId: string
  title: string
  hasUnsavedChanges: () => boolean
  asksUser?: () => boolean
  save: () => Promise<boolean>
  discard: () => Promise<void>
  revert: () => Promise<void>
}
/** A question about unsaved files; `tabIds`: whose they are. */
interface CloseQuestion { tabTitles: string[]; tabIds: string[]; proceed: () => void; save: () => Promise<void>; cancelled: () => void; /** The question is about a replace still running (afterReplaces). */ isReplaceRunning?: boolean }
/** The replaces a tab's page is at, asked for and not over: `over` never rejects; `stop` ends them with nothing changed (one past its search is made all the same). */
export interface RunningReplace { over: Promise<void>; stop: () => void }

/** A library search's query as it opened a book, with that search's rules. */
export type OpenedLibrarySearch = OpenedSearch

/** A replace not over this long after something waits for it is asked about. */
const REPLACE_ASKED_AFTER_MS = 1000
const NEXT_QUESTION_AFTER_MS = 500

export const useBookViewStore = defineStore('bookView', () => {
  const tabStore = useTabStore()

  const settings = useSettingsStore()

  // The stored preference itself, read live - so a settings reset takes effect at once.
  const toolbarVisible = computed(() => settings.toolbarVisible)

  function getToolbarVisible(): boolean {
    return settings.toolbarVisible
  }

  // Writable pass-through so `v-model="toolbarPosition"` in the settings page keeps
  // working — the value itself is settingsStore's.
  const toolbarPosition = computed<ToolbarPosition>({
    get: () => settings.toolbarPosition,
    set: (pos) => { settings.toolbarPosition = pos },
  })
  const toggleCommentaryPanelSignal = ref<{ count: number; slot: CommentarySlot }>({ count: 0, slot: 'bottom' })
  const openSearchSignal = ref<{ count: number }>({ count: 0 })
  const findAgainSignal = ref<{ count: number; direction: 'forward' | 'backward' }>({ count: 0, direction: 'forward' })
  const toggleTocPanelSignal = ref<{ count: number }>({ count: 0 })
  const toggleSearchPanelSignal = ref<{ count: number }>({ count: 0 })

  /** Toggles ONE commentary panel. Ctrl+J targets 'bottom', Ctrl+Shift+J 'side', Ctrl+Alt+J 'side-left'. */
  function toggleCommentaryPanel(slot: CommentarySlot = 'bottom') {
    toggleCommentaryPanelSignal.value = { count: toggleCommentaryPanelSignal.value.count + 1, slot }
  }

  function openSearch() {
    openSearchSignal.value = { count: openSearchSignal.value.count + 1 }
  }

  /** Ctrl+G / F3 and Ctrl+Shift+G / Shift+F3: the next / previous match of the book's search. */
  function findAgain(direction: 'forward' | 'backward') {
    findAgainSignal.value = { count: findAgainSignal.value.count + 1, direction }
  }

  function toggleTocPanel() {
    toggleTocPanelSignal.value = { count: toggleTocPanelSignal.value.count + 1 }
  }

  /** Ctrl+Shift+K: the side panel on its search results tab. */
  function toggleSearchPanel() {
    toggleSearchPanelSignal.value = { count: toggleSearchPanelSignal.value.count + 1 }
  }

  const isBookViewActive = computed(() => tabStore.activeTab.route === '/book-view')

  // Per-tab+book zoom maps — one for lines text, one for commentary text.
  // Keys: `${tabId}:${bookId}`
  const linesZoomMap = ref<Map<string, number>>(new Map())
  const commentaryZoomMap = ref<Map<string, number>>(new Map())

  function zoomKey(tabId: string, bookId: number) {
    return `${tabId}:${bookId}`
  }

  function getLinesZoom(tabId: string, bookId: number): number {
    return linesZoomMap.value.get(zoomKey(tabId, bookId)) ?? ZOOM_CONFIG.DEFAULT
  }

  function setLinesZoom(tabId: string, bookId: number, value: number) {
    linesZoomMap.value.set(zoomKey(tabId, bookId), value)
  }

  // Per-tab+book clean-text options (CLEAN_TEXT bits, 0 = nothing cleaned). A book with no
  // choice of its own follows the last choice made anywhere (settings.cleanTextOptions); a pick
  // in a book's dropdown pins it to that book and becomes the "last choice" for the rest.
  const cleanOptionsMap = ref<Map<string, number>>(new Map())

  // Tab+book keys whose cleaning is paused (Ctrl+Shift+D): the text shows raw while the switches keep
  // their choice. Session only - never saved, so a reopened book cleans again.
  const cleanPausedSet = ref<Set<string>>(new Set())
  const pauseKey = (tabId: string, bookId: number | null | undefined) => bookId == null ? `${tabId}:-` : zoomKey(tabId, bookId)

  /** The switches' choice, ignoring a pause. bookId null (FastDocView, windows without a book) = the global last choice. */
  function getSavedCleanOptions(tabId: string, bookId: number | null | undefined): number {
    if (bookId == null) return settings.cleanTextOptions
    return cleanOptionsMap.value.get(zoomKey(tabId, bookId)) ?? settings.cleanTextOptions
  }

  /** The options in force for the text: 0 while the cleaning is paused. */
  function getCleanOptions(tabId: string, bookId: number | null | undefined): number {
    return cleanPausedSet.value.has(pauseKey(tabId, bookId)) ? 0 : getSavedCleanOptions(tabId, bookId)
  }

  function isCleanPaused(tabId: string, bookId: number | null | undefined): boolean {
    return cleanPausedSet.value.has(pauseKey(tabId, bookId))
  }

  function setCleanPaused(tabId: string, bookId: number | null | undefined, paused: boolean) {
    if (paused) cleanPausedSet.value.add(pauseKey(tabId, bookId))
    else cleanPausedSet.value.delete(pauseKey(tabId, bookId))
  }

  /** The book's own choice, or undefined while it still follows the global last choice (saved only when set). */
  function ownCleanOptions(tabId: string, bookId: number): number | undefined {
    return cleanOptionsMap.value.get(zoomKey(tabId, bookId))
  }

  function setCleanOptions(tabId: string, bookId: number | null | undefined, value: number) {
    // Flipping a switch while paused means "clean like this": the pause ends.
    setCleanPaused(tabId, bookId, false)
    if (bookId != null) cleanOptionsMap.value.set(zoomKey(tabId, bookId), value)
    settings.cleanTextOptions = value
  }

  /** Restores a saved choice without touching the global last choice. */
  function restoreCleanOptions(tabId: string, bookId: number, value: number) {
    cleanOptionsMap.value.set(zoomKey(tabId, bookId), value)
  }

  // Per-tab+book font choices (the toolbar's font dropdown). Only the fields the reader changed in
  // this book are kept; every other field follows the global settings (the settings page's defaults).
  const bookFontMap = ref<Map<string, BookFontOverrides>>(new Map())

  /** The font values in force for the book: its own choices over the global settings. */
  function getBookFont(tabId: string, bookId: number | null | undefined): Required<BookFontOverrides> {
    const own = bookId == null ? undefined : bookFontMap.value.get(zoomKey(tabId, bookId))
    const out = {} as Record<BookFontField, string | number>
    for (const field of BOOK_FONT_FIELDS) out[field] = own?.[field] ?? settings[field]
    return out as Required<BookFontOverrides>
  }

  /** The book's own choices, or undefined while it follows the global settings (saved only when set). */
  function ownBookFont(tabId: string, bookId: number): BookFontOverrides | undefined {
    return bookFontMap.value.get(zoomKey(tabId, bookId))
  }

  function setBookFontField<K extends BookFontField>(tabId: string, bookId: number, field: K, value: BookFontOverrides[K]) {
    const key = zoomKey(tabId, bookId)
    bookFontMap.value.set(key, { ...bookFontMap.value.get(key), [field]: value })
  }

  function restoreBookFont(tabId: string, bookId: number, value: BookFontOverrides) {
    bookFontMap.value.set(zoomKey(tabId, bookId), { ...value })
  }

  /** "Set as default": the book's values become the global settings, and the book follows them again. */
  function makeBookFontDefault(tabId: string, bookId: number) {
    const own = bookFontMap.value.get(zoomKey(tabId, bookId))
    if (!own) return
    for (const field of BOOK_FONT_FIELDS) {
      const value = own[field]
      if (value != null) (settings as unknown as Record<BookFontField, string | number>)[field] = value
    }
    bookFontMap.value.delete(zoomKey(tabId, bookId))
  }

  /** "Reset": the book drops its own choices and follows the settings page again. */
  function resetBookFont(tabId: string, bookId: number) {
    bookFontMap.value.delete(zoomKey(tabId, bookId))
  }

  // Keyed by tab AND panel: the commentary panels zoom independently, so a reader
  // can enlarge one panel's commentator without touching the others.
  function commentaryZoomKey(tabId: string, bookId: number, slot: CommentarySlot) {
    return `${tabId}:${bookId}:${slot}`
  }

  function getCommentaryZoom(tabId: string, bookId: number, slot: CommentarySlot): number {
    return commentaryZoomMap.value.get(commentaryZoomKey(tabId, bookId, slot)) ?? ZOOM_CONFIG.DEFAULT
  }

  function setCommentaryZoom(tabId: string, bookId: number, slot: CommentarySlot, value: number) {
    commentaryZoomMap.value.set(commentaryZoomKey(tabId, bookId, slot), value)
  }

  // Keep old getZoom/setZoom as aliases for lines zoom so callers that haven't
  // been migrated yet continue to work.
  function getZoom(tabId: string, bookId: number): number {
    return getLinesZoom(tabId, bookId)
  }

  function setZoom(tabId: string, bookId: number, value: number) {
    setLinesZoom(tabId, bookId, value)
  }

  // ── In-book search query (in-session, per-tab, never persisted) ────────────
  // The Ctrl+F search input text is kept alive across close/reopen of the search
  // bar (and across tab switches, which remount BookViewPage) so reopening shows
  // the last query. It is deliberately NOT persisted to IDB/localStorage and is
  // NOT part of the "save last position" persistence — a fresh session always
  // starts empty. Cleared automatically on tab close by the prune watch below.
  // Keyed by tabId (not tabId:bookId): the query follows the tab, not the book.
  const searchQueryByTabId = ref<Map<string, string>>(new Map())
  const commentarySearchQueryByTabId = ref<Map<string, string>>(new Map())

  function getSearchQuery(tabId: string): string {
    return searchQueryByTabId.value.get(tabId) ?? ''
  }
  function setSearchQuery(tabId: string, value: string) {
    if (value) searchQueryByTabId.value.set(tabId, value)
    else searchQueryByTabId.value.delete(tabId)
  }
  // The library search's query a tab's book was opened with, and that search's word distance / order: the in-book
  // search reads the query by them until the reader edits it (useBookView). Same lifetime as the query above.
  const openedLibrarySearchByTabId = new Map<string, OpenedLibrarySearch>()
  function getOpenedLibrarySearch(tabId: string): OpenedLibrarySearch | null {
    return openedLibrarySearchByTabId.get(tabId) ?? null
  }
  function setOpenedLibrarySearch(tabId: string, value: OpenedLibrarySearch | null) {
    if (value) openedLibrarySearchByTabId.set(tabId, value)
    else openedLibrarySearchByTabId.delete(tabId)
  }
  // Keyed by tab AND panel: the two commentary panels search independently, so one
  // shared query would make reopening the bar show the other panel's search.
  function commentaryQueryKey(tabId: string, slot: CommentarySlot): string {
    return `${tabId}::${slot}`
  }
  function getCommentarySearchQuery(tabId: string, slot: CommentarySlot): string {
    return commentarySearchQueryByTabId.value.get(commentaryQueryKey(tabId, slot)) ?? ''
  }
  function setCommentarySearchQuery(tabId: string, slot: CommentarySlot, value: string) {
    const key = commentaryQueryKey(tabId, slot)
    if (value) commentarySearchQueryByTabId.value.set(key, value)
    else commentarySearchQueryByTabId.value.delete(key)
  }

  // Prune per-tab entries for tabs that no longer exist (zoom + in-session search)
  //
  // Deferred to the next tick: closing a tab removes it from the list BEFORE its
  // book view unmounts, and that unmount runs a final savePos() which reads the
  // zoom back out of these maps. Pruning inline made that read miss and persist
  // the 100% default over the reader's actual zoom. Same ordering hazard as the
  // commentary check-trees in tabStore.disposeClosedTab.
  watch(
    () => tabStore.tabs.map((t) => t.id),
    async (currentIds) => {
      await nextTick()
      const idSet = new Set(currentIds)
      for (const key of linesZoomMap.value.keys()) {
        const tabId = key.split(':')[0]!
        if (!idSet.has(tabId)) linesZoomMap.value.delete(key)
      }
      for (const key of cleanOptionsMap.value.keys()) {
        if (!idSet.has(key.split(':')[0]!)) cleanOptionsMap.value.delete(key)
      }
      for (const key of bookFontMap.value.keys()) {
        if (!idSet.has(key.split(':')[0]!)) bookFontMap.value.delete(key)
      }
      for (const key of commentaryZoomMap.value.keys()) {
        const tabId = key.split(':')[0]!
        if (!idSet.has(tabId)) commentaryZoomMap.value.delete(key)
      }
      for (const tabId of searchQueryByTabId.value.keys()) {
        if (!idSet.has(tabId)) searchQueryByTabId.value.delete(tabId)
      }
      for (const tabId of openedLibrarySearchByTabId.keys()) {
        if (!idSet.has(tabId)) openedLibrarySearchByTabId.delete(tabId)
      }
      for (const key of commentarySearchQueryByTabId.value.keys()) {
        // Keys are `${tabId}::${slot}` - liveness is decided by the tab part alone.
        if (!idSet.has(key.slice(0, key.indexOf('::')))) {
          commentarySearchQueryByTabId.value.delete(key)
        }
      }
    },
  )

  // Active-tab computed for lines zoom — used by the toolbar display and keyboard handler.
  const zoom = computed({
    get() {
      const tab = tabStore.activeTab
      if (tab.route !== '/book-view' || tab.bookId == null) return ZOOM_CONFIG.DEFAULT
      return getLinesZoom(tab.id, tab.bookId)
    },
    set(value: number) {
      const tab = tabStore.activeTab
      if (tab.route !== '/book-view' || tab.bookId == null) return
      setLinesZoom(tab.id, tab.bookId, value)
    },
  })

  // Active-tab computed for commentary zoom — used by the toolbar display.
  const commentaryZoom = computed({
    get() {
      const tab = tabStore.activeTab
      if (tab.route !== '/book-view' || tab.bookId == null) return ZOOM_CONFIG.DEFAULT
      // The zooms can differ per panel; the store-level computed reports the
      // bottom panel's (the fallback consumers predate the side panel).
      return getCommentaryZoom(tab.id, tab.bookId, 'bottom')
    },
    set(value: number) {
      const tab = tabStore.activeTab
      if (tab.route !== '/book-view' || tab.bookId == null) return
      for (const slot of COMMENTARY_SLOTS) setCommentaryZoom(tab.id, tab.bookId, slot, value)
    },
  })

  /**
   * Nothing to load any more: every book-view preference lives in settingsStore and is
   * read live. Kept because main.ts calls it and a later addition may need it again.
   */
  function init() {}

  function toggleToolbar() {
    settings.toolbarVisible = !settings.toolbarVisible
  }

  function setToolbarPosition(pos: ToolbarPosition) {
    toolbarPosition.value = pos
  }

  // Resolve which tab's zoom a zoom action targets. Callers inside a pane pass
  // their own (tabId, bookId) so each view's controls change its own book — the
  // no-arg fallback (the active tab) exists for legacy callers only. An
  // explicit tabId with no bookId means "this view isn't showing a book": no-op,
  // never fall through to the active tab.
  function zoomTarget(tabId?: string, bookId?: number): { tabId: string; bookId: number } | null {
    if (tabId != null) return bookId != null ? { tabId, bookId } : null
    const tab = tabStore.activeTab
    if (tab.route !== '/book-view' || tab.bookId == null) return null
    return { tabId: tab.id, bookId: tab.bookId }
  }

  function zoomIn(tabId?: string, bookId?: number) {
    const t = zoomTarget(tabId, bookId)
    if (!t) return
    setLinesZoom(t.tabId, t.bookId, zoomInUtil(getLinesZoom(t.tabId, t.bookId)))
    for (const slot of COMMENTARY_SLOTS)
      setCommentaryZoom(t.tabId, t.bookId, slot, zoomInUtil(getCommentaryZoom(t.tabId, t.bookId, slot)))
  }
  /** linesMin: the lowest zoom of the book view (the Pages view goes lower than the lines view); commentary follows it. */
  function zoomOut(tabId?: string, bookId?: number, linesMin: number = ZOOM_CONFIG.MIN) {
    const t = zoomTarget(tabId, bookId)
    if (!t) return
    setLinesZoom(t.tabId, t.bookId, zoomOutUtil(getLinesZoom(t.tabId, t.bookId), linesMin))
    for (const slot of COMMENTARY_SLOTS)
      setCommentaryZoom(t.tabId, t.bookId, slot, zoomOutUtil(getCommentaryZoom(t.tabId, t.bookId, slot), linesMin))
  }
  function resetZoom(tabId?: string, bookId?: number) {
    const t = zoomTarget(tabId, bookId)
    if (!t) return
    setLinesZoom(t.tabId, t.bookId, resetZoomUtil())
    for (const slot of COMMENTARY_SLOTS)
      setCommentaryZoom(t.tabId, t.bookId, slot, resetZoomUtil())
  }

  // ── TOC bridge — per-tab registration for title bar navigation ────────────
  // A SHALLOW reactive Map: insertions/deletions still trigger computeds, but get()
  // returns the bridge itself. A deep reactive Map handed back a proxy, which never
  // equalled the registered bridge, so unregister never deleted it and every closed
  // tab's whole book view (lines, TOC, search tree) stayed in memory through it.

  const tocBridgeByTabId = shallowReactive(new Map<string, TocBridge>())

  function registerTocBridge(tabId: string, bridge: TocBridge) {
    tocBridgeByTabId.set(tabId, bridge)
  }

  /**
   * Drop a tab's bridge — but only if `bridge` is still the registered one.
   *
   * Navigating a tab in place (a cross-book word link) mounts the incoming
   * BookView before the outgoing one unmounts, and both key on the same tabId.
   * An unconditional delete would let the old component's teardown remove the
   * NEW book's bridge, emptying rootTocEntries and un-suppressing the segment-0
   * chevron — a stray dropdown arrow beside the title.
   */
  function unregisterTocBridge(tabId: string, bridge?: TocBridge) {
    if (bridge && tocBridgeByTabId.get(tabId) !== bridge) return
    tocBridgeByTabId.delete(tabId)
  }

  function getTocBridge(tabId: string): TocBridge | null {
    return tocBridgeByTabId.get(tabId) ?? null
  }

  // ── PDF bridge — per-tab registration for PDF outline breadcrumb navigation

  const pdfBridgeByTabId = shallowReactive(new Map<string, PdfBridge>())

  function registerPdfBridge(tabId: string, bridge: PdfBridge) {
    pdfBridgeByTabId.set(tabId, bridge)
  }

  function unregisterPdfBridge(tabId: string) {
    pdfBridgeByTabId.delete(tabId)
  }

  function getPdfBridge(tabId: string): PdfBridge | null {
    return pdfBridgeByTabId.get(tabId) ?? null
  }

  // ── Outline bridge — documents without a PdfBridge (FastDocView) that still have a breadcrumb outline

  const outlineBridgeByTabId = shallowReactive(new Map<string, OutlineBridge>())

  function registerOutlineBridge(tabId: string, bridge: OutlineBridge) {
    outlineBridgeByTabId.set(tabId, bridge)
  }

  /** Only the bridge's own page removes it: an in-place navigation mounts the next view before the old one unmounts. */
  function unregisterOutlineBridge(tabId: string, bridge: OutlineBridge) {
    if (outlineBridgeByTabId.get(tabId) !== bridge) return
    outlineBridgeByTabId.delete(tabId)
  }

  /** The tab's breadcrumb outline: its PDF view's, or another document's registered outline. */
  function getOutlineBridge(tabId: string): OutlineBridge | null {
    return pdfBridgeByTabId.get(tabId) ?? outlineBridgeByTabId.get(tabId) ?? null
  }

  // ── PDF close / leave guard state ────────────────────────────────────────

  /** True when closing or leaving this tab would lose PDF edits (its live viewer says so). */
  function hasUnsavedPdfChanges(tabId: string): boolean {
    return pdfBridgeByTabId.get(tabId)?.hasUnsavedChanges() === true
  }

  /** Ids of every tab (or stand-in tab of a widget) whose live PDF viewer has unsaved edits. */
  function unsavedPdfTabIds(): string[] {
    const ids: string[] = []
    for (const [tabId, bridge] of pdfBridgeByTabId) {
      if (bridge.hasUnsavedChanges()) ids.push(tabId)
    }
    return ids
  }

  const documentGuards = shallowReactive(new Map<string, DocumentGuard & { tabId: string }>())

  function registerDocumentGuard(tabId: string, guard: DocumentGuard) {
    for (const [id, held] of documentGuards) if (held.tabId === tabId && !held.hasUnsavedChanges()) documentGuards.delete(id)
    documentGuards.set(`${tabId}\n${guard.key}`, { ...guard, tabId })
  }

  /** The tab's files that no tab outside `closing` has open. */
  function documentsClosed(tabId: string, closing: readonly string[]): (DocumentGuard & UnsavedFile)[] {
    const guards = [...documentGuards.values()]
    return guards.filter((guard) => guard.tabId === tabId && !guards.some((other) => other.key === guard.key && !closing.includes(other.tabId)))
  }
  /** Those of them with unsaved edits. */
  const unsavedDocuments = (tabId: string, closing: readonly string[] = [tabId]): (DocumentGuard & UnsavedFile)[] =>
    documentsClosed(tabId, closing).filter((guard) => guard.hasUnsavedChanges())

  /** What closing `tabIds` waits for before it is known what to ask: running saves, and inputs still in the editor (also of a file with nothing unsaved yet). */
  const pendingSaves = (tabIds: readonly string[]): Promise<void>[] =>
    tabIds.flatMap((id) => documentsClosed(id, tabIds)).flatMap((guard) => guard.pendingSave() ?? [])

  /** The tab closed: `discard` = the reader chose to (what was saved has nothing left to drop). */
  function releaseDocumentGuards(tabId: string, discard: boolean) {
    const dropped = discard ? unsavedDocuments(tabId) : []
    for (const [id, guard] of documentGuards) if (guard.tabId === tabId) documentGuards.delete(id)
    for (const guard of dropped) void guard.discard().catch((error) => console.error('[documents] dropping the unsaved edits failed', error))
  }

  /** Every tab with unsaved edits of any kind - the app-quit and page-reload guards. */
  function unsavedTabIds(): string[] {
    const ids = new Set(unsavedPdfTabIds())
    const keys = new Set<string>()
    for (const guard of documentGuards.values()) {
      if (keys.has(guard.key) || !guard.hasUnsavedChanges()) continue      // one file in two tabs: asked once
      keys.add(guard.key)
      ids.add(guard.tabId)
    }
    return [...ids]
  }

  const heldDocuments = (tabId: string) => [...documentGuards.values()].filter((guard) => guard.tabId === tabId && guard.hasUnsavedChanges())

  const pdfTitle = (tabId: string) => {
    const tab = tabStore.tabs.find((one) => one.id === tabId)
    return tab?.title || tab?.localFileName || tabId
  }
  /** What the tab has unsaved, by name: the tab may show another page than its held files. */
  function unsavedTitles(tabId: string): string[] {
    return [...(hasUnsavedPdfChanges(tabId) ? [pdfTitle(tabId)] : []), ...heldDocuments(tabId).map((guard) => guard.title)]
  }

  /** The PDF of the tab's viewer, when it has unsaved edits. */
  function unsavedPdf(tabId: string): UnsavedFile[] {
    const bridge = getPdfBridge(tabId)
    if (!bridge?.hasUnsavedChanges()) return []
    return [{
      tabId, title: pdfTitle(tabId), hasUnsavedChanges: bridge.hasUnsavedChanges, asksUser: bridge.asksUser, save: bridge.save, revert: bridge.revert,
      discard: async () => { await bridge.discardDraft?.() },
    }]
  }
  /** Every file with unsaved edits, each once (one .docx in two tabs too): what the app's quit asks about. */
  function unsavedFiles(): UnsavedFile[] {
    const named = new Set<string>()
    const documents = [...documentGuards.values()].filter((guard) => guard.hasUnsavedChanges() && !named.has(guard.key) && named.add(guard.key))
    return [...unsavedPdfTabIds().flatMap(unsavedPdf), ...documents]
  }

  /**
   * Saves these files, whatever becomes of each (a save that fails tells why itself). VS Code: editorService.ts save: side by side, but those that ask for a place one after
   * the other, and the first of them that is cancelled ends those.
   */
  async function saveFiles(files: readonly UnsavedFile[]): Promise<void> {
    const saved = (file: UnsavedFile) => file.save().catch((error) => { console.error('[unsaved] saving failed', file.title, error); return false })
    const asking = files.filter((file) => file.asksUser?.())
    await Promise.all(files.filter((file) => !asking.includes(file)).map(saved))
    for (const file of asking) if (file.hasUnsavedChanges() && !(await saved(file))) break
  }

  /** The app quits: the files AutoSave would save, to be saved now. */
  const filesSavedByThemselves = () => {
    const guards = [...documentGuards.values()].filter((guard) => guard.hasUnsavedChanges() && guard.savesByItself())
    return [...new Map(guards.map((guard) => [guard.key, guard])).values()]
  }
  /** The saves that run, and inputs still in an editor, of every file (`pendingSaves`: of the tabs that close). */
  const runningSaves = (): Promise<void>[] => [...documentGuards.values()].flatMap((guard) => guard.pendingSave() ?? [])

  const runningReplaces = shallowReactive(new Map<string, readonly RunningReplace[]>())
  /** Listed until it is over, whether its page is there or not. */
  function noteRunningReplace(tabId: string, running: RunningReplace) {
    runningReplaces.set(tabId, [...runningReplaces.get(tabId) ?? [], running])
    void running.over.then(() => {
      const left = runningReplaces.get(tabId)!.filter((one) => one !== running)
      if (left.length > 0) runningReplaces.set(tabId, left)
      else runningReplaces.delete(tabId)
    })
  }
  const runningReplacesOf = (tabIds: readonly string[]) => tabIds.flatMap((id) => runningReplaces.get(id) ?? [])
  const replacingTabIds = () => [...runningReplaces.keys()]
  /** What waits for the replaces of a tab: all goes on once they are over. */
  const waitingForReplaces = new Map<string, { goOn: () => void; cancelled?: () => void }[]>()
  /**
   * True when a replace runs in one of `tabIds`: `goOn` comes after it. A replace always finishes: in VS Code (findModel.ts replaceAll) and LibreOffice (viewsrch.cxx,
   * SwWait) the window handles no close, and nothing else, until it is over. One that is not over after a second may have no end, which holds those two up for good:
   * our own there is to ask, as VS Code does before it closes a terminal with work in it (terminalEditorInput.ts confirm). Stopped, or over by itself while the
   * question is up: `goOn`. Cancelled: `cancelled`, the replace runs on and nothing else happens.
   */
  function afterReplaces(tabIds: readonly string[], goOn: () => void, cancelled?: () => void): boolean {
    const ids = tabIds.filter((id) => runningReplaces.has(id) || waitingForReplaces.has(id))      // (what waited goes on first, also when the replace is just over)
    if (ids.length === 0) return false
    const joined = ids.map((id) => waitingForReplaces.get(id)).find((one) => one)
    if (joined) {
      joined.push({ goOn, cancelled })
      return true
    }
    const waiting = [{ goOn, cancelled }]
    for (const id of ids) waitingForReplaces.set(id, waiting)
    const forget = () => { for (const id of ids) if (waitingForReplaces.get(id) === waiting) waitingForReplaces.delete(id) }
    let isAsked = false, question: CloseQuestion | null = null
    let timer: ReturnType<typeof setTimeout>
    const askSoon = () => { timer = setTimeout(() => {
      question = {
        isReplaceRunning: true, tabTitles: [], tabIds: ids, save: async () => {},
        // (asked again when it goes on all the same)
        proceed: () => { question = null; askSoon(); for (const one of runningReplacesOf(ids)) one.stop() },
        cancelled: () => { forget(); for (const one of waiting.splice(0)) one.cancelled?.() },
      }
      isAsked = true
      pdfClosePendingQueue.value = [...pdfClosePendingQueue.value, question]
    }, REPLACE_ASKED_AFTER_MS) }
    askSoon()
    void Promise.all(runningReplacesOf(ids).map((one) => one.over)).then(async () => {
      clearTimeout(timer)
      if (question) pdfClosePendingQueue.value = pdfClosePendingQueue.value.filter((one) => one !== question)
      if (isAsked) {
        // the close may ask about saving next: a click on its way to this question does not answer that one
        await new Promise((resolve) => setTimeout(resolve, NEXT_QUESTION_AFTER_MS))
      }
      forget()
      for (const one of waiting) one.goOn()
    })
    return true
  }

  /**
   * Pending close confirmations, FIFO. tabStore's close paths enqueue instead
   * of closing when a tab has unsaved PDF edits; App.vue renders the head.
   * `proceed` re-runs the close with the tabs pre-approved. A queue rather
   * than a single slot: a second close request (e.g. from the native
   * chrome-tabs strip, which the web dialog does not block) must not evaporate
   * the first.
   */
  const pdfClosePendingQueue = shallowRef<readonly CloseQuestion[]>([])

  const pdfClosePending = computed(() => pdfClosePendingQueue.value[0] ?? null)

  /**
   * Asks about `files`: Save (Save all), Don't save, Cancel (VS Code: abstractFileDialogService.ts showSaveConfirm). What the question names is what the answer is about, no other
   * file of the same tab. `saved`: they were all tried, who asked looks what is unsaved still; `proceed`: without saving. `save`: who asked saves them itself.
   */
  function requestPdfCloseConfirm(files: readonly UnsavedFile[], { proceed, saved = () => {}, cancelled = () => {}, save = async () => { await saveFiles(files); saved() } }: { proceed: () => void; saved?: () => void; cancelled?: () => void; save?: () => Promise<void> }) {
    const tabIds = [...new Set(files.map((file) => file.tabId))]
    pdfClosePendingQueue.value = [...pdfClosePendingQueue.value, { tabTitles: files.map((file) => file.title), tabIds, proceed, save, cancelled }]
  }
  function takeQuestion(): CloseQuestion | undefined {
    const [asked, ...rest] = pdfClosePendingQueue.value
    pdfClosePendingQueue.value = rest
    return asked
  }

  /** The answer to the head: true without saving, false cancelled. */
  function resolvePdfCloseConfirm(confirmed: boolean) {
    const pending = takeQuestion()
    if (confirmed) pending?.proceed()
    else pending?.cancelled()
  }

  /** What the answers to questions began and is not over yet. */
  const answeredSaves = new Set<Promise<void>>()
  /** What an answer began, a save or the edits taken back: the app's quit waits for it. */
  function noteAnswered(work: Promise<void>): Promise<void> {
    const over = work.finally(() => { answeredSaves.delete(over) })
    answeredSaves.add(over)
    return over
  }
  /** The answer Save. */
  async function savePdfClosePending(): Promise<void> {
    const pending = takeQuestion()
    if (!pending) return
    await noteAnswered(pending.save())
  }

  /**
   * What the app's quit waits for, once it takes long: shown with a Cancel that stops the waiting, not the work (VS Code: electron-browser/workingCopyBackupTracker.ts
   * withProgressAndCancellation). `isBeside`: one of the files asks the user something itself, a place for it or about a read-only one: a strip then, which covers no question
   * (there: ProgressLocation.Window, the status bar, when an untitled one is among them), but never nothing: a save that hangs would leave an app that cannot be closed.
   */
  const longWait = shallowRef<{ title: 'saving' | 'reverting'; files: readonly UnsavedFile[]; stop: () => void } | null>(null)
  const longWaitShown = computed(() => longWait.value && { ...longWait.value, isBeside: longWait.value.files.some((file) => file.asksUser?.()) })

  return {
    hasUnsavedPdfChanges,
    unsavedPdfTabIds,
    registerDocumentGuard,
    unsavedDocuments,
    pendingSaves,
    releaseDocumentGuards,
    unsavedTabIds,
    unsavedTitles,
    unsavedPdf,
    unsavedFiles,
    saveFiles,
    filesSavedByThemselves,
    runningSaves,
    pdfClosePending,
    noteRunningReplace,
    runningReplacesOf,
    replacingTabIds,
    afterReplaces,
    requestPdfCloseConfirm,
    resolvePdfCloseConfirm,
    savePdfClosePending,
    answeredSaves,
    noteAnswered,
    longWait,
    longWaitShown,
    toolbarVisible,
    toolbarPosition,
    getToolbarVisible,
    toggleCommentaryPanelSignal,
    toggleCommentaryPanel,
    openSearchSignal,
    openSearch,
    findAgainSignal,
    findAgain,
    toggleTocPanelSignal,
    toggleTocPanel,
    toggleSearchPanelSignal,
    toggleSearchPanel,
    isBookViewActive,
    zoom,
    commentaryZoom,
    getZoom,
    setZoom,
    getLinesZoom,
    setLinesZoom,
    getCleanOptions,
    getSavedCleanOptions,
    isCleanPaused,
    setCleanPaused,
    ownCleanOptions,
    setCleanOptions,
    restoreCleanOptions,
    getBookFont,
    ownBookFont,
    setBookFontField,
    restoreBookFont,
    makeBookFontDefault,
    resetBookFont,
    getCommentaryZoom,
    setCommentaryZoom,
    getSearchQuery,
    setSearchQuery,
    getOpenedLibrarySearch,
    setOpenedLibrarySearch,
    getCommentarySearchQuery,
    setCommentarySearchQuery,
    init,
    toggleToolbar,
    setToolbarPosition,
    zoomIn,
    zoomOut,
    resetZoom,
    registerTocBridge,
    unregisterTocBridge,
    getTocBridge,
    registerPdfBridge,
    unregisterPdfBridge,
    getPdfBridge,
    registerOutlineBridge,
    unregisterOutlineBridge,
    getOutlineBridge,
  }
})
