/**
 * One full-text hit as the service streams it and as the IndexedDB search cache stores it.
 *
 * NUMBERS ONLY — every field is an int or a list of ints. A high-frequency word is hundreds
 * of thousands of hits held for the life of the result set and cached on disk, so nothing
 * per hit may be a string. What a row DISPLAYS is resolved on demand, by id, for rendered
 * rows only: the book title from the batched book summaries (stores/bookSummaries.ts) and the TOC path by line id
 * (fullTextSearchReferences.ts), the snippet from its line's text
 * (fullTextSearchSnippets.ts), the matched terms from the search's term table via the
 * term id of each `snippetMarks` triple (useFullTextSearch's matchedTermsOf).
 *
 * Mirror of FtsHit in SeforimDbFtsModels.cs (the service's wire type).
 */
export interface FullTextSearchResult {
  lineId: number
  bookId: number
  /** Character span of the tightest window covering all query terms (smaller = closer). */
  score: number
  /** Word distance of the tightest window — number of tokens between the outermost matched
   *  words (0 = adjacent). This is the primary relevancy key. */
  wordDistance: number
  /**
   * Snippet DESCRIPTOR over the MATCHED LINE's text, located once by the search: the raw
   * window [snippetStart, snippetEnd) with `snippetMarks` highlighted — flat (start, length,
   * termId) triples (SNIPPET_MARK_STRIDE), the term id naming which term that mark matched.
   * Rebuilt on demand for rendered rows by fullTextSearchSnippets.ts.
   */
  snippetStart: number
  snippetEnd: number
  /** A plain array off the wire; a view into its chunk's packed array when read from the cache. */
  snippetMarks: number[] | Int32Array
  /** Bit flags — see SNIPPET_FLAG_LEADING_ELLIPSIS / _TRAILING_ELLIPSIS / _SHORT. */
  snippetFlags: number
  /** Bit flags about the hit's (source) book — see BOOK_FLAG_NON_BASE. Stamped on the page from
   *  the stream's follow-up frames (fullTextSearchBookFlags.ts); 0 until its book's pair lands. */
  bookFlags?: number
  /** The line's position in the index (the streamed order). Held results are keyed by it: a
   *  widened or loosened search skips them and its new hits merge in by it. */
  indexPosition: number
  /** The word distance and context size the snippet descriptor was located under (set when the
   *  hit arrives). A row shown under other settings has its descriptor located again. */
  snippetDistance: number
  snippetContext: number
  /** An index with positions (SNIPPET_FLAG_POSITIONS): the term ids (the search's table) of the hit's marks in
   *  document order and its word distance, read from the positions for the relevance sort, under the settings
   *  `relevanceStamp` names. Page-only: not cached, not on the wire as a hit field. */
  relevanceTerms?: number[]
  relevanceDistance?: number
  relevanceStamp?: string
}

/** The hit's (source) book is not a base book (book.isBaseBook): the relevance sort ranks it down. */
export const BOOK_FLAG_NON_BASE = 1

/** "…" before the snippet window — it starts mid-text. */
export const SNIPPET_FLAG_LEADING_ELLIPSIS = 1
/** "…" after the snippet window — it ends before the text does. */
export const SNIPPET_FLAG_TRAILING_ELLIPSIS = 2
/** The window holds fewer words than the requested context: shown with its neighbour lines as plain context. */
export const SNIPPET_FLAG_SHORT = 4
/** The hit has no descriptor yet (Otzaria's shared index: the engine decided the hit from the index
 *  positions; its window is located when its row is shown, ftsEvaluateLines with its index position). */
export const SNIPPET_FLAG_PENDING = 8
/** The hit comes from an index with positions (Otzaria's): the relevance sort reads its word distance and matched
 *  terms from the positions (`relevanceTerms`, ftsEvaluateLines with relevanceOnly), never its text. */
export const SNIPPET_FLAG_POSITIONS = 16
/** Ints per entry of `snippetMarks`: start, length, termId. */
export const SNIPPET_MARK_STRIDE = 3

/** The hit's marked words as flat (start, length) pairs in its line's raw text, without term ids. */
export function snippetMarkRanges(hit: FullTextSearchResult): number[] | undefined {
  const marks = hit.snippetMarks ?? []
  const ranges: number[] = []
  for (let i = 0; i + 1 < marks.length; i += SNIPPET_MARK_STRIDE) ranges.push(marks[i]!, marks[i + 1]!)
  return ranges.length ? ranges : undefined
}

/**
 * The distinct ids (into the search's term table) of the concrete index terms that occur in
 * this hit's marks — e.g. the one fuzzy expansion of a `~` query word this line contains, not
 * the raw query, not the whole expansion: typically 1-3. Read off the marks' third ints; the
 * service does not send them separately.
 */
export function matchedTermIdsOf(hit: FullTextSearchResult): number[] {
  const marks = hit.snippetMarks ?? []
  const ids: number[] = []
  for (let i = SNIPPET_MARK_STRIDE - 1; i < marks.length; i += SNIPPET_MARK_STRIDE) {
    const id = marks[i]
    if (id !== undefined && !ids.includes(id)) ids.push(id)
  }
  return ids
}

/**
 * Reason codes for a failed search, returned by C# in the searchError event
 * or as a failReason on the FtsSearchStart reply.
 *
 * indexNotReady  — index has not been built yet or is still building
 * indexMerging   — a segment merge is in progress; retry in a moment
 * searchFailed   — unexpected error during search execution
 */
export type SearchFailReason = 'indexNotReady' | 'indexMerging' | 'searchFailed' | 'semanticNotReady'

/**
 * How the full-text-search results are ordered.
 *
 * catalogOrder  — the library's catalog tree order, each book in reading order. The streamed
 *                 order unless the user made another book order the index's default (then
 *                 that order streams, and this one is a sort like the others).
 * relevance     — by score: word distance (0 = adjacent) plus penalties for out-of-order words,
 *                 inexact words and a non-base book (fullTextSearchRelevance.ts), then catalog order.
 * bookName      — alphabetically by book title (Hebrew collation), then catalog order.
 * authorName    — alphabetically by author name (Hebrew collation), then book name, then catalog order.
 * chronological — by era (תנ"ך → חז"ל → ראשונים → אחרונים → …), then author year within an
 *                 era where known, then catalog tree order. Era-bucket order, not exact dates.
 *
 * Sorting is applied only after the search completes, so it never interferes with
 * the incremental streaming of results.
 */
export type FullTextSearchSortOrder = 'catalogOrder' | 'relevance' | 'bookName' | 'authorName' | 'chronological'
