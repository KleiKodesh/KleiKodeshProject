import { shallowRef, watch, type Ref } from 'vue'
import { explorerList, explorerPlaces } from '@/webview-host/fileExplorerApi'
import { crumbsOf, joinPath, QUICK_ACCESS, samePath } from './explorerPaths'
import { useQuickFolders, type QuickFolder as Folder } from './useQuickFolders'

export interface TreeRow {
  /** Unique in the tree: a folder can stand at the top and under its drive. */
  key: string
  path: string
  name: string
  depth: number
  kind: 'home' | 'own' | 'frequent' | 'pc' | 'folder'
  expanded: boolean
  loading: boolean
  /** Read, and holds no folders: no arrow. */
  empty: boolean
  /** Among the frequent ones: kept there by the reader. */
  pinned?: boolean
  /** The row its folder's parent stands in; -1 at the top. */
  parent: number
}

const PC = ''

/**
 * The side tree's rows: Desktop, Downloads and Documents, the folders the reader opens files from most (the app's own count, as on the home page), then This PC with the drives, each folder read when it unfolds. It unfolds by itself to the
 * folder the page shows, reading only the folders on the way.
 */
export function useFolderTree(current: Ref<string>, pcName: string, homeName = '') {
  const rows = shallowRef<TreeRow[]>([])
  const { own, frequent, read: readFrequent, togglePin } = useQuickFolders()
  const children = new Map<string, Folder[]>()   // by lower-case path
  const expanded = new Set<string>([PC])
  const loading = new Set<string>()
  const idOf = (path: string) => path.toLowerCase()

  function rebuild() {
    const top = (kind: 'own' | 'frequent') => (f: Folder): TreeRow => ({ key: `${kind}:${idOf(f.path)}`, path: f.path, name: f.name, depth: 0, kind, expanded: false, loading: false, empty: true, pinned: f.pinned, parent: -1 })
    const home: TreeRow[] = homeName ? [{ key: 'home', path: QUICK_ACCESS, name: homeName, depth: 0, kind: 'home', expanded: false, loading: false, empty: true, parent: -1 }] : []
    const next = [...home, ...own.value.map(top('own')), ...frequent.value.map(top('frequent'))]
    const add = (folder: Folder, depth: number, kind: 'pc' | 'folder', parent: number) => {
      const index = next.length
      const id = idOf(folder.path)
      const inside = children.get(id)
      next.push({ key: `folder:${id}`, path: folder.path, name: folder.name, depth, kind, expanded: expanded.has(id), loading: loading.has(id), empty: inside?.length === 0, parent })
      if (expanded.has(id)) for (const child of inside ?? []) add(child, depth + 1, 'folder', index)
    }
    add({ path: PC, name: pcName }, 0, 'pc', -1)
    rows.value = next
  }

  /** Reads a folder's subfolders if they were not read. False: it cannot be read. */
  async function load(path: string): Promise<boolean> {
    const id = idOf(path)
    if (children.has(id)) return true
    if (loading.has(id)) return false
    loading.add(id)
    rebuild()
    try {
      const listing = await explorerList(path)
      if (listing.error) return false
      const inside = listing.entries.filter((e) => e.isFolder).map((e) => ({ name: e.name, path: joinPath(path, e.name) }))
      children.set(id, inside)
      void listing.emptyFolders?.then((empty) => {
        if (!empty.size || children.get(id) !== inside) return
        children.set(id, inside.filter((folder) => !empty.has(folder.name)))
        rebuild()
      })
      return true
    } catch (err) {
      console.error('[file explorer] tree folder failed', path, err)
      return false
    } finally {
      loading.delete(id)
    }
  }

  async function toggle(path: string): Promise<void> {
    const id = idOf(path)
    if (expanded.has(id)) {
      expanded.delete(id)
      // Read again when it next unfolds: folders come and go.
      if (path !== PC) children.delete(id)
    } else if (await load(path)) expanded.add(id)
    rebuild()
  }

  /** Unfolds down to `path` (the folder itself stays as it is). */
  async function reveal(path: string): Promise<void> {
    const steps = crumbsOf(path).slice(0, -1)
    for (const step of steps) {
      if (!samePath(current.value, path)) return
      if (!(await load(step.path))) break
      expanded.add(idOf(step.path))
    }
    rebuild()
  }

  watch(frequent, rebuild)

  async function start(): Promise<void> {
    try {
      const [places] = await Promise.all([explorerPlaces(), readFrequent()])
      own.value = places.filter((place) => place.kind === 'folder')
      children.set(PC, places.filter((place) => place.kind === 'drive'))
    } catch (err) {
      console.error('[file explorer] places failed', err)
    }
    rebuild()
    await reveal(current.value)
  }

  /** Drives came or went: those that stayed keep what is unfolded; one that went, or is another now (its name), is forgotten. */
  async function readDrives(): Promise<void> {
    try {
      const drives = (await explorerPlaces()).filter((place) => place.kind === 'drive')
      for (const was of children.get(PC) ?? []) {
        if (drives.some((drive) => samePath(drive.path, was.path) && drive.name === was.name)) continue
        for (const id of [...children.keys()]) if (id && id.startsWith(idOf(was.path))) children.delete(id)
        for (const id of [...expanded]) if (id && id.startsWith(idOf(was.path))) expanded.delete(id)
      }
      children.set(PC, drives)
      rebuild()
    } catch (err) { console.error('[file explorer] reading the drives failed', err) }
  }

  /** The folders a row is in, from the top down. */
  function above(index: number): TreeRow[] {
    const path: TreeRow[] = []
    for (let at = rows.value[index]?.parent ?? -1; at >= 0; at = rows.value[at]!.parent) path.unshift(rows.value[at]!)
    return path
  }

  watch(current, (path) => void reveal(path))
  return { rows, toggle, togglePin, start, above, readDrives }
}
