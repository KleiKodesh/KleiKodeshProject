/**
 * Local file search composable.
 *
 * Flow:
 * The user types a query → debounce fires → fileSystemSearch() is called for the first window of rows
 * (the full count comes with it); further windows load as the list draws their rows (loadRow).
 * C# (or the Vite dev middleware) starts the DocumentLocator service on demand,
 * waits until the index is ready, then executes the search. The whole thing is
 * one blocking call from Vue's perspective — Vue's loading animation covers the
 * wait. If the service fails to start or the index errors, { error } is returned
 * and shown as an error banner. No page-load handshake, no push events.
 *
 * Index building:
 * That single call also covers the FIRST-EVER search, which waits for a full crawl of
 * the disk and can take minutes. A spinner that says "searching" for that long reads as
 * a hang, so while a search is outstanding we poll localFileIndexStatus() and flip
 * `indexBuilding` on — the page then says the index is being built. It is a poll rather
 * than a push because the wait is the only time anyone cares, and polling needs no event
 * plumbing on either host.
 */

import { t } from '@/i18n'
import { ref, shallowRef, watch, computed, onUnmounted } from 'vue'
import { refDebounced } from '@vueuse/core'
import { fileSystemSearch, fileSystemSearchWarmup, localFileIndexStatus, type FileSystemSearchHit } from '@/webview-host/bridge'
import { reportLocalFileIndexState, reportLocalFileSearchFailure, reportSearchIndexStatus } from '@/composables/useSearchIndexStatus'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { normalizeAddinQuery } from './otzariaAddins'

export interface LocalFileSearchResult {
  fileName: string
  path: string
  fullPath: string
  modifiedDate: number
  /** Non-empty only for Otzaria addin entry-point files. Value is "תוסף אוצריא: {name}". */
  addinName: string
  /** Hebrew name to show instead of the file name (Torat Emet books); "" = the file name. */
  displayName: string
  displayFolder: string
}

export type LocalFileSearchSortOrder = 'relevance' | 'fileName' | 'fullPath' | 'date' | 'fileType'

const DEBOUNCE_MS = 0

/**
 * Rows per request. Every match is counted and listed (a cap hid whole folders behind others), but only
 * the rows the windowed list draws are fetched: the first window with the search, the rest as they scroll in.
 */
const WINDOW_ROWS = 200
const LOADING_ANIMATION_DELAY_MS = 200

/**
 * How often to re-ask whether the index is still being built, while a search waits.
 * Slow on purpose: a build runs for minutes, so this only has to be fast enough to
 * swap the label early and to notice when the build finishes.
 */
const INDEX_STATUS_POLL_MS = 1000

export function useLocalFileSearch(
  searchQuery: ReturnType<typeof ref<string>>,
  sortOrder: ReturnType<typeof ref<LocalFileSearchSortOrder>>,
  /** Only files with these extensions; undefined = all. */
  types?: () => string[] | undefined,
  /** Only files under this folder; undefined = all. */
  folder?: () => string | undefined,
) {
  // Shallow: up to every file on the disk as row slots; filled windows bump rowsVersion.
  const rawResults = shallowRef<(LocalFileSearchResult | undefined)[]>([])
  const searching = ref(false)
  const showLoadingAnimation = ref(false)
  const totalCount = ref(0)
  const errorMessage = ref<string | null>(null)
  const indexBuilding = ref(false)

  let loadingAnimationTimer: ReturnType<typeof setTimeout> | null = null
  let indexStatusTimer: ReturnType<typeof setInterval> | null = null

  function startLoadingAnimationTimer() {
    cancelLoadingAnimationTimer()
    loadingAnimationTimer = setTimeout(() => {
      showLoadingAnimation.value = true
    }, LOADING_ANIMATION_DELAY_MS)
  }

  function cancelLoadingAnimationTimer() {
    if (loadingAnimationTimer !== null) {
      clearTimeout(loadingAnimationTimer)
      loadingAnimationTimer = null
    }
    showLoadingAnimation.value = false
  }

  /**
   * Ask once immediately, then keep asking, whether the index is still being built.
   * Only runs while a search is outstanding: the answer is only interesting to explain
   * a wait, and asking when nobody is waiting would be pointless traffic.
   */
  function startIndexStatusPolling(pollGeneration: number) {
    stopIndexStatusPolling()

    const poll = async () => {
      const status = await localFileIndexStatus()
      // Discard the answer unless the search that asked is still the current one.
      // `searching` alone is not enough: clearInterval cannot recall a request already in
      // flight, so a slow poll from a superseded search can land during a later, faster
      // one and label a warm search as "building the index".
      if (pollGeneration !== generation || !searching.value) return
      indexBuilding.value = status.isBuilding
      reportLocalFileIndexState(status)
    }

    void poll()
    indexStatusTimer = setInterval(() => void poll(), INDEX_STATUS_POLL_MS)
  }

  function stopIndexStatusPolling() {
    if (indexStatusTimer !== null) {
      clearInterval(indexStatusTimer)
      indexStatusTimer = null
    }
    indexBuilding.value = false
  }

  onUnmounted(() => {
    cancelLoadingAnimationTimer()
    stopIndexStatusPolling()
  })

  // Warm up the service every time the user navigates to this page — fire-and-forget.
  const paneNavigation = usePaneNavigation()
  watch(
    () => paneNavigation.activeTab.route,
    (route) => {
      if (route === '/file-search') fileSystemSearchWarmup()
    },
    { immediate: true },
  )

  const debouncedQuery = refDebounced(searchQuery, DEBOUNCE_MS)
  let generation = 0
  // The query and sort of the shown list, for its further windows.
  let shownQuery = ''
  let shownSort: LocalFileSearchSortOrder = 'relevance'
  let shownTypes: string[] | undefined
  let shownFolder: string | undefined
  /** Bumps when a window fills rows of the same list (the array stays the same object). */
  const rowsVersion = ref(0)
  const loadingWindows = new Set<number>()
  const windowFailures = new Map<number, number>()

  function toResult(item: FileSystemSearchHit): LocalFileSearchResult {
    return {
      fileName: item.fileName,
      path: item.path,
      fullPath: item.path ? `${item.path}\\${item.fileName}` : item.fileName,
      modifiedDate: item.modifiedDate ?? 0,
      addinName: item.addinName ?? '',
      displayName: item.displayName ?? '',
      displayFolder: item.displayFolder ?? '',
    }
  }

  /** A list of `total` rows holding the first window; the rest load as they are drawn (loadRow). */
  function show(total: number, first: FileSystemSearchHit[]) {
    const items: (LocalFileSearchResult | undefined)[] = new Array(Math.max(total, first.length))
    first.forEach((item, i) => { items[i] = toResult(item) })
    loadingWindows.clear()
    windowFailures.clear()
    totalCount.value = total
    rawResults.value = items
  }

  /** The row at `index` is drawn but not loaded: fetch its window (once). */
  function loadRow(index: number) {
    const start = Math.floor(index / WINDOW_ROWS) * WINDOW_ROWS
    if (loadingWindows.has(start)) return
    loadingWindows.add(start)
    const thisGeneration = generation
    const items = rawResults.value
    void fileSystemSearch(shownQuery, WINDOW_ROWS, start, shownSort, shownTypes, shownFolder).then((response) => {
      if (thisGeneration !== generation || items !== rawResults.value) return
      if (response.error) {
        // Visible, and the window may be asked again when the row is drawn next.
        console.error('[local-file-search] window load failed:', response.error)
        // Asked again when its rows draw next (the bump redraws them): twice more at most.
        const failed = (windowFailures.get(start) ?? 0) + 1
        windowFailures.set(start, failed)
        if (failed <= 2) {
          loadingWindows.delete(start)
          rowsVersion.value++
        }
        return
      }
      if (response.total !== undefined && response.total !== items.length) {
        // The index changed since the first window (live updates while indexing): take the new count
        // in place, so the list neither resets nor jumps and no row stays blank past the end.
        items.length = response.total
        totalCount.value = response.total
      }
      ;(response.results ?? []).forEach((item, i) => { items[start + i] = toResult(item) })
      rowsVersion.value++
    })
  }

  async function runSearch(rawQuery: string) {
    const thisGeneration = ++generation
    errorMessage.value = null

    const trimmed = (rawQuery ?? '').trim()
    if (!trimmed) {
      show(0, [])
      searching.value = false
      stopIndexStatusPolling()
      return
    }

    const normalizedQuery = normalizeAddinQuery(trimmed)

    searching.value = true
    startLoadingAnimationTimer()
    startIndexStatusPolling(thisGeneration)

    const sort = sortOrder.value ?? 'relevance'
    const onlyTypes = types?.()
    const inFolder = folder?.()
    try {
      const response = await fileSystemSearch(normalizedQuery, WINDOW_ROWS, 0, sort, onlyTypes, inFolder)
      if (thisGeneration !== generation) return

      if (response.error) {
        void reportLocalFileSearchFailure()
        errorMessage.value = response.error
        show(0, [])
        return
      }

      reportSearchIndexStatus('localFiles', { kind: 'ready' })
      shownQuery = normalizedQuery
      shownSort = sort
      shownTypes = onlyTypes
      shownFolder = inFolder
      show(response.total ?? 0, response.results ?? [])
    } catch (error) {
      if (thisGeneration !== generation) return
      void reportLocalFileSearchFailure()
      errorMessage.value = error instanceof Error ? error.message : t('localFileSearch.searchError')
      show(0, [])
    } finally {
      if (thisGeneration === generation) {
        searching.value = false
        cancelLoadingAnimationTimer()
        stopIndexStatusPolling()
      }
    }
  }

  watch(debouncedQuery, (rawQuery) => runSearch(rawQuery ?? ''), { immediate: true })
  // The service orders the rows (the page holds only the windows it drew): a new order is a new search.
  watch([sortOrder, () => types?.(), () => folder?.()], () => runSearch(debouncedQuery.value ?? ''))

  /** Every match's row, `undefined` until its window loads (loadRow). */
  const results = computed<(LocalFileSearchResult | undefined)[]>(() => rawResults.value)

  return {
    results,
    rowsVersion,
    loadRow,
    searching,
    showLoadingAnimation,
    indexBuilding,
    totalCount,
    errorMessage,
  }
}
