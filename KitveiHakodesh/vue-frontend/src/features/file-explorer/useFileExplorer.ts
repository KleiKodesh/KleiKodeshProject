import { computed, ref, shallowRef } from 'vue'
import { explorerList, explorerNearest, explorerPlaces, type ExplorerEntry, type ExplorerListing } from '@/webview-host/fileExplorerApi'
import { crumbsOf, joinPath, normalizePath, parentOf, samePath } from './explorerPaths'

const SLOW_MS = 200

/** A row of the page: an entry and where it is. */
export type ExplorerItem = ExplorerEntry & { path: string }

/**
 * Where the file explorer page stands: the folder, what is in it, and the way back and forward. '' is This PC (the drives).
 * One folder is read at a time; an answer for a folder the user has already left is dropped.
 */
export function useFileExplorer(o: {
  savedPath: string
  /** Each folder the page lands on (not one that could not be read): saved, to come back to. */
  onPath: (path: string) => void
}) {
  const path = ref('')
  const entries = shallowRef<ExplorerItem[]>([])
  const otherFiles = ref(0)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const history = ref<string[]>([])
  const at = ref(-1)
  let asked = 0

  async function read(folder: string): Promise<ExplorerListing & { items: ExplorerItem[] }> {
    try {
      if (!folder) {
        const drives = (await explorerPlaces()).filter((p) => p.kind === 'drive')
        return { entries: [], otherFiles: 0, items: drives.map((d) => ({ name: d.name, path: d.path, isFolder: true, size: 0, modifiedMs: 0, typeName: '' })) }
      }
      const listing = await explorerList(folder)
      return { ...listing, items: listing.entries.map((e) => ({ ...e, path: joinPath(folder, e.name) })) }
    } catch (err) {
      console.error('[file explorer] reading a folder failed', folder, err)
      return { entries: [], otherFiles: 0, items: [], error: 'unavailable' }
    }
  }

  /** Reads `folder` and shows it. False when the user had moved on, or it could not be read. */
  async function show(folder: string): Promise<boolean> {
    const mine = ++asked
    const another = !samePath(folder, path.value)
    path.value = folder
    loading.value = true
    // A slow drive: the rows of the folder left do not stay under the new one's name.
    const slow = another ? setTimeout(() => { if (mine === asked) entries.value = [] }, SLOW_MS) : undefined
    const listing = await read(folder)
    clearTimeout(slow)
    if (mine !== asked) return false
    loading.value = false
    entries.value = listing.items
    otherFiles.value = listing.otherFiles
    error.value = listing.error ?? null
    if (listing.error) return false
    o.onPath(folder)
    return true
  }

  async function open(target: string): Promise<void> {
    const folder = normalizePath(target)
    if (at.value < 0 || !samePath(history.value[at.value]!, folder)) {
      history.value = [...history.value.slice(0, at.value + 1), folder]
      at.value++
    }
    await show(folder)
  }

  /** The saved folder, or the nearest one above it that still exists. */
  async function start(): Promise<void> {
    const opening = open(o.savedPath)
    const mine = asked
    await opening
    if (mine !== asked) return
    if (error.value !== 'notFound' && error.value !== 'unavailable') return
    const nearest = await explorerNearest(o.savedPath).catch(() => '')
    if (mine !== asked) return
    history.value = []
    at.value = -1
    await open(nearest)
  }

  async function step(by: number): Promise<void> {
    const target = history.value[at.value + by]
    if (target === undefined) return
    at.value += by
    await show(target)
  }

  return {
    path, entries, otherFiles, loading, error,
    crumbs: computed(() => crumbsOf(path.value)),
    canBack: computed(() => at.value > 0),
    canForward: computed(() => at.value < history.value.length - 1),
    canUp: computed(() => !!path.value),
    start, open,
    back: () => step(-1),
    forward: () => step(1),
    up: async () => { if (path.value) await open(parentOf(path.value)) },
    refresh: async () => { await show(path.value) },
  }
}
