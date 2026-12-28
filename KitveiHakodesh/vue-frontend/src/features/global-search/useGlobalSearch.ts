/**
 * Unified quick search across three sources, shared by the home page's hero
 * search bar and the title bar's AddressBar. Each source is its OWN service call (`globalSearch`
 * with `sources`, Core GlobalQuickSearch), shown the moment it lands in the order the query's
 * prefix asks for, so a slow source (the file index) never holds the others back (issue #445):
 *   1. Book catalog — the catalog TOC index, the SAME engine the catalog
 *      page uses (see useBookCatalogSearch): book-title docs and full-TOC-path
 *      docs are searched together and come back ranked. Level-0 hits become the
 *      book results, level 1+ the TOC results shown below them.
 *
 *      This used to be an instant in-memory inverted-index match over titles,
 *      with a TOC-heuristics fallback. That index applied only a two-rule
 *      frontend normalizer, so it could not resolve the abbreviations the
 *      backend expands (ט"ז → its full title) — the same query answered
 *      differently here and on the catalog page. Routing both through one
 *      engine is what keeps them consistent; do not reintroduce a parallel
 *      frontend matcher. The old in-memory index is deleted; title-only
 *      lookups use the index's title search (book-catalog/bookTitleSearch.ts).
 *   2. Document Locator (file system)
 *   3. HebrewBooks
 *
 * They were once one merged call; a stuck file search then froze the whole dropdown (#445).
 *
 * A source that is not ready (an index still building) never holds the others
 * back: the answer says so and the dropdown shows a placeholder pill for it
 * (reported through composables/useSearchIndexStatus). When the file index
 * finishes building, the query on screen is searched again.
 *
 * Min query length: 2 chars. ONE debounce (DEBOUNCE_MS) for the whole search.
 * Each source is capped at MAX_RESULTS_PER_SOURCE items in the dropdown.
 *
 * Source-priority prefixes (stripped before searching):
 *   HebrewBooks first: היברו, היברובוקס, היברו בוקס, \ (single backslash)
 *   Files first:       מחשב, קובץ, \\ (double backslash)
 *   English aliases, accepted in both UI languages, case-insensitive, and only
 *   as a whole word (followed by a colon, space or end):
 *     HebrewBooks first: hebrewbooks, hebrew books, hb
 *     Files first:       file, files, pc, computer
 *   The backslash shorthands also work as a suffix: "query\" and "query\\".
 *   Default (no prefix): catalog first
 *
 * "תוספים" also puts files first, but it is a term rather than a prefix — see
 * features/local-file-search/otzariaAddins.ts, which owns the addin rules the
 * file-search page and this composable share.
 */

import { ref, shallowReactive, watch } from 'vue'
import { refDebounced } from '@vueuse/core'
import type { HebrewBook } from '@/features/hebrewbooks/hebrewBooksCatalog'
import { normalizeAddinQuery, queryTargetsAddins } from '@/features/local-file-search/otzariaAddins'
import {
  GLOBAL_SEARCH_SEGMENT,
  globalSearch,
  globalSearchRows,
  type FileSystemSearchHit,
  type GlobalSearchResponse,
  type GlobalSearchRow,
} from '@/webview-host/bridge'
import { summaryBook, type SearchBook } from '@/stores/bookSummaries'
import { parseBookAddress } from '@/layout/addressBarPath'
import { useSettingsStore } from '@/stores/settingsStore'
import type { TocFsItem } from '@/features/book-catalog/useBookCatalogSearch'
import {
  reportCatalogTocSearchResponse,
  reportLocalFileSearchFailure,
  reportSearchIndexStatus,
  useSearchIndexStatus,
} from '@/composables/useSearchIndexStatus'

// ─── Types ────────────────────────────────────────────────────────────────────

export interface CatalogSearchResult {
  source: 'catalog'
  /** Its title, authors and path load when the row renders (stores/bookSummaries). */
  book: SearchBook
}

export interface HebrewBooksSearchResult {
  source: 'hebrewbooks'
  book: HebrewBook
}

export interface FileSearchResult {
  source: 'files'
  fileName: string
  fullPath: string
  /** Non-empty only for Otzaria addin entry points. Value is "תוסף אוצריא: {name}". */
  addinName: string
  /** Hebrew name to show instead of the file name (Torat Emet books). */
  displayName?: string
  /** Folder line with Hebrew folder names (Torat Emet books); '' = show fullPath. */
  displayPath?: string
}

export type GlobalSearchResult = CatalogSearchResult | HebrewBooksSearchResult | FileSearchResult

export type SearchSourcePriority = 'catalog' | 'hebrewbooks' | 'files'

// ─── Constants ────────────────────────────────────────────────────────────────

const MIN_QUERY_LENGTH = 2
/** No wait after a keystroke: every source is local, a newer search supersedes an older one
 *  (`generation`; the service's superseded flag), so each keystroke searches at once. */
const DEBOUNCE_MS = 0

/** Poll interval while the service is still building the catalog TOC index
 *  (first start after a seforim-DB change) — search stays in its loading state. */
const INDEX_NOT_READY_RETRY_MS = 1200
/** Re-issue delay when a request was cancelled server-side by a newer one. */
const SUPERSEDED_RETRY_MS = 150

// Prefixes that shift which source appears first in the dropdown.
// Matched against the beginning of the normalized query (after stripping spaces).
// The backslash shorthands (\\ for files, \ for HebrewBooks) also match at the
// end of the query, and are checked before the Hebrew word prefixes so the
// longer one (\\) is matched first.
const HEBREWBOOKS_PREFIXES = ['היברו בוקס', 'היברובוקס', 'היברו']
const FILES_PREFIXES = ['מחשב', 'קובץ']
// English aliases: whole-word only, so an English file name such as "filename"
// or "hbx" is never mistaken for a prefix. One anchored regex test each.
const HEBREWBOOKS_PREFIX_EN = /^(?:hebrew\s*books|hb)(?=[\s:]|$)/i
const FILES_PREFIX_EN = /^(?:files?|pc|computer)(?=[\s:]|$)/i
const HEBREWBOOKS_SHORTHAND = '\\'
const FILES_SHORTHAND = '\\\\'

// ─── Prefix detection ────────────────────────────────────────────────────────

interface ParsedQuery {
  priority: SearchSourcePriority
  /** The query after the prefix has been removed, trimmed. */
  effectiveQuery: string
}

function stripPrefixFromQuery(trimmed: string, prefix: string): string {
  const afterPrefix = trimmed.slice(prefix.length)
  // Allow an optional colon (with surrounding spaces) after the prefix
  return afterPrefix.replace(/^\s*:\s*/, '').trim()
}

function stripShorthandFromQuery(trimmed: string): string {
  // A shorthand may appear at both ends; strip both so no stray backslash
  // leaks into the search terms. Colon handling matches stripPrefixFromQuery.
  return trimmed.replace(/^\\+|\\+$/g, '').replace(/^\s*:\s*/, '').trim()
}

export function parseQueryPrefix(rawQuery: string): ParsedQuery {
  const trimmed = rawQuery.trim()

  // Check the backslash shorthands first, as prefix or suffix — \\ (files)
  // before \ (HebrewBooks) so the longer match wins when the user types two
  // backslashes at either end.
  if (trimmed.startsWith(FILES_SHORTHAND) || trimmed.endsWith(FILES_SHORTHAND)) {
    return { priority: 'files', effectiveQuery: stripShorthandFromQuery(trimmed) }
  }
  if (trimmed.startsWith(HEBREWBOOKS_SHORTHAND) || trimmed.endsWith(HEBREWBOOKS_SHORTHAND)) {
    return { priority: 'hebrewbooks', effectiveQuery: stripShorthandFromQuery(trimmed) }
  }

  for (const prefix of HEBREWBOOKS_PREFIXES) {
    if (trimmed.startsWith(prefix)) {
      return { priority: 'hebrewbooks', effectiveQuery: stripPrefixFromQuery(trimmed, prefix) }
    }
  }
  for (const prefix of FILES_PREFIXES) {
    if (trimmed.startsWith(prefix)) {
      return { priority: 'files', effectiveQuery: stripPrefixFromQuery(trimmed, prefix) }
    }
  }
  const hebrewBooksEn = HEBREWBOOKS_PREFIX_EN.exec(trimmed)
  if (hebrewBooksEn) {
    return { priority: 'hebrewbooks', effectiveQuery: stripPrefixFromQuery(trimmed, hebrewBooksEn[0]) }
  }
  const filesEn = FILES_PREFIX_EN.exec(trimmed)
  if (filesEn) {
    return { priority: 'files', effectiveQuery: stripPrefixFromQuery(trimmed, filesEn[0]) }
  }
  // "תוספים" also puts files first, but it is a search TERM rather than a prefix —
  // the file search rewrites it to the index's addin prefix, so it must survive here.
  if (queryTargetsAddins(trimmed)) {
    return { priority: 'files', effectiveQuery: trimmed }
  }
  return { priority: 'catalog', effectiveQuery: trimmed }
}

// ─── Composable ───────────────────────────────────────────────────────────────

/** One row of the dropdown's search list, as the page keeps it (bare data; shown, then dropped). */
export type SearchRow =
  | { kind: 'book'; bookId: number; exact?: boolean }
  | { kind: 'toc'; item: TocFsItem; exact?: boolean }
  | { kind: 'hebrewbooks'; book: HebrewBook }
  | { kind: 'file'; file: FileSearchResult }

/** The segments in display order, per source priority (0 catalog, 1 HebrewBooks, 2 files, 3 add-ins). */
const SEGMENT_ORDER: Record<SearchSourcePriority, number[]> = {
  catalog: [0, 2, 3, 1],
  hebrewbooks: [1, 0, 2, 3],
  files: [2, 3, 0, 1],
}
const ALL_SEGMENTS_MASK = 15
/** Catalog rows found only through another form of a typed word (Core GlobalQuickSearchSegment.CatalogAdded):
 *  always last, whatever the priority, so they move no other row down. Shown with the catalog's pill. */
const CATALOG_ADDED_SEGMENT = 4
/** Rows asked for per fetch, at least; and how far around the viewport rows are kept before being dropped. */
const FETCH_CHUNK = 60
const KEEP_AROUND = 240

/** The three service calls of one search: each runs one source and answers on its own. */
const SOURCES = [
  { bits: 1 << 0 }, // catalog
  { bits: 1 << 1 }, // HebrewBooks
  { bits: (1 << 2) | (1 << 3) }, // files + add-ins (one file search)
] as const
/** The call (index into SOURCES) that answers a segment. */
const SOURCE_OF_SEGMENT = [0, 1, 2, 2, 0]

/** One source's answer: its open search in the service, its segments' counts, and its first rows. */
interface SourceAnswer {
  searchId: string
  counts: number[]
  /** The source's rows from 0 over `firstRowsMask`, in segment order. */
  firstRows: GlobalSearchRow[]
  firstRowsMask: number
}

interface SearchState {
  /** Per SOURCES entry; null = not answered (yet). */
  answers: (SourceAnswer | null)[]
  /** Rows the page puts before the service's list (a pasted address's book). */
  leadRows: SearchRow[]
}

const EMPTY_STATE: SearchState = { answers: [null, null, null], leadRows: [] }

function toFileResult(item: FileSystemSearchHit): FileSearchResult {
  return {
    source: 'files',
    fileName: item.fileName,
    fullPath: item.path ? `${item.path}\\${item.fileName}` : item.fileName,
    addinName: item.addinName ?? '',
    displayName: item.displayName ?? '',
    displayPath: item.displayFolder ? `${item.displayFolder}\\${item.fileName}` : '',
  }
}

/** A wire row as the page's row. Its book's details load when the row renders (stores/bookSummaries). */
function toSearchRow(row: GlobalSearchRow): SearchRow | null {
  if (row.kind === GLOBAL_SEARCH_SEGMENT.catalog) {
    if (row.level === 0) return { kind: 'book', bookId: row.bookId, exact: row.exact }
    const tocPath = row.tocPath
    return {
      kind: 'toc',
      item: {
        uid: `toc-${row.bookId}-${row.treeOrder}`,
        kind: 'toc',
        book: summaryBook(row.bookId),
        tocEntryId: 0,
        // Navigation is line-based.
        tocLineIndex: row.lineIndex >= 0 ? row.lineIndex : null,
        tocTitle: tocPath.split(' / ').pop() ?? tocPath,
        tocPath,
      },
      exact: row.exact,
    }
  }
  if (row.kind === GLOBAL_SEARCH_SEGMENT.hebrewBooks) return row.hebrewBook ? { kind: 'hebrewbooks', book: row.hebrewBook } : null
  return row.file ? { kind: 'file', file: toFileResult(row.file) } : null
}

export function useGlobalSearch(searchQuery: ReturnType<typeof ref<string>>) {
  const settingsStore = useSettingsStore()

  const sourcePriority = ref<SearchSourcePriority>('catalog')
  /** Some source's call is still in flight. */
  const isLoading = ref(false)
  /** How many rows the list has: the page's lead rows plus the service's, over the shown segments. */
  const total = ref(0)
  /** Changes when a different list replaces the shown one (a new search, another segment pick): the scroller's key. */
  const listVersion = ref(0)
  /** Bit n = segment n shown; 0 = all. Set from the dropdown's pills. */
  const segmentMask = ref(0)
  const effectiveMask = () => (segmentMask.value === 0 ? ALL_SEGMENTS_MASK : segmentMask.value)

  // Bare data only: each source's counts and the rows around the viewport. Everything else stays in
  // the service and is read by range when the scroller asks, then dropped when it scrolls away.
  let shown: SearchState = EMPTY_STATE
  const rows = shallowReactive(new Map<number, SearchRow>())

  // When the dropdown has keyboard focus the user is scrolling through results.
  // Applying a new list at that point would move the highlight's row. Pause until the next keystroke.
  const isPaused = ref(false)
  let pending: SearchState | null = null

  function pause() {
    isPaused.value = true
  }

  function resume() {
    isPaused.value = false
    if (pending !== null) { show(pending); pending = null }
  }

  function countOf(segment: number): number {
    return shown.answers[SOURCE_OF_SEGMENT[segment]!]?.counts[segment] ?? 0
  }

  /** The shown segments in display order, each with where it starts in the list (after the lead rows). */
  function layout(): { segment: number; start: number; count: number }[] {
    const mask = effectiveMask()
    const out: { segment: number; start: number; count: number }[] = []
    let start = shown.leadRows.length
    for (const segment of [...SEGMENT_ORDER[sourcePriority.value], CATALOG_ADDED_SEGMENT]) {
      const pill = segment === CATALOG_ADDED_SEGMENT ? GLOBAL_SEARCH_SEGMENT.catalog : segment
      if (!(mask & (1 << pill))) continue
      const count = countOf(segment)
      out.push({ segment, start, count })
      start += count
    }
    return out
  }

  /** Puts the first rows every answered source sent where its segments sit now. */
  function placeFirstRows() {
    rows.clear()
    shown.leadRows.forEach((row, i) => rows.set(i, row))
    const mask = effectiveMask()
    const segments = layout()
    shown.answers.forEach((answer, source) => {
      if (!answer || answer.firstRowsMask !== (mask & SOURCES[source]!.bits)) return
      // The source's first rows run over its shown segments in display order.
      let k = 0
      for (const { segment, start, count } of segments) {
        if (SOURCE_OF_SEGMENT[segment] !== source) continue
        for (let i = 0; i < count && k < answer.firstRows.length; i++, k++) {
          const row = toSearchRow(answer.firstRows[k]!)
          if (row) rows.set(start + i, row)
        }
      }
    })
    const last = segments[segments.length - 1]
    total.value = last ? last.start + last.count : shown.leadRows.length
  }

  /** Puts a list on screen in one step: counts, first rows and key change together, so the dropdown draws once. */
  function show(state: SearchState) {
    shown = state
    placeFirstRows()
    listVersion.value++
  }

  // Each source's answer shows as it lands (an older search's is dropped by `generation`), always in
  // the priority order the query asks for (\ HebrewBooks first, \\ files first, else the catalog).
  function apply(state: SearchState) {
    if (isPaused.value) { pending = state; return }
    show(state)
  }

  // Newer searches bump this; an older answer that lands later is discarded.
  let generation = 0
  // The current search's state, filled as its sources answer.
  let current: SearchState = EMPTY_STATE
  // The query the current search runs (applied the moment its first source lands).
  let currentQuery: string | null = null
  // The effective query whose results are currently applied (null when cleared).
  // refDebounced writes debouncedQuery with a plain assignment, so re-typing the SAME
  // text within the debounce window is a no-op write that fires no watcher. Without
  // this, clearing on a sub-minimum query and then restoring the previous text would
  // leave the dropdown permanently empty. Compared against, not watched.
  let appliedQuery: string | null = null

  const debouncedQuery = refDebounced(searchQuery, DEBOUNCE_MS)

  const fileIndexStatus = useSearchIndexStatus('localFiles')
  const catalogIndexStatus = useSearchIndexStatus('catalogToc')
  // Set while this composable itself moves the file index to 'ready', so the watcher below
  // does not answer its own report with a second search.
  let isReportingFilesReady = false

  /** What the file part of an answer says about the file index, reported for the placeholder pill. */
  function reportFileIndex(response: GlobalSearchResponse): void {
    if (response.filesNotReady) {
      const percent = response.filesProgressPercent ?? -1
      reportSearchIndexStatus('localFiles', { kind: 'building', progressPercent: percent >= 0 ? percent : null })
    } else if (response.filesError) {
      void reportLocalFileSearchFailure()
    } else if (fileIndexStatus.status.value.kind !== 'ready') {
      isReportingFilesReady = true
      reportSearchIndexStatus('localFiles', { kind: 'ready' })
      isReportingFilesReady = false
    }
  }

  /** One source's answer lands: the current search gets it and the list shows it. */
  function land(mine: number, source: number, answer: SourceAnswer) {
    if (mine !== generation) return
    appliedQuery = currentQuery
    const answers = current.answers.slice()
    answers[source] = answer
    current = { answers, leadRows: current.leadRows }
    apply(current)
  }

  const answerOf = (response: GlobalSearchResponse, mask: number): SourceAnswer =>
    ({ searchId: response.searchId, counts: response.counts, firstRows: response.firstRows, firstRowsMask: mask })

  type Ask = (sourceBits: number) => Promise<GlobalSearchResponse>

  /** The catalog's call: retried while its index builds or a newer call raced it. */
  async function searchCatalog(mine: number, ask: Ask) {
    const bits = SOURCES[0].bits
    for (;;) {
      const mask = effectiveMask() & bits
      const response = await ask(bits)
      if (mine !== generation) return
      const catalog = response.catalog
      reportCatalogTocSearchResponse(catalog)
      // A hard failure (index missing or unreadable, or no seforim DB) is terminal -
      // retrying it would poll forever and hold the spinner on for the life of the query.
      if (catalog.error || catalog.dbMissing || catalog.buildFailure || (catalog.ready && !catalog.superseded)) {
        land(mine, 0, answerOf(response, mask))
        return
      }
      // Not ready (index still building): keep polling slowly. Superseded: re-issue promptly.
      if (!catalog.superseded) land(mine, 0, answerOf(response, mask))
      await new Promise((resolve) => setTimeout(resolve, catalog.superseded ? SUPERSEDED_RETRY_MS : INDEX_NOT_READY_RETRY_MS))
      if (mine !== generation) return
    }
  }

  /** HebrewBooks' or the files' call: one answer (a superseded one is asked again). */
  async function searchOther(mine: number, source: 1 | 2, ask: Ask) {
    const bits = SOURCES[source].bits
    for (;;) {
      const mask = effectiveMask() & bits
      const response = await ask(bits)
      if (mine !== generation) return
      if (response.catalog.superseded) {
        await new Promise((resolve) => setTimeout(resolve, SUPERSEDED_RETRY_MS))
        if (mine !== generation) return
        continue
      }
      if (source === 2) reportFileIndex(response)
      land(mine, source, answerOf(response, mask))
      return
    }
  }

  /**
   * Run one search as THREE service calls - the catalog, HebrewBooks and the files - each shown the
   * moment it lands, so a slow or stuck source (the file index, issue #445) never holds the others
   * back. Nothing is capped; the rows beyond the first window are read by range (ensureRows).
   */
  async function runSearch(effectiveQuery: string): Promise<void> {
    const mine = ++generation

    isLoading.value = true
    // A pasted address-bar address (category\book\section): search for the book and
    // section words, and put that book first.
    const address = await parseBookAddress(effectiveQuery)
    if (mine !== generation) return
    const engineQuery = address
      ? `${address.book.title} ${address.tocPath.replace(/[\\/]/g, ' ')}`.replace(/\s+/g, ' ').trim()
      : effectiveQuery
    currentQuery = effectiveQuery
    current = { answers: [null, null, null], leadRows: address ? [{ kind: 'book', bookId: address.book.id }] : [] }
    const localFolder = settingsStore.hebrewBooksLocalFolder || undefined
    const fileQuery = normalizeAddinQuery(effectiveQuery)
    const ask: Ask = (sourceBits) => globalSearch(
      engineQuery, fileQuery, localFolder, SEGMENT_ORDER[sourcePriority.value], effectiveMask() & sourceBits, sourceBits,
    )
    const settle = (source: number, work: Promise<void>) => work.catch(() => {
      if (mine !== generation) return
      if (source === 0) reportSearchIndexStatus('catalogToc', { kind: 'unavailable', reason: 'serviceError' })
      land(mine, source, { searchId: '', counts: [0, 0, 0, 0], firstRows: [], firstRowsMask: 0 })
    })
    // A source the pills hide is not searched at all (a hidden slow source never costs anything).
    const wanted = (source: number) => (effectiveMask() & SOURCES[source]!.bits) !== 0
    await Promise.all([
      wanted(0) ? settle(0, searchCatalog(mine, ask)) : null,
      wanted(1) ? settle(1, searchOther(mine, 1, ask)) : null,
      wanted(2) ? settle(2, searchOther(mine, 2, ask)) : null,
    ])
    if (mine === generation) {
      appliedQuery = effectiveQuery
      isLoading.value = false
    }
  }

  function searchAgain() {
    const { effectiveQuery } = parseQueryPrefix(searchQuery.value ?? '')
    if (effectiveQuery.length >= MIN_QUERY_LENGTH) void runSearch(effectiveQuery)
  }

  /** The row at `index`, when it has been read and not dropped yet (reactive: the row appears when it lands). */
  function rowAt(index: number): SearchRow | null {
    return rows.get(index) ?? null
  }

  /**
   * The scroller's row source: reads the rows [start, end) it is about to mount from the service
   * (at least a chunk, so a steady scroll finds the next rows waiting), each segment from its own
   * source's open search, and drops the rows that lie far from the viewport.
   */
  async function ensureRows(start: number, end: number): Promise<void> {
    const state = shown
    const last = Math.min(end, total.value)
    let first = -1
    for (let i = Math.max(0, start); i < last; i++) if (!rows.has(i)) { first = i; break }
    if (first < 0) return
    const want = Math.min(total.value, Math.max(end, first + FETCH_CHUNK))
    const mask = effectiveMask()
    const reads: Promise<void>[] = []
    for (const { segment, start: segStart, count } of layout()) {
      const from = Math.max(first, segStart), to = Math.min(want, segStart + count)
      if (from >= to) continue
      const id = state.answers[SOURCE_OF_SEGMENT[segment]!]?.searchId
      if (!id) continue
      reads.push(globalSearchRows(id, 1 << segment, from - segStart, to - segStart).then((read) => {
        if (state !== shown || mask !== effectiveMask()) return
        if (!read.found) { searchAgain(); return }
        read.rows.forEach((wire, k) => {
          const row = toSearchRow(wire)
          if (row) rows.set(from + k, row)
        })
      }))
    }
    await Promise.all(reads)
    const lead = shown.leadRows.length
    for (const index of [...rows.keys()]) {
      if (index >= lead && (index < start - KEEP_AROUND || index > end + KEEP_AROUND)) rows.delete(index)
    }
  }

  /** The dropdown's pills pick which segments the list shows: the same open searches, read over another mask. */
  function setSegmentMask(mask: number) {
    if (mask === segmentMask.value) return
    // A pill showing a source this search skipped while hidden: search again with it.
    const unsearched = shown.answers.some((answer, source) => !answer && (mask === 0 ? ALL_SEGMENTS_MASK : mask) & SOURCES[source]!.bits)
    segmentMask.value = mask
    if (unsearched && appliedQuery !== null) { searchAgain(); return }
    placeFirstRows()
    listVersion.value++
  }

  function clearInstantly() {
    generation++
    appliedQuery = null
    pending = null
    current = EMPTY_STATE
    apply(EMPTY_STATE)
    isLoading.value = false
  }

  // Priority prefixes drive the order of the rows and must stay instant - only the
  // search itself is debounced.
  watch(
    searchQuery,
    (rawQuery) => {
      const { priority, effectiveQuery } = parseQueryPrefix(rawQuery ?? '')
      sourcePriority.value = priority

      // Instant clear so an emptied/too-short input doesn't keep showing stale
      // results for the debounce interval.
      if (effectiveQuery.length < MIN_QUERY_LENGTH) {
        clearInstantly()
        return
      }

      // Back above the minimum. If the debounced ref already holds this exact
      // query, its next write is a no-op and the search watcher will not fire -
      // so run it here instead. (Typing "ab", then one char, then "ab" again
      // within the debounce window.)
      if (
        appliedQuery === null &&
        parseQueryPrefix(debouncedQuery.value ?? '').effectiveQuery === effectiveQuery
      ) {
        void runSearch(effectiveQuery)
      }
    },
    { immediate: true },
  )

  watch(
    debouncedQuery,
    (rawQuery) => {
      const { effectiveQuery } = parseQueryPrefix(rawQuery ?? '')
      if (effectiveQuery.length < MIN_QUERY_LENGTH) {
        clearInstantly()
        return
      }
      void runSearch(effectiveQuery)
    },
    { immediate: true },
  )

  // The file index finished building while a query is on screen: the files its pill was
  // waiting for exist now, so ask again (the pill goes away with the answer).
  watch(
    () => fileIndexStatus.status.value.kind,
    (kind, previous) => {
      if (isReportingFilesReady || kind !== 'ready' || previous !== 'building') return
      searchAgain()
    },
  )

  function clearResults() {
    generation++
    appliedQuery = null
    pending = null
    current = EMPTY_STATE
    apply(EMPTY_STATE)
    isLoading.value = false
    sourcePriority.value = 'catalog'
  }

  const hasAnyResults = () => total.value > 0

  // An unavailable or still-building index has no results, but its pill has something to
  // say - the dropdown must open to show it.
  const hasIndexFailureToShow = () =>
    catalogIndexStatus.isUnavailable.value || fileIndexStatus.isUnavailable.value

  const isLoadingAny = () => isLoading.value

  return {
    sourcePriority,
    isLoading,
    total,
    listVersion,
    segmentMask,
    rowAt,
    ensureRows,
    setSegmentMask,
    hasAnyResults,
    hasIndexFailureToShow,
    isLoadingAny,
    clearResults,
    pause,
    resume,
  }
}
