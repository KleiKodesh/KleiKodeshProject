import { getLinePosition } from '@/webview-host/seforimApi'
import { bookTitleOf } from './fullTextSearchReferences'
import type { FullTextSearchResult } from './fullTextSearchTypes'
import { hitPlaceOf } from './hitPlace'
import { sourceBookOf, sourceLineOf } from './noteIds'

/** Where a library hit opens: its book at the hit's line, with its words marked. Null when its line cannot be found (a stale index entry). */
export async function bookHitDestination(result: FullTextSearchResult, search: {
  /** The query as typed. */
  query: string
  /** The words this hit matched (a function: known only once its line was marked). */
  matchedTermsOf: (hit: FullTextSearchResult) => string[]
  maxWordDistance: number
  requireOrdered: boolean
  keepFocus: boolean
}) {
  const title = bookTitleOf({ ...result, bookId: sourceBookOf(result.bookId) })  // a note opens its source book
  // A footnote hit (issue #13) opens its SOURCE line, where the viewer shows the note.
  const [position, place] = await Promise.all([getLinePosition(sourceLineOf(result.lineId)), hitPlaceOf(result)])
  const lineIndex = position?.lineIndex
  const bookId = position?.bookId
  if (lineIndex == null || bookId == null) return null
  const matchedTerms = search.matchedTermsOf(result)
  return {
    title,
    route: '/book-view' as const,
    bookId,
    openTocLineIndex: lineIndex,
    openNoteIndex: place.noteIndex ?? undefined,  // a match in a footnote pops its note open
    searchHighlightLineIndex: lineIndex,
    // The book view's search bar opens with the words this hit actually matched (a
    // spelling variant or expansion, in mark order), not the typed query, which may not
    // occur in the book at all. Read with this search's word distance and order.
    // An OR query keeps its own text: its matched words joined would turn into an AND.
    searchHighlightQuery: matchedTerms.length && !search.query.includes('|')
      ? matchedTerms.join(' ')
      : search.query,
    searchHighlightMaxWordDistance: search.maxWordDistance,
    searchHighlightRequireOrdered: search.requireOrdered,
    searchHighlightKeepFocus: search.keepFocus || undefined,
    // The snippet's first marked word, in the line's raw text: the view lands there.
    searchHighlightOffset: place.marks?.[0],
    // The snippet's marked words: the opened line marks just these, as the snippet did.
    searchHighlightMarks: place.marks,
    // Use the concrete matched terms from FtsLib (includes fuzzy/wildcard expansions)
    // rather than splitting the raw query, so the book view highlights the actual
    // words that appeared in the line.
    searchHighlightTerms: matchedTerms.length
      ? matchedTerms
      : search.query.trim().split(/\s+/).filter(Boolean),
  }
}
