/**
 * The bibliography list, windowed like the biographies: the search holds only book ids (Core
 * ranks them); title, path and authors come from the shared book summaries, print places and
 * years from getBookPublications - both asked for when a row is about to be shown.
 */
import { computed, ref, shallowRef, type Ref } from 'vue'
import { watchDebounced } from '@vueuse/core'
import { searchBibliography, getBookPublications, type BookPublication } from '@/webview-host/biographiesApi'
import { requestBookTitles } from '@/stores/bookSummaries'

/** Publications held; a few screens' worth. */
const CAP = 1200
/** Rows fetched beyond each ask, in the reader's direction (inside CAP). */
const READ_AHEAD = 100
/** Ids per publications request (the service binds one parameter per id). */
const BATCH = 500
const SEARCH_DEBOUNCE_MS = 200

export function useBibliographyList(query: Ref<string>) {
  const ids = shallowRef<number[]>([])
  const searching = ref(false)
  const failed = ref(false)
  const generation = ref(0)

  /** null = asked for and the book has no print data. */
  const publications = new Map<number, BookPublication | null>()
  const publicationsVersion = ref(0)
  let searchSerial = 0

  function remember(id: number, row: BookPublication | null) {
    publications.delete(id)
    publications.set(id, row)
    if (publications.size > CAP) publications.delete(publications.keys().next().value as number)
  }

  async function runSearch() {
    const serial = ++searchSerial
    searching.value = true
    try {
      const found = await searchBibliography(query.value)
      if (serial !== searchSerial) return
      failed.value = false
      ids.value = found
      generation.value++
    } catch (err) {
      if (serial !== searchSerial) return
      console.error('[bibliography] search failed:', err)
      failed.value = true
      ids.value = []
    } finally {
      if (serial === searchSerial) searching.value = false
    }
  }

  watchDebounced(query, runSearch, { debounce: SEARCH_DEBOUNCE_MS })
  void runSearch()

  /** Fetches titles and print data of rows [start, end); resolves when they can be drawn. */
  let lastEnsureStart = 0
  async function ensureRows(start: number, end: number): Promise<void> {
    const isGoingBack = start < lastEnsureStart
    lastEnsureStart = start
    const serial = searchSerial
    const rowIds = ids.value.slice(start, end)
    const aheadIds = isGoingBack ? ids.value.slice(Math.max(0, start - READ_AHEAD), start) : ids.value.slice(end, end + READ_AHEAD)
    await fetchRows(rowIds)
    // Read ahead in the reader's direction, without waiting: the next extension finds the rows held.
    if (serial === searchSerial && aheadIds.length) void fetchRows(aheadIds).catch((err) => console.error('[bibliography] read-ahead failed:', err))
  }

  async function fetchRows(rowIds: number[]): Promise<void> {
    const missing = rowIds.filter((id) => !publications.has(id))
    const fetchPublications = async () => {
      for (let i = 0; i < missing.length; i += BATCH) {
        const batch = missing.slice(i, i + BATCH)
        try {
          const found = new Map((await getBookPublications(batch)).map((row) => [row.id, row]))
          for (const id of batch) remember(id, found.get(id) ?? null)
        } catch (err) {
          console.error('[bibliography] publications failed:', err)
        }
      }
      if (missing.length) publicationsVersion.value++
    }
    await Promise.all([requestBookTitles(rowIds), fetchPublications()])
  }

  function idAt(index: number): number | undefined {
    return ids.value[index]
  }

  /** The print data of a book, when held. Reactive. */
  function publicationOf(id: number): BookPublication | null | undefined {
    void publicationsVersion.value
    return publications.get(id)
  }

  return { ids, count: computed(() => ids.value.length), searching, failed, generation, ensureRows, idAt, publicationOf }
}
