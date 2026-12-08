import { computed, ref, watch, type Ref } from 'vue'
import { useTimeoutFn } from '@vueuse/core'
import type { FolderIndexState } from '@/webview-host/bridge'
import type { IndexingState } from '@/features/full-text-search/useFullTextSearchIndexingStatus'

/**
 * The folder indexes' build as the library search's progress bar (FullTextSearchIndexingOverlay): one bar for all of
 * `indexes`, with what is being done and done/total. Two stages, one after the other:
 * - building: the files are listed and checked (filesChecked of filesToCheck; -1 = still listing: the bar shimmers);
 * - reading text: the PDFs pdf.js still has to read. The service reports only how many wait, so the total is the most seen
 *   waiting since the stage began.
 * Shown while either runs, and 1.5 s after (as the library bar), so the end is seen.
 */
export function useFolderIndexProgress(indexes: Ref<readonly FolderIndexState[]>) {
  const building = computed(() => indexes.value.filter((s) => s.lastPassUtcMs === 0 && !s.error && s.phase !== 'failed'))
  const listing = computed(() => building.value.some((s) => s.filesToCheck < 0))
  const waiting = computed(() => indexes.value.reduce((n, s) => n + (s.pdfsWaitingForText || 0), 0))

  // the text stage's total: the most waiting seen since it began; reset when nothing waits
  const textTotal = ref(0)
  watch(waiting, (n) => { textTotal.value = n === 0 ? 0 : Math.max(textTotal.value, n) }, { immediate: true })

  const stage = computed<'listing' | 'building' | 'text' | null>(() =>
    listing.value ? 'listing' : building.value.length ? 'building' : waiting.value ? 'text' : null)

  const done = computed(() => stage.value === 'building'
    ? building.value.reduce((n, s) => n + s.filesChecked, 0)
    : textTotal.value - waiting.value)
  const total = computed(() => stage.value === 'building'
    ? building.value.reduce((n, s) => n + Math.max(0, s.filesToCheck), 0)
    : textTotal.value)

  const state = computed<IndexingState>(() => ({
    isReady: stage.value !== 'listing' && stage.value !== 'building',
    isIndexing: stage.value !== null,
    percentage: stage.value === null ? 100 : total.value > 0 ? Math.min(100, (done.value / total.value) * 100) : 0,
    processedChunks: 0,
    totalChunks: 0,
    dbNotFound: false,
    buildFailed: false,
    isMerging: stage.value === 'listing',   // no total yet: the bar shimmers
    mergePassesDone: 0,
    mergePassesExpected: 0,
    bookOrder: 'catalogOrder',
  }))

  /** done/total of the stage, "" while listing. */
  const count = computed(() => stage.value === 'listing' || stage.value === null || total.value === 0
    ? '' : `${done.value.toLocaleString()}/${total.value.toLocaleString()}`)

  const shown = ref(false)
  const hide = useTimeoutFn(() => { shown.value = false }, 1500, { immediate: false })
  watch(stage, (s) => {
    if (s) { hide.stop(); shown.value = true } else if (shown.value) hide.start()
  }, { immediate: true })

  return { shown, stage, state, count }
}
