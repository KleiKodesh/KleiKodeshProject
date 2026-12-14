import { describe, expect, it } from 'vitest'
import { nextCharLength, prevCharLength } from './fastDocViewGraphemes'

describe('grapheme steps (VS Code strings.ts nextCharLength / prevCharLength)', () => {
  // shin + shin dot + qamats, then bet + dagesh + segol: two letters, three units each
  const pointed = 'שָׁבֶּ'
  it('a pointed letter is one step', () => {
    expect(nextCharLength(pointed, 0)).toBe(3)
    expect(nextCharLength(pointed, 3)).toBe(3)
    expect(prevCharLength(pointed, 6)).toBe(3)
    expect(prevCharLength(pointed, 3)).toBe(3)
  })
  it('a surrogate pair is one step', () => {
    const s = 'א😀ב'
    expect(nextCharLength(s, 1)).toBe(2)
    expect(prevCharLength(s, 3)).toBe(2)
  })
  it('plain letters are one unit', () => {
    expect(nextCharLength('אב', 0)).toBe(1)
    expect(prevCharLength('אב', 2)).toBe(1)
  })
})
