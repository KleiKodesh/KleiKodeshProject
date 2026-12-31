<script setup lang="ts">
import { computed, ref, shallowRef, markRaw, onMounted, nextTick, watch } from 'vue'
import { useAnimatedPlaceholder } from '@/composables/useAnimatedPlaceholder'
import {
  IconDismiss12Regular,
  IconChevronDoubleDown20Regular,
  IconChevronDoubleUp20Regular,
} from '@iconify-prerendered/vue-fluent'
import { searchBookTitleIds } from '@/features/book-catalog/bookTitleSearch'
import { summaryBook, type SearchBook } from '@/stores/bookSummaries'
import type { CatalogFilter } from './useCatalogFilter'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import TreeView from '@/components/TreeView.vue'
import type { TreeNodeItem } from '@/components/treeTypes'
import FullTextSearchFilterRow from './FullTextSearchFilterRow.vue'
import FullTextSearchFilterBookList from './FullTextSearchFilterBookList.vue'
import {
  categoryCheckStates,
  categoryResultTotals,
  createFilterTreeRows,
  expandableCategoryRowIds,
  withInnerRows,
  type CategoryCheckState,
  type FilterTreeRow,
} from './fullTextSearchFilterTree'
import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'
const props = withDefaults(defineProps<{
  /** User space: its checked books (the catalog's selection is `catalog`'s rules). */
  checkedBookIds?: Set<number>
  resultCounts: Map<number, number>
  /** Results in a computer file, by path (user space, HebrewBooks). Absent = file rows show no count. */
  fileCount?: (path: string) => number
  hasSearched?: boolean
  atFilters: string[]
  /**
   * The library catalog: a lazy tree (a folder loads on expand), a rule-based selection and
   * the result books' category chains. Absent = user space, which passes `nodes`.
   */
  catalog?: CatalogFilter
  /** Hits per category or folder, tallied by the page (catalog: over its result books' chains). */
  categoryTotals?: Map<number, number>
  /**
   * User space: the tree's top rows, whose computer folders load when opened
   * (`expandNode` / `collapseNode`).
   */
  nodes?: CategoryNode[]
  /** User space: the checked computer files, by path. */
  checkedFilePaths?: Set<string>
  /** User space: unchecked computer folders, by node id (an unopened one has no files to tell). */
  uncheckedFolderIds?: Set<number>
  /** User space: unopened computer folders with something unchecked inside, by node id. */
  partialFolderIds?: Set<number>
  /** User space: by folder id, the folders inside it that have a top row of their own; its box counts them too. */
  innerRows?: Map<number, CategoryNode[]>
  /** The select-all box's state, for a tree that is not the catalog. Absent = counted over the catalog's books. */
  selectAllState?: { checked: boolean; indet: boolean }
  /** The footer's @ field, which picks books by title from the catalog (or by `titleSearch`). */
  bookTitleSearch?: boolean
  /** What one @ token matches, instead of catalog titles (user space: its files). Null = stale. */
  titleSearch?: (token: string, isStale: () => boolean) => Promise<SearchBook[] | null>
  /** The top rows open when the panel opens (one folder of files: its files are the list). */
  expandRoots?: boolean
}>(), { bookTitleSearch: true })
const emit = defineEmits<{
  /** The book, and for a catalog tree row its category chain (root first). */
  toggleBook: [number, number[]?]
  toggleFile: [string]
  expandNode: [CategoryNode]
  collapseNode: [CategoryNode]
  toggleCategory: [CategoryNode, boolean]
  checkAll: []
  checkVisible: [number[]]
  uncheckAll: []
  close: []
  'update:atFilters': [string[]]
  navigateToBook: [number]
}>()

const bookListRef = ref<InstanceType<typeof FullTextSearchFilterBookList> | null>(null)
const searchInputRef = ref<HTMLInputElement | null>(null)
const inputText = ref('')

onMounted(() => {
  void props.catalog?.loadTop()
  nextTick(() => searchInputRef.value?.focus())
})

// ── The tree ──────────────────────────────────────────────────────────────────
// TreeView draws the rows through the windowed scroller: only the rows on screen are in
// the DOM, so expanding everything is one list change, not thousands of mounted rows.
// User space: totals and check states are worked out once per change for its in-memory
// tree. Catalog: the tree is lazy; totals come from the page, states from the rules.
const treeViewRef = ref<InstanceType<typeof TreeView> | null>(null)
const allExpanded = ref(false)

const treeNodes = computed(() => props.nodes ?? props.catalog?.rootNode.children ?? [])
const loading = computed(() => props.catalog?.loading.value ?? false)
// A lazy tree has no whole to expand at once. The catalog can, after a search: only the
// folders with hits, whose chains the page already holds.
const canExpandAll = computed(() => (props.catalog ? !!props.hasSearched : props.nodes === undefined))

const resultTotals = computed(() =>
  props.categoryTotals ?? (props.catalog ? new Map<number, number>() : categoryResultTotals(treeNodes.value, props.resultCounts)),
)
const checkStates = computed(() =>
  props.catalog
    ? new Map<number, CategoryCheckState>()
    : withInnerRows(
        categoryCheckStates(treeNodes.value, props.checkedBookIds ?? new Set(), props.checkedFilePaths, props.uncheckedFolderIds, props.partialFolderIds),
        props.innerRows ?? new Map(),
      ),
)
const buildRows = createFilterTreeRows()
const treeRows = computed(() =>
  buildRows(treeNodes.value, false),
)

function rowCount(row: FilterTreeRow): number {
  const { item } = row
  if (item.kind === 'category') return resultTotals.value.get(item.category.id) ?? 0
  return item.kind === 'book' ? (props.resultCounts.get(item.book.id) ?? 0) : (props.fileCount?.(item.file.path) ?? 0)
}
function categoryBox(category: CategoryNode): CategoryCheckState {
  if (props.catalog) return props.catalog.categoryState(category)
  return checkStates.value.get(category.id) ?? { checked: false, indet: false }
}
function rowChecked(row: FilterTreeRow): boolean {
  const { item } = row
  if (item.kind === 'category') return categoryBox(item.category).checked
  if (item.kind === 'book') {
    return props.catalog
      ? props.catalog.bookChecked(item.book.id, props.catalog.bookChainIn(item.parent))
      : !!props.checkedBookIds?.has(item.book.id)
  }
  return !!props.checkedFilePaths?.has(item.file.path)
}
function rowIndet(row: FilterTreeRow): boolean {
  return row.item.kind === 'category' && categoryBox(row.item.category).indet
}

function onRowToggled(node: TreeNodeItem, expanded: boolean) {
  const { item } = node as FilterTreeRow
  if (item.kind !== 'category') return
  if (expanded && props.catalog) void props.catalog.loadFolder(item.category)
  if (expanded) emit('expandNode', item.category)
  else emit('collapseNode', item.category)
}

function onRowCheck(row: FilterTreeRow) {
  const { item } = row
  if (item.kind === 'category') {
    // A catalog folder with no books has nothing to select: its box never changes.
    if (props.catalog && item.category.bookCount === 0) return
    emit('toggleCategory', item.category, !rowChecked(row))
  }
  else if (item.kind === 'book') emit('toggleBook', item.book.id, props.catalog?.bookChainIn(item.parent))
  else emit('toggleFile', item.file.path)
}

/** User space (in memory): a book with results when searched, else the first; subfolders first. */
function firstNavigableBookIdInMemory(cat: CategoryNode): number | null {
  for (const child of cat.children) {
    const found = firstNavigableBookIdInMemory(child)
    if (found != null) return found
  }
  for (const book of cat.books) {
    if (!props.hasSearched || props.resultCounts.get(book.id)) return book.id
  }
  return null
}

/**
 * Catalog: after a search, the first result book (in result order) filed under the folder;
 * without one, the folder's first book in catalog order (subfolders first), loading folders
 * only until one is found.
 */
async function firstNavigableBookIdInCatalog(catalog: CatalogFilter, cat: CategoryNode): Promise<number | null> {
  if (props.hasSearched) {
    for (const bookId of props.resultCounts.keys()) {
      if (catalog.heldChain(bookId)?.includes(cat.id)) return bookId
    }
    return null
  }
  if (!(await catalog.loadFolder(cat))) return null
  for (const child of cat.children) {
    if (child.bookCount === 0) continue
    const found = await firstNavigableBookIdInCatalog(catalog, child)
    if (found != null) return found
  }
  return cat.books[0]?.id ?? null
}

/** A title clicked, or Enter on the keyboard's row: go to its first result. Space checks the row. */
async function onRowSelect(node: TreeNodeItem, event?: MouseEvent | KeyboardEvent) {
  const row = node as FilterTreeRow
  if (event instanceof KeyboardEvent && event.code === 'Space') {
    onRowCheck(row)
    return
  }
  const { item } = row
  if (item.kind === 'book') emit('navigateToBook', item.book.id)
  else if (item.kind === 'category') {
    const id = props.catalog
      ? await firstNavigableBookIdInCatalog(props.catalog, item.category)
      : firstNavigableBookIdInMemory(item.category)
    if (id != null) emit('navigateToBook', id)
  }
}

async function toggleExpandAll() {
  allExpanded.value = !allExpanded.value
  if (allExpanded.value && props.catalog) {
    // Load the folders on the result books' chains (distinct chains, each folder once).
    const catalog = props.catalog
    const seen = new Set<string>()
    for (const bookId of props.resultCounts.keys()) {
      const chain = catalog.heldChain(bookId)
      if (!chain) continue
      const key = chain.join('/')
      if (seen.has(key)) continue
      seen.add(key)
      await catalog.loadChain(chain)
    }
    if (!allExpanded.value) return
    await nextTick()
  }
  treeViewRef.value?.setExpanded(allExpanded.value ? expandableCategoryRowIds(treeRows.value, resultTotals.value) : [])
}

function onSelectAllClick() {
  if (isAllChecked.value) {
    emit('uncheckAll')
  } else if (isSearching.value) {
    emit('checkVisible', matchedBooks.value.map((b) => b.id))
  } else {
    emit('checkAll')
  }
}

// ── Animated placeholder ──────────────────────────────────────────────────────

const PLACEHOLDERS = ['רש"י @ רמב"ם', 'בבלי ברכות', 'תוספתא @ תנ"ך תורה']
const { placeholder } = useAnimatedPlaceholder(PLACEHOLDERS, () => inputText.value || props.atFilters.length)

// The catalog's box comes from its rules; user space passes its own.
const selectAll = computed(() => props.selectAllState ?? props.catalog?.selectAllState() ?? { checked: false, indet: false })
const isAllChecked = computed(() => selectAll.value.checked)
const isIndet = computed(() => selectAll.value.indet)

// Show book list when there are committed tokens OR the current input is long enough
const activeQuery = computed(() => inputText.value.trim())
const isSearching = computed(() => props.bookTitleSearch && (props.atFilters.length > 0 || activeQuery.value.length >= 2))

// The tree gives way to the book list while the @ field searches; it comes back with the
// same rows open. Read before the list replaces it (a pre-flush watcher runs before render).
const savedExpanded = shallowRef<number[]>([])
const initialExpanded = computed(() => (savedExpanded.value.length || !props.expandRoots
  ? savedExpanded.value
  : treeRows.value.filter((r) => r.parentId === null).map((r) => r.id)))
watch(isSearching, (searching) => {
  if (searching && treeViewRef.value) savedExpanded.value = treeViewRef.value.getExpanded()
})

// Books matching any committed token or the current input (if long enough), in the title
// search's rank order, token by token. Resolved async in the catalog index. All of them are
// listed, with results or without; the rows show the counts.
const matchedBooks = shallowRef<SearchBook[]>(markRaw([]))
// Bumped on every new resolution, BEFORE any early return, so a slower earlier one is dropped.
let matchGeneration = 0

// Rows are summaryBook objects: a title/path loads only when its row is drawn.
async function computeFilteredBooks(tokens: string[], currentInput: string, isStale: () => boolean): Promise<SearchBook[] | null> {
  const allTokens = [
    ...tokens,
    ...(currentInput.trim().length >= 2 ? [currentInput.trim()] : []),
  ]
  if (!allTokens.length) return []
  const titleSearch = props.titleSearch
  const perToken = titleSearch
    ? await Promise.all(allTokens.map((token) => titleSearch(token.trim(), isStale)))
    : (await Promise.all(allTokens.map((token) => searchBookTitleIds(token.trim(), isStale)))).map((ids) => (ids ?? []).map(summaryBook))
  if (isStale()) return null
  const seen = new Set<number>()
  const result: SearchBook[] = []
  for (const books of perToken) {
    for (const book of books ?? []) {
      if (!seen.has(book.id)) {
        seen.add(book.id)
        result.push(book)
      }
    }
  }
  return result
}

/** An @-list row's box (its chain is fetched for drawn rows only). */
function isBookChecked(id: number): boolean | undefined {
  return props.catalog ? props.catalog.listBookChecked(id) : !!props.checkedBookIds?.has(id)
}

// The query the shown list answers. Until the newest one resolves the list is PENDING: it
// keeps the previous rows and never shows "no books". No debounce: the service supersedes an
// older title query itself, so each keystroke just asks again and the stale answer is dropped.
const queryKey = computed(() => JSON.stringify([props.atFilters, inputText.value.trim()]))
const resolvedKey = ref<string | null>(null)
const matchPending = computed(() => resolvedKey.value !== queryKey.value)

async function runSearch() {
  const generation = ++matchGeneration
  const key = queryKey.value
  const books = await computeFilteredBooks(props.atFilters, inputText.value, () => generation !== matchGeneration)
  if (!books) return
  matchedBooks.value = markRaw(books)
  resolvedKey.value = key
}

watch([() => props.atFilters, inputText], () => runSearch(), { immediate: true })

// ── Token management ──────────────────────────────────────────────────────────

function commitInput() {
  const text = inputText.value.trim()
  if (!text) return
  emit('update:atFilters', [...props.atFilters, text])
  inputText.value = ''
}

function removeToken(index: number) {
  const next = props.atFilters.filter((_, i) => i !== index)
  emit('update:atFilters', next)
  nextTick(() => searchInputRef.value?.focus())
}

function onInputKeydown(e: KeyboardEvent) {
  // Combobox model: focus stays here; arrows/paging move the book list's
  // highlight and Enter WITH a highlight toggles that book. An unconsumed
  // Enter falls through to committing the typed text as an @-token.
  if (bookListRef.value?.onSearchInputKeydown(e)) return
  if (e.key === 'Enter' || e.key === '@') {
    e.preventDefault()
    commitInput()
    return
  }
  if (e.key === 'Backspace' && inputText.value === '' && props.atFilters.length > 0) {
    e.preventDefault()
    removeToken(props.atFilters.length - 1)
    return
  }
  if (e.key === 'Escape') {
    e.preventDefault()
    emit('close')
  }
}
</script>

<template>
  <div class="panel" @keydown.esc.stop="emit('close')">
    <div class="panel-header">
      <div
        class="header-check"
        :class="{ checked: isAllChecked, indet: isIndet }"
        @click="onSelectAllClick"
      >
        <span class="check-col">
          <span class="check-mark">✓</span>
          <span class="dash-mark">–</span>
        </span>
        <span class="panel-title">{{ $t('fullTextSearch.filter.selectAll') }}</span>
      </div>
      <button
        v-if="!isSearching && !loading && canExpandAll"
        class="expand-all-btn c-pointer hover-bg"
        :title="allExpanded ? $t('fullTextSearch.filter.collapseAll') : $t('fullTextSearch.filter.expandAll')"
        @click.stop="toggleExpandAll"
      >
        <IconChevronDoubleUp20Regular v-if="allExpanded" />
        <IconChevronDoubleDown20Regular v-else />
      </button>
    </div>

    <div class="panel-body">
      <LoadingAnimation v-if="loading" />
      <template v-else>
        <FullTextSearchFilterBookList
          v-if="isSearching"
          ref="bookListRef"
          :books="matchedBooks"
          :is-checked="isBookChecked"
          :result-counts="resultCounts"
          :has-searched="hasSearched"
          :pending="matchPending"
          @toggle-book="emit('toggleBook', $event)"
          @navigate-to-book="emit('navigateToBook', $event)"
        />
        <div v-else class="tree-scroll">
          <TreeView
            ref="treeViewRef"
            :nodes="treeRows"
            :row-height="26"
            :initial-expanded="initialExpanded"
            nodes-update-in-place
            @toggle="onRowToggled"
            @select="onRowSelect"
          >
            <template #row="{ node, expanded, focused, toggle, select }">
              <FullTextSearchFilterRow
                :row="(node as FilterTreeRow)"
                :expanded="expanded"
                :focused="focused"
                :count="rowCount(node as FilterTreeRow)"
                :checked="rowChecked(node as FilterTreeRow)"
                :indet="rowIndet(node as FilterTreeRow)"
                @toggle="toggle"
                @select="select"
                @check="onRowCheck(node as FilterTreeRow)"
              />
            </template>
          </TreeView>
        </div>
      </template>
    </div>

    <div v-if="bookTitleSearch" class="panel-search">
      <div class="search-inner">
        <span
          v-for="(token, i) in atFilters"
          :key="i"
          class="token-pill"
        >
          {{ token }}
          <button class="pill-remove" @click.stop="removeToken(i)">
            <IconDismiss12Regular />
          </button>
        </span>
        <input
          ref="searchInputRef"
          v-model="inputText"
          type="text"
          class="search-input"
          :placeholder="atFilters.length ? '' : placeholder"
          @keydown="onInputKeydown"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
/* A dropdown under the search bar, the options panel's twin: same anchor, surface and
   frame. The page measures the height under the bar (see FullTextSearchLayout); 60vh is
   the fallback when no host sets it. */
.panel {
  position: absolute;
  inset-inline-start: 8px;
  top: 100%;
  z-index: 20;
  display: flex;
  flex-direction: column;
  /* Fixed: the tree is windowed (only visible rows exist), so a content-sized width would jump
     while scrolling. The layout's on-screen clamp uses the same 260. */
  width: 260px;
  max-width: calc(100% - 16px);
  height: calc(var(--options-panel-height, 60vh) - 8px);
  min-height: 0;
  background: var(--bg-secondary);
  --tree-bg: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 16px rgb(0 0 0 / 24%);
  overflow: hidden;
}
/* Menu-height rows throughout (32px, matching the nav dropdown) - the old 26px band was
   sized for a toolbar strip and read as chrome rather than as the panel's own title. */
.panel-header {
  display: flex;
  align-items: center;
  /* The commentary filter's "show all" row: 28px, 12px bold. */
  gap: 4px;
  /* "Select all" runs edge to edge like the tree's rows; the expand button keeps a little room. */
  padding: 0;
  padding-inline-end: 8px;
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}
/* The expand button wears the search field's pill (.search-inner below): button-hover fill, no outline, 8px corners. */
.expand-all-btn {
  height: 24px;
  box-sizing: border-box;
  border-radius: 8px;
  background: var(--hover-bg);
  border: 1px solid transparent;
}
.expand-all-btn:hover {
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
}
/* "Select all" is a row like the tree's: flat, square, full width, the rows' hover. */
.header-check {
  display: flex;
  align-items: center;
  align-self: stretch;
  flex: 1;
  min-height: 30px;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}
.header-check:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
.check-col {
  width: 26px;
  height: 100%;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: var(--accent-color);
}
.check-mark { display: none; }
.dash-mark  { display: none; }
.header-check.checked .check-mark { display: block; }
.header-check.indet   .dash-mark  { display: block; }
.panel-title { flex: 1; }
.expand-all-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  flex-shrink: 0;
  padding: 0;
  color: var(--text-secondary);
}
.expand-all-btn:hover {
  color: var(--text-primary);
}
.expand-all-btn :deep(svg) {
  width: 14px;
  height: 14px;
}
.panel-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.tree-scroll {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
/* The field is the panel's own footer, so it sits ON the panel surface rather than in a
   separate strip: no top rule, just breathing room around the pill. The rule was there to
   fence the field off from the tree when the panel had no edges of its own; now the
   panel's border does that job. */
.panel-search {
  /* On top, like the commentary filter's search field (CommentaryFilterList). */
  order: -1;
  padding: 6px 8px;
  flex-shrink: 0;
}
.search-inner {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  /* The commentary filter's field (SidePanelSearchBar's look): button-hover fill, no outline. */
  padding: 2px 8px;
  border-radius: 8px;
  background: var(--hover-bg);
  border: 1px solid transparent;
  min-height: 24px;
  box-sizing: border-box;
  font-size: 11.5px;
  cursor: text;
}
.token-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 5px 0 4px;
  height: 18px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent-color) 18%, transparent);
  color: var(--accent-color);
  font-size: 11px;
  white-space: nowrap;
  flex-shrink: 0;
}
.pill-remove {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  color: var(--accent-color);
  opacity: 0.7;
  padding: 0;
}
.pill-remove:hover {
  opacity: 1;
  background: color-mix(in srgb, var(--accent-color) 25%, transparent);
}
.search-input {
  flex: 1;
  min-width: 60px;
  background: none;
  border: none;
  outline: none;
  font-size: 12px;
  color: var(--text-primary);
  padding: 0;
}
.search-input::placeholder {
  color: var(--text-secondary);
}
</style>
