import { ref, shallowRef, watch, type Ref } from 'vue'
import { explorerList, explorerPlaces } from '@/webview-host/fileExplorerApi'
import { crumbsOf, joinPath, samePath } from './explorerPaths'

export interface TreeRow {
  /** Unique in the tree: a folder can stand in quick access and under its drive. */
  key: string
  path: string
  name: string
  depth: number
  kind: 'quick' | 'pc' | 'folder'
  expanded: boolean
  loading: boolean
  /** Read, and holds no folders: no arrow. */
  empty: boolean
  /** The row its folder's parent stands in; -1 at the top. */
  parent: number
}

type Folder = { path: string; name: string }
const PC = ''

/**
 * The side tree's rows: quick access, then This PC with the drives, each folder read when it unfolds. It unfolds by itself to the
 * folder the page shows, reading only the folders on the way.
 */
export function useFolderTree(current: Ref<string>, pcName: string) {
  const rows = shallowRef<TreeRow[]>([])
  const quick = ref<Folder[]>([])
  const children = new Map<string, Folder[]>()   // by lower-case path
  const expanded = new Set<string>([PC])
  const loading = new Set<string>()
  const idOf = (path: string) => path.toLowerCase()

  function rebuild() {
    const next: TreeRow[] = quick.value.map((q) => ({ key: `quick:${idOf(q.path)}`, path: q.path, name: q.name, depth: 0, kind: 'quick', expanded: false, loading: false, empty: true, parent: -1 }))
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
      children.set(id, listing.entries.filter((e) => e.isFolder).map((e) => ({ name: e.name, path: joinPath(path, e.name) })))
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

  async function start(): Promise<void> {
    try {
      const places = await explorerPlaces()
      quick.value = places.filter((p) => p.kind === 'quick')
      children.set(PC, places.filter((p) => p.kind === 'drive'))
    } catch (err) {
      console.error('[file explorer] places failed', err)
    }
    rebuild()
    await reveal(current.value)
  }

  /** The folders a row is in, from the top down. */
  function above(index: number): TreeRow[] {
    const path: TreeRow[] = []
    for (let at = rows.value[index]?.parent ?? -1; at >= 0; at = rows.value[at]!.parent) path.unshift(rows.value[at]!)
    return path
  }

  watch(current, (path) => void reveal(path))
  return { rows, toggle, start, above }
}
