import type { HebrewBooksDtSearchRequest, HebrewBooksDtSearchSwitches } from '@/webview-host/bridge'
import { applyWordOptions, hasOption, parseQueryWord, type AllWords, type PerWord, type WordOption } from '@/features/full-text-search/queryWordSyntax'

/** What the user can choose for a DT search beside the word options, distance, order and OCR look-alikes (kept in the settings). */
export interface DtSearchOptions extends Omit<HebrewBooksDtSearchSwitches, 'sort'> {
  /** The first / last word of the query is the first / last word of the book. */
  firstWord: boolean
  lastWord: boolean
  /** How many letters may differ in a word searched as fuzzy (1-10). */
  fuzzyLevel: number
}
export const DT_SEARCH_DEFAULTS: DtSearchOptions = {
  spelling: false, gematria: false, numberGender: false, aramaic: false, abbreviations: false, skipPersonal: false,
  firstWord: false, lastWord: false, fuzzyLevel: 1,
}
/** The word options hbsearch has for a single word: signs in the query. Its others are switches for the whole query. */
export const DT_WORD_OPTIONS: WordOption[] = ['wildcardPrefix', 'wildcardSuffix', 'grammarPrefix', 'inflections', 'fuzzy']

/** hbsearch's own split of a query (QueryBuilder.SegmentPattern): quoted phrases, groups in brackets (any of their words), words. */
const SEGMENTS = /"[^"]*"|\([^)]*\)|\S+/g
/** With one of these hbsearch sends the query to dtSearch as it stands, and no option applies (QueryBuilder.OperatorPattern). */
const OPERATORS = /\b(AND|OR|NOT|w\/\d+|xfilter|xfirstword|xlastword)\b/i
export const hasDtOperators = (term: string) => OPERATORS.test(term)
/** A word with no sign of either query language. */
const PLAIN_WORD = /^[\p{L}\p{M}\p{N}'"׳״-]+$/u
/** Our "a | b", which is a syntax error in hbsearch. */
const ALTERNATIVES = /[^\s|()"]+(?:\s*\|\s*[^\s|()"]+)+/g
const NUMBER = /^\d+$/
const segmentsOf = (typed: string) =>
  typed.replace(ALTERNATIVES, (words) => `(${words.split('|').map((word) => word.trim()).join(' ')})`).match(SEGMENTS) ?? []
const isGroup = (text: string) => text.startsWith('(') && text.endsWith(')')
/** A group's members: words and quoted phrases (QueryBuilder.GroupMemberPattern). */
const membersOf = (text: string): string[] => (isGroup(text) ? text.slice(1, -1).match(/"[^"]*"|\S+/g) ?? [] : [text])
const isPlainWord = (text: string) => PLAIN_WORD.test(text) && !NUMBER.test(text)

/** The words of a query a per-word option can be chosen for. */
export function dtQueryWords(query: string): string[] {
  return hasDtOperators(query) ? [] : [...new Set(segmentsOf(query.trim()).flatMap(membersOf).filter(isPlainWord))]
}
/** Our "no limit" for a word distance. */
const ANY_DISTANCE = 9999

/**
 * The options in hbsearch's terms. Per word it has wildcards, prefixes (`+word`), roots (`#word`) and near spellings (dtSearch's
 * `%word`, a sign per letter that may differ), one of them at a time: a word with several is sent as a group of its forms. Quoted
 * phrases and words with signs stay as typed. `bookQuery` and `bookDistance`: the same search in our own language as far as it goes, for the opened book.
 */
export function dtSearchQuery(term: string, allWords: AllWords, perWord: PerWord, options: DtSearchOptions, search: {
  sort: HebrewBooksDtSearchSwitches['sort']
  ocrVariants: boolean
  maxWordDistance: number
}): {
  query: string
  request: Pick<HebrewBooksDtSearchRequest, 'switches' | 'bookQuery' | 'bookDistance'>
} {
  const typed = term.trim()
  const { firstWord, lastWord, fuzzyLevel, ...chosenSwitches } = options
  const switches = { ...chosenSwitches, sort: search.sort }
  if (hasDtOperators(typed)) {
    // w/N: N from word to word, N - 1 words between; AND alone is anywhere in the book
    const typedDistances = Array.from(typed.matchAll(/\b(?:w|pre)\/(\d+)/gi), (found) => Number(found[1]) - 1)
    const bookDistance = typedDistances.length ? Math.max(0, ...typedDistances) : ANY_DISTANCE
    return { query: typed, request: { switches, bookQuery: operatorsInOurLanguage(typed), bookDistance } }
  }

  const supported = Object.fromEntries(Object.entries(allWords).map(([option, on]) => [option, on && DT_WORD_OPTIONS.includes(option as WordOption)])) as AllWords
  const chosen: PerWord = Object.fromEntries(Object.entries(perWord).filter(([option]) => DT_WORD_OPTIONS.includes(option as WordOption)))
  const expandsAll = switches.spelling || switches.gematria || switches.numberGender || switches.aramaic || switches.abbreviations || search.ocrVariants
  const optionsOf = (text: string) => (isPlainWord(text) ? parseQueryWord(applyWordOptions(text, supported, chosen)) : null)

  /** The forms of one word to look for, as members of a group. */
  const formsOf = (text: string): string[] => {
    const word = optionsOf(text)
    if (!word) return [text]
    const forms: string[] = []
    const wild = (hasOption(word, 'wildcardPrefix') ? '*' : '') + word.core + (hasOption(word, 'wildcardSuffix') ? '*' : '')
    if (wild !== word.core) forms.push(wild)
    if (hasOption(word, 'fuzzy')) forms.push('%'.repeat(fuzzyLevel) + word.core)
    const signed = forms.length
    if (hasOption(word, 'grammarPrefix')) forms.push('+' + word.core)
    if (hasOption(word, 'inflections')) forms.push('#' + word.core)
    // the whole-query switches act on a word without wildcard or fuzzy signs only
    if (forms.length === 0 || (expandsAll && forms.length === signed)) forms.push(word.core)
    return forms
  }
  /** One typed word in our own language. */
  const ours = (text: string): string => {
    if (text.startsWith('"')) return text
    return PLAIN_WORD.test(text)
      ? applyWordOptions(text, { ...supported, ketiv: switches.spelling }, chosen).replace(/~1$/, `~${Math.min(3, fuzzyLevel)}`)
      : signsInOurLanguage(text)
  }

  const segments = segmentsOf(typed)
  const typedDistances: number[] = []
  const query: string[] = []
  const book: string[] = []
  segments.forEach((text, i) => {
    if (text.length > 1 && text.startsWith('"') && text.endsWith('"')) {
      query.push(text)
      book.push(text)
      return
    }
    // a number between two words is hbsearch's way to give their distance (QueryBuilder.Build), not a word
    if (i > 0 && i + 1 < segments.length && NUMBER.test(text) && !NUMBER.test(segments[i + 1]!)) {
      query.push(text)
      typedDistances.push(Number(text) - 1)
      return
    }
    const members = membersOf(text)
    const all = members.flatMap(formsOf)
    if (all.length) query.push(all.length === 1 ? all[0]! : `(${all.join(' ')})`)
    if (members.length) book.push(members.map(ours).join(' | '))
  })
  // a typed distance stands in place of the panel's, which still holds between the other words
  const bookDistance = Math.max(0, ...typedDistances, ...(typedDistances.length < book.length - 1 || !typedDistances.length ? [search.maxWordDistance] : []))
  return {
    // its marks for the first / last word: /inbook has no switch for them, the query's marks work in both
    query: (firstWord ? '▶' : '') + query.join(' ') + (lastWord ? '◀' : ''),
    request: { switches, bookQuery: book.join(' '), bookDistance },
  }
}

/** A word typed with hbsearch's signs: +prefixes, #root, =as it is, %near spelling, ? any letter, * any letters. */
function signsInOurLanguage(text: string): string {
  const sign = text[0]!
  const near = text.match(/%/g)?.length ?? 0
  const word = text.replace(/^[+#=▶]|[%~◀]/g, '').replace(/\?/g, '*')
  if (sign === '+') return '%' + word
  if (sign === '#') return word + '+'
  return near ? `${word}~${Math.min(3, near)}` : word
}

/** dtSearch's operators as far as our language has them: OR stays, what NOT excludes and the distances go, the rest is "and". */
function operatorsInOurLanguage(typed: string): string {
  return typed
    .replace(/\b(?:AND\s+)?NOT\s+(?:\([^)]*\)|"[^"]*"|\S+)/gi, ' ')
    .replace(/\bx(?:filter\s*\([^)]*\)|firstword|lastword)/gi, ' ')
    .replace(/[()]/g, ' ')
    .replace(/\b(?:AND|(?:w|pre)\/\d+)(?=\s|$)/gi, ' ')
    .replace(/\bOR\b/gi, '|')
    .replace(/\s+/g, ' ')
    .replace(/^[\s|]+|[\s|]+$/g, '')
}
