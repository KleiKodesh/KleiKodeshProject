/**
 * A full-text hit's REFERENCE — its book title and TOC path — resolved on demand.
 *
 * Hits carry only numbers (see FullTextSearchResult): the title is fetched by book id
 * (stores/bookSummaries) for the rows on screen; the TOC path is fetched by line id
 * (getTocPathsForLines) for the rows the windowed scroller actually renders and kept in a
 * small LRU — the same shape as the on-demand snippets in fullTextSearchSnippets.ts. The
 * search itself never reads TOC data.
 */
import { shallowRef } from 'vue'
import { bookLibrary, bookTitle, requestBookTitles } from '@/stores/bookSummaries'
import { getTocPathsForLines } from '@/webview-host/seforimApi'
import type { FullTextSearchResult } from './fullTextSearchTypes'
import { isNoteId, sourceBookOf, sourceLineOf } from './noteIds'

/** Title prefix of a virtual notes book (issue #13): the Hebrew word for "notes". */
const NOTES_BOOK_PREFIX = '\u05D4\u05E2\u05E8\u05D5\u05EA '

/** The hit's book title, fetched with its row (requestReferences); '' until it arrives. A hit
 *  in a notes book reads "notes " + its source book's title. */
export function bookTitleOf(hit: FullTextSearchResult): string {
  const title = bookTitle(sourceBookOf(hit.bookId))
  return isNoteId(hit.bookId) && title ? NOTES_BOOK_PREFIX + title : title
}

/** The hit's title for its row: the book title, followed by the name of the extra library it comes from
 *  (nothing added for the main library). Plain `bookTitleOf` stays the copy/tooltip text. */
export function bookTitleWithLibraryOf(hit: FullTextSearchResult): string {
  const title = bookTitleOf(hit)
  const library = isNoteId(hit.bookId) ? '' : bookLibrary(sourceBookOf(hit.bookId))
  return title && library ? `${title} · ${library}` : title
}

// ── On-demand TOC path cache ─────────────────────────────────────────────────────────

/** Paths held, by line id. A screenful of rows plus lookahead is far below this. */
const TOC_PATH_CAP = 3000
/** Ids per request; the service binds one parameter per id, under SQLite's 999 limit. */
const FETCH_BATCH = 500

const tocPaths = new Map<number, string>()
const inFlight = new Set<number>()

/** Bumped whenever fetched paths land — the reactive dependency of tocPathOf. */
const referencesVersion = shallowRef(0)

function touch<K, V>(map: Map<K, V>, key: K, value: V, cap: number) {
  map.delete(key)
  map.set(key, value)
  if (map.size > cap) map.delete(map.keys().next().value as K)
}

/**
 * The hit's TOC path, '' when it has none, or undefined while it is not fetched yet.
 * Reactive: re-evaluates when requested paths arrive.
 */
export function tocPathOf(hit: FullTextSearchResult): string | undefined {
  void referencesVersion.value
  // A note's TOC path is its source line's.
  const lineId = sourceLineOf(hit.lineId)
  const cached = tocPaths.get(lineId)
  if (cached !== undefined) touch(tocPaths, lineId, cached, TOC_PATH_CAP)
  return cached
}

/**
 * Fetches the TOC paths the given hits need and are missing — one request per
 * FETCH_BATCH ids, deduplicated against requests still in flight. The caller passes the rows the
 * windowed scroller is about to mount, on every range change.
 */
export function requestReferences(hits: readonly FullTextSearchResult[]): Promise<void> {
  const pending: Promise<unknown>[] = [requestBookTitles(hits.map((hit) => sourceBookOf(hit.bookId)))]
  const lineIds: number[] = []
  for (const hit of hits) {
    const lineId = sourceLineOf(hit.lineId)
    if (tocPaths.has(lineId) || inFlight.has(lineId)) continue
    inFlight.add(lineId)
    lineIds.push(lineId)
  }
  for (let i = 0; i < lineIds.length; i += FETCH_BATCH) {
    const batch = lineIds.slice(i, i + FETCH_BATCH)
    const fetched = getTocPathsForLines(batch)
      .then((paths) => {
        // A line with no TOC entry is absent from the answer: cache it as '' so it is not asked again.
        for (const lineId of batch) touch(tocPaths, lineId, paths.get(lineId) ?? '', TOC_PATH_CAP)
      })
      .catch((err) => console.error('[fullTextSearchReferences] TOC path fetch failed:', err))
      .finally(() => {
        for (const lineId of batch) inFlight.delete(lineId)
        referencesVersion.value++
      })
    pending.push(fetched)
  }
  // Settled, never rejected: a failed fetch is logged above and the caller just finds nothing new.
  return Promise.allSettled(pending).then(() => undefined)
}
