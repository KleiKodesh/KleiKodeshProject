import { computed, ref, shallowRef, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useUserSpaceStore, userSpaceRootKey, type UserSpaceRoot } from '@/stores/userSpaceStore'
import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'
import type { FsItem } from '@/features/book-catalog/useBookCatalog'
import { listLocalFolder } from '@/webview-host/bridge'
import { getCategoryContents, getCategoryChain } from '@/webview-host/seforimApi'
import { summaryBook } from '@/stores/bookSummaries'
import type { BookRow } from '@/webview-host/queries.types'
import { t } from '@/i18n'
import { catalogFolderPath } from './catalogPaths'

/**
 * UserSpace as a catalog-shaped tree, so the catalog's own views render it.
 *
 * Its root's children are the user's roots. Every folder - a catalog category or a computer
 * folder - is filled the first time it is opened (`ensureLoaded`), one level at a time: a
 * catalog folder from Core (GetCategoryContents), a computer folder from the service
 * (listLocalFolder). The page never holds the whole catalog.
 */

// Ids of computer-folder nodes: far below anything the catalog uses (its own categories are
// positive, user-defined ones small negatives), so the views' id-keyed state never mixes them.
const FIRST_COMPUTER_NODE_ID = -1_000_000_000
const AREA_ROOT_ID = Number.MIN_SAFE_INTEGER
// The whole-catalog root: below the computer-folder ids, which count down from FIRST_COMPUTER_NODE_ID.
const WHOLE_CATALOG_ID = Number.MIN_SAFE_INTEGER + 1

function joinPath(folder: string, name: string): string {
  return `${folder.replace(/[\\/]+$/, '')}\\${name}`
}

export function useUserSpace() {
  const store = useUserSpaceStore()
  const { roots } = storeToRefs(store)

  // ── Computer folders ──────────────────────────────────────────────────────
  // One node per folder path for the page's lifetime, so a folder keeps its id (and with it
  // the tree's open/closed state) however often the root list is rebuilt.
  let nextComputerId = FIRST_COMPUTER_NODE_ID
  const computerNodes = new Map<string, CategoryNode>()
  const computerPathById = new Map<number, string>()
  const loadedIds = new Set<number>()
  // The read in flight per folder: a second caller waits on the same read; closing the folder drops it, so a late answer
  // of a dropped read (or of an older read than the current one) never fills the folder.
  const loadingIds = new Map<number, { read: Promise<void> }>()
  /** Folders that could not be read, by node id. */
  const folderErrors = shallowRef(new Map<number, string>())
  // Bumped whenever a computer folder's contents arrive. The nodes are filled in place, so
  // this is what tells the views to read them again.
  const version = ref(0)

  function computerNode(path: string, title: string, level: number): CategoryNode {
    const key = path.toLowerCase()
    let node = computerNodes.get(key)
    if (!node) {
      const id = nextComputerId--
      node = { id, parentId: null, title, level, children: [], books: [], files: [] }
      computerNodes.set(key, node)
      computerPathById.set(id, path)
    }
    return node
  }

  /** Reads a folder's contents when it is opened: a catalog folder from Core, a computer folder from disk. */
  async function ensureLoaded(node: CategoryNode): Promise<void> {
    if (isCatalogNode(node)) return loadCatalogFolder(node)
    const path = computerPathById.get(node.id)
    if (path === undefined || loadedIds.has(node.id)) return
    const inFlight = loadingIds.get(node.id)
    if (inFlight) return inFlight.read
    const mine = { read: Promise.resolve() }
    loadingIds.set(node.id, mine)
    mine.read = readComputerFolder(node, path, mine)
    return mine.read
  }

  async function readComputerFolder(node: CategoryNode, path: string, mine: { read: Promise<void> }): Promise<void> {
    const listing = await listLocalFolder(path)
    // Closed (or forgotten, or read again) while this read was in flight: its contents are not wanted any more.
    if (loadingIds.get(node.id) !== mine) return
    loadingIds.delete(node.id)
    // A Torat Emet folder or book shows its Hebrew name (Core ToratEmetNames), for display only: the listing arrives in on-disk name order.
    node.children = listing.folders.map((name, i) => computerNode(joinPath(path, name), listing.folderTitles[i] || name, node.level + 1))
    node.files = listing.files.map((name, i) => ({ path: joinPath(path, name), name, title: listing.fileTitles[i] || undefined, modifiedDate: listing.fileDates[i] }))
    setError(node.id, listing.error)
    // A failed read is retried the next time the folder is opened.
    if (!listing.error) loadedIds.add(node.id)
    version.value++
  }

  function setError(id: number, error: string | undefined) {
    if (!error && !folderErrors.value.has(id)) return
    const errors = new Map(folderErrors.value)
    error ? errors.set(id, error) : errors.delete(id)
    folderErrors.value = errors
  }

  /**
   * Drops a computer folder's contents when it is closed, so only open folders are held and
   * the next open reads the disk afresh. Its subfolders are forgotten outright: their nodes
   * go, so a reopened folder's subfolders start closed with new ids.
   */
  function unload(node: CategoryNode) {
    if (!computerPathById.has(node.id)) return
    for (const child of node.children) forget(child)
    node.children = []
    node.files = []
    loadedIds.delete(node.id)
    loadingIds.delete(node.id)
    setError(node.id, undefined)
    version.value++
  }

  function forget(node: CategoryNode) {
    const path = computerPathById.get(node.id)
    if (path === undefined) return
    for (const child of node.children) forget(child)
    computerNodes.delete(path.toLowerCase())
    computerPathById.delete(node.id)
    loadedIds.delete(node.id)
    loadingIds.delete(node.id)
    setError(node.id, undefined)
  }

  /** Every root's contents - the bar's home button closes everything. */
  function unloadAll() {
    for (const node of ROOT.value.children) unload(node)
  }

  // ── Catalog folders ───────────────────────────────────────────────────────
  // Read one folder at a time from Core (GetCategoryContents, thin: subfolders + book ids),
  // like the catalog page (useBookCatalog). Book details load per rendered row (summaryBook).
  // One node per category id, so a category root and the same category inside the
  // whole-catalog root are one node, as before. Catalog contents do not change while the page
  // is open, so an opened catalog folder stays filled (only folders the user opened are held).
  const catalogNodes = new Map<number, CategoryNode>()
  const catalogLoads = new Map<number, Promise<void>>()
  let wholeCatalogNode: CategoryNode | null = null
  /** Category ids from the top of the catalog down to the folder, by its id, once known. */
  const catalogChains = new Map<number, number[]>([[WHOLE_CATALOG_ID, []]])

  function catalogNode(id: number, parentId: number | null, title: string, level: number, bookCount?: number): CategoryNode {
    let node = catalogNodes.get(id)
    if (!node) {
      node = { id, parentId, title, level, bookCount, children: [], books: [] }
      catalogNodes.set(id, node)
    } else if (bookCount !== undefined) node.bookCount = bookCount
    return node
  }

  function isCatalogNode(node: CategoryNode): boolean {
    return node === wholeCatalogNode || catalogNodes.get(node.id) === node
  }

  function loadCatalogFolder(node: CategoryNode): Promise<void> {
    let load = catalogLoads.get(node.id)
    if (!load) {
      load = (async () => {
        const whole = node.id === WHOLE_CATALOG_ID
        const contents = await getCategoryContents(whole ? null : node.id)
        node.children = contents.folders.map((f) => catalogNode(f.id, whole ? null : node.id, f.title, node.level + 1, f.bookCount))
        node.books = contents.bookIds.map((id) => {
          const book = summaryBook(id)
          Object.defineProperty(book, 'categoryId', { value: node.id, enumerable: true })
          return book as unknown as BookRow
        })
        const chain = catalogChains.get(node.id)
        if (chain) for (const f of contents.folders) catalogChains.set(f.id, [...chain, f.id])
        if (whole) node.bookCount = contents.folders.reduce((sum, f) => sum + (f.bookCount ?? 0), 0)
        setError(node.id, undefined)
        version.value++
      })()
      // A failed read shows as the folder's error (same banner as a computer folder) and is
      // retried the next time the folder is opened.
      load.catch((e) => {
        catalogLoads.delete(node.id)
        setError(node.id, (e instanceof Error && e.message) || t('stores.loadError'))
      })
      catalogLoads.set(node.id, load)
    }
    return load.catch(() => {})
  }

  // A category root: its title and count come from Core (the category's chain, then its
  // parent's contents for the count). Asked once per category id.
  const resolvedCategoryIds = new Set<number>()
  const categoryRootReads = new Map<number, Promise<void>>()
  function resolveCategoryRoot(node: CategoryNode) {
    if (resolvedCategoryIds.has(node.id)) return
    resolvedCategoryIds.add(node.id)
    categoryRootReads.set(node.id, readCategoryRoot(node))
  }
  /** The catalog roots' places in the catalog were read (or could not be): their `searchPathOf` stands. */
  async function catalogRootsRead(): Promise<void> {
    void ROOT.value   // asks for the roots not asked for yet
    await Promise.all(categoryRootReads.values())
  }
  async function readCategoryRoot(node: CategoryNode) {
    try {
      const chain = await getCategoryChain(node.id)
      // A category the current database no longer has stays listed (empty) so it can be removed.
      if (!chain.length) return
      node.title = chain[chain.length - 1]!.title
      catalogChains.set(node.id, chain.map((step) => step.id))
      version.value++
      const parentId = chain.length > 1 ? chain[chain.length - 2]!.id : null
      node.parentId = parentId
      const parent = await getCategoryContents(parentId)
      const entry = parent.folders.find((f) => f.id === node.id)
      if (entry) node.bookCount = entry.bookCount
      version.value++
    } catch {
      resolvedCategoryIds.delete(node.id)
    }
  }

  // ── The tree ──────────────────────────────────────────────────────────────
  /** Root node id → the stored root it shows, for removing it. */
  const rootKeyById = new Map<number, string>()
  /** Root node → the stored root it showed (kept across recomputes: the path's root step is matched by it when the root changes). */
  const rootKeyByNode = new WeakMap<CategoryNode, string>()

  /** Root nodes of roots whose drive is not connected, by root key: greyed, marked, removable, never opened (no path to list). */
  const offlineNodes = new Map<string, CategoryNode>()
  let nextOfflineId = FIRST_COMPUTER_NODE_ID + 1   // counts up: never meets the computer-folder ids, which count down

  function rootNode(root: UserSpaceRoot): CategoryNode {
    if (root.kind === 'computer' && store.isOffline(root)) {
      const key = userSpaceRootKey(root)
      let node = offlineNodes.get(key)
      if (!node) {
        node = { id: nextOfflineId++, parentId: null, title: '', level: 0, children: [], books: [], files: [], offline: true }
        offlineNodes.set(key, node)
      }
      node.title = `${store.rootTitle(root)} · ${t('userSpace.notConnected')}`
      return node
    }
    if (root.kind === 'computer') {
      const node = computerNode(root.path, store.rootTitle(root), 0)
      node.title = store.rootTitle(root)   // the Hebrew name may arrive after the node was made
      return node
    }
    // The catalog's own shelves, as the catalog page browses them (Core leaves hidden ones out).
    if (root.kind === 'catalogAll') {
      wholeCatalogNode ??= { id: WHOLE_CATALOG_ID, parentId: null, title: root.title, level: 0, children: [], books: [] }
      wholeCatalogNode.title = root.title
      void loadCatalogFolder(wholeCatalogNode)   // top level only: its shelves and their counts
      return wholeCatalogNode
    }
    const node = catalogNode(root.categoryId, null, root.title, 0)
    resolveCategoryRoot(node)
    return node
  }

  const ROOT = computed<CategoryNode>(() => {
    void version.value
    rootKeyById.clear()
    // a root whose drive is not connected shows greyed with a mark (removable, not opened); one whose drive was not asked yet waits
    const children = roots.value.filter((root) => store.isConnected(root) || store.isOffline(root)).map((root) => {
      const node = rootNode(root)
      rootKeyById.set(node.id, userSpaceRootKey(root))
      rootKeyByNode.set(node, userSpaceRootKey(root))
      return node
    })
    return { id: AREA_ROOT_ID, parentId: null, title: '', level: -1, children, books: [] }
  })

  const path = shallowRef<CategoryNode[]>([ROOT.value])
  // The roots changed. The open path stays while its root step is still one of them. A root whose drive was pulled out (now an
  // offline node) or whose drive came back under another letter (a new node for the new path) is another node: the view goes
  // back to that root's new node, read afresh (its old listing is of the old letter, or of a drive that is gone) - or, offline
  // or removed, to the top. Never an old listing left on screen.
  watch(ROOT, (root) => {
    const step = path.value[1]
    if (!step || root.children.includes(step)) {
      path.value = [root, ...path.value.slice(1)]
      return
    }
    const key = rootKeyByNode.get(step)
    const now = key === undefined ? undefined : root.children.find((n) => rootKeyByNode.get(n) === key)
    // the folders opened below the root, by name (their old paths are of the old letter)
    // (plus the ones a reopen still running had yet to reach, when the letter changes again before it is done)
    const names = [...path.value.slice(2).map((n) => (computerPathById.get(n.id) ?? '').split(/[\\/]/).pop() ?? ''), ...reopenPending]
    const run = ++reopenRun
    reopenPending = []
    for (const node of path.value.slice(1)) unload(node)
    if (now && !now.offline) {
      path.value = [root, now]
      reopenBelow(now, names, run).catch((err: unknown) => console.error('[userSpace] reopening the open folders under the new drive letter failed', err))
    } else path.value = [root]
  })

  /**
   * After the root moved to another drive letter: opens again, level by level, the folders that were open below it (by name,
   * each read afresh from the new letter). Stops at the deepest one that still exists, or as soon as the user goes elsewhere.
   */
  // Each reopen has a run number; a newer root change or any navigation by the user ends the older run.
  let reopenRun = 0
  let reopenPending: string[] = []   // the names the current run has yet to open
  async function reopenBelow(start: CategoryNode, names: string[], run: number) {
    let node = start
    reopenPending = names
    await ensureLoaded(node)
    for (let i = 0; i < names.length; i++) {
      if (run !== reopenRun || path.value[path.value.length - 1] !== node) return   // the user moved on, or a newer change
      const name = names[i]!.toLowerCase()
      const child = node.children.find((c) => (computerPathById.get(c.id) ?? '').split(/[\\/]/).pop()?.toLowerCase() === name)
      if (!child) { reopenPending = []; return }   // gone on the drive: the deepest folder that exists stays open
      reopenPending = names.slice(i + 1)
      path.value = [...path.value, child]
      node = child
      await ensureLoaded(node)
    }
    if (run === reopenRun) reopenPending = []
  }

  const currentNode = computed(() => path.value[path.value.length - 1]!)
  const currentError = computed(() => folderErrors.value.get(currentNode.value.id) ?? null)

  const treeItems = computed((): FsItem[] => {
    void version.value
    const node = currentNode.value
    return [
      ...node.children.map((n) => ({ uid: `f-${n.id}`, kind: 'folder' as const, node: n })),
      ...node.books.map((b) => ({ uid: `b-${b.id}`, kind: 'book' as const, book: b })),
      ...(node.files ?? []).map((f) => ({ uid: `p-${f.path}`, kind: 'file' as const, file: f })),
    ]
  })

  /** The stored root a node IS (a direct child of the UserSpace root), or null. Identity, not
   *  id: a category inside the whole-catalog root can share its id with a root of its own. */
  function rootKeyOf(node: CategoryNode): string | null {
    return ROOT.value.children.includes(node) ? rootKeyById.get(node.id) ?? null : null
  }

  // The flat views hold open exactly the folders on the path: one left behind is closed
  // (unloaded), and the one arrived at is read afresh.
  function setPath(next: CategoryNode[]) {
    reopenRun++   // the user's own move ends any reopen still running
    reopenPending = []
    for (const node of path.value) if (!next.includes(node)) unload(node)
    const target = next[next.length - 1]!
    unload(target)
    path.value = next
    void ensureLoaded(target)
  }

  function enter(node: CategoryNode) {
    setPath([...path.value, node])
  }
  function navigateTo(index: number) {
    setPath(path.value.slice(0, index + 1))
  }
  function navigateToSibling(index: number, node: CategoryNode) {
    setPath([...path.value.slice(0, index), node])
  }

  function removeRoot(key: string) {
    const step = path.value[1]
    const isOpen = !!step && rootKeyByNode.get(step) === key
    store.remove(key)
    if (isOpen) setPath([ROOT.value])   // the reader may be in another folder by now
  }

  /** A computer folder node's path on disk, or undefined for anything else. */
  function pathOf(node: CategoryNode): string | undefined {
    return computerPathById.get(node.id)
  }

  /** The folder as the text search names it: its path on disk, or a catalog folder's `catalog:` path (undefined until its place is known). */
  function searchPathOf(node: CategoryNode): string | undefined {
    if (!isCatalogNode(node)) return pathOf(node)
    const chain = catalogChains.get(node.id)
    return chain && catalogFolderPath(chain)
  }

  /**
   * Walks into a computer folder inside one of the roots, loading each folder on the way so every
   * step shows its own (Hebrew) name. False when no root holds the folder or a step is missing.
   */
  async function openFolderPath(folderPath: string): Promise<boolean> {
    await store.ensureLoaded()
    const target = folderPath.replace(/[\\/]+$/, '').toLowerCase()
    const roots = ROOT.value.children.filter((n) => {
      const p = computerPathById.get(n.id)?.replace(/[\\/]+$/, '').toLowerCase()
      return p !== undefined && (target === p || target.startsWith(`${p}\\`) || target.startsWith(`${p}/`))
    })
    // The deepest root holding the folder (roots may nest).
    let node = roots.sort((a, b) => computerPathById.get(b.id)!.length - computerPathById.get(a.id)!.length)[0]
    if (!node) return false
    const next = [ROOT.value, node]
    for (;;) {
      const here = computerPathById.get(node.id)!.replace(/[\\/]+$/, '').toLowerCase()
      if (here === target) break
      await ensureLoaded(node)
      const child: CategoryNode | undefined = node.children.find((c) => {
        const p = computerPathById.get(c.id)!.toLowerCase()
        return target === p || target.startsWith(`${p}\\`) || target.startsWith(`${p}/`)
      })
      if (!child) return false
      next.push(child)
      node = child
    }
    setPath(next)
    return true
  }

  /** A folder's stable key across page lifetimes: its disk path, or `cat:<id>` for a catalog folder. */
  function stepKey(node: CategoryNode): string {
    return computerPathById.get(node.id) ?? `cat:${node.id}`
  }

  /** The folders on the current path (root excluded), as keys a later page can walk again. */
  function pathKeys(): string[] {
    return path.value.slice(1).map(stepKey)
  }

  /** Walks the saved keys from the root, loading each folder on the way; stops at the first one now missing. */
  async function restorePathKeys(keys: string[]): Promise<boolean> {
    await store.ensureLoaded()
    const next = [ROOT.value]
    for (const key of keys) {
      const parent = next[next.length - 1]!
      if (next.length > 1) await ensureLoaded(parent)
      const child = parent.children.find((c) => stepKey(c) === key)
      if (!child) break
      next.push(child)
    }
    if (next.length === 1) return false
    setPath(next)
    return next.length === keys.length + 1
  }

  /** A computer folder outside the roots (the search page's picked folder): loads and unloads like a root's. */
  function folderNode(folderPath: string): CategoryNode {
    const trimmed = folderPath.replace(/[\\/]+$/, '')
    const name = trimmed.substring(Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/')) + 1) || trimmed
    return computerNode(folderPath, name, 0)
  }

  return {
    ROOT,
    folderNode,
    openFolderPath,
    pathKeys,
    restorePathKeys,
    pathOf,
    searchPathOf,
    catalogRootsRead,
    path,
    treeItems,
    currentError,
    rootKeyOf,
    ensureLoaded,
    unload,
    unloadAll,
    enter,
    navigateTo,
    navigateToSibling,
    removeRoot,
    load: () => store.ensureLoaded(),
  }
}
