<script setup lang="ts">
import { ref, shallowRef, triggerRef, computed, onMounted, watch } from 'vue'
import { watchDebounced } from '@vueuse/core'
import FullTextSearchCardFilterButton from '@/features/full-text-search/FullTextSearchCardFilterButton.vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useSettingsStore } from '@/stores/settingsStore'
import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'
import MessageBanner from '@/components/MessageBanner.vue'
import FullTextSearchLayout from '@/features/full-text-search/FullTextSearchLayout.vue'
import FullTextSearchBar from '@/features/full-text-search/FullTextSearchBar.vue'
import FullTextSearchOptionsPanel from '@/features/full-text-search/FullTextSearchOptionsPanel.vue'
import { applyWordOptions } from '@/features/full-text-search/queryWordSyntax'
import FullTextSearchFilterPanel from '@/features/full-text-search/FullTextSearchFilterPanel.vue'
import { useFullTextSearch } from '@/features/full-text-search/useFullTextSearch'
import { useFullTextSearchPanelsClose } from '@/features/full-text-search/useFullTextSearchPanelsClose'
import type { FullTextSearchSortOrder } from '@/features/full-text-search/fullTextSearchTypes'
import { useUserSpace } from './useUserSpace'
import { useFolderTextSearch } from './useFolderTextSearch'
import { pickFolder, userSpaceSearch, type FolderTextSearchFile, type UserSpaceSearchRoot } from '@/webview-host/bridge'
import { parseSearchQuery } from '@/features/full-text-search/useFullTextSearchFilters'
import { useLocalPathDisplayStore } from '@/stores/localPathDisplayStore'
import type { SearchBook } from '@/stores/bookSummaries'
import { logError } from '@/utils/errorLog'
import { buildFolderSearchResultTree, type FolderIds } from './folderSearchResultTree'
import { categoryCheckStates } from '@/features/full-text-search/fullTextSearchFilterTree'
import { isSameOrUnder, scopeKey, scopeMatcher, type SearchScope } from './folderSearchScope'
import { useTabStore } from '@/stores/tabStore'
import FolderTextSearchResultsList from './FolderTextSearchResultsList.vue'

/**
 * Full-text search over UserSpace: the library search's page (same frame, bar, options and
 * filter panel), with UserSpace's roots in the filter instead of the catalog.
 *
 * IN DEVELOPMENT (dev builds only): there is no UserSpace index yet, so a search only says so.
 */

const paneNavigation = usePaneNavigation()
const tabId = paneNavigation.activeTabId
const settings = useSettingsStore()
const { ROOT, ensureLoaded, unload, load, pathOf, folderNode } = useUserSpace()
/** The folder the folder button picked, shown on top of the filter tree; null = none. */
const pickedNode = shallowRef<CategoryNode | null>(null)
/** The filter tree's top rows: the picked folder, then the UserSpace roots. */
const filterRoots = computed(() => (pickedNode.value ? [pickedNode.value, ...ROOT.value.children] : ROOT.value.children))
const folderSearch = useFolderTextSearch()
const tabStore = useTabStore()

// Only the option state is used - nothing is searched until the index exists.
const { maxWordDistance, requireOrdered, allWords, setAllWords, perWord, isOptionsActive } = useFullTextSearch()

const searchQuery = ref('')
const sortOrder = ref<FullTextSearchSortOrder>('catalogOrder')
const searched = ref(false)
const isFilterOpen = ref(false)
const isOptionsOpen = ref(false)
const showOptionsCard = computed(() => !searched.value && !isOptionsOpen.value)

const searchBarRef = ref<InstanceType<typeof FullTextSearchBar> | null>(null)
const filterPanelRef = ref<HTMLElement | null>(null)
const optionsPanelRef = ref<HTMLElement | null>(null)
// In the card the filter toggle is the card's own button beside the bar (as on the library search).
const cardFilterBtn = ref<InstanceType<typeof FullTextSearchCardFilterButton> | null>(null)
const cardFilterBtnRef = computed(() => cardFilterBtn.value?.el ?? null)
const panelToggles = computed(() => ({
  filterBtnRef: showOptionsCard.value ? cardFilterBtnRef.value : searchBarRef.value?.filterBtnRef ?? null,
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
  startSearch(term)
}
// The folder button: the user picks any folder on the computer, and its files are searched.
async function onFolderSearch(q: string) {
  if (!q.trim()) return
  const folder = await pickFolder()
  if (!folder) return
  // The picked folder joins the filter tree on top, checked; the UserSpace roots go unchecked.
  const node = folderNode(folder)
  pickedNode.value = ROOT.value.children.includes(node) ? null : node
  uncheckAll()
  const folders = new Set(uncheckedFolderIds.value)
  folders.delete(node.id)
  uncheckedFolderIds.value = folders
  startSearch(q)
}
function onClear() {
  searched.value = false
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
const scope = computed(currentScope)

let searchedKey = ''
function startSearch(term: string) {
  searched.value = true
  uncheckedResultFolders.value = new Set()
  const { folders, skipped } = currentScope()
  searchedKey = scopeKey({ folders, skipped })
  // The options panel's choices reach the service as query syntax, as on the library search (applyWordOptions).
  const sent = applyWordOptions(term.replace(/\|/g, ' | '), allWords.value, perWord.value)
  void folderSearch.start(term, folders, skipped, { query: sent, maxWordDistance: maxWordDistance.value, requireOrdered: requireOrdered.value })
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
  return { folders, skipped }
}

function fileName(path: string): string {
  return path.substring(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1)
}

/** Opens the file in FastDocView at the hit paragraph, in a new tab so the results stay. */
async function openHit(path: string, blockIndex: number, isNote = false) {
  const name = fileName(path)
  const dot = name.lastIndexOf('.')
  const title = dot > 0 ? name.substring(0, dot) : name
  const route = '/fast-doc-view' as const
  const targetTabId = paneNavigation.openTab({ route, title }).id
  // The page reads its start block from the tab's view state when it mounts.
  // The search's query goes in the document's search bar, so the hit shows marked (the page reads the same query language).
  const opened = folderSearch.searchedWith()
  await tabStore.setTabViewState(targetTabId, { fastDocViewBlockIndex: blockIndex, fastDocViewBlockOffset: 0, ...(opened ? { fastDocViewPendingSearch: { ...opened, inNotes: isNote } } : {}) })
  tabStore.updateTab(targetTabId, { route, title, localFileName: name, localFilePath: path, localFileVirtualUrl: undefined, isOtzariaAddin: false })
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
}
function uncheckAll() {
  checkedBookIds.value = new Set()
  uncheckedFilePaths.value = new Set(allFilePaths.value)
  uncheckedFolderIds.value = new Set(filterRoots.value.flatMap(computerFolderIds))
  uncheckedCatalogIds.value = new Set(filterRoots.value.flatMap(catalogFolderIds))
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
  const books = new Set(checkedBookIds.value)
  const files = new Set(uncheckedFilePaths.value)
  const folders = new Set(uncheckedFolderIds.value)
  for (const id of subtreeBookIds(node)) on ? books.add(id) : books.delete(id)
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
  if (uncheckedCatalogIds.value.has(node.id))
    uncheckedCatalogIds.value = new Set([...uncheckedCatalogIds.value, ...node.children.map((c) => c.id)])
  if (!uncheckedFolderIds.value.has(node.id)) return
  uncheckedFilePaths.value = new Set([...uncheckedFilePaths.value, ...(node.files ?? []).map((f) => f.path)])
  uncheckedFolderIds.value = new Set([...uncheckedFolderIds.value, ...node.children.flatMap(computerFolderIds)])
}
function onCollapseNode(node: CategoryNode) {
  unload(node)
}

// Books of roots added or removed, and of catalog folders loaded, follow: new ones arrive
// checked unless their folder was unchecked.
watch(allBookIds, (ids, before) => {
  const prev = new Set(before ?? [])
  const added = ids.filter((id) => !prev.has(id) && !uncheckedCatalogIds.value.has(bookCategoryById.value.get(id) ?? NaN))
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
const resultsMode = computed(() => searched.value && folderSearch.files.value.length > 0)

// The results shown: those inside the filter's current scope. Kept in place, a poll costing only its
// NEW files (`seen` says how far `folderSearch.files` was read); a scope change or a new search reads
// them all again, once.
const shownFiles = shallowRef<FolderTextSearchFile[]>([])
const shownResultPaths = shallowRef(new Set<string>())
const shownHitCount = ref(0)
const shownVersion = ref(0)
const resultCount = ref(0)
/** Folders whose Hebrew names were asked for in this search. */
const askedFolders = new Set<string>()
/** The result tree's folder ids, for one search. */
let resultFolderIds: FolderIds = new Map()
let seen = 0
let seenGeneration = -1
let inScope = scopeMatcher({ folders: [], skipped: [] })

function readResults(fromStart: boolean) {
  const all = folderSearch.files.value
  if (folderSearch.generation.value !== seenGeneration) {
    seenGeneration = folderSearch.generation.value
    askedFolders.clear()
    resultFolderIds = new Map()
    fromStart = true
  }
  if (fromStart) {
    seen = 0
    shownFiles.value = []
    shownResultPaths.value = new Set()
    shownHitCount.value = 0
  }
  const shown = shownFiles.value
  const paths = shownResultPaths.value
  const newFolders: string[] = []
  for (; seen < all.length; seen++) {
    const file = all[seen]!
    if (inScope(file.path)) {
      shown.push(file)
      paths.add(file.path)
      shownHitCount.value += file.hits.length
    }
    // Hebrew names of the Torat Emet folders on the result's path.
    for (let folder = folderOfPath(file.path); folder.length > 3 && !askedFolders.has(folder); folder = folderOfPath(folder)) {
      askedFolders.add(folder)
      newFolders.push(folder)
    }
  }
  resultCount.value = all.length
  if (newFolders.length) void pathDisplay.request(newFolders.map((path) => ({ path, isFolder: true })))
  triggerRef(shownFiles)
  triggerRef(shownResultPaths)
  shownVersion.value++
}
watch(() => folderSearch.version.value, () => readResults(false))
// The scope object is remade whenever the tree it reads changes (a folder opened, loaded); only a
// real change of scope re-reads the results.
let matcherKey: string | null = null
watch(scope, (s) => {
  const key = scopeKey(s)
  if (key === matcherKey) return
  matcherKey = key
  inScope = scopeMatcher(s)
  readResults(true)
}, { immediate: true })

// The result tree: built only while the filter panel is open (it is what the panel draws).
const resultTree = computed(() => {
  void shownVersion.value
  const paths = isFilterOpen.value && resultsMode.value ? folderSearch.files.value.map((f) => f.path) : []
  return buildFolderSearchResultTree(paths, {
    folderTitle: (p) => pathDisplay.titleOf(p, true),
    fileTitle: (p) => pathDisplay.titleOf(p, false),
  }, resultFolderIds)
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
    if (searched.value && folderSearch.query.value) startSearch(folderSearch.query.value)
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

onMounted(async () => {
  await load()
  checkAll()
  searchBarRef.value?.focus({ silent: true })
})
</script>

<template>
  <FullTextSearchLayout
    :show-options-card="showOptionsCard"
    :is-options-open="isOptionsOpen"
    :is-filter-open="isFilterOpen"
    :card-filter-anchor="cardFilterBtnRef"
    :instance-key="`us-${tabId}`"
  >
    <template #bar>
      <FullTextSearchBar
        ref="searchBarRef"
        v-model:search-query="searchQuery"
        v-model:sort-order="sortOrder"
        :is-searching="folderSearch.running.value"
        :result-count="0"
        :total-result-count="0"
        show-folder-search
        :filter-count="resultsMode ? shownResultPaths.size : checkedBookIds.size + checkedFilePaths.size"
        :at-filter-count="atFilters.length"
        :is-options-open="isOptionsOpen"
        :is-options-active="isOptionsActive"
        :show-options-toggle="!showOptionsCard"
        :show-filter-toggle="!showOptionsCard"
        @search="onSearch"
        @folder-search="onFolderSearch"
        @cancel="folderSearch.cancel()"
        @clear="onClear"
        @toggle-filter="isFilterOpen = !isFilterOpen"
        @toggle-options="isOptionsOpen = !isOptionsOpen"
      />
    </template>
    <template #card-bar-end>
      <FullTextSearchCardFilterButton
        ref="cardFilterBtn"
        :label="$t('userSpace.folderSearchFilter')"
        :active="atFilters.length > 0"
        :expanded="isFilterOpen"
        @toggle="isFilterOpen = !isFilterOpen"
      />
    </template>
    <template #options>
      <FullTextSearchOptionsPanel
        v-if="isOptionsOpen"
        ref="optionsPanelRef"
        :max-word-distance="maxWordDistance"
        :require-ordered="requireOrdered"
        :context-words="settings.searchContextMarginWords"
        :all-words="allWords"
        :per-word="perWord"
        :query="searchQuery"
        @update:max-word-distance="maxWordDistance = $event"
        @update:require-ordered="requireOrdered = $event"
        @update:context-words="settings.searchContextMarginWords = $event"
        @set-all-words="setAllWords"
        @update:per-word="perWord = $event"
        @close="isOptionsOpen = false"
      />
    </template>
    <template #card-options>
      <FullTextSearchOptionsPanel
        as-card
        :max-word-distance="maxWordDistance"
        :require-ordered="requireOrdered"
        :context-words="settings.searchContextMarginWords"
        :all-words="allWords"
        :per-word="perWord"
        :query="searchQuery"
        @update:max-word-distance="maxWordDistance = $event"
        @update:require-ordered="requireOrdered = $event"
        @update:context-words="settings.searchContextMarginWords = $event"
        @set-all-words="setAllWords"
        @update:per-word="perWord = $event"
      />
    </template>
    <template #results>
      <div class="folder-search">
        <MessageBanner v-if="!searched" class="folder-search__banner" severity="info" :dismissible="false" :message="$t('userSpace.folderSearchHint')" />
        <MessageBanner v-if="folderSearch.error.value" class="folder-search__banner" severity="error" :dismissible="false" :message="folderSearch.error.value" />
        <div v-if="searched" class="folder-search__status">
          <span v-if="folderSearch.running.value && folderSearch.filesTotal.value < 0">{{ $t('userSpace.folderSearchListing', { searched: folderSearch.filesSearched.value }) }}</span>
          <span v-else-if="folderSearch.running.value">{{ $t('userSpace.folderSearchProgress', { searched: folderSearch.filesSearched.value, total: folderSearch.filesTotal.value }) }}</span>
          <span v-if="shownFiles.length">{{ $t('userSpace.folderSearchSummary', { hits: shownHitCount, files: shownFiles.length }) }}</span>
          <span v-else-if="!folderSearch.running.value && !folderSearch.error.value">{{ $t('userSpace.folderSearchNone') }}</span>
          <span v-if="folderSearch.filesFailed.value" class="folder-search__failed">{{ $t('userSpace.folderSearchFailed', { n: folderSearch.filesFailed.value }) }}</span>
        </div>
        <FolderTextSearchResultsList
          v-if="folderSearch.files.value.length"
          :files="shownFiles"
          :version="shownVersion"
          :generation="folderSearch.generation.value"
          :query="folderSearch.query.value"
          @open="openHit"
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
  </FullTextSearchLayout>
</template>

<style scoped>
.folder-search {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.folder-search__banner {
  margin: 8px 12px 0;
}
.folder-search__status {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  padding: 6px var(--page-gutter, 14px);
  color: var(--text-secondary);
  font-size: 0.9em;
}
.folder-search__failed {
  color: var(--text-secondary);
  opacity: 0.8;
}

</style>
