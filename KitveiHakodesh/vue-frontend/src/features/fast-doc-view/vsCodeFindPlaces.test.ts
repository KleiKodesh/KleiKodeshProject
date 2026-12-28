import { describe, expect, it } from 'vitest'
import { FoundPlaces, spansMark } from './vsCodeFindPlaces'

const range = (block: number, offset: number) => ({ start: { block, offset }, end: { block, offset: offset + 2 } })

describe('spansMark', () => {
  it('a custom mark is in a match whole or not at all', () => {
    expect([[0, 2], [2, 3], [1, 4], [2, 4], [4, 5]].map(([start, end]) => spansMark([2, 4], start!, end!))).toEqual([false, true, false, false, false])
  })
  it('a page or column break is in no match', () => {
    expect([[0, 2], [2, 2], [2, 3], [1, 4], [3, 4]].map(([start, end]) => spansMark([2, -2], start!, end!))).toEqual([false, false, true, true, false])
  })
})

describe('FoundPlaces.inBlock', () => {
  const found = FoundPlaces.of([range(1, 0), range(1, 5), range(3, 2), range(7, 0)])
  it('gives the matches of a block before the last listed one', () => {
    expect(found.inBlock(1)).toEqual([range(1, 0), range(1, 5)])
    expect(found.inBlock(2)).toEqual([])
    expect(found.inBlock(3)).toEqual([range(3, 2)])
  })
  it('gives null for the last listed block and past it, where the list may stop at its limit', () => {
    expect(found.inBlock(7)).toBeNull()
    expect(found.inBlock(9)).toBeNull()
    expect(FoundPlaces.EMPTY.inBlock(0)).toBeNull()
  })
})
