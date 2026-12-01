/**
 * Catalog "file-system" search.
 *
 * One path, both modes: a single call to the Lucene catalog TOC index (`catalogTocSearch`)
 * answers the whole query — book-title docs and full-TOC-path docs are searched together and
 * come back ranked. Both modes reach it the same way: `serviceCall` to the KitveiHakodesh
 * service, which owns the index (Core SeforimDbCatalogIndex).
 *
 * Ordering is the index's own and is preserved as-is: literal matches first, then TOC level,
 * then catalog tree order. Book hits are simply the level-0 docs, so they lead. Results are
 * never capped.
 *
 * Hosted formerly ran a separate two-phase pipeline (in-memory book match + TOC keyword
 * heuristics) because it had no index to query, which meant the same query ranked differently
 * in the two modes. That pipeline and its in-memory book index are deleted; book-title-only
 * lookups use the same index's title search (bookTitleSearch.ts).
 */

import { ref, watch, type Ref } from 'vue'
import { refDebounced } from '@vueuse/core'
import { summaryBook, type SearchBook } from '@/stores/bookSummaries'
import { catalogTocSearch, userSpaceSearch, type UserSpaceSearchHit } from '@/webview-host/bridge'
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

// ─── Lucene service search (dev) ──────────────────────────────────────────────

/** One `catalogTocSearch` hit on the wire (serviceClient camelCases the msgpack keys). */
type CatalogTocServiceHit = {
  bookId: number
  lineIndex: number // -1 = no resolved line
  /** " / "-joined TOC segments WITHOUT the book title (prefixed client-side); "" for a title hit. */
  tocPath: string
  /** 0 = book-title hit, 1+ = TOC depth. */
  level: number
  treeOrder: number
}

type CatalogTocServiceResult = {
  ready: boolean
  results: CatalogTocServiceHit[]
  /** True when a newer search cancelled this one server-side — discard and retry. */
  superseded?: boolean
  error?: string | null
  dbMissing?: boolean
  builtBooks?: number
  totalBooks?: number
  buildFailure?: string | null
}

/** Poll interval while the service is still building the index (first start after a
 * seforim-DB change) — the search stays in its loading state until ready. */
const INDEX_NOT_READY_RETRY_MS = 1200

/**
 * Dev path: the service's Lucene index over book titles + full TOC paths answers the
 * whole query in one call. The service's deterministic order (TOC level, then catalog
 * tree order) is preserved as-is — book hits are simply the level-0 docs, so they lead.
 */
function useLuceneCatalogSearch(searchQuery: ReturnType<typeof ref<string>>, categoryIds?: Ref<number[]>) {
  const debouncedQuery = refDebounced(searchQuery, 250, { maxWait: 600 })
  const results = ref<SearchFsItem[]>([])
  const searching = ref(false)

  let searchGeneration = 0

  // The hits stay thin (ids and ranking). A row's book details are asked for when the windowed
  // list renders that row, not for the whole - uncapped - result set.
  const toItems = (hits: CatalogTocServiceHit[]): SearchFsItem[] => {
    const items: SearchFsItem[] = []
    for (const hit of hits) {
      const book = summaryBook(hit.bookId)
      if (hit.level === 0) {
        items.push({ uid: `b-${hit.bookId}`, kind: 'book', book })
      } else {
        // The UI prepends the book title itself. Navigation is line-based (tocEntryId
        // is no longer carried by the index).
        const tocPath = hit.tocPath
        items.push({
          uid: `toc-${hit.bookId}-${hit.treeOrder}`,
          kind: 'toc',
          book,
          tocEntryId: 0,
          tocLineIndex: hit.lineIndex >= 0 ? hit.lineIndex : null,
          tocTitle: tocPath.split(' / ').pop() ?? tocPath,
          tocPath,
        })
      }
    }
    return items
  }

  // Narrowed to some shelves: the same index, filtered by category in the service (Core UserSpaceSearch).
  const fromCategoryHits = (hits: UserSpaceSearchHit[]): SearchFsItem[] =>
    toItems(hits.filter((h) => h.bookId > 0).map((h, i) => ({ bookId: h.bookId, lineIndex: h.lineIndex, tocPath: h.tocPath, level: h.tocPath ? 1 : 0, treeOrder: i })))
  const runSearch = async (query: string) => {
    const ids = categoryIds?.value ?? []
    if (!ids.length) {
      const res = await catalogTocSearch(query)
      return { res, items: () => toItems(res.results ?? []) }
    }
    const res = await userSpaceSearch(query, ids.map((categoryId) => ({ categoryId })))
    return { res, items: () => fromCategoryHits(res.hits ?? []) }
  }

  // Instant clear so an emptied input doesn't keep showing stale results for 150ms.
  watch(searchQuery, (rawQuery) => {
    if (!rawQuery?.trim()) {
      searchGeneration++
      results.value = []
      searching.value = false
    }
  })

  watch(
    [debouncedQuery, () => categoryIds?.value],
    async ([rawQuery]) => {
      const generation = ++searchGeneration
      const query = (rawQuery ?? '').trim()
      if (!query) {
        results.value = []
        searching.value = false
        return
      }

      searching.value = true
      try {
        // Retry while the index is still building — a newer search supersedes the loop.
        for (;;) {
          const { res, items } = await runSearch(query)
          if (generation !== searchGeneration) return
          reportCatalogTocSearchResponse(res)
          // Terminal failure (index unreadable, or no seforim DB) — stop polling; the
          // shared index status tells the user why.
          if (res.error || res.dbMissing || res.buildFailure) {
            results.value = []
            break
          }
          if (res.ready && !res.superseded) {
            // Typing manager: identical hits keep the current array, so the list is not re-rendered
            // (no flicker while the user types through letters that don't change the results).
            const next = items()
            const prev = results.value
            if (next.length !== prev.length || next.some((it, i) => it.uid !== prev[i]!.uid)) results.value = next
            break
          }
          // superseded (requests raced on the pipe) → re-issue promptly; not-ready
          // (index still building) → poll slowly.
          await new Promise((resolve) => setTimeout(resolve, res.superseded ? 150 : INDEX_NOT_READY_RETRY_MS))
          if (generation !== searchGeneration) return
        }
      } catch {
        if (generation === searchGeneration) {
          reportSearchIndexStatus('catalogToc', { kind: 'unavailable', reason: 'serviceError' })
          results.value = []
        }
      } finally {
        if (generation === searchGeneration) searching.value = false
      }
    },
    { immediate: true },
  )

  return { results, searching }
}

// ─── Composable ───────────────────────────────────────────────────────────────

export function useBookCatalogSearch(searchQuery: ReturnType<typeof ref<string>>, categoryIds?: Ref<number[]>) {
  // Both modes run the SAME Lucene index, reached the same way: `serviceCall` to the
  // KitveiHakodesh service, which owns it.
  //
  // Hosted used to fall through to a manual two-phase pipeline here — an in-memory book match
  // plus TOC keyword heuristics — because it had no index to query. That made the same query
  // rank differently depending on which mode the app ran in. It is deleted rather than kept
  // behind a flag: there is no longer a code path that can reach it. The heuristics modules
  // it depended on are deleted too.
  return useLuceneCatalogSearch(searchQuery, categoryIds)
}
