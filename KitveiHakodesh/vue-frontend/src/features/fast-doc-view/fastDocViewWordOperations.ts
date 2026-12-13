/**
 * Word deletes (Ctrl+Backspace / Ctrl+Delete) inside one paragraph's text, ported from VS Code:
 * src/vs/editor/common/cursor/cursorWordOperations.ts (WordOperations.deleteWordLeft with WordNavigationType.WordStart,
 * deleteWordRight with WordEnd, _doFindPreviousWordOnLine / _doFindNextWordOnLine, _findStartOfWord / _findEndOfWord,
 * _deleteWordLeftWhitespace / _deleteWordRightWhitespace with whitespaceHeuristics on, VS Code's default), and
 * core/wordCharacterClassifier.ts (space and tab are whitespace, the word separators separators, the rest regular).
 * Not ported: the Intl word segmenter (VS Code's editor.wordSegmenterLocales is empty by default) and auto-closing pairs.
 * The paragraph is our line: a delete at its edge is the caller's (a join), as VS Code crosses to the line beside.
 */

/** VS Code's default editor.wordSeparators (core/wordHelper.ts USUAL_WORD_SEPARATORS). */
export const USUAL_WORD_SEPARATORS = '`~!@#$%^&*()-=+[{]}\\|;:\'",.<>/?'

const enum CharClass { Regular, Whitespace, WordSeparator }
const enum WordType { None, Regular, Separator }

function classOf(char: string): CharClass {
  if (char === ' ' || char === '\t') return CharClass.Whitespace
  return USUAL_WORD_SEPARATORS.includes(char) ? CharClass.WordSeparator : CharClass.Regular
}

function findEndOfWord(text: string, wordType: WordType, startIndex: number): number {
  for (let index = startIndex; index < text.length; index++) {
    const kind = classOf(text[index]!)
    if (kind === CharClass.Whitespace) return index
    if (wordType === WordType.Regular && kind === CharClass.WordSeparator) return index
    if (wordType === WordType.Separator && kind === CharClass.Regular) return index
  }
  return text.length
}

function findStartOfWord(text: string, wordType: WordType, startIndex: number): number {
  for (let index = startIndex; index >= 0; index--) {
    const kind = classOf(text[index]!)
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
    const kind = classOf(text[index]!)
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
    const kind = classOf(text[index]!)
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
