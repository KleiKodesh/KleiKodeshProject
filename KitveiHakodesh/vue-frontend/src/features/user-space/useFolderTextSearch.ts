import { onScopeDispose, ref, shallowRef } from 'vue'
import { folderTextSearchCancel, folderTextSearchPoll, folderTextSearchStart, type FolderTextSearchScope } from '@/webview-host/bridge'
import { logError, logged } from '@/utils/errorLog'
import { scopeCoveredBy } from './folderSearchScope'
import { FolderSearchResults, chunkFromWire } from './folderSearchResults'
import {
  appendFolderSearchChunk, beginFolderSearchCache, completeFolderSearchCache, loadFolderSearchCache,
  removeFolderSearchCache, resumeFolderSearchCache, type FolderSearchDescription,
} from './folderSearchCacheStore'

/**
 * How often the page asks for the hits found so far. Also the flush cadence, as on the library
 * search (useFullTextSearch FLUSH_INTERVAL_MS): one poll appends everything found since the last.
 */
const POLL_MS = 150

/** What the service searches for: the query with the options panel's choices written onto its words (applyWordOptions), and the
 *  distance / order a multi-word query is matched under. The shown query stays as typed. */
export interface FolderWordSearch {
  query: string
  maxWordDistance: number
  requireOrdered: boolean
}

/**
 * Full-text search of computer folders without an index (Core UserSpaceFolderTextSearch): the service
 * searches the files in the background; this polls for the hits found so far.
 *
 * The library search's model: the hits arrive as PACKED CHUNKS (numbers + one block of UTF-8 text each) and are held,
 * and cached in IndexedDB as they stream (folderSearchCacheStore), exactly as they came; only the chunks the rows on
 * screen touch are decoded (folderSearchResults.ts). The service forgets a hit once the page has it. `version` is what
 * the list reacts to when hits are added in place, `generation` a rebuilt result list (a new search, a restore).
 * A new search or `cancel` stops the running one.
 *
 * A widened filter's search (`extend`: only the newly added files, the scopes already searched left out) adds its hits
 * after the ones held, never re-reading them.
 */
export function useFolderTextSearch(tabId: string) {
  const results = new FolderSearchResults()
  /** Bumped when `results` grows or its scope changes; `generation` when it is rebuilt (new search, clear, restore). */
  const version = ref(0)
  const generation = ref(0)
  const running = ref(false)
  const filesSearched = ref(0)
  const filesTotal = ref(-1)
  const filesFailed = ref(0)
  const error = ref<string | null>(null)
  /** The query of the shown results. */
  const query = ref('')
  /** The results were restored from the cache and their search had not finished: they may be incomplete. */
  const interrupted = ref(false)
  /** Results restored from the cache (the page shows them whole until the filter is touched). */
  const restored = ref(false)

  let searchId: string | null = null
  /** The running search's token: a newer run, a reset or a clear makes the older one stop. */
  let runToken = 0
  /** Scopes this query has read in full (a cut-short one is not: its files are read again). */
  const searched: FolderTextSearchScope[] = []
  /** The last search ran to its end. */
  let lastComplete = true
  /** This search's word options (the options panel's, already written onto `query`); the distance and order apply to a multi-word query. */
  let wordSearch: FolderWordSearch | null = null

  /** The shared array of results is held outside Vue's reactivity; this shallow ref only announces changes. */
  const resultsRef = shallowRef(results)

  function reset() {
    runToken++
    results.clear()
    generation.value++
    version.value++
    filesSearched.value = 0
    filesTotal.value = -1
    filesFailed.value = 0
    error.value = null
    interrupted.value = false
    restored.value = false
    lastComplete = true
  }

  function description(folders: string[], skipped: string[]): FolderSearchDescription {
    return {
      typed: query.value,
      sent: wordSearch?.query ?? query.value,
      maxWordDistance: wordSearch?.maxWordDistance ?? 10,
      requireOrdered: wordSearch?.requireOrdered ?? false,
      folders: [...folders],
      skipped: [...skipped],
      searched: searched.map((s) => ({ folders: [...s.folders], skipped: [...s.skipped] })),
    }
  }

  /** What the shown results were searched with: the query as sent (the options written onto its words), distance and order. Null before a search. */
  function searchedWith(): FolderWordSearch | null {
    const text = wordSearch?.query ?? query.value
    return text ? { query: text, maxWordDistance: wordSearch?.maxWordDistance ?? 10, requireOrdered: wordSearch?.requireOrdered ?? false } : null
  }

  async function start(text: string, folders: string[], skipped: string[], options?: FolderWordSearch) {
    // the token moves BEFORE the await: a poll loop waking during cancel() must already see it is stale
    runToken++
    await cancel()
    reset()
    searched.length = 0
    query.value = text.trim()
    wordSearch = options ?? null
    await beginFolderSearchCache(tabId, description(folders, skipped))
    await run(folders, skipped)
  }

  /** The same query over a widened scope: only files outside the scopes already searched; results kept. */
  async function extend(folders: string[], skipped: string[]) {
    if (!query.value) return
    runToken++
    await cancel()
    // a cut-short earlier search would be read again in full and its hits found twice: a fresh search of the wider scope instead
    if (!lastComplete || restored.value) {
      const options = wordSearch ?? undefined
      await start(query.value, folders, skipped, options)
      return
    }
    filesSearched.value = 0
    filesTotal.value = -1
    error.value = null
    if (!(await resumeFolderSearchCache(tabId, description(folders, skipped)))) await beginFolderSearchCache(tabId, description(folders, skipped))
    await run(folders, skipped)
  }

  async function run(folders: string[], skipped: string[]) {
    const mine = ++runToken
    if (!query.value || !folders.length) return
    const already = searched.slice()
    running.value = true
    lastComplete = false
    try {
      const id = await folderTextSearchStart(wordSearch?.query ?? query.value, folders, skipped, false, already, wordSearch?.maxWordDistance, wordSearch?.requireOrdered ?? false)
      if (mine !== runToken) {
        void folderTextSearchCancel(id)
        return
      }
      searchId = id
      /** The file the next poll asks from: the service holds the files from here on, and forgets the ones before. */
      let nextFile = 0
      for (;;) {
        // Files the service could not read: counted here; their full errors arrive with the replies
        // (Core HandledErrorLog) and the page prints them.
        const progress = await folderTextSearchPoll(id, nextFile)
        if (mine !== runToken) return
        nextFile = progress.nextFile
        if (progress.chunks.length) {
          for (const wire of progress.chunks) {
            const chunk = chunkFromWire(wire)
            results.append(chunk)
            appendFolderSearchChunk(tabId, chunk)
          }
          version.value++
        }
        filesSearched.value = progress.filesSearched
        filesTotal.value = progress.filesTotal
        filesFailed.value = progress.filesFailed
        if (progress.done) {
          // an unknown id (cancelled / forgotten) reports done without having read the scope: not searched
          if (progress.found !== false) {
            searched.push({ folders: [...folders], skipped: [...skipped] })
            lastComplete = true
            completeFolderSearchCache(tabId, searched.map((s) => ({ folders: [...s.folders], skipped: [...s.skipped] })))
          }
          break
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
        if (mine !== runToken) return
      }
    } catch (e) {
      logError('folder search', e)
      if (mine === runToken) error.value = e instanceof Error ? e.message : String(e)
    } finally {
      if (mine === runToken) {
        running.value = false
        searchId = null
      }
    }
  }

  async function cancel() {
    running.value = false
    const id = searchId
    searchId = null
    if (id) await folderTextSearchCancel(id).catch(logged('folder search: cancel'))
  }

  /** Every file of this scope was already read for the current query (nothing to add). */
  function covers(folders: string[], skipped: string[]): boolean {
    return restored.value ? false : scopeCoveredBy({ folders, skipped }, searched)
  }

  function clear() {
    void cancel()
    reset()
    removeFolderSearchCache(tabId)
  }

  /**
   * The tab's cached results (a tab switched back to, a reload, a restart): shown at once, finished or not. Resolves to what the
   * search was (to fill the field and the options), or null when the tab has none.
   */
  async function restore(): Promise<FolderSearchDescription | null> {
    const cached = await loadFolderSearchCache(tabId)
    if (!cached) return null
    reset()
    for (const chunk of cached.chunks) results.append(chunk)
    const search = cached.meta.search
    query.value = search.typed
    wordSearch = { query: search.sent, maxWordDistance: search.maxWordDistance, requireOrdered: search.requireOrdered }
    searched.length = 0
    searched.push(...search.searched)
    lastComplete = cached.meta.complete
    interrupted.value = !cached.meta.complete
    restored.value = true
    generation.value++
    version.value++
    return search
  }

  /** The filter changed: the hits shown are those of the files inside it (null = all). The page calls this; the list reads `results`. */
  function setScope(inScope: ((path: string) => boolean) | null) {
    results.setScope(inScope)
    // the rows are another set of hits: the list is rebuilt (selection, highlight and scroller start over)
    generation.value++
    version.value++
  }

  onScopeDispose(() => { void cancel() })

  return {
    results: resultsRef, version, generation, running, filesSearched, filesTotal, filesFailed, error, query, interrupted, restored,
    searchedWith, start, extend, covers, cancel, clear, restore, setScope,
  }
}
