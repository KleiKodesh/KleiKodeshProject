<script setup lang="ts">
import SearchPageLayout from '@/components/SearchPageLayout.vue'
import { ref, computed, onMounted, onBeforeUnmount, onScopeDispose, watch } from 'vue'
import { registerPositionCapture } from '@/webview-host/persistenceFlush'
import { useTabText } from '@/composables/useTabText'
import { storeToRefs } from 'pinia'
import FilterPills from '@/components/FilterPills.vue'
import { IconFolderAdd20Regular, IconLibrary20Regular, IconDelete20Regular } from '@iconify-prerendered/vue-fluent'
import BookCatalogTitleBar from '@/features/book-catalog/BookCatalogTitleBar.vue'
import type { CategoryNode, LocalFileItem } from '@/features/book-catalog/bookCatalogTree'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import InputSpinner from '@/components/InputSpinner.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import UserSpaceCatalogPicker from './UserSpaceCatalogPicker.vue'
import BookCatalogSearch from '@/features/book-catalog/BookCatalogSearch.vue'
import type { TocFsItem } from '@/features/book-catalog/useBookCatalogSearch'
import { useUserSpaceSearch } from './useUserSpaceSearch'
import { arraySearchSource } from '@/features/book-catalog/useBookCatalogSearch'
import { useCatalogPageShell } from '@/features/book-catalog/useCatalogPageShell'
import { useSearchIndexStatus, useLocalFileIndexBuildPolling } from '@/composables/useSearchIndexStatus'
import { useUserSpace } from './useUserSpace'
import { useUserSpaceIndexes } from './useUserSpaceIndexes'
import FolderIndexLocationChoice from './FolderIndexLocationChoice.vue'
import { dismissToast, showToast } from '@/composables/useToast'
import { logError } from '@/utils/errorLog'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabStore } from '@/stores/tabStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUserSpaceStore, userSpaceRootKey } from '@/stores/userSpaceStore'
import { opensInFastDocView } from '@/utils/fastDocViewFiles'
import { pickFolder, openLocalFile, checkUserSpaceFolder } from '@/webview-host/bridge'
import type { BookRow } from '@/webview-host/queries.types'
import { t } from '@/i18n'

// The catalog page's shape - same address bar, same four views - over the user's own
// roots (see useUserSpace), and the catalog's search over them (useUserSpaceSearch).

const paneNavigation = usePaneNavigation()
const tabStore = useTabStore()
const userSpaceStore = useUserSpaceStore()
const { loaded: rootsLoaded, roots } = storeToRefs(userSpaceStore)
const { ROOT, openFolderPath, pathKeys, restorePathKeys, path, treeItems, currentError, rootKeyOf, ensureLoaded, unload, unloadAll, enter, navigateTo, navigateToSibling, removeRoot, load, pathOf } =
  useUserSpace()

const { userSpaceView: view, userSpaceIndexLocationAsked } = storeToRefs(useSettingsStore())
const isEmpty = computed(() => rootsLoaded.value && !ROOT.value.children.length)

// "Add folder" closes the list of roots: the top level only (the tree always shows it), never inside a folder.
const addItem = computed(() =>
  view.value === 'tree' || path.value.length === 1
    ? { title: t('userSpace.addFolder'), tooltip: t('userSpace.addComputerFolder') }
    : undefined,
)

const contentRef = ref<HTMLElement | null>(null)

const searchQuery = ref('')
useTabText('user-space', searchQuery, { persist: true })

// Root pills under the bar: narrow the search to some roots. None chosen = every root. The
// choice goes to the service, so the narrowing happens inside the indexes like the rest.
const selectedRootKeys = ref<string[]>([...(paneNavigation.activeTab.userSpaceRootKeys ?? [])])
const searchRoots = computed(() => {
  const chosen = roots.value.filter((r) => selectedRootKeys.value.includes(userSpaceRootKey(r)))
  // None found: a saved choice whose root was removed while the page was away narrows nothing.
  return chosen.length ? chosen : roots.value
})
const rootPillItems = computed(() =>
  roots.value.map((root) => ({
    key: userSpaceRootKey(root),
    label: userSpaceStore.rootTitle(root),
    title: root.kind === 'computer' ? root.path : userSpaceStore.rootTitle(root),
  })),
)
// A removed root drops out of the selection, so it cannot leave the search narrowed to nothing.
watch(roots, (list) => {
  const keys = new Set(list.map(userSpaceRootKey))
  selectedRootKeys.value = selectedRootKeys.value.filter((k) => keys.has(k))
})

const { results: searchItems, searching: searchBusy, isSearching } = useUserSpaceSearch(searchQuery, searchRoots)
const searchSource = arraySearchSource(searchItems, searchBusy)

const {
  activeViewComponent, activeViewProps, searchResultsView, isCardsView, setView,
  activeViewRef, searchResultsRef, searchInputRef,
  editingSearch, showSearch, focusSearchInput, openSearch, onSearchBlur, onSearchKeydown,
  onEnterFolder, onNavigate, onNavigateToSibling, onGoHome,
} = useCatalogPageShell({ view, root: ROOT, path, treeItems, searchQuery, isSearching, enter, navigateTo, navigateToSibling, onGoHome: unloadAll })
const { statusText: catalogStatusText, isUnavailable: isCatalogUnavailable } = useSearchIndexStatus('catalogToc', t)
// UserSpace searches the same file index as the local file search, so it says the same
// "index is being built (NN%)" while that index is not ready.
const { status: fileIndexStatus, statusText: fileStatusText } = useSearchIndexStatus('localFiles', t)
useLocalFileIndexBuildPolling(searchBusy)
const isIndexUnavailable = computed(() => isCatalogUnavailable.value)
const indexStatusText = computed(() =>
  catalogStatusText.value ?? (fileIndexStatus.value.kind === 'building' ? fileStatusText.value : null))
// ── Navigation ───────────────────────────────────────────────────────────────
function onExpandFolder(node: CategoryNode) {
  void ensureLoaded(node)
}
function onCollapseFolder(node: CategoryNode) {
  unload(node)
}
// A folder to open at, stamped on the tab by a home folder card. One-shot, like the catalog's catalogCategoryId.
// The bar and content stay hidden until the walk ends, so the root never flashes first.
const openingFolder = ref(false)
watch(
  () => paneNavigation.activeTab.userSpaceFolderPath,
  async (folderPath) => {
    if (folderPath === undefined) return
    paneNavigation.updateActiveTab({ userSpaceFolderPath: undefined })
    openingFolder.value = true
    searchQuery.value = ''   // the text left in the box would cover the folder
    editingSearch.value = false
    try {
      if (!(await openFolderPath(folderPath))) openSearch()
    } finally {
      openingFolder.value = false
    }
    focusSearchInput()
  },
  { immediate: true },
)

// The folder the page was left in (tab switch, Back/Forward, session reload) comes back; a fresh
// navigation or a new tab has none saved (tabStore.applyTabPatch). A home folder card's stamp wins.
const tabId = paneNavigation.activeTabId
const savedPath = paneNavigation.activeTab.userSpaceBrowsePath
const restoringFolder = !!savedPath?.length && paneNavigation.activeTab.userSpaceFolderPath === undefined
if (restoringFolder) {
  openingFolder.value = true
  void restorePathKeys(savedPath!).then((whole) => {
    openingFolder.value = false
    editingSearch.value = false
    if (searchQuery.value || (!whole && path.value.length === 1)) openSearch()
    else focusSearchInput()
  })
}
function saveFolder() {
  tabStore.updateTab(tabId, { userSpaceRootKeys: selectedRootKeys.value.length ? [...selectedRootKeys.value] : undefined })
  // Still walking to the saved folder: the path is not where the reader is.
  if (openingFolder.value) return
  const keys = pathKeys()
  tabStore.updateTab(tabId, { userSpaceBrowsePath: keys.length ? keys : undefined })
}
onScopeDispose(registerPositionCapture(saveFolder, tabId))   // a restart returns to it too
onBeforeUnmount(saveFolder)

onMounted(() => {
  void userSpaceStore.claimDefaultFolders().then((rejected) => {
    // Same notice as a folder the user picked that file search cannot reach.
    if (rejected.length > 0) notice.value = `${t('userSpace.folderNotSupported')} ${t(`userSpace.folderReason.${rejected[0]!.reason || 'notIndexedDrive'}`)}`
  })
  void adoptIndexedFolders()
  void load()
  // The field only exists while showSearch is true, so swap it in before focusing.
  if (!openingFolder.value) openSearch()
})

// ── Opening ──────────────────────────────────────────────────────────────────
function onSelectBook(book: Pick<BookRow, 'id' | 'title'>, openInNewTab = false) {
  paneNavigation.openOrUpdateActiveTab({ title: book.title, route: '/book-view', bookId: book.id }, openInNewTab)
}

function onSelectToc(item: TocFsItem, openInNewTab = false) {
  paneNavigation.openOrUpdateActiveTab(
    {
      title: item.book.title,
      route: '/book-view',
      bookId: item.book.id,
      openTocEntryId: item.tocEntryId,
      openTocLineIndex: item.tocLineIndex ?? undefined,
    },
    openInNewTab,
  )
}

// Same steps as the file-search page's open: FastDocView types open straight off the
// path; the rest are authorized by the service first and routed by what it serves.
async function onSelectFile(file: LocalFileItem, openInNewTab = false) {
  openInNewTab ||= !!paneNavigation.opensNewTabs
  const dot = file.name.lastIndexOf('.')
  const title = file.title || (dot > 0 ? file.name.substring(0, dot) : file.name)
  const ext = dot > 0 ? file.name.substring(dot).toLowerCase() : ''
  const route = opensInFastDocView(file.path) ? '/fast-doc-view' : ext === '.htm' || ext === '.html' ? '/html-view' : '/pdf-view'
  // Patched by id: the active tab may change while openLocalFile awaits.
  const targetTabId = openInNewTab ? paneNavigation.openTab({ route, title }).id : paneNavigation.openTargetTabId

  if (route === '/fast-doc-view') {
    tabStore.updateTab(targetTabId, {
      route,
      title,
      localFileName: file.name,
      localFilePath: file.path,
      localFileVirtualUrl: undefined,
      isOtzariaAddin: false,
    })
    return
  }
  const restored = await openLocalFile(file.path)
  if (!restored?.url) return
  const servedRoute = restored.kind === 'html' ? '/html-view' : restored.kind === 'pdf' ? '/pdf-view' : route
  tabStore.updateTab(targetTabId, {
    route: servedRoute as '/html-view' | '/pdf-view',
    title,
    localFileName: file.name,
    localFilePath: file.path,
    localFileVirtualUrl: restored.url,
    isOtzariaAddin: false,
  })
}

// ── Adding and removing roots ────────────────────────────────────────────────
const notice = ref<string | null>(null)
const pickingFromCatalog = ref(false)
const catalogPickerBtn = ref<HTMLElement | null>(null)
/** The library button opens the dropdown or closes it (the dropdown leaves clicks on it to the button). */
function toggleCatalogPicker() {
  pickingFromCatalog.value = !pickingFromCatalog.value
}

// Only folders the file search covers can be added for now - the search could not reach the
// rest. The message names the reason, so a refusal is never a mystery.
async function addComputerFolder() {
  const picked = await pickFolder(t('userSpace.addComputerFolder'))
  focusSearchInput()
  if (!picked) return
  const check = await checkUserSpaceFolder(picked)
  if (!check.covered) {
    notice.value = `${t('userSpace.folderNotSupported')} ${t(`userSpace.folderReason.${check.reason || 'notIndexedDrive'}`)}`
    return
  }
  if (!userSpaceStore.addComputerFolder(picked, check.volume)) {
    notice.value = t('userSpace.alreadyAdded')
    return
  }
  // Adding does not index: a banner that goes away by itself offers it (the folder's own button stays).
  await ensureIndexesLoaded()
  if (indexesLoaded.value && !isIndexed(picked)) offerToast = showToast(t('userSpace.folderIndex.offer'), { duration: 10_000, onClick: () => void requestIndex(picked) })
}

/** The offer goes with the page: its click needs it. */
let offerToast = 0
onBeforeUnmount(() => { if (offerToast) dismissToast(offerToast) })

// ── A folder's index: only an indexed folder is in the content search ──
const { loaded: indexesLoaded, ensureLoaded: ensureIndexesLoaded, userIndexes, isIndexed, indexFolder, removeIndex, adoptIndexedFolders, indexesGoneWith, refresh: refreshIndexes } = useUserSpaceIndexes()
const canIndex = (node: CategoryNode) => {
  const folder = rootKeyOf(node) !== null ? pathOf(node) : undefined
  return !!folder && indexesLoaded.value && !isIndexed(folder)
}
/** The folder waiting for the first index's question: where are the indexes kept? */
const askingLocationFor = ref<string | null>(null)
async function requestIndex(folder: string) {
  if (!userIndexes.value.length && !userSpaceIndexLocationAsked.value) {
    askingLocationFor.value = folder
    return
  }
  try {
    await indexFolder(folder)
    showToast(t('userSpace.folderIndex.started'))
  } catch (e) {
    logError(`user space: index ${folder}`, e)
    notice.value = `${t('userSpace.folderIndex.addFailed', { folder })}: ${e instanceof Error ? e.message : String(e)}`
  }
}
function onIndexFolder(node: CategoryNode) {
  const folder = pathOf(node)
  if (folder) void requestIndex(folder)
  focusSearchInput()
}
function onLocationChosen() {
  userSpaceIndexLocationAsked.value = true
  const folder = askingLocationFor.value
  askingLocationFor.value = null
  if (folder) void requestIndex(folder)
}
function addWholeCatalog() {
  pickingFromCatalog.value = false
  if (!userSpaceStore.addWholeCatalog(t('userSpace.wholeCatalog'))) notice.value = t('userSpace.alreadyAdded')
  focusSearchInput()
}
function addCatalogFolder(node: CategoryNode) {
  pickingFromCatalog.value = false
  if (!userSpaceStore.addCatalogCategory(node.id, node.title)) notice.value = t('userSpace.alreadyAdded')
  focusSearchInput()
}

// Remove: on a root's own row/card, shown on hover or keyboard highlight; asks first.
const removing = ref<{ key: string; title: string; hasIndex: boolean } | null>(null)
const canRemove = (node: CategoryNode) => rootKeyOf(node) !== null
function onRemoveFolder(node: CategoryNode) {
  const key = rootKeyOf(node)
  if (key) removing.value = { key, title: node.title, hasIndex: indexesGoneWith(key).length > 0 }
}
// Move: drag a root by its handle onto another root to change the order.
function onMoveFolder(from: CategoryNode, to: CategoryNode) {
  const fromKey = rootKeyOf(from)
  const toKey = rootKeyOf(to)
  if (fromKey && toKey) userSpaceStore.move(fromKey, toKey)
  focusSearchInput()
}
async function confirmRemove() {
  const key = removing.value?.key
  removing.value = null
  focusSearchInput()
  if (!key) return
  // The index first: a folder whose index could not be deleted stays in the list, so no index is left without its folder.
  let busyToast = 0
  try {
    // Read afresh (the other page may have indexed it). Not known which index it has: removed now, the index would bring it back.
    if (key.startsWith('computer:') && !(await refreshIndexes())) throw new Error(t('userSpace.folderIndex.statusUnknown'))
    const gone = indexesGoneWith(key)
    if (gone.length) busyToast = showToast(t('userSpace.folderIndex.removing'), { duration: 0 })
    for (const folder of gone) {
      const result = await removeIndex(folder)
      if (result.deleteError) notice.value = t('userSpace.folderIndex.deleteLeft', { directory: result.directory })
    }
  } catch (e) {
    logError(`user space: remove the index of ${key}`, e)
    notice.value = `${t('userSpace.removeFailed')} ${e instanceof Error ? e.message : String(e)}`
    return
  } finally {
    if (busyToast) dismissToast(busyToast)
  }
  removeRoot(key)
}
</script>

<template>
  <SearchPageLayout class="user-space-page">
    <template #bar>
      <BookCatalogTitleBar
        :class="{ 'matches-grid': isCardsView, 'is-opening': openingFolder }"
        :view="view"
        :path="path"
        :show-search="showSearch"
        @set-view="setView"
        @navigate="onNavigate"
        @navigate-to-sibling="onNavigateToSibling($event.atIndex, $event.node)"
        @open-search="openSearch"
        @go-home="onGoHome"
      >
        <template #search>
          <input
            ref="searchInputRef"
            v-model="searchQuery"
            type="search"
            class="search-input"
            :placeholder="$t('userSpace.searchPlaceholder')"
            autocomplete="off"
            @keydown="onSearchKeydown"
            @blur="onSearchBlur"
          />
          <!-- A running search shows in the field, like the address bar's - not in the content. -->
          <InputSpinner :active="isSearching && searchBusy" />
        </template>
        <template #actions>
          <button ref="catalogPickerBtn" class="bar-btn pill-btn" :title="$t('userSpace.addCatalogFolder')" @mousedown.prevent @click="toggleCatalogPicker">
            <IconLibrary20Regular />
          </button>
          <button class="bar-btn pill-btn" :title="$t('userSpace.addComputerFolder')" @mousedown.prevent @click="addComputerFolder">
            <IconFolderAdd20Regular />
          </button>
        </template>
      </BookCatalogTitleBar>
    </template>
    <!-- Shown while searching, with more than one root to choose between. -->
    <FilterPills
      v-if="isSearching && roots.length > 1"
      v-model="selectedRootKeys"
      class="root-pills"
      one-row
      :aria-label="$t('userSpace.rootPills')"
      :items="rootPillItems"
      :all-label="$t('userSpace.allRoots')"
      item-test-id="user-space-root-pill"
    />
    <MessageBanner v-if="notice" class="notice" :message="notice" @dismiss="notice = null" />
    <div ref="contentRef" class="user-space-content" :class="{ 'is-opening': openingFolder, 'is-empty': isEmpty }">
      <LoadingAnimation v-if="!rootsLoaded" />
      <FolderIndexLocationChoice v-else-if="askingLocationFor" location="userSpace" @chosen="onLocationChosen">
        <button type="button" class="cancel-index" @click="askingLocationFor = null">{{ $t('components.cancel') }}</button>
      </FolderIndexLocationChoice>
      <template v-else>
        <p v-if="isEmpty" class="empty">{{ $t('userSpace.empty') }}</p>
        <MessageBanner
          v-if="currentError && view !== 'tree'"
          class="notice"
          :message="$t('userSpace.folderReadError', { error: currentError })"
          :dismissible="false"
        />
        <component
          :is="activeViewComponent"
          ref="activeViewRef"
          v-show="!isSearching || isEmpty"
          v-bind="activeViewProps"
          :can-remove="canRemove"
          :can-move="canRemove"
          :can-index="canIndex"
          :add-item="addItem"
          @select-book="onSelectBook"
          @select-file="onSelectFile"
          @enter-folder="onEnterFolder"
          @expand-folder="onExpandFolder"
          @collapse-folder="onCollapseFolder"
          @remove-folder="onRemoveFolder"
          @index-folder="onIndexFolder"
          @move-folder="onMoveFolder"
          @add-folder="addComputerFolder"
        />
        <template v-if="isSearching && !isEmpty">
          <MessageBanner
            v-if="isIndexUnavailable && indexStatusText && !searchItems.length"
            class="notice"
            :message="indexStatusText"
            :dismissible="false"
          />
          <!-- Only while the index is being built: its progress text needs the room. -->
          <LoadingAnimation v-else-if="searchBusy && !searchItems.length && indexStatusText" :text="indexStatusText" />
          <BookCatalogSearch
            v-else
            ref="searchResultsRef"
            :source="searchSource"
            :view="searchResultsView"
            :searching="searchBusy"
            @select-book="onSelectBook"
            @select-toc="onSelectToc"
            @select-file="onSelectFile"
          />
        </template>
      </template>
    </div>
    <UserSpaceCatalogPicker v-if="pickingFromCatalog" :anchor="catalogPickerBtn" @pick="addCatalogFolder" @pick-all="addWholeCatalog" @cancel="pickingFromCatalog = false" />
    <ConfirmDialog
      v-if="removing"
      :title="$t('userSpace.removeConfirm', { title: removing.title })"
      :desc="$t(removing.hasIndex ? 'userSpace.removeConfirmDescIndexed' : 'userSpace.removeConfirmDesc')"
      @confirm="confirmRemove"
      @cancel="removing = null"
    />
  </SearchPageLayout>
</template>

<style scoped>
.cancel-index {
  align-self: center;
  padding: 6px 12px;
  color: var(--text-secondary);
}
.cancel-index:hover {
  color: var(--text-primary);
}
.matches-grid {
  padding-inline: var(--page-gutter, 12px);
}
.user-space-content {
  flex: 1;
  overflow: hidden;
  position: relative;
}
/* The text above, the list with its "Add folder" item in the rest. */
.user-space-content.is-empty {
  display: flex;
  flex-direction: column;
}
.empty {
  padding: 32px var(--page-gutter, 16px);
  color: var(--text-secondary);
  font-size: 14px;
  text-align: center;
}
/* Root pills: shared .filter-pills look (main.css), in a row under the bar. */
.root-pills {
  /* The search bar already leaves 4px under itself, so 4px here makes 8px above = 8px below. */
  padding: 4px var(--page-gutter, 12px) 8px;
}
.notice {
  margin: 8px var(--page-gutter, 12px) 0;
}
/* Same scale as the view menu beside them (BookCatalogTitleBar .pill-btn). */
.pill-btn {
  width: 20px;
  height: 20px;
  padding: 0;
}

/* A home folder card's walk to its folder: nothing shows until it arrives. */
.is-opening {
  visibility: hidden;
}
</style>
