import { idbGet, idbSet, idbDelete, idbDeleteByPrefix, idbListEntriesWithPrefix, idbUpdate } from '@/utils/persistence'
import { withSharedLock } from '@/webview-host/sharedData'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import type { FolderSearchChunk, FolderSnippetAnswer } from './folderSearchResults'
import type { FolderChangeMarker, FolderTextSearchScope, HebrewBooksDtSearchRequest } from '@/webview-host/bridge'

/**
 * The computer-folder search's results kept in IndexedDB (the library search's cache model, searchCacheStore), BY SEARCH: the same
 * query with the same options finds its stored results again - in any tab, and after a restart - so it continues from them
 * instead of searching anew. Saved AS THEY STREAM, so a search stopped half way is stored as far as it got.
 *
 * One entry per search (query + word distance + order), at most MAX_SEARCHES of them, the least recently used going first. The long
 * description is written once, on the meta record; the chunks - exactly as the service streamed them (packed columns of numbers + one
 * block of UTF-8 text, see folderSearchResults.ts) - are addressed by the small numeric id the meta carries:
 *   `folder:meta:<key>`        - FolderSearchCacheMeta
 *   `folder:c:<id>:<i>`        - chunk i of the results
 *   `folder:s:<id>:<row>`      - the snippets of an indexed search's rows that were shown (its chunks hold no text), by their first row
 *   `folder:files:<id>`        - the files that have hits (a finished search's): a stricter query reads only these
 *   `folder:tab:<storageId>:<tab>` - the key of the search a tab shows
 *   `folder:lru`               - the keys, most recently used first
 * Every chunk write is followed by a meta write counting it, so an interrupted search reads back as the hits it had.
 *
 * Writes are queued on one chain, off the stream loop: chunk i lands before chunk i+1 and before the meta that counts it.
 */

/** Searches kept (each with all its hits). */
export const MAX_SEARCHES = 20

/** What a stored search needs to show its results as they were, to continue them and to widen them again. */
export interface FolderSearchDescription {
  /** The query as typed, and as sent to the service (the options panel's choices written onto its words). */
  typed: string
  sent: string
  maxWordDistance: number
  requireOrdered: boolean
  /** Common Hebrew OCR misreadings matched too (HebrewBooks search). */
  ocrVariants?: boolean
  /** Searched through the user's DT search (hbsearch.exe), not our index: its own entry, never a focus source of ours. */
  dt?: HebrewBooksDtSearchRequest
  /** The scope the results were searched in, and the scopes read in full (a widened filter searches only what is new). */
  folders: string[]
  skipped: string[]
  /** `folders` are files picked by name (@): searched together, not one by one. */
  together?: boolean
  searched: FolderTextSearchScope[]
}

export interface FolderSearchCacheMeta {
  id: number
  /** The search's key (the stored one is compared, not only its hash). */
  key: string
  /** Counts every write of the entry: a tab that held the entry while another one extended it finds its copy out of date. */
  rev: number
  chunks: number
  /** The stream finished (not cancelled or interrupted). */
  complete: boolean
  /** Files of the search's listing already read, from its start: an unfinished search continues after them. */
  donePrefix: number
  /** The listing's file at index donePrefix - 1 (see FolderTextSearchProgress.prefixPath). */
  donePrefixPath: string
  /** Some file could not be read (locked, damaged): its hits, if any, are unknown - a stricter query cannot start from this search. */
  filesFailed: boolean
  /** The search started from another search's files (a focused one): it is not continued from a file prefix, it is searched afresh. */
  focused: boolean
  /** When the files were read (the change scan's starting point). Null until the search has started. */
  marker: FolderChangeMarker | null
  /** The part of the search the folder indexes answered: its folders, and what their indexes held then (`folderIndexStamp`; '' = not
   *  known, the search was cut short before it said). Those hits stay as they are while the stamp is the same, and are searched again when
   *  it is not. Null when no index took part. `catalogStamp`: the same for the library's index, which answers the catalog folders
   *  (absent = none, '' = not known), and `matcher` marks their rows. */
  indexed: { folders: string[]; stamp: string; catalogStamp?: string; matcher?: Uint8Array | null } | null
  /** Files read again since (changed or removed): from which chunk on their hits are current (see FolderSearchResults). */
  superseded: { paths: string[]; from: number[] }
  search: FolderSearchDescription
}

/** The identity of a search: the same query read the same way finds the same hits. */
export function folderSearchKey(sent: string, maxWordDistance: number, requireOrdered: boolean, ocrVariants = false, dt?: HebrewBooksDtSearchRequest): string {
  // a DT search's hits are its exe's and library's: another library is another search
  return `${dt ? `dt|${dt.exePath}|${dt.dataRoot}|${JSON.stringify(dt.switches)}|` : ''}${maxWordDistance}|${requireOrdered ? 1 : 0}|${ocrVariants ? 'ocr|' : ''}${sent.trim()}`
}

function hashOf(key: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `${h.toString(36)}-${key.length.toString(36)}`
}

const metaKey = (hash: string) => `folder:meta:${hash}`
const chunkKey = (id: number, index: number) => `folder:c:${id}:${index}`
const chunkPrefix = (id: number) => `folder:c:${id}:`
const snippetPrefix = (id: number) => `folder:s:${id}:`
const filesKey = (id: number) => `folder:files:${id}`
// Tab ids restart at 1 in every workspace: the key carries the workspace's storage id
// (workspaceStore.deleteStorageIdData removes `folder:tab:<storageId>:`).
const tabKey = (tabId: string) => `folder:tab:${useWorkspaceStore().storageId}:${tabId}`
const NEXT_ID_KEY = 'folder:next-id'
const LRU_KEY = 'folder:lru'

let chain: Promise<void> = Promise.resolve()
function enqueue(write: () => Promise<void>): void {
  chain = chain.then(write).catch((error) => console.warn('[folderSearchCache] write failed:', error))
}

/**
 * The tab's pointer set (or removed, null) behind the queued writes. Its key is taken NOW, not when
 * the write runs: a write still queued while the page switches workspace must not land under the new one.
 */
function pointTab(tabId: string, hash: string | null): void {
  const key = tabKey(tabId)
  enqueue(() => (hash === null ? idbDelete(key) : idbSet(key, hash)))
}

/** The entries being written, by tab: the meta kept in memory (its chunk count) between writes. */
const active = new Map<string, FolderSearchCacheMeta>()

async function nextId(): Promise<number> {
  // One transaction: the Word pane and the desktop app may start a search at the same moment.
  let id = 1
  await idbUpdate<number>(NEXT_ID_KEY, (last) => (id = (last ?? 0) + 1))
  return id
}

/** Everything stored under an entry's id (its meta is the caller's). */
async function deleteEntryData(id: number): Promise<void> {
  await idbDeleteByPrefix(chunkPrefix(id))
  await idbDeleteByPrefix(snippetPrefix(id))
  await idbDelete(filesKey(id))
}

/** The search was used: first in the list; the ones beyond MAX_SEARCHES are deleted with their chunks. */
function touch(key: string): void {
  const hash = hashOf(key)
  enqueue(() => withSharedLock('folder-search-cache', async () => {
    const list = ((await idbGet<string[]>(LRU_KEY)) ?? []).filter((h) => h !== hash)
    list.unshift(hash)
    const inUse = new Set([...active.values()].map((m) => hashOf(m.key)))
    for (const dropped of list.splice(MAX_SEARCHES)) {
      // a search some tab still writes to stays (the list is over its limit by that much until the next use)
      if (inUse.has(dropped)) { list.push(dropped); continue }
      const meta = await idbGet<FolderSearchCacheMeta>(metaKey(dropped))
      if (meta) await deleteEntryData(meta.id)
      await idbDelete(metaKey(dropped))
    }
    await idbSet(LRU_KEY, list)
  }))
}

function writeMeta(meta: FolderSearchCacheMeta): void {
  meta.rev++
  const snapshot: FolderSearchCacheMeta = { ...meta, search: { ...meta.search }, superseded: { paths: [...meta.superseded.paths], from: [...meta.superseded.from] } }
  enqueue(() => idbSet(metaKey(hashOf(meta.key)), snapshot))
}

/** A NEW search for the tab: a stored search of the same key goes (its chunks too), the new entry starts empty. `indexedFolders`: the ones
 *  the folder indexes answer (their stamp comes with the hits); null = no index takes part, the library's neither. */
export async function beginFolderSearchCache(tabId: string, search: FolderSearchDescription, marker: FolderChangeMarker | null, indexedFolders: string[] | null = null): Promise<void> {
  const key = folderSearchKey(search.sent, search.maxWordDistance, search.requireOrdered, search.ocrVariants, search.dt)
  const old = await idbGet<FolderSearchCacheMeta>(metaKey(hashOf(key)))
  const meta: FolderSearchCacheMeta = { id: await nextId(), key, rev: 0, chunks: 0, complete: false, donePrefix: 0, donePrefixPath: '', filesFailed: false, focused: false, marker, indexed: indexedFolders ? { folders: [...indexedFolders], stamp: '' } : null, superseded: { paths: [], from: [] }, search }
  active.set(tabId, meta)
  const tabPointer = tabKey(tabId)
  enqueue(async () => {
    if (old) await deleteEntryData(old.id)
    await idbSet(metaKey(hashOf(key)), meta)
    await idbSet(tabPointer, hashOf(key))
  })
  touch(key)
}

/** A widened or continued search goes on with the tab's entry: its chunks are appended after the stored ones. False when there is none. */
export async function resumeFolderSearchCache(tabId: string, search: FolderSearchDescription): Promise<boolean> {
  const stored = active.get(tabId)
  if (!stored) return false
  // another tab may have extended the same search since this one loaded it: appending to a stale copy would overwrite its chunks
  await chain
  const current = await idbGet<FolderSearchCacheMeta>(metaKey(hashOf(stored.key)))
  if (!current || current.id !== stored.id || current.rev !== stored.rev) return false
  const meta: FolderSearchCacheMeta = { ...stored, complete: false, search }
  active.set(tabId, meta)
  writeMeta(meta)
  return true
}

/** A chunk of the stream, written after the ones before it. Not awaited by the stream loop. */
export function appendFolderSearchChunk(tabId: string, chunk: FolderSearchChunk): void {
  const meta = active.get(tabId)
  if (!meta) return
  const index = meta.chunks++
  meta.rev++
  const id = meta.id
  const snapshot: FolderSearchCacheMeta = { ...meta, search: { ...meta.search }, superseded: { paths: [...meta.superseded.paths], from: [...meta.superseded.from] } }
  const key = metaKey(hashOf(meta.key))
  latestMeta.set(key, snapshot)
  enqueue(async () => {
    await idbSet(chunkKey(id, index), chunk)
    // the meta after the last chunk queued so far: chunks appended in a burst write it once (each write names every chunk before it)
    if (latestMeta.get(key) !== snapshot) return
    latestMeta.delete(key)
    await idbSet(key, snapshot)
  })
}
/** Per stored search: the newest meta snapshot waiting to be written behind its chunks. */
const latestMeta = new Map<string, FolderSearchCacheMeta>()

/** What the page knows beyond the chunks (how far the listing was read, which files were read again): written with the next meta. */
export function updateFolderSearchState(tabId: string, change: Partial<Pick<FolderSearchCacheMeta, 'donePrefix' | 'donePrefixPath' | 'filesFailed' | 'focused' | 'marker' | 'indexed' | 'superseded' | 'complete'>> & { searched?: FolderTextSearchScope[] }): void {
  const meta = active.get(tabId)
  if (!meta) return
  const { searched, ...rest } = change
  Object.assign(meta, rest)
  if (searched) meta.search = { ...meta.search, searched }
  writeMeta(meta)
}

/** Snippets an indexed search's rows got when they were shown, kept with the tab's entry of `key` (not when the entry was replaced meanwhile:
 *  its rows are other hits then). The rest of the entry - and its `rev` - stays as it is. */
export function appendFolderSearchSnippets(tabId: string, key: string, answer: FolderSnippetAnswer): void {
  const meta = active.get(tabId)
  const first = answer.rows.find((row) => row >= 0)
  if (!meta || meta.key !== key || first === undefined) return
  const id = meta.id
  enqueue(async () => {
    if ((await idbGet<FolderSearchCacheMeta>(metaKey(hashOf(key))))?.id !== id) return
    await idbSet(`${snippetPrefix(id)}${first}`, answer)
  })
}

/** The kept snippets of the tab's entry (see `appendFolderSearchSnippets`). */
export async function loadFolderSearchSnippets(tabId: string): Promise<FolderSnippetAnswer[]> {
  const meta = active.get(tabId)
  if (!meta) return []
  await chain
  return (await idbListEntriesWithPrefix<FolderSnippetAnswer>(snippetPrefix(meta.id))).map(([, answer]) => answer)
}

async function readEntry(hash: string): Promise<{ meta: FolderSearchCacheMeta; chunks: FolderSearchChunk[] } | null> {
  await chain   // what the page just wrote is read back, not a half-written entry
  const meta = await idbGet<FolderSearchCacheMeta>(metaKey(hash))
  if (!meta) return null
  const chunks: FolderSearchChunk[] = []
  for (let i = 0; i < meta.chunks; i++) {
    const chunk = await idbGet<FolderSearchChunk>(chunkKey(meta.id, i))
    if (!chunk) return null
    chunks.push(chunk)
  }
  // stored before the index stamp was: an indexed search's entry (its hits name where their snippets come from) has an unknown one
  if (meta.indexed === undefined) {
    const source = chunks.find((c) => c.snippetSource)?.snippetSource
    meta.indexed = source ? { folders: [...source.folders], stamp: '' } : null
  }
  // entries of an older shape have none of these
  meta.superseded ??= { paths: [], from: [] }
  meta.marker ??= null
  meta.donePrefix ??= 0
  meta.donePrefixPath ??= ''
  meta.filesFailed ??= false
  meta.focused ??= false
  meta.rev ??= 0
  return { meta, chunks }
}

/** The tab's stored search, whole: the meta and every chunk it counts, in order. Null when it has none (or lost a chunk). */
export async function loadFolderSearchCache(tabId: string): Promise<{ meta: FolderSearchCacheMeta; chunks: FolderSearchChunk[] } | null> {
  await chain
  const hash = await idbGet<string>(tabKey(tabId))
  const entry = hash ? await readEntry(hash) : null
  if (!entry) return null
  active.set(tabId, entry.meta)
  touch(entry.meta.key)
  return entry
}

/** A stored search of exactly this query and options (any tab's, an earlier session's), now the tab's. Null when there is none. */
export async function loadFolderSearchCacheFor(tabId: string, key: string): Promise<{ meta: FolderSearchCacheMeta; chunks: FolderSearchChunk[] } | null> {
  const entry = await readEntry(hashOf(key))
  if (!entry || entry.meta.key !== key) return null
  active.set(tabId, entry.meta)
  pointTab(tabId, hashOf(key))
  touch(key)
  return entry
}

/** The tab closed (or searched something else and cleared): it no longer shows a search. The search itself stays for its next use. */
export function removeFolderSearchCache(tabId: string): void {
  active.delete(tabId)
  pointTab(tabId, null)
}

/** The tab shows a search another tab ran (it got every chunk as they streamed): it takes over the stored entry's state, without reading the chunks. */
export async function adoptFolderSearchCache(tabId: string, key: string): Promise<FolderSearchCacheMeta | null> {
  await chain
  const meta = await idbGet<FolderSearchCacheMeta>(metaKey(hashOf(key)))
  if (!meta || meta.key !== key) return null
  meta.indexed ??= null
  meta.superseded ??= { paths: [], from: [] }
  meta.marker ??= null
  meta.donePrefix ??= 0
  meta.donePrefixPath ??= ''
  meta.filesFailed ??= false
  meta.focused ??= false
  meta.rev ??= 0
  active.set(tabId, meta)
  pointTab(tabId, hashOf(key))
  touch(key)
  return meta
}

/** The files that have hits, as of now: kept with the entry when its search is finished or brought up to date. */
export function saveFolderSearchFiles(tabId: string, paths: string[]): void {
  const meta = active.get(tabId)
  if (!meta) return
  const id = meta.id
  enqueue(() => idbSet(filesKey(id), paths))
}

/** A stored search another query can start from, with the files that had its hits. */
export interface FolderFocusSource {
  meta: FolderSearchCacheMeta
  files: string[]
}

/**
 * The stored search to start a stricter query from: a FINISHED one (with the moment its files were read, so what changed since can be
 * found) that `isBroader` accepts, and of those the one with the fewest files - the smallest set to read.
 */
export async function findFolderFocusSource(isBroader: (search: FolderSearchDescription) => boolean): Promise<FolderFocusSource | null> {
  await chain
  let best: FolderFocusSource | null = null
  for (const hash of (await idbGet<string[]>(LRU_KEY)) ?? []) {
    const meta = await idbGet<FolderSearchCacheMeta>(metaKey(hash))
    // (not one an index took part in: a restored tab moves its moment of reading for the folders without an index alone)
    if (!meta || !meta.complete || !meta.marker || meta.indexed || meta.filesFailed || !isBroader(meta.search)) continue
    const files = await idbGet<string[]>(filesKey(meta.id))
    if (!files) continue
    // another tab brought the entry up to date between the two reads: its list and its moment of reading no longer belong together
    const again = await idbGet<FolderSearchCacheMeta>(metaKey(hash))
    if (!again || again.rev !== meta.rev) continue
    if (!best || files.length < best.files.length) best = { meta, files }
  }
  return best
}
