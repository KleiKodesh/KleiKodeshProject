import { onScopeDispose, ref, shallowRef } from 'vue'
import { folderTextSearchCancel, folderTextSearchPoll, folderTextSearchStart, type FolderTextSearchFile, type FolderTextSearchScope } from '@/webview-host/bridge'
import { logError, logged } from '@/utils/errorLog'
import { scopeCoveredBy } from './folderSearchScope'

/**
 * How often the page asks for the files found so far. Also the flush cadence, as on the library
 * search (useFullTextSearch FLUSH_INTERVAL_MS): one poll appends everything found since the last.
 */
const POLL_MS = 150

/**
 * Full-text search of computer folders without an index (Core UserSpaceFolderTextSearch): the service
 * searches the files in the background; this polls for the files found so far.
 *
 * No flooding (the library search's model): `files` is ONE array grown in place for the whole search and
 * `version` is what the list reacts to, so a poll costs O(new files), never a copy of everything; the list
 * is windowed, so only the rows on screen are drawn. A new search or `cancel` stops the running one.
 *
 * Files are kept in `order` (the filter tree's order), each found file inserted in its place, so a widened
 * filter's search (`extend`: only the newly added files, the scopes already searched left out) adds its files
 * among the ones shown, never re-reading them.
 */
export function useFolderTextSearch() {
  const files = shallowRef<FolderTextSearchFile[]>([])
  /** Bumped when `files` grows; a new array (new search) is a new `generation`. */
  const version = ref(0)
  const generation = ref(0)
  const running = ref(false)
  const filesSearched = ref(0)
  const filesTotal = ref(-1)
  const filesFailed = ref(0)
  const error = ref<string | null>(null)
  /** The query of the shown results (the expander reads more hits for it). */
  const query = ref('')

  let searchId: string | null = null
  /** The running search's token: a newer run, a reset or a clear makes the older one stop. */
  let runToken = 0
  /** Scopes this query has read in full (a cut-short one is not: its files are read again, kept once). */
  const searched: FolderTextSearchScope[] = []
  const shownPaths = new Set<string>()
  let order: (a: string, b: string) => number = () => 0

  function insert(found: FolderTextSearchFile[]) {
    const list = files.value
    for (const file of found) {
      if (shownPaths.has(file.path)) continue
      shownPaths.add(file.path)
      let lo = 0
      let hi = list.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (order(list[mid]!.path, file.path) <= 0) lo = mid + 1
        else hi = mid
      }
      list.splice(lo, 0, file)
    }
  }

  function reset() {
    runToken++
    shownPaths.clear()
    files.value = []
    generation.value++
    version.value++
    filesSearched.value = 0
    filesTotal.value = -1
    filesFailed.value = 0
    error.value = null
  }

  /** A new search. `compare` orders the files (the page's tree order). */
  async function start(text: string, folders: string[], skipped: string[], compare: (a: string, b: string) => number) {
    await cancel()
    reset()
    searched.length = 0
    order = compare
    query.value = text.trim()
    await run(folders, skipped)
  }

  /** The same query over a widened scope: only files outside the scopes already searched; results kept. */
  async function extend(folders: string[], skipped: string[]) {
    if (!query.value) return
    await cancel()
    filesSearched.value = 0
    filesTotal.value = -1
    error.value = null
    await run(folders, skipped)
  }

  async function run(folders: string[], skipped: string[]) {
    const mine = ++runToken
    if (!query.value || !folders.length) return
    const already = searched.slice()
    running.value = true
    let received = 0
    try {
      const id = await folderTextSearchStart(query.value, folders, skipped, false, already)
      if (mine !== runToken) {
        void folderTextSearchCancel(id)
        return
      }
      searchId = id
      for (;;) {
        // Files the service could not read: counted here; their full errors arrive with the replies
        // (Core HandledErrorLog) and the page prints them.
        const progress = await folderTextSearchPoll(id, received)
        if (mine !== runToken) return
        if (progress.files.length) {
          received += progress.files.length
          insert(progress.files)
          version.value++
        }
        filesSearched.value = progress.filesSearched
        filesTotal.value = progress.filesTotal
        filesFailed.value = progress.filesFailed
        if (progress.done) {
          searched.push({ folders: [...folders], skipped: [...skipped] })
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
    return scopeCoveredBy({ folders, skipped }, searched)
  }

  function clear() {
    void cancel()
    reset()
  }

  onScopeDispose(() => void cancel())

  return { files, version, generation, running, filesSearched, filesTotal, filesFailed, error, query, start, extend, covers, cancel, clear }
}
