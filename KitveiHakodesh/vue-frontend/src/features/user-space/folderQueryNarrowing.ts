/**
 * Whether one folder-search query can only match where another one matched: then the files that had hits for the broad query are
 * the only ones the strict query needs to read (a focused search over stored results).
 *
 * Only what can be PROVEN here counts; anything else is a full search, so no result is ever missed. The queries are the ones sent to
 * the service (the options panel's choices already written onto the words). A multi-word query matches a paragraph that holds every
 * word within the word distance (and in order, when asked). So the strict query matches only where the broad one does when:
 *   - every word of the broad query is a word of the strict one, written exactly the same (so it is read the same way),
 *   - the strict one allows no more room between its first and last matched word than the broad one: the word distance is slack on
 *     top of the words' own places (a span of at most distance + words - 1, as FtsTextQuery computes it), so the extra words count,
 *   - a broad query that wants its words in order is matched by a strict one that wants them in that order too.
 * The broad query must be in the query language itself (several words, or a sign like * ? ~ ^ % + =): a single plain word is
 * matched as a substring of the text, a different rule from the language's whole words and spelling variants, so it proves nothing
 * about them. Quotes and "|" (OR) are not reasoned about.
 */

export interface QueryShape {
  query: string
  maxWordDistance: number
  requireOrdered: boolean
  /** Common Hebrew OCR misreadings matched too (HebrewBooks search). */
  ocrVariants?: boolean
}

const OPERATOR_SIGNS = /[*%~?^+=]/

function wordsOf(query: string): string[] | null {
  if (/["|]/.test(query)) return null
  const words = query.trim().split(/\s+/).filter(Boolean)
  return words.length ? words : null
}

/** True when the query is read by the query language (not the plain substring search). */
function isLanguage(words: string[]): boolean {
  return words.length > 1 || OPERATOR_SIGNS.test(words[0]!)
}

/** True when `strict` can only match a paragraph that `broad` also matches. */
export function isStricterQuery(strict: QueryShape, broad: QueryShape): boolean {
  if (!!strict.ocrVariants !== !!broad.ocrVariants) return false   // other spellings matched: not a narrowing
  const broadWords = wordsOf(broad.query)
  const strictWords = wordsOf(strict.query)
  if (!broadWords || !strictWords || !isLanguage(broadWords) || !isLanguage(strictWords)) return false
  // the very same search is not "stricter": it is the stored one (same query AND options have the same key)
  if (strict.query.trim() === broad.query.trim() && strict.maxWordDistance === broad.maxWordDistance && strict.requireOrdered === broad.requireOrdered) return false

  // every word of the broad query is a word of the strict one (as many times as it is written)
  const available = new Map<string, number>()
  for (const word of strictWords) available.set(word, (available.get(word) ?? 0) + 1)
  for (const word of broadWords) {
    const left = available.get(word) ?? 0
    if (left === 0) return false
    available.set(word, left - 1)
  }
  // distance and order only matter between several words
  if (broadWords.length > 1) {
    if (strict.maxWordDistance + strictWords.length > broad.maxWordDistance + broadWords.length) return false
    if (broad.requireOrdered && !(strict.requireOrdered && isSubsequence(broadWords, strictWords))) return false
  }
  return true
}

function isSubsequence(part: string[], whole: string[]): boolean {
  let next = 0
  for (const word of whole) if (next < part.length && word === part[next]) next++
  return next === part.length
}
