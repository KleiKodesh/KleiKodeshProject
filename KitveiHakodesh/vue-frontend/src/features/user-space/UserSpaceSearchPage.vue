<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useSettingsStore } from '@/stores/settingsStore'
import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'
import MessageBanner from '@/components/MessageBanner.vue'
import FullTextSearchLayout from '@/features/full-text-search/FullTextSearchLayout.vue'
import FullTextSearchBar from '@/features/full-text-search/FullTextSearchBar.vue'
import FullTextSearchOptionsPanel from '@/features/full-text-search/FullTextSearchOptionsPanel.vue'
import FullTextSearchFilterPanel from '@/features/full-text-search/FullTextSearchFilterPanel.vue'
import { useFullTextSearch } from '@/features/full-text-search/useFullTextSearch'
import { useFullTextSearchPanelsClose } from '@/features/full-text-search/useFullTextSearchPanelsClose'
import type { FullTextSearchSortOrder } from '@/features/full-text-search/fullTextSearchTypes'
import { useUserSpace } from './useUserSpace'
import { useFolderTextSearch } from './useFolderTextSearch'
import { pickFolder } from '@/webview-host/bridge'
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
const { ROOT, ensureLoaded, unload, load, pathOf } = useUserSpace()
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
useFullTextSearchPanelsClose({ searchBarRef, filterPanelRef, optionsPanelRef, isFilterOpen, isOptionsOpen })

// There is no UserSpace index yet, so every search (Enter, the search button, the folder button) is the
// folder search: FastDocView's own search over every file in the checked folders, file by file.
function onSearch(q: string) {
  if (!q.trim()) return
  searched.value = true
  const { folders, skipped } = searchScope()
  void folderSearch.start(q, folders, skipped)
}
// The folder button: the user picks any folder on the computer, and its files are searched.
async function onFolderSearch(q: string) {
  if (!q.trim()) return
  const folder = await pickFolder()
  if (!folder) return
  searched.value = true
  void folderSearch.start(q, [folder], [])
}
function onClear() {
  searched.value = false
  folderSearch.clear()
}

/** The checked roots, and what the user unchecked under them (folders by path, files by path). */
function searchScope(): { folders: string[]; skipped: string[] } {
  const folders: string[] = []
  for (const root of ROOT.value.children) {
    const path = pathOf(root)
    if (path && !uncheckedFolderIds.value.has(root.id)) folders.push(path)
  }
  const skipped: string[] = [...uncheckedFilePaths.value]
  const walk = (node: CategoryNode) => {
    const path = pathOf(node)
    if (path && uncheckedFolderIds.value.has(node.id)) skipped.push(path)
    else node.children.forEach(walk)
  }
  ROOT.value.children.forEach((root) => root.children.forEach(walk))
  return { folders, skipped }
}

function fileName(path: string): string {
  return path.substring(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1)
}

/** Opens the file in FastDocView at the hit paragraph, in a new tab so the results stay. */
async function openHit(path: string, blockIndex: number) {
  const name = fileName(path)
  const dot = name.lastIndexOf('.')
  const title = dot > 0 ? name.substring(0, dot) : name
  const route = '/fast-doc-view' as const
  const targetTabId = paneNavigation.openTab({ route, title }).id
  // The page reads its start block from the tab's view state when it mounts.
  await tabStore.setTabViewState(targetTabId, { fastDocViewBlockIndex: blockIndex, fastDocViewBlockOffset: 0 })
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
const allBookIds = computed(() => [...new Set(ROOT.value.children.flatMap(subtreeBookIds))])
// The panel's own-state set: unchecked computer folders and unchecked catalog folders (ids never clash).
const uncheckedPanelFolderIds = computed(() => new Set([...uncheckedFolderIds.value, ...uncheckedCatalogIds.value]))
const bookCategoryById = computed(() => {
  const map = new Map<number, number>()
  const walk = (node: CategoryNode) => {
    for (const b of node.books) map.set(b.id, node.id)
    node.children.forEach(walk)
  }
  ROOT.value.children.forEach(walk)
  return map
})
// ROOT is rebuilt whenever a folder's contents arrive, so these follow every load.
const allFilePaths = computed(() => loadedFilePaths(ROOT.value))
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
  uncheckedFolderIds.value = new Set(ROOT.value.children.flatMap(computerFolderIds))
  uncheckedCatalogIds.value = new Set(ROOT.value.children.flatMap(catalogFolderIds))
}
const selectAllState = computed(() => {
  const total = allBookIds.value.length + allFilePaths.value.length
  const checked = checkedBookIds.value.size + checkedFilePaths.value.size
  const foldersOff = uncheckedFolderIds.value.size > 0 || uncheckedCatalogIds.value.size > 0
  return { checked: total > 0 && checked === total && !foldersOff, indet: (checked > 0 && checked < total) || (checked > 0 && foldersOff) }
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
        :filter-count="checkedBookIds.size + checkedFilePaths.size"
        :at-filter-count="0"
        :is-options-open="isOptionsOpen"
        :is-options-active="isOptionsActive"
        :show-options-toggle="!showOptionsCard"
        @search="onSearch"
        @folder-search="onFolderSearch"
        @cancel="folderSearch.cancel()"
        @clear="onClear"
        @toggle-filter="isFilterOpen = !isFilterOpen"
        @toggle-options="isOptionsOpen = !isOptionsOpen"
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
          <span v-if="folderSearch.files.value.length">{{ $t('userSpace.folderSearchSummary', { files: folderSearch.files.value.length }) }}</span>
          <span v-else-if="!folderSearch.running.value && !folderSearch.error.value">{{ $t('userSpace.folderSearchNone') }}</span>
          <span v-if="folderSearch.filesFailed.value" class="folder-search__failed">{{ $t('userSpace.folderSearchFailed', { n: folderSearch.filesFailed.value }) }}</span>
        </div>
        <FolderTextSearchResultsList
          v-if="folderSearch.files.value.length"
          :files="folderSearch.files.value"
          :version="folderSearch.version.value"
          :generation="folderSearch.generation.value"
          :query="folderSearch.query.value"
          @open="openHit"
        />
      </div>
    </template>
    <template #filter>
      <FullTextSearchFilterPanel
        ref="filterPanelRef"
        :nodes="ROOT.children"
        :checked-book-ids="checkedBookIds"
        :checked-file-paths="checkedFilePaths"
        :unchecked-folder-ids="uncheckedPanelFolderIds"
        :select-all-state="selectAllState"
        :book-title-search="false"
        :result-counts="noResultCounts"
        :at-filters="[]"
        @toggle-book="toggleBook"
        @toggle-file="toggleFile"
        @toggle-category="onToggleCategory"
        @expand-node="onExpandNode"
        @collapse-node="onCollapseNode"
        @check-all="checkAll"
        @uncheck-all="uncheckAll"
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
