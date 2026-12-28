/**
 * Word deletes (Ctrl+Backspace / Ctrl+Delete) and word moves (Ctrl+Left / Ctrl+Right), ported from VS Code:
 * src/vs/editor/common/cursor/cursorWordOperations.ts (WordOperations.deleteWordLeft with WordNavigationType.WordStart,
 * deleteWordRight with WordEnd, _doFindPreviousWordOnLine / _doFindNextWordOnLine, _findStartOfWord / _findEndOfWord,
 * _deleteWordLeftWhitespace / _deleteWordRightWhitespace with whitespaceHeuristics on, VS Code's default), and
 * core/wordCharacterClassifier.ts (space and tab are whitespace, the word separators separators, the rest regular).
 * Not ported: the Intl word segmenter (VS Code's editor.wordSegmenterLocales is empty by default) and auto-closing pairs.
 * The paragraph is our line: a delete at its edge is the caller's (a join), as VS Code crosses to the line beside.
 *
 * The one change (rich text like Word, brief rule 3b; Word's own rule is not published, so LibreOffice's): a Hebrew
 * abbreviation or geresh stays one word. LibreOffice core i18npool/source/breakiterator/data/edit_word.txt (the word
 * rules its editing uses, ICU / UAX #29): "rule 7b and 7c: $Hebrew_Letter $ExFm* $Double_Quote $ExFm* $Hebrew_Letter",
 * $Double_Quote including RIGHT DOUBLE QUOTATION MARK (tdf#46950: a substitute for gershayim); "rule 6 and 7":
 * letter (MidLetter | MidNumLet | Single_Quote) letter; "rule 7a: $Hebrew_Letter $ExFm* $Single_Quote". So in רש"י and
 * רמב"ם the quote is a letter of the word, and so is the apostrophe after a Hebrew letter (ר', גמ'); $ExFm (niqqud,
 * cantillation, ZWJ, LRM / RLM, the soft hyphen) between them is passed over; both classes come from ICU's data
 * (unicodeWordBreak.ts). LibreOffice's rule for other letters (an apostrophe inside "don't") is intentionally not
 * ported: outside Hebrew the words stay exactly VS Code's.
 * A field is one character that no word holds: LibreOffice gives its text with the field's character in it to ICU
 * (swcrsr.cxx SwCursor::GoNextWordWT, SelectWordWT), where such a character breaks a word on both sides.
 * What has a place and no letter (THING: a picture, a note's mark; the caller puts them in the text) is a word alone, two that touch are two (asked
 * of LibreOffice 24.2: Ctrl+arrows stop on both sides of each, Ctrl+Backspace takes one, with the space between it and the caret).
 */
import { FIELD_CHARACTER, lineAround, THING } from '@/features/notebooks/notebookDomText'
import { EXTEND_FORMAT, HEBREW_LETTER } from './unicodeWordBreak'

/** VS Code's default editor.wordSeparators (core/wordHelper.ts USUAL_WORD_SEPARATORS). */
export const USUAL_WORD_SEPARATORS = '`~!@#$%^&*()-=+[{]}\\|;:\'",.<>/?'

const enum CharClass { Regular, Whitespace, WordSeparator, Thing }
const enum WordType { None, Regular, Separator, Thing }

/** The code point beside UTF-16 index `index` going `step`: its text and where it starts, or null at the edge. */
function codePointBeside(text: string, index: number, step: 1 | -1): { char: string; at: number } | null {
  if (step === 1) {
    const at = index + (index >= 0 && index < text.length && (text.codePointAt(index) ?? 0) > 0xFFFF ? 2 : 1)
    if (at >= text.length) return null
    return { char: String.fromCodePoint(text.codePointAt(at)!), at }
  }
  let at = index - 1
  if (at < 0) return null
  if (at > 0 && /[\uDC00-\uDFFF]/.test(text[at]!) && /[\uD800-\uDBFF]/.test(text[at - 1]!)) at--
  return { char: String.fromCodePoint(text.codePointAt(at)!), at }
}

/** Whether the code point next to `index` going `step`, $ExFm passed over, is a Hebrew letter (ICU Hebrew_Letter). */
function hebrewLetterBeside(text: string, index: number, step: 1 | -1): boolean {
  let beside = codePointBeside(text, index, step)
  while (beside && EXTEND_FORMAT.test(beside.char)) beside = codePointBeside(text, beside.at, step)
  return !!beside && HEBREW_LETTER.test(beside.char)
}

/** The character class at `index` (wordCharacterClassifier.ts), with LibreOffice's Hebrew quote rules (see the top). */
function classAt(text: string, index: number): CharClass {
  const char = text[index]!
  if (char === ' ' || char === '\t') return CharClass.Whitespace
  if (char === THING) return CharClass.Thing
  if (char === FIELD_CHARACTER) return CharClass.WordSeparator
  if (!USUAL_WORD_SEPARATORS.includes(char)) return CharClass.Regular
  if ((char === '"' || char === "'") && hebrewLetterBeside(text, index, -1)
      && (char === "'" || hebrewLetterBeside(text, index, 1))) return CharClass.Regular
  return CharClass.WordSeparator
}

function findEndOfWord(text: string, wordType: WordType, startIndex: number): number {
  for (let index = startIndex; index < text.length; index++) {
    const kind = classAt(text, index)
    if (kind === CharClass.Whitespace || kind === CharClass.Thing) return index
    if (wordType === WordType.Regular && kind === CharClass.WordSeparator) return index
    if (wordType === WordType.Separator && kind === CharClass.Regular) return index
  }
  return text.length
}

function findStartOfWord(text: string, wordType: WordType, startIndex: number): number {
  for (let index = startIndex; index >= 0; index--) {
    const kind = classAt(text, index)
    if (kind === CharClass.Whitespace || kind === CharClass.Thing) return index + 1
    if (wordType === WordType.Regular && kind === CharClass.WordSeparator) return index + 1
    if (wordType === WordType.Separator && kind === CharClass.Regular) return index + 1
  }
  return 0
}

type FoundWord = { start: number; end: number; wordType: WordType; nextCharClass: CharClass }

/** _doFindPreviousWordOnLine: the word before `offset` (IFindWordResult: start, end, its type, the class that ended it), or null. */
function previousWord(text: string, offset: number): FoundWord | null {
  let wordType = WordType.None
  for (let index = offset - 1; index >= 0; index--) {
    const kind = classAt(text, index)
    if (kind === CharClass.Regular) {
      if (wordType === WordType.Separator) return { start: index + 1, end: findEndOfWord(text, wordType, index + 1), wordType, nextCharClass: kind }
      wordType = WordType.Regular
    } else if (kind === CharClass.WordSeparator) {
      if (wordType === WordType.Regular) return { start: index + 1, end: findEndOfWord(text, wordType, index + 1), wordType, nextCharClass: kind }
      wordType = WordType.Separator
    } else if (wordType !== WordType.None) {
      return { start: index + 1, end: findEndOfWord(text, wordType, index + 1), wordType, nextCharClass: kind }
    } else if (kind === CharClass.Thing) return { start: index, end: index + 1, wordType: WordType.Thing, nextCharClass: kind }
  }
  return wordType !== WordType.None ? { start: 0, end: findEndOfWord(text, wordType, 0), wordType, nextCharClass: CharClass.Whitespace } : null
}

/** _doFindNextWordOnLine: the word from `offset` on (IFindWordResult), or null. */
function nextWord(text: string, offset: number): FoundWord | null {
  let wordType = WordType.None
  for (let index = offset; index < text.length; index++) {
    const kind = classAt(text, index)
    if (kind === CharClass.Regular) {
      if (wordType === WordType.Separator) return { start: findStartOfWord(text, wordType, index - 1), end: index, wordType, nextCharClass: kind }
      wordType = WordType.Regular
    } else if (kind === CharClass.WordSeparator) {
      if (wordType === WordType.Regular) return { start: findStartOfWord(text, wordType, index - 1), end: index, wordType, nextCharClass: kind }
      wordType = WordType.Separator
    } else if (wordType !== WordType.None) {
      return { start: findStartOfWord(text, wordType, index - 1), end: index, wordType, nextCharClass: kind }
    } else if (kind === CharClass.Thing) return { start: index, end: index + 1, wordType: WordType.Thing, nextCharClass: kind }
  }
  return wordType !== WordType.None ? { start: findStartOfWord(text, wordType, text.length - 1), end: text.length, wordType, nextCharClass: CharClass.Whitespace } : null
}

/** deleteWordLeft (WordStart, whitespace heuristics): where a Ctrl+Backspace at `offset` deletes from (0 at the start). */
export function deleteWordLeftFrom(text: string, offset: number): number {
  if (offset <= 0) return 0
  // _deleteWordLeftWhitespace: two or more spaces/tabs before the caret go alone
  let lastNonWhitespace = offset - 1
  while (lastNonWhitespace >= 0 && (text[lastNonWhitespace] === ' ' || text[lastNonWhitespace] === '\t')) lastNonWhitespace--
  if (lastNonWhitespace + 1 < offset - 1) return lastNonWhitespace + 1
  const word = previousWord(text, offset)
  return word ? word.start : 0
}

/** deleteWordRight (WordEnd, whitespace heuristics): where a Ctrl+Delete at `offset` deletes to (the end at the end). */
export function deleteWordRightTo(text: string, offset: number): number {
  if (offset >= text.length) return text.length
  // _deleteWordRightWhitespace: spaces/tabs after the caret go alone
  let firstNonWhitespace = offset
  while (firstNonWhitespace < text.length && (text[firstNonWhitespace] === ' ' || text[firstNonWhitespace] === '\t')) firstNonWhitespace++
  if (offset < firstNonWhitespace) return firstNonWhitespace
  const word = nextWord(text, offset)
  return word ? word.end : text.length
}

/** A place in the document: a paragraph (our line; in a table's text each cell paragraph is one) and an offset in its text. */
export interface WordPlace { block: number; offset: number }

/**
 * Ctrl+Left: WordOperations.moveWordLeft with WordNavigationType.WordStartFast (wordOperations.ts CursorWordLeft, the
 * Ctrl+Left binding; one cursor). At a paragraph's start it goes to the end of the paragraph before, then to the start
 * of the word before; a lone separator followed by a regular character is skipped. Null when a paragraph's text is not
 * known (`textOf` undefined).
 */
export function wordLeft(from: WordPlace, textOf: (block: number) => string | undefined): WordPlace | null {
  let block = from.block
  let text = textOf(block)
  if (text === undefined) return null
  let offset = Math.min(from.offset, text.length)
  let line = lineAround(text, offset)
  if (offset === line.start && offset > 0) line = lineAround(text, --offset)      // a table: the cell paragraph before
  else if (offset === 0 && block > 0) {
    block--
    text = textOf(block)
    if (text === undefined) return null
    offset = text.length
    line = lineAround(text, offset)
  }
  text = text.slice(line.start, line.end)
  let word = previousWord(text, offset - line.start)
  if (word && word.wordType === WordType.Separator && word.end - word.start === 1 && word.nextCharClass === CharClass.Regular)
    word = previousWord(text, word.start)
  return { block, offset: line.start + (word ? word.start : 0) }
}

/**
 * Ctrl+Right: WordOperations.moveWordRight with WordNavigationType.WordEnd (wordOperations.ts CursorWordEndRight, the
 * Ctrl+Right binding). At a paragraph's end it goes to the start of the next paragraph, then to the end of the next
 * word; a lone separator followed by a regular character is skipped. Null when a paragraph's text is not known.
 */
export function wordRight(from: WordPlace, textOf: (block: number) => string | undefined, blockCount: number): WordPlace | null {
  let block = from.block
  let text = textOf(block)
  if (text === undefined) return null
  let offset = Math.min(from.offset, text.length)
  let line = lineAround(text, offset)
  if (offset === line.end && offset < text.length) line = lineAround(text, ++offset)      // a table: the next cell paragraph
  else if (offset === text.length && block + 1 < blockCount) {
    block++
    text = textOf(block)
    if (text === undefined) return null
    offset = 0
    line = lineAround(text, offset)
  }
  text = text.slice(line.start, line.end)
  let word = nextWord(text, offset - line.start)
  if (word && word.wordType === WordType.Separator && word.end - word.start === 1 && word.nextCharClass === CharClass.Regular)
    word = nextWord(text, word.end)
  return { block, offset: line.start + (word ? word.end : text.length) }
}
