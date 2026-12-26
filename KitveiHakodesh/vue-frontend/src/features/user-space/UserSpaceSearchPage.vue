<script setup lang="ts">
import { useTabText } from '@/composables/useTabText'
import { ref, shallowRef, computed, nextTick, onMounted, watch } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useIsInNavSidePanel } from '@/layout/useNavSidePanel'
import { watchDebounced } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { searchResultOpensNewTab } from '@/composables/useOpenInNewTab'
import { useSettingsStore } from '@/stores/settingsStore'
import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import SearchBanner from '@/features/full-text-search/SearchBanner.vue'
import FullTextSearchLayout from '@/features/full-text-search/FullTextSearchLayout.vue'
import FullTextSearchIndexingOverlay from '@/features/full-text-search/FullTextSearchIndexingOverlay.vue'
import { useFolderIndexProgress } from '@/features/user-space/useFolderIndexProgress'
import FullTextSearchBar from '@/features/full-text-search/FullTextSearchBar.vue'
import { applyWordOptions } from '@/features/full-text-search/queryWordSyntax'
import FullTextSearchFilterPanel from '@/features/full-text-search/FullTextSearchFilterPanel.vue'
import { useFullTextSearch } from '@/features/full-text-search/useFullTextSearch'
import { useFullTextSearchPanelsClose } from '@/features/full-text-search/useFullTextSearchPanelsClose'
import type { FullTextSearchSortOrder } from '@/features/full-text-search/fullTextSearchTypes'
import { useUserSpace } from './useUserSpace'
import { useFolderTextSearch } from './useFolderTextSearch'
import { navigatesDestinationsInPlace, pickFolder, userSpaceSearch, type UserSpaceSearchRoot } from '@/webview-host/bridge'
import { lsDelete, lsGet, lsSet } from '@/utils/persistence'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { parseSearchQuery } from '@/features/full-text-search/useFullTextSearchFilters'
import { useLocalPathDisplayStore } from '@/stores/localPathDisplayStore'
import type { SearchBook } from '@/stores/bookSummaries'
import { logError } from '@/utils/errorLog'
import { buildFolderSearchResultTree, type FolderIds } from './folderSearchResultTree'
import { categoryCheckStates } from '@/features/full-text-search/fullTextSearchFilterTree'
import { isSameOrUnder, scopeKey, scopeMatcher, type SearchScope } from './folderSearchScope'
import { useTabStore } from '@/stores/tabStore'
import { searchPageStateId } from '@/stores/tabStatePersistence'
import FolderTextSearchResultsList from './FolderTextSearchResultsList.vue'
import SearchStageRow from '@/features/full-text-search/SearchStageRow.vue'
import { useSearchResultsKeyboard } from '@/features/full-text-search/useSearchResultsKeyboard'
import { useOptionsPanelBinding } from '@/features/full-text-search/useOptionsPanelBinding'
import { useZoomHandler, ZOOM_CONFIG } from '@/composables/useZoom'
import { useLocalFileStore } from '@/stores/localFileStore'
import UserSpaceFolderIndexPanel from './UserSpaceFolderIndexPanel.vue'
import { useFolderIndexes } from './useFolderIndexes'

/**
 * Full-text search over UserSpace: the library search's page (same frame, bar, options and
 * filter panel), with UserSpace's roots in the filter instead of the catalog.
 *
 * The options panel's third tab "index management" (UserSpaceFolderIndexPanel): folders with a full-text index.
 * A search of folders an index covers goes through the index (useFolderTextSearch); the indexes' status is
 * held while this page lives (useFolderIndexes). PDF texts are extracted by the service itself.
 */

const paneNavigation = usePaneNavigation()
const hostWindow = useHostWindow()
const inSidePanel = useIsInNavSidePanel()
const tabId = paneNavigation.activeTabId
const stateId = searchPageStateId('us', tabId, navigatesDestinationsInPlace)
const settings = useSettingsStore()
const { ROOT, ensureLoaded, unload, load, pathOf, folderNode } = useUserSpace()
/** The folder the folder button picked, shown on top of the filter tree; null = none. */
const pickedNode = shallowRef<CategoryNode | null>(null)
/** The filter tree's top rows: the picked folder, then the UserSpace roots. */
// Folders an index covers are searched first, the others after them: the filter lists them in that order.
const filterRoots = computed(() => {
  const roots = pickedNode.value ? [pickedNode.value, ...ROOT.value.children] : ROOT.value.children
  const indexed = (n: CategoryNode) => { const p = pathOf(n); return !!p && folderIndexes.value.some((i) => isSameOrUnder(p, i.folder)) }
  return [...roots.filter(indexed), ...roots.filter((n) => !indexed(n))]
})
const folderSearch = useFolderTextSearch(tabId)
const tabStore = useTabStore()
const localFileStore = useLocalFileStore()
const { t } = useI18n()
// Held while the page lives: the indexes' status; their builds show as the library search's progress bar.
const { indexes: folderIndexes, refresh: refreshIndexes } = useFolderIndexes()
const indexProgress = useFolderIndexProgress(folderIndexes)
/** The UserSpace computer roots (offered as one-click index adds). */
const computerRoots = computed(() => ROOT.value.children.map((n) => pathOf(n)).filter((p): p is string => !!p))
/** The indexed search's banner: the engine's notices and the hits whose text could not be read back. */
const indexNotice = computed(() => {
  const lines = [...folderSearch.notices.value]
  if (folderSearch.unreadableHits.value) lines.push(t('userSpace.folderIndex.unreadableHits', { n: folderSearch.unreadableHits.value }))
  return lines.join(' · ')
})

// Only the option state is used: the folder search (useFolderTextSearch) runs the searches.
const { maxWordDistance, requireOrdered, allWords, setAllWords, perWord, isOptionsActive } = useFullTextSearch()

const searchQuery = ref('')

// The results' zoom, highlight and keyboard are the library search's (shared with FullTextSearchPage).
const zoom = ref<number>(ZOOM_CONFIG.DEFAULT)
const isSearchActive = computed(() => paneNavigation.activeTab?.route === '/user-space-search')
watch(isSearchActive, (active) => { if (active) void refreshIndexes() })
const resultsListRef = ref<InstanceType<typeof FolderTextSearchResultsList> | null>(null)
function onResultsKeydown(event: KeyboardEvent): boolean {
  return resultsListRef.value?.onNavigationKeydown(event) ?? false
}
useSearchResultsKeyboard(isSearchActive, onResultsKeydown)
watch(searchQuery, () => resultsListRef.value?.clearHighlight())
// The results' order: as they arrive ('catalogOrder', the bar's "no sort" value) or best match first ('relevance', the indexed
// search's engine score; hits of not-indexed folders after). Saved with the tab like the scroll place.
const sortOrder = ref<FullTextSearchSortOrder>('catalogOrder')
const sortOptions = [
  { value: 'catalogOrder' as const, label: t('userSpace.folderSearchSortArrival') },
  { value: 'relevance' as const, label: t('userSpace.folderSearchSortBestMatch') },
]
/** The order was set from the tab's saved state: nothing to save, and the saved scroll place still holds. */
let sortFromSavedState = false
watch(sortOrder, async (order) => {
  folderSearch.setOrder(order === 'relevance' ? 'relevance' : 'arrival')
  if (sortFromSavedState) { sortFromSavedState = false; return }
  forgetScroll()   // the rows are in another order: the saved place no longer points at the same hit
  const existing = (await tabStore.getTabViewState(stateId)) ?? {}
  tabStore.setTabViewState(stateId, { ...existing, searchSortOrder: order })
})
const searched = ref(false)
const isFilterOpen = ref(false)
const isOptionsOpen = ref(false)
const optionsPanel = useOptionsPanelBinding({ maxWordDistance, requireOrdered, allWords, setAllWords, perWord, query: searchQuery })
/** A tab that comes back (tab switch, reload) is reading its saved search: the options card must not flash before the results return. */
const restoring = ref(false)
const showOptionsCard = computed(() => !searched.value && !isOptionsOpen.value && !restoring.value)

const searchBarRef = ref<InstanceType<typeof FullTextSearchBar> | null>(null)
const filterPanelRef = ref<HTMLElement | null>(null)
const layoutRef = ref<InstanceType<typeof FullTextSearchLayout> | null>(null)
// On this page's own element, like the library search: each open search zooms only its own results.
useZoomHandler({ zoom, target: computed(() => (layoutRef.value?.$el as HTMLElement | undefined) ?? null), enabled: isSearchActive })
const optionsPanelRef = computed(() => (layoutRef.value?.optionsPanel ?? null) as HTMLElement | null)
// In the card the filter toggle is the card's own button beside the bar (as on the library search).
const cardFilterBtnRef = computed(() => layoutRef.value?.cardFilterEl ?? null)
const panelToggles = computed(() => ({
  filterBtnRef: showOptionsCard.value ? cardFilterBtnRef.value : layoutRef.value?.dockFilterEl ?? null,
  optionsBtnRef: searchBarRef.value?.optionsBtnRef ?? null,
}))
useFullTextSearchPanelsClose({ searchBarRef: panelToggles, filterPanelRef, optionsPanelRef, isFilterOpen, isOptionsOpen })

// There is no UserSpace index yet, so every search (Enter, the search button, the folder button) is the
// folder search: FastDocView's own search over every file in the checked folders, file by file.
// "words @name @name" as on the library search: the @ tokens pick files by name (the panel's @ field).
async function onSearch(q: string) {
  const { term, atFilters: tokens } = parseSearchQuery(q)
  if (tokens.length) {
    searchQuery.value = term
    setAtFilters([...atFilters.value, ...tokens])
  }
  if (!term.trim()) return
  if (atFilters.value.length) await atResolving
  await startSearch(term)
}
// The folder button: the user picks any folder on the computer, and its files are searched.
async function onFolderSearch(q: string) {
  const folder = await pickFolder()
  if (!folder) return
  // The picked folder joins the filter tree on top, checked; the UserSpace roots go unchecked.
  const node = folderNode(folder)
  pickedByButton = true
  pickedNode.value = ROOT.value.children.includes(node) ? null : node
  uncheckAll()
  const folders = new Set(uncheckedFolderIds.value)
  folders.delete(node.id)
  uncheckedFolderIds.value = folders
  // No query typed yet: the folder is only picked (it shows in the filter); the search comes with the query.
  if (q.trim()) void startSearch(q)
}
function onClear() {
  searched.value = false
  lsDelete(queryMirrorKey)
  forgetScroll()
  folderSearch.clear()
}

// ── The filter after a search ─────────────────────────────────────────────────
// The filter is the search's scope. Narrowing it only hides the results outside it; widening it
// searches ONLY the newly added files (the scopes already read are left out, Core
// UserSpaceFolderTextSearch) and their results are added after the shown ones.
/** Result-tree folders the user unchecked, by path (the UserSpace tree keeps its own by node id). */
const uncheckedResultFolders = ref(new Set<string>())

function currentScope(): SearchScope {
  const base = searchScope()
  return { folders: base.folders, skipped: [...base.skipped, ...uncheckedResultFolders.value] }
}
/** The scope a restored tab's results were searched in: stands in for the filter until the reader touches it. */
const restoredScope = ref<SearchScope | null>(null)
const scope = computed<SearchScope>(() => (folderSearch.restored.value && restoredScope.value ? restoredScope.value : currentScope()))

let searchedKey = ''
async function startSearch(term: string) {
  // The options panel's choices reach the service as query syntax, as on the library search (applyWordOptions).
  const sent = applyWordOptions(term.replace(/\|/g, ' | '), allWords.value, perWord.value)
  const options = { query: sent, maxWordDistance: maxWordDistance.value, requireOrdered: requireOrdered.value }
  // One search runs at a time: another tab's different one is stopped or kept by the user's answer, before this page changes anything.
  if (!(await folderSearch.admit(term, options))) return
  searched.value = true
  lsSet(queryMirrorKey, term)
  tabStore.updateTabWithoutHistory(tabId, { userSpaceSearchBlank: undefined })   // no longer blank: a reload restores this search
  forgetScroll()
  uncheckedResultFolders.value = new Set()
  const { folders, skipped } = currentScope()
  searchedKey = scopeKey({ folders, skipped })
  void folderSearch.start(term, folders, skipped, options)
}


/** The checked roots, and what the user unchecked under them (folders by path, files by path). */
function searchScope(): { folders: string[]; skipped: string[] } {
  // @ tokens: only the files they matched (and the user left checked).
  if (atFilters.value.length) {
    return { folders: atFiles.value.map((f) => f.path).filter((p) => !uncheckedAtPaths.value.has(p)), skipped: [...uncheckedFilePaths.value] }
  }
  const folders: string[] = []
  for (const root of filterRoots.value) {
    const path = pathOf(root)
    if (path && !uncheckedFolderIds.value.has(root.id)) folders.push(path)
  }
  const skipped: string[] = [...uncheckedFilePaths.value]
  const walk = (node: CategoryNode) => {
    const path = pathOf(node)
    if (path && uncheckedFolderIds.value.has(node.id)) skipped.push(path)
    else node.children.forEach(walk)
  }
  filterRoots.value.forEach((root) => root.children.forEach(walk))
  // Saved unchecked folders not opened yet (not in the tree): skipped all the same.
  skipped.push(...savedFolderPaths.value)
  return { folders, skipped }
}

function fileName(path: string): string {
  return path.substring(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1)
}

/** Opens the file in FastDocView at the hit paragraph (a PDF page hit: the PDF reader at the page), in the current tab or a new one (the search bar's toggle, Ctrl / ⌘ flips it). */
async function openHit(path: string, blockIndex: number, isNote = false, isPdfPage = false, openInNewTab = false) {
  try {
    await openHitTab(path, blockIndex, isNote, isPdfPage, openInNewTab)
  } finally {
    // In the side panel the reader keeps working in the results: the opened page took the focus, so it goes back to the search field.
    if (inSidePanel) void nextTick(() => hostWindow.requestAnimationFrame(() => searchBarRef.value?.focus({ silent: true })))
  }
}

async function openHitTab(path: string, blockIndex: number, isNote: boolean, isPdfPage: boolean, openInNewTab: boolean) {
  // The search bar's toggle picks a plain click's tab, Ctrl/middle-click the other (searchResultOpensNewTab) - in the side
  // panel too, where the current tab is the main area's active tab (openTargetTabId).
  openInNewTab = searchResultOpensNewTab(openInNewTab)
  const name = fileName(path)
  const dot = name.lastIndexOf('.')
  const title = dot > 0 ? name.substring(0, dot) : name
  if (isPdfPage) {
    // The same rule as a document: the current tab (Back returns to the results) or a new tab, as the toggle and Ctrl / ⌘ say.
    // The search's query goes in the PDF's search bar, so the hit shows marked (the bar reads the same query language).
    const searched = folderSearch.searchedWith()
    const pdf = { route: '/pdf-view' as const, title, localFileName: name, localFilePath: path, pdfInitialPage: blockIndex, pdfInitialSearch: searched ? { ...searched, keepFocus: inSidePanel } : undefined }
    const pdfTabId = openInNewTab
      ? paneNavigation.openTab(pdf).id
      : (tabStore.updateTab(paneNavigation.openTargetTabId, { ...pdf, localFileVirtualUrl: undefined, isOtzariaAddin: false }), paneNavigation.openTargetTabId)
    await localFileStore.restoreTab(pdfTabId)
    return
  }
  const route = '/fast-doc-view' as const
  const destination = { route, title, localFileName: name, localFilePath: path, localFileVirtualUrl: undefined, isOtzariaAddin: false }
  // The search's query goes in the document's search bar, so the hit shows marked (the page reads the same query language).
  const opened = folderSearch.searchedWith()
  const hitState = { fastDocViewBlockIndex: blockIndex, fastDocViewBlockOffset: 0, fastDocViewPagesView: false, ...(opened ? { fastDocViewPendingSearch: { ...opened, inNotes: isNote, keepFocus: inSidePanel } } : {}) }
  // The page reads its start block from the tab's view state when it mounts, so the state is written BEFORE the tab navigates.
  if (openInNewTab) {
    // A NEW tab, opened complete (one history frame - a bare tab patched afterwards left a blank first frame).
    const targetTabId = paneNavigation.openTab(destination).id
    await tabStore.setTabViewState(targetTabId, hitState)
    return
  }
  // In the results' own tab: ONE navigation of that tab (like a book hit), so Back returns to the results.
  const targetTabId = paneNavigation.openTargetTabId
  await tabStore.setTabViewState(targetTabId, { ...((await tabStore.getTabViewState(targetTabId)) ?? {}), ...hitState })   // merged: the results' own saved scroll place survives for Back
  tabStore.updateTab(targetTabId, { ...destination, navNonce: tabStore.nextNavNonce() })
}

// ── Filter: every book and file in UserSpace, checked by default ─────────────
// Books are those of the catalog roots. Files are kept as what the user UNCHECKED, by path:
// a computer folder's files exist only while it is open, and closing and reopening it must
// not bring back files the user had unchecked.
const checkedBookIds = ref(new Set<number>())
const uncheckedFilePaths = ref(new Set<string>())
/** Unchecked computer folders, by node id - an unopened folder has no files to say so. */
const uncheckedFolderIds = ref(new Set<number>())
const noResultCounts = new Map<number, number>()

function subtreeBookIds(node: CategoryNode): number[] {
  return node.subtreeBookIds ?? [...node.books.map((b) => b.id), ...node.children.flatMap(subtreeBookIds)]
}
function loadedFilePaths(node: CategoryNode): string[] {
  return [...(node.files ?? []).map((f) => f.path), ...node.children.flatMap(loadedFilePaths)]
}
/** A computer folder and its loaded computer subfolders. */
function computerFolderIds(node: CategoryNode): number[] {
  return node.files === undefined ? [] : [node.id, ...node.children.flatMap(computerFolderIds)]
}
/** A catalog folder and its loaded catalog subfolders. */
function catalogFolderIds(node: CategoryNode): number[] {
  return node.files !== undefined ? [] : [node.id, ...node.children.flatMap(catalogFolderIds)]
}
// Catalog folders load when opened (only opened folders' books are known), so an unchecked
// catalog folder is remembered by id: books and subfolders arriving in it come unchecked.
const uncheckedCatalogIds = ref(new Set<number>())
// The books of the loaded catalog folders.
const allBookIds = computed(() => [...new Set(filterRoots.value.flatMap(subtreeBookIds))])
// The panel's own-state set: unchecked computer folders and unchecked catalog folders (ids never clash).
const uncheckedPanelFolderIds = computed(() => new Set([...uncheckedFolderIds.value, ...uncheckedCatalogIds.value]))
const bookCategoryById = computed(() => {
  const map = new Map<number, number>()
  const walk = (node: CategoryNode) => {
    for (const b of node.books) map.set(b.id, node.id)
    node.children.forEach(walk)
  }
  filterRoots.value.forEach(walk)
  return map
})
// ROOT is rebuilt whenever a folder's contents arrive, so these follow every load.
const allFilePaths = computed(() => filterRoots.value.flatMap(loadedFilePaths))
const checkedFilePaths = computed(() => new Set(allFilePaths.value.filter((p) => !uncheckedFilePaths.value.has(p))))

function checkAll() {
  checkedBookIds.value = new Set(allBookIds.value)
  uncheckedFilePaths.value = new Set()
  uncheckedFolderIds.value = new Set()
  uncheckedCatalogIds.value = new Set()
  savedFolderPaths.value = new Set()
  pickedByButton = false
  savedBookIds.clear()
}
function uncheckAll() {
  checkedBookIds.value = new Set()
  uncheckedFilePaths.value = new Set(allFilePaths.value)
  uncheckedFolderIds.value = new Set(filterRoots.value.flatMap(computerFolderIds))
  uncheckedCatalogIds.value = new Set(filterRoots.value.flatMap(catalogFolderIds))
  savedFolderPaths.value = new Set()
  savedBookIds.clear()
}
// From the roots' own boxes (the panel's rules), so unopened folders count too: with nothing opened
// yet the books and files alone would be none, and the box never read "all".
const selectAllState = computed(() => {
  const states = categoryCheckStates(filterRoots.value, checkedBookIds.value, checkedFilePaths.value, uncheckedPanelFolderIds.value)
  const roots = filterRoots.value.map((r) => states.get(r.id) ?? { checked: false, indet: false })
  const all = roots.length > 0 && roots.every((r) => r.checked)
  const some = roots.some((r) => r.checked || r.indet)
  return { checked: all, indet: !all && some }
})

function toggleBook(id: number) {
  savedBookIds.delete(id)
  const next = new Set(checkedBookIds.value)
  if (!next.delete(id)) next.add(id)
  checkedBookIds.value = next
}
function toggleFile(path: string) {
  const next = new Set(uncheckedFilePaths.value)
  if (!next.delete(path)) next.add(path)
  uncheckedFilePaths.value = next
}
function onToggleCategory(node: CategoryNode, on: boolean) {
  const nodePath = pathOf(node)
  if (nodePath) savedFolderPaths.value = new Set([...savedFolderPaths.value].filter((p) => !isSameOrUnder(p, nodePath)))
  const books = new Set(checkedBookIds.value)
  const files = new Set(uncheckedFilePaths.value)
  const folders = new Set(uncheckedFolderIds.value)
  for (const id of subtreeBookIds(node)) { savedBookIds.delete(id); on ? books.add(id) : books.delete(id) }
  for (const path of loadedFilePaths(node)) on ? files.delete(path) : files.add(path)
  for (const id of computerFolderIds(node)) on ? folders.delete(id) : folders.add(id)
  const categories = new Set(uncheckedCatalogIds.value)
  for (const id of catalogFolderIds(node)) on ? categories.delete(id) : categories.add(id)
  uncheckedCatalogIds.value = categories
  checkedBookIds.value = books
  uncheckedFilePaths.value = files
  uncheckedFolderIds.value = folders
}

// A folder opened in the filter loads its contents, as on the UserSpace page. Inside an
// unchecked folder everything arrives unchecked, subfolders included.
async function onExpandNode(node: CategoryNode) {
  await ensureLoaded(node)
  resolveSavedFolders(node.children)
  if (uncheckedCatalogIds.value.has(node.id))
    uncheckedCatalogIds.value = new Set([...uncheckedCatalogIds.value, ...node.children.map((c) => c.id)])
  if (!uncheckedFolderIds.value.has(node.id)) return
  uncheckedFilePaths.value = new Set([...uncheckedFilePaths.value, ...(node.files ?? []).map((f) => f.path)])
  uncheckedFolderIds.value = new Set([...uncheckedFolderIds.value, ...node.children.flatMap(computerFolderIds)])
}
function onCollapseNode(node: CategoryNode) {
  // Unchecked subfolders leave the tree: held by path, as saved ones, until they show again.
  const held = new Set(savedFolderPaths.value)
  const walk = (n: CategoryNode) => { const p = pathOf(n); if (p && uncheckedFolderIds.value.has(n.id)) held.add(p); n.children.forEach(walk) }
  node.children.forEach(walk)
  if (held.size !== savedFolderPaths.value.size) savedFolderPaths.value = held
  unload(node)
}

// ── The filter is remembered: per tab (view state) and for new searches (the last one used) ──
// Stable keys only: files and computer folders by path, catalog folders and books by id. A saved folder
// not opened yet is held by path (savedFolderPaths) until it shows in the tree.
type SavedFilter = { files: string[]; folders: string[]; catalog: number[]; books: number[] }
const LAST_FILTER_KEY = 'userSpace.searchFilter'
const savedFolderPaths = ref(new Set<string>())
/** Saved unchecked books: those not loaded yet arrive unchecked. */
const savedBookIds = new Set<number>()
let filterReady = false
/** The folder button picked the scope: this search's own, never saved as the filter. */
let pickedByButton = false

function resolveSavedFolders(nodes: CategoryNode[]) {
  if (!savedFolderPaths.value.size) return
  const ids = new Set(uncheckedFolderIds.value)
  const left = new Set(savedFolderPaths.value)
  const walk = (n: CategoryNode) => {
    const p = pathOf(n)
    if (p && left.delete(p)) for (const id of computerFolderIds(n)) ids.add(id)
    n.children.forEach(walk)
  }
  nodes.forEach(walk)
  if (left.size === savedFolderPaths.value.size) return
  uncheckedFolderIds.value = ids
  savedFolderPaths.value = left
}
function currentFilter(): SavedFilter {
  const folders = new Set(savedFolderPaths.value)
  const walk = (n: CategoryNode) => {
    const p = pathOf(n)
    if (p && uncheckedFolderIds.value.has(n.id)) folders.add(p)
    n.children.forEach(walk)
  }
  filterRoots.value.forEach(walk)
  const checked = checkedBookIds.value
  return {
    files: [...uncheckedFilePaths.value],
    folders: [...folders],
    catalog: [...uncheckedCatalogIds.value],
    books: [...new Set([...savedBookIds, ...allBookIds.value.filter((id) => !checked.has(id))])],
  }
}
function applyFilter(f: SavedFilter) {
  uncheckedFilePaths.value = new Set(f.files)
  uncheckedCatalogIds.value = new Set(f.catalog)
  const off = new Set(f.books)
  f.books.forEach((id) => savedBookIds.add(id))
  checkedBookIds.value = new Set([...checkedBookIds.value].filter((id) => !off.has(id)))
  savedFolderPaths.value = new Set(f.folders)
  resolveSavedFolders(filterRoots.value)
}
async function restoreFilter() {
  const own = (await tabStore.getTabViewState(stateId))?.userSpaceSearchFilter
  const saved = own ?? lsGet<SavedFilter>(LAST_FILTER_KEY)
  if (saved) applyFilter(saved)
  filterReady = true
}
// A folder picked with the folder button is this search's own choice: not saved as the filter.
let saving = Promise.resolve()
watchDebounced([uncheckedFilePaths, uncheckedFolderIds, uncheckedCatalogIds, checkedBookIds, savedFolderPaths], () => {
  if (!filterReady || pickedByButton) return
  const f = currentFilter()
  lsSet(LAST_FILTER_KEY, f)
  // chained: two saves never land out of order
  saving = saving.then(async () => {
    const existing = (await tabStore.getTabViewState(stateId)) ?? {}
    await tabStore.setTabViewState(stateId, { ...existing, userSpaceSearchFilter: f })
  }).catch((e) => logError('user-space search: save filter', e))
}, { debounce: 300 })

// Books of roots added or removed, and of catalog folders loaded, follow: new ones arrive
// checked unless their folder was unchecked.
watch(allBookIds, (ids, before) => {
  const prev = new Set(before ?? [])
  const added = ids.filter((id) => !prev.has(id) && !savedBookIds.has(id) && !uncheckedCatalogIds.value.has(bookCategoryById.value.get(id) ?? NaN))
  const kept = new Set(ids)
  checkedBookIds.value = new Set([...[...checkedBookIds.value].filter((id) => kept.has(id)), ...added])
})

// ── @ filter: files under the UserSpace roots, by name (Core UserSpaceSearch, its file half) ──
// The folder search reads files only, so catalog books are not offered. A file's row in the
// panel's list is a SearchBook with a negative id (never a catalog id), kept per path.
const atFilters = ref<string[]>([])
const atFiles = shallowRef<{ path: string; id: number }[]>([])
const uncheckedAtPaths = ref(new Set<string>())
const atIdByPath = new Map<string, number>()
const atPathById = new Map<number, string>()
/** Bumped when a path gets its row id (the maps are plain). */
const atRowsVersion = ref(0)
let atResolving: Promise<void> = Promise.resolve()
let atGeneration = 0

function folderOfPath(path: string): string {
  return path.substring(0, Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')))
}
function atRow(path: string, title?: string, folder?: string): SearchBook {
  let id = atIdByPath.get(path)
  if (id === undefined) {
    id = -(atIdByPath.size + 1)
    atIdByPath.set(path, id)
    atPathById.set(id, path)
    atRowsVersion.value++
  }
  return { id, title: title || fileName(path), authors: '', parentPath: folder || folderOfPath(path) }
}
function folderRoots(): UserSpaceSearchRoot[] {
  return filterRoots.value.map((r) => pathOf(r)).filter((p): p is string => !!p).map((folder) => ({ folder }))
}
async function matchFiles(token: string, isStale: () => boolean = () => false): Promise<SearchBook[] | null> {
  const roots = folderRoots()
  if (!roots.length || !token.trim()) return []
  const res = await userSpaceSearch(token.trim(), roots)
  if (isStale()) return null
  return (res.hits ?? []).filter((h) => h.filePath).map((h) => atRow(h.filePath, h.title, h.displayFolder))
}
function setAtFilters(tokens: string[]) {
  atFilters.value = tokens
  // No tokens: their rows and boxes go, so the maps hold only what the current tokens matched.
  if (!tokens.length) {
    atIdByPath.clear()
    atPathById.clear()
    atRowsVersion.value++
    uncheckedAtPaths.value = new Set()
  }
  const mine = ++atGeneration
  atResolving = (async () => {
    try {
      const per = await Promise.all(tokens.map((t) => matchFiles(t)))
      if (mine !== atGeneration) return
      const seen = new Set<number>()
      const files: { path: string; id: number }[] = []
      for (const row of per.flatMap((rows) => rows ?? [])) {
        if (seen.has(row.id)) continue
        seen.add(row.id)
        files.push({ path: atPathById.get(row.id)!, id: row.id })
      }
      atFiles.value = files
    } catch (e) {
      logError('user space search: @ filter', e)
    }
  })()
}
// The panel's boxes: catalog books plus the @ list's checked files.
const panelCheckedIds = computed(() => {
  const ids = new Set(checkedBookIds.value)
  void atRowsVersion.value
  for (const [id, path] of atPathById) if (!uncheckedAtPaths.value.has(path)) ids.add(id)
  return ids
})
function onToggleBook(id: number) {
  const path = atPathById.get(id)
  if (path === undefined) return toggleBook(id)
  const next = new Set(uncheckedAtPaths.value)
  if (!next.delete(path)) next.add(path)
  uncheckedAtPaths.value = next
}
function onCheckVisible(ids: number[]) {
  const next = new Set(uncheckedAtPaths.value)
  for (const id of ids) {
    const path = atPathById.get(id)
    if (path !== undefined) next.delete(path)
  }
  uncheckedAtPaths.value = next
}
function onNavigateToBook(id: number) {
  const path = atPathById.get(id)
  if (path !== undefined) void openHit(path, 0)
}

// ── Results filter: after a search the panel shows the folders of the files found ──
// Its boxes are the filter itself (see "The filter after a search").
const pathDisplay = useLocalPathDisplayStore()
const resultsMode = computed(() => { void folderSearch.version.value; return searched.value && folderSearch.results.value.totalHits > 0 })

// The results are the service's packed chunks, held and cached as they came (folderSearchResults.ts): the hits of the files inside
// the filter's current scope are the rows. A scope change re-reads them from the chunks, once; a poll adds only its new hits.
const shownResultPaths = computed(() => { void folderSearch.version.value; return folderSearch.results.value.shownFiles })
const shownHitCount = computed(() => { void folderSearch.version.value; return folderSearch.results.value.shownHitCount })
const resultCount = computed(() => { void folderSearch.version.value; return folderSearch.results.value.fileCount })
/** Folders whose Hebrew names were asked for in this search. */
const askedFolders = new Set<string>()
/** The result tree's folder ids, for one search. */
let resultFolderIds: FolderIds = new Map()
let seenFiles = 0
let seenGeneration = -1

/** Hebrew names of the Torat Emet folders on the paths of the files found (display only). */
function askFolderNames() {
  if (folderSearch.generation.value !== seenGeneration) {
    seenGeneration = folderSearch.generation.value
    askedFolders.clear()
    resultFolderIds = new Map()
    seenFiles = 0
  }
  const paths = folderSearch.results.value.allPaths()
  const newFolders: string[] = []
  for (; seenFiles < paths.length; seenFiles++) {
    for (let folder = folderOfPath(paths[seenFiles]!); folder.length > 3 && !askedFolders.has(folder); folder = folderOfPath(folder)) {
      askedFolders.add(folder)
      newFolders.push(folder)
    }
  }
  if (newFolders.length) void pathDisplay.request(newFolders.map((path) => ({ path, isFolder: true })))
}
watch(() => folderSearch.version.value, askFolderNames)
// The scope object is remade whenever the tree it reads changes (a folder opened, loaded); only a
// real change of scope re-reads the results.
let matcherKey: string | null = null
watch(scope, (s) => {
  const key = scopeKey(s)
  if (key === matcherKey) return
  matcherKey = key
  folderSearch.setScope(scopeMatcher(s))
}, { immediate: true })

// The result tree: built only while the filter panel is open (it is what the panel draws).
const resultTree = computed(() => {
  void folderSearch.version.value
  const paths = isFilterOpen.value && resultsMode.value ? folderSearch.results.value.allPaths() : []
  return buildFolderSearchResultTree(paths, {
    folderTitle: (p) => pathDisplay.titleOf(p, true),
    fileTitle: (p) => pathDisplay.titleOf(p, false),
  }, resultFolderIds, scope.value.folders)
})
const resultSelectAll = computed(() => {
  const shown = shownResultPaths.value.size
  return { checked: shown > 0 && shown === resultCount.value, indet: shown > 0 && shown < resultCount.value }
})

// The result tree's boxes change the same scope: a file by path, a folder by path.
function onPanelToggleFile(path: string) {
  toggleFile(path)
}
function onPanelToggleCategory(node: CategoryNode, on: boolean) {
  if (!resultsMode.value) return onToggleCategory(node, on)
  const folder = resultTree.value.folderPathOf(node)
  if (!folder) return
  const folders = new Set(uncheckedResultFolders.value)
  const files = new Set(uncheckedFilePaths.value)
  if (on) {
    for (const f of [...folders]) if (isSameOrUnder(f, folder)) folders.delete(f)
    for (const f of [...files]) if (isSameOrUnder(f, folder)) files.delete(f)
  } else folders.add(folder)
  uncheckedResultFolders.value = folders
  uncheckedFilePaths.value = files
}
function onPanelExpand(node: CategoryNode) {
  if (!resultsMode.value) void onExpandNode(node)
}
function onPanelCollapse(node: CategoryNode) {
  if (!resultsMode.value) onCollapseNode(node)
}
function onPanelCheckAll() {
  uncheckedResultFolders.value = new Set()
  // After a search of a picked folder, "all" is that folder: the User Space folders stay as they are
  // (re-checking them would widen the search to all of them).
  if (resultsMode.value && pickedNode.value) {
    const picked = pickedNode.value
    const folders = new Set(uncheckedFolderIds.value)
    for (const id of computerFolderIds(picked)) folders.delete(id)
    uncheckedFolderIds.value = folders
    const pickedPath = pathOf(picked)
    if (pickedPath) uncheckedFilePaths.value = new Set([...uncheckedFilePaths.value].filter((p) => !isSameOrUnder(p, pickedPath)))
    return
  }
  checkAll()
}
function onPanelUncheckAll() {
  uncheckAll()
}

// An option changed after a search (word signs, distance, order): the same words are searched again under it.
watchDebounced(
  () => [allWords.value, perWord.value, maxWordDistance.value, requireOrdered.value] as const,
  () => {
    if (searched.value && folderSearch.query.value) void startSearch(folderSearch.query.value)
  },
  { debounce: 600, deep: true },
)

// A filter change after a search: a wider scope searches what it adds; a narrower one only hides.
watchDebounced(
  () => scopeKey(scope.value),
  (key) => {
    if (!searched.value || !folderSearch.query.value || key === searchedKey) return
    searchedKey = key
    const { folders, skipped } = scope.value
    if (folderSearch.covers(folders, skipped)) return
    void folderSearch.extend(folders, skipped)
  },
  { debounce: 300 },
)

// ── Results persistence (the library search's model) ──────────────────────────
// The hits are cached in IndexedDB as they stream (folderSearchCacheStore) and the scroll place is saved with the tab: a tab
// switched back to, a reload or a restart shows the results at once, where the reader was. Until the filter is touched the results
// stay inside the scope they were searched in.
// Tab ids restart at 1 in every workspace, so both keys carry the workspace's storage id.
const mirrorOwner = `${useWorkspaceStore().storageId}:${tabId}`
const scrollMirrorKey = `folder-search.scroll:${mirrorOwner}`
const queryMirrorKey = `folder-search.query:${mirrorOwner}`   // the searched text, written synchronously so a returning page shows it at once
const restoredScroll = ref<{ i: number; o: number } | null>(null)

let restoredFilterKey = ''

/** A new search (or none): the saved place belonged to the old results. */
function forgetScroll() {
  restoredScroll.value = null
  lsDelete(scrollMirrorKey)
}

async function saveScroll(pos: { scrollIndex: number; scrollOffset: number }) {
  // synchronous mirror first: it lands even when this runs during teardown and the async write below never commits
  lsSet(scrollMirrorKey, { i: pos.scrollIndex, o: pos.scrollOffset })
  const existing = (await tabStore.getTabViewState(stateId)) ?? {}
  tabStore.setTabViewState(stateId, { ...existing, searchScrollIndex: pos.scrollIndex, searchScrollOffset: pos.scrollOffset })
}

// A fresh navigation to this page (not Back/Forward, not a tab switch) starts blank.
const startFresh = tabStore.consumeFreshSearch(tabId)
restoring.value = !startFresh && !tabStore.tabs.find((t) => t.id === tabId)?.userSpaceSearchBlank
// The searched text is in the input from the first frame (the saved results come after, asynchronously).
if (restoring.value) searchQuery.value = lsGet<string>(queryMirrorKey) ?? ''
// Text typed but not searched before a tab switch comes back too (issue #416); a fresh navigation starts blank.
// Always registered: its unmount save also replaces a draft left from before a fresh navigation.
const savedDraft = useTabText('folder-search', searchQuery, { restore: false, tabId, persist: true })
const typedDraft = startFresh ? undefined : savedDraft
if (typedDraft) searchQuery.value = typedDraft

async function restoreResults() {
  try {
    await restoreSavedResults()
  } finally {
    restoring.value = false
  }
}

async function restoreSavedResults() {
  if (startFresh || tabStore.tabs.find((t) => t.id === tabId)?.userSpaceSearchBlank) return
  const saved = await tabStore.getTabViewState(stateId)
  const mirror = lsGet<{ i: number; o: number }>(scrollMirrorKey)
  if (saved?.searchSortOrder === 'relevance') {
    sortFromSavedState = true
    sortOrder.value = 'relevance'
    folderSearch.setOrder('relevance')   // before the results come back, so the saved scroll place points at the same rows
  }
  if (mirror) restoredScroll.value = mirror
  else if (saved?.searchScrollIndex != null) restoredScroll.value = { i: saved.searchScrollIndex, o: saved.searchScrollOffset ?? 0 }
  const search = await folderSearch.restore()
  if (!search) { restoredScroll.value = null; return }
  searchQuery.value = typedDraft ?? search.typed
  searched.value = true
  const searchedScope = { folders: search.folders, skipped: search.skipped }
  restoredFilterKey = scopeKey(currentScope())
  searchedKey = scopeKey(searchedScope)
  restoredScope.value = searchedScope
  askFolderNames()
}
// The reader's own filter (a box changed) takes over from the scope the results were searched in.
watch(() => scopeKey(currentScope()), (key) => {
  if (folderSearch.restored.value && key !== restoredFilterKey) folderSearch.restored.value = false
})

onMounted(async () => {
  try {
    await load()
    checkAll()
    await restoreFilter()
  } catch (error) {
    restoring.value = false   // the options card must show even when the load failed
    throw error
  }
  await restoreResults()
  // Focus only now: while restoring, the options card (and the bar in it) is hidden, and a hidden
  // input takes no focus. nextTick = the render that shows it again.
  await nextTick()
  // A restored term is one already searched: select it so typing replaces it (as on the library search).
  searchBarRef.value?.focus({ silent: true, selectAll: !!searchQuery.value })
})
</script>

<template>
  <div class="us-search-page">
  <FullTextSearchLayout
    ref="layoutRef"
    :show-options-card="showOptionsCard"
    :is-options-open="isOptionsOpen"
    :is-filter-open="isFilterOpen"
    :options-binding="optionsPanel"
    :card-filter-label="$t('userSpace.folderSearchFilter')"
    :card-filter-active="atFilters.length > 0"
    dock-filter-button
    :dock-filter-active="!restoring && (atFilters.length > 0 || (resultsMode ? shownResultPaths.size : checkedBookIds.size + checkedFilePaths.size) > 0)"
    @close-options="isOptionsOpen = false"
    @toggle-filter="isFilterOpen = !isFilterOpen"
    @bar-in-card="searchBarRef?.focus({ silent: true })"
    :instance-key="`us-${tabId}`"
    :options-extra-tab-label="$t('userSpace.folderIndex.tabIndexes')"
  >
    <template #options-extra>
      <UserSpaceFolderIndexPanel :computer-roots="computerRoots" />
    </template>
    <template #bar>
      <FullTextSearchBar
        ref="searchBarRef"
        v-model:search-query="searchQuery"
        v-model:sort-order="sortOrder"
        :is-searching="folderSearch.running.value"
        :result-count="shownHitCount"
        :sort-options="sortOptions"
        sort-while-searching
        :total-result-count="0"
        show-folder-search
        history-key="user-space-search"
        :results-keydown="onResultsKeydown"
        :filter-count="restoring ? 0 : resultsMode ? shownResultPaths.size : checkedBookIds.size + checkedFilePaths.size"
        :at-filter-count="atFilters.length"
        :is-options-open="isOptionsOpen"
        :is-options-active="isOptionsActive"
        :show-options-toggle="!showOptionsCard"
        :show-filter-toggle="false"
        @search="onSearch"
        @folder-search="onFolderSearch"
        @cancel="folderSearch.cancel()"
        @clear="onClear"
        @toggle-filter="isFilterOpen = !isFilterOpen"
        @toggle-options="isOptionsOpen = !isOptionsOpen"
      />
    </template>
    <template #results>
      <div class="folder-search">
        <ConfirmDialog
          v-if="folderSearch.conflict.value"
          :title="$t('userSpace.folderSearchBusyTitle')"
          :desc="$t('userSpace.folderSearchBusyDesc', { query: folderSearch.conflict.value.running })"
          :confirm-label="$t('userSpace.folderSearchBusyStop')"
          :cancel-label="$t('userSpace.folderSearchBusyKeep')"
          enter-action="cancel"
          @confirm="folderSearch.answerConflict(true)"
          @cancel="folderSearch.answerConflict(false)"
        />
        <SearchBanner v-if="!searched" severity="info" :dismissible="false" :message="$t('userSpace.folderSearchHint')" />
        <SearchBanner v-if="folderSearch.error.value" severity="error" :dismissible="false" :message="folderSearch.error.value" />
        <SearchBanner v-if="indexNotice" severity="info" :dismissible="false" :message="indexNotice" />
        <SearchStageRow v-if="searched" split>
          <span>{{ shownHitCount ? $t('userSpace.folderSearchFound', { n: shownHitCount.toLocaleString() }) : '' }}</span>
          <span v-if="folderSearch.filesSearched.value">{{ $t('userSpace.folderSearchFilesSearched', { n: folderSearch.filesSearched.value.toLocaleString() }) }}</span>
        </SearchStageRow>
        <FolderTextSearchResultsList
          ref="resultsListRef"
          :zoom="zoom"
          v-if="resultsMode"
          :results="folderSearch.results.value"
          :version="folderSearch.version.value"
          :generation="folderSearch.generation.value"
          :place-kept-in="folderSearch.placeKeptIn.value"
          :query="folderSearch.query.value"
          :is-searching="folderSearch.running.value"
          :initial-index="restoredScroll?.i"
          :initial-offset-px="restoredScroll?.o"
          @open="openHit"
          @search-again="(path) => folderSearch.searchAgain(path, () => startSearch(folderSearch.query.value))"
          @save-scroll="saveScroll"
        />
      </div>
    </template>
    <template #filter>
      <FullTextSearchFilterPanel
        ref="filterPanelRef"
        :nodes="resultsMode ? resultTree.roots : filterRoots"
        :checked-book-ids="panelCheckedIds"
        :checked-file-paths="resultsMode ? shownResultPaths : checkedFilePaths"
        :unchecked-folder-ids="resultsMode ? undefined : uncheckedPanelFolderIds"
        :category-totals="resultsMode ? resultTree.totals : undefined"
        :select-all-state="resultsMode ? resultSelectAll : selectAllState"
        :title-search="matchFiles"
        :result-counts="noResultCounts"
        :at-filters="atFilters"
        @update:at-filters="setAtFilters"
        @toggle-book="onToggleBook"
        @check-visible="onCheckVisible"
        @navigate-to-book="onNavigateToBook"
        @toggle-file="onPanelToggleFile"
        @toggle-category="onPanelToggleCategory"
        @expand-node="onPanelExpand"
        @collapse-node="onPanelCollapse"
        @check-all="onPanelCheckAll"
        @uncheck-all="onPanelUncheckAll"
        @close="isFilterOpen = false"
      />
    </template>
    <template #overlay>
      <FullTextSearchIndexingOverlay v-if="indexProgress.shown.value" :state="indexProgress.state.value">
        <template #message>{{ $t(`userSpace.folderIndex.progress.${indexProgress.stage.value ?? 'done'}`) }}</template>
        <template #count>{{ indexProgress.count.value }}</template>
      </FullTextSearchIndexingOverlay>
    </template>
  </FullTextSearchLayout>
  </div>
</template>

<style scoped>
.us-search-page {
  flex: 1;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.folder-search {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
</style>
