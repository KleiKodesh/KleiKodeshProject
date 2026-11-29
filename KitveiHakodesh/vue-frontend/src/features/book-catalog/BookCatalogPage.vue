<script setup lang="ts">
import SearchPageLayout from '@/components/SearchPageLayout.vue'
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import { useIntervalFn } from '@vueuse/core'
import { useBookCatalog } from './useBookCatalog'
import BookCatalogTitleBar from './BookCatalogTitleBar.vue'
import BookCatalogViewList from './BookCatalogView.List.vue'
import BookCatalogViewCards from './BookCatalogView.Cards.vue'
import BookCatalogViewTiles from './BookCatalogView.Tiles.vue'
import BookCatalogViewTree from './BookCatalogView.Tree.vue'
import BookCatalogSearch from './BookCatalogSearch.vue'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabStore } from '@/stores/tabStore'
import { useSettingsStore, type BooksView } from '@/stores/settingsStore'
import { storeToRefs } from 'pinia'
import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'
import type { BookRow } from '@/webview-host/queries.types'
import type { TocFsItem } from './useBookCatalogSearch'
import { getDiagnostics } from '@/webview-host/bridge'
import { copyTextToClipboard } from '@/utils/clipboard'
import MessageBanner from '@/components/MessageBanner.vue'
import { useSearchIndexStatus } from '@/composables/useSearchIndexStatus'
import { tHe } from '@/i18n'
import type { ComponentPublicInstance } from 'vue'
import { IconFolderAdd20Regular } from '@iconify-prerendered/vue-fluent'
import FilterPills from '@/components/FilterPills.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import type { LocalFileItem } from './bookCatalogTree'
import { useUserSpace } from '@/features/user-space/useUserSpace'
import { useUserSpaceSearch } from '@/features/user-space/useUserSpaceSearch'
import { useUserSpaceStore, userSpaceRootKey } from '@/stores/userSpaceStore'
import { useLocalFileIndexBuildPolling } from '@/composables/useSearchIndexStatus'
import { opensInFastDocView } from '@/utils/fastDocViewFiles'
import { pickFolder, restoreLocalFile, checkUserSpaceFolder, type UserSpaceSearchRoot } from '@/webview-host/bridge'

const paneNavigation = usePaneNavigation()
// While the catalog index builds, the search spinner says so (with progress); when the
// index is unavailable, the search area says why instead of spinning.
const { statusText: catalogIndexStatusText, isUnavailable: isCatalogIndexUnavailable } =
  useSearchIndexStatus('catalogToc', tHe)
const tabStore = useTabStore()

// ── The user's computer folders (Torat Emet and folders they add) ────────────
// Listed after the catalog's own top-level folders, read from disk when opened.
const userSpaceStore = useUserSpaceStore()
const { roots: userRoots } = storeToRefs(userSpaceStore)
const userSpace = useUserSpace()
const hasUserRoots = computed(() => userRoots.value.length > 0)
// Search pills: the catalog plus each computer folder. None chosen = everything.
const CATALOG_PILL = 'catalog'
const selectedPillKeys = ref<string[]>([])
// With computer folders, ONE search over the catalog and the folders (useUserSpaceSearch);
// a search of the catalog alone stays the catalog's own search.
const useMergedSearch = computed(
  () => hasUserRoots.value && !(selectedPillKeys.value.length === 1 && selectedPillKeys.value[0] === CATALOG_PILL),
)
const {
  loading,
  error,
  path,
  searchQuery,
  isSearching,
  treeItems,
  searchItems: catalogSearchItems,
  tocSearching: catalogSearching,
  load,
  enter,
  openCategory,
  navigateTo,
  navigateToSibling,
  loadFolder,
  ROOT,
  catalogTop,
} = useBookCatalog({
  nodes: userSpace.rootNodes,
  owns: userSpace.isComputerNode,
  load: userSpace.ensureLoaded,
  unload: userSpace.unload,
  catalogSearchEnabled: computed(() => !useMergedSearch.value),
})
const pillItems = computed(() => [
  { key: CATALOG_PILL, label: tHe('userSpace.wholeCatalog'), title: tHe('userSpace.wholeCatalog') },
  ...userRoots.value.map((root) => ({ key: userSpaceRootKey(root), label: userSpaceStore.rootTitle(root), title: root.path })),
])
// A removed folder drops out of the selection, so it cannot leave the search narrowed to nothing.
watch(userRoots, (list) => {
  const keys = new Set([CATALOG_PILL, ...list.map(userSpaceRootKey)])
  selectedPillKeys.value = selectedPillKeys.value.filter((k) => keys.has(k))
})
// The catalog searches as its top-level folders: the service filters by category, and every
// catalog book sits under one of them.
const mergedSearchRoots = computed((): UserSpaceSearchRoot[] => {
  const picked = (key: string) => !selectedPillKeys.value.length || selectedPillKeys.value.includes(key)
  return [
    ...(picked(CATALOG_PILL) ? catalogTop.value.map((n) => ({ categoryId: n.id })) : []),
    ...userRoots.value.filter((r) => picked(userSpaceRootKey(r))).map((r) => ({ folder: r.path })),
  ]
})
const { results: mergedSearchItems, searching: mergedSearching } = useUserSpaceSearch(searchQuery, mergedSearchRoots, useMergedSearch)
const searchItems = computed(() => (useMergedSearch.value ? mergedSearchItems.value : catalogSearchItems.value))
const tocSearching = computed(() => (useMergedSearch.value ? mergedSearching.value : catalogSearching.value))
// The merged search reads the same file index as the file search: it says the same
// "index is being built (NN%)" while that index is not ready.
const { status: fileIndexStatus, statusText: fileIndexStatusText } = useSearchIndexStatus('localFiles', tHe)
useLocalFileIndexBuildPolling(mergedSearching)
const indexStatusText = computed(
  () =>
    catalogIndexStatusText.value ??
    (useMergedSearch.value && fileIndexStatus.value.kind === 'building' ? fileIndexStatusText.value : null),
)
const currentFolderError = computed(() => userSpace.errorOf(path.value[path.value.length - 1]!))

// Persisted in settingsStore alongside every other display preference — it is
// app-wide, not per-tab, so it needs no load-on-mount step.
const { booksView: view } = storeToRefs(useSettingsStore())
const VIEW_COMPONENTS = {
  list: BookCatalogViewList,
  cards: BookCatalogViewCards,
  tiles: BookCatalogViewTiles,
  tree: BookCatalogViewTree,
}
const activeViewComponent = computed(() => VIEW_COMPONENTS[view.value])
// The three flat views show the current folder; the tree shows the whole catalog
// and unfolds to wherever the path points.
const activeViewProps = computed(() =>
  view.value === 'tree' ? { root: ROOT.value, path: path.value } : { items: treeItems.value },
)
// Search results have no tree shape: in tree mode they list.
const searchResultsView = computed(() => (view.value === 'tree' ? 'list' : view.value))

// Cards view: the address bar lines up with the card grid's edges (.matches-grid).
// The grid sizes itself in CSS (.catalog-cards); measuring it here cost a second
// layout on every resize frame.
const contentRef = ref<HTMLElement | null>(null)
const isCardsView = computed(() => view.value === 'cards')

function setView(v: BooksView) {
  // Assigning the store ref persists it — settingsStore watches and writes.
  view.value = v
}

// This tab's id, captured at mount. The catalog is NOT a singleton (multiple
// '/books' tabs can coexist), so we persist against the specific tab, never the
// "active" tab, which may change after we navigate away.
const booksTabId = paneNavigation.activeTabId

// ── Query persistence across navigation ────────────────────────────────────────
// Holds the query on the tab so leaving and coming back returns to the results
// rather than to the browse view. The VSTO host seed (catalogQuery) wins when
// present — it is a fresh one-shot request, not a restored session — and its watch
// runs synchronously at setup (immediate), before this onMounted, so only restore
// when searchQuery is still empty.
onMounted(() => {
  if (!searchQuery.value) {
    const saved = paneNavigation.activeTab.booksSearchQuery
    if (saved) searchQuery.value = saved
  }
})

// On unmount, mirror the file-search rule:
//  • Tab still '/books' (tab switch, or a NEW tab opened via Ctrl+click) → save
//    the query so the results restore when the user returns to this tab.
//  • Tab navigated in place to a book (route changed to '/book-view') → clear it.
onBeforeUnmount(() => {
  const tab = tabStore.tabs.find((t) => t.id === booksTabId)
  const stillBooks = tab?.route === '/books'
  tabStore.updateTab(booksTabId, {
    booksSearchQuery: stillBooks ? searchQuery.value || undefined : undefined,
  })
})

// Query pushed from the VSTO host ("חיפוש ספר בכתבי הקודש" context menu) arrives on
// the tab as catalogQuery. Watch it (immediate) so it works both on first mount and
// when the host re-targets an already-open catalog tab. Consume once and clear it so
// the search doesn't re-fire when the user returns to this tab. Mutating searchQuery
// is enough — useBookCatalogSearch watches it and runs the search reactively.
watch(
  () => paneNavigation.activeTab.catalogQuery,
  (seed) => {
    if (!seed) return
    searchQuery.value = seed
    paneNavigation.updateActiveTab({ catalogQuery: undefined })
  },
  { immediate: true },
)


// ── Diagnostics (auto-runs when a bitness-mismatch error is detected) ─────────

const diagData = ref<Record<string, string> | null>(null)
const diagLoading = ref(false)

function isBitnessMismatch(msg: string | null) {
  if (!msg) return false
  return msg.includes('0x8007000B') || msg.toLowerCase().includes('incorrect format')
}

watch(error, async (msg) => {
  if (!isBitnessMismatch(msg)) return
  diagLoading.value = true
  diagData.value = null
  const result = await getDiagnostics()
  diagLoading.value = false
  diagData.value = result
})

function copyDiagnostics() {
  if (!diagData.value) return
  const lines = Object.entries(diagData.value).map(([k, v]) => k + ': ' + v)
  void copyTextToClipboard(lines.join('\n'))
}
type ActiveViewInstance = ComponentPublicInstance & {
  /** Both views forward the search input's keys, keeping the caret in the field. */
  onSearchInputKeydown: (event: KeyboardEvent) => boolean
  highlightFirst: () => void
  /** Tree view only: folds every shelf back up. */
  reset?: () => void
}

const activeViewRef = ref<ActiveViewInstance | null>(null)
const searchResultsRef = ref<InstanceType<typeof BookCatalogSearch> | null>(null)
const searchInputRef = ref<HTMLInputElement | null>(null)

// One combobox for the whole page: DOM focus stays in the search input and the
// arrows move a highlight through whichever list is on screen — the search results
// while a query is running, the browse list otherwise. The caret never leaves the
// field, so the user can keep typing at any point.
function onSearchKeydown(event: KeyboardEvent) {
  // Escape first: it means "leave the field", whoever else might want the key.
  if (event.code === 'Escape' && !searchQuery.value) {
    editingSearch.value = false
    return
  }

  const list = isSearching.value ? searchResultsRef.value : activeViewRef.value
  const pathBefore = path.value
  if (list?.onSearchInputKeydown?.(event)) {
    // A keyboard drill-down lands on the first item, so the arrows work at once.
    if (path.value !== pathBefore) highlightFirstAfterRender()
    return
  }

  // An Enter the list did not consume (nothing highlighted) falls through to the
  // single-result shortcut.
  if (isSearching.value && event.code === 'Enter') {
    onSearchEnter()
    return
  }
}

function highlightFirstAfterRender() {
  void nextTick(() => activeViewRef.value?.highlightFirst())
}

const PLACEHOLDERS = ['בראשית פרק ד', 'בבלי ברכות דף יד', 'רמב"ם משנה תורה']
const placeholder = ref(PLACEHOLDERS[0]!)
let phraseIdx = 0,
  charIdx = 0,
  pauseTicks = 0

const { pause: pauseTyping, resume: resumeTyping } = useIntervalFn(() => {
  if (pauseTicks > 0) {
    pauseTicks--
    return
  }
  const target = PLACEHOLDERS[phraseIdx]!
  if (charIdx < target.length) {
    placeholder.value = target.slice(0, ++charIdx)
  } else {
    pauseTicks = 12
    phraseIdx = (phraseIdx + 1) % PLACEHOLDERS.length
    charIdx = 0
  }
}, 80)

watch(searchQuery, (val) => (val ? pauseTyping() : resumeTyping()))

// ── Which face the address bar shows ─────────────────────────────────────────
// The path is the resting state: the bar is a breadcrumb that becomes a text field
// while the user is typing in it, like Explorer's.
//
// `showSearch` is DERIVED, never assigned — the field shows while the user is
// editing OR whenever a query is live, because results are on screen then and a
// path display would misdescribe what they are looking at. Deriving the second
// half is what keeps the two from drifting: opening a result in a NEW tab leaves
// this page mounted with its query intact, and a handler that merely flipped a
// flag would strand those results under a breadcrumb.
const editingSearch = ref(false)
const showSearch = computed(() => editingSearch.value || !!searchQuery.value)

function openSearch() {
  editingSearch.value = true
  focusSearchInput()
}

// The field drives the whole page's keyboard, so it has to hold focus even while
// the bar is showing the path — otherwise the arrows stop working the moment the
// user clicks anything. Clicking a row moves focus to it (or to <body>), so every
// navigation puts it back.
function focusSearchInput() {
  nextTick(() => searchInputRef.value?.focus())
}

// Leaving the field returns the bar to the path — but only when there is no query.
// A live query keeps the field regardless (see showSearch), so this is just the
// empty-field case.
function onSearchBlur() {
  if (!searchQuery.value) editingSearch.value = false
}

// Opening anything — a folder, a book — puts the user back on the shelves, so the
// bar goes back to showing where they are.
function onEnterFolder(node: CategoryNode) {
  editingSearch.value = false
  enter(node)
  focusSearchInput()
}

// Home from inside the search field: back to the root AND out of search, so the
// bar returns to the path rather than sitting on an emptied field. navigateTo
// clears the query; the face has to be switched here, since the page owns it.
// Walking the path from a crumb (or its chevron dropdown) is a navigation like any
// other: the list underneath changes, so the keyboard has to keep working on it.
function onNavigate(index: number) {
  navigateTo(index)
  focusSearchInput()
}

function onNavigateToSibling(atIndex: number, node: CategoryNode) {
  navigateToSibling(atIndex, node)
  focusSearchInput()
}

// Home: the root folder in the flat views; in the tree, which is always at the
// root, it folds everything back up instead.
function onGoHome() {
  editingSearch.value = false
  navigateTo(0)
  activeViewRef.value?.reset?.()
  focusSearchInput()
}

// A category to open at, stamped on the tab by a home folder card. One-shot like
// catalogQuery; Core resolves the category's chain, so it opens at once even on a cold start. Arriving at a folder is like
// entering one: the bar shows the path, not the field.
watch(
  () => paneNavigation.activeTab.catalogCategoryId,
  async (categoryId) => {
    if (categoryId === undefined) return
    const opened = await openCategory(categoryId)
    paneNavigation.updateActiveTab({ catalogCategoryId: undefined })
    if (!opened) return
    editingSearch.value = false
    focusSearchInput()
  },
  { immediate: true },
)

onMounted(() => {
  void userSpace.load()
  void userSpaceStore.claimDefaultFolders().then((rejected) => {
    // Same notice as a folder the user picked that file search cannot reach.
    if (rejected.length > 0) notice.value = folderNotSupportedText(rejected[0]!.reason)
  })
  load()
  // Already at a folder (a home folder card) — keep the path showing.
  if (path.value.length > 1) return
  // Open with the field ready to type in — the catalog is a place you usually
  // arrive at looking for something. openSearch (not a bare focus call) because
  // the input only exists while showSearch is true: the default is the crumbs, so
  // the field has to be swapped in before there is anything to focus.
  openSearch()
})

function onSelectBook(book: Pick<BookRow, 'id' | 'title'>, openInNewTab = false) {
  editingSearch.value = false
  paneNavigation.openOrUpdateActiveTab(
    {
      title: book.title,
      route: '/book-view',
      bookId: book.id,
    },
    openInNewTab,
  )
}
function onSelectToc(item: TocFsItem, openInNewTab = false) {
  editingSearch.value = false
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
  editingSearch.value = false
  const dot = file.name.lastIndexOf('.')
  const title = file.title || (dot > 0 ? file.name.substring(0, dot) : file.name)
  const ext = dot > 0 ? file.name.substring(dot).toLowerCase() : ''
  const route = opensInFastDocView(file.path) ? '/fast-doc-view' : ext === '.htm' || ext === '.html' ? '/html-view' : '/pdf-view'
  // Patched by id: the active tab may change while restoreLocalFile awaits.
  const targetTabId = openInNewTab ? paneNavigation.openTab({ route, title }).id : paneNavigation.openTargetTabId
  if (route === '/fast-doc-view') {
    tabStore.updateTab(targetTabId, { route, title, localFileName: file.name, localFilePath: file.path, localFileVirtualUrl: undefined, isOtzariaAddin: false })
    return
  }
  const restored = await restoreLocalFile(file.path)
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

// ── Adding, removing and ordering the computer folders ───────────────────────
const notice = ref<string | null>(null)

function folderNotSupportedText(reason: string) {
  return tHe('userSpace.folderNotSupported') + ' ' + tHe('userSpace.folderReason.' + (reason || 'notIndexedDrive'))
}

// Only folders the file search covers can be added for now - the search could not reach the
// rest. The message names the reason, so a refusal is never a mystery.
async function addComputerFolder() {
  const picked = await pickFolder(tHe('userSpace.addComputerFolder'))
  focusSearchInput()
  if (!picked) return
  const check = await checkUserSpaceFolder(picked)
  if (!check.covered) {
    notice.value = folderNotSupportedText(check.reason)
    return
  }
  if (!userSpaceStore.addComputerFolder(picked)) notice.value = tHe('userSpace.alreadyAdded')
}

// Remove: on a folder's own row/card, shown on hover or keyboard highlight; asks first.
const removing = ref<{ key: string; title: string } | null>(null)
const canRemove = (node: CategoryNode) => userSpace.rootKeyOf(node) !== null
function onRemoveFolder(node: CategoryNode) {
  const key = userSpace.rootKeyOf(node)
  if (key) removing.value = { key, title: node.title }
}
function confirmRemove() {
  if (removing.value) {
    userSpaceStore.remove(removing.value.key)
    navigateTo(0)
  }
  removing.value = null
  focusSearchInput()
}
// Move: drag a computer folder by its handle onto another to change the order.
function onMoveFolder(from: CategoryNode, to: CategoryNode) {
  const fromKey = userSpace.rootKeyOf(from)
  const toKey = userSpace.rootKeyOf(to)
  if (fromKey && toKey) userSpaceStore.move(fromKey, toKey)
  focusSearchInput()
}

function onSearchEnter() {
  const only = searchItems.value[0]
  if (isSearching.value && searchItems.value.length === 1 && only && only.kind !== 'file') onSelectBook(only.book)
}
</script>

<template>
  <!-- Never translated, always RTL in every UI language (user decision). -->
  <SearchPageLayout class="books-page" dir="rtl">
    <template #bar>
      <BookCatalogTitleBar
        :class="{ 'matches-grid': isCardsView }"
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
            :placeholder="placeholder"
            spellcheck="true"
            autocomplete="off"
            @keydown="onSearchKeydown"
            @blur="onSearchBlur"
          />
        </template>
        <template #actions>
          <button class="bar-btn pill-btn" :title="tHe('userSpace.addComputerFolder')" @mousedown.prevent @click="addComputerFolder">
            <IconFolderAdd20Regular />
          </button>
        </template>
      </BookCatalogTitleBar>
    </template>
    <!-- Shown while searching with computer folders: narrow to the catalog or some folders. -->
    <FilterPills
      v-if="isSearching && hasUserRoots"
      v-model="selectedPillKeys"
      class="root-pills"
      :aria-label="tHe('userSpace.rootPills')"
      :items="pillItems"
      :all-label="tHe('userSpace.allRoots')"
      item-test-id="catalog-root-pill"
    />
    <MessageBanner v-if="notice" class="notice" :message="notice" @dismiss="notice = null" />
    <div ref="contentRef" class="books-content">
      <LoadingAnimation v-if="loading" />
      <div v-else-if="error" class="state error">
        <MessageBanner class="error-msg" :message="error" :dismissible="false" />
        <button class="retry-btn" @click="load()">{{ $t('bookCatalog.retry') }}</button>
        <template v-if="isBitnessMismatch(error)">
          <div v-if="diagLoading" class="diag-loading">{{ $t('bookCatalog.diag.loading') }}</div>
          <div v-else-if="diagData" class="diag-panel">
            <div class="diag-table">
              <div v-for="(val, key) in diagData" :key="key" class="diag-row">
                <span class="diag-key" dir="ltr">{{ key }}</span>
                <span
                  class="diag-val"
                  dir="ltr"
                  :class="{
                    'val-error':
                      (String(key).includes('sqlite.interop') &&
                        String(key).includes('present') &&
                        val === 'false') ||
                      String(val).startsWith('error:') ||
                      val === 'not found',
                    'val-ok':
                      (String(key).includes('sqlite.interop') &&
                        String(key).includes('present') &&
                        val === 'true') ||
                      val === 'True',
                  }"
                  >{{ val }}</span
                >
              </div>
            </div>
            <button class="diag-copy-btn" @click="copyDiagnostics">{{ $t('bookCatalog.diag.copy') }}</button>
          </div>
        </template>
      </div>
      <template v-else>
        <MessageBanner
          v-if="currentFolderError && view !== 'tree' && !isSearching"
          class="notice"
          :message="tHe('userSpace.folderReadError', { error: currentFolderError })"
          :dismissible="false"
        />
        <component
          :is="activeViewComponent"
          ref="activeViewRef"
          v-show="!isSearching"
          v-bind="activeViewProps"
          :can-remove="canRemove"
          @select-book="onSelectBook"
          @select-file="onSelectFile"
          @enter-folder="onEnterFolder"
          @expand-folder="loadFolder"
          @collapse-folder="userSpace.unload"
          @remove-folder="onRemoveFolder"
          @move-folder="onMoveFolder"
        />
        <!-- select-book/select-toc emit (item, openInNewTab) — the boolean is
             forwarded straight through to the pane-navigation helper. -->
        <template v-if="isSearching">
          <MessageBanner
            v-if="isCatalogIndexUnavailable && catalogIndexStatusText && !searchItems.length"
            class="error-msg"
            :message="catalogIndexStatusText"
            :dismissible="false"
          />
          <LoadingAnimation
            v-else-if="tocSearching && !searchItems.length"
            :text="indexStatusText ?? undefined"
          />
          <BookCatalogSearch
            ref="searchResultsRef"
            v-else
            :items="searchItems"
            :view="searchResultsView"
            :searching="tocSearching"
            @select-book="onSelectBook"
            @select-toc="onSelectToc"
            @select-file="onSelectFile"
          />
        </template>
      </template>
    </div>
    <ConfirmDialog
      v-if="removing"
      :title="tHe('userSpace.removeConfirm', { title: removing.title })"
      :desc="tHe('userSpace.removeConfirmDesc')"
      @confirm="confirmRemove"
      @cancel="removing = null"
    />
  </SearchPageLayout>
</template>

<style scoped>
/* The pill spans the card grid's width: the grid fills the page minus its 12px padding. */
.matches-grid {
  padding-inline: var(--page-gutter, 12px);
}
/* Folder pills: shared .filter-pills look (main.css), in a row under the bar. */
.root-pills {
  padding: 6px var(--page-gutter, 12px) 2px;
}
.notice {
  margin: 8px var(--page-gutter, 12px) 0;
}
/* Same scale as the view menu beside it (BookCatalogTitleBar .pill-btn). */
.pill-btn {
  width: 20px;
  height: 20px;
  padding: 0;
}
.books-content {
  flex: 1;
  overflow: hidden;
  position: relative;
}
.state.error {
  padding: 32px var(--page-gutter, 16px);
  text-align: center;
  font-size: 15px;
}
.error-msg {
  margin-bottom: 12px;
}
.retry-btn {
  height: 32px;
  padding: 0 16px;
  font-size: 13px;
  color: var(--text-primary);
  border: 1px solid var(--border-color);
  margin-bottom: 16px;
}
.diag-loading {
  font-size: 12px;
  color: var(--text-secondary);
  margin-top: 8px;
}
.diag-panel {
  margin-top: 12px;
  text-align: start;
  width: 100%;
  max-width: 560px;
  margin-inline: auto;
}
.diag-table {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  overflow: hidden;
  font-size: 11px;
  font-family: 'Consolas', 'Cascadia Code', monospace;
}
.diag-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 3px 8px;
  border-bottom: 1px solid color-mix(in srgb, var(--border-color) 50%, transparent);
}
.diag-row:last-child {
  border-bottom: none;
}
.diag-row:nth-child(odd) {
  background: color-mix(in srgb, var(--text-primary) 3%, transparent);
}
.diag-key {
  flex-shrink: 0;
  width: 260px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.diag-val {
  flex: 1;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.val-error {
  color: var(--status-danger);
  font-weight: 600;
}
.val-ok {
  color: var(--status-success);
}
.diag-copy-btn {
  margin-top: 8px;
  height: 28px;
  padding: 0 12px;
  font-size: 12px;
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
}
</style>
