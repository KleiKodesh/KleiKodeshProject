import { describe, expect, it } from 'vitest'
import { mergeByPosition, positionBitmap } from './heldResults'
import type { FullTextSearchResult } from './fullTextSearchTypes'

const hit = (indexPosition: number) => ({ indexPosition, lineId: indexPosition }) as FullTextSearchResult

describe('held results', () => {
  it('merges two index-ordered sets in index order', () => {
    const merged = mergeByPosition([hit(1), hit(5), hit(9)], [hit(2), hit(6), hit(10), hit(11)])
    expect(merged.map((h) => h.indexPosition)).toEqual([1, 2, 5, 6, 9, 10, 11])
  })

  it('returns a copy when nothing is new', () => {
    const held = [hit(3)]
    const merged = mergeByPosition(held, [])
    expect(merged).toEqual(held)
    expect(merged).not.toBe(held)
  })

  it('sets bit p of byte p / 8 for each held position', () => {
    const bits = positionBitmap([hit(1), hit(8), hit(17)])
    expect(bits.length).toBe(3)
    expect(bits[0]).toBe(0b10)
    expect(bits[1]).toBe(0b1)
    expect(bits[2]).toBe(0b10)
  })

  it('skips hits without a position', () => {
    expect(Array.from(positionBitmap([hit(0)]))).toEqual([0])
  })
})
