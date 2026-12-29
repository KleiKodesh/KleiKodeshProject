import { removeDiacriticsForSearch, stripHtmlForSearch } from '@/utils/hebrewTextProcessing'

/**
 * The in-document search's plain query (book, commentary, PDF, FastDocView's reader): its words IN ORDER, each directly after the previous (only spaces,
 * punctuation, a maqaf, an entity or a line-breaking tag between them), part of a word being enough at both ends.
 * A mirror of the service's matcher (SeforimDbLineTextScan.cs PhraseWords / Matcher): the match count per line of both
 * must agree, since Enter walks matches by number. Both are checked on the
 * same cases: searchPhrase.cases.json.
 */

const WORD_CHARACTER = /[\p{L}\p{N}]/u
const isWordCharacter = (ch: string) => WORD_CHARACTER.test(ch)

/** Tags that end a line of text. Inline tags separate nothing (the page adds its own: user highlights, note markers). */
const LINE_BREAK_TAG = /<\/?(?:br|p|div|li|ul|ol|tr|td|th|table|h[1-6]|hr|blockquote|dd|dt)(?![a-z0-9])[^>]*>/gi

/** The query's words, normalized. Punctuation on the sides where words meet is dropped; the query's outer ends stay as typed. */
export function searchPhraseWords(query: string): string[] {
  const needle = removeDiacriticsForSearch(query.trim()).trim()
  if (!needle) return []
  const tokens = needle.split(/\s+/)
  if (tokens.length === 1) return tokens
  const words: string[] = []
  tokens.forEach((token, i) => {
    let start = 0
    let end = token.length
    if (i > 0) while (start < end && !isWordCharacter(token[start]!)) start++
    // a geresh that closes a word belongs to it (an abbreviation)
    if (i < tokens.length - 1) while (end > start && !isWordCharacter(token[end - 1]!) && token[end - 1] !== "'") end--
    const word = token.slice(start, end)
    if ([...word].some(isWordCharacter)) words.push(word)
  })
  return words.length ? words : [needle]
}

export interface SearchPhraseOptions {
  /** Letters compared without case (FastDocView's search). */
  ignoreCase?: boolean
  /** A phrase does not cross a line-breaking tag (FastDocView: its library searches paragraph by paragraph, line by line). */
  withinLine?: boolean
}

/** The matches in an HTML line as (start, length) in its stripped text (stripHtmlForSearch), ascending, never overlapping. */
export function findSearchPhrase(html: string, query: string, options: SearchPhraseOptions = {}): Map<number, number> {
  const found = new Map<number, number>()
  const fold = (text: string) => (options.ignoreCase ? text.toLowerCase() : text)
  const words = searchPhraseWords(query).map(fold)
  if (!words.length) return found
  const text = fold(stripHtmlForSearch(html))
  const first = words[0]!
  let at = text.indexOf(first)
  if (at === -1) return found
  const breaks = words.length > 1 ? lineBreakPositions(html) : new Set<number>()
  while (at !== -1) {
    const end = phraseEnd(text, at + first.length, words, breaks, !!options.withinLine)
    if (end !== -1) found.set(at, end - at)
    at = text.indexOf(first, end === -1 ? at + 1 : end)
  }
  return found
}

/** Where the words after the first end, read from `position` (the first word's end); -1 when they do not follow. */
function phraseEnd(text: string, position: number, words: string[], breaks: Set<number>, withinLine: boolean): number {
  for (let w = 1; w < words.length; w++) {
    let separated = false
    for (; ; position++) {
      if (breaks.has(position)) {
        if (withinLine) return -1
        separated = true
      }
      if (position >= text.length) return -1
      const ch = text[position]!
      if (isWordCharacter(ch)) break
      // a quote mark alone does not part two words (it stands inside an abbreviation)
      if (ch !== '"' && ch !== "'") separated = true
    }
    if (!separated || !text.startsWith(words[w]!, position)) return -1
    position += words[w]!.length
  }
  return position
}

/** The stripped-text positions a line-breaking tag stands before. */
function lineBreakPositions(html: string): Set<number> {
  const positions = new Set<number>()
  // one pass: each piece between two such tags is stripped once (a table block holds thousands of them)
  let from = 0
  let position = 0
  for (const tag of html.matchAll(LINE_BREAK_TAG)) {
    position += stripHtmlForSearch(html.slice(from, tag.index)).length
    positions.add(position)
    from = tag.index + tag[0].length
  }
  return positions
}

/** A quote glyph in a query word, as the page's text may spell it. */
const QUOTE_SPELLINGS: Record<string, string> = { '"': '["״“”„]', "'": "['׳‘’‚`]" }

/** What may stand between two words: no letter or digit, and something more than quote marks. */
const WORD_GAP = `(?=[^\\p{L}\\p{N}]*[^\\p{L}\\p{N}\\p{M}"״“”„'׳‘’‚\`])[^\\p{L}\\p{N}]+`

/** The phrase as a pattern over plain text that keeps its vowel points; null for a single word, which needs none. */
function phrasePattern(query: string, gap: string): RegExp | null {
  const words = searchPhraseWords(query)
  if (words.length < 2) return null
  const letters = (word: string) => [...word.normalize('NFD')].filter((ch) => !/\p{M}/u.test(ch))
    .map((ch) => `${QUOTE_SPELLINGS[ch] ?? ch.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&')}\\p{M}*`).join('')
  return new RegExp(words.map(letters).join(gap), 'giu')
}

/**
 * The phrase's places in a page's text as pdf.js reads it (the PDF reader marks them); null for a single word.
 * `expected`: the matches the service counted on the page, in PDFium's reading of it. pdf.js can lose the space between
 * two words that PDFium reads; only when it holds fewer matches than counted are words standing together taken too.
 */
export function findPhraseInPdfText(query: string, pageText: string, expected: number): { index: number; length: number }[] | null {
  const strict = phrasePattern(query, WORD_GAP)
  if (!strict) return null
  const find = (pattern: RegExp) => Array.from(pageText.matchAll(pattern), (found) => ({ index: found.index, length: found[0].length }))
  const found = find(strict)
  return found.length >= expected ? found : find(phrasePattern(query, '[^\\p{L}\\p{N}]*')!)
}
