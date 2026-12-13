/**
 * Word deletes (Ctrl+Backspace / Ctrl+Delete) inside one paragraph's text, ported from VS Code:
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
 * cantillation) between them is passed over.
 */

/** VS Code's default editor.wordSeparators (core/wordHelper.ts USUAL_WORD_SEPARATORS). */
export const USUAL_WORD_SEPARATORS = '`~!@#$%^&*()-=+[{]}\\|;:\'",.<>/?'

const enum CharClass { Regular, Whitespace, WordSeparator }
const enum WordType { None, Regular, Separator }

const HEBREW_LETTER = /[\u05D0-\u05EA\u05EF-\u05F2\uFB1D-\uFB4F]/
const HEBREW_MARK = /[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/        // niqqud and cantillation ($ExFm)

/** The Hebrew letter next to `index` going `step` (marks passed over), or false. */
function hebrewLetterBeside(text: string, index: number, step: 1 | -1): boolean {
  let at = index + step
  while (at >= 0 && at < text.length && HEBREW_MARK.test(text[at]!)) at += step
  return at >= 0 && at < text.length && HEBREW_LETTER.test(text[at]!)
}

/** The character class at `index` (wordCharacterClassifier.ts), with LibreOffice's Hebrew quote rules (see the top). */
function classAt(text: string, index: number): CharClass {
  const char = text[index]!
  if (char === ' ' || char === '\t') return CharClass.Whitespace
  if (!USUAL_WORD_SEPARATORS.includes(char)) return CharClass.Regular
  if ((char === '"' || char === "'") && hebrewLetterBeside(text, index, -1)
      && (char === "'" || hebrewLetterBeside(text, index, 1))) return CharClass.Regular
  return CharClass.WordSeparator
}

function findEndOfWord(text: string, wordType: WordType, startIndex: number): number {
  for (let index = startIndex; index < text.length; index++) {
    const kind = classAt(text, index)
    if (kind === CharClass.Whitespace) return index
    if (wordType === WordType.Regular && kind === CharClass.WordSeparator) return index
    if (wordType === WordType.Separator && kind === CharClass.Regular) return index
  }
  return text.length
}

function findStartOfWord(text: string, wordType: WordType, startIndex: number): number {
  for (let index = startIndex; index >= 0; index--) {
    const kind = classAt(text, index)
    if (kind === CharClass.Whitespace) return index + 1
    if (wordType === WordType.Regular && kind === CharClass.WordSeparator) return index + 1
    if (wordType === WordType.Separator && kind === CharClass.Regular) return index + 1
  }
  return 0
}

/** _doFindPreviousWordOnLine: the word before `offset` (start, end), or null. */
function previousWord(text: string, offset: number): { start: number; end: number } | null {
  let wordType = WordType.None
  for (let index = offset - 1; index >= 0; index--) {
    const kind = classAt(text, index)
    if (kind === CharClass.Regular) {
      if (wordType === WordType.Separator) return { start: index + 1, end: findEndOfWord(text, wordType, index + 1) }
      wordType = WordType.Regular
    } else if (kind === CharClass.WordSeparator) {
      if (wordType === WordType.Regular) return { start: index + 1, end: findEndOfWord(text, wordType, index + 1) }
      wordType = WordType.Separator
    } else if (wordType !== WordType.None) {
      return { start: index + 1, end: findEndOfWord(text, wordType, index + 1) }
    }
  }
  return wordType !== WordType.None ? { start: 0, end: findEndOfWord(text, wordType, 0) } : null
}

/** _doFindNextWordOnLine: the word from `offset` on (start, end), or null. */
function nextWord(text: string, offset: number): { start: number; end: number } | null {
  let wordType = WordType.None
  for (let index = offset; index < text.length; index++) {
    const kind = classAt(text, index)
    if (kind === CharClass.Regular) {
      if (wordType === WordType.Separator) return { start: findStartOfWord(text, wordType, index - 1), end: index }
      wordType = WordType.Regular
    } else if (kind === CharClass.WordSeparator) {
      if (wordType === WordType.Regular) return { start: findStartOfWord(text, wordType, index - 1), end: index }
      wordType = WordType.Separator
    } else if (wordType !== WordType.None) {
      return { start: findStartOfWord(text, wordType, index - 1), end: index }
    }
  }
  return wordType !== WordType.None ? { start: findStartOfWord(text, wordType, text.length - 1), end: text.length } : null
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
