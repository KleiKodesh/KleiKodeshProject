/**
 * Catalog "file-system" search.
 *
 * One path, both modes: a single call to the catalog TOC index answers the whole query -
 * book-title docs and full-TOC-path docs are searched together and come back ranked. Both modes
 * reach it the same way: `serviceCall` to the KitveiHakodesh service, which owns the index
 * (Core SeforimDbCatalogIndex).
 *
 * Ordering is the index's own and is preserved as-is: literal matches first, then TOC level,
 * then catalog tree order. Book hits are simply the level-0 docs, so they lead. Results are
 * never capped, and the list is WINDOWED in data as well as in view: the service keeps the whole
 * ordered match list open and this holds only the rows around the viewport, read by range
 * (`ensureRows`) as the list scrolls and dropped when it scrolls away.
 */

import { ref, shallowReactive, watch, type Ref } from 'vue'
import { uiThrottle } from '@/composables/uiThrottle'
import { summaryBook, type SearchBook } from '@/stores/bookSummaries'
import { catalogSearch, globalSearchRows, GLOBAL_SEARCH_SEGMENT, type GlobalSearchRow } from '@/webview-host/bridge'
import { reportCatalogTocSearchResponse, reportSearchIndexStatus } from '@/composables/useSearchIndexStatus'
import type { LocalFileItem } from './bookCatalogTree'
// ─── Public types ─────────────────────────────────────────────────────────────

/** A result row's book: its title, authors and path load per RENDERED row (stores/bookSummaries). */
export type BookFsItem = { uid: string; kind: 'book'; book: SearchBook }
export type TocFsItem = {
  uid: string
  kind: 'toc'
  book: SearchBook
  tocEntryId: number
  tocLineIndex: number | null
  tocTitle: string
  tocPath: string
}
/** UserSpace only: a computer file under one of its folders. The catalog search never returns these. */
export type FileSearchFsItem = { uid: string; kind: 'file'; file: LocalFileItem }
export type SearchFsItem = BookFsItem | TocFsItem | FileSearchFsItem

/** The page's view of an open search: a row count and the rows around the viewport. */
export type BookCatalogSearchSource = {
  /** Rows in the whole list. */
  count: Ref<number>
  /** The row at an index, once read and until dropped (reactive: it appears when it lands). */
  itemAt: (index: number) => SearchFsItem | null
  /** The scroller's row source: reads [start, end) from the service and drops the rows far away. */
  ensureRows: (start: number, end: number) => Promise<void>
  /** Changes when a different list replaces the shown one (a new search): the scrollers' key. */
  listKey: Ref<number>
  searching: Ref<boolean>
}

// ─── Windowed service search ──────────────────────────────────────────────────

/** Poll interval while the service is still building the index (first start after a
 * seforim-DB change) - the search stays in its loading state until ready. */
const INDEX_NOT_READY_RETRY_MS = 1200
/** Rows read per request, at least; a steady scroll finds the next rows waiting. */
const FETCH_CHUNK = 60
/** Rows kept either side of the viewport; the rest are dropped. */
const KEEP_AROUND = 240
/** Leading rows compared to tell that a new answer is the list already shown. */
const SAME_LIST_ROWS = 40
const CATALOG_MASK = 1 << GLOBAL_SEARCH_SEGMENT.catalog

/** One catalog row of the wire as the page's row. The book's details load when the row renders (stores/bookSummaries). */
function toItem(row: GlobalSearchRow): SearchFsItem | null {
  if (row.kind !== GLOBAL_SEARCH_SEGMENT.catalog) return null
  const book = summaryBook(row.bookId)
  if (row.level === 0) return { uid: `b-${row.bookId}`, kind: 'book', book }
  // The UI prepends the book title itself. Navigation is line-based (tocEntryId is no longer carried by the index).
  return {
    uid: `toc-${row.bookId}-${row.treeOrder}`,
    kind: 'toc',
    book,
    tocEntryId: 0,
    tocLineIndex: row.lineIndex >= 0 ? row.lineIndex : null,
    tocTitle: row.tocPath.split(' / ').pop() ?? row.tocPath,
    tocPath: row.tocPath,
  }
}

/**
 * The search runs on every keystroke (a newer search supersedes an older one). The service
 * answers with the match count and the first rows; nothing else is held here.
 */
function useWindowedCatalogSearch(searchQuery: ReturnType<typeof ref<string>>, categoryIds?: Ref<number[]>): BookCatalogSearchSource {
  const count = ref(0)
  const listKey = ref(0)
  const searching = ref(false)
  const rows = shallowReactive(new Map<number, SearchFsItem>())
  let searchId = ''
  let searchGeneration = 0

  // The rows the view draws in its first window (a tiles view: hundreds). Each search asks for that
  // many with its answer, so a new list draws from one call instead of waiting for a second.
  let firstWindowRows = 0
  let topWindowEnd = 0
  /** Rows past the top were asked for: a later read from row 0 is a scroll back up, not the first window. */
  let scrolledAway = false

  function show(id: string, total: number, first: GlobalSearchRow[]) {
    // A list shorter than its window says nothing about the window's size: keep the size known so far.
    if (topWindowEnd && topWindowEnd < count.value) firstWindowRows = topWindowEnd
    topWindowEnd = 0
    scrolledAway = false
    searchId = id
    rows.clear()
    first.forEach((row, i) => {
      const item = toItem(row)
      if (item) rows.set(i, item)
    })
    count.value = total
    listKey.value++
  }

  // The search runs on every keystroke; the LIST on screen changes only when answers stop arriving
  // (leading + trailing debounce, composables/uiThrottle). Same as useGlobalSearch.
  type Shown = { id: string; total: number; first: GlobalSearchRow[] }
  const shown = uiThrottle<Shown>((v) => show(v.id, v.total, v.first))
  function apply(id: string, total: number, first: GlobalSearchRow[], immediate = false) {
    if (immediate) shown.immediate({ id, total, first })
    else shown.push({ id, total, first })
  }

  async function ensureRows(start: number, end: number): Promise<void> {
    const id = searchId
    if (start > 0) scrolledAway = true
    else if (!scrolledAway && end > topWindowEnd) {
      topWindowEnd = end
      if (end > firstWindowRows) firstWindowRows = end
    }
    const last = Math.min(end, count.value)
    let first = -1
    for (let i = Math.max(0, start); i < last; i++) if (!rows.has(i)) { first = i; break }
    if (first < 0 || !id) return
    const to = Math.min(count.value, Math.max(end, first + FETCH_CHUNK))
    const read = await globalSearchRows(id, CATALOG_MASK, first, to)
    if (id !== searchId) return
    if (!read.found) { void run((searchQuery.value ?? '').trim()); return }
    read.rows.forEach((row, k) => {
      const item = toItem(row)
      if (item) rows.set(first + k, item)
    })
    for (const index of [...rows.keys()]) {
      if (index < start - KEEP_AROUND || index > end + KEEP_AROUND) rows.delete(index)
    }
  }

  async function run(query: string): Promise<void> {
    const generation = ++searchGeneration
    if (!query) {
      apply('', 0, [], true)
      searching.value = false
      return
    }
    searching.value = true
    try {
      // Retry while the index is still building - a newer search supersedes the loop.
      for (;;) {
        const res = await catalogSearch(query, categoryIds?.value ?? [], firstWindowRows)
        if (generation !== searchGeneration) return
        const catalog = res.catalog
        reportCatalogTocSearchResponse(catalog)
        // Terminal failure (index unreadable, or no seforim DB) - stop polling; the
        // shared index status tells the user why.
        if (catalog.error || catalog.dbMissing || catalog.buildFailure) { apply('', 0, [], true); break }
        if (catalog.ready && !catalog.superseded) {
          // The same list as the one shown (typing through letters that do not change the matches):
          // keep it, so the list is not redrawn.
          const total = res.counts[GLOBAL_SEARCH_SEGMENT.catalog] ?? 0
          const same = total === count.value && res.firstRows.slice(0, SAME_LIST_ROWS).every((row, i) => rows.get(i)?.uid === toItem(row)?.uid)
          if (same) { shown.cancel(); searchId = res.searchId }
          else apply(res.searchId, total, res.firstRows)
          break
        }
        // superseded (requests raced on the pipe) -> re-issue promptly; not ready (index still building) -> poll slowly.
        await new Promise((resolve) => setTimeout(resolve, catalog.superseded ? 150 : INDEX_NOT_READY_RETRY_MS))
        if (generation !== searchGeneration) return
      }
    } catch {
      if (generation === searchGeneration) {
        reportSearchIndexStatus('catalogToc', { kind: 'unavailable', reason: 'serviceError' })
        apply('', 0, [], true)
      }
    } finally {
      if (generation === searchGeneration) searching.value = false
    }
  }

  watch(
    [() => (searchQuery.value ?? '').trim(), () => categoryIds?.value],
    ([query]) => { void run(query as string) },
    { immediate: true },
  )

  return { count, itemAt: (index) => rows.get(index) ?? null, ensureRows, listKey, searching }
}

// ─── Composables ──────────────────────────────────────────────────────────────

/** An already-complete list (the UserSpace search) as a source: every row is present, nothing to fetch. */
export function arraySearchSource(items: Ref<SearchFsItem[]>, searching: Ref<boolean>): BookCatalogSearchSource {
  const count = ref(items.value.length)
  const listKey = ref(0)
  watch(items, (list) => { count.value = list.length; listKey.value++ })
  return { count, itemAt: (index) => items.value[index] ?? null, ensureRows: async () => {}, listKey, searching }
}

export function useBookCatalogSearch(searchQuery: ReturnType<typeof ref<string>>, categoryIds?: Ref<number[]>) {
  // Both modes run the SAME index, reached the same way: `serviceCall` to the KitveiHakodesh
  // service, which owns it. There is no other path (the old in-memory pipeline is deleted).
  return useWindowedCatalogSearch(searchQuery, categoryIds)
}
