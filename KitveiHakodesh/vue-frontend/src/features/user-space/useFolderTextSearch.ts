import { onScopeDispose, ref, shallowRef } from 'vue'
import { folderTextSearchCancel, folderTextSearchPoll, folderTextSearchStart, type FolderTextSearchFile } from '@/webview-host/bridge'
import { logError, logged } from '@/utils/errorLog'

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

  function reset() {
    files.value = []
    generation.value++
    version.value++
    filesSearched.value = 0
    filesTotal.value = -1
    filesFailed.value = 0
    error.value = null
  }

  async function start(text: string, folders: string[], skipped: string[]) {
    await cancel()
    reset()
    const mine = generation.value
    query.value = text.trim()
    if (!query.value || !folders.length) return
    running.value = true
    try {
      const id = await folderTextSearchStart(query.value, folders, skipped)
      if (mine !== generation.value) {
        void folderTextSearchCancel(id)
        return
      }
      searchId = id
      for (;;) {
        // Files the service could not read: counted here; their full errors arrive with the replies
        // (Core HandledErrorLog) and the page prints them.
        const progress = await folderTextSearchPoll(id, files.value.length)
        if (mine !== generation.value) return
        if (progress.files.length) {
          files.value.push(...progress.files)
          version.value++
        }
        filesSearched.value = progress.filesSearched
        filesTotal.value = progress.filesTotal
        filesFailed.value = progress.filesFailed
        if (progress.done) break
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
        if (mine !== generation.value) return
      }
    } catch (e) {
      logError('folder search', e)
      if (mine === generation.value) error.value = e instanceof Error ? e.message : String(e)
    } finally {
      if (mine === generation.value) {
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

  function clear() {
    void cancel()
    reset()
  }

  onScopeDispose(() => void cancel())

  return { files, version, generation, running, filesSearched, filesTotal, filesFailed, error, query, start, cancel, clear }
}
