import { computed, watch } from 'vue'
import { useUserSpaceStore, userSpaceRootKey } from '@/stores/userSpaceStore'
import { checkUserSpaceFolder } from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'
import { useFolderIndexes } from './useFolderIndexes'
import { isSameOrUnder } from './folderSearchScope'
import { indexesToAdopt, indexesUnusedWithout, isSamePath } from './userSpaceIndexRules'

/** The catalog's folders and their indexes, changed together (see userSpaceIndexRules). */
export function useUserSpaceIndexes() {
  const store = useUserSpaceStore()
  const folderIndexes = useFolderIndexes()
  const { indexes, add, remove, refresh } = folderIndexes
  /** The HebrewBooks folder's index is that page's own: not listed here. */
  const userIndexes = computed(() => indexes.value.filter((i) => !i.isHebrewBooks))
  const isIndexed = (folder: string) => indexes.value.some((i) => isSameOrUnder(folder, i.folder))

  const rootPaths = (exceptKey?: string) =>
    store.roots.flatMap((r) => (r.kind === 'computer' && userSpaceRootKey(r) !== exceptKey ? [r.path] : []))

  // The other page (Word pane / desktop app) changed the catalog: its folder may have come or gone with an index.
  watch(() => rootPaths().join('\n'), () => { if (folderIndexes.loaded.value) void refresh() })

  async function addToCatalog(folder: string) {
    const check = await checkUserSpaceFolder(folder)
    store.addComputerFolder(folder, check.volume)   // false = already in the catalog
  }

  /** Indexes `folder` and puts it in the catalog. `created` false: an indexed folder already holds it (`folder`). */
  async function indexFolder(folder: string): Promise<{ created: boolean; folder: string }> {
    await store.ensureLoaded()
    const added = await add(folder)
    if (!rootPaths().some((r) => isSamePath(r, folder))) await addToCatalog(folder)
    return added
  }

  /** Folders indexed without being in the catalog (added before the two were one list) join it. Never throws. */
  async function adoptIndexedFolders(): Promise<void> {
    await store.ensureLoaded()
    if (store.isUnreadable()) return
    // The roots first, then the indexes: a folder another page removes meanwhile is then never seen as an index without a root.
    await store.reloadStored()
    if (!(await refresh())) return
    for (const folder of indexesToAdopt(indexes.value, rootPaths(), store.isRemovedFolder)) {
      try { await addToCatalog(folder) } catch (e) { logError(`user space: add the indexed folder ${folder} to the catalog`, e) }
    }
  }

  /** The indexes that go when the catalog folder `key` is removed. */
  function indexesGoneWith(key: string): string[] {
    const root = store.roots.find((r) => userSpaceRootKey(r) === key)
    return root?.kind === 'computer' ? indexesUnusedWithout(root.path, rootPaths(key), indexes.value) : []
  }

  return { ...folderIndexes, userIndexes, isIndexed, indexFolder, adoptIndexedFolders, indexesGoneWith, removeIndex: remove }
}
