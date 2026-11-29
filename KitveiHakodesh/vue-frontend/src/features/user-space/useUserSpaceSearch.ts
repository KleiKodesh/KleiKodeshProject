import { computed, ref, watch, type Ref } from 'vue'
import { refDebounced } from '@vueuse/core'
import { summaryBook } from '@/stores/bookSummaries'
import { userSpaceSearch, type UserSpaceSearchHit, type UserSpaceSearchRoot } from '@/webview-host/bridge'
import { reportCatalogTocSearchResponse, reportSearchIndexStatus } from '@/composables/useSearchIndexStatus'
import type { SearchFsItem } from '@/features/book-catalog/useBookCatalogSearch'

/** Poll interval while the catalog index is still building - same as the catalog search. */
const INDEX_NOT_READY_RETRY_MS = 1200

/**
 * The catalog page's search while the user has computer folders: ONE `userSpaceSearch` call
 * searches the catalog under the given categories and the computer under the given folders,
 * filtered inside each index, and returns one list ranked by the catalog search's own rules
 * (files rank as if they were catalog books). The order is the service's and is kept as-is.
 * Same debounce, retry and index-status handling as the catalog search (useBookCatalogSearch).
 * Searches only while `enabled` is true.
 */
export function useUserSpaceSearch(searchQuery: Ref<string>, searchRoots: Ref<UserSpaceSearchRoot[]>, enabled: Ref<boolean>) {
  const debouncedQuery = refDebounced(searchQuery, 150)
  const results = ref<SearchFsItem[]>([])
  const searching = ref(false)
  const isSearching = computed(() => debouncedQuery.value.trim().length > 1)

  let searchGeneration = 0

  function toItems(hits: UserSpaceSearchHit[]): SearchFsItem[] {
    const items: SearchFsItem[] = []
    hits.forEach((hit, i) => {
      if (hit.filePath) {
        const cut = Math.max(hit.filePath.lastIndexOf('\\'), hit.filePath.lastIndexOf('/'))
        items.push({ uid: `p-${hit.filePath}`, kind: 'file', file: { path: hit.filePath, name: hit.filePath.substring(cut + 1), title: hit.title || undefined, folderTitle: hit.displayFolder || undefined } })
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
      results.value = []
      searching.value = false
    }
  })

  watch(
    [debouncedQuery, searchRoots, enabled],
    async ([rawQuery, rootList, on]) => {
      const generation = ++searchGeneration
      const query = rawQuery.trim()
      if (!on || query.length < 2 || !rootList.length) {
        results.value = []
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
            results.value = toItems(res.hits ?? [])
            break
          }
          if (!res.superseded) results.value = toItems(res.hits ?? [])
          if (res.ready && !res.superseded) break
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

  return { results, searching, isSearching }
}
