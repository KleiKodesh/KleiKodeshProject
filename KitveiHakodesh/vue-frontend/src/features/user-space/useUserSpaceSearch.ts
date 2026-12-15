import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import { refDebounced } from '@vueuse/core'
import { getCategoryContents } from '@/webview-host/seforimApi'
import { summaryBook } from '@/stores/bookSummaries'
import type { UserSpaceRoot } from '@/stores/userSpaceStore'
import { userSpaceSearch, type UserSpaceSearchHit, type UserSpaceSearchRoot } from '@/webview-host/bridge'
import { reportCatalogTocSearchResponse, reportSearchIndexStatus } from '@/composables/useSearchIndexStatus'
import type { SearchFsItem } from '@/features/book-catalog/useBookCatalogSearch'

/** Poll interval while the catalog index is still building - same as the catalog search. */
const INDEX_NOT_READY_RETRY_MS = 1200

/**
 * UserSpace search: ONE `userSpaceSearch` call searches the catalog under the root categories
 * and the computer under the root folders, filtered inside each index, and returns one list
 * ranked by the catalog search's own rules (files rank as if they were catalog books). The
 * order is the service's and is kept as-is. Same debounce, retry and index-status handling as
 * the catalog search (useBookCatalogSearch).
 */
export function useUserSpaceSearch(searchQuery: Ref<string>, roots: Ref<UserSpaceRoot[]>) {
  // The catalog's top-level shelf ids (Core GetCategoryContents(null)), asked for once a
  // whole-catalog root is there. Null until they arrive.
  const topCategoryIds = ref<number[] | null>(null)
  let topRequested = false
  let disposed = false
  onScopeDispose(() => { disposed = true })
  const wantsTopIds = () => topCategoryIds.value === null && roots.value.some((r) => r.kind === 'catalogAll')
  // Asked while a whole-catalog root needs them; a failed read is asked again shortly, and on
  // every new search while still missing.
  function fetchTopIds() {
    if (disposed || topRequested || !wantsTopIds()) return
    topRequested = true
    getCategoryContents(null).then(
      (c) => { topCategoryIds.value = c.folders.map((f) => f.id) },
      () => {
        topRequested = false
        setTimeout(fetchTopIds, INDEX_NOT_READY_RETRY_MS)
      },
    )
  }
  watch([roots, () => searchQuery.value], fetchTopIds, { immediate: true })
  const debouncedQuery = refDebounced(searchQuery, 0)
  const results = ref<SearchFsItem[]>([])
  // Each answer shows as it lands (an older one is dropped by `searchGeneration`).
  const show = (list: SearchFsItem[]) => { results.value = list }
  const searching = ref(false)
  const isSearching = computed(() => debouncedQuery.value.trim().length > 1)

  let searchGeneration = 0

  // The whole catalog searches as its top-level shelves: the service filters by category, and
  // every catalog book sits under one of them.
  const searchRoots = computed((): UserSpaceSearchRoot[] =>
    roots.value.flatMap((r): UserSpaceSearchRoot[] => {
      if (r.kind === 'catalogAll') return (topCategoryIds.value ?? []).map((id) => ({ categoryId: id }))
      if (r.kind === 'catalog') return [{ categoryId: r.categoryId }]
      // the service finds a root kept by drive identity under its current letter (no hits while not connected)
      return [r.volume ? { folder: r.path, volume: r.volume } : { folder: r.path }]
    }),
  )

  function toItems(hits: UserSpaceSearchHit[]): SearchFsItem[] {
    const items: SearchFsItem[] = []
    hits.forEach((hit, i) => {
      if (hit.filePath) {
        const cut = Math.max(hit.filePath.lastIndexOf('\\'), hit.filePath.lastIndexOf('/'))
        items.push({ uid: `p-${hit.filePath}`, kind: 'file', file: { path: hit.filePath, name: hit.filePath.substring(cut + 1), title: hit.title || undefined, folderTitle: hit.displayFolder || undefined, modifiedDate: hit.modifiedDate } })
        return
      }
      // The hit stays thin; the row's book details are asked for when the row renders.
      const book = summaryBook(hit.bookId)
      if (!hit.tocPath) {
        items.push({ uid: `b-${hit.bookId}`, kind: 'book', book })
        return
      }
      items.push({
        uid: `toc-${hit.bookId}-${i}`,
        kind: 'toc',
        book,
        tocEntryId: 0,
        tocLineIndex: hit.lineIndex >= 0 ? hit.lineIndex : null,
        tocTitle: hit.tocPath.split(' / ').pop() ?? hit.tocPath,
        tocPath: hit.tocPath,
      })
    })
    return items
  }

  // Instant clear so an emptied input doesn't keep showing stale results for the debounce.
  watch(searchQuery, (rawQuery) => {
    if (!rawQuery.trim()) {
      searchGeneration++
      show([])
      searching.value = false
    }
  })

  watch(
    [debouncedQuery, searchRoots],
    async ([rawQuery, rootList]) => {
      const generation = ++searchGeneration
      const query = rawQuery.trim()
      if (query.length < 2 || !rootList.length) {
        show([])
        searching.value = false
        return
      }
      searching.value = true
      try {
        // Retry while the catalog index is still building - a newer search supersedes the loop.
        for (;;) {
          const res = await userSpaceSearch(query, rootList)
          if (generation !== searchGeneration) return
          reportCatalogTocSearchResponse(res)
          // The file half answers whatever state the catalog index is in, so its hits show
          // at once - on a catalog failure, and while the catalog index is still building.
          if (res.error || res.dbMissing || res.buildFailure) {
            show(toItems(res.hits ?? []))
            break
          }
          if (!res.superseded) show(toItems(res.hits ?? []))
          if (res.ready && !res.superseded) break
          await new Promise((resolve) => setTimeout(resolve, res.superseded ? 150 : INDEX_NOT_READY_RETRY_MS))
          if (generation !== searchGeneration) return
        }
      } catch {
        if (generation === searchGeneration) {
          reportSearchIndexStatus('catalogToc', { kind: 'unavailable', reason: 'serviceError' })
          show([])
        }
      } finally {
        if (generation === searchGeneration) searching.value = false
      }
    },
    { immediate: true },
  )

  return { results, searching, isSearching }
}
