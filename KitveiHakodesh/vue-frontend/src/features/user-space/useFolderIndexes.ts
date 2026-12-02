import { onScopeDispose, shallowRef } from 'vue'
import {
  folderIndexAdd, folderIndexRemove, folderIndexStatus, folderIndexStatusStream, type FolderIndexState,
} from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'
import { isSameOrUnder } from './folderSearchScope'

/**
 * The per-folder full-text indexes (Core UserSpaceFolderIndexes), shared by every page that uses them (the user-space search
 * page and its index tab): their live status (the service's status stream while any index builds), add and remove.
 */

const indexes = shallowRef<FolderIndexState[]>([])
let users = 0
let streamAbort: AbortController | null = null
let statusLoaded: Promise<void> | null = null

async function refreshStatus(): Promise<void> {
  try {
    indexes.value = (await folderIndexStatus()).indexes
  } catch (e) {
    logError('folder indexes: status', e)
    // not known yet (e.g. the service was still starting): the next search asks again instead of searching without the indexes
    statusLoaded = null
  }
}

const isBuilding = (s: FolderIndexState) => s.phase === 'opening' || s.phase === 'queued' || s.phase === 'building'

/** Follows the status stream until no index builds (the service ends it); a newer follow replaces the running one. */
function followStatus() {
  streamAbort?.abort()
  const abort = new AbortController()
  streamAbort = abort
  void (async () => {
    try {
      for await (const status of folderIndexStatusStream(abort.signal)) {
        if (abort.signal.aborted) return
        indexes.value = status.indexes
      }
      // the last state (the stream ends with the build)
      if (!abort.signal.aborted) await refreshStatus()
    } catch (e) {
      if (!abort.signal.aborted) logError('folder indexes: status stream', e)
    } finally {
      if (streamAbort === abort) streamAbort = null
    }
  })()
}

/**
 * Splits a search's folders into those a built index covers (the folder or one above it is indexed and its first build
 * finished) and the rest. Reads the status first when it was not read yet.
 */
export async function splitByIndex(folders: string[]): Promise<{ indexed: string[]; notIndexed: string[] }> {
  await (statusLoaded ??= refreshStatus())
  const covering = indexes.value.filter((s) => s.lastPassUtcMs > 0).map((s) => s.folder)
  const indexed: string[] = []
  const notIndexed: string[] = []
  for (const folder of folders) (covering.some((root) => isSameOrUnder(folder, root)) ? indexed : notIndexed).push(folder)
  return { indexed, notIndexed }
}

export function useFolderIndexes() {
  users++
  if (users === 1) {
    statusLoaded = refreshStatus()
    void statusLoaded.then(() => {
      if (users > 0 && indexes.value.some(isBuilding)) followStatus()
    })
  }
  onScopeDispose(() => {
    users--
    if (users > 0) return
    streamAbort?.abort()
    streamAbort = null
  })

  /** Indexes `folder` (the service builds it in the background); the status follows. `created` false: an indexed folder already holds it (`folder`). */
  async function add(folder: string): Promise<{ created: boolean; folder: string }> {
    const added = await folderIndexAdd(folder)
    await refreshStatus()
    followStatus()
    return { created: added.created, folder: added.folder }
  }

  async function remove(folder: string) {
    const result = await folderIndexRemove(folder)
    await refreshStatus()
    // an indexed folder around the removed one lists its folder again: follow its build
    if (indexes.value.some(isBuilding)) followStatus()
    return result
  }

  return { indexes, add, remove, isBuilding }
}
