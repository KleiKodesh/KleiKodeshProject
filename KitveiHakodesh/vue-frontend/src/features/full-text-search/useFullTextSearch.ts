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
import type { SemanticBuildProgress } from './indexActivityText'
import { t } from '@/i18n'
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { serviceStream } from '@/webview-host/serviceClient'
import { useSearchCacheStore } from '@/stores/searchCacheStore'
import type { SearchCacheEntry } from '@/stores/searchCacheStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { orderBooks, isScopeWithin, filterBooksBySelection, ftsIndexStamp, type BookCategoryChain } from '@/webview-host/seforimApi'
import type { StreamBooks } from './useFullTextSearchFilters'
import { relevanceKeyOf, sortBitsFactory, typedWordsOf } from './fullTextSearchRelevance'
import { serviceCall } from '@/webview-host/serviceClient'
import { INDEX_ASK_AGAIN_MS, indexBookOrder, isIndexSearchable, isIndexSettled, whenFullTextSearchIndex, type IndexBookOrder } from './useFullTextSearchIndexingStatus'
import { seedSnippetTexts, seedStreamReferences, registerSnippetHits, snippetSearchChanged, type SnippetSearch } from './fullTextSearchSnippets'
import type { FtsSnippetText } from '@/webview-host/seforimApi'
import { SNIPPET_MARK_STRIDE, matchedTermIdsOf } from './fullTextSearchTypes'
import { WORD_OPTIONS, applyWordOptions } from './queryWordSyntax'
import type { AllWords, PerWord, WordOption } from './queryWordSyntax'
import type { FullTextSearchResult, SearchFailReason, FullTextSearchSortOrder } from './fullTextSearchTypes'
import { sourceBookOf } from './noteIds'
import { createBookFlagStamper } from './fullTextSearchBookFlags'
import type { BookSelectionRule } from '@/webview-host/seforimApi'
import { logged } from '@/utils/errorLog'
import { mergeByPosition, positionBitmap } from './heldResults'
import { semanticSearch } from '@/webview-host/semanticApi'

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
  /** Once, before the first results: the identity of the index searched. The results, and their
   *  index positions, hold for it only. */
  indexStamp?: string | null
  /** On the indexStamp frame: the search's matcher, saved. Kept with the results: rows shown later are
   *  marked with it (fullTextSearchSnippets.ts). */
  matcher?: Uint8Array | null
  /** On the indexStamp frame: the index changed since the held results (the call's indexStamp), so
   *  the service searches from the start and the held hits are dropped. */
  restarted?: boolean
  /** The last frame of a search that a change of the index stopped: its hits are only a part, and it is
   *  run again once the index is ready. */
  stopped?: boolean
  /** The last frame of a search that a newer one ended (another tab's, or this one's, which then no longer listens):
   *  its hits are only a part, and it goes on after the newer one. */
  superseded?: boolean
  /** Matched rows the service could not decode in this frame (skipped, issue #13). */
  unreadableLineIds?: number[]
  /** Done frame: total unreadable rows and the first error (names the line). */
  unreadableRowCount?: number
  unreadableError?: string | null
  /** Snippet texts for the search's first hits, riding on the frame (not on the hits):
   *  seeded into the snippet cache so the first screen paints without a fetch. Later frames
   *  carry none. */
  snippetTexts?: FtsSnippetText[]
  /** Follow-up frame (no hits) to one with snippetTexts: those lines' TOC paths and books. */
  seedReferences?: FtsSnippetText[]
  /** Follow-up frame (no hits): flat (bookId, flags) pairs for the books first named by the
   *  hits frame before it (fullTextSearchBookFlags.ts). */
  bookFlags?: number[]
  /** On the same follow-up frame: each of those books' category chain, root first; an empty
   *  categoryIds = Core could not read it (the filter fetches it itself). */
  bookChains?: BookCategoryChain[] | null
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

/**
 * What the held results are: every hit of `query` (as sent, word options written in) with
 * `requireOrdered`, within `maxWordDistance`, inside the union of `scopes`. The page shows them
 * filtered to the current filter and distance; a change reaching past them searches only the
 * part not held (see refine). Saved with the tab: the cached results are keyed by it.
 */
export interface HeldSearch {
  query: string
  requireOrdered: boolean
  maxWordDistance: number
  scopes: SearchScope[]
}

/** More scopes than this held at once: a widened filter searches afresh instead. */
const MAX_HELD_SCOPES = 8
/** Flush cadence while new hits merge into held ones (each flush rebuilds the merged array). */
const MERGE_FLUSH_INTERVAL_MS = 1000
/** Hits per cache write when a merged set is cached whole. */
const MERGE_CACHE_SLICE = 20000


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
export function useFullTextSearch(isIndexing?: () => boolean, pinOwner?: string, currentScope?: () => Promise<SearchScope>,
                                  streamBooks?: (rules: BookSelectionRule[]) => StreamBooks) {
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

  /** What the current results hold (see HeldSearch). Set when a search or a refinement
   *  completes; saved with the tab, so a restore finds the cached results by it. */
  const held = shallowRef<HeldSearch | null>(null)
  /** Searches still resolving their scope: a filter change seen meanwhile belongs to them. */
  const startingSearches = ref(0)

  /** A full search of `q` under the current filter and settings. */
  async function freshHeld(q: string): Promise<HeldSearch> {
    startingSearches.value++
    try {
      return {
        query: _buildQueryToSend(q.trim().toLowerCase()),
        requireOrdered: settings.searchRequireOrdered,
        maxWordDistance: settings.searchMaxWordDistance,
        scopes: [currentScope ? await currentScope() : WHOLE_LIBRARY],
      }
    } finally { startingSearches.value-- }
  }

  function _buildCacheKey(state: HeldSearch): string {
    const scopeKeys = state.scopes.map(searchScopeKey)
    return [
      // A result set belongs to the scopes it was searched in (their union).
      ...(scopeKeys.some(Boolean) ? [scopeKeys.join('+')] : []),
      state.query,
      `d${state.maxWordDistance}`,
      state.requireOrdered ? 'ord' : '',
      // No context size: it only shapes snippets, which are made again for the rows shown.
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
      // Hits carry their index position and the settings their snippet was located under.
      'pos1',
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

  /** Maps another term table (a merged stream's, an evaluation's) onto this search's,
   *  adding the terms it lacks: entry i is the local id of their term i. */
  function mapTerms(terms: readonly string[]): number[] {
    return terms.map((term) => {
      const known = searchTerms.indexOf(term)
      return known >= 0 ? known : searchTerms.push(term) - 1
    })
  }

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
  onScopeDispose(() => {
    clearStageLabel()
    currentRunId++   // nothing waiting for the index searches for a page that is gone
  })
  /** Text for the stage indicator: generic "searching" until a stage settles. */
  const stageLabel = computed(() => isSearching.value ? (settledStageLabel.value || t('fullTextSearch.stage.searching')) : '')
  const hasSearched = ref(false)
  const executedQuery = ref('')
  const searchError = ref<SearchFailReason | null>(null)
  /** searchError 'indexNotReady' of a search by meaning: its build's progress; null = the full-text index is waited for. */
  const semanticBuild = ref<SemanticBuildProgress | null>(null)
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
  /** The index the current result set came from (the stream's indexStamp); '' until known. */
  let heldStamp = ''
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
      // Score (fullTextSearchRelevance.ts): word distance (0 = adjacent) plus penalties for
      // out-of-order words, inexact words and a non-base book. Ties keep their streamed order. We
      // deliberately do NOT tiebreak on `score` (character span) — that reorders equally-adjacent
      // hits by irrelevant length differences (nikud, word length), which reads as nonsense.
      // The non-base-book penalty reads each hit's bookFlags (stamped from the stream's follow-up frames).
      // Keys once per hit, then an index sort (stable): no per-comparison work.
      const keys = new Int32Array(sorted.length)
      for (let i = 0; i < sorted.length; i++) keys[i] = relevanceKeyOf(sorted[i] as FullTextSearchResult)
      const order = Array.from(keys.keys()).sort((a, b) => (keys[a] as number) - (keys[b] as number))
      for (let i = 0; i < order.length; i++) sorted[i] = streamedOrder[order[i] as number] as FullTextSearchResult
    } else {
      // A book-level order: Core orders the result's distinct books (catalog, title, author, or
      // chronology: author year -> work -> era folder -> library order) and the hits then sort by
      // their book's rank, stable, so lines within a book stay in document order. A notes book
      // sorts with its source. Guard against a newer pick landing while we awaited.
      // ('printPlace' is the DT search's own, never offered here)
      const picked = sortOrder.value as Exclude<FullTextSearchSortOrder, 'relevance' | 'printPlace'>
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

  /** How often a semantic search waiting for its index asks again. */
  const SEMANTIC_INDEX_RETRY_MS = 3000

  /**
   * Search by meaning (settings.searchSemantic): one call, the hits best first (Pardes's order), their
   * texts riding along. Not cached and never refined in place: a filter change runs it again.
   */
  async function runSemanticSearch(q: string, scope: SearchScope, acc: FullTextSearchResult[], isSuperseded: () => boolean) {
    try {
      let r = await semanticSearch(q, scope.rules, scope.atBookIds)
      // Otzaria's chunk keys are built in the background the first time (and after a library update): the page says
      // the index is not ready yet and asks again until it is, as the full-text search does when its index is ready.
      while (!r.ready && r.error === 'indexBuilding' && !isSuperseded()) {
        semanticBuild.value = { percentage: r.buildPercentage ?? null, etaSeconds: r.buildEtaSeconds ?? null }
        searchError.value = 'indexNotReady'
        isSearching.value = false // the results area shows the message while it waits
        await new Promise((resolve) => setTimeout(resolve, SEMANTIC_INDEX_RETRY_MS))
        if (isSuperseded()) return
        isSearching.value = true
        r = await semanticSearch(q, scope.rules, scope.atBookIds)
      }
      if (isSuperseded()) return
      if (!r.ready) { searchError.value = r.error === 'indexBuilding' ? 'indexNotReady' : 'semanticNotReady'; return }
      searchError.value = null
      seedSnippetTexts(r.snippetTexts)
      for (const hit of r.results ?? []) acc.push(hit)
      resultsVersion.value++
    } catch (err) {
      if (!isSuperseded()) {
        console.error('[useFullTextSearch] semantic search failed:', err)
        searchError.value = 'searchFailed'
      }
    } finally {
      if (!isSuperseded()) {
        isSearching.value = false
        runningState = null
        currentStage.value = null
        clearStageLabel()
      }
    }
  }

  async function cancelSearch() {
    currentRunId++
    runningState = null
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
   * `state`: what to search (query, settings, scope); absent = the current query, filter and
   * settings (a resume always passes the state its cached hits were searched under).
   * `byItself`: nobody asked for this run now, so it takes its turn after a search running in another tab.
   */
  async function executeSearch(q: string, resumeFrom?: SearchCacheEntry, state?: HeldSearch, byItself = false): Promise<void> {
    if (!q.trim()) return
    state ??= await freshHeld(q)
    if (settings.searchSemantic) resumeFrom = undefined   // the search by meaning is never continued
    const scope = state.scopes[0] ?? WHOLE_LIBRARY
    // Recorded at once (before any further await), so a filter watcher never sees the old one.
    held.value = state
    await cancelSearch()
    runningState = state
    const runId = currentRunId
    const isSuperseded = () => runId !== currentRunId

    isSearching.value = true
    hasSearched.value = true
    // The stream's accumulator IS the published array: hits are pushed into it in place
    // and each flush only bumps the version. Published now (empty, or the resumed hits),
    // so the first flush is already an append (same identity) and not a rebuild.
    const acc: FullTextSearchResult[] = resumeFrom ? resumeFrom.results : []
    results.value = acc
    resultsVersion.value++
    streamedOrder = acc
    heldStamp = resumeFrom ? resumeFrom.indexStamp : ''
    searchTerms = resumeFrom ? resumeFrom.terms : []
    takeMatcher(resumeFrom?.matcher ?? null, true)
    streamedIn = indexBookOrder.value
    sortOrder.value = streamedIn   // each new search starts in streamed order; user re-sorts after
    searchError.value = null
    unreadableRowCount.value = 0
    executedQuery.value = q

    // Words and meaning together (settings.searchCombined): the service's combinedSearchStream, read as the full-text
    // stream (same frames; the meaning hits merged into its head in C#). Not cached, never refined in place: a filter
    // or settings change runs it again, as search by meaning alone does.
    const combined = settings.searchSemantic && settings.searchCombined
    if (settings.searchSemantic && !combined) {
      await runSemanticSearch(q, scope, acc, isSuperseded)
      return
    }

    const cacheKey = _buildCacheKey(state)
    if (pinOwner && !combined) await cache.pin(pinOwner, cacheKey).catch(() => {/* non-fatal */})
    const contextWords = settings.searchContextMarginWords
    // Every run is cached, batch by batch. One run while the index is still building is
    // marked so: a later visit shows it, then runs it again once the index is ready.
    const indexingComplete = !isIndexing?.()
    let terms = searchTerms
    const resumeAfter = resumeFrom && !combined ? acc[acc.length - 1]?.indexPosition ?? 0 : 0
    const resumed = resumeAfter > 0 && await cache.resume(cacheKey, terms).catch(logged('useFullTextSearch: cache.resume', false))
    if (isSuperseded()) return // superseded while the cache answered
    if (!resumed && acc.length) {
      // Nothing to continue (the entry went meanwhile): start over, or every hit would show twice.
      acc.length = 0
      terms = searchTerms = []
      resultsVersion.value++
    }
    if (!resumed && !combined) await cache.init(cacheKey, q, indexingComplete, terms).catch(() => {/* best-effort */})
    if (isSuperseded()) return // superseded while the cache answered

    const abort = new AbortController()
    _streamAbort = abort
    // The stream numbers its matched terms from 0, in its own order; this search's table can hold others
    // (a resumed run's, a row located again while hits stream): each frame's new terms are mapped onto the
    // table and the hits' term ids rewritten to match.
    const streamTermToLocal: number[] = []
    const typedWords = typedWordsOf(state.query)
    let sortBitsOf = sortBitsFactory(typedWords, (id) => terms[id])
    let completed = false
    let interrupted: Interruption | null = null
    const bookFlags = createBookFlagStamper()
    const seedRows = seedStreamReferences()
    const books = streamBooks?.(scope.rules)
    // A hits frame is cached once all its books' flags are in (their follow-up frames may come
    // several hits frames later), in arrival order; whatever is left at Done or when the stream
    // stops is cached then.
    const uncached: FullTextSearchResult[][] = []
    const cacheUncached = (all: boolean) => {
      // A book's flags could not be read: the search is not kept (its entry goes in `finally`). A combined list is never kept.
      if (combined || bookFlags.unknown()) { uncached.length = 0; return }
      while (uncached.length && (all || bookFlags.settled(uncached[0]!))) cache.appendBatch(cacheKey, uncached.shift()!)
    }
    try {
      const stream = serviceStream<SearchStreamChunk>(combined ? 'combinedSearchStream' : 'ftsSearchStream', {
        query: state.query,
        maxWordDistance: state.maxWordDistance,
        requireOrdered: state.requireOrdered,
        contextWords,
        ...(resumed ? { resumeAfterPosition: resumeAfter, indexStamp: heldStamp } : {}),
        ...(byItself ? { afterOthers: true } : {}),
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
        if (chunk.bookFlags?.length) bookFlags.apply(chunk.bookFlags)
        books?.chains(chunk.bookChains)
        if (chunk.restarted) {
          // The old run's hits go: nothing of them is written, none waits for flags.
          uncached.length = 0
          bookFlags.dropWaiting()
        }
        cacheUncached(!!(chunk.done || chunk.error))
        if (chunk.restarted && acc.length) {
          // The index changed since the cached hits: the service searches from the start, so they go.
          acc.length = 0
          terms = searchTerms = []
          streamTermToLocal.length = 0
          sortBitsOf = sortBitsFactory(typedWords, (id) => terms[id])
          flush()
          await cache.init(cacheKey, q, indexingComplete, terms).catch(() => {/* best-effort */})
          if (isSuperseded()) { abort.abort(); return } // superseded meanwhile
        }
        if (chunk.indexStamp) {
          heldStamp = chunk.indexStamp
          if (chunk.matcher) takeMatcher(chunk.matcher.slice(), false)   // a copy: the frame's bytes are a view into all of it
          if (!combined) cache.setIndex(cacheKey, heldStamp, snippetSearch.matcher)
        }
        if (chunk.stage) enterStage(chunk.stage)
        if (chunk.newTerms?.length) {
          for (const term of chunk.newTerms) {
            const known = terms.indexOf(term)
            streamTermToLocal.push(known >= 0 ? known : terms.push(term) - 1)
          }
        }
        seedRows.references(chunk.seedReferences)
        seedRows.texts(chunk.snippetTexts, chunk.results) // before the hits reach the list: its first render finds them
        interrupted = interruptionOf(chunk)
        if (interrupted) break
        const hits = chunk.results ?? []
        if (hits.length) {
          enterResultsStage()
          takeArrived(hits, streamTermToLocal, contextWords, sortBitsOf)
          bookFlags.hits(hits)
          books?.hits(hits)
          for (const c of hits) acc.push(c) // spread-push would overflow on very large chunks
          dirty = true
          if (performance.now() - lastFlushAt >= FLUSH_INTERVAL_MS) flush()
          uncached.push(hits) // cached (buffered, never awaited) once its book flags are in
        }
        if (isSuperseded()) { abort.abort(); return } // superseded while caching
        if (chunk.error) {
          if (dirty) flush() // surface whatever streamed before the error
          if (!acc.length) searchError.value = 'searchFailed'
          // Keep what arrived: a later visit resumes after it.
          if (!combined) cache.flush(cacheKey)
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
          if (!combined && !bookFlags.unknown()) await cache.markComplete(cacheKey).catch(() => {/* non-fatal */})
          completed = true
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
      seedRows.end()
      books?.end()
      // Whatever arrived and is still buffered is written, so the next visit resumes after it. An interrupted run goes
      // on by itself: the hits whose book flags are not in yet are not kept, and come again with them.
      cacheUncached(!interrupted)
      if (!combined) cache.flush(cacheKey)
      // Some book's flags could not be read: a later visit searches again instead of sorting wrong.
      if (!combined && bookFlags.unknown()) void cache.remove(cacheKey).catch(() => {/* best-effort */})
      if (_streamAbort === abort) _streamAbort = null
      if (!isSuperseded() && !interrupted) endRun()
    }
    if (isSuperseded()) return
    if (interrupted) {
      // The hits held stay shown until the service says that the index is another one (restarted).
      const kept = acc.length - uncached.reduce((n, hits) => n + hits.length, 0)
      const soFar = kept > 0 && !combined && !bookFlags.unknown() ? heldEntry(acc.slice(0, kept)) : undefined
      goOn(interrupted, runId, () => executeSearch(q, soFar, state, true))
    } else if (completed && !combined) void refine()   // the filter or the settings may have changed while it ran
  }

  function endRun() {
    isSearching.value = false
    runningState = null
    currentStage.value = null
    clearStageLabel()
  }

  /** Why a run ended without being done, though nobody here ended it: no index to search yet, or the index was
   *  replaced under it or another tab's search took its place. */
  type Interruption = 'notReady' | 'cutShort'
  const interruptionOf = (chunk: SearchStreamChunk): Interruption | null =>
    chunk.ready === false ? 'notReady' : chunk.stopped || chunk.superseded ? 'cutShort' : null

  /** An interrupted run goes on by itself (`run`) as soon as the index can be searched, however long that takes, unless
   *  another search or a cancel came meanwhile. Cut short, it is still searching as the page sees it. */
  function goOn(why: Interruption, runId: number, run: () => Promise<void>): void {
    const state = runningState
    const sayNotReady = () => { endRun(); runningState = state; semanticBuild.value = null; searchError.value = 'indexNotReady' }
    goingOn = runId
    if (why === 'notReady') sayNotReady()
    whenFullTextSearchIndex(isIndexSearchable, () => runId === currentRunId, sayNotReady)
      .then((ready) => { if (ready) return run() })
      .catch((err) => console.error('[useFullTextSearch] an interrupted search did not go on:', err))
  }

  /** The interrupted run that will go on: until then the results do not hold what `held` says. */
  let goingOn = -1

  /** The held results as a run to continue: a stream resumed from them says if the index is another one. */
  function heldEntry(results: FullTextSearchResult[]): SearchCacheEntry {
    return { results, terms: searchTerms, complete: false, indexingComplete: true, indexStamp: heldStamp, matcher: snippetSearch.matcher }
  }

  /** Arrived hits: their term ids (stream-local) rewritten onto the search's table, their sort bits, and
   *  the context size their snippet was made with, if they have one (else their row marks its line). */
  function takeArrived(hits: FullTextSearchResult[], streamTermToLocal: readonly number[],
                       contextWords: number, sortBitsOf: (sortTerms: readonly number[]) => number) {
    const localOf = (id: number) => streamTermToLocal[id] ?? id
    for (const hit of hits) {
      const marks = hit.snippetMarks ?? []
      for (let i = SNIPPET_MARK_STRIDE - 1; i < marks.length; i += SNIPPET_MARK_STRIDE) marks[i] = localOf(marks[i]!)
      hit.sortBits = sortBitsOf((hit.sortTerms ?? []).map(localOf))
      hit.sortTerms = undefined   // the bits now
      hit.snippetContext = hit.snippetEnd > 0 ? contextWords : -1
    }
    registerSnippetHits(hits, snippetSearch)
  }

  /** What this search's rows are marked with, updated in place; its hits are registered to it. */
  const snippetSearch: SnippetSearch = {
    contextWords: 8, matcher: null, mapTerms,
    matcherRefused: () => {
      if (isSearching.value) return   // the running search brings its own
      const state = held.value
      if (!matcherRestored || !state) {
        console.error('[useFullTextSearch] the matcher of a search just run was refused')
        return
      }
      executeSearch(executedQuery.value, undefined, state.scopes.length === 1 ? state : undefined, true)
        .catch((err) => console.error('[useFullTextSearch] search for a new matcher failed:', err))
    },
  }
  /** The matcher came from the cache, not from a search of this page: refused, one search brings a new one. */
  let matcherRestored = false
  function takeMatcher(matcher: Uint8Array | null, restored: boolean) {
    snippetSearch.matcher = matcher
    matcherRestored = restored
    updateSnippetSearch()
  }
  function updateSnippetSearch() {
    snippetSearch.contextWords = settings.searchContextMarginWords
    snippetSearchChanged()
  }
  watch(() => settings.searchContextMarginWords, updateSnippetSearch)

  /**
   * Brings the held results up to the current query, filter and settings with the least work:
   *  - another query, word option or word order: a full search;
   *  - a larger word distance: the current scope searched again, skipping the held hits (only
   *    lines that did not pass before are checked), new hits merged in by index position;
   *  - a filter reaching books not held: only those books searched (FTS5 leaves the held
   *    scopes out), new hits merged in;
   *  - anything else (a narrower filter, a smaller distance, another context size): nothing
   *    to search - the page filters the held hits, and for another context size the shown rows'
   *    lines are marked again with the held matcher.
   */
  async function refine(): Promise<void> {
    const q = executedQuery.value
    const state = held.value
    if (!q || !state || !hasSearched.value) return
    if (settings.searchSemantic) return executeSearch(q)
    const run = currentRunId
    const wanted = await freshHeld(q)
    if (run !== currentRunId) return   // a search started meanwhile: it runs under the current state
    if (isSearching.value || goingOn === run) {
      // A run already heading for this state carries on; anything else starts afresh.
      if (runningState && sameHeld(wanted, runningState)) return
      return executeSearch(q, undefined, wanted)
    }
    if (wanted.query !== state.query || wanted.requireOrdered !== state.requireOrdered)
      return executeSearch(q, undefined, wanted)
    const scope = wanted.scopes[0]!
    if (wanted.maxWordDistance > state.maxWordDistance) {
      // Loosened: the held hits inside the current scope stay; everything else is checked.
      const base = await heldInScope(scope)
      if (run !== currentRunId || isSearching.value) return
      return mergeSearch(q, base, { ...state, maxWordDistance: wanted.maxWordDistance, scopes: [scope] },
        { skipPositions: positionBitmap(base) })
    }
    const within = await isScopeWithin(scope, state.scopes).catch(logged('useFullTextSearch: isScopeWithin', false))
    if (run !== currentRunId || within) return
    if (state.scopes.length >= MAX_HELD_SCOPES) return executeSearch(q, undefined, { ...state, scopes: [scope] })
    // Widened: only the books not searched yet, under the held settings.
    return mergeSearch(q, streamedOrder, { ...state, scopes: [...state.scopes, scope] },
      { scope, searchedScopes: state.scopes })
  }

  function sameHeld(a: HeldSearch, b: HeldSearch): boolean {
    return a.query === b.query && a.requireOrdered === b.requireOrdered && a.maxWordDistance === b.maxWordDistance
      && a.scopes.map(searchScopeKey).join('+') === b.scopes.map(searchScopeKey).join('+')
  }

  /** The held hits inside `scope`, in index order: Core gives the verdict for their distinct
   *  books (a footnote counts as its book), the '@' books narrow on top. */
  async function heldInScope(scope: SearchScope): Promise<FullTextSearchResult[]> {
    const all = streamedOrder
    let books: Set<number> | null = null
    if (scope.rules.length) {
      const distinct = [...new Set(all.map((r) => sourceBookOf(r.bookId)))]
      books = new Set(await filterBooksBySelection(distinct, scope.rules))
    }
    const at = scope.atBookIds ? new Set(scope.atBookIds) : null
    if (!books && !at) return all.slice()
    return all.filter((r) => {
      const book = sourceBookOf(r.bookId)
      return (!books || books.has(book)) && (!at || at.has(book) || at.has(r.bookId))
    })
  }

  /** The state the running search or merge is heading for (null when idle). */
  let runningState: HeldSearch | null = null

  /**
   * Runs the part of a search not held - `options.scope` minus `options.searchedScopes`, or
   * the scope skipping `options.skipPositions` - and merges its hits into `base` (index order)
   * as they arrive. On completion `state` is what the results hold and they are cached under
   * it; a run that does not complete leaves the held state as it was. The held hits are of
   * another index than now (it changed since): the whole search runs again instead.
   */
  async function mergeSearch(q: string, base: FullTextSearchResult[], state: HeldSearch,
                             options: { scope?: SearchScope, searchedScopes?: SearchScope[], skipPositions?: Uint8Array },
                             byItself = false): Promise<void> {
    await cancelSearch()
    runningState = state
    const runId = currentRunId
    const isSuperseded = () => runId !== currentRunId
    const scope = options.scope ?? state.scopes[0] ?? WHOLE_LIBRARY
    base = base.slice().sort((a, b) => a.indexPosition - b.indexPosition)
    isSearching.value = true
    searchError.value = null
    results.value = base
    streamedOrder = base
    resultsVersion.value++
    sortOrder.value = streamedIn
    const contextWords = settings.searchContextMarginWords
    const fresh: FullTextSearchResult[] = []
    const streamTermToLocal: number[] = []
    const sortBitsOf = sortBitsFactory(typedWordsOf(state.query), (id) => searchTerms[id])
    const abort = new AbortController()
    _streamAbort = abort
    let restarted = false
    let interrupted: Interruption | null = null
    let lastFlushAt = performance.now()
    const flush = () => {
      const merged = mergeByPosition(base, fresh)
      results.value = merged
      streamedOrder = merged
      resultsVersion.value++
      lastFlushAt = performance.now()
    }
    try {
      const stream = serviceStream<SearchStreamChunk>('ftsSearchStream', {
        query: state.query,
        maxWordDistance: state.maxWordDistance,
        requireOrdered: state.requireOrdered,
        contextWords,
        indexStamp: heldStamp || null,
        ...(byItself ? { afterOthers: true } : {}),
        ...(scope.rules.length ? { selection: scope.rules } : {}),
        ...(scope.atBookIds ? { atBookIds: scope.atBookIds } : {}),
        ...(options.searchedScopes?.length
          ? { searchedScopes: options.searchedScopes.map((s) => ({ selection: s.rules, atBookIds: s.atBookIds })) }
          : {}),
        ...(options.skipPositions ? { skipPositions: options.skipPositions } : {}),
      }, abort.signal)
      const bookFlags = createBookFlagStamper()
      const seedRows = seedStreamReferences()
      const books = streamBooks?.(scope.rules)
      try {
      for await (const chunk of stream) {
        if (isSuperseded()) { abort.abort(); return }
        if (chunk.bookFlags?.length) bookFlags.apply(chunk.bookFlags)
        books?.chains(chunk.bookChains)
        if (chunk.restarted) { restarted = true; abort.abort(); break }
        // This run's own: every held hit matches under it too (the same words, a distance as large or larger).
        if (chunk.matcher) takeMatcher(chunk.matcher.slice(), false)
        if (chunk.stage) enterStage(chunk.stage)
        if (chunk.newTerms?.length) streamTermToLocal.push(...mapTerms(chunk.newTerms))
        seedRows.references(chunk.seedReferences)
        seedRows.texts(chunk.snippetTexts, chunk.results)
        interrupted = interruptionOf(chunk)
        if (interrupted) { flush(); break }
        const hits = chunk.results ?? []
        if (hits.length) {
          enterResultsStage()
          takeArrived(hits, streamTermToLocal, contextWords, sortBitsOf)
          bookFlags.hits(hits)
          books?.hits(hits)
          for (const hit of hits) fresh.push(hit)
          if (performance.now() - lastFlushAt >= MERGE_FLUSH_INTERVAL_MS) flush()
        }
        if (chunk.error) { flush(); break }
        if (chunk.done) {
          if (chunk.unreadableRowCount) unreadableRowCount.value = chunk.unreadableRowCount
          flush()
          held.value = state
          await finalizeSort()
          // Some book's flags could not be read: not kept, a later visit searches again.
          if (bookFlags.unknown()) break
          // Cached under the new state, whole: a restore shows it as is.
          const cacheKey = _buildCacheKey(state)
          if (pinOwner) await cache.pin(pinOwner, cacheKey).catch(() => {/* non-fatal */})
          await cache.init(cacheKey, q, !isIndexing?.(), searchTerms).catch(() => {/* best-effort */})
          cache.setIndex(cacheKey, heldStamp, snippetSearch.matcher)
          // In slices, as a stream writes them: chunks of a bounded size.
          for (let i = 0; i < streamedOrder.length; i += MERGE_CACHE_SLICE)
            cache.appendBatch(cacheKey, streamedOrder.slice(i, i + MERGE_CACHE_SLICE))
          cache.flush(cacheKey)
          await cache.markComplete(cacheKey).catch(() => {/* non-fatal */})
          break
        }
      }
      } finally { seedRows.end(); books?.end() }
    } catch (err) {
      if (!abort.signal.aborted) {
        console.error('[useFullTextSearch] FTS merge stream failed:', err)
        searchError.value = streamedOrder.length ? null : 'searchFailed'
      }
    } finally {
      if (_streamAbort === abort) _streamAbort = null
      if (!isSuperseded() && !interrupted) endRun()
    }
    if (isSuperseded()) return
    if (interrupted) return goOn(interrupted, runId, () => mergeSearch(q, base, state, options, true))
    if (restarted) return executeSearch(q, undefined, undefined, byItself)
    if (held.value === state) void refine()   // the filter or the settings may have changed while it ran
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
  }

  /** Drops the cached results the tab shows (keyed by what they hold). */
  function clearCachedResults(_q: string): void {
    if (held.value) cache.remove(_buildCacheKey(held.value)).catch(() => {/* non-fatal */})
  }

  /**
   * Session restore / tab switch: show the cached hits AT ONCE — finished or not — and then
   * bring them up to date:
   *  - unfinished on a built index: resume the stream after the last cached hit;
   *  - finished, or run while the index was building: once no build runs, searched again if the
   *    index changed since, else nothing more to do (bringUpToDate).
   * False when there is nothing cached (the caller searches).
   * `state`: what the cached hits hold (saved with the tab - it may be wider than the current
   * filter and settings, which refine then applies); absent = the current ones.
   */
  async function loadCachedResults(q: string, state?: HeldSearch): Promise<boolean> {
    state ??= await freshHeld(q)
    const cacheKey = _buildCacheKey(state)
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
    heldStamp = cached.indexStamp
    searchTerms = cached.terms
    takeMatcher(cached.matcher, true)
    executedQuery.value = q
    held.value = state
    registerSnippetHits(cached.results, snippetSearch)
    hasSearched.value = true
    searchError.value = null
    if (cached.indexingComplete && !cached.complete) {
      executeSearch(q, cached, state).catch((err) => console.error('[useFullTextSearch] resume after tab restore failed:', err))
    } else {
      void bringUpToDate(q, runId, !!cached.complete).catch((err) => console.error('[useFullTextSearch] update of restored results failed:', err))
    }
    return true
  }

  /** Restored results, already shown: once the index is ready and nothing
   *  changes it any more, its stamp is compared with theirs. Another index, or only a part of the hits (`complete`
   *  false): searched again, once. The same: brought to the current filter and settings (often nothing to do). */
  async function bringUpToDate(q: string, runId: number, complete: boolean): Promise<void> {
    const wanted = () => runId === currentRunId
    for (;;) {
      if (!await whenFullTextSearchIndex(isIndexSettled, wanted)) return
      const stamp = await ftsIndexStamp().catch(logged('useFullTextSearch: ftsIndexStamp', undefined))
      if (!wanted()) return
      if (stamp === null) {   // being replaced again already
        await new Promise((resolve) => setTimeout(resolve, INDEX_ASK_AGAIN_MS))
        continue
      }
      if (complete && (!stamp || stamp === heldStamp)) break
      // One scope: the held hits stay shown until the stream resumed from them says that the index is another one.
      const state = held.value
      return state?.scopes.length === 1
        ? executeSearch(q, heldEntry(streamedOrder), state, true)
        : executeSearch(q, undefined, undefined, true)
    }
    return refine()
  }

  return {
    held,
    refine,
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
    semanticBuild,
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
