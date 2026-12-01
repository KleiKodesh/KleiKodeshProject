import { computed, nextTick, ref } from 'vue'
import type { ComponentPublicInstance, Ref } from 'vue'
import type { BooksView } from '@/stores/settingsStore'
import type { CategoryNode } from './bookCatalogTree'
import type { FsItem } from './useBookCatalog'
import BookCatalogViewList from './BookCatalogView.List.vue'
import BookCatalogViewCards from './BookCatalogView.Cards.vue'
import BookCatalogViewTiles from './BookCatalogView.Tiles.vue'
import BookCatalogViewTree from './BookCatalogView.Tree.vue'
import type BookCatalogSearch from './BookCatalogSearch.vue'

const VIEW_COMPONENTS = {
  list: BookCatalogViewList,
  cards: BookCatalogViewCards,
  tiles: BookCatalogViewTiles,
  tree: BookCatalogViewTree,
}

type ActiveViewInstance = ComponentPublicInstance & {
  /** Every view forwards the search input's keys, keeping the caret in the field. */
  onSearchInputKeydown: (event: KeyboardEvent) => boolean
  highlightFirst: () => void
  /** Tree view only: folds every shelf back up. */
  reset?: () => void
}

/**
 * What the book catalogue page and the user-space page share: the same address bar (a breadcrumb that turns
 * into the search field), the same four views, and one combobox keyboard over whichever list is showing.
 * The pages own what differs (their data, roots, dialogs); each passes its navigation here.
 */
export function useCatalogPageShell(o: {
  view: Ref<BooksView>
  root: Ref<CategoryNode>
  path: Ref<CategoryNode[]>
  /** The current folder's items (the flat views). */
  treeItems: Ref<FsItem[]>
  searchQuery: Ref<string>
  isSearching: Ref<boolean>
  enter: (node: CategoryNode) => void
  navigateTo: (index: number) => void
  navigateToSibling: (atIndex: number, node: CategoryNode) => void
  /** Extra work when Home is pressed (user space unloads every folder). */
  onGoHome?: () => void
}) {
  const { view, path, searchQuery, isSearching } = o

  // ── Views ─────────────────────────────────────────────────────────────────
  const activeViewComponent = computed(() => VIEW_COMPONENTS[view.value])
  // The flat views show the current folder; the tree shows everything and unfolds to wherever the path points.
  const activeViewProps = computed(() =>
    view.value === 'tree' ? { root: o.root.value, path: path.value } : { items: o.treeItems.value },
  )
  // Search results have no tree shape: in tree mode they list.
  const searchResultsView = computed(() => (view.value === 'tree' ? 'list' : view.value))
  // Cards view: the address bar lines up with the card grid's edges.
  const isCardsView = computed(() => view.value === 'cards')
  function setView(v: BooksView) {
    // Assigning the store ref persists it - settingsStore watches and writes.
    view.value = v
  }

  const activeViewRef = ref<ActiveViewInstance | null>(null)
  const searchResultsRef = ref<InstanceType<typeof BookCatalogSearch> | null>(null)
  const searchInputRef = ref<HTMLInputElement | null>(null)

  // ── Which face the address bar shows ───────────────────────────────────────
  // The path is the resting state: the bar is a breadcrumb that becomes a text field while the user types in
  // it, like Explorer's. `showSearch` is DERIVED, never assigned: the field shows while editing OR whenever a
  // query is live (results are on screen then, and a path display would misdescribe them). Opening a result
  // in a NEW tab leaves the page mounted with its query intact; a handler that merely flipped a flag would
  // strand those results under a breadcrumb.
  const editingSearch = ref(false)
  const showSearch = computed(() => editingSearch.value || !!searchQuery.value)

  // The field drives the page's keyboard, so it holds focus even while the bar shows the path; every
  // navigation puts it back (clicking a row moves focus to the row or <body>).
  function focusSearchInput() {
    void nextTick(() => searchInputRef.value?.focus())
  }
  function openSearch() {
    editingSearch.value = true
    focusSearchInput()
  }
  // Leaving the field returns the bar to the path - only when there is no query.
  function onSearchBlur() {
    if (!searchQuery.value) editingSearch.value = false
  }

  /**
   * One combobox for the page: focus stays in the field and the arrows move a highlight through whichever
   * list is on screen (the results while a query runs, the browse list otherwise). True when a list took the key.
   */
  function onSearchKeydown(event: KeyboardEvent): boolean {
    // Escape first: it means "leave the field", whoever else might want the key.
    if (event.code === 'Escape' && !searchQuery.value) {
      editingSearch.value = false
      return true
    }
    const list = isSearching.value ? searchResultsRef.value : activeViewRef.value
    const pathBefore = path.value
    if (!list?.onSearchInputKeydown?.(event)) return false
    // A keyboard drill-down lands on the first item, so the arrows work at once.
    if (path.value !== pathBefore) void nextTick(() => activeViewRef.value?.highlightFirst())
    return true
  }

  // ── Navigation: each puts the keyboard back on the field ───────────────────
  // Opening anything puts the user back on the shelves, so the bar shows where they are.
  function onEnterFolder(node: CategoryNode) {
    editingSearch.value = false
    o.enter(node)
    focusSearchInput()
  }
  function onNavigate(index: number) {
    o.navigateTo(index)
    focusSearchInput()
  }
  function onNavigateToSibling(atIndex: number, node: CategoryNode) {
    o.navigateToSibling(atIndex, node)
    focusSearchInput()
  }
  // Home: the root folder in the flat views; in the tree, which is always at the root, it folds back up.
  function onGoHome() {
    editingSearch.value = false
    o.navigateTo(0)
    activeViewRef.value?.reset?.()
    o.onGoHome?.()
    focusSearchInput()
  }

  return {
    activeViewComponent, activeViewProps, searchResultsView, isCardsView, setView,
    activeViewRef, searchResultsRef, searchInputRef,
    editingSearch, showSearch, focusSearchInput, openSearch, onSearchBlur, onSearchKeydown,
    onEnterFolder, onNavigate, onNavigateToSibling, onGoHome,
  }
}
