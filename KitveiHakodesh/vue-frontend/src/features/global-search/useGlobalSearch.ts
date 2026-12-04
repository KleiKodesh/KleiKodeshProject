/**
 * Unified quick search across three sources, shared by the home page's hero
 * search bar and the title bar's AddressBar. ONE service call (`globalSearch`,
 * Core GlobalQuickSearch) answers all three, so the dropdown draws once per query:
 *   1. Book catalog — the Lucene catalog TOC index, the SAME engine the catalog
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
 * The three used to be separate calls on separate debounces, each writing its own
 * list when it landed - one keystroke changed the dropdown up to three times, and
 * it jittered. Now all four lists are written in one tick.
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
/** The dropdown's list redraws at most this often while answers keep arriving. */
const UI_UPDATE_MS = 120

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
  | { kind: 'book'; bookId: number }
  | { kind: 'toc'; item: TocFsItem }
  | { kind: 'hebrewbooks'; book: HebrewBook }
  | { kind: 'file'; file: FileSearchResult }

/** The segments in display order, per source priority (0 catalog, 1 HebrewBooks, 2 files, 3 add-ins). */
const SEGMENT_ORDER: Record<SearchSourcePriority, number[]> = {
  catalog: [0, 2, 3, 1],
  hebrewbooks: [1, 0, 2, 3],
  files: [2, 3, 0, 1],
}
const ALL_SEGMENTS_MASK = 15
/** Rows asked for per fetch, at least; and how far around the viewport rows are kept before being dropped. */
const FETCH_CHUNK = 60
const KEEP_AROUND = 240

interface SearchState {
  searchId: string
  counts: number[]
  /** The rows of the service's list from 0, read with `firstRowsMask`. */
  firstRows: GlobalSearchRow[]
  firstRowsMask: number
  /** Rows the page puts before the service's list (a pasted address's book). */
  leadRows: SearchRow[]
}

const EMPTY_STATE: SearchState = { searchId: '', counts: [0, 0, 0, 0], firstRows: [], firstRowsMask: ALL_SEGMENTS_MASK, leadRows: [] }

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
    if (row.level === 0) return { kind: 'book', bookId: row.bookId }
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
    }
  }
  if (row.kind === GLOBAL_SEARCH_SEGMENT.hebrewBooks) return row.hebrewBook ? { kind: 'hebrewbooks', book: row.hebrewBook } : null
  return row.file ? { kind: 'file', file: toFileResult(row.file) } : null
}

export function useGlobalSearch(searchQuery: ReturnType<typeof ref<string>>) {
  const settingsStore = useSettingsStore()

  const sourcePriority = ref<SearchSourcePriority>('catalog')
  /** A search is in flight (one call answers every source, so there is one flag). */
  const isLoading = ref(false)
  /** How many rows the list has: the page's lead rows plus the service's, over the shown segments. */
  const total = ref(0)
  /** Changes when a different list replaces the shown one (a new search, another segment pick): the scroller's key. */
  const listVersion = ref(0)
  /** Bit n = segment n shown; 0 = all. Set from the dropdown's pills. */
  const segmentMask = ref(0)
  const effectiveMask = () => (segmentMask.value === 0 ? ALL_SEGMENTS_MASK : segmentMask.value)

  // Bare data only: the counts and the rows around the viewport. Everything else stays in the
  // service and is read by range when the scroller asks, then dropped when it scrolls away.
  let searchId = ''
  let counts = [0, 0, 0, 0]
  let leadRows: SearchRow[] = []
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

  function serviceTotal(): number {
    const mask = effectiveMask()
    let sum = 0
    for (let segment = 0; segment < counts.length; segment++) if (mask & (1 << segment)) sum += counts[segment] ?? 0
    return sum
  }

  /** Puts a whole list on screen in one step: counts, first rows and key change together, so the dropdown draws once. */
  function show(state: SearchState) {
    searchId = state.searchId
    counts = state.counts
    leadRows = state.leadRows
    rows.clear()
    leadRows.forEach((row, i) => rows.set(i, row))
    if (state.firstRowsMask === effectiveMask()) {
      state.firstRows.forEach((wire, i) => {
        const row = toSearchRow(wire)
        if (row) rows.set(leadRows.length + i, row)
      })
    }
    total.value = leadRows.length + serviceTotal()
    listVersion.value++
  }

  // The search runs on every keystroke; the LIST on screen updates at most once per UI_UPDATE_MS
  // (first answer at once, then the newest answer when the interval is up), so fast typing does not
  // redraw the dropdown on every answer.
  let uiTimer: ReturnType<typeof setTimeout> | undefined
  let uiLatest: SearchState | null = null
  let lastShownAt = 0

  function cancelUiTimer() {
    if (uiTimer !== undefined) clearTimeout(uiTimer)
    uiTimer = undefined
    uiLatest = null
  }

  function showNow(state: SearchState) {
    lastShownAt = performance.now()
    show(state)
  }

  function apply(state: SearchState, immediate = false) {
    if (isPaused.value) { cancelUiTimer(); pending = state; return }
    if (immediate) { cancelUiTimer(); showNow(state); return }
    const wait = UI_UPDATE_MS - (performance.now() - lastShownAt)
    if (wait <= 0 && uiTimer === undefined) { showNow(state); return }
    uiLatest = state
    uiTimer ??= setTimeout(() => {
      uiTimer = undefined
      const latest = uiLatest
      uiLatest = null
      if (latest === null) return
      if (isPaused.value) pending = latest
      else showNow(latest)
    }, Math.max(0, wait))
  }

  // Newer searches bump this; an older answer that lands later is discarded.
  let generation = 0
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

  function stateOf(response: GlobalSearchResponse, lead: SearchRow[], mask: number): SearchState {
    return { searchId: response.searchId, counts: response.counts, firstRows: response.firstRows, firstRowsMask: mask, leadRows: lead }
  }

  /**
   * Run one search - ONE service call answering the catalog, HebrewBooks and the files - and put
   * its list on screen in one step, unless a newer search has started meanwhile. A source that is
   * not ready never holds the others back: its pill says so. Nothing is capped; the rows beyond
   * the first window are read by range as the list scrolls (ensureRows).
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
    const lead: SearchRow[] = address ? [{ kind: 'book', bookId: address.book.id }] : []
    const localFolder = settingsStore.hebrewBooksLocalFolder || undefined
    try {
      // Retry while the catalog index is still building - a newer search supersedes the loop.
      for (;;) {
        const mask = effectiveMask()
        const response = await globalSearch(
          engineQuery, normalizeAddinQuery(effectiveQuery), localFolder, SEGMENT_ORDER[sourcePriority.value], segmentMask.value,
        )
        if (mine !== generation) return
        const catalog = response.catalog
        reportCatalogTocSearchResponse(catalog)
        reportFileIndex(response)

        // A hard failure (index missing or unreadable, or no seforim DB) is terminal -
        // retrying it would poll forever and hold the spinner on for the life of the query.
        if (catalog.error || catalog.dbMissing || catalog.buildFailure) {
          apply(stateOf(response, lead, mask))
          appliedQuery = effectiveQuery
          break
        }
        if (catalog.ready && !catalog.superseded) {
          apply(stateOf(response, lead, mask))
          appliedQuery = effectiveQuery
          break
        }
        // Not ready (index still building): show what the other sources found now, keep polling slowly.
        // Superseded (requests raced on the pipe): re-issue promptly, nothing to show yet.
        if (!catalog.superseded) apply(stateOf(response, lead, mask))
        await new Promise((resolve) =>
          setTimeout(resolve, catalog.superseded ? SUPERSEDED_RETRY_MS : INDEX_NOT_READY_RETRY_MS),
        )
        if (mine !== generation) return
      }
    } catch {
      if (mine === generation) {
        reportSearchIndexStatus('catalogToc', { kind: 'unavailable', reason: 'serviceError' })
        apply(EMPTY_STATE)
        appliedQuery = effectiveQuery
      }
    } finally {
      if (mine === generation) isLoading.value = false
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
   * (at least a chunk, so a steady scroll finds the next rows waiting) and drops the rows that lie
   * far from the viewport. Resolves when the rows are in; a search the service no longer holds is run again.
   */
  async function ensureRows(start: number, end: number): Promise<void> {
    const id = searchId
    const last = Math.min(end, total.value)
    let first = -1
    for (let i = Math.max(0, start); i < last; i++) if (!rows.has(i)) { first = i; break }
    if (first < 0 || !id) return
    const lead = leadRows.length
    const from = Math.max(0, first - lead)
    const to = Math.min(serviceTotal(), Math.max(end - lead, from + FETCH_CHUNK))
    if (from >= to) return
    const mask = effectiveMask()
    const read = await globalSearchRows(id, mask, from, to)
    if (id !== searchId || mask !== effectiveMask()) return
    if (!read.found) { searchAgain(); return }
    read.rows.forEach((wire, k) => {
      const row = toSearchRow(wire)
      if (row) rows.set(from + lead + k, row)
    })
    for (const index of [...rows.keys()]) {
      if (index >= lead && (index < start - KEEP_AROUND || index > end + KEEP_AROUND)) rows.delete(index)
    }
  }

  /** The dropdown's pills pick which segments the list shows: the same open search, read over another mask. */
  function setSegmentMask(mask: number) {
    if (mask === segmentMask.value) return
    segmentMask.value = mask
    if (!searchId) return
    rows.clear()
    leadRows.forEach((row, i) => rows.set(i, row))
    total.value = leadRows.length + serviceTotal()
    listVersion.value++
  }

  function clearInstantly() {
    generation++
    appliedQuery = null
    pending = null
    apply(EMPTY_STATE, true)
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
    show(EMPTY_STATE)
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
