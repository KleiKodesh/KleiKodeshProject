import { describe, expect, it } from 'vitest'
import { shallowReactive } from 'vue'
import { FastDocViewBlockCache } from './fastDocViewBlockCache'

type Block = { index: number; html: string }

function fullCache(from: number): FastDocViewBlockCache<Block> {
  const cache = new FastDocViewBlockCache<Block>(800, shallowReactive(new Map<number, Block>()), 0.9)
  cache.store(Array.from({ length: 800 }, (_, i) => ({ index: from + i, html: `<p>${from + i}</p>` })), [from, from + 800])
  return cache
}

describe('FastDocViewBlockCache.splice', () => {
  it('follows a splice: blocks after move, removed ones go, edited ones turn stale', () => {
    const cache = fullCache(0)
    cache.splice(10, 12, 10)            // a join of three blocks into one
    expect(cache.get(10)?.html).toBe('<p>10</p>')
    expect(cache.isFresh(10)).toBe(false)
    expect(cache.get(11)?.html).toBe('<p>13</p>')
    expect(cache.get(797)?.html).toBe('<p>799</p>')
    expect(cache.has(798)).toBe(false)
    const moved = cache.get(6)
    cache.splice(5, 5, 7)               // an Enter twice
    expect(cache.get(8)).toBe(moved)               // the same object: nothing is made again for a row that only moved
    expect(moved).toEqual({ index: 8, html: '<p>6</p>' })
  })

  it('costs the cache, not the range: a select-all delete over 1M blocks and a 1M-block paste', () => {
    const cache = fullCache(500_000)
    let started = performance.now()
    cache.splice(0, 1_000_000, 0)
    const deleteMs = performance.now() - started
    expect(cache.size).toBe(0)
    const pasted = fullCache(0)
    started = performance.now()
    pasted.splice(0, 0, 1_000_000)
    const pasteMs = performance.now() - started
    expect(pasted.get(1_000_001)?.html).toBe('<p>1</p>')
    console.log(`[bench] cache splice: select-all delete over 1M blocks ${deleteMs.toFixed(2)} ms, 1M-block paste ${pasteMs.toFixed(2)} ms`)
    expect(deleteMs).toBeLessThan(50)
    expect(pasteMs).toBeLessThan(50)
  })
})

describe('FastDocViewBlockCache.markStaleRange', () => {
  it('marks only the cached blocks of a range, however long the range (a select-all over 50k blocks)', () => {
    const cache = fullCache(20_000)
    const t0 = performance.now()
    const marked = cache.markStaleRange(0, 49_999)
    const ms = performance.now() - t0
    console.log(`markStaleRange over 50,000 blocks with 800 cached: ${ms.toFixed(3)} ms`)
    expect(marked).toBe(800)
    expect(cache.isFresh(20_000)).toBe(false)
    expect(cache.markStaleRange(0, 200_000)).toBe(0)         // past ~125k a spread of the range would throw (RangeError)
  })
})
