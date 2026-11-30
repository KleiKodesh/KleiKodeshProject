/**
 * Full-text search composable.
 *
 * ONE path, both runtimes: the KitveiHakodesh service PUSHES result frames continuously over
 * one connection (`ftsSearchStream`) until the search finishes. In dev that connection is the
 * service's loopback HTTP host; in the hosted app it is the C# relay in front of the service's
 * named pipe. Aborting the stream is the cancel signal, and the service itself supersedes the
 * previous search when a new one starts. Hits are NUMBERS ONLY (see FullTextSearchResult):
 * book id, a snippet descriptor, and ids into the search's matched-term
 * table, which streams once per search (`newTerms` per frame) and is resolved here
 * (matchedTermsOf, from the term id of each snippet mark). Titles, TOC paths and snippet
 * HTML are built per rendered row.
 */
import { t } from '@/i18n'
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { serviceStream } from '@/webview-host/serviceClient'
import { useSearchCacheStore } from '@/stores/searchCacheStore'
import type { SearchCacheEntry } from '@/stores/searchCacheStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { orderBooks } from '@/webview-host/seforimApi'
import { serviceCall } from '@/webview-host/serviceClient'
import { indexBookOrder, type IndexBookOrder } from './useFullTextSearchIndexingStatus'
import { seedSnippetTexts, setSnippetContextWords } from './fullTextSearchSnippets'
import type { FtsSnippetText } from '@/webview-host/seforimApi'
import { SNIPPET_MARK_STRIDE, matchedTermIdsOf } from './fullTextSearchTypes'
import { WORD_OPTIONS, applyWordOptions } from './queryWordSyntax'
import type { AllWords, PerWord, WordOption } from './queryWordSyntax'
import type { FullTextSearchResult, SearchFailReason, FullTextSearchSortOrder } from './fullTextSearchTypes'
import { sourceBookOf } from './noteIds'
import type { BookSelectionRule } from '@/webview-host/seforimApi'
import { logged } from '@/utils/errorLog'

// Flush cadence. A flush publishes the hits appended since the last one: the result
// array is ONE array grown in place for the whole stream, and `resultsVersion` is what
// consumers react to — so a flush costs O(batch), not O(n), and the cadence can stay
// constant however large the set grows. Results are never capped.
const FLUSH_INTERVAL_MS = 150

/** One frame of the `ftsSearchStream` op. */
interface SearchStreamChunk {
  ready: boolean
  results: FullTextSearchResult[]
  /** Matched-term strings first seen in this frame, in id order — appended to the
   *  search's term table, which the hits' mark term ids index into. */
  newTerms?: string[]
  /** First frame of a resumed search whose resume line could not be placed: the service
   *  runs it from the start, so the hits already held are dropped. */
  restarted?: boolean
  /** Matched rows the service could not decode in this frame (skipped, issue #13). */
  unreadableLineIds?: number[]
  /** Done frame: total unreadable rows and the first error (names the line). */
  unreadableRowCount?: number
  unreadableError?: string | null
  /** Snippet texts for the search's first hits, riding on the frame (not on the hits):
   *  seeded into the snippet cache so the first screen paints without a fetch. Later frames
   *  carry none. */
  snippetTexts?: FtsSnippetText[]
  done: boolean
  error?: string
  /** What the engine is doing right now (stable ASCII key). A frame of its own before the
   *  first results frame; folded onto results frames after it. */
  stage?: string
}

/** Short labels for the service's search stage keys. Unknown keys show nothing. */
export const SEARCH_STAGE_LABELS: Record<string, string> = {
  rewrite: t('fullTextSearch.stage.rewrite'),
  parse: t('fullTextSearch.stage.parse'),
  expand: t('fullTextSearch.stage.expand'),
  lookup: t('fullTextSearch.stage.lookup'),
  fetch: t('fullTextSearch.stage.fetch'),
  snippets: t('fullTextSearch.stage.snippets'),
  enrich: t('fullTextSearch.stage.enrich'),
}

/** `pinOwner` (workspace:tab) pins the entry this tab shows, so the cache budget never evicts it. */
/** The books a search runs in, inside the index (FTS5 looks only in them). */
export interface SearchScope {
  /** The filter's book selection rules; empty = the whole library. */
  rules: BookSelectionRule[]
  /** The search bar's '@' books, on top of the rules; null = no '@' filter. */
  atBookIds: number[] | null
}
export const WHOLE_LIBRARY: SearchScope = { rules: [], atBookIds: null }

/** A scope as a stable string: the cache key part and the "did it change" test. '' = everything. */
export function searchScopeKey(scope: SearchScope): string {
  const parts: string[] = []
  if (scope.rules.length) {
    parts.push('sel(' + scope.rules
      .map((r) => `${r.bookId != null ? `b${r.bookId}` : `c${r.categoryId}`}${r.checked ? '+' : '-'}`)
      .sort().join(',') + ')')
  }
  if (scope.atBookIds) {
    // The '@' books can be many: their count plus a hash of the sorted ids keeps the key short.
    const ids = [...scope.atBookIds].sort((a, b) => a - b)
    let hash = 0
    for (const id of ids) hash = (Math.imul(hash, 31) + id) | 0
    parts.push(`at(${ids.length}:${(hash >>> 0).toString(36)})`)
  }
  return parts.join('|')
}

/**
 * @param currentScope The page's filter as a search scope (resolved: it waits for '@' books
 * still being looked up). The search runs only inside it - FTS5 does it, in the index - so
 * results outside it never arrive. Absent = the whole library.
 */
export function useFullTextSearch(isIndexing?: () => boolean, pinOwner?: string, currentScope?: () => Promise<SearchScope>) {
  const cache = useSearchCacheStore()
  const settings = useSettingsStore()
  const { searchMaxWordDistance, searchRequireOrdered } = storeToRefs(settings)

  // Each option's persisted "all words" setting, keyed by option.
  const ALL_WORDS_SETTINGS = {
    wildcardPrefix: 'searchWildcardPrefix', wildcardSuffix: 'searchWildcardSuffix',
    grammarPrefix: 'searchGrammarPrefix', grammarSuffix: 'searchGrammarSuffix',
    fuzzy: 'searchFuzzy', ketiv: 'searchExpandKetiv',
    inflections: 'searchExpandInflections', synonyms: 'searchExpandSynonyms',
  } as const satisfies Record<WordOption, keyof typeof settings>
  const allWords = computed<AllWords>(() => {
    const out = {} as AllWords
    for (const option of WORD_OPTIONS) out[option] = settings[ALL_WORDS_SETTINGS[option]]
    return out
  })
  function setAllWords(option: WordOption, on: boolean) {
    settings[ALL_WORDS_SETTINGS[option]] = on
  }
  // Per-word choices: per tab, saved with the tab's view state (the page restores them).
  const perWord = ref<PerWord>({})
  /** Any option set away from its default - the bar marks its options button. */
  const isOptionsActive = computed(
    () => searchMaxWordDistance.value !== 10 || searchRequireOrdered.value
       || WORD_OPTIONS.some((option) => allWords.value[option] !== (option === 'ketiv'))
       || Object.values(perWord.value).some((words) => words?.length)
       || settings.searchContextMarginWords !== 30,
  )

  // Sort order is per-search and ephemeral — NOT persisted. Every new search resets it to
  // the streamed order (the index's book order: catalog order unless the user made another
  // order the default), so results finish in it and the user must actively pick another
  // order from the toggle (shown once streaming completes) to reorder. See executeSearch
  // (reset) and the watch below (user-driven re-sort).
  const sortOrder = ref<FullTextSearchSortOrder>(indexBookOrder.value)

  /** Makes a book order the index's default: the service rebuilds the index in it (progress
   *  on the indexing status), and from then on results stream in it with no sort step. */
  async function setDefaultSortOrder(order: IndexBookOrder): Promise<void> {
    await serviceCall('ftsSetBookOrder', { bookOrder: order })
  }

  // Every option reaches the service as query syntax: the toggles are written onto the typed
  // words (see applyWordOptions). Pipes are padded first, so "a|b" gets them on both words.
  function _buildQueryToSend(normalizedQuery: string): string {
    return applyWordOptions(normalizedQuery.replace(/\|/g, ' | '), allWords.value, perWord.value)
  }

  /** The scope the current results were searched in (the page filters them further in place
   *  when the filter only narrows; it is saved with the tab so a restore finds them again). */
  const searchedScope = shallowRef<SearchScope>(WHOLE_LIBRARY)
  /** Searches still resolving their scope: a filter change seen meanwhile belongs to them. */
  const startingSearches = ref(0)

  function _buildCacheKey(normalizedQuery: string, scope: SearchScope): string {
    const queryToSend = _buildQueryToSend(normalizedQuery)
    const scopeKey = searchScopeKey(scope)
    return [
      // Only the scope's books are searched: a result set belongs to its scope.
      ...(scopeKey ? [scopeKey] : []),
      queryToSend,
      `d${settings.searchMaxWordDistance}`,
      settings.searchRequireOrdered ? 'ord' : '',
      `ctx${settings.searchContextMarginWords}`,
      // Results stream in the index's book order (catalog order unless the user made another
      // order the default); entries cached in another order must not match. Catalog keeps its
      // old part, so entries cached before index orders existed still match.
      indexBookOrder.value === 'catalogOrder' ? 'catalog' : `order-${indexBookOrder.value}`,
      // Hits are numbers only (snippet descriptor) since the on-demand
      // snippets/references. Entries cached in the earlier shapes (snippet HTML, or the
      // descriptor with per-hit strings) must not match — they are discarded by LRU
      // eviction, never migrated.
      'num',
      // Marks are (start, length, termId) triples and the hit's matched term ids are read
      // off them (no per-hit termIds field any more; stride-2 entries would render wrong).
      'mk3t',
      // Hits carry no tocEntryId (the row's TOC path is fetched by line id), and every hit
      // carries its descriptor over the matched line alone (no snippetLineIds, short flag).
      'notoc',
      'desc1',
      // Packed chunks addressed by a numeric id (searchCacheStore); older metas have none.
      'pk1',
    ]
      .filter(Boolean)
      .join('|')
  }

  /**
   * The result set. While a search streams, this is ONE array appended to in place —
   * its identity does not change per flush, only `resultsVersion` does. A rebuild (new
   * search, sort, cache restore) assigns a NEW array and bumps the version too, so the
   * identity tells an append from a rebuild and the version tells that anything changed.
   */
  const results = shallowRef<FullTextSearchResult[]>([])
  /** Bumped on every change to `results` — in-place appends included. Consumers that
   *  read `results.value.length` or iterate it must depend on this, not on the ref. */
  const resultsVersion = ref(0)
  const resultCount = computed(() => { resultsVersion.value; return results.value.length })
  /** The current result set's matched-term table (the hits' mark term ids index into it). */
  let searchTerms: string[] = []

  /** The concrete index terms that matched a hit — what the book view highlights. */
  function matchedTermsOf(hit: FullTextSearchResult): string[] {
    const out: string[] = []
    for (const id of matchedTermIdsOf(hit)) {
      const term = searchTerms[id]
      if (term !== undefined) out.push(term)
    }
    return out
  }
  const isSearching = ref(false)
  /** Live stage key of the running search; null when idle, done, failed or cancelled. */
  const currentStage = ref<string | null>(null)
  /** Stage label shown only once a stage has lasted 1s; '' until then. */
  const settledStageLabel = ref('')
  let stageTimer: ReturnType<typeof setTimeout> | null = null
  function clearStageLabel() {
    if (stageTimer) { clearTimeout(stageTimer); stageTimer = null }
    settledStageLabel.value = ''
    shownStage = null
    resultsArrived = false
  }
  /** Stage key whose label is on screen; when it ends, the next stage shows at once. */
  let shownStage: string | null = null
  /** Once hits stream in, the label locks on the results label for the rest of the search. */
  let resultsArrived = false
  function enterStage(stage: string) {
    if (resultsArrived) return
    const shownJustEnded = shownStage !== null && shownStage === currentStage.value && stage !== shownStage
    currentStage.value = stage
    if (stageTimer) clearTimeout(stageTimer)
    shownStage = null
    // Only the stage right after a slow (1s-settled) one shows at once; it does not chain.
    if (shownJustEnded && SEARCH_STAGE_LABELS[stage]) settledStageLabel.value = SEARCH_STAGE_LABELS[stage]
    stageTimer = setTimeout(() => {
      stageTimer = null
      if (currentStage.value === stage && SEARCH_STAGE_LABELS[stage]) { shownStage = stage; settledStageLabel.value = SEARCH_STAGE_LABELS[stage] }
    }, 1000)
  }
  function enterResultsStage() {
    if (resultsArrived) return
    resultsArrived = true
    if (stageTimer) { clearTimeout(stageTimer); stageTimer = null }
    settledStageLabel.value = SEARCH_STAGE_LABELS.fetch ?? ''
  }
  onScopeDispose(clearStageLabel)
  /** Text for the stage indicator: generic "searching" until a stage settles. */
  const stageLabel = computed(() => isSearching.value ? (settledStageLabel.value || t('fullTextSearch.stage.searching')) : '')
  const hasSearched = ref(false)
  const executedQuery = ref('')
  const searchError = ref<SearchFailReason | null>(null)
  /** Rows the last search could not decode (skipped, issue #13): the page shows a notice. 0 = none. */
  const unreadableRowCount = ref(0)
  // The in-flight stream — aborting it closes the connection, which is the service's
  // cancel signal (no cancel op, no polling).
  let _streamAbort: AbortController | null = null
  // Bumped by every search start, cancel and clear: a run whose number is no longer the
  // current one is superseded and stops. By number, not by query text — re-running the
  // SAME query must stop the earlier run too (it may still be awaiting the cache, before
  // it has a stream to abort, and its `finally` would end the new run's searching state).
  let currentRunId = 0
  // The result set in the order the service streamed it — the index's book order
  // (indexBookOrder; the index stores lines in that order). Picking that order restores it,
  // and every other sort breaks ties by it. Kept apart from `results`, which a re-sort reorders.
  let streamedOrder: FullTextSearchResult[] = []
  /** The order the current result set streamed in (fixed per set: a rebuild in another order
   *  starts over). */
  let streamedIn: IndexBookOrder = indexBookOrder.value

  // Apply the current relevancy sort to the fully-collected result set. Called only
  // once the search has completed — sorting mid-stream would fight the incremental
  // append (results paint in catalog order as they arrive). Every order sorts a COPY of
  // the streamed order with a stable sort (Array.prototype.sort is stable since ES2019),
  // so ties keep the streamed order with no tiebreak lookup per comparison.
  // The index's own order is the streamed order itself. The result is always a NEW array (a
  // rebuild — consumers re-index), with the version bumped.
  async function finalizeSort() {
    if (streamedOrder.length < 2) return

    const sorted = streamedOrder.slice()
    if (sortOrder.value === streamedIn) {
      // The streamed order itself: nothing to sort.
    } else if (sortOrder.value === 'relevance') {
      // Sole relevancy key: minimum word distance (0 = query words adjacent → most relevant).
      // Ties keep their original streamed (catalog) order. We deliberately do NOT tiebreak on
      // `score` (character span) — that reorders equally-adjacent hits by irrelevant length
      // differences (nikud, word length), which reads as nonsense to the user.
      // `?? 0` guards results restored from a cache written before wordDistance existed on
      // the wire — treat a missing distance as "closest" rather than sorting to NaN.
      const wd = (r: FullTextSearchResult) => r.wordDistance ?? 0
      sorted.sort((a, b) => wd(a) - wd(b))
    } else {
      // A book-level order: Core orders the result's distinct books (catalog, title, author, or
      // chronology: author year -> work -> era folder -> library order) and the hits then sort by
      // their book's rank, stable, so lines within a book stay in document order. A notes book
      // sorts with its source. Guard against a newer pick landing while we awaited.
      const picked = sortOrder.value
      const distinct = [...new Set(streamedOrder.map((r) => sourceBookOf(r.bookId)))]
      const ordered = await orderBooks(distinct, picked)
      if (sortOrder.value !== picked) return
      const ranks = new Map<number, number>()
      ordered.forEach((id, rank) => ranks.set(id, rank))
      const rankOf = (r: FullTextSearchResult) => ranks.get(sourceBookOf(r.bookId)) ?? Number.MAX_SAFE_INTEGER
      sorted.sort((a, b) => rankOf(a) - rankOf(b))
    }
    results.value = sorted
    resultsVersion.value++
  }

  // Re-sort an already-completed result set when the user changes the sort order.
  // No-op while a search is in flight — but the toggle is hidden during streaming anyway,
  // so in practice this only fires on an explicit user pick after results finish.
  watch(sortOrder, () => {
    if (isSearching.value) return
    void finalizeSort().catch((err) => console.error('[useFullTextSearch] sort failed:', err))
  })

  async function cancelSearch() {
    currentRunId++
    // Closing the stream IS the cancel — the service sees the broken connection.
    if (_streamAbort) {
      _streamAbort.abort()
      _streamAbort = null
    }
    isSearching.value = false
    currentStage.value = null
    clearStageLabel()
  }

  /**
   * Runs the search for `q`, saving every streamed batch to the IndexedDB cache as it
   * arrives. With `resumeFrom` (an unfinished cached run of the same search) the cached hits
   * are the start of the result set and the stream continues after the last of them —
   * nothing already received is fetched again.
   * `scope`: the books to search in; absent = the page's current filter (a resume always
   * passes the scope its cached hits were searched in).
   */
  async function executeSearch(q: string, resumeFrom?: SearchCacheEntry, scope?: SearchScope) {
    if (!q.trim()) return
    if (!scope) {
      startingSearches.value++
      try { scope = currentScope ? await currentScope() : WHOLE_LIBRARY }
      finally { startingSearches.value-- }
    }
    // Recorded at once (before any further await), so a filter watcher never sees the old one.
    searchedScope.value = scope
    await cancelSearch()
    const runId = currentRunId
    const isSuperseded = () => runId !== currentRunId
    rerunWhenIndexed = null

    isSearching.value = true
    hasSearched.value = true
    // The stream's accumulator IS the published array: hits are pushed into it in place
    // and each flush only bumps the version. Published now (empty, or the resumed hits),
    // so the first flush is already an append (same identity) and not a rebuild.
    const acc: FullTextSearchResult[] = resumeFrom ? resumeFrom.results : []
    results.value = acc
    resultsVersion.value++
    streamedOrder = acc
    searchTerms = resumeFrom ? resumeFrom.terms : []
    streamedIn = indexBookOrder.value
    sortOrder.value = streamedIn   // each new search starts in streamed order; user re-sorts after
    searchError.value = null
    unreadableRowCount.value = 0
    executedQuery.value = q

    const normalizedQuery = q.trim().toLowerCase()
    const cacheKey = _buildCacheKey(normalizedQuery, scope)
    if (pinOwner) await cache.pin(pinOwner, cacheKey).catch(() => {/* non-fatal */})
    setSnippetContextWords(settings.searchContextMarginWords)
    // Every run is cached, batch by batch. One run while the index is still building is
    // marked so: a later visit shows it, then runs it again once the index is ready.
    const indexingComplete = !isIndexing?.()
    let terms = searchTerms
    const resumeAfter = resumeFrom ? acc[acc.length - 1]?.lineId ?? 0 : 0
    const resumed = resumeAfter > 0 && await cache.resume(cacheKey, terms).catch(logged('useFullTextSearch: cache.resume', false))
    if (isSuperseded()) return // superseded while the cache answered
    if (!resumed && acc.length) {
      // Nothing to continue (the entry went meanwhile): start over, or every hit would show twice.
      acc.length = 0
      terms = searchTerms = []
      resultsVersion.value++
    }
    if (!resumed) await cache.init(cacheKey, q, indexingComplete, terms).catch(() => {/* best-effort */})
    if (isSuperseded()) return // superseded while the cache answered

    const abort = new AbortController()
    _streamAbort = abort
    // A resumed stream numbers its matched terms from 0 again: each frame's new terms are
    // mapped onto this search's table, and the hits' mark term ids rewritten to match.
    const streamTermToLocal: number[] = []
    try {
      const stream = serviceStream<SearchStreamChunk>('ftsSearchStream', {
        query: _buildQueryToSend(normalizedQuery),
        maxWordDistance: settings.searchMaxWordDistance,
        requireOrdered: settings.searchRequireOrdered,
        contextWords: settings.searchContextMarginWords,
        resumeAfterLineId: resumed ? resumeAfter : 0,
        ...(scope.rules.length ? { selection: scope.rules } : {}),
        ...(scope.atBookIds ? { atBookIds: scope.atBookIds } : {}),
      }, abort.signal)

      // Publish the pushed hits every FLUSH_INTERVAL_MS: the array is already the one
      // consumers hold, so a flush is a version bump and they fold in only the new tail.
      // `dirty` tracks pending hits so the last ones are not lost.
      let lastFlushAt = 0
      let dirty = false
      const flush = () => {
        resultsVersion.value++
        dirty = false
        lastFlushAt = performance.now()
      }

      for await (const chunk of stream) {
        if (isSuperseded()) { abort.abort(); return } // superseded locally
        if (chunk.restarted && acc.length) {
          // The resume line could not be placed (the library changed): the service runs the
          // search from the start, so the cached hits go.
          acc.length = 0
          terms = searchTerms = []
          flush()
          await cache.init(cacheKey, q, indexingComplete, terms).catch(() => {/* best-effort */})
          if (isSuperseded()) { abort.abort(); return } // superseded meanwhile
        }
        if (chunk.stage) enterStage(chunk.stage)
        if (chunk.newTerms?.length) {
          for (const term of chunk.newTerms) {
            const known = terms.indexOf(term)
            streamTermToLocal.push(known >= 0 ? known : terms.push(term) - 1)
          }
        }
        seedSnippetTexts(chunk.snippetTexts) // before the hits reach the list: its first render finds them
        if (chunk.ready === false) {
          searchError.value = 'indexNotReady'
          return
        }
        const hits = chunk.results ?? []
        if (hits.length) {
          enterResultsStage()
          if (resumed) for (const hit of hits) remapMarkTerms(hit, streamTermToLocal)
          for (const c of hits) acc.push(c) // spread-push would overflow on very large chunks
          dirty = true
          if (performance.now() - lastFlushAt >= FLUSH_INTERVAL_MS) flush()
          cache.appendBatch(cacheKey, hits) // buffered, never awaited: the cache keeps its own ordered write chain
        }
        if (isSuperseded()) { abort.abort(); return } // superseded while caching
        if (chunk.error) {
          if (dirty) flush() // surface whatever streamed before the error
          if (!acc.length) searchError.value = 'searchFailed'
          // Keep what arrived: a later visit resumes after it.
          cache.flush(cacheKey)
          break
        }
        if (chunk.done) {
          if (chunk.unreadableRowCount) {
            unreadableRowCount.value = chunk.unreadableRowCount
            console.warn(`[useFullTextSearch] ${chunk.unreadableRowCount} rows unreadable, results may be incomplete: ${chunk.unreadableError ?? ''}`)
          }
          if (dirty) flush() // final trailing flush before sorting
          // Search complete — apply the sort now (no-op for the streamed order).
          // Done here rather than in `finally` so it runs only on genuine completion,
          // not when the loop exits early via supersession/error.
          await finalizeSort()
          await cache.markComplete(cacheKey).catch(() => {/* non-fatal */})
          break
        }
      }
      // Safety: if the iterator completed without a done/error frame, surface any
      // hits that were still pending under the flush throttle.
      if (dirty && !isSuperseded()) flush()
    } catch (err) {
      // An aborted stream is a cancel (new search / navigation), not a failure.
      if (!abort.signal.aborted) {
        console.error('[useFullTextSearch] FTS stream failed:', err)
        if (!acc.length) searchError.value = 'searchFailed'
      }
    } finally {
      // Whatever arrived and is still buffered is written, so the next visit resumes after it.
      cache.flush(cacheKey)
      if (_streamAbort === abort) _streamAbort = null
      if (!isSuperseded()) {
        isSearching.value = false
        currentStage.value = null
        clearStageLabel()
      }
    }
  }

  /** Rewrites a resumed hit's mark term ids (stream-local) onto the search's table. */
  function remapMarkTerms(hit: FullTextSearchResult, streamTermToLocal: number[]) {
    const marks = hit.snippetMarks
    if (!marks) return
    for (let i = SNIPPET_MARK_STRIDE - 1; i < marks.length; i += SNIPPET_MARK_STRIDE) {
      marks[i] = streamTermToLocal[marks[i]!] ?? marks[i]!
    }
  }

  function clearSearch() {
    void cancelSearch()
    results.value = []
    resultsVersion.value++
    streamedOrder = []
    searchTerms = []
    hasSearched.value = false
    executedQuery.value = ''
    searchError.value = null
    unreadableRowCount.value = 0
    rerunWhenIndexed = null
  }

  /** Drops the cached results of `q` as last searched (in the scope they were searched in). */
  function clearCachedResults(q: string): void {
    const normalizedQuery = q.trim().toLowerCase()
    cache.remove(_buildCacheKey(normalizedQuery, searchedScope.value)).catch(() => {/* non-fatal */})
  }

  /** A search shown from a cache entry made while the index was building: run again, from
   *  the start, the moment the index is ready. */
  let rerunWhenIndexed: string | null = null
  watch(
    () => isIndexing?.() ?? false,
    (indexing, wasIndexing) => {
      if (wasIndexing && !indexing && rerunWhenIndexed && rerunWhenIndexed === executedQuery.value) {
        const q = rerunWhenIndexed
        rerunWhenIndexed = null
        executeSearch(q, undefined, searchedScope.value).catch((err) => console.error('[useFullTextSearch] re-run after indexing failed:', err))
      }
    },
  )

  /**
   * Session restore / tab switch: show the cached hits AT ONCE — finished or not — and then
   * bring them up to date:
   *  - run while the index was building: run again from the start once it is ready (now,
   *    or when the build finishes);
   *  - unfinished: resume the stream after the last cached hit;
   *  - finished on a built index: nothing more to do.
   * False when there is nothing cached (the caller searches).
   * `scope`: the scope the cached hits were searched in (saved with the tab - after a filter
   * that only narrowed, it is wider than the current filter); absent = the current filter.
   */
  async function loadCachedResults(q: string, scope?: SearchScope): Promise<boolean> {
    const normalizedQuery = q.trim().toLowerCase()
    scope ??= currentScope ? await currentScope() : WHOLE_LIBRARY
    const cacheKey = _buildCacheKey(normalizedQuery, scope)
    // Showing another result set stops the running search; a search started while the
    // cache answers wins, and this one then shows nothing (true: the caller must not search).
    await cancelSearch()
    const runId = currentRunId
    if (pinOwner) await cache.pin(pinOwner, cacheKey).catch(() => {/* non-fatal */})
    const cached = await cache.get(cacheKey, q).catch(logged('useFullTextSearch: cache.get', null))
    if (runId !== currentRunId) return true
    if (!cached || (cached.results.length === 0 && cached.complete === false)) return false
    results.value = cached.results
    resultsVersion.value++
    streamedOrder = cached.results   // cached in the order it streamed
    streamedIn = indexBookOrder.value   // the cache key carries the index order
    searchTerms = cached.terms
    setSnippetContextWords(settings.searchContextMarginWords)
    executedQuery.value = q
    searchedScope.value = scope
    hasSearched.value = true
    searchError.value = null
    if (!cached.indexingComplete) {
      if (isIndexing?.()) rerunWhenIndexed = q
      else executeSearch(q, undefined, scope).catch((err) => console.error('[useFullTextSearch] re-run of a mid-build search failed:', err))
    } else if (!cached.complete) {
      executeSearch(q, cached, scope).catch((err) => console.error('[useFullTextSearch] resume after tab restore failed:', err))
    }
    return true
  }

  return {
    searchedScope,
    startingSearches,
    results,
    resultsVersion,
    resultCount,
    matchedTermsOf,
    isSearching,
    currentStage,
    stageLabel,
    hasSearched,
    executedQuery,
    searchError,
    unreadableRowCount,
    maxWordDistance: searchMaxWordDistance,
    requireOrdered: searchRequireOrdered,
    allWords,
    setAllWords,
    perWord,
    isOptionsActive,
    sortOrder,
    indexBookOrder,
    setDefaultSortOrder,
    executeSearch,
    cancelSearch,
    clearSearch,
    clearCachedResults,
    loadCachedResults,
  }
}
