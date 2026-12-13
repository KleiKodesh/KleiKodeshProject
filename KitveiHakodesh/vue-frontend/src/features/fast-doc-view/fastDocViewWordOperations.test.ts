import { describe, expect, test } from 'vitest'
import { deleteWordLeftFrom, deleteWordRightTo } from './fastDocViewWordOperations'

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
})
