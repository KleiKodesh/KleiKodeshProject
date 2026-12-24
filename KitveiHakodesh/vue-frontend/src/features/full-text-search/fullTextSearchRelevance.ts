/**
 * The relevance score of a full-text hit. Smaller = more relevant. Score = word distance
 * (0 = the query words are adjacent) plus a penalty for each of:
 *   - the query words are NOT in the order they were typed
 *   - a matched word is not exactly the typed word (fuzzy / wildcard / inflection expansion)
 *   - the hit is in a book the library holds that is not marked book.isBaseBook, e.g. a
 *     commentary (a book the main library does not hold, such as an extra library's, is not ranked down)
 * Ties keep the streamed (catalog) order - the sort is stable.
 *
 * Order and exactness are read off the hit's own marks (start, length, termId), so a hit costs
 * no lookup. Only plain typed words take part: a word the index matched through an expansion is
 * never "exact", and cannot be placed in the order, so it does not count against it.
 */
import { BOOK_FLAG_NON_BASE, SNIPPET_MARK_STRIDE, type FullTextSearchResult } from './fullTextSearchTypes'
import { parseQueryWord, splitQuery } from './queryWordSyntax'

/** Each penalty is worth this many words of distance: a hit's score is its word distance plus
 *  the penalties it earns, and the lowest score is the most relevant. */
const PENALTY_OUT_OF_ORDER = 3
const PENALTY_INEXACT = 2
const PENALTY_NOT_BASE_BOOK = 2

const HEBREW_MARKS = /[֑-ׇ]/g

function plain(text: string): string {
  return text.replace(HEBREW_MARKS, '').toLowerCase()
}

/** The typed words of the sent query, bare (signs and the `@` book filter dropped), in typed order. */
export function typedWordsOf(sentQuery: string): string[] {
  const words: string[] = []
  for (const token of splitQuery(sentQuery).tokens) {
    const parsed = parseQueryWord(token)
    if (parsed) words.push(plain(parsed.core))
  }
  return words
}

/** Builds the key function for one search: its typed words and its term table. */
export function relevanceKeyFactory(
  typedWords: readonly string[],
  termOf: (termId: number) => string | undefined,
): (hit: FullTextSearchResult) => number {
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

  return (hit) => {
    // an index with positions: the marks' term ids read from the positions (every hit alike); else the snippet's
    const fromPositions = hit.relevanceTerms !== undefined
    const marks: ArrayLike<number> = hit.relevanceTerms ?? hit.snippetMarks ?? []
    const first = fromPositions ? 0 : SNIPPET_MARK_STRIDE - 1
    const stride = fromPositions ? 1 : SNIPPET_MARK_STRIDE
    let inexact = 0
    let present = 0   // bit i = typed word i (i < 31) has a mark; no allocation per hit
    for (let i = first; i < marks.length; i += stride) {
      const index = wordIndexOfTerm(marks[i] as number)
      if (index < 0) inexact = 1
      else if (index < 31) present |= 1 << index
    }

    // In order: the typed words that appear among the marks occur as a subsequence, as typed.
    let outOfOrder = 0
    if ((present & (present - 1)) !== 0) {   // two or more words
      let next = 31 - Math.clz32(present & -present)   // lowest present word
      let left = present & (present - 1)
      for (let i = first; i < marks.length && next >= 0; i += stride) {
        if (wordIndexOfTerm(marks[i] as number) !== next) continue
        next = left === 0 ? -1 : 31 - Math.clz32(left & -left)
        left &= left - 1
      }
      outOfOrder = next === -1 ? 0 : 1
    }

    const notBase = (hit.bookFlags ?? 0) & BOOK_FLAG_NON_BASE ? 1 : 0
    return ((fromPositions ? hit.relevanceDistance : hit.wordDistance) ?? 0)
      + outOfOrder * PENALTY_OUT_OF_ORDER
      + inexact * PENALTY_INEXACT
      + notBase * PENALTY_NOT_BASE_BOOK
  }
}
