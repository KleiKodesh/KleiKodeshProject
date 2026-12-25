import { describe, expect, it } from 'vitest'
import { PagedWeights } from '../../../../FastDocView/paged-view/src/pagedWeights'

/** A fixed pseudo-random sequence of whole numbers below `end`. */
function numbers(seed: number) {
  let state = seed
  return (end: number) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor(state / 2147483648 * end) }
}

describe('PagedWeights', () => {
  it('random edits: the sums are those of the plain list', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const next = numbers(seed), list = Array.from({ length: next(2000) }, () => next(300)), weights = new PagedWeights(Int32Array.from(list))
      for (let edit = 0; edit < 40; edit++) {
        const first = next(list.length + 3), oldLast = first - 1 + next(next(4) === 0 ? 900 : 3), count = next(next(4) === 0 ? 1500 : 3), weight = list[first]
        weights.splice(first, oldLast, first + count - 1)
        if (weight !== undefined) list.splice(first, oldLast - first + 1, ...new Array<number>(count).fill(weight))
        expect(weights.length).toBe(list.length)
        for (const end of [0, first, first + count, next(list.length + 1), list.length, list.length + 9]) expect(weights.before(end)).toBe(list.slice(0, end).reduce((sum, one) => sum + one, 0))
      }
    }
  })
  it('blocks weighed as they are read; those past the last one held are passed over', () => {
    const weights = new PagedWeights(new Int32Array(1_000).fill(10))
    weights.weigh(250, Array.from({ length: 20 }, () => 30))
    expect([250, 260, 270, 1_000].map((end) => weights.before(end))).toEqual([2_500, 2_800, 3_100, 10_400])
    weights.weigh(999, [50, 70, 90])
    expect([weights.length, weights.total]).toEqual([1_000, 10_440])
  })
  it('blocks that have no weight here (the endnotes) come and go after the last one: nothing is written for them', () => {
    const weights = new PagedWeights(Int32Array.from({ length: 100 }, (_, block) => block === 99 ? 3_000 : 10))
    for (const [oldLast, newLast] of [[99, 101], [101, 103], [103, 99]] as const) {
      weights.splice(99, oldLast, newLast, 100)
      expect([weights.length, weights.total]).toEqual([100, 3_990])
    }
    weights.splice(99, 99, 100, 101)          // an Enter in the last one
    expect([weights.length, weights.total]).toEqual([101, 6_990])
  })
  it('an Enter reads and writes as many weights in a long document as in a short one', () => {
    const [short, long] = [2_000, 1_000_000].map((length) => {
      const weights = new PagedWeights(new Int32Array(length).fill(10))
      expect(weights.total).toBe(length * 10)
      const before = weights.touched
      weights.splice(700, 700, 701)
      expect(weights.before(900)).toBe(9_000)
      expect(weights.total).toBe((length + 1) * 10)
      return weights.touched - before
    })
    expect(long).toBe(short)
    expect(long).toBeLessThan(2_000)
  })
})
