import { computed, reactive, ref, shallowRef, watch } from 'vue'
import { refDebounced } from '@vueuse/core'
import { getCategoryContents, getCategoryChain } from '@/webview-host/seforimApi'
import { summaryBook } from '@/stores/bookSummaries'
import { useBookCatalogSearch } from './useBookCatalogSearch'
import { useFrequentFoldersStore } from '@/stores/frequentFoldersStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { moveRoot, orderRoots } from './catalogRootOrder'
import { t } from '@/i18n'
import type { CategoryNode, LocalFileItem } from './bookCatalogTree'
import type { BookRow } from '@/webview-host/queries.types'
export type FsItem =
  | { uid: string; kind: 'folder'; node: CategoryNode }
  | { uid: string; kind: 'book'; book: BookRow }
  | { uid: string; kind: 'file'; file: LocalFileItem }

const ROOT_ID = -1

/** A book row of a browsed folder: its id is known up front, its title/authors load only when a row is rendered. */
function browseBook(id: number, categoryId: number): BookRow {
  const book = summaryBook(id)
  Object.defineProperty(book, 'categoryId', { value: categoryId, enumerable: true })
  return book as unknown as BookRow
}

/**
 * The catalog the page BROWSES, one folder at a time: a folder's subfolders and book ids load
 * when it is opened (Core GetCategoryContents, thin), and book details load per rendered row.
 * Nothing but the folders the user has opened is held.
 */
/** booksOnly: the search finds book titles only (the notebooks catalog). */
export function useBookCatalog(booksOnly = false) {
  const loading = ref(false)
  const error = ref<string | null>(null)

  const rootNode = reactive<CategoryNode>({ id: ROOT_ID, parentId: null, title: '', level: -1, children: [], books: [] }) as CategoryNode
  const ROOT = shallowRef<CategoryNode>(rootNode)

  // The top shelves in the library's order; shown in the reader's own once one was dragged.
  const settings = useSettingsStore()
  let libraryRoots: CategoryNode[] = []
  const showRoots = () => { rootNode.children = orderRoots(libraryRoots, settings.catalogRootOrder) }
  watch(() => settings.catalogRootOrder, showRoots)   // dragged here, in another tab or in another window
  function moveRootFolder(from: CategoryNode, to: CategoryNode) {
    settings.catalogRootOrder = moveRoot(settings.catalogRootOrder, rootNode.children.map((n) => n.id), from.id, to.id)
  }

  const folderLoads = new Map<number, Promise<void>>()
  /** Bumped by reload(): folder fetches from before it are dropped when they land. */
  let catalogGeneration = 0

  /** Fills a folder's subfolders and book ids once; the same promise answers every caller. */
  function fetchFolder(node: CategoryNode): Promise<void> {
    let load = folderLoads.get(node.id)
    if (!load) {
      const generation = catalogGeneration
      load = (async () => {
        const contents = await getCategoryContents(node.id === ROOT_ID ? null : node.id)
        // A reload started meanwhile: its own fetch fills the node, not this stale one.
        if (generation !== catalogGeneration) return
        const children = contents.folders.map((f) =>
          reactive<CategoryNode>({
            id: f.id,
            parentId: node.id === ROOT_ID ? null : node.id,
            title: f.title,
            level: node.level + 1,
            bookCount: f.bookCount,
            hasSubfolders: f.hasSubfolders,
            children: [],
            books: [],
          }) as CategoryNode,
        )
        if (node.id === ROOT_ID) {
          libraryRoots = children
          showRoots()
        } else node.children = children
        node.books = contents.bookIds.map((id) => browseBook(id, node.id))
      })()
      const own = load
      load.catch(() => { if (folderLoads.get(node.id) === own) folderLoads.delete(node.id) })
      folderLoads.set(node.id, load)
    }
    return load
  }

  /** Loads a folder; a failure is shown as the page's error and answers false (never an unhandled rejection). */
  async function loadFolder(node: CategoryNode): Promise<boolean> {
    try {
      await fetchFolder(node)
      return true
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      if (msg.toLowerCase().includes('failed to fetch')) error.value = t('stores.loadErrorNoServer')
      else if (msg.includes('0x8007000B') || msg.toLowerCase().includes('incorrect format')) error.value = t('stores.loadErrorSqlite')
      else error.value = msg || t('stores.loadError')
      return false
    }
  }

  /** Loads the top level; the page calls it on mount and from the retry button. */
  async function load() {
    error.value = null
    // The top level is one thin read, normally too quick to see: the spinner only appears if it drags on.
    const spinnerTimer = setTimeout(() => (loading.value = true), 250)
    await loadFolder(rootNode)
    clearTimeout(spinnerTimer)
    loading.value = false
  }

  const path = shallowRef<CategoryNode[]>([rootNode])

  /** Reads the catalog afresh from the top (after a library was added): every folder loads again. */
  async function reload() {
    catalogGeneration++
    folderLoads.clear()
    libraryRoots = []
    rootNode.children = []
    rootNode.books = []
    path.value = [rootNode]
    await load()
    searchSource.rerun()
  }

  const searchQuery = ref('')
  const debouncedQuery = refDebounced(searchQuery, 0)
  const currentNode = computed(() => path.value[path.value.length - 1]!)
  const isSearching = computed(() => debouncedQuery.value.trim().length > 1)

  const treeItems = computed((): FsItem[] => [
    ...currentNode.value.children.map((n) => ({
      uid: `f-${n.id}`,
      kind: 'folder' as const,
      node: n,
    })),
    ...currentNode.value.books.map((b) => ({ uid: `b-${b.id}`, kind: 'book' as const, book: b })),
  ])

  /** Root shelves the search is narrowed to (the pills under the bar); empty = the whole catalog. */
  const searchCategoryIds = ref<number[]>([])
  const searchSource = useBookCatalogSearch(searchQuery, searchCategoryIds, booksOnly)
  const tocSearching = searchSource.searching

  const frequentFoldersStore = useFrequentFoldersStore()

  /**
   * Counts a visit to the category at the end of the current path (home's folder
   * cards). Only categories holding books directly count — a category of
   * subcategories alone is a waypoint, not a destination.
   */
  function trackCurrentCategoryVisit() {
    const categories = path.value.slice(1)
    const category = categories[categories.length - 1]
    if (category && category.books.length > 0) frequentFoldersStore.trackCatalogCategoryVisit(category.id, categories.map((c) => c.title))
  }

  async function enter(node: CategoryNode) {
    if (!(await loadFolder(node))) return
    path.value = [...path.value, node]
    searchQuery.value = ''
    trackCurrentCategoryVisit()
  }
  /**
   * Jumps straight to a category by id: its chain comes from Core, each folder along it loads,
   * and the path ends at it. `keepQuery`: returning to a page as it was left, its search text stays. Returns false when the category does not exist or is not browsable.
   */
  async function openCategory(categoryId: number, keepQuery = false): Promise<boolean> {
    const chain = await getCategoryChain(categoryId)
    if (!chain.length) return false
    if (!(await loadFolder(rootNode))) return false
    const nodes: CategoryNode[] = []
    let parent: CategoryNode = rootNode
    for (const step of chain) {
      const node = parent.children.find((c) => c.id === step.id)
      if (!node) return false
      if (!(await loadFolder(node))) return false
      nodes.push(node)
      parent = node
    }
    path.value = [rootNode, ...nodes]
    if (!keepQuery) searchQuery.value = ''
    trackCurrentCategoryVisit()
    return true
  }
  function navigateTo(index: number) {
    path.value = path.value.slice(0, index + 1)
    searchQuery.value = ''
  }
  /** Navigate to a sibling of the node at `index`, replacing everything from that index onward. */
  async function navigateToSibling(index: number, node: CategoryNode) {
    if (!(await loadFolder(node))) return
    path.value = [...path.value.slice(0, index), node]
    searchQuery.value = ''
    trackCurrentCategoryVisit()
  }

  return {
    ROOT,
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
    loadFolder,
    moveRootFolder,
    enter,
    openCategory,
    navigateTo,
    navigateToSibling,
  }
}
