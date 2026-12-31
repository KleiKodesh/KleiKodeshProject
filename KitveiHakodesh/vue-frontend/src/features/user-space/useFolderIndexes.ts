import { onScopeDispose, shallowRef, watch } from 'vue'
import {
  folderIndexAdd, folderIndexRemove, folderIndexReset, folderIndexSetPaused, folderIndexStatus, folderIndexStatusStream, type FolderIndexLocationKind, type FolderIndexState,
} from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'
import { isSameOrUnder } from './folderSearchScope'

/**
 * The per-folder full-text indexes (Core UserSpaceFolderIndexes), shared by every page that uses them (the user-space search
 * page and its index tab): their live status (the service's status stream while any index builds), add and remove.
 */

const indexes = shallowRef<FolderIndexState[]>([])
/** The status was read at least once (before that, no index listed means only "not known yet"). */
const loaded = shallowRef(false)
let users = 0
let streamAbort: AbortController | null = null
let statusLoaded: Promise<boolean> | null = null

/** False when the status could not be read (the last known one stays). */
async function refreshStatus(): Promise<boolean> {
  try {
    indexes.value = (await folderIndexStatus()).indexes
    loaded.value = true
    return true
  } catch (e) {
    logError('folder indexes: status', e)
    // not known yet (e.g. the service was still starting): the next search asks again instead of searching without the indexes
    statusLoaded = null
    return false
  }
}

const isBuilding = (s: FolderIndexState) => s.phase === 'opening' || s.phase === 'queued' || s.phase === 'building'
/** Builds, or has PDFs whose text is still being read: the service streams its status until both end. */
const isBusy = (s: FolderIndexState) => isBuilding(s) || s.pdfsWaitingForText > 0

/** Reads the status, and follows the stream when an index is busy and no follow runs. */
async function refreshAndFollow(): Promise<boolean> {
  const read = await refreshStatus()
  if (users > 0 && !streamAbort && indexes.value.some(isBusy)) followStatus()
  return read
}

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

/** Resolves once no index over `folders` is being brought up to date (its queued or running pass ended); at once when none is. */
export async function folderIndexesSettled(folders: string[]): Promise<void> {
  await (statusLoaded ??= refreshStatus())
  const settled = () => !indexes.value.some((s) => isBuilding(s)
    && folders.some((folder) => isSameOrUnder(folder, s.folder) || isSameOrUnder(s.folder, folder)))
  if (settled()) return
  await new Promise<void>((resolve) => {
    const stop = watch(indexes, () => {
      if (!settled()) return
      stop()
      resolve()
    })
  })
}

export function useFolderIndexes() {
  users++
  // every page that opens reads the status afresh: an index may have become busy with no page watching (a downloaded book)
  statusLoaded = refreshAndFollow()
  onScopeDispose(() => {
    users--
    if (users > 0) return
    streamAbort?.abort()
    streamAbort = null
  })

  /** Indexes `folder` (the service builds it in the background); the status follows. `created` false: an indexed folder already holds it (`folder`). */
  async function add(folder: string, location?: FolderIndexLocationKind): Promise<{ created: boolean; folder: string }> {
    const added = await folderIndexAdd(folder, location)
    await refreshStatus()
    followStatus()
    return { created: added.created, folder: added.folder }
  }

  async function remove(folder: string) {
    const result = await folderIndexRemove(folder)
    await refreshStatus()
    // an indexed folder around the removed one lists its folder again: follow its build
    if (indexes.value.some(isBusy)) followStatus()
    return result
  }

  /** Pauses or resumes a folder's index (kept across restarts); the status follows. Throws when it could not be done. */
  async function setPaused(folder: string, paused: boolean) {
    try {
      if (!(await folderIndexSetPaused(folder, paused))) throw new Error(`no index holds ${folder}`)
    } finally {
      await refreshAndFollow()
    }
  }

  /** Deletes a place's indexes and builds them again in the background; the status follows. Throws what went wrong. */
  async function reset(location: FolderIndexLocationKind) {
    try {
      const error = await folderIndexReset(location)
      if (error) throw new Error(error)
    } finally {
      await refreshAndFollow()
    }
  }

  /** Waits until the status was read (a failed read is tried again by the next call). */
  const ensureLoaded = () => (statusLoaded ??= refreshStatus())

  /** Reads the status again (and follows a busy index): for work the page did not start, e.g. a downloaded book being indexed. False when it could not be read. */
  const refresh = () => refreshAndFollow()

  return { indexes, loaded, ensureLoaded, add, remove, setPaused, reset, refresh, isBuilding }
}
