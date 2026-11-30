import { computed, reactive, shallowRef } from 'vue'
import { storeToRefs } from 'pinia'
import { useUserSpaceStore, userSpaceRootKey, type UserSpaceRoot } from '@/stores/userSpaceStore'
import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'
import { listLocalFolder } from '@/webview-host/bridge'

/**
 * The user's computer folders (Torat Emet and folders they add) as catalog-shaped nodes, so the
 * catalog's own views render them beside the catalog's top-level folders.
 *
 * Every folder is filled the first time it is opened (`ensureLoaded`), one level at a time from
 * the service (listLocalFolder), and emptied again when it is closed (`unload`).
 */

// Ids of computer-folder nodes: far below anything the catalog uses (its own categories are
// positive, user-defined ones small negatives), so the views' id-keyed state never mixes them.
const FIRST_COMPUTER_NODE_ID = -1_000_000_000
const AREA_ROOT_ID = Number.MIN_SAFE_INTEGER

function joinPath(folder: string, name: string): string {
  return `${folder.replace(/[\\/]+$/, '')}\\${name}`
}

export function useUserSpace() {
  const store = useUserSpaceStore()
  const { roots } = storeToRefs(store)

  // One node per folder path for the page's lifetime, so a folder keeps its id (and with it
  // the tree's open/closed state) however often the root list is rebuilt. Reactive, so filling
  // one in place redraws the views.
  let nextComputerId = FIRST_COMPUTER_NODE_ID
  const computerNodes = new Map<string, CategoryNode>()
  const computerPathById = new Map<number, string>()
  const loadedIds = new Set<number>()
  const loadingIds = new Set<number>()
  /** Folders that could not be read, by node id. */
  const folderErrors = shallowRef(new Map<number, string>())

  function computerNode(path: string, title: string, level: number): CategoryNode {
    const key = path.toLowerCase()
    let node = computerNodes.get(key)
    if (!node) {
      const id = nextComputerId--
      node = reactive<CategoryNode>({ id, parentId: null, title, level, children: [], books: [], files: [] }) as CategoryNode
      computerNodes.set(key, node)
      computerPathById.set(id, path)
    }
    return node
  }

  /** A computer folder node (any depth), as opposed to a catalog category. */
  function isComputerNode(node: CategoryNode): boolean {
    return computerPathById.has(node.id)
  }

  /** Reads a computer folder's contents from disk when it is opened. */
  async function ensureLoaded(node: CategoryNode): Promise<void> {
    const path = computerPathById.get(node.id)
    if (path === undefined || loadedIds.has(node.id) || loadingIds.has(node.id)) return
    loadingIds.add(node.id)
    const listing = await listLocalFolder(path)
    // Closed (or forgotten) while the read was in flight: its contents are not wanted any more.
    if (!loadingIds.delete(node.id)) return
    // A Torat Emet folder or book shows its Hebrew name (Core ToratEmetNames), for display only: the listing arrives in on-disk name order.
    node.children = listing.folders.map((name, i) => computerNode(joinPath(path, name), listing.folderTitles[i] || name, node.level + 1))
    node.files = listing.files.map((name, i) => ({ path: joinPath(path, name), name, title: listing.fileTitles[i] || undefined }))
    setError(node.id, listing.error)
    // A failed read is retried the next time the folder is opened.
    if (!listing.error) loadedIds.add(node.id)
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

  /** Root node id → the stored root it shows, for removing and moving it. */
  const rootKeyById = new Map<number, string>()

  function rootNode(root: UserSpaceRoot): CategoryNode {
    const node = computerNode(root.path, store.rootTitle(root), 0)
    node.title = store.rootTitle(root)   // the Hebrew name may arrive after the node was made
    return node
  }

  /** The user's roots, in their order. */
  const rootNodes = computed<CategoryNode[]>(() => {
    rootKeyById.clear()
    return roots.value.map((root) => {
      const node = rootNode(root)
      rootKeyById.set(node.id, userSpaceRootKey(root))
      return node
    })
  })

  /** A node holding just the roots - the full-text search page's filter tree. */
  const ROOT = computed<CategoryNode>(() => ({ id: AREA_ROOT_ID, parentId: null, title: '', level: -1, children: rootNodes.value, books: [] }))

  /** The stored root a node IS, or null. */
  function rootKeyOf(node: CategoryNode): string | null {
    return rootNodes.value.includes(node) ? rootKeyById.get(node.id) ?? null : null
  }

  function errorOf(node: CategoryNode): string | null {
    return folderErrors.value.get(node.id) ?? null
  }

  /** A computer folder node's path on disk, or undefined for anything else. */
  function pathOf(node: CategoryNode): string | undefined {
    return computerPathById.get(node.id)
  }

  return {
    ROOT,
    rootNodes,
    isComputerNode,
    pathOf,
    rootKeyOf,
    errorOf,
    ensureLoaded,
    unload,
    load: () => store.ensureLoaded(),
  }
}
