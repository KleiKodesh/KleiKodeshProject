import { describe, expect, it, test } from 'vitest'
import { deleteWordLeftFrom, deleteWordRightTo, wordLeft, wordRight } from './fastDocViewWordOperations'

// Expected edges worked out from VS Code's cursorWordOperations.ts deleteWordLeft (WordStart) / deleteWordRight (WordEnd).
describe('word deletes (VS Code deleteWordLeft / deleteWordRight)', () => {
  test('Ctrl+Backspace stops at punctuation: a run of separators is its own word', () => {
    expect(deleteWordLeftFrom('שלום, עולם', 4)).toBe(0)           // after "שלום": the word
    expect(deleteWordLeftFrom('שלום, עולם', 5)).toBe(4)           // after the comma: the comma alone
    expect(deleteWordLeftFrom('שלום...', 7)).toBe(4)              // the dots alone, the word stays
    expect(deleteWordLeftFrom('ספר.פרק', 7)).toBe(4)              // after "פרק": the word up to the dot
  })
  test('one space then a word: the word and the space', () => {
    expect(deleteWordLeftFrom('אחת שתיים ', 10)).toBe(4)
  })
  test('two or more spaces before the caret: the spaces alone (whitespace heuristics)', () => {
    expect(deleteWordLeftFrom('אחת   ', 6)).toBe(3)
  })
  test('at the start: nothing on the line (the caller joins)', () => {
    expect(deleteWordLeftFrom('אחת', 0)).toBe(0)
  })
  test('Ctrl+Delete: to the word end, punctuation alone, spaces alone', () => {
    expect(deleteWordRightTo('שלום, עולם', 0)).toBe(4)
    expect(deleteWordRightTo('שלום, עולם', 4)).toBe(5)
    expect(deleteWordRightTo('שלום, עולם', 5)).toBe(6)
    expect(deleteWordRightTo('אחת', 3)).toBe(3)
  })
  test('Ctrl+Delete: two or more spaces after the caret go alone', () => {
    expect(deleteWordRightTo('אחת   שתיים', 3)).toBe(6)
  })
  test('Ctrl+Delete: a separator run is its own word', () => {
    expect(deleteWordRightTo('..אב', 0)).toBe(2)
    expect(deleteWordRightTo('..אב', 2)).toBe(4)
  })
  test('a field is no part of the word beside it', () => {
    expect(deleteWordLeftFrom('אב\uFFFCגד', 5)).toBe(3)
    expect(deleteWordLeftFrom('אב\uFFFCגד', 3)).toBe(2)
    expect(deleteWordRightTo('אב\uFFFCגד', 0)).toBe(2)
  })
  test('all-whitespace text', () => {
    expect(deleteWordLeftFrom('   ', 3)).toBe(0)
    expect(deleteWordLeftFrom(' ', 1)).toBe(0)
    expect(deleteWordRightTo('   ', 0)).toBe(3)
  })
  test('Hebrew abbreviations stay one word (LibreOffice edit_word.txt rules 7a-7c)', () => {
    expect(deleteWordLeftFrom('ספר רש"י', 8)).toBe(4)
    expect(deleteWordLeftFrom('דברי רמב"ם', 10)).toBe(5)
    expect(deleteWordRightTo('רש"י כתב', 0)).toBe(4)
    expect(deleteWordLeftFrom('ראה גמ\'', 7)).toBe(4)           // a geresh after a letter
    expect(deleteWordLeftFrom('אמר "שלום"', 10)).toBe(9)          // a closing quote after a word is punctuation
    expect(deleteWordLeftFrom('word"s', 6)).toBe(5)               // not Hebrew: VS Code's separators
  })
  test('marks between the letters and the quote are passed over ($ExFm from ICU data)', () => {
    const cases = ['\u05E8\u05B7\u05E9"\u05D9', '\u05E8\u05E9\u200F"\u05D9', '\u05E8\u05E9\u201D\u05D9', '\u05E9\u05C1\u05E8"\u05D9']
    for (const word of cases) {
      const text = 'ספר ' + word
      expect(deleteWordLeftFrom(text, text.length), word).toBe(4)
      expect(deleteWordRightTo(word + ' כתב', 0), word).toBe(word.length)
    }
  })
  test('an astral Extend mark (two UTF-16 units) between a letter and the quote is passed over whole', () => {
    // U+1D167 MUSICAL SYMBOL COMBINING TREMOLO-1: Word_Break=Extend, outside the BMP (a surrogate pair)
    for (const word of ['\u05E8\u05E9\u{1D167}"\u05D9', '\u05E8\u05E9"\u{1D167}\u05D9']) {
      const text = 'ספר ' + word
      expect(deleteWordLeftFrom(text, text.length), word).toBe(4)
      expect(deleteWordRightTo(word + ' כתב', 0), word).toBe(word.length)
    }
  })
})


describe('word moves (VS Code moveWordLeft WordStartFast / moveWordRight WordEnd)', () => {
  const lines = ['foo bar.baz  qux', 'שלום עולם', '']
  const textOf = (block: number) => lines[block]
  it('Ctrl+Left: to the start of the word before; a lone separator before a letter is skipped', () => {
    expect(wordLeft({ block: 0, offset: 16 }, textOf)).toEqual({ block: 0, offset: 13 })
    expect(wordLeft({ block: 0, offset: 13 }, textOf)).toEqual({ block: 0, offset: 8 })
    // "bar.baz": from "baz" start the "." (one separator, a regular after it) is passed over to "bar"
    expect(wordLeft({ block: 0, offset: 8 }, textOf)).toEqual({ block: 0, offset: 4 })
    expect(wordLeft({ block: 0, offset: 4 }, textOf)).toEqual({ block: 0, offset: 0 })
    expect(wordLeft({ block: 0, offset: 0 }, textOf)).toEqual({ block: 0, offset: 0 })
  })
  it('Ctrl+Right: to the end of the next word; at a paragraph end to the next paragraph', () => {
    expect(wordRight({ block: 0, offset: 0 }, textOf, 3)).toEqual({ block: 0, offset: 3 })
    expect(wordRight({ block: 0, offset: 3 }, textOf, 3)).toEqual({ block: 0, offset: 7 })
    expect(wordRight({ block: 0, offset: 7 }, textOf, 3)).toEqual({ block: 0, offset: 11 })
    expect(wordRight({ block: 0, offset: 16 }, textOf, 3)).toEqual({ block: 1, offset: 4 })
    expect(wordRight({ block: 1, offset: 9 }, textOf, 3)).toEqual({ block: 2, offset: 0 })
    expect(wordRight({ block: 2, offset: 0 }, textOf, 3)).toEqual({ block: 2, offset: 0 })
  })
  it('Ctrl+Left at a paragraph start goes to the start of the last word of the paragraph before', () => {
    expect(wordLeft({ block: 1, offset: 0 }, textOf)).toEqual({ block: 0, offset: 13 })
  })
  it('a paragraph whose text is not known: no move (the caller keeps the browser\'s)', () => {
    expect(wordLeft({ block: 1, offset: 0 }, (b) => b === 1 ? 'x' : undefined)).toBeNull()
  })
})

describe('word moves in a table', () => {
  const text = 'אב גד\x07\x07הו'
  it('go from cell to cell, each cell paragraph a line', () => {
    const textOf = () => text
    expect(wordRight({ block: 0, offset: 3 }, textOf, 1)).toEqual({ block: 0, offset: 5 })
    expect(wordRight({ block: 0, offset: 5 }, textOf, 1)).toEqual({ block: 0, offset: 6 })
    expect(wordRight({ block: 0, offset: 6 }, textOf, 1)).toEqual({ block: 0, offset: 9 })
    expect(wordLeft({ block: 0, offset: 9 }, textOf)).toEqual({ block: 0, offset: 7 })
    expect(wordLeft({ block: 0, offset: 7 }, textOf)).toEqual({ block: 0, offset: 6 })
    expect(wordLeft({ block: 0, offset: 6 }, textOf)).toEqual({ block: 0, offset: 3 })
  })
})
