/**
 * VS Code's find and replace over lines of text, ported as it is (microsoft/vscode, MIT License, Copyright (c) Microsoft
 * Corporation), so a notebook's find gives the very results VS Code gives:
 * - src/vs/editor/common/model/textModelSearch.ts: parseSearchRequest, isMultilineRegexSource, Searcher, isValidMatch
 * - src/vs/base/common/strings.ts: createRegExp, escapeRegExpCharacters
 * - src/vs/editor/contrib/find/browser/replacePattern.ts: parseReplaceString, ReplacePattern
 * - src/vs/base/common/search.ts: buildReplaceStringWithCasePreserved
 *
 * The service searches by the same rules (FastDocView DocxTextFind.cs) and is what a notebook's find asks; what is matched here is an expression
 * .NET's engine cannot be made to read alike, and a plain text with letters whose cases the service does not know. What a Unicode property stands for is told to it (propertiesOf). Not VS Code's: what a word is (vsCodeFindWords.ts).
 */
import { WORD_PARTS, withWordsWritten } from './vsCodeFindWords'

/** What the find box holds, with its toggles. */
export interface VsCodeFindOptions {
  query: string
  matchCase: boolean
  wholeWord: boolean
  isRegex: boolean
}

/** A query made ready; `simple`: found with indexOf (a plain text whose letter case is settled). */
export interface VsCodeSearch {
  regex: RegExp
  wholeWord: boolean
  simple: string | null
  /** Matched over the lines joined with \n, not line by line. */
  multiline: boolean
  /** A text every match has in it, case aside (texts without it need not be read); null: none known. */
  containing: string | null
  /** The service finds it alike (DocxTextFind.cs): the texts need not be read here. An expression it may still refuse. */
  inService: boolean
  /** The soft hyphens of a text count: the query names one. Else they are passed over (LibreOffice findtxt.cxx lcl_CleanStr). */
  namesSoftHyphen: boolean
  /** An empty paragraph is found by an expression that asks for one, not by \s* or a| (LibreOffice findtxt.cxx DoSearch). */
  matchesEmptyParagraph: boolean
}

/** A replace text that stands for itself, as an expression's is written. */
export const escapeReplaceText = (value: string) => value.replace(/[\\$]/g, (char) => (char === '$' ? '$$' : '\\\\'))

export const escapeRegExpCharacters = (value: string) => value.replace(/[\\{}*+?|^$.[\]()]/g, '\\$&')

/** strings.ts / textModelSearch.ts isMultilineRegexSource: a line feed, or \n, \r in the expression. Not \W as there: like \s and [^a], it stays in its line. */
export function isMultilineRegexSource(source: string): boolean {
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '\n') return true
    if (source[i] !== '\\') continue
    i++
    const next = source[i]
    if (next === 'n' || next === 'r') return true
  }
  return false
}

/** The search for `options`; null for an empty query or an expression that does not parse (nothing is found). */
export function parseSearch(options: VsCodeFindOptions): VsCodeSearch | null {
  const { query, isRegex, matchCase, wholeWord } = options
  if (query === '') return null
  const multiline = isRegex ? isMultilineRegexSource(query) : query.includes('\n')
  let regex: RegExp
  try {
    const flags = `g${matchCase ? '' : 'i'}${multiline ? 'm' : ''}u`
    regex = new RegExp(isRegex ? query : escapeRegExpCharacters(query), flags)      // as typed: what it does not take is an error
    if (isRegex) regex = new RegExp(withWordsWritten(query), flags)
  } catch {
    return null
  }
  const isCaseSettled = matchCase || query.toLowerCase() === query.toUpperCase()
  const containing = isRegex || multiline ? null : isCaseSettled ? query : longestUnfolded(query)
  return { regex, wholeWord, multiline, simple: !isRegex && !multiline && isCaseSettled ? query : null, containing, namesSoftHyphen: query.includes('\u00ad') || (isRegex && /\\(xAD|u00AD|u\{0*AD\})/i.test(query)),
    matchesEmptyParagraph: ['^', '$', '^$', '$^'].includes(query), inService: isRegex || multiline ? !query.includes('\x07') : isPlain(query, matchCase) }
}

/** Inside one line, no half of a surrogate pair, and with the case aside only letters of ASCII (the service knows their forms) or of one case. */
function isPlain(query: string, matchCase: boolean): boolean {
  // eslint-disable-next-line no-control-regex
  return !/[\n\r\x07\ud800-\udfff]/.test(query) && (matchCase || [...query].every((c) => c < '\x80' || c.toLowerCase() === c.toUpperCase()))
}

/** The longest piece of `query` whose letters the service compares, case aside, as a JavaScript expression does: k and s have a third form there (the Kelvin sign, the long s), other scripts' letters more. */
function longestUnfolded(query: string): string | null {
  let longest = ''
  for (const piece of query.match(/[ -jl-rt-~\u0590-\u05ff]+/gi) ?? []) {
    for (const part of piece.split(/[ks]/i)) if (part.length > longest.length) longest = part
  }
  return longest || null
}

/** The characters of the properties asked for so far, kept while the app runs: by the flags and the property as it is written. */
const propertyRanges = new Map<string, number[]>()

/**
 * What each \p{...} and \P{...} of an expression stands for, the case aside taken in, for the service: this engine is asked of every character, so its
 * Unicode tables decide on both sides. 20 to 60 ms for a property not asked for before.
 */
export function propertiesOf(source: string, matchCase: boolean): { propertyNames: string[]; propertyRanges: number[][] } | null {
  const names = [...new Set(source.match(/\\(?:[pP]\{[^}]*\}|[^])/g)?.filter((escape) => /^\\[pP]\{/.test(escape)))]
  if (names.length === 0) return null
  return { propertyNames: names, propertyRanges: names.map((name) => rangesOf(name, matchCase ? 'u' : 'iu')) }
}
function rangesOf(property: string, flags: string): number[] {
  const known = propertyRanges.get(flags + property)
  if (known) return known
  const regex = new RegExp(`^${property}$`, flags)
  const ranges: number[] = []
  for (let character = 0, isLast = false; character <= 0x10ffff; character++) {
    const isIn = regex.test(String.fromCodePoint(character))
    if (isIn && isLast) ranges[ranges.length - 1] = character
    else if (isIn) ranges.push(character, character)
    isLast = isIn
  }
  propertyRanges.set(flags + property, ranges)
  return ranges
}

/** Why an expression does not parse (findInput's validation message), or null. */
export function regexError(options: VsCodeFindOptions): string | null {
  if (!options.isRegex || !options.query) return null
  try {
    new RegExp(options.query, 'gu')
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/**
 * What parts words for the Whole word box: LibreOffice's rule (i18npool textsearch.cxx TextSearch::IsDelimiter, cclass_unicode.cxx getCharType),
 * all but letters and digits, a maqaf, a curly quote and a note's mark too; but a combining mark, a Hebrew point, goes with its letter.
 * The service's own is DocxTextFind.PartsWords. A character beyond the first plane parts words, its halves being no letters.
 */
const partsWords = (char: string) => !WORD_PARTS.test(char)

/** The whole word test: at each end the text ends too, or a character that parts words stands there. */
export function isWholeWordMatch(text: string, start: number, length: number): boolean {
  const end = start + length
  return (start === 0 || partsWords(text.charAt(start - 1))) && (end === text.length || partsWords(text.charAt(end)))
}

/** textModelSearch.ts Searcher: the matches of one text, one after the other. */
export class Searcher {
  private previousStart = -1
  private previousLength = 0
  constructor(private readonly search: VsCodeSearch) {}

  reset(lastIndex: number) {
    this.search.regex.lastIndex = lastIndex
    this.previousStart = -1
    this.previousLength = 0
  }

  next(text: string): RegExpExecArray | null {
    const { regex, wholeWord } = this.search
    for (;;) {
      if (this.previousStart + this.previousLength === text.length) return null      // the end of the text reached
      const match = regex.exec(text)
      if (!match) return null
      const start = match.index
      const length = match[0].length
      // an engine finds an empty match between the halves of a pair too ((?!\S) after an emoji): no place of the text, nothing can be put there
      if (length === 0 && start > 0 && (text.codePointAt(start - 1) ?? 0) > 0xffff) {
        regex.lastIndex = start + 1
        continue
      }
      if (start === this.previousStart && length === this.previousLength) {
        if (length > 0) return null      // the same range twice
        // an empty match does not move lastIndex: past one character (two units for a surrogate pair)
        regex.lastIndex += (text.codePointAt(regex.lastIndex) ?? 0) > 0xffff ? 2 : 1
        continue
      }
      this.previousStart = start
      this.previousLength = length
      if (!wholeWord || isWholeWordMatch(text, start, length)) return match
    }
  }
}

/** One match in a text; `groups` (the match, then its groups) only when asked for. */
export interface VsCodeMatch {
  start: number
  length: number
  groups: string[] | null
}

/** Every match in `text`, at most `limit` (_findMatchesInLine, or _doFindMatchesMultiline when `text` is the joined lines). */
export function matchesIn(search: VsCodeSearch, text: string, withGroups = false, limit = Infinity): VsCodeMatch[] {
  const found: VsCodeMatch[] = []
  if (!withGroups && search.simple !== null) {
    const { simple, wholeWord } = search
    for (let at = text.indexOf(simple); at !== -1 && found.length < limit; at = text.indexOf(simple, at + simple.length))
      if (!wholeWord || isWholeWordMatch(text, at, simple.length)) found.push({ start: at, length: simple.length, groups: null })
    return found
  }
  const searcher = new Searcher(search)
  searcher.reset(0)
  while (found.length < limit) {
    const match = searcher.next(text)
    if (!match) break
    found.push({ start: match.index, length: match[0].length, groups: withGroups ? [...match] : null })
  }
  return found
}

// ── the replace text ──

/**
 * Letters' cases, those of Unicode 16 and 17 written out as in the service (DocxReplaceText.cs NewPairs: each small letter, then its capital), so that
 * neither side's tables decide: the page's come with its browser.
 */
const NEW_PAIRS = '\u019b\ua7dc\u0264\ua7cb\u1c8a\u1c89\ua7cd\ua7cc\ua7cf\ua7ce\ua7d3\ua7d2\ua7d5\ua7d4\ua7db\ua7da'
const NEW_LETTERS = /[\u019b\u0264\u1c89\u1c8a\ua7cb-\ua7cf\ua7d2-\ua7d5\ua7da-\ua7dc]/g
const upper = (text: string) => text.toUpperCase().replace(NEW_LETTERS, (letter) => NEW_PAIRS[NEW_PAIRS.indexOf(letter) | 1]!)
const lower = (text: string) => text.toLowerCase().replace(NEW_LETTERS, (letter) => NEW_PAIRS[NEW_PAIRS.indexOf(letter) & ~1]!)

type CaseOperation = 'u' | 'U' | 'l' | 'L'
/** A fixed text, or a group of the match with the case operators written before it. */
type ReplacePiece = string | { group: number; caseOperations: CaseOperation[] }

export class ReplacePattern {
  private constructor(private readonly pieces: ReplacePiece[]) {}

  static fromStaticValue(value: string) { return new ReplacePattern([value]) }
  static parse(source: string) { return new ReplacePattern(parsePieces(source)) }

  /** The one fixed text, or null when a group of the match is in it. */
  private get staticValue(): string | null {
    if (this.pieces.length === 0) return ''
    const only = this.pieces[0]!
    return this.pieces.length === 1 && typeof only === 'string' ? only : null
  }
  /** The text depends on the match's groups. */
  get hasReplacementPatterns() { return this.staticValue === null }

  build(groups: string[] | null, preserveCase = false): string {
    const fixed = this.staticValue
    // as VS Code: preserve case works on a fixed text only
    if (fixed !== null) return preserveCase ? withCasePreserved(groups, fixed) : fixed
    return this.pieces.map((piece) => (typeof piece === 'string' ? piece : withCaseOperations(substitute(piece.group, groups), piece.caseOperations))).join('')
  }
}

function withCaseOperations(text: string, operations: CaseOperation[]): string {
  let result = ''
  let at = 0
  for (let i = 0; i < text.length; i++) {
    const operation = operations[at]
    if (!operation) return result + text.slice(i)
    result += operation === 'u' || operation === 'U' ? upper(text.charAt(i)) : lower(text.charAt(i))
    if (operation === 'u' || operation === 'l') at++
  }
  return result
}

/** $12 with one group reads as group 1 and "2"; a group past the last stays as written. */
function substitute(group: number, groups: string[] | null): string {
  if (groups === null) return ''
  if (group === 0) return groups[0] ?? ''
  let remainder = ''
  while (group > 0) {
    if (group < groups.length) return (groups[group] || '') + remainder
    remainder = String(group % 10) + remainder
    group = Math.floor(group / 10)
  }
  return '$' + remainder
}

/** parseReplaceString: \n \t \\ \u \U \l \L $$ $& $0 $1..$99; everything else stays as written. */
function parsePieces(source: string): ReplacePiece[] {
  const pieces: ReplacePiece[] = []
  let operations: CaseOperation[] = []
  let fixed = ''
  let last = 0
  const emitFixed = (upTo: number, value: string, next: number) => {
    fixed += source.slice(last, upTo) + value
    last = next
  }
  const emitGroup = (upTo: number, group: number, next: number) => {
    emitFixed(upTo, '', next)
    if (fixed) pieces.push(fixed)
    fixed = ''
    pieces.push({ group, caseOperations: operations })
    operations = []
  }
  const isDigit = (char: string | undefined) => char !== undefined && char >= '0' && char <= '9'
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (char !== '\\' && char !== '$') continue
    const start = i
    const next = source[++i]
    if (next === undefined) break
    if (char === '\\') {
      if (next === '\\') emitFixed(start, '\\', i + 1)
      else if (next === 'n') emitFixed(start, '\n', i + 1)
      else if (next === 't') emitFixed(start, '\t', i + 1)
      else if (next === 'u' || next === 'U' || next === 'l' || next === 'L') {
        emitFixed(start, '', i + 1)
        operations.push(next)
      }
    } else if (next === '$') emitFixed(start, '$', i + 1)
    else if (next === '0' || next === '&') emitGroup(start, 0, i + 1)
    else if (isDigit(next)) {
      let group = Number(next)
      if (isDigit(source[i + 1])) group = group * 10 + Number(source[++i])
      emitGroup(start, group, i + 1)
    }
  }
  emitFixed(source.length, '', source.length)
  if (fixed) pieces.push(fixed)
  return pieces
}

// ── preserve case (search.ts) ──

function withCasePreserved(groups: string[] | null, pattern: string): string {
  const match = groups?.[0]
  if (!match) return pattern
  const splitsAlike = (char: string) =>
    match.includes(char) && pattern.includes(char) && match.split(char).length === pattern.split(char).length
  const hyphens = splitsAlike('-')
  const underscores = splitsAlike('_')
  if (hyphens !== underscores) {
    const char = hyphens ? '-' : '_'
    const parts = match.split(char)
    return pattern.split(char).map((part, i) => withCasePreserved([parts[i]!], part)).join(char)
  }
  if (upper(match) === match) return upper(pattern)
  if (lower(match) === match) return lower(pattern)
  const first = match.charAt(0)
  if (!pattern) return pattern
  if (lower(first) !== first) return upper(pattern.charAt(0)) + pattern.slice(1)
  if (upper(first) !== first) return lower(pattern.charAt(0)) + pattern.slice(1)
  return pattern
}
