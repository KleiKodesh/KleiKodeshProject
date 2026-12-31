<script setup lang="ts">
import { useTabText } from '@/composables/useTabText'
import { ref, shallowRef, computed, nextTick, onMounted, watch } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useIsInNavSidePanel } from '@/layout/useNavSidePanel'
import { watchDebounced } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useOpenSearchResult } from '@/composables/useOpenSearchResult'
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
import type { FullTextSearchResult, FullTextSearchSortOrder } from '@/features/full-text-search/fullTextSearchTypes'
import { useUserSpace } from './useUserSpace'
import { useFolderTextSearch } from './useFolderTextSearch'
import { bookIdOfPath, catalogBookPath, catalogFolderPath, categoryIdOfPath, isCatalogPath } from './catalogPaths'
import { bookHitDestination } from '@/features/full-text-search/bookHitDestination'
import { getBookCategoryChains } from '@/webview-host/seforimApi'
import { navigatesDestinationsInPlace, pickFolder, userSpaceSearch, type UserSpaceSearchRoot } from '@/webview-host/bridge'
import { lsDelete, lsGet, lsSet } from '@/utils/persistence'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { parseSearchQuery } from '@/features/full-text-search/useFullTextSearchFilters'
import { summaryBook, type SearchBook } from '@/stores/bookSummaries'
import { logError } from '@/utils/errorLog'
import { folderHitCounts, foldersAbove, treeFoldersAbove } from './folderFilterTree'
import { categoryCheckStates } from '@/features/full-text-search/fullTextSearchFilterTree'
import { isSameOrUnder, norm, scopeKey, scopeMatcher, type SearchScope } from './folderSearchScope'
import { useTabStore } from '@/stores/tabStore'
import { searchPageStateId } from '@/stores/tabStatePersistence'
import FolderTextSearchResultsList from './FolderTextSearchResultsList.vue'
import SearchStageRow from '@/features/full-text-search/SearchStageRow.vue'
import { useSearchResultsKeyboard } from '@/features/full-text-search/useSearchResultsKeyboard'
import { useOptionsPanelBinding } from '@/features/full-text-search/useOptionsPanelBinding'
import { useZoomHandler, ZOOM_CONFIG } from '@/composables/useZoom'
import { useLocalFileStore } from '@/stores/localFileStore'
import UserSpaceFolderIndexPanel from './UserSpaceFolderIndexPanel.vue'
import FolderIndexLocationChoice from './FolderIndexLocationChoice.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import { useUserSpaceIndexes } from './useUserSpaceIndexes'
import { filterRootsOf } from './userSpaceIndexRules'
import { useUserSpaceStore, userSpaceRootKey } from '@/stores/userSpaceStore'

/**
 * Full-text search over UserSpace: the library search's page (same frame, bar, options and
 * filter panel), with UserSpace's folders in the filter instead of the whole catalog, and the results in their order. Its catalog
 * folders are searched in the library's index (catalogFolderSearch.ts). A computer folder without a built index is
 * listed unchecked, and checked once its index is built; checked by the user before that, its files are read one by one.
 *
 * The first visit with no index asks, as the HebrewBooks search does, whether to build one and where to keep it, and ends on that tab.
 * The options panel's third tab "index management" (UserSpaceFolderIndexPanel): folders with a full-text index.
 * A search of folders an index covers goes through the index (useFolderTextSearch); the indexes' status is
 * held while this page lives (useUserSpaceIndexes). PDF texts are extracted by the service itself.
 */

const paneNavigation = usePaneNavigation()
const hostWindow = useHostWindow()
const inSidePanel = useIsInNavSidePanel()
const { placeFor, openSearchResult } = useOpenSearchResult()
const tabId = paneNavigation.activeTabId
const stateId = searchPageStateId('us', tabId, navigatesDestinationsInPlace)
const settings = useSettingsStore()
// `pathOf`: a folder as the search names it, a catalog folder too (catalogPaths.ts)
const { ROOT, ensureLoaded, unload, load, searchPathOf: pathOf, catalogRootsRead, folderNode, rootKeyOf } = useUserSpace()
const userSpaceStore = useUserSpaceStore()
/** The folder the folder button picked, shown on top of the filter tree; null = none. */
const pickedNode = shallowRef<CategoryNode | null>(null)
/** A root's folder; one whose drive is not connected: where it was last seen. */
function rootPath(node: CategoryNode): string | undefined {
  const root = userSpaceStore.roots.find((r) => userSpaceRootKey(r) === rootKeyOf(node))
  return pathOf(node) ?? (root?.kind === 'computer' ? root.path : undefined)
}
/** One string, so a status frame that changes no folder rebuilds nothing. */
const builtIndexes = computed(() => folderIndexes.value.filter((i) => i.lastPassUtcMs > 0).map((i) => i.folder).join('\n'))
const builtIndexFolders = computed(() => builtIndexes.value.split('\n').filter(Boolean))
/** The UserSpace folders in their order, computer folders with an index or without; none before the indexes are known. */
const listedRoots = computed(() => (indexesLoaded.value ? filterRootsOf(ROOT.value.children, rootPath) : []))
/** Its first index is not built yet (or it has none). A catalog folder is in the library's index. */
function lacksIndex(root: CategoryNode): boolean {
  const path = rootPath(root)
  return !path || (!isCatalogPath(path) && !builtIndexFolders.value.some((f) => isSameOrUnder(path, f)))
}
/** The filter tree's top rows: the picked folder, then the UserSpace folders (one inside the picked folder is reached through it). */
const filterRoots = computed(() => {
  const picked = pickedNode.value
  const pickedPath = picked && pathOf(picked)
  if (!picked || !pickedPath) return listedRoots.value
  return [picked, ...listedRoots.value.filter((r) => !isSameOrUnder(rootPath(r) ?? '', pickedPath))]
})
const folderSearch = useFolderTextSearch(tabId)
const tabStore = useTabStore()
const localFileStore = useLocalFileStore()
const { t } = useI18n()
// Held while the page lives: the indexes' status; their builds show as the library search's progress bar.
const { indexes: folderIndexes, userIndexes, loaded: indexesLoaded, refresh: refreshIndexes, adoptIndexedFolders, isIndexed, indexFolder } = useUserSpaceIndexes()
const indexProgress = useFolderIndexProgress(userIndexes)
/** The UserSpace computer folders, all listed in the index management tab. */
const computerRoots = computed(() => ROOT.value.children.flatMap((n) => {
  const path = rootPath(n)
  return path && !isCatalogPath(path) ? [{ path, offline: !!n.offline }] : []
}))
/** Nothing to search: no folder has a built index and none is checked. */
const nothingIndexed = computed(() => filterKnown.value && indexesLoaded.value
  && filterRoots.value.every((r) => r !== pickedNode.value && lacksIndex(r) && uncheckedFolderIds.value.has(r.id)))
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
  { value: 'catalogOrder' as const, label: t('userSpace.folderSearchSortFolders') },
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

// ── First visit with no index: the question the HebrewBooks search asks (build it? where to keep it?) ──
const askSetup = computed(() => indexesLoaded.value && !restoring.value && !searched.value
  && !userIndexes.value.length && !settings.userSpaceIndexLocationAsked)
// Whoever has an index is past the question: removing the last one later does not bring it up.
watch(() => indexesLoaded.value && userIndexes.value.length > 0, (has) => { if (has) settings.userSpaceIndexLocationAsked = true }, { immediate: true })
/** The question was just answered: the page shows the index management tab. */
const setupAnswered = ref(false)
const setupError = ref<{ message: string; details: string } | null>(null)
function endSetup() {
  setupAnswered.value = true
  settings.userSpaceIndexLocationAsked = true
}
/** The place was chosen: the UserSpace computer folders get their indexes (built in the background). */
async function buildIndexes() {
  endSetup()
  await filterRead   // the folders were read
  for (const { path, offline } of computerRoots.value) {
    if (offline || isIndexed(path)) continue
    try {
      await indexFolder(path)
    } catch (e) {
      logError(`user-space search: index ${path}`, e)
      setupError.value = { message: t('userSpace.folderIndex.addFailed', { folder: path }), details: e instanceof Error ? e.message : String(e) }
    }
  }
}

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

// "words @name @name" as on the library search: the @ tokens pick files by name (the panel's @ field).
async function onSearch(q: string) {
  await filterRead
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
  await filterRead   // the listed folders are unchecked below, so they must be known
  // The picked folder is checked, everything else goes unchecked. Inside a listed UserSpace folder it is that tree's own
  // row (one row a folder); any other folder joins the filter tree on top.
  lastMoveAttempt = ''
  const listed = await listedFolder(folder)
  const node = listed ?? folderNode(folder)
  pickedByButton = true
  pickedNode.value = listed ? null : node
  uncheckAll()
  onToggleCategory(node, true)
  // No query typed yet: the folder is only picked (it shows in the filter); the search comes with the query.
  if (q.trim()) void startSearch(q)
}
/** The folder's row under the listed UserSpace folders, opening each folder on the way; null when none lists it. */
async function listedFolder(folder: string): Promise<CategoryNode | null> {
  const holds = (n: CategoryNode) => { const p = pathOf(n); return !!p && isSameOrUnder(folder, p) }
  // the innermost: an indexed folder inside one without an index has a row of its own
  let node = listedRoots.value.filter(holds).sort((a, b) => pathOf(b)!.length - pathOf(a)!.length)[0]
  while (node && norm(pathOf(node) ?? '') !== norm(folder)) {
    await ensureLoaded(node)
    node = node.children.find(holds)
  }
  return node ?? null
}
let lastMoveAttempt = ''
/** A listed UserSpace folder now holds the picked one: the pick moves from the top to its own row there, its boxes kept. */
async function movePickUnderItsRoot() {
  const picked = pickedNode.value
  const path = picked && pathOf(picked)
  if (!picked || !path) return
  // Once per pick and list of folders: a folder that cannot be read is not read again on every change its own read causes.
  const attempt = [path, ...listedRoots.value.map(rootPath)].join('\n')
  if (attempt === lastMoveAttempt) return
  lastMoveAttempt = attempt
  if (!(await listedFolder(path)) || pickedNode.value !== picked) return
  const files = new Set(uncheckedFilePaths.value)
  const folders = new Set(uncheckedFolderIds.value)
  // An unchecked folder above it is opened now: what else is in it is unchecked by its own mark.
  let isInUnchecked = false
  for (const above of treeFoldersAbove(listedRoots.value, path, pathOf)) {
    isInUnchecked = folders.delete(above.id) || isInUnchecked
    if (!isInUnchecked) continue
    for (const file of [...(above.files ?? []).map((f) => f.path), ...bookPaths(above)]) files.add(file)
    for (const child of above.children) if (!isSameOrUnder(path, pathOf(child) ?? '')) searchFolderIds(child).forEach((id) => folders.add(id))
  }
  uncheckedFilePaths.value = files
  uncheckedFolderIds.value = folders
  pickedNode.value = null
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
/** The scope a restored tab's results were searched in: stands in for the filter until the reader touches it. */
const restoredScope = ref<SearchScope | null>(null)
const scope = computed<SearchScope>(() => (folderSearch.restored.value && restoredScope.value ? restoredScope.value : searchScope()))

let searchedKey = ''
async function startSearch(term: string) {
  await filterRead   // before it the scope is not whole
  // The options panel's choices reach the service as query syntax, as on the library search (applyWordOptions).
  const sent = applyWordOptions(term.replace(/\|/g, ' | '), allWords.value, perWord.value)
  const options = { query: sent, maxWordDistance: maxWordDistance.value, requireOrdered: requireOrdered.value }
  // One search runs at a time: another tab's different one is stopped or kept by the user's answer, before this page changes anything.
  if (!(await folderSearch.admit(term, options))) return
  searched.value = true
  lsSet(queryMirrorKey, term)
  tabStore.updateTabWithoutHistory(tabId, { userSpaceSearchBlank: undefined })   // no longer blank: a reload restores this search
  forgetScroll()
  const { folders, skipped } = searchScope()
  searchedKey = scopeKey({ folders, skipped })
  void folderSearch.start(term, folders, skipped, options, atFilters.value.length > 0)
}


/** The checked roots, and what the user unchecked under them (folders by path, files by path). */
function searchScope(): SearchScope {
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
  // An unchecked row inside a checked folder that is another row.
  for (const root of filterRoots.value) {
    const path = pathOf(root)
    if (path && uncheckedFolderIds.value.has(root.id) && folders.some((f) => isSameOrUnder(path, f))) skipped.push(path)
  }
  const walk = (node: CategoryNode) => {
    const path = pathOf(node)
    if (path && uncheckedFolderIds.value.has(node.id)) skipped.push(path)
    else node.children.forEach(walk)
  }
  filterRoots.value.forEach((root) => root.children.forEach(walk))
  // Saved unchecked folders not opened yet (not in the tree): skipped all the same.
  skipped.push(...savedFolderPaths.value)
  // Only what lies in a searched folder: a mark in an unchecked folder must not hide an indexed folder inside it (its own row).
  return { folders, skipped: skipped.filter((s) => folders.some((f) => isSameOrUnder(s, f))) }
}

/** Opens a catalog book at the hit's line, at its place, as the library search does. */
async function openBookHit(hit: FullTextSearchResult, openInNewTab = false) {
  const place = placeFor(openInNewTab)
  const keepFocus = inSidePanel || place === 'split'
  const targetTabId = paneNavigation.openTargetTabId   // the lookup below awaits, and the active tab may change meanwhile
  const search = folderSearch.searchedWith()
  try {
    const destination = await bookHitDestination(hit, {
      query: folderSearch.query.value, matchedTermsOf: folderSearch.matchedTermsOf,
      maxWordDistance: search?.maxWordDistance ?? maxWordDistance.value, requireOrdered: search?.requireOrdered ?? false, keepFocus,
    })
    if (destination && openSearchResult(place, destination, { targetTabId }) && keepFocus) focusField()
  } catch (e) {
    logError('user-space search: open a book', e)
  }
}
/** The opened page took the focus: it goes back to the search field. */
function focusField() {
  void nextTick(() => hostWindow.requestAnimationFrame(() => searchBarRef.value?.focus({ silent: true })))
}
function openBook(bookId: number) {
  const place = placeFor(false)
  if (openSearchResult(place, { title: summaryBook(bookId).title, route: '/book-view', bookId }) && (inSidePanel || place === 'split')) focusField()
}

function fileName(path: string): string {
  return path.substring(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1)
}

/** Opens the file in FastDocView at the hit paragraph (a PDF page hit: the PDF reader at the page), at its place (useOpenSearchResult placeFor). */
function openHit(path: string, blockIndex: number, isNote = false, isPdfPage = false, openInNewTab = false) {
  const place = placeFor(openInNewTab)
  // The results stay beside the opened file (side panel, split view): the reader keeps working in them.
  const keepFocus = inSidePanel || place === 'split'
  const name = fileName(path)
  const dot = name.lastIndexOf('.')
  const title = dot > 0 ? name.substring(0, dot) : name
  // The search's query goes in the opened file's search bar, so the hit shows marked (the bar reads the same query language).
  const searched = folderSearch.searchedWith()
  const file = { title, localFileName: name, localFilePath: path }
  const shown = isPdfPage
    ? openSearchResult(
        place,
        { ...file, route: '/pdf-view', pdfInitialPage: blockIndex, pdfInitialSearch: searched ? { ...searched, keepFocus } : undefined },
        { opened: (id) => void localFileStore.restoreTab(id) },
      )
    : openSearchResult(place, {
        ...file, route: '/fast-doc-view',
        fastDocViewInitialHit: { blockIndex, search: searched ? { ...searched, inNotes: isNote, keepFocus } : undefined },
      })
  // The opened page took the focus, so it goes back to the search field (not from the unsaved-PDF question).
  if (keepFocus && shown) focusField()
}

// ── Filter: every file in the folders, checked by default where an index is built ────────────
// Files are kept as what the user UNCHECKED, by path:
// a computer folder's files exist only while it is open, and closing and reopening it must
// not bring back files the user had unchecked.
const uncheckedFilePaths = ref(new Set<string>())
/** Unchecked folders, by node id - an unopened folder has no files to say so. */
const uncheckedFolderIds = ref(new Set<number>())
/** A catalog folder's own books, by the path the search knows each by; none for a computer folder. */
function bookPaths(node: CategoryNode): string[] {
  const path = pathOf(node)
  return path && isCatalogPath(path) ? node.books.map((b) => catalogBookPath(path, b.id)) : []
}

/** Its subfolders, less those with a top row of their own: they have their own box. */
function ownChildren(node: CategoryNode): CategoryNode[] {
  return node.children.filter((child) => !filterRoots.value.includes(child))
}
function loadedFilePaths(node: CategoryNode): string[] {
  return [...(node.files ?? []).map((f) => f.path), ...bookPaths(node), ...ownChildren(node).flatMap(loadedFilePaths)]
}
/** A folder and its loaded subfolders. */
function searchFolderIds(node: CategoryNode): number[] {
  return [node.id, ...ownChildren(node).flatMap(searchFolderIds)]
}
// ROOT is rebuilt whenever a folder's contents arrive, so these follow every load.
const allFilePaths = computed(() => filterRoots.value.flatMap(loadedFilePaths))
const checkedFilePaths = computed(() => new Set(allFilePaths.value.filter((p) => !uncheckedFilePaths.value.has(p))))

/** The loaded catalog books, by id. */
const loadedBooks = computed(() => new Map(allFilePaths.value.flatMap((path) => {
  const id = bookIdOfPath(path)
  return id === null ? [] : [[id, path] as const]
})))
const checkedBooks = computed(() => new Set([...loadedBooks.value].filter(([, path]) => !uncheckedFilePaths.value.has(path)).map(([id]) => id)))

function checkAll() {
  uncheckedFilePaths.value = new Set()
  uncheckedFolderIds.value = new Set()
  savedFolderPaths.value = new Set()
  pickedByButton = false
}
function uncheckAll() {
  for (const waiting of waitingForIndex.values()) waiting.byDefault = false
  uncheckedFilePaths.value = new Set(allFilePaths.value)
  uncheckedFolderIds.value = new Set(filterRoots.value.flatMap(searchFolderIds))
  savedFolderPaths.value = new Set()
}
/**
 * The folders without a built index, by path: the row's id then, and whether the page unchecked it itself. Such a folder is checked
 * when its index is built; one the user unchecked is not.
 */
const waitingForIndex = new Map<string, { id: number; byDefault: boolean }>()
/** The saved filter's boxes stand (before that there is nothing to change). */
let filterApplied = false
/** Every folder that has been a top row, by path. */
const seenRows = new Set<string>()
function isInDefaultUnchecked(root: CategoryNode): boolean {
  const path = rootPath(root)
  return !!path && listedRoots.value.some((o) => o !== root && isSameOrUnder(path, rootPath(o) ?? '')
    && uncheckedFolderIds.value.has(o.id) && !!waitingForIndex.get(norm(rootPath(o) ?? ''))?.byDefault)
}
/** Rows now reached through the folder around them (it got an index, or they lost theirs): what was unchecked in them stays so. */
function keepMarksOfGoneRows(gone: { node: CategoryNode; path: string }[], files: ReadonlySet<string>, saved: ReadonlySet<string>) {
  for (const { node, path } of gone) {
    const outer = filterRoots.value.find((r) => r !== node && isSameOrUnder(path, rootPath(r) ?? ''))
    if (!outer) continue
    const isOuterUnchecked = uncheckedFolderIds.value.has(outer.id)
    if (isOuterUnchecked || uncheckedFolderIds.value.has(node.id)) {
      uncheckedFolderIds.value = new Set([...uncheckedFolderIds.value, ...searchFolderIds(node)])
      uncheckedFilePaths.value = new Set([...uncheckedFilePaths.value, ...loadedFilePaths(node)])
      if (!isOuterUnchecked) savedFolderPaths.value = new Set([...savedFolderPaths.value, path])
      continue
    }
    uncheckedFilePaths.value = new Set([...uncheckedFilePaths.value, ...[...files].filter((p) => isSameOrUnder(p, path))])
    savedFolderPaths.value = new Set([...savedFolderPaths.value, ...[...saved].filter((p) => isSameOrUnder(p, path))])
  }
}
/** Unchecks folders that have no built index, once each, and checks each again when its index is built. */
function followIndexes() {
  if (!filterApplied) return
  const isFirstLook = !seenRows.size
  for (const root of listedRoots.value) {
    if (!filterRoots.value.includes(root)) continue   // inside the picked folder
    const key = norm(rootPath(root) ?? '')
    const known = waitingForIndex.get(key)
    const isNewRow = !seenRows.has(key)
    seenRows.add(key)
    if (!lacksIndex(root)) {
      waitingForIndex.delete(key)
      // Until now inside a folder without an index, and unchecked with it by default (not at the first look: the saved boxes stand).
      if (isNewRow && !isFirstLook && !pickedByButton && isInDefaultUnchecked(root)) setFolderChecked(root, true)
      if (known?.byDefault && uncheckedFolderIds.value.has(root.id) && !pickedByButton) setFolderChecked(root, true)
      continue
    }
    if (known?.id === root.id) continue
    const isUnchecked = uncheckedFolderIds.value.has(root.id)
    // The same folder under a new row (its drive came back): the box it had. A new one: unchecked, unless the user had checked it.
    const uncheck = known ? uncheckedFolderIds.value.has(known.id) : !isUnchecked && !savedIncluded.has(key)
    waitingForIndex.set(key, { id: root.id, byDefault: known?.byDefault ?? !isUnchecked })
    if (!uncheck) continue
    uncheckedFilePaths.value = new Set([...uncheckedFilePaths.value, ...loadedFilePaths(root)])
    uncheckedFolderIds.value = new Set([...uncheckedFolderIds.value, ...searchFolderIds(root)])
  }
}
// Runs for every change of the built indexes too (followIndexes).
// A folder that joins the filter (just added); after the folder button picked this search's scope: not part of it.
watch([filterRoots, builtIndexes], ([now], [before]) => {
  resolveSavedFolders(now)   // one the user left unchecked before shows unchecked
  // By path: a row made anew for the same folder did not join. One inside another row goes with that one.
  const had = new Set(before.map((r) => norm(rootPath(r) ?? '')))
  const isInCheckedRow = (row: CategoryNode) => {
    const around = now.filter((o) => o !== row && isSameOrUnder(rootPath(row) ?? '', rootPath(o) ?? '')).sort((a, b) => rootPath(b)!.length - rootPath(a)!.length)[0]
    return !!around && !uncheckedFolderIds.value.has(around.id)
  }
  const joined = pickedByButton ? now.filter((n) => n !== pickedNode.value && !had.has(norm(rootPath(n) ?? '')) && !isInCheckedRow(n)) : []
  if (joined.length) uncheckedFolderIds.value = new Set([...uncheckedFolderIds.value, ...joined.flatMap(searchFolderIds)])
  const files = uncheckedFilePaths.value
  const saved = savedFolderPaths.value
  followIndexes()
  if (filterApplied) {
    // a row made anew for the same folder is not gone
    const rows = new Set(now.map((r) => norm(rootPath(r) ?? '')))
    const gone = before.filter((n) => n !== pickedNode.value).flatMap((node) => {
      const path = rootPath(node)
      return path && !rows.has(norm(path)) ? [{ node, path }] : []
    })
    keepMarksOfGoneRows(gone, files, saved)
  }
  // The folders changed, not the reader's boxes: restored results stay as they are.
  if (filterKnown.value && folderSearch.restored.value) restoredFilterKey = scopeKey(searchScope())
  movePickUnderItsRoot().catch((e) => logError('user-space search: the picked folder', e))
})
// From the roots' own boxes (the panel's rules), so unopened folders count too: with nothing opened
// yet the files alone would be none, and the box never read "all".
const selectAllState = computed(() => {
  const states = categoryCheckStates(filterRoots.value, checkedBooks.value, checkedFilePaths.value, uncheckedFolderIds.value, partialFolderIds.value)
  const roots = filterRoots.value.map((r) => states.get(r.id) ?? { checked: false, indet: false })
  const all = roots.length > 0 && roots.every((r) => r.checked)
  const some = roots.some((r) => r.checked || r.indet)
  return { checked: all, indet: !all && some }
})

/** Unopened folders with an unchecked file or folder inside (held by path): their box is partial. */
const partialFolderIds = computed(() => {
  const above = foldersAbove([...uncheckedFilePaths.value, ...savedFolderPaths.value])
  const ids = new Set<number>()
  const walk = (node: CategoryNode) => {
    const path = pathOf(node)
    if (path && !node.children.length && !node.files?.length && !node.books.length && above.has(norm(path))) ids.add(node.id)
    node.children.forEach(walk)
  }
  if (above.size) filterRoots.value.forEach(walk)
  return ids
})

/** By folder: the folders inside it that have a top row of their own (both were added to UserSpace). */
const innerRowsOf = computed(() => {
  const inner = new Map<number, CategoryNode[]>()
  const rows = filterRoots.value.flatMap((node) => { const path = rootPath(node); return path ? [{ node, path }] : [] })
  for (const row of rows) {
    const walk = (node: CategoryNode, path: string | undefined) => {
      if (!path || norm(path) === norm(row.path) || !isSameOrUnder(row.path, path)) return
      inner.set(node.id, [...(inner.get(node.id) ?? []), row.node])
      for (const child of ownChildren(node)) walk(child, pathOf(child))
    }
    for (const outer of rows) if (outer !== row) walk(outer.node, outer.path)
  }
  return inner
})

/** Something inside them was checked: the folders above it are no longer left out whole. */
function withoutFoldersAbove(folders: ReadonlySet<number>, path: string): Set<number> {
  const next = new Set(folders)
  for (const node of treeFoldersAbove(filterRoots.value, path, pathOf)) next.delete(node.id)
  return next
}
function toggleFile(path: string) {
  const next = new Set(uncheckedFilePaths.value)
  if (next.delete(path)) uncheckedFolderIds.value = withoutFoldersAbove(uncheckedFolderIds.value, path)
  else next.add(path)
  uncheckedFilePaths.value = next
}
/** The user's click: a folder inside it with a top row of its own goes with it, as if it were listed inside. */
function onToggleCategory(node: CategoryNode, on: boolean) {
  const inner = innerRowsOf.value.get(node.id) ?? []
  setFolderChecked(node, on)
  for (const row of inner) setFolderChecked(row, on)
}
/** One row's own box and what is under it; a folder inside it with a top row of its own keeps its marks. */
function setFolderChecked(node: CategoryNode, on: boolean) {
  const nodePath = pathOf(node)
  const waiting = nodePath && !on ? waitingForIndex.get(norm(nodePath)) : undefined
  if (waiting) waiting.byDefault = false   // the user's own choice now
  const innerRows = nodePath ? filterRoots.value.filter((r) => r !== node).flatMap((r) => rootPath(r) ?? []).filter((p) => isSameOrUnder(p, nodePath)) : []
  const isOwn = (p: string) => !!nodePath && isSameOrUnder(p, nodePath) && !innerRows.some((r) => isSameOrUnder(p, r))
  if (nodePath) savedFolderPaths.value = new Set([...savedFolderPaths.value].filter((p) => !isOwn(p)))
  const files = new Set(uncheckedFilePaths.value)
  const folders = on && nodePath ? withoutFoldersAbove(uncheckedFolderIds.value, nodePath) : new Set(uncheckedFolderIds.value)
  // by path, not by what is loaded: files unchecked before the folder was closed are checked again too
  if (on && nodePath) for (const path of files) if (isOwn(path)) files.delete(path)
  if (!on) for (const path of loadedFilePaths(node)) files.add(path)
  for (const id of searchFolderIds(node)) on ? folders.delete(id) : folders.add(id)
  uncheckedFilePaths.value = files
  uncheckedFolderIds.value = folders
}

// A folder opened in the filter loads its contents, as on the UserSpace page. Inside an
// unchecked folder everything arrives unchecked, subfolders included.
async function onExpandNode(node: CategoryNode) {
  await ensureLoaded(node)
  resolveSavedFolders(node.children)
  if (!uncheckedFolderIds.value.has(node.id)) return
  uncheckedFilePaths.value = new Set([...uncheckedFilePaths.value, ...(node.files ?? []).map((f) => f.path), ...bookPaths(node)])
  uncheckedFolderIds.value = new Set([...uncheckedFolderIds.value, ...ownChildren(node).flatMap(searchFolderIds)])
}
function onCollapseNode(node: CategoryNode) {
  if (isCatalogPath(pathOf(node) ?? '')) return   // stays loaded, with its marks
  // Unchecked subfolders leave the tree: held by path, as saved ones, until they show again. A folder with
  // everything in it unchecked is an unchecked folder, also once closed.
  const states = categoryCheckStates([node, ...filterRoots.value.filter((r) => r !== node)], checkedBooks.value, checkedFilePaths.value, uncheckedFolderIds.value, partialFolderIds.value, filterRoots.value)
  const isUnchecked = (n: CategoryNode) => { const s = states.get(n.id); return !!s && !s.checked && !s.indet }
  const held = new Set(savedFolderPaths.value)
  const walk = (n: CategoryNode) => { const p = pathOf(n); if (p && isUnchecked(n)) held.add(p); n.children.forEach(walk) }
  node.children.forEach(walk)   // a top row inside it too: closing makes its row anew
  if (isUnchecked(node)) uncheckedFolderIds.value = new Set([...uncheckedFolderIds.value, node.id])
  if (held.size !== savedFolderPaths.value.size) savedFolderPaths.value = held
  unload(node)
}

// ── The filter is remembered: per tab (view state) and for new searches (the last one used) ──
// Files and folders by path. A saved folder
// not opened yet is held by path (savedFolderPaths) until it shows in the tree.
/** `included`: folders without a built index that the user checked (unchecked by default, so only these are kept). */
type SavedFilter = { files: string[]; folders: string[]; included?: string[]; picked?: string; ownScope?: boolean }
const LAST_FILTER_KEY = 'userSpace.searchFilter'
const savedFolderPaths = ref(new Set<string>())
/** The saved filter's `included`, normalised. */
let savedIncluded = new Set<string>()
let filterReady = false
/** The catalog's folders and their indexes were read. */
const filterKnown = ref(false)
/** Resolves with `filterKnown`, or when reading them failed. */
let endFilterRead = () => {}
const filterRead = new Promise<void>((resolve) => { endFilterRead = resolve })
/** The folder button picked the scope: this search's own, kept with the tab and never saved as the filter of new searches. */
let pickedByButton = false

function resolveSavedFolders(nodes: CategoryNode[]) {
  if (!savedFolderPaths.value.size) return
  const ids = new Set(uncheckedFolderIds.value)
  const left = new Set(savedFolderPaths.value)
  const walk = (n: CategoryNode) => {
    const p = pathOf(n)
    if (p && left.delete(p)) for (const id of searchFolderIds(n)) ids.add(id)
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
  const waiting = listedRoots.value.filter(lacksIndex)
  const included = waiting.filter((r) => !uncheckedFolderIds.value.has(r.id)).flatMap((r) => rootPath(r) ?? [])
  // Checked before, but not listed now (its drive or the indexes not read yet): still the user's choice.
  const listedKeys = new Set(listedRoots.value.map((r) => norm(rootPath(r) ?? '')))
  for (const root of userSpaceStore.roots) if (root.kind === 'computer' && savedIncluded.has(norm(root.path)) && !listedKeys.has(norm(root.path))) included.push(root.path)
  // Unchecked only for want of an index: not kept as the user's choice, so it is checked once the index is built, also when
  // that happens with no page open. The folder button's scope is kept whole.
  const byDefault = pickedByButton ? [] : waiting
    .filter((r) => uncheckedFolderIds.value.has(r.id) && waitingForIndex.get(norm(rootPath(r) ?? ''))?.byDefault)
    .flatMap((r) => rootPath(r) ?? [])
  if (!byDefault.length) return { files: [...uncheckedFilePaths.value], folders: [...folders], included }
  const otherRows = listedRoots.value.flatMap((r) => rootPath(r) ?? []).filter((p) => !byDefault.includes(p))
  const isKept = (path: string) => !byDefault.some((d) => isSameOrUnder(path, d) && !otherRows.some((o) => isSameOrUnder(o, d) && isSameOrUnder(path, o)))
  return { files: [...uncheckedFilePaths.value].filter(isKept), folders: [...folders].filter(isKept), included }
}
function applyFilter(f: SavedFilter) {
  uncheckedFilePaths.value = new Set(f.files)
  savedFolderPaths.value = new Set(f.folders)
  savedIncluded = new Set((f.included ?? []).map(norm))
  resolveSavedFolders(filterRoots.value)
}
async function restoreFilter() {
  const kept = (await tabStore.getTabViewState(stateId))?.userSpaceSearchFilter
  // The folder button's pick belongs to its search: a fresh page starts from the last filter instead.
  const own = startFresh && (kept?.ownScope || kept?.picked) ? undefined : kept
  const saved = own ?? lsGet<SavedFilter>(LAST_FILTER_KEY)
  // The folder button's pick comes back to the tree: its results are listed, so its row must be too.
  if (own?.picked) pickedNode.value = folderNode(own.picked)
  pickedByButton = !!own?.ownScope
  if (saved) applyFilter(saved)
  filterApplied = true
  followIndexes()
  await movePickUnderItsRoot()
  filterReady = true
}
// A folder picked with the folder button is this search's own choice: kept with the tab, not for new searches.
let saving = Promise.resolve()
watchDebounced([uncheckedFilePaths, uncheckedFolderIds, savedFolderPaths], () => {
  if (!filterReady) return
  const f = currentFilter()
  if (!pickedByButton) lsSet(LAST_FILTER_KEY, f)
  f.picked = (pickedNode.value && pathOf(pickedNode.value)) || undefined
  f.ownScope = pickedByButton || undefined
  // chained: two saves never land out of order
  saving = saving.then(async () => {
    const existing = (await tabStore.getTabViewState(stateId)) ?? {}
    await tabStore.setTabViewState(stateId, { ...existing, userSpaceSearchFilter: f })
  }).catch((e) => logError('user-space search: save filter', e))
}, { debounce: 300 })

// ── @ filter: files under the UserSpace roots, by name (Core UserSpaceSearch, its file half) ──
// and catalog books under its catalog roots, by title. A row in the panel's list is a SearchBook with a negative id (never a
// catalog id), kept per path, a book's `catalog:` path too.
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
  const bookId = bookIdOfPath(path)
  if (bookId !== null) {
    const book = summaryBook(bookId)   // its details are read when the row is drawn
    return { id, get title() { return book.title }, get authors() { return book.authors }, get parentPath() { return book.parentPath } }
  }
  return { id, title: title || fileName(path), authors: '', parentPath: folder || folderOfPath(path) }
}
function folderRoots(): UserSpaceSearchRoot[] {
  // an unchecked folder without an index is not searched, so its files are not offered
  return filterRoots.value.filter((r) => !(uncheckedFolderIds.value.has(r.id) && lacksIndex(r))).flatMap((r): UserSpaceSearchRoot[] => {
    const path = pathOf(r)
    if (!path) return []
    if (!isCatalogPath(path)) return [{ folder: path }]
    const categoryId = categoryIdOfPath(path)
    return categoryId === null ? r.children.map((shelf) => ({ categoryId: shelf.id })) : [{ categoryId }]   // the whole catalog: its shelves
  })
}
async function matchFiles(token: string, isStale: () => boolean = () => false): Promise<SearchBook[] | null> {
  const roots = folderRoots()
  if (!roots.length || !token.trim()) return []
  const res = await userSpaceSearch(token.trim(), roots)
  if (isStale()) return null
  const hits = (res.hits ?? []).filter((h) => h.filePath || !h.tocPath)   // files and books, not places inside a book
  const chains = await getBookCategoryChains(hits.filter((h) => !h.filePath).map((h) => h.bookId))
  if (isStale()) return null
  const folderOfBook = new Map(chains.map((c) => [c.bookId, catalogFolderPath(c.categoryIds)]))
  return hits.flatMap((h) => {
    if (h.filePath) return [atRow(h.filePath, h.title, h.displayFolder)]
    const folder = folderOfBook.get(h.bookId)
    return folder ? [atRow(catalogBookPath(folder, h.bookId))] : []
  })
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
// The panel's boxes of the @ list's rows, and of the tree's catalog books.
const panelCheckedIds = computed(() => {
  const ids = new Set(checkedBooks.value)
  void atRowsVersion.value
  for (const [id, path] of atPathById) if (!uncheckedAtPaths.value.has(path)) ids.add(id)
  return ids
})
function onToggleBook(id: number) {
  const book = loadedBooks.value.get(id)
  if (book !== undefined) return toggleFile(book)
  const path = atPathById.get(id)
  if (path === undefined) return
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
  const bookId = path === undefined ? id : bookIdOfPath(path)
  if (bookId !== null) openBook(bookId)
  else if (path !== undefined) openHit(path, 0)
}

// ── After a search the panel shows the same tree, whole, with each row's hits ──
const resultsMode = computed(() => { void folderSearch.version.value; return searched.value && folderSearch.results.value.totalHits > 0 })

// The results are the service's packed chunks, held and cached as they came (folderSearchResults.ts): the hits of the files inside
// the filter's current scope are the rows. A scope change re-reads them from the chunks, once; a poll adds only its new hits.
const shownResultPaths = computed(() => { void folderSearch.version.value; return folderSearch.results.value.shownFiles })
const shownHitCount = computed(() => { void folderSearch.version.value; return folderSearch.results.value.shownHitCount })
// The scope object is remade whenever the tree it reads changes (a folder opened, loaded); only a
// real change of scope re-reads the results.
let matcherKey: string | null = null
watch(scope, (s) => {
  const key = scopeKey(s)
  if (key === matcherKey) return
  matcherKey = key
  folderSearch.setScope(scopeMatcher(s))
}, { immediate: true })

// Hits per file and folder, scope or not; counted only while the panel, which shows them, is open.
const hitCounts = computed(() => {
  void folderSearch.version.value
  return folderHitCounts(isFilterOpen.value && resultsMode.value ? folderSearch.results.value.hitsPerFile : new Map())
})
/** The tree's folders' hits, by node id. */
const folderTotals = computed(() => {
  const totals = new Map<number, number>()
  const walk = (node: CategoryNode) => {
    const path = pathOf(node)
    if (path) totals.set(node.id, hitCounts.value.ofFolder(path))
    node.children.forEach(walk)
  }
  filterRoots.value.forEach(walk)
  return totals
})
/** The hits of the @ list's rows and of the tree's catalog books, by row id. */
const atRowCounts = computed(() => {
  void atRowsVersion.value
  return new Map([...loadedBooks.value, ...atPathById].map(([id, path]) => [id, hitCounts.value.ofFile(path)]))
})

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
    void folderSearch.extend(folders, skipped, atFilters.value.length > 0)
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
  searchedKey = scopeKey(searchedScope)
  restoredScope.value = searchedScope
}
// The reader's own filter (a box changed) takes over from the scope the results were searched in.
watch(() => scopeKey(searchScope()), (key) => {
  if (filterKnown.value && folderSearch.restored.value && key !== restoredFilterKey) folderSearch.restored.value = false
})

/** The folders and their indexes, then the saved filter over them. Searches wait for it (`filterRead`). */
async function readFilter() {
  try {
    await adoptIndexedFolders()
    await catalogRootsRead()
    checkAll()
    await restoreFilter()
    restoredFilterKey = scopeKey(searchScope())   // the filter the restored results stand beside: only a change of it replaces them
    filterKnown.value = true
  } catch (e) {
    logError('user-space search: read the filter', e)
  } finally {
    endFilterRead()
  }
}

onMounted(async () => {
  try {
    await load()
  } catch (error) {
    restoring.value = false   // the options card must show even when the load failed
    endFilterRead()
    throw error
  }
  // The kept results first: the indexes' status waits until the service has opened every index.
  await restoreResults()
  void readFilter()
  // Focus only now: while restoring, the options card (and the bar in it) is hidden, and a hidden
  // input takes no focus. nextTick = the render that shows it again.
  await nextTick()
  // A restored term is one already searched: select it so typing replaces it (as on the library search).
  searchBarRef.value?.focus({ silent: true, selectAll: !!searchQuery.value })
})
</script>

<template>
  <div class="us-search-page">
  <FolderIndexLocationChoice v-if="askSetup" location="userSpace" :intro="$t('userSpace.folderIndex.askText')" @chosen="buildIndexes">
    <button type="button" class="not-now" @click="endSetup">{{ $t('userSpace.folderIndex.notNow') }}</button>
  </FolderIndexLocationChoice>
  <FullTextSearchLayout
    v-else
    ref="layoutRef"
    :show-options-card="showOptionsCard"
    :is-options-open="isOptionsOpen"
    :is-filter-open="isFilterOpen"
    :options-binding="optionsPanel"
    :card-filter-label="$t('userSpace.folderSearchFilter')"
    :card-filter-active="atFilters.length > 0"
    dock-filter-button
    :dock-filter-active="!restoring && (atFilters.length > 0 || (resultsMode ? shownResultPaths.size : checkedFilePaths.size) > 0)"
    @close-options="isOptionsOpen = false"
    @toggle-filter="isFilterOpen = !isFilterOpen"
    @bar-in-card="searchBarRef?.focus({ silent: true })"
    :instance-key="`us-${tabId}`"
    :options-extra-tab-label="$t('userSpace.folderIndex.tabIndexes')"
    :card-starts-on-extra-tab="setupAnswered"
  >
    <template #options-extra>
      <MessageBanner v-if="setupError" :message="setupError.message" :details="setupError.details" severity="error" @dismiss="setupError = null" />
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
        :filter-count="restoring ? 0 : resultsMode ? shownResultPaths.size : checkedFilePaths.size"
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
        <SearchBanner v-if="nothingIndexed" severity="info" :dismissible="false" :message="$t('userSpace.folderSearchNoIndexed')" />
        <SearchBanner v-else-if="!searched" severity="info" :dismissible="false" :message="$t('userSpace.folderSearchHint')" />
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
          @open-book="openBookHit"
          @search-again="(path) => folderSearch.searchAgain(path, () => startSearch(folderSearch.query.value))"
          @save-scroll="saveScroll"
        />
      </div>
    </template>
    <template #filter>
      <FullTextSearchFilterPanel
        ref="filterPanelRef"
        :nodes="filterRoots"
        :checked-book-ids="panelCheckedIds"
        :checked-file-paths="checkedFilePaths"
        :unchecked-folder-ids="uncheckedFolderIds"
        :partial-folder-ids="partialFolderIds"
        :inner-rows="innerRowsOf"
        :category-totals="folderTotals"
        :file-count="hitCounts.ofFile"
        :has-searched="searched"
        :select-all-state="selectAllState"
        :title-search="matchFiles"
        :result-counts="atRowCounts"
        :at-filters="atFilters"
        @update:at-filters="setAtFilters"
        @toggle-book="onToggleBook"
        @check-visible="onCheckVisible"
        @navigate-to-book="onNavigateToBook"
        @toggle-file="toggleFile"
        @toggle-category="onToggleCategory"
        @expand-node="onExpandNode"
        @collapse-node="onCollapseNode"
        @check-all="checkAll"
        @uncheck-all="uncheckAll"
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
.not-now {
  align-self: center;
  padding: 6px 14px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.not-now:hover {
  background: var(--hover-bg);
}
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
