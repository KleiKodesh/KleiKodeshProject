import { idbGet, idbSet, idbDelete, idbDeleteByPrefix } from '@/utils/persistence'
import type { FolderSearchChunk } from './folderSearchResults'
import type { FolderTextSearchScope } from '@/webview-host/bridge'

/**
 * The computer-folder search's results kept in IndexedDB (the library search's cache model, searchCacheStore): saved AS THEY
 * STREAM, so a tab switched away, a reload or a restart shows the hits it had at once, with the same scroll position.
 *
 * One entry per tab. The long description is written once, on the meta record; the chunks - exactly as the service streamed them
 * (packed columns of numbers + one block of UTF-8 text, see folderSearchResults.ts) - are addressed by the small numeric id the meta
 * carries:
 *   `folder:meta:<tab>`        - FolderSearchCacheMeta
 *   `folder:c:<id>:<i>`        - chunk i of the results
 * Every chunk write is followed by a meta write counting it, so an interrupted search reads back as the hits it had.
 * The entry goes when its tab closes (deleteAllStateForTab).
 *
 * Writes are queued on one chain, off the stream loop: chunk i lands before chunk i+1 and before the meta that counts it.
 */

/** What a restored tab needs to show the results as they were and to widen them again. */
export interface FolderSearchDescription {
  /** The query as typed, and as sent to the service (the options panel's choices written onto its words). */
  typed: string
  sent: string
  maxWordDistance: number
  requireOrdered: boolean
  /** The scope the results were searched in, and the scopes read in full (a widened filter searches only what is new). */
  folders: string[]
  skipped: string[]
  searched: FolderTextSearchScope[]
}

export interface FolderSearchCacheMeta {
  id: number
  chunks: number
  /** The stream finished (not cancelled or interrupted). */
  complete: boolean
  search: FolderSearchDescription
}

const metaKey = (tabId: string) => `folder:meta:${tabId}`
const chunkKey = (id: number, index: number) => `folder:c:${id}:${index}`
const chunkPrefix = (id: number) => `folder:c:${id}:`
const NEXT_ID_KEY = 'folder:next-id'

let chain: Promise<void> = Promise.resolve()
function enqueue(write: () => Promise<void>): void {
  chain = chain.then(write).catch((error) => console.warn('[folderSearchCache] write failed:', error))
}

/** The entries being written, by tab: the meta kept in memory (its chunk count) between writes. */
const active = new Map<string, FolderSearchCacheMeta>()

async function nextId(): Promise<number> {
  const id = ((await idbGet<number>(NEXT_ID_KEY)) ?? 0) + 1
  await idbSet(NEXT_ID_KEY, id)
  return id
}

/** A NEW search for the tab: the old entry's chunks go, a new entry starts empty. */
export async function beginFolderSearchCache(tabId: string, search: FolderSearchDescription): Promise<void> {
  const old = active.get(tabId) ?? await idbGet<FolderSearchCacheMeta>(metaKey(tabId))
  const meta: FolderSearchCacheMeta = { id: await nextId(), chunks: 0, complete: false, search }
  active.set(tabId, meta)
  enqueue(async () => {
    if (old) await idbDeleteByPrefix(chunkPrefix(old.id))
    await idbSet(metaKey(tabId), meta)
  })
}

/** A widened search continues the tab's entry: its chunks are appended after the stored ones. False when the tab has no entry. */
export async function resumeFolderSearchCache(tabId: string, search: FolderSearchDescription): Promise<boolean> {
  const stored = active.get(tabId) ?? await idbGet<FolderSearchCacheMeta>(metaKey(tabId))
  if (!stored) return false
  const meta: FolderSearchCacheMeta = { ...stored, complete: false, search }
  active.set(tabId, meta)
  enqueue(() => idbSet(metaKey(tabId), meta))
  return true
}

/** A chunk of the stream, written after the ones before it. Not awaited by the stream loop. */
export function appendFolderSearchChunk(tabId: string, chunk: FolderSearchChunk): void {
  const meta = active.get(tabId)
  if (!meta) return
  const index = meta.chunks++
  const snapshot: FolderSearchCacheMeta = { ...meta }
  enqueue(async () => {
    await idbSet(chunkKey(meta.id, index), chunk)
    await idbSet(metaKey(tabId), snapshot)
  })
}

/** The stream finished: the meta says so, and carries the scopes read in full. */
export function completeFolderSearchCache(tabId: string, searched: FolderTextSearchScope[]): void {
  const meta = active.get(tabId)
  if (!meta) return
  meta.complete = true
  meta.search = { ...meta.search, searched }
  const snapshot: FolderSearchCacheMeta = { ...meta, search: { ...meta.search } }
  enqueue(() => idbSet(metaKey(tabId), snapshot))
}

/** The description changed without new hits (the scope the page shows). */
export function updateFolderSearchDescription(tabId: string, change: Partial<FolderSearchDescription>): void {
  const meta = active.get(tabId)
  if (!meta) return
  meta.search = { ...meta.search, ...change }
  const snapshot: FolderSearchCacheMeta = { ...meta, search: { ...meta.search } }
  enqueue(() => idbSet(metaKey(tabId), snapshot))
}

/** The tab's stored results, whole: the meta and every chunk it counts, in order. Null when it has none (or lost a chunk). */
export async function loadFolderSearchCache(tabId: string): Promise<{ meta: FolderSearchCacheMeta; chunks: FolderSearchChunk[] } | null> {
  await chain   // what the page just wrote is read back, not a half-written entry
  const meta = await idbGet<FolderSearchCacheMeta>(metaKey(tabId))
  if (!meta) return null
  const chunks: FolderSearchChunk[] = []
  for (let i = 0; i < meta.chunks; i++) {
    const chunk = await idbGet<FolderSearchChunk>(chunkKey(meta.id, i))
    if (!chunk) return null
    chunks.push(chunk)
  }
  active.set(tabId, { ...meta })
  return { meta, chunks }
}

/** The tab closed (or searched something else and cleared): its entry goes. */
export function removeFolderSearchCache(tabId: string): void {
  const meta = active.get(tabId)
  active.delete(tabId)
  enqueue(async () => {
    const stored = meta ?? await idbGet<FolderSearchCacheMeta>(metaKey(tabId))
    if (stored) await idbDeleteByPrefix(chunkPrefix(stored.id))
    await idbDelete(metaKey(tabId))
  })
}
