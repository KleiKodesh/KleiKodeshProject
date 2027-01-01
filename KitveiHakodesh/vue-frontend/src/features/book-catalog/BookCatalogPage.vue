<script setup lang="ts">
import SearchPageLayout from '@/components/SearchPageLayout.vue'
import { ref, computed, onMounted, onBeforeUnmount, onScopeDispose, watch, provide } from 'vue'
import { registerPositionCapture } from '@/webview-host/persistenceFlush'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useTabStore } from '@/stores/tabStore'
import { useAnimatedPlaceholder } from '@/composables/useAnimatedPlaceholder'
import { useBookCatalog } from './useBookCatalog'
import { useCatalogPageShell } from './useCatalogPageShell'
import BookCatalogTitleBar from './BookCatalogTitleBar.vue'
import BookCatalogSearch from './BookCatalogSearch.vue'
import LibraryDownloadProgress from '@/components/LibraryDownloadProgress.vue'
import { useSeforimLibraryDownload } from '@/composables/useSeforimLibraryDownload'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import InputSpinner from '@/components/InputSpinner.vue'
import FilterPills from '@/components/FilterPills.vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabSearchQuery } from '@/composables/useTabSearchQuery'
import { useSettingsStore } from '@/stores/settingsStore'
import { storeToRefs } from 'pinia'
import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'
import type { BookRow } from '@/webview-host/queries.types'
import type { BooksView } from '@/stores/settingsStore'
import type { TocFsItem } from './useBookCatalogSearch'
import { getDiagnostics } from '@/webview-host/bridge'
import { copyTextToClipboard } from '@/utils/clipboard'
import MessageBanner from '@/components/MessageBanner.vue'
import { useSearchIndexStatus } from '@/composables/useSearchIndexStatus'
import { tHe } from '@/i18n'
import { IconDatabaseLink20Regular } from '@iconify-prerendered/vue-fluent'
import { addAdditionalLibrary } from '@/webview-host/seforimApi'
import { pickLocalFilePath } from '@/webview-host/bridge'
import { EXTENSION_LIBRARY_COLOR } from '@/utils/extensionLibrary'
import { CATALOG_BOOKS_AS_NOTEBOOKS } from './catalogBooksAsNotebooks'

// The same catalog serves the notebooks page (features/notebooks): there a book opens its
// notebook instead of the book, through `openBook`.
const props = defineProps<{
  /** Replaces opening the book (in this tab or a new one). A table-of-contents hit opens its book. */
  openBook?: (book: Pick<BookRow, 'id' | 'title'>, openInNewTab: boolean) => void
  /**
   * A book picker inside another page (a commentary panel's book tab): it keeps its query and
   * folder to itself - nothing is read from or written to the tab, which is the other page's -
   * and its books are books, not notebooks.
   */
  embedded?: boolean
  /**
   * With `embedded`: a folder picker (the user space's add-from-catalog). Folders only, no
   * search (a hit is a book, not a folder); the caller reads the open folder from `path`.
   */
  folderPicker?: boolean
}>()

const paneNavigation = usePaneNavigation()
// '/books', or the route of the page that reuses this one.
const pageRoute = paneNavigation.activeTab.route
// The catalog and the notebooks page (this catalog too) each keep their own query and folder: one tab can show both.
const queryField = pageRoute === '/notebooks' ? 'notebooksSearchQuery' : 'booksSearchQuery'
const folderField = pageRoute === '/notebooks' ? 'notebooksBrowseCategoryId' : 'catalogBrowseCategoryId'
// While the catalog index builds, the search spinner says so (with progress); when the
// index is unavailable, the search area says why instead of spinning.
const { statusText: catalogIndexStatusText, isUnavailable: isCatalogIndexUnavailable } =
  useSearchIndexStatus('catalogToc', tHe)
const {
  loading,
  error,
  path,
  searchQuery,
  isSearching,
  treeItems,
  searchSource,
  searchCategoryIds,
  tocSearching,
  load,
  reload,
  enter,
  openCategory,
  navigateTo,
  navigateToSibling,
  loadFolder,
  moveRootFolder,
  ROOT,
} = useBookCatalog(!!props.openBook || !!props.folderPicker)
provide(CATALOG_BOOKS_AS_NOTEBOOKS, !!props.openBook && !props.embedded)

// Root pills under the bar while searching (as on UserSpace): narrow the search to some
// top-level shelves. None chosen = the whole catalog.
const rootPillItems = computed(() => ROOT.value.children.map((n) => ({ key: String(n.id), label: n.title })))
const selectedRootKeys = computed({
  get: () => searchCategoryIds.value.map(String),
  set: (keys: string[]) => (searchCategoryIds.value = keys.map(Number)),
})

// Persisted in settingsStore alongside every other display preference — it is
// app-wide, not per-tab, so it needs no load-on-mount step.
// The embedded book picker always shows the list: it fits a narrow panel. The folder picker
// is a folders-only tree, each folder loaded when it unfolds.
const { booksView: storedView } = storeToRefs(useSettingsStore())
const view = props.folderPicker ? ref<BooksView>('tree') : props.embedded ? ref<BooksView>('list') : storedView
// Cards view: the address bar lines up with the card grid's edges (.matches-grid).
// The grid sizes itself in CSS (.catalog-cards); measuring it here cost a second
// layout on every resize frame.
const contentRef = ref<HTMLElement | null>(null)
// The folder picker lists folders only.
const shownItems = props.folderPicker ? computed(() => treeItems.value.filter((i) => i.kind === 'folder')) : treeItems

const {
  activeViewComponent, activeViewProps, searchResultsView, isCardsView, setView,
  activeViewRef, searchResultsRef, searchInputRef,
  editingSearch, showSearch, focusSearchInput, openSearch, onSearchBlur, onSearchKeydown: onShellKeydown,
  onEnterFolder, onNavigate, onNavigateToSibling, onGoHome,
} = useCatalogPageShell({ view, root: ROOT, path, treeItems: shownItems, searchQuery, isSearching, enter, navigateTo, navigateToSibling })

// This tab's id, captured at mount. The catalog is NOT a singleton (multiple
// '/books' tabs can coexist), so we persist against the specific tab, never the
// "active" tab, which may change after we navigate away.

// ── Query persistence across navigation ────────────────────────────────────────
// Holds the query on the tab so leaving and coming back returns to the results
// rather than to the browse view. The VSTO host seed (catalogQuery) wins when
// present — it is a fresh one-shot request, not a restored session — and its watch
// runs synchronously at setup (immediate), before this onMounted, so only restore
// when searchQuery is still empty.
onMounted(() => {
  if (!searchQuery.value && !props.embedded) {
    const saved = paneNavigation.activeTab[queryField]
    if (saved) searchQuery.value = saved
  }
})

// Saved on the tab on unmount, cleared when a result opened in place (useTabSearchQuery).
if (!props.embedded) useTabSearchQuery({ route: pageRoute, field: queryField, query: () => searchQuery.value })

// Query pushed from the VSTO host ("חיפוש ספר בכתבי הקודש" context menu) arrives on
// the tab as catalogQuery. Watch it (immediate) so it works both on first mount and
// when the host re-targets an already-open catalog tab. Consume once and clear it so
// the search doesn't re-fire when the user returns to this tab. Mutating searchQuery
// is enough — useBookCatalogSearch watches it and runs the search reactively.
watch(
  () => (props.embedded ? undefined : paneNavigation.activeTab.catalogQuery),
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
// The shared combobox (useCatalogPageShell) takes the keys a list wants; an Enter nothing took (nothing
// highlighted) falls through to the single-result shortcut.
function onSearchKeydown(event: KeyboardEvent) {
  if (onShellKeydown(event)) return
  if (isSearching.value && event.code === 'Enter') onSearchEnter()
}

// The notebooks catalog (openBook) finds books only: book-title examples, no chapters or pages.
const PLACEHOLDERS = props.openBook ? ['בראשית', 'בבלי ברכות', 'רמב"ם משנה תורה'] : ['בראשית פרק ד', 'בבלי ברכות דף יד', 'רמב"ם משנה תורה']
const { placeholder: animatedPlaceholder } = useAnimatedPlaceholder(PLACEHOLDERS, () => searchQuery.value)
// The compact catalog in other pages (MiniCatalog) gets a plain placeholder, not the typed examples.
const placeholder = computed(() => (props.embedded ? tHe('components.searchPlaceholder') : animatedPlaceholder.value))

// A category to open at, stamped on the tab by a home folder card. One-shot like
// catalogQuery; Core resolves the category's chain, so it opens at once even on a cold start. Arriving at a folder is like
// entering one: the bar shows the path, not the field.
watch(
  () => (props.embedded ? undefined : paneNavigation.activeTab.catalogCategoryId),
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

// The folder the page was left in (tab switch, Back/Forward, session reload) comes back; a fresh
// navigation or a new tab has none saved (tabStore.applyTabPatch). A home folder card's stamp wins.
const tabId = paneNavigation.activeTabId
const savedCategoryId = paneNavigation.activeTab[folderField]
const restoringFolder = !props.embedded && savedCategoryId !== undefined && paneNavigation.activeTab.catalogCategoryId === undefined
const openingFolder = ref(restoringFolder)
if (restoringFolder) {
  void openCategory(savedCategoryId!, true).catch(() => false).then((opened) => {
    openingFolder.value = false
    if (!opened || searchQuery.value) return openSearch()
    editingSearch.value = false
    focusSearchInput()
  })
}
function saveFolder() {
  // Still walking to the saved folder: the path is not where the reader is.
  if (openingFolder.value) return
  const here = path.value[path.value.length - 1]!
  useTabStore().updateTab(tabId, { [folderField]: path.value.length > 1 ? here.id : undefined })
}
if (!props.embedded) {
  onScopeDispose(registerPositionCapture(saveFolder, tabId))   // a restart returns to it too
  onBeforeUnmount(saveFolder)
}

onMounted(() => {
  load()
  // Already at a folder (a home folder card) — keep the path showing.
  if (path.value.length > 1 || restoringFolder) return
  // Open with the field ready to type in — the catalog is a place you usually
  // arrive at looking for something. openSearch (not a bare focus call) because
  // the input only exists while showSearch is true: the default is the crumbs, so
  // the field has to be swapped in before there is anything to focus.
  // The folder picker has no bar: its tree takes the keys from the window (below).
  if (!props.folderPicker) openSearch()
})

// Add an extra book library (a .db like seforim.db) right here, as Settings > Library does; its
// books then show in the catalog with the green database glyph.
const addLibraryError = ref('')
const { isLibraryOnTheWay, isReplacementOnTheWay } = useSeforimLibraryDownload()
async function addLibrary() {
  addLibraryError.value = ''
  const picked = await pickLocalFilePath({ dbOnly: true })
  if (!picked) return
  try {
    await addAdditionalLibrary(picked.filePath, '')
    // The tree's open shelves belong to the old catalog: fold them before it reloads.
    activeViewRef.value?.reset?.()
    await reload()
  } catch (e) {
    console.error('[catalog] addAdditionalLibrary failed:', e)
    addLibraryError.value = e instanceof Error ? e.message : String(e)
  }
}

// The top shelves can be dragged into another order; the compact catalogs inside other pages only show it.
const canMove = props.embedded ? undefined : (node: CategoryNode) => node.parentId === null
function onMoveFolder(from: CategoryNode, to: CategoryNode) {
  moveRootFolder(from, to)
  focusSearchInput()
}

function onSelectBook(book: Pick<BookRow, 'id' | 'title'>, openInNewTab = false) {
  editingSearch.value = false
  if (props.openBook) return props.openBook(book, openInNewTab)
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
  if (props.openBook) return props.openBook(item.book, openInNewTab)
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
function onSearchEnter() {
  const only = searchSource.itemAt(0)
  if (isSearching.value && searchSource.count.value === 1 && only && only.kind !== 'file') onSelectBook(only.book)
}
// The folder picker has no field to forward keys from: the window's arrows and Enter drive its tree.
if (props.folderPicker) {
  useEventListener(useHostWindow(), 'keydown', (event: KeyboardEvent) => {
    // Keys typed into another field of the window stay theirs.
    const target = event.target as HTMLElement | null
    if (event.defaultPrevented || event.isComposing) return
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return
    if (activeViewRef.value?.onSearchInputKeydown?.(event)) event.preventDefault()
  })
}
defineExpose({ path })
</script>

<template>
  <!-- Never translated, always RTL in every UI language (user decision). -->
  <SearchPageLayout class="books-page" dir="rtl">
    <!-- The folder picker's tree shows the path itself (sticky headers): no bar. -->
    <template v-if="!folderPicker" #bar>
      <BookCatalogTitleBar
        :class="{ 'matches-grid': isCardsView, 'is-opening': openingFolder }"
        :view="view"
        :path="path"
        :show-search="showSearch"
        :hide-view-menu="embedded"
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
          <!-- A running search shows in the field, like the address bar's - not in the content. -->
          <InputSpinner :active="isSearching && tocSearching" />
        </template>
        <template v-if="!openBook" #actions>
          <button
            class="bar-btn pill-btn add-library-btn"
            :title="$t('bookCatalog.titleBar.addLibrary')"
            :style="{ color: EXTENSION_LIBRARY_COLOR }"
            @mousedown.prevent
            @click="addLibrary"
          >
            <IconDatabaseLink20Regular />
          </button>
        </template>
      </BookCatalogTitleBar>
    </template>
    <FilterPills
      v-if="isSearching && rootPillItems.length > 1"
      v-model="selectedRootKeys"
      class="root-pills"
      one-row
      :aria-label="$t('userSpace.rootPills')"
      :items="rootPillItems"
      :all-label="$t('userSpace.allRoots')"
      item-test-id="catalog-root-pill"
    />
    <MessageBanner v-if="addLibraryError" class="error-msg" :message="addLibraryError" @dismiss="addLibraryError = ''" />
    <LibraryDownloadProgress v-if="isReplacementOnTheWay && !embedded" strip />
    <div ref="contentRef" class="books-content" :class="{ 'is-opening': openingFolder }">
      <LibraryDownloadProgress v-if="isLibraryOnTheWay" />
      <LoadingAnimation v-else-if="loading" />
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
        <component
          :is="activeViewComponent"
          ref="activeViewRef"
          v-show="!isSearching"
          v-bind="activeViewProps"
          :can-move="canMove"
          @move-folder="onMoveFolder"
          @select-book="onSelectBook"
          @enter-folder="onEnterFolder"
          @expand-folder="loadFolder"
          :folders-only="folderPicker || undefined"
          @pick-folder="(chain: CategoryNode[]) => (path = chain)"
        />
        <!-- select-book/select-toc emit (item, openInNewTab) — the boolean is
             forwarded straight through to the pane-navigation helper. -->
        <template v-if="isSearching">
          <MessageBanner
            v-if="isCatalogIndexUnavailable && catalogIndexStatusText && !searchSource.count.value"
            class="error-msg"
            :message="catalogIndexStatusText"
            :dismissible="false"
          />
          <!-- Only while the index is being built: its progress text needs the room. -->
          <LoadingAnimation
            v-else-if="tocSearching && !searchSource.count.value && catalogIndexStatusText"
            :text="catalogIndexStatusText"
          />
          <BookCatalogSearch
            ref="searchResultsRef"
            v-else
            :source="searchSource"
            :view="searchResultsView"
            :searching="tocSearching"
            @select-book="onSelectBook"
            @select-toc="onSelectToc"
          />
        </template>
      </template>
    </div>
  </SearchPageLayout>
</template>

<style scoped>
/* Same scale as the view menu beside it (as UserSpace's add buttons). */
.add-library-btn {
  width: 20px;
  height: 20px;
  padding: 0;
}
/* Bar and content stay hidden while a saved folder is walked to, so the root never flashes first. */
.is-opening {
  visibility: hidden;
}
.root-pills {
  /* The search bar already leaves 4px under itself, so 4px here makes 8px above = 8px below. */
  padding: 4px var(--page-gutter, 12px) 8px;
}
/* The pill spans the card grid's width: the grid fills the page minus its 12px padding. */
.matches-grid {
  padding-inline: var(--page-gutter, 12px);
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
