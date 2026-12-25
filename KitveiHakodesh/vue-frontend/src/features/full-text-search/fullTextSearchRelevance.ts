/**
 * The relevance score of a full-text hit. Smaller = more relevant. Score = word distance
 * (0 = the query words are adjacent) plus a penalty for each of:
 *   - the query words are NOT in the order they were typed
 *   - a matched word is not exactly the typed word (fuzzy / wildcard / inflection expansion)
 *   - the hit is in a book the library holds that is not marked book.isBaseBook, e.g. a
 *     commentary (a book the main library does not hold, such as an extra library's, is not ranked down)
 * Ties keep the streamed (catalog) order - the sort is stable.
 *
 * Order and exactness are read off the hit's best window (sortTerms) once, when it arrives, and
 * kept as two bits (sortBits): every hit alike, shown or not, on an index with word positions or
 * without, whatever the context shown. Only plain typed words take part: a word the index matched through an expansion is
 * never "exact", and cannot be placed in the order, so it does not count against it.
 */
import { BOOK_FLAG_NON_BASE, type FullTextSearchResult } from './fullTextSearchTypes'
import { parseQueryWord, splitQuery } from './queryWordSyntax'

/** Each penalty is worth this many words of distance: a hit's score is its word distance plus
 *  the penalties it earns, and the lowest score is the most relevant. */
const PENALTY_OUT_OF_ORDER = 3
const PENALTY_INEXACT = 2
const PENALTY_NOT_BASE_BOOK = 2

const HEBREW_MARKS = /[֑-ׇ]/g

/** Geresh and gershayim in every form, and the quotes around a phrase: the search ignores them. */
const QUOTES = /['"\u05F3\u05F4\u2018\u2019\u201C-\u201E]/g

function plain(text: string): string {
  return text.replace(HEBREW_MARKS, '').replace(QUOTES, '').toLowerCase()
}

/** The typed words of the sent query, bare (signs, quotes and the `@` book filter dropped), in typed order. */
export function typedWordsOf(sentQuery: string): string[] {
  const words: string[] = []
  for (const token of splitQuery(sentQuery.replace(QUOTES, '')).tokens) {
    const parsed = parseQueryWord(token)
    if (parsed) words.push(plain(parsed.core))
  }
  return words
}

/** A hit's sort bits (FullTextSearchResult.sortBits). */
export const SORT_BIT_INEXACT = 1
export const SORT_BIT_OUT_OF_ORDER = 2

/** Reads a hit's sort bits off its sortTerms, for one search: its typed words and its term table. */
export function sortBitsFactory(
  typedWords: readonly string[],
  termOf: (termId: number) => string | undefined,
): (sortTerms: readonly number[]) => number {
  const indexOfWord = new Map<string, number>()
  typedWords.forEach((w, i) => { if (!indexOfWord.has(w)) indexOfWord.set(w, i) })
  const termWordIndex = new Map<number, number>()   // term id -> typed word index, -1 = not a typed word

  function wordIndexOfTerm(termId: number): number {
    let known = termWordIndex.get(termId)
    if (known === undefined) {
      const term = termOf(termId)
      known = term === undefined ? -1 : (indexOfWord.get(plain(term)) ?? -1)
      termWordIndex.set(termId, known)
    }
    return known
  }

  return (sortTerms) => {
    let bits = 0
    let present = 0   // bit i = typed word i (i < 31) is there; no allocation per hit
    for (const term of sortTerms) {
      const index = wordIndexOfTerm(term)
      if (index < 0) bits |= SORT_BIT_INEXACT
      else if (index < 31) present |= 1 << index
    }

    // In order: the typed words that appear in the window occur as a subsequence, as typed.
    if ((present & (present - 1)) !== 0) {   // two or more words
      let next = 31 - Math.clz32(present & -present)   // lowest present word
      let left = present & (present - 1)
      for (const term of sortTerms) {
        if (next < 0) break
        if (wordIndexOfTerm(term) !== next) continue
        next = left === 0 ? -1 : 31 - Math.clz32(left & -left)
        left &= left - 1
      }
      if (next !== -1) bits |= SORT_BIT_OUT_OF_ORDER
    }
    return bits
  }
}

/** The hit's relevance score: its own numbers only, nothing looked up. */
export function relevanceKeyOf(hit: FullTextSearchResult): number {
  const bits = hit.sortBits ?? 0
  return (hit.wordDistance ?? 0)
    + (bits & SORT_BIT_OUT_OF_ORDER ? PENALTY_OUT_OF_ORDER : 0)
    + (bits & SORT_BIT_INEXACT ? PENALTY_INEXACT : 0)
    + ((hit.bookFlags ?? 0) & BOOK_FLAG_NON_BASE ? PENALTY_NOT_BASE_BOOK : 0)
}
