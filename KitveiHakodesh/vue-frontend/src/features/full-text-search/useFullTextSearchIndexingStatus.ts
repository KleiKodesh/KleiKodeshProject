import { ref, computed, onMounted } from 'vue'
import { serviceStream } from '@/webview-host/serviceClient'
import { reportSearchIndexStatus, type SearchIndexStatus } from '@/composables/useSearchIndexStatus'

export interface IndexingState {
  isReady: boolean
  isIndexing: boolean
  /** The searchable index is being changed (a library update, by this program or Otzaria): each commit is another
   *  index for held results. */
  isUpdating?: boolean
  percentage: number
  processedChunks: number
  totalChunks: number
  dbNotFound: boolean
  /** The build stopped on an error — the index will not become ready on its own. */
  buildFailed: boolean
  isMerging: boolean
  mergePassesDone: number
  mergePassesExpected: number
  /** What the index is doing now (fullTextSearch.indexStage.*); '' = nothing. */
  stage?: string
  /** Time left of the stage, renewed with every status; null = not known (yet). */
  etaSeconds?: number | null
  /** buildFailed, and why a rebuild does not help: the index folder cannot be reached, or another program keeps
   *  rebuilding it from another library. */
  failure?: 'folderUnreachable' | 'sharedFolder' | null
  /** The order the index stores its books in - the order results stream in. */
  bookOrder: IndexBookOrder
}

/** An order the index can be built in (Core SeforimDbFtsBookOrder). Relevance never is. */
export type IndexBookOrder = 'catalogOrder' | 'bookName' | 'authorName' | 'chronological'

const IDLE: IndexingState = {
  isReady: false,
  isIndexing: false,
  percentage: 0,
  processedChunks: 0,
  totalChunks: 0,
  dbNotFound: false,
  buildFailed: false,
  isMerging: false,
  mergePassesDone: 0,
  mergePassesExpected: 0,
  bookOrder: 'catalogOrder',
}

/** One frame of the `ftsIndexProgressStream` op (Core FtsIndexStatus, camelCased). */
interface IndexStatusFrame {
  isReady: boolean
  isIndexing: boolean
  isUpdating?: boolean
  percentage: number
  processedChunks: number
  totalChunks: number
  dbMissing: boolean
  failed?: boolean
  indexFolderUnreachable?: boolean
  isMovingIndex?: boolean
  isMerging: boolean
  mergePassesDone: number
  mergePassesExpected: number
  stage?: string
  etaSeconds?: number | null
  sharedWithOtherLibrary?: boolean
  bookOrder?: IndexBookOrder
}

function fullTextSearchIndexStatusOf(frame: IndexStatusFrame): SearchIndexStatus {
  if (frame.dbMissing) return { kind: 'unavailable', reason: 'dbMissing' }
  if (frame.isMovingIndex) return { kind: 'building', progressPercent: null }
  if (frame.indexFolderUnreachable) return { kind: 'unavailable', reason: 'folderUnreachable' }
  if (frame.failed) return { kind: 'unavailable', reason: 'buildFailed' }
  if (frame.isIndexing && !frame.isReady) return { kind: 'building', progressPercent: frame.percentage ?? null }
  return { kind: 'ready' }
}

/**
 * Live FTS index build state, ONE app-wide subscription. The KitveiHakodesh service PUSHES
 * a status frame on every build-progress change over one open stream
 * (`ftsIndexProgressStream`) — no polling. The stream ends on its own when the build reaches
 * a terminal state (ready, failed, or no DB). If it drops early (the service restarting after
 * a database-path change), it is reopened once the service is back. Same path in dev and in
 * the hosted app.
 *
 * App-wide so a failed build reaches the shared index status (and its toast) even when the
 * full-text-search page is not open. `watchFullTextSearchIndexStatus` is idempotent: the app
 * shell calls it once at startup and the page calls it on mount, which reopens a stream that
 * already ended (a rebuild started later from Settings) without ever running two.
 */
const sharedIndexingState = ref<IndexingState>({ ...IDLE })
let isWatching = false
/** The last status of the stream open now; null while none is open or it has said nothing yet. */
let current: IndexingState | null = null
/** Who waits for a status (whenFullTextSearchIndex): asked at every frame. */
const waiting = new Set<() => void>()

/** Whether a search can read the index (it may still be built or updated under it). */
export const isIndexSearchable = (s: IndexingState) => s.isReady && !s.dbNotFound

/** Whether the index can be read and nothing is changing it: no build and no update of it runs. */
export const isIndexSettled = (s: IndexingState) => isIndexSearchable(s) && !s.isIndexing && !s.isUpdating

/** Nothing more will be pushed until a new build starts. */
const hasEnded = (s: IndexingState) => s.dbNotFound || s.buildFailed || isIndexSettled(s)

/** How long until the service is asked again: after a status that ended without what is waited for. */
export const INDEX_ASK_AGAIN_MS = 3000

/**
 * True once the index's status is `reached`, as the service says it from now on (the shared stream, reopened when it
 * had ended). The held state alone cannot answer: it is the default before the first frame, and out of date once the
 * stream has ended. No database or a failed build does not end the wait - the index may be reset or built later -
 * but `unavailable` is told. False once nobody waits any more (`wanted`, asked at every status).
 */
export function whenFullTextSearchIndex(reached: (s: IndexingState) => boolean, wanted: () => boolean,
                                        unavailable?: () => void): Promise<boolean> {
  return new Promise((resolve) => {
    const check = () => {
      if (wanted() && !(current && reached(current))) {
        if (current && !isIndexSearchable(current) && hasEnded(current)) unavailable?.()
        return
      }
      waiting.delete(check)
      resolve(wanted())
    }
    waiting.add(check)
    watchFullTextSearchIndexStatus()
    check()
  })
}

export function watchFullTextSearchIndexStatus(): void {
  if (isWatching) return
  isWatching = true
  const consume = async () => {
    for (;;) {
      try {
        const stream = serviceStream<IndexStatusFrame>('ftsIndexProgressStream', {})
        for await (const s of stream) {
          reportSearchIndexStatus('fullTextSearch', fullTextSearchIndexStatusOf(s))
          sharedIndexingState.value = {
            isReady: s.isReady,
            isIndexing: s.isIndexing,
            isUpdating: s.isUpdating ?? false,
            percentage: s.percentage ?? 0,
            processedChunks: s.processedChunks ?? 0,
            totalChunks: s.totalChunks ?? 0,
            dbNotFound: s.dbMissing ?? false,
            buildFailed: s.failed ?? false,
            isMerging: s.isMerging ?? false,
            mergePassesDone: s.mergePassesDone ?? 0,
            mergePassesExpected: s.mergePassesExpected ?? 0,
            stage: s.stage ?? '',
            etaSeconds: s.etaSeconds ?? null,
            failure: s.indexFolderUnreachable ? 'folderUnreachable' : s.sharedWithOtherLibrary ? 'sharedFolder' : null,
            bookOrder: s.bookOrder ?? 'catalogOrder',
          }
          current = sharedIndexingState.value
          for (const check of [...waiting]) check()
        }
        if (current && hasEnded(current)) return
      } catch {
        /* service restarting — fall through to the reconnect delay */
      }
      current = null
      // Stream dropped before a terminal state (service restart) — reconnect.
      await new Promise((r) => setTimeout(r, 1500))
    }
  }
  void consume().finally(() => {
    isWatching = false
    current = null
    // Ended without what someone waits for: a failed build, or a change since the last frame.
    if (waiting.size) setTimeout(watchFullTextSearchIndexStatus, INDEX_ASK_AGAIN_MS)
  })
}

/** The order results stream in (the index's book order), app-wide. */
export const indexBookOrder = computed<IndexBookOrder>(() => sharedIndexingState.value.bookOrder)

export function useFullTextSearchIndexingStatus() {
  onMounted(watchFullTextSearchIndexStatus)
  return { state: sharedIndexingState }
}
