import { t } from '@/i18n'
import { searchResultOpensNewTab } from '@/composables/useOpenInNewTab'
import { computed, ref, shallowRef, watch } from 'vue'
import { filterBooksBySelection, getLinePosition, type BookSelectionRule, type BookCategoryChain } from '@/webview-host/seforimApi'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useIsInNavSidePanel } from '@/layout/useNavSidePanel'
import { useTabStore } from '@/stores/tabStore'
import { useCatalogFilter } from './useCatalogFilter'
import { searchBookTitleIds } from '../book-catalog/bookTitleSearch'
import { snippetMarkRanges, type FullTextSearchResult } from './fullTextSearchTypes'
import { useSettingsStore } from '@/stores/settingsStore'
import { bookTitleOf } from './fullTextSearchReferences'
import { noteIndexOf, sourceBookOf, sourceLineOf } from './noteIds'
import type { CategoryNode } from '../book-catalog/bookCatalogTree'

// ── Query parsing ─────────────────────────────────────────────────────────────

/**
 * Splits a raw search input on `@` separators.
 * "some words @ בראשית @ בבלי" → { term: "some words", atFilters: ["בראשית", "בבלי"] }
 * Whitespace around `@` and around each token is trimmed.
 */
export function parseSearchQuery(raw: string): { term: string; atFilters: string[] } {
  const parts = raw.split('@').map((p) => p.trim())
  const term = parts[0] ?? ''
  const atFilters = parts.slice(1).filter((p) => p.length > 0)
  return { term, atFilters }
}

/** One search stream's books, as useFullTextSearch feeds them to the filter (streamBooks). */
export interface StreamBooks {
  /** A hits frame arrived (before the results are published). */
  hits(hits: readonly FullTextSearchResult[]): void
  /** A follow-up frame's chains (FtsStreamChunk.BookChains). */
  chains(rows: readonly BookCategoryChain[] | null | undefined): void
  /** The stream stopped (done, error, cancel). */
  end(): void
}

export function useFullTextSearchFilters(
  results: () => FullTextSearchResult[],
  /** useFullTextSearch.resultsVersion: bumped on every change to `results`, in-place
   *  appends included — the array's identity alone does not change per flush. */
  resultsVersion: () => number,
  executedQuery: () => string,
  /** The hit's concrete matched terms (useFullTextSearch.matchedTermsOf). */
  matchedTermsOf: (result: FullTextSearchResult) => string[],
  executeSearch: (q: string) => Promise<void>,
  clearSearch: () => void,
  /** The word distance to show: held results searched with a larger one are filtered here
   *  (a smaller distance never searches again). */
  maxWordDistance: () => number = () => Number.MAX_SAFE_INTEGER,
) {
  const paneNavigation = usePaneNavigation()
  const tabStore = useTabStore()
  const settings = useSettingsStore()
  const inSidePanel = useIsInNavSidePanel()

  const searchQuery = ref('')
  const isFilterOpen = ref(false)
  /** The catalog selection (rules, lazy tree, book chains) - no catalog in memory. */
  const catalog = useCatalogFilter()
  // @ tokens — shared between the main search bar and the filter panel search input.
  // Each token is matched against the catalog's title index; results are unioned,
  // then intersected with the selection's per-book verdict.
  const atFilters = ref<string[]>([])

  // Plain refs — never computeds. filteredResults is a shallowRef grown incrementally
  // (see applyFilter): each streaming flush appends only the freshly-arrived tail, IN
  // PLACE, rather than re-filtering (or copying) the whole accumulated set.
  const filteredResults = shallowRef<FullTextSearchResult[]>([])
  /** Bumped on every change to filteredResults, in-place appends included: what the
   *  count and the list react to (the array's identity only changes on a rebuild). */
  const filteredVersion = ref(0)
  const filteredCount = computed(() => { filteredVersion.value; return filteredResults.value.length })
  /** The books the shown (filtered) results come from, kept with the fold - not only while the filter panel is open. */
  const filteredBookIds = new Set<number>()
  const filteredBookCount = computed(() => { filteredVersion.value; return filteredBookIds.size })
  /**
   * Bumped every time filteredResults is REBUILT rather than appended to — i.e.
   * whenever a given row index comes to address a different result.
   *
   * Streaming appends leave it alone, because appending never re-addresses the rows
   * already in the list. Consumers that hold a row INDEX across time need this to
   * know when to drop it: the results list pins the rows holding a text selection by
   * index, and a filter change that re-indexes the list underneath those pins would
   * otherwise leave them silently pointing at unrelated search hits.
   */
  const filteredGeneration = ref(0)
  /** Per-book hit counts over the RAW results (the filter panel's tallies). Kept
   *  incrementally: an append adds the new tail's books; a rebuild recounts. The ref is
   *  reassigned to a fresh Map on each update so the panel's watch sees a change. */
  const resultCounts = ref<Map<number, number>>(new Map())

  // How many entries of the raw `results` array have already been folded into
  // `filteredResults` (and into resultCounts). Streaming only ever APPENDS to `results`,
  // so on each flush we filter just the new tail (results.slice(filteredThrough)) and
  // push it — O(batch), not O(total). A criteria change (checkboxes / @ tokens) or a
  // replacement of the raw array (sort finalize, new search, cache restore) resets this
  // to 0 and forces a single full rebuild. This is what keeps a high-frequency word from
  // re-filtering hundreds of thousands of rows on every flush → O(n²) → freeze.
  let filteredThrough = 0
  /** The raw array `filteredThrough` counts into — a different identity means a rebuild. */
  let foldedRaw: FullTextSearchResult[] | null = null

  // ── Core filter logic ────────────────────────────────────────────────────────

  // The union of books matching any @ token, searched by the catalog index's title search
  // (async). null = no restriction (no tokens, or a token too short to search - it matches
  // every book). Resolved in the atFilters watch below; until a new set resolves, the
  // previous one keeps filtering.
  let atFilterBookIds: Set<number> | null = null
  // Bumped on every atFilters change, BEFORE any early return, so a slower earlier
  // resolution can never overwrite a newer one.
  let atFilterGeneration = 0
  /** The @ books' resolution in flight (the search waits for it: they are part of its scope). */
  let atFilterResolving: Promise<unknown> = Promise.resolve()
  /** Bumped when a new @ book set is in place. */
  const atFilterVersion = ref(0)

  /** Book ids matching one @ token ('all' for a token too short to search), or null when stale / unanswered. */
  async function matchBookIds(q: string, isStale: () => boolean): Promise<number[] | null | 'all'> {
    const trimmed = q.trim()
    if (trimmed.length < 2) return 'all'
    return searchBookTitleIds(trimmed, isStale)
  }

  /** Union of the books matching any of the @ tokens (null = every book); undefined when stale. */
  async function resolveAtFilterIds(tokens: string[], isStale: () => boolean): Promise<Set<number> | null | undefined> {
    const perToken = await Promise.all(tokens.map((token) => matchBookIds(token, isStale)))
    if (isStale()) return undefined
    if (perToken.includes('all')) return null
    const union = new Set<number>()
    for (const ids of perToken) for (const id of (ids as number[] | null) ?? []) union.add(id)
    return union
  }

  // The selection's verdict per (source) book of the results, from Core
  // (FilterBooksBySelection), asked only for result books not seen yet. Cleared on every
  // rules change. With no rules nothing is asked: every book is kept.
  const verdicts = new Map<number, boolean>()
  const pendingVerdicts = new Set<number>()
  let verdictGeneration = 0
  /** A criteria change (or a replaced raw set) waits for verdicts: the fold that runs then must rebuild. */
  let needsRebuild = false

  const hasRules = () => catalog.rules.value.size > 0
  /** The selection has narrowed the library (the search bar's filter mark). */
  const filterActive = computed(() => hasRules())

  /** Distinct result books in raw[from..) whose verdict is not held - the ones still pending included. */
  function booksWithoutVerdict(raw: FullTextSearchResult[], from: number): { missing: number[]; waiting: boolean } {
    const missing = new Set<number>()
    let waiting = false
    for (let i = from; i < raw.length; i++) {
      const book = sourceBookOf(raw[i]!.bookId)
      if (verdicts.has(book)) continue
      if (pendingVerdicts.has(book)) waiting = true
      else missing.add(book)
    }
    return { missing: [...missing], waiting }
  }

  async function fetchVerdicts(ids: number[]) {
    const generation = verdictGeneration
    for (const id of ids) pendingVerdicts.add(id)
    let kept: Set<number>
    try {
      kept = new Set(await filterBooksBySelection(ids, catalog.coreRules()))
    } catch (err) {
      // Fails open: a filter that cannot be evaluated hides nothing.
      console.error('[useFullTextSearchFilters] selection filter failed:', err)
      kept = new Set(ids)
    }
    if (generation !== verdictGeneration) return
    for (const id of ids) { pendingVerdicts.delete(id); verdicts.set(id, kept.has(id)) }
    if (pendingVerdicts.size === 0) foldResults()
  }

  /**
   * One search stream's books, fed as its frames arrive (useFullTextSearch): each hits frame's
   * books are KNOWN to pass the selection the stream was run under (Core searched only them), so
   * while that is still the current selection they get their verdict here - no
   * filterBooksBySelection round trip for streamed books. Their category chains come on the
   * stream's follow-up frames (useCatalogFilter.streamChains). Held results being narrowed still
   * ask Core (fetchVerdicts).
   */
  function streamBooks(streamRules: readonly BookSelectionRule[]): StreamBooks {
    const rulesKey = JSON.stringify(streamRules)
    const generation = verdictGeneration
    const chains = catalog.streamChains()
    return {
      hits(hits) {
        const books = new Set<number>()
        for (const hit of hits) books.add(sourceBookOf(hit.bookId))
        chains.expect(books)
        // Only while the stream's selection is still the one shown (a change clears verdicts).
        if (!hasRules() || generation !== verdictGeneration || JSON.stringify(catalog.coreRules()) !== rulesKey) return
        for (const book of books) if (!pendingVerdicts.has(book)) verdicts.set(book, true)
      },
      chains: (rows) => chains.provide(rows),
      end: () => chains.end(),
    }
  }

  /** Adds the hits in raw[from..) to the per-book tallies (a fresh Map, counts carried over). */
  function countInto(raw: FullTextSearchResult[], from: number) {
    const m = from === 0 ? new Map<number, number>() : new Map(resultCounts.value)
    if (from === 0) resetTotals()
    const fresh: number[] = []
    const batch = new Map<number, number>()
    // A note hit counts toward its source book (the tree lists real books only).
    const maxDistance = maxWordDistance()
    for (let i = from; i < raw.length; i++) {
      if ((raw[i]!.wordDistance ?? 0) > maxDistance) continue
      const b = sourceBookOf(raw[i]!.bookId)
      const n = m.get(b)
      if (n === undefined) fresh.push(b)
      m.set(b, (n ?? 0) + 1)
      batch.set(b, (batch.get(b) ?? 0) + 1)
    }
    resultCounts.value = m
    addToTotals(batch)
    // Category tallies need each new result book's chain (thin, only for these books).
    if (fresh.length) {
      const generation = totalsGeneration
      void catalog.requestChains(fresh).then(() => { if (generation === totalsGeneration) tallyArrivedChains() })
    }
  }

  // Hits per category, kept INCREMENTALLY: each counted batch adds its per-book counts into
  // the categories of that book's chain; a book whose chain has not arrived yet waits in
  // `untallied` and is added (with its count so far) when it does. Starts over only when the
  // raw set is recounted from scratch.
  const categoryTotals = shallowRef(new Map<number, number>())
  const untallied = new Set<number>()
  let totalsGeneration = 0

  function resetTotals() {
    totalsGeneration++
    untallied.clear()
    categoryTotals.value = new Map()
  }

  function addChain(totals: Map<number, number>, chain: readonly number[], n: number) {
    for (const id of chain) totals.set(id, (totals.get(id) ?? 0) + n)
  }

  function addToTotals(batch: ReadonlyMap<number, number>) {
    // A fresh Map per change (a copy of the categories with hits, not a re-sum): the panel takes it as a prop, so its identity must change.
    const totals = new Map(categoryTotals.value)
    let changed = false
    for (const [book, n] of batch) {
      if (untallied.has(book)) continue // added in full when its chain arrives
      const chain = catalog.heldChain(book)
      if (chain === undefined) { untallied.add(book); continue }
      if (!chain) continue
      addChain(totals, chain, n)
      changed = true
    }
    if (changed) categoryTotals.value = totals
  }

  function tallyArrivedChains() {
    // A fresh Map per change (a copy of the categories with hits, not a re-sum): the panel takes it as a prop, so its identity must change.
    const totals = new Map(categoryTotals.value)
    let changed = false
    for (const book of [...untallied]) {
      const chain = catalog.heldChain(book)
      if (chain === undefined) continue
      untallied.delete(book)
      if (!chain) continue
      addChain(totals, chain, resultCounts.value.get(book) ?? 0)
      changed = true
    }
    if (changed) categoryTotals.value = totals
  }

  // How far into which raw array resultCounts has counted. The tallies are over the RAW
  // results, so a filter-criteria rebuild (same raw array) leaves them as they are: no
  // recount of the whole set, and no fresh Map making every tree row re-sum its subtree.
  let countedRaw: FullTextSearchResult[] | null = null
  let countedThrough = 0
  function syncCounts(raw: FullTextSearchResult[]) {
    const sameRaw = raw === countedRaw && raw.length >= countedThrough
    if (sameRaw && raw.length === countedThrough) return
    countInto(raw, sameRaw ? countedThrough : 0)
    countedRaw = raw
    countedThrough = raw.length
  }

  // Fold raw results into filteredResults. Two modes:
  //   • rebuild (criteria changed, or the raw array was replaced): filter the whole set
  //     from scratch and assign a fresh array.
  //   • append (streaming growth — the common hot path): filter only the newly-arrived
  //     tail and push it onto the SAME array, so a flush costs O(batch) regardless of
  //     how large the set is — no copy of what is already there.
  // `filteredThrough` records how far into `results` we've already folded. With rules, a
  // fold waits until every book in it has its verdict (asked once per new book).
  function foldResults() {
    const raw = results()
    const mode = !needsRebuild && raw === foldedRaw && raw.length >= filteredThrough ? 'append' : 'rebuild'
    if (mode === 'rebuild') needsRebuild = true
    const from = mode === 'append' ? filteredThrough : 0

    if (hasRules()) {
      const { missing, waiting } = booksWithoutVerdict(raw, from)
      if (missing.length) void fetchVerdicts(missing)
      if (missing.length || waiting) return
    }

    const atIds = atFilterBookIds
    const maxDistance = maxWordDistance()
    const isEffectivelyAll = !atIds && !hasRules() && maxDistance === Number.MAX_SAFE_INTEGER
    const keep = (r: FullTextSearchResult) => {
      if ((r.wordDistance ?? 0) > maxDistance) return false
      const book = sourceBookOf(r.bookId)
      if (hasRules() && !verdicts.get(book)) return false
      return !atIds || atIds.has(book) || atIds.has(r.bookId)
    }

    if (mode === 'append') {
      const list = filteredResults.value
      for (let i = from; i < raw.length; i++) {
        if (!keep(raw[i]!)) continue
        list.push(raw[i]!)
        filteredBookIds.add(sourceBookOf(raw[i]!.bookId))
      }
    } else {
      filteredResults.value = isEffectivelyAll ? raw.slice() : raw.filter(keep)
      filteredBookIds.clear()
      for (const r of filteredResults.value) filteredBookIds.add(sourceBookOf(r.bookId))
      // A rebuild, not an append: every row index may now address a different result.
      filteredGeneration.value++
      needsRebuild = false
    }
    filteredVersion.value++
    filteredThrough = raw.length
    foldedRaw = raw

    // resultCounts (per-book/category tallies) drives ONLY the filter panel, which is
    // rendered solely while it's open. Only raw results not yet counted are tallied (an
    // append's tail; everything after the raw array is replaced). Skipped while the panel
    // is closed — the watch below catches up once when it opens.
    if (isFilterOpen.value) syncCounts(raw)
  }

  /** Criteria changed → full rebuild. */
  function refilter() {
    needsRebuild = true
    foldResults()
  }

  // A smaller word distance filters the held results (and their counts) - no new search.
  watch(maxWordDistance, () => {
    countedRaw = null
    refilter()
    if (isFilterOpen.value) syncCounts(results())
  })

  // A FINISHED selection change (once per job, after its normalize) → verdicts start over,
  // then refilter. Not per rules assignment: normalize may assign several times.
  watch(catalog.selectionVersion, () => {
    verdictGeneration++
    verdicts.clear()
    pendingVerdicts.clear()
    refilter()
  })

  // @ tokens change → resolve their books in the catalog index, then refilter.
  watch(atFilters, async (tokens) => {
    const generation = ++atFilterGeneration
    const isStale = () => generation !== atFilterGeneration
    if (!tokens.length) {
      atFilterBookIds = null
      atFilterVersion.value++
      refilter()
      return
    }
    const resolving = resolveAtFilterIds(tokens, isStale)
    atFilterResolving = resolving
    const ids = await resolving
    if (ids === undefined) return
    atFilterBookIds = ids
    atFilterVersion.value++
    refilter()
  }, { flush: 'sync' })

  /**
   * The @ filter's books, for the search's scope (FTS5 looks only in them): null = no @ filter.
   * Waits for a resolution still in flight - the tokens are set just before a search starts.
   */
  async function atScopeBookIds(): Promise<number[] | null> {
    for (;;) {
      const pending = atFilterResolving
      await pending
      if (pending === atFilterResolving) break
    }
    return atFilterBookIds ? [...atFilterBookIds] : null
  }
  /** The @ books in place now (no waiting), for comparing against the searched scope. */
  function atScopeBookIdsNow(): number[] | null {
    return atFilterBookIds ? [...atFilterBookIds] : null
  }

  // Results changed. During streaming this is a pure append (the SAME array grew by a
  // batch), so we fold just the new tail. A different array means a sort finalize, a new
  // search or a cache restore — that can't be reconciled incrementally, so rebuild.
  watch(resultsVersion, () => {
    const raw = results()
    const replaced = !(raw === foldedRaw && raw.length >= filteredThrough)
    // The raw set was replaced or reset in place (a restarted search refills the same
    // array): the tallies start over too, even if it is counted only later, on open.
    if (replaced) { countedRaw = null; needsRebuild = true }
    foldResults()
  })

  // Panel opened → its per-book counts were skipped while it was closed (see foldResults).
  // Catch up on what arrived meanwhile; while it stays open, foldResults keeps the
  // tallies live, incrementally, on each flush.
  watch(isFilterOpen, (open) => {
    if (open) {
      void catalog.loadTop()
      syncCounts(results())
    }
  })

  // ── Public mutations ─────────────────────────────────────────────────────────

  function setAtFilters(tokens: string[]) {
    atFilters.value = tokens
  }

  /** A book's box: a tree row passes its folder's chain; an @-list row's chain is fetched. */
  function toggleBook(bookId: number, chain?: number[]) {
    void catalog.toggleBook(bookId, chain)
  }

  function toggleCategory(cat: CategoryNode, checked: boolean) {
    catalog.setCategory(cat, checked)
  }

  function checkAll() { catalog.checkAll() }
  function uncheckAll() { catalog.uncheckAll() }
  function checkVisible(ids: number[]) { void catalog.checkVisible(ids) }

  async function handleSearch(q: string) {
    paneNavigation.updateActiveTab({ title: t('fullTextSearch.tabTitleQuery', { q }) })
    await executeSearch(q)
  }

  function handleClearSearch() {
    clearSearch()
    searchQuery.value = ''
    atFilters.value = []
    paneNavigation.updateActiveTab({ title: t('fullTextSearch.tabTitle') })
  }

  async function handleResultClick(result: FullTextSearchResult, openInNewTab = false) {
    // The search bar's toggle picks a plain click's tab, Ctrl/middle-click the other (searchResultOpensNewTab) - in the side
    // panel too, where the current tab is the main area's active tab (openTargetTabId).
    openInNewTab = searchResultOpensNewTab(openInNewTab)
    try {
      // In place, the tab to navigate is the one active NOW: the lookup below awaits,
      // and the active tab may change during that await (same reasoning as AddressBar).
      const title = bookTitleOf({ ...result, bookId: sourceBookOf(result.bookId) })  // a note opens its source book
      const tabIdAtClick = paneNavigation.openTargetTabId

      // A footnote hit (issue #13) opens its SOURCE line, where the viewer shows the note.
      const position = await getLinePosition(sourceLineOf(result.lineId))
      const lineIndex = position?.lineIndex
      const bookId = position?.bookId
      // Nothing opens for a hit whose line cannot be found (a stale index entry).
      if (lineIndex == null || bookId == null) return
      const matchedTerms = matchedTermsOf(result)
      const destination = {
        title,
        route: '/book-view' as const,
        bookId,
        openTocLineIndex: lineIndex,
        openNoteIndex: noteIndexOf(result.lineId) ?? undefined,  // a footnote hit pops its note open
        searchHighlightLineIndex: lineIndex,
        // The book view's search bar opens with the words this hit actually matched (a
        // spelling variant or expansion, in mark order), not the typed query, which may not
        // occur in the book at all. Read with this search's word distance and order.
        // An OR query keeps its own text: its matched words joined would turn into an AND.
        searchHighlightQuery: matchedTerms.length && !executedQuery().includes('|')
          ? matchedTerms.join(' ')
          : executedQuery(),
        searchHighlightMaxWordDistance: maxWordDistance(),
        searchHighlightRequireOrdered: settings.searchRequireOrdered,
        searchHighlightKeepFocus: inSidePanel || undefined,
        // The snippet's first marked word, in the line's raw text: the view lands there.
        // A footnote hit's offsets count in the note, not the line it opens.
        searchHighlightOffset: noteIndexOf(result.lineId) == null ? result.snippetMarks?.[0] : undefined,
        // The snippet's marked words: the opened line marks just these, as the snippet did.
        searchHighlightMarks: noteIndexOf(result.lineId) == null ? snippetMarkRanges(result) : undefined,
        // Use the concrete matched terms from FtsLib (includes fuzzy/wildcard expansions)
        // rather than splitting the raw query, so the book view highlights the actual
        // words that appeared in the line.
        searchHighlightTerms: matchedTerms.length
          ? matchedTerms
          : executedQuery().trim().split(/\s+/).filter(Boolean),
      }
      // A new tab is opened only NOW, complete with its book and line: a tab opened
      // before the lookup was a book view with no book — mounted once empty, then
      // again for the book — and stayed an empty tab for good when the lookup found
      // nothing.
      if (openInNewTab) paneNavigation.openTab(destination)
      // The nonce remounts the book view when the target tab already shows THIS book (a
      // result opened from the side panel beside it): same tab, same book id, so without it
      // the view never re-reads the line to land on.
      else tabStore.updateTab(tabIdAtClick, { ...destination, navNonce: tabStore.nextNavNonce() })
    } catch (err) {
      console.error('[useFullTextSearchFilters] failed to open result:', err)
    }
  }

  return {
    streamBooks,
    atFilterVersion,
    atScopeBookIds,
    atScopeBookIdsNow,
    searchQuery,
    isFilterOpen,
    catalog,
    filterActive,
    atFilters,
    filteredResults,
    filteredVersion,
    filteredCount,
    filteredBookCount,
    filteredGeneration,
    resultCounts,
    categoryTotals,
    setAtFilters,
    toggleBook,
    toggleCategory,
    checkAll,
    uncheckAll,
    checkVisible,
    handleSearch,
    handleClearSearch,
    handleResultClick,
  }
}
