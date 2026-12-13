/**
 * A full-text hit's REFERENCE — its book title and TOC path.
 *
 * Hits carry only numbers (see FullTextSearchResult). Both ride on the row's own fetch
 * (ftsResultRows, see fullTextSearchSnippets.ts) or on the search's seeded first hits: the TOC
 * path is held with the row's snippet text, the book's summary in stores/bookSummaries. The
 * search itself never reads TOC data.
 */
import { bookLibrary, bookTitle } from '@/stores/bookSummaries'
import type { FullTextSearchResult } from './fullTextSearchTypes'
import { isNoteId, sourceBookOf } from './noteIds'
import { snippetTocPathOf } from './fullTextSearchSnippets'

/** Title prefix of a virtual notes book (issue #13): the Hebrew word for "notes". */
const NOTES_BOOK_PREFIX = '\u05D4\u05E2\u05E8\u05D5\u05EA '

/** The hit's book title, fetched with its row; '' until it arrives. A hit in a notes book
 *  reads "notes " + its source book's title. */
export function bookTitleOf(hit: FullTextSearchResult): string {
  const title = bookTitle(sourceBookOf(hit.bookId))
  return isNoteId(hit.bookId) && title ? NOTES_BOOK_PREFIX + title : title
}

/** The extra library the hit's book comes from, for the row's tooltip only; '' for the main library. */
export function bookLibraryOf(hit: FullTextSearchResult): string {
  return isNoteId(hit.bookId) ? '' : bookLibrary(sourceBookOf(hit.bookId))
}

/** The hit's TOC path (a note's: its source line's), '' when it has none, or undefined while
 *  its row is not fetched yet. Reactive. */
export function tocPathOf(hit: FullTextSearchResult): string | undefined {
  return snippetTocPathOf(hit)
}
