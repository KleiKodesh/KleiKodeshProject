import { describe, expect, it } from 'vitest'
import { isOrderedPairs, joinedSpans, mergeDirtyRanges, nextIdleRange, takeDirty, type DirtyRange } from '../../../../FastDocView/paged-view/src/pagedDirtyRanges'

const BLOCKS = 50_000

/** A Replace All's changed blocks as the service lists them: [first, last] pairs, adjacent blocks joined. */
function replaceAllPairs(every: number, offset: number): number[] {
  const pairs: number[] = []
  for (let block = offset; block < BLOCKS; block += every) {
    if (pairs.length > 0 && pairs[pairs.length - 1]! >= block - 1) pairs[pairs.length - 1] = block
    else pairs.push(block, block)
  }
  return pairs
}

const blocksIn = (ranges: readonly DirtyRange[]) => ranges.reduce((sum, range) => sum + range.last - range.first + 1, 0)

describe('Pages view: a Replace All lays out only the changed blocks, the shown pages first (LibreOffice SwLayAction / SwLayIdle)', () => {
  it('marks only the changed paragraphs of 50,000, lays out the shown pages first, then the rest from there on', () => {
    const pairs = replaceAllPairs(37, 5)
    const changed = pairs.length / 2
    expect(isOrderedPairs(pairs)).toBe(true)

    const started = performance.now()
    let dirty = mergeDirtyRanges([], pairs)
    const mergeMs = performance.now() - started
    // only the changed paragraphs are dirty: never the blocks between the first match and the last
    expect(blocksIn(dirty)).toBe(changed)
    expect(dirty.length).toBe(changed)

    // the shown pages (blocks [20,000, 20,060)): their changed blocks are laid out now, nothing else
    const shown = takeDirty(dirty, 20_000, 20_059)
    expect(shown.span).not.toBeNull()
    expect(shown.span!.first).toBeGreaterThanOrEqual(20_000)
    expect(shown.span!.last).toBeLessThanOrEqual(20_059)
    expect(shown.span!.last - shown.span!.first).toBeLessThan(60)
    dirty = shown.kept
    expect(blocksIn(dirty)).toBe(changed - pairsInside(pairs, 20_000, 20_059))

    // idle steps: one changed range each, from the shown pages on, then those before them; all done in the end
    const order: number[] = []
    let steps = 0
    while (dirty.length > 0) {
      const range = nextIdleRange(dirty, 20_000)!
      const taken = takeDirty(dirty, range.first, range.last)
      expect(taken.span).toEqual(range)                 // one range a step: never the blocks between two matches
      order.push(range.first)
      dirty = taken.kept
      steps++
    }
    expect(steps).toBe(changed - pairsInside(pairs, 20_000, 20_059))
    const firstBefore = order.findIndex(block => block < 20_000)
    expect(order.slice(0, firstBefore).every(block => block >= 20_060)).toBe(true)
    expect(order.slice(firstBefore).every(block => block < 20_000)).toBe(true)
    expect(mergeMs).toBeLessThan(50)
    console.log(`[pagedDirtyRanges] ${changed} changed paragraphs of ${BLOCKS}: merged in ${mergeMs.toFixed(2)} ms, ${steps} idle steps`)
  })

  it('joins adjacent and overlapping ranges with ones already dirty', () => {
    expect(mergeDirtyRanges([{ first: 3, last: 5 }, { first: 20, last: 20 }], [0, 1, 6, 8, 19, 25])).toEqual([
      { first: 0, last: 1 }, { first: 3, last: 8 }, { first: 19, last: 25 },
    ])
    expect(isOrderedPairs([4, 2])).toBe(false)
    expect(isOrderedPairs([1, 2, 2, 3])).toBe(false)
  })
})

function pairsInside(pairs: readonly number[], from: number, to: number): number {
  let count = 0
  for (let k = 0; k < pairs.length; k += 2) if (pairs[k]! >= from && pairs[k + 1]! <= to) count++
  return count
}

describe('Pages view: the pages drawn, in the groups that follow each other', () => {
  it('a list counted on while the reader is at its end: the caret\'s page and the end, never the pages between', () => {
    // the caret's page and the one after it, and three at the end, in the order the rows were drawn
    const pages = [{ from: 49_885, end: 49_941 }, { from: 0, end: 55 }, { from: 49_995, end: 50_002 }, { from: 54, end: 110 }, { from: 49_940, end: 49_995 }]
    const spans = joinedSpans(pages)
    expect(spans).toEqual([{ from: 0, end: 110 }, { from: 49_885, end: 50_002 }])
    let dirty: DirtyRange[] = [{ first: 1, last: 50_001 }], laidOut = 0
    for (const { from, end } of spans) {
      const { span, kept } = takeDirty(dirty, from, end - 1)
      laidOut += span!.last - span!.first + 1
      dirty = kept
    }
    expect(laidOut).toBe(109 + 117)
    expect(dirty).toEqual([{ first: 110, last: 49_884 }])
  })

  it('leaves the pages given as they are, and takes an empty list', () => {
    const pages = [{ from: 5, end: 9 }, { from: 0, end: 5 }]
    expect(joinedSpans(pages)).toEqual([{ from: 0, end: 9 }])
    expect(pages).toEqual([{ from: 5, end: 9 }, { from: 0, end: 5 }])
    expect(joinedSpans([])).toEqual([])
  })
})
