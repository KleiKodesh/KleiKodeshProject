<script setup lang="ts">
import { useTabText } from '@/composables/useTabText'
import { ref, shallowRef, computed, nextTick, onMounted, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { useIntervalFn, watchDebounced } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useIsInNavSidePanel } from '@/layout/useNavSidePanel'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useOpenSearchResult } from '@/composables/useOpenSearchResult'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import { searchPageStateId } from '@/stores/tabStatePersistence'
import { useLocalFileStore } from '@/stores/localFileStore'
import { useLocalPathDisplayStore } from '@/stores/localPathDisplayStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { lsDelete, lsGet, lsSet } from '@/utils/persistence'
import { logError, logged } from '@/utils/errorLog'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import SearchBanner from '@/features/full-text-search/SearchBanner.vue'
import SearchStageRow from '@/features/full-text-search/SearchStageRow.vue'
import FullTextSearchLayout from '@/features/full-text-search/FullTextSearchLayout.vue'
import FullTextSearchIndexingOverlay from '@/features/full-text-search/FullTextSearchIndexingOverlay.vue'
import { useFolderIndexProgress } from '@/features/user-space/useFolderIndexProgress'
import FullTextSearchBar from '@/features/full-text-search/FullTextSearchBar.vue'
import { applyWordOptions } from '@/features/full-text-search/queryWordSyntax'
import { useFullTextSearch } from '@/features/full-text-search/useFullTextSearch'
import { useFullTextSearchPanelsClose } from '@/features/full-text-search/useFullTextSearchPanelsClose'
import { useOptionsPanelBinding, type OptionsDialect, type PageToggle } from '@/features/full-text-search/useOptionsPanelBinding'
import { useSearchResultsKeyboard } from '@/features/full-text-search/useSearchResultsKeyboard'
import type { FullTextSearchSortOrder } from '@/features/full-text-search/fullTextSearchTypes'
import { useZoomHandler, ZOOM_CONFIG } from '@/composables/useZoom'
import FolderTextSearchResultsList from '@/features/user-space/FolderTextSearchResultsList.vue'
import { useFolderTextSearch } from '@/features/user-space/useFolderTextSearch'
import { useFolderIndexes } from '@/features/user-space/useFolderIndexes'
import { isSameOrUnder } from '@/features/user-space/folderSearchScope'
import { folderHitCounts } from '@/features/user-space/folderFilterTree'
import FullTextSearchFilterPanel from '@/features/full-text-search/FullTextSearchFilterPanel.vue'
import type { CategoryNode, LocalFileItem } from '@/features/book-catalog/bookCatalogTree'
import {
  folderIndexUnsearchableFiles, hebrewBooksDtSearchAllowPort, hebrewBooksDtSearchStatus, hebrewBooksDtSearchStop, listLocalFolder, navigatesDestinationsInPlace, pickFolder, pickHbsearchExe,
  type HebrewBooksDtSearchStatus,
} from '@/webview-host/bridge'
import HebrewBooksSearchIndexPanel from './HebrewBooksSearchIndexPanel.vue'
import FolderIndexLocationChoice from '@/features/user-space/FolderIndexLocationChoice.vue'
import HebrewBooksDtSearchChoice from './HebrewBooksDtSearchChoice.vue'
import { DT_SEARCH_DEFAULTS, DT_WORD_OPTIONS, dtQueryWords, dtSearchQuery, hasDtOperators, type DtSearchOptions } from './dtSearchQuery'
import { hebrewBooksSearchOwner } from './hebrewBooksSearchOwner'

/**
 * Full-text search inside the HebrewBooks books the user keeps in their own HebrewBooks folder: the library search's page (same
 * bar, options and results) over that folder's full-text index (Core UserSpaceFolderIndexes, the user-space search's indexes; PDF
 * page texts extracted by the service). Offered only when the user chose a HebrewBooks folder. The first visit asks whether to
 * build the index; a book downloaded into the folder is taken into it at once (the service queues the update).
 *
 * Or, by the user's choice (first visit, or the index tab at any time): the user's DT search - hbsearch.exe of the HebrewBooks
 * plugin for Otzaria, over their HebrewBooks DT library (often on an external / USB drive). Its hits come in our own hit shape
 * (Core HebrewBooksDtSearch: a PDF page hit per book, at its first hit page once its row shows), so the results look and behave as our index's.
 */

const { t } = useI18n()
const paneNavigation = usePaneNavigation()
const hostWindow = useHostWindow()
const inSidePanel = useIsInNavSidePanel()
const { placeFor, openSearchResult } = useOpenSearchResult()
const tabId = paneNavigation.activeTabId
const stateId = searchPageStateId('hb', tabId, navigatesDestinationsInPlace)
const tabStore = useTabStore()
const localFileStore = useLocalFileStore()
const pathDisplay = useLocalPathDisplayStore()
const settings = useSettingsStore()
const { hebrewBooksLocalFolder: folder, hebrewBooksFtsAsked, hebrewBooksSearchEngine: engine, hebrewBooksDtExePath: dtExePath, hebrewBooksDtDataRoot: dtDataRoot } = storeToRefs(settings)
/** The page searches through the user's DT search (hbsearch.exe) instead of our index. */
const dtMode = computed(() => engine.value === 'dt')

// Its own owner id: the tab may also show the user-space search, whose stored search is not this page's.
const folderSearch = useFolderTextSearch(hebrewBooksSearchOwner(tabId))
const { indexes, loaded: indexesLoaded, add, remove, refresh: refreshIndexes } = useFolderIndexes()
/** The index covering the HebrewBooks folder (its own, or one of a folder above it). */
const index = computed(() => (folder.value ? indexes.value.find((s) => isSameOrUnder(folder.value, s.folder)) ?? null : null))
/** The HebrewBooks folder's own index (not one of a folder above it, kept in My Files: only that page deletes it). */
const ownIndex = computed(() => (index.value && isSameOrUnder(index.value.folder, folder.value) ? index.value : null))
/** The index can be searched: its first listing finished (PDF texts may still be coming in). */
const indexReady = computed(() => !!index.value && index.value.lastPassUtcMs > 0)
/** First visit with no index: the page asks whether to build one. */
const askBuild = computed(() => !dtMode.value && indexesLoaded.value && !!folder.value && !index.value && !hebrewBooksFtsAsked.value)
const building = ref(false)
const buildError = ref('')

async function buildIndex() {
  hebrewBooksFtsAsked.value = true
  if (!folder.value || building.value) return
  building.value = true
  buildError.value = ''
  try {
    await add(folder.value, 'hebrewBooks')
  } catch (e) {
    logError(`hebrewbooks search: build index of ${folder.value}`, e)
    buildError.value = e instanceof Error ? e.message : String(e)
  } finally {
    building.value = false
  }
}
/** Stops the index's build (if running) and deletes it; the books stay. */
async function deleteIndex() {
  const own = ownIndex.value
  if (!own) return
  buildError.value = ''
  try {
    const result = await remove(own.folder)
    if (result.deleteError) buildError.value = result.deleteError
  } catch (e) {
    logError(`hebrewbooks search: delete index of ${own.folder}`, e)
    buildError.value = e instanceof Error ? e.message : String(e)
  }
}
function declineBuild() {
  hebrewBooksFtsAsked.value = true
}

// ── The DT search (hbsearch.exe): its state, started when the page uses it; asked again while it cannot search yet ──
const dtConfig = computed(() => ({ exePath: dtExePath.value, dataRoot: dtDataRoot.value }))
const dtStatus = ref<HebrewBooksDtSearchStatus | null>(null)
const dtChecking = ref(false)
async function refreshDt() {
  if (!dtMode.value || dtChecking.value) return
  dtChecking.value = true
  try {
    dtStatus.value = await hebrewBooksDtSearchStatus({ ...dtConfig.value }, true)
  } catch (e) {
    logError('hebrewbooks search: DT search status', e)
    dtStatus.value = null
  } finally {
    dtChecking.value = false
  }
}
/** The Windows permission HebrewBooks' own hbsearch needs: Windows asks for an administrator's consent. */
const dtAllowing = ref(false)
const dtAllowError = ref('')
async function allowDtPort() {
  if (dtAllowing.value) return
  dtAllowing.value = true
  dtAllowError.value = ''
  try {
    if (await hebrewBooksDtSearchAllowPort()) await refreshDt()
  } catch (e) {
    logError('hebrewbooks search: DT search port permission', e)
    dtAllowError.value = e instanceof Error ? e.message : String(e)
  } finally {
    dtAllowing.value = false
  }
}
/** Switches what the page searches with (results of the other one go: they are another search's). */
function setEngine(next: 'ours' | 'dt') {
  hebrewBooksFtsAsked.value = true
  if (engine.value === next) return
  engine.value = next
  onClear()
  if (next === 'ours') void hebrewBooksDtSearchStop().catch(logged('hebrewbooks search: stop the DT search'))
}
async function chooseDtExe() {
  const picked = await pickHbsearchExe()
  if (picked) dtExePath.value = picked
}
async function chooseDtDataRoot() {
  const picked = await pickFolder(t('hebrewBooks.fts.dt.pickLibrary'))
  if (picked) dtDataRoot.value = picked
}
/** Ready to search: the DT search answers with an open index, or our index finished its first listing. */
const searchReady = computed(() => (dtMode.value ? !!dtStatus.value?.searchable : indexReady.value))

/** The index's build: the library search's progress bar. */
const progress = useFolderIndexProgress(computed(() => (index.value ? [index.value] : [])))

// Only the option state is used: the folder search runs the searches.
const { maxWordDistance, requireOrdered, allWords, setAllWords, perWord, isOptionsActive } = useFullTextSearch()
const searchQuery = ref('')
const searched = ref(false)
const isOptionsOpen = ref(false)
const isFilterOpen = ref(false)
// HebrewBooks books are scans: the OCR option also finds a word the scan's text misread (look-alike letters).
// In DT mode the panel is the DT search's: its switches here (each for the whole query), its word options and signs in `dialect`.
const DT_SWITCHES = ['firstWord', 'lastWord', 'spelling', 'gematria', 'numberGender', 'aramaic', 'abbreviations'] as const
const dtOptions = computed<DtSearchOptions>(() => ({ ...DT_SEARCH_DEFAULTS, ...settings.hebrewBooksDtOptions }))
/** Something in the DT panel is not as it comes: the options button says so. */
const isDtOptionsActive = computed(() => maxWordDistance.value !== 10 || requireOrdered.value
  || DT_SWITCHES.some((id) => dtOptions.value[id]) || dtOptions.value.skipPersonal
  || DT_WORD_OPTIONS.some((option) => allWords.value[option] || !!perWord.value[option]?.length))
function setDtOptions(changed: Partial<DtSearchOptions>) {
  settings.hebrewBooksDtOptions = { ...settings.hebrewBooksDtOptions, ...changed }
}
const pageToggles = computed<PageToggle[]>(() => [
  { id: 'ocr', label: t('hebrewBooks.fts.ocrLabel'), on: settings.hebrewBooksOcrVariants },
  ...(dtMode.value ? [
    ...DT_SWITCHES.map((id) => ({ id, label: t(`hebrewBooks.fts.dt.options.${id}`), on: dtOptions.value[id] })),
    { id: 'personal', label: t('hebrewBooks.fts.dt.options.personal'), on: !dtOptions.value.skipPersonal },
  ] : []),
])
function setPageToggle(id: string, on: boolean) {
  if (id === 'ocr') settings.hebrewBooksOcrVariants = on
  else if (id === 'personal') setDtOptions({ skipPersonal: !on })
  else setDtOptions({ [id]: on })
}
const dialect = computed<OptionsDialect | undefined>(() => (dtMode.value ? {
  wordOptions: DT_WORD_OPTIONS,
  wordsOf: dtQueryWords,
  labels: { grammarPrefix: t('hebrewBooks.fts.dt.options.prefixes'), inflections: t('hebrewBooks.fts.dt.options.roots') },
  syntax: [
    { text: t('hebrewBooks.fts.dt.syntax.wildcard'), examples: ['ישר*', '*לום'] },
    { text: t('hebrewBooks.fts.dt.syntax.anyLetter'), examples: ['של?ם'] },
    { text: t('hebrewBooks.fts.dt.syntax.prefixes'), examples: ['+שלום'] },
    { text: t('hebrewBooks.fts.dt.syntax.roots'), examples: ['#שלום'] },
    { text: t('hebrewBooks.fts.dt.syntax.asIs'), examples: ['=שלום'] },
    { text: t('hebrewBooks.fts.dt.syntax.fuzzy'), examples: ['%יצחק', '%%יצחק'] },
    { text: t('hebrewBooks.fts.dt.syntax.anyOf'), examples: ['(משה אהרן)', 'משה | אהרן'] },
    { text: t('hebrewBooks.fts.dt.syntax.phrase'), examples: ['"משה רבינו"'] },
    { text: t('hebrewBooks.fts.dt.syntax.distance'), examples: ['משה 5 אהרן'] },
    { text: t('hebrewBooks.fts.dt.syntax.operators'), examples: ['AND', 'OR', 'NOT', 'w/5'] },
  ],
  fuzzyLevel: dtOptions.value.fuzzyLevel,
} : undefined))
const optionsPanel = useOptionsPanelBinding({ maxWordDistance, requireOrdered, allWords, setAllWords, perWord, query: searchQuery, pageToggles, setPageToggle, dialect, setFuzzyLevel: (fuzzyLevel) => setDtOptions({ fuzzyLevel }) })
const restoring = ref(false)
// While the index list is still loading the card already shows (no flash of the docked layout first).
const showOptionsCard = computed(() => (dtMode.value || !indexesLoaded.value || indexReady.value) && !searched.value && !isOptionsOpen.value
  // a restore with a saved query ends in results: no card meanwhile; with none, the card shows at once
  && !(restoring.value && !!searchQuery.value))

const zoom = ref<number>(ZOOM_CONFIG.DEFAULT)
const isSearchActive = computed(() => paneNavigation.activeTab?.route === '/hebrewbooks-search')
// a book downloaded since is being indexed: its progress shows when the page is back
watch(isSearchActive, (active) => { if (active) { void refreshIndexes(); void refreshDt() } })
watch([dtMode, dtConfig], () => { dtStatus.value = null; void refreshDt() }, { immediate: true })
// the library's drive not connected yet, or hbsearch still reading its indexes: asked again while the page shows
useIntervalFn(() => {
  if (dtMode.value && isSearchActive.value && (!dtStatus.value?.searchable || dtStatus.value.warmingUp)) void refreshDt()
}, 5000)
const resultsListRef = ref<InstanceType<typeof FolderTextSearchResultsList> | null>(null)
function onResultsKeydown(event: KeyboardEvent): boolean {
  return resultsListRef.value?.onNavigationKeydown(event) ?? false
}
useSearchResultsKeyboard(isSearchActive, onResultsKeydown)
watch(searchQuery, () => resultsListRef.value?.clearHighlight())

const sortOrder = ref<FullTextSearchSortOrder>('relevance')
/** The DT search's own orders, by the sort menu's names for them. */
const DT_SORTS = { relevance: 'hitcount', bookName: 'bookname', authorName: 'author', printPlace: 'place', chronological: 'year', catalogOrder: 'id' } as const
const sortOptions = computed<{ value: FullTextSearchSortOrder; label: string }[]>(() => (dtMode.value
  ? (Object.keys(DT_SORTS) as (keyof typeof DT_SORTS)[]).map((value) => ({ value, label: t(`hebrewBooks.fts.dt.sort.${value}`) }))
  : [
      { value: 'relevance', label: t('userSpace.folderSearchSortBestMatch') },
      { value: 'catalogOrder', label: t('userSpace.folderSearchSortArrival') },
    ]))
watch(dtMode, () => { sortOrder.value = 'relevance' })
folderSearch.setOrder('relevance')
watch(sortOrder, (order) => {
  folderSearch.setOrder(order === 'relevance' ? 'relevance' : 'arrival')
  forgetScroll()   // the rows are in another order: the saved place no longer points at the same hit
  // hbsearch sorts by what only its catalog knows: the search runs again in that order
  if (dtMode.value && searched.value && folderSearch.query.value) void startSearch(folderSearch.query.value)
})

const searchBarRef = ref<InstanceType<typeof FullTextSearchBar> | null>(null)
const layoutRef = ref<InstanceType<typeof FullTextSearchLayout> | null>(null)
// On this page's own element, like the library search: each open search zooms only its own results.
useZoomHandler({ zoom, target: computed(() => (layoutRef.value?.$el as HTMLElement | undefined) ?? null), enabled: isSearchActive })
const optionsPanelRef = computed(() => (layoutRef.value?.optionsPanel ?? null) as HTMLElement | null)
const filterPanelRef = ref<HTMLElement | null>(null)
const panelToggles = computed(() => ({
  filterBtnRef: showOptionsCard.value ? layoutRef.value?.cardFilterEl ?? null : layoutRef.value?.dockFilterEl ?? null,
  optionsBtnRef: searchBarRef.value?.optionsBtnRef ?? null,
}))
useFullTextSearchPanelsClose({ searchBarRef: panelToggles, filterPanelRef, optionsPanelRef, isFilterOpen, isOptionsOpen })

// ── The filter: the folder's books by title. A search covers the whole folder; the checked books (none = all) are the ones shown.
// A book the search cannot find (no text in it, or its text not read yet) carries a warning whose hover says why.
const bookFiles = shallowRef<LocalFileItem[]>([])
const checkedFilePaths = shallowRef(new Set<string>())
const pathKey = (path: string) => path.toLowerCase()
async function loadBooks() {
  const home = folder.value
  if (!home) { bookFiles.value = []; return }
  try {
    const [listing, unsearchable] = await Promise.all([
      listLocalFolder(home),
      folderIndexUnsearchableFiles(home).catch((e) => {
        logError('hebrewbooks search: books without text', e)
        return { noText: [], textPending: [] }
      }),
    ])
    if (home !== folder.value) return
    if (listing.error) logError('hebrewbooks search: list the folder', new Error(listing.error))
    const sep = /[\\/]$/.test(home) ? '' : '\\'
    const paths = listing.files.filter((name) => /\.pdf$/i.test(name)).map((name) => home + sep + name)
    void pathDisplay.request(paths.map((path) => ({ path, isFolder: false })))
    const noText = new Set(unsearchable.noText.map(pathKey))
    const pending = new Set(unsearchable.textPending.map(pathKey))
    bookFiles.value = paths.map((path) => ({
      path,
      name: path.substring(path.lastIndexOf('\\') + 1),
      warning: noText.has(pathKey(path)) ? t('hebrewBooks.fts.noTextWarning')
        : pending.has(pathKey(path)) ? t('hebrewBooks.fts.textPendingWarning') : undefined,
    }))
  } catch (e) {
    logError('hebrewbooks search: list the books', e)
  }
}
watch(isFilterOpen, (open) => { if (open) void loadBooks() })
// another folder: other books, nothing checked
watch(folder, () => { setChecked([]); bookFiles.value = [] })
// a book's text read while the panel is open: its warning goes
watch(() => index.value?.pdfsWaitingForText, () => { if (isFilterOpen.value) void loadBooks() })
const filterRoots = computed<CategoryNode[]>(() => {
  const files = bookFiles.value
    .map((f) => ({ ...f, title: pathDisplay.titleOf(f.path, false) || bookNumber(f.path) }))
    .sort((a, b) => a.title.localeCompare(b.title, 'he'))
  return [{ id: -1, parentId: null, level: 0, title: t('hebrewBooks.fts.filterRoot'), children: [], books: [], files }]
})
const noResultCounts = new Map<number, number>()   // the tree holds files only, no catalog books
/** Hits per book, checked or not; counted only while the filter, which shows them, is open. */
const hitCounts = computed(() => {
  void folderSearch.version.value
  return folderHitCounts(isFilterOpen.value && searched.value ? folderSearch.results.value.hitsPerFile : new Map())
})
const filterTotals = computed(() => new Map([[-1, hitCounts.value.ofFolder(folder.value)]]))
const filterSelectAll = computed(() => {
  const n = checkedFilePaths.value.size
  return { checked: n > 0 && n >= bookFiles.value.length, indet: n > 0 && n < bookFiles.value.length }
})
function setChecked(paths: Iterable<string>) {
  checkedFilePaths.value = new Set(paths)   // as listed: the panel matches its rows by the same strings
}
function onToggleFile(path: string) {
  const next = new Set(checkedFilePaths.value)
  if (!next.delete(path)) next.add(path)
  checkedFilePaths.value = next
}
const checkAllBooks = () => setChecked(bookFiles.value.map((f) => f.path))
const uncheckAllBooks = () => setChecked([])
watch(checkedFilePaths, (checked) => {
  const keys = new Set([...checked].map(pathKey))   // a hit path may differ in case
  folderSearch.setScope(checked.size ? (path) => keys.has(pathKey(path)) : null)
  forgetScroll()
})
folderSearch.setScope(null)

async function onSearch(q: string) {
  if (!q.trim() || (!dtMode.value && !folder.value) || !searchReady.value) return
  await startSearch(q)
}
async function startSearch(term: string) {
  // the DT search has its own query language: our word options go in its terms
  const dt = dtMode.value ? dtSearchQuery(term, allWords.value, perWord.value, dtOptions.value, {
    sort: DT_SORTS[sortOrder.value], ocrVariants: settings.hebrewBooksOcrVariants, maxWordDistance: maxWordDistance.value,
  }) : null
  const sent = dt ? dt.query : applyWordOptions(term.replace(/\|/g, ' | '), allWords.value, perWord.value)
  const options = {
    query: sent, maxWordDistance: maxWordDistance.value, requireOrdered: requireOrdered.value, ocrVariants: settings.hebrewBooksOcrVariants,
    dt: dt ? { ...dtConfig.value, ...dt.request } : undefined,
  }
  if (!(await folderSearch.admit(term, options))) return
  searched.value = true
  lsSet(queryMirrorKey, term)
  tabStore.updateTabWithoutHistory(tabId, { userSpaceSearchBlank: undefined })   // no longer blank: a reload restores this search
  forgetScroll()
  void folderSearch.start(term, [dtMode.value ? dtStatus.value?.dataRoot || 'hbsearch' : folder.value], [], options)
}
function onClear() {
  searched.value = false
  lsDelete(queryMirrorKey)
  forgetScroll()
  folderSearch.clear()
}

// An option changed after a search: the same words are searched again under it.
watchDebounced(
  () => [allWords.value, perWord.value, maxWordDistance.value, requireOrdered.value, settings.hebrewBooksOcrVariants, dtConfig.value, dtMode.value ? dtOptions.value : null] as const,
  () => {
    if (searched.value && folderSearch.query.value) void startSearch(folderSearch.query.value)
  },
  { debounce: 600, deep: true },
)

const resultsMode = computed(() => { void folderSearch.version.value; return searched.value && folderSearch.results.value.totalHits > 0 })
const shownHitCount = computed(() => { void folderSearch.version.value; return folderSearch.results.value.shownHitCount })
const bookCount = computed(() => { void folderSearch.version.value; return folderSearch.results.value.shownFiles.size })
const indexNotice = computed(() => {
  const lines = [...folderSearch.notices.value]
  if (dtMode.value && searched.value && hasDtOperators(folderSearch.query.value)) lines.push(t('hebrewBooks.fts.dt.operatorsNote'))
  if (folderSearch.unreadableHits.value) lines.push(t('userSpace.folderIndex.unreadableHits', { n: folderSearch.unreadableHits.value }))
  return lines.join(' · ')
})

function bookNumber(path: string): string {
  const name = path.substring(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1)
  return name.replace(/\.pdf$/i, '')
}

/** Opens the book's PDF at the hit page, with the search in its search bar, at its place (useOpenSearchResult placeFor). */
function openHit(path: string, page: number, _isNote = false, isPdfPage = false, openInNewTab = false) {
  const chosen = placeFor(openInNewTab)
  const place = inSidePanel && chosen === 'current' ? 'tab' : chosen
  // The results stay beside the opened book (side panel, split view): the reader keeps working in them.
  const keepFocus = inSidePanel || place === 'split'
  let shown = true
  try {
    const name = path.substring(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1)
    const title = pathDisplay.titleOf(path, false) || bookNumber(path)
    const searchedAs = folderSearch.searchedWith()
    // the book is searched in our own query language
    const searched = searchedAs?.dt ? { ...searchedAs, query: searchedAs.dt.bookQuery, maxWordDistance: searchedAs.dt.bookDistance } : searchedAs
    const pdf = {
      route: '/pdf-view' as const, title, localFileName: name, localFilePath: path,
      pdfInitialPage: isPdfPage ? page : 1, pdfInitialSearch: searched ? { ...searched, keepFocus } : undefined,
    }
    shown = openSearchResult(place, pdf, { opened: (id) => void localFileStore.restoreTab(id) })
  } finally {
    if (keepFocus && shown) void nextTick(() => hostWindow.requestAnimationFrame(() => searchBarRef.value?.focus({ silent: true })))
  }
}

// ── Results persistence (the user-space search's model): the hits are cached as they stream, the scroll place with the tab ──
const mirrorOwner = `${useWorkspaceStore().storageId}:${tabId}`
const scrollMirrorKey = `hb-search.scroll:${mirrorOwner}`
const queryMirrorKey = `hb-search.query:${mirrorOwner}`
const restoredScroll = ref<{ i: number; o: number } | null>(null)
function forgetScroll() {
  restoredScroll.value = null
  lsDelete(scrollMirrorKey)
}
async function saveScroll(pos: { scrollIndex: number; scrollOffset: number }) {
  lsSet(scrollMirrorKey, { i: pos.scrollIndex, o: pos.scrollOffset })
  const existing = (await tabStore.getTabViewState(stateId)) ?? {}
  tabStore.setTabViewState(stateId, { ...existing, searchScrollIndex: pos.scrollIndex, searchScrollOffset: pos.scrollOffset })
}

// A fresh navigation to this page starts blank; Back/Forward, a tab switch or a reload brings the last search back.
const freshNavigation = tabStore.consumeFreshSearch(tabId)
const startFresh = freshNavigation || !!tabStore.tabs.find((tab) => tab.id === tabId)?.userSpaceSearchBlank
restoring.value = !startFresh
if (restoring.value) searchQuery.value = lsGet<string>(queryMirrorKey) ?? ''
// Text typed but not searched before a tab switch comes back too (issue #416); a fresh navigation starts blank.
// Always registered: its unmount save also replaces a draft left from before a fresh navigation.
const savedDraft = useTabText('hebrewbooks-search', searchQuery, { restore: false, tabId, persist: true })
const typedDraft = freshNavigation ? undefined : savedDraft
if (typedDraft) searchQuery.value = typedDraft

async function restoreSavedResults() {
  if (startFresh) return
  const saved = await tabStore.getTabViewState(stateId)
  const mirror = lsGet<{ i: number; o: number }>(scrollMirrorKey)
  if (mirror) restoredScroll.value = mirror
  else if (saved?.searchScrollIndex != null) restoredScroll.value = { i: saved.searchScrollIndex, o: saved.searchScrollOffset ?? 0 }
  const search = await folderSearch.restore({ dt: dtMode.value })
  if (!search) { restoredScroll.value = null; return }
  searchQuery.value = typedDraft ?? search.typed
  searched.value = true
}

onMounted(async () => {
  try {
    await restoreSavedResults()
  } finally {
    restoring.value = false
  }
  await nextTick()
  searchBarRef.value?.focus({ silent: true, selectAll: !!searchQuery.value })
})

</script>

<template>
  <div class="hb-search-page">
    <!-- No HebrewBooks folder (it was cleared in Settings): nothing to search. -->
    <div v-if="!folder && !dtMode" class="hb-search-state">{{ $t('hebrewBooks.fts.noFolder') }}</div>

    <!-- First visit: build the index? -->
    <!-- First visit: build the index, and where to keep it? -->
    <FolderIndexLocationChoice v-else-if="askBuild" location="hebrewBooks" :intro="$t('hebrewBooks.fts.askText')" @chosen="buildIndex">
      <HebrewBooksDtSearchChoice @chosen="setEngine('dt')" />
      <button type="button" class="hb-search-btn not-now" @click="declineBuild">{{ $t('hebrewBooks.fts.notNow') }}</button>
    </FolderIndexLocationChoice>

    <FullTextSearchLayout
      v-else
      ref="layoutRef"
      :show-options-card="showOptionsCard"
      :is-options-open="isOptionsOpen"
      :is-filter-open="isFilterOpen"
      :options-binding="optionsPanel"
      :card-filter-label="$t('hebrewBooks.fts.filterBooks')"
      :card-filter-active="checkedFilePaths.size > 0"
      :no-filter="dtMode"
      :dock-filter-button="!dtMode"
      :dock-filter-active="checkedFilePaths.size > 0"
      @toggle-filter="isFilterOpen = !isFilterOpen"
      @bar-in-card="searchBarRef?.focus({ silent: true })"
      :instance-key="`hbs-${tabId}`"
      :options-extra-tab-label="$t('hebrewBooks.fts.indexTab')"
      @close-options="isOptionsOpen = false"
    >
      <template #options-extra>
        <HebrewBooksSearchIndexPanel
          :folder="folder" :index="index" :building="building" :own="!!ownIndex"
          :engine="engine" :dt-status="dtStatus" :dt-checking="dtChecking" :dt-exe-path="dtExePath" :dt-data-root="dtDataRoot"
          @build="buildIndex" @delete="deleteIndex" @set-engine="setEngine"
          @choose-dt-exe="chooseDtExe" @choose-dt-data-root="chooseDtDataRoot" @reset-dt-exe="dtExePath = ''" @reset-dt-data-root="dtDataRoot = ''"
          @refresh-dt="refreshDt"
        />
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
          history-key="hebrewbooks-search"
          :results-keydown="onResultsKeydown"
          :filter-count="checkedFilePaths.size"
          :at-filter-count="0"
          :is-options-open="isOptionsOpen"
          :is-options-active="dtMode ? isDtOptionsActive : isOptionsActive"
          :show-options-toggle="!showOptionsCard"
          :show-filter-toggle="false"
          :disabled="!searchReady"
          @search="onSearch"
          @cancel="folderSearch.cancel()"
          @clear="onClear"
          @toggle-filter="isFilterOpen = !isFilterOpen"
          @toggle-options="isOptionsOpen = !isOptionsOpen"
        />
      </template>
      <template #filter>
        <FullTextSearchFilterPanel
          ref="filterPanelRef"
          :nodes="filterRoots"
          :checked-file-paths="checkedFilePaths"
          :select-all-state="filterSelectAll"
          :result-counts="noResultCounts"
          :category-totals="filterTotals"
          :file-count="hitCounts.ofFile"
          :has-searched="searched"
          :at-filters="[]"
          :book-title-search="false"
          expand-roots
          @toggle-file="onToggleFile"
          @toggle-category="(_node: CategoryNode, on: boolean) => (on ? checkAllBooks() : uncheckAllBooks())"
          @check-all="checkAllBooks"
          @uncheck-all="uncheckAllBooks"
          @close="isFilterOpen = false"
        />
      </template>
      <template #results>
        <div class="hb-search-results">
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
          <!-- No index (the user said "not now" before): the button builds it. -->
          <template v-if="dtMode">
            <div v-if="dtStatus && !dtStatus.exePath" class="hb-search-noindex">
              <span>{{ $t('hebrewBooks.fts.dt.noExe') }}</span>
              <button type="button" class="hb-search-btn primary" @click="chooseDtExe">{{ $t('hebrewBooks.fts.dt.chooseExe') }}</button>
            </div>
            <template v-else-if="dtStatus?.needsPortPermission">
              <div class="hb-search-noindex">
                <span>{{ $t('hebrewBooks.fts.dt.needsPermission') }}</span>
                <button type="button" class="hb-search-btn primary" :disabled="dtAllowing" @click="allowDtPort">{{ $t('hebrewBooks.fts.dt.allow') }}</button>
              </div>
              <SearchBanner v-if="dtAllowError" severity="error" :dismissible="false" :message="$t('hebrewBooks.fts.dt.failed', { error: dtAllowError })" />
            </template>
            <SearchBanner v-else-if="dtStatus?.error" severity="error" :dismissible="false" :message="$t('hebrewBooks.fts.dt.failed', { error: dtStatus.error })" />
            <SearchBanner v-else-if="dtStatus && !dtStatus.searchable" severity="info" :dismissible="false" :message="dtStatus.reason || $t('hebrewBooks.fts.dt.notSearchable')" />
            <SearchBanner v-else-if="dtStatus?.warmingUp && !searched" severity="info" :dismissible="false" :message="$t('hebrewBooks.fts.dt.warmingUp')" />
            <SearchBanner v-else-if="!dtStatus && dtChecking" severity="info" :dismissible="false" :message="$t('hebrewBooks.fts.dt.starting')" />
          </template>
          <div v-else-if="indexesLoaded && !index" class="hb-search-noindex">
            <span>{{ $t('hebrewBooks.fts.noIndex') }}</span>
            <button type="button" class="hb-search-btn primary" :disabled="building" @click="buildIndex">{{ $t('hebrewBooks.fts.build') }}</button>
          </div>
          <SearchBanner v-if="buildError && !dtMode" severity="error" :dismissible="false" :message="$t('hebrewBooks.fts.buildFailed', { error: buildError })" />
          <SearchBanner v-if="index?.error && !dtMode" severity="error" :dismissible="false" :message="$t('userSpace.folderIndex.error')" />
          <SearchBanner v-if="folderSearch.error.value" severity="error" :dismissible="false" :message="folderSearch.error.value" />
          <SearchBanner v-if="indexNotice" severity="info" :dismissible="false" :message="indexNotice" />
          <SearchStageRow v-if="searched" split>
            <span>{{ shownHitCount ? $t('hebrewBooks.fts.found', { n: shownHitCount.toLocaleString(), books: bookCount.toLocaleString() }) : '' }}</span>
          </SearchStageRow>
          <FolderTextSearchResultsList
            v-if="resultsMode"
            ref="resultsListRef"
            :zoom="zoom"
            :results="folderSearch.results.value"
            :version="folderSearch.version.value"
            :generation="folderSearch.generation.value"
            :place-kept-in="folderSearch.placeKeptIn.value"
            :query="folderSearch.query.value"
            :is-searching="folderSearch.running.value"
            :initial-index="restoredScroll?.i"
            :initial-offset-px="restoredScroll?.o"
            @open="openHit"
            @search-again="(path) => folderSearch.searchAgain(path, () => onSearch(folderSearch.query.value))"
            @save-scroll="saveScroll"
          />
        </div>
      </template>
    <template #overlay>
      <FullTextSearchIndexingOverlay v-if="progress.shown.value && !dtMode" :state="progress.state.value">
        <template #message>{{ $t(`userSpace.folderIndex.progress.${progress.stage.value ?? 'done'}`) }}</template>
        <template #count>{{ progress.count.value }}</template>
      </FullTextSearchIndexingOverlay>
    </template>
    </FullTextSearchLayout>
  </div>
</template>

<style scoped>
.hb-search-page {
  flex: 1;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.hb-search-results {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.hb-search-state {
  padding: 48px var(--page-gutter, 16px);
  text-align: center;
  color: var(--text-secondary);
  font-size: 13px;
}
.hb-search-noindex {
  display: flex;
  align-items: center;
  gap: 8px;
}
.hb-search-noindex {
  justify-content: space-between;
  padding: 8px var(--page-gutter, 12px);
  font-size: 13px;
  color: var(--text-secondary);
}
.hb-search-btn {
  padding: 6px 14px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.hb-search-btn:hover:not(:disabled) {
  background: var(--hover-bg);
}
.hb-search-btn.primary {
  border-color: var(--accent-color);
  background: var(--accent-color);
  color: #fff;
}
.hb-search-btn.primary:hover:not(:disabled) {
  filter: brightness(1.08);
}
.hb-search-btn.not-now {
  align-self: center;
}
.hb-search-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
