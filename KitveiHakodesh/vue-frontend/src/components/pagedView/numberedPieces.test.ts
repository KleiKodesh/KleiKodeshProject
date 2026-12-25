// The blocks held by their number: the same as a plain map after any edits, and an edit writes its own piece and one number for each piece after it.
import { describe, expect, it } from 'vitest'
import { NumberedPieces } from '../../../../FastDocView/paged-view/src/numberedPieces'

describe('NumberedPieces', () => {
  it('random puts, edits and drops: what a map with every number written holds', () => {
    let seed = 7
    const upTo = (most: number) => (seed = (seed * 48271) % 2147483647) % most
    for (let round = 0; round < 10; round++) {
      const pieces = new NumberedPieces<string>()
      let map = new Map<number, string>(), made = 0
      const sorted = () => [...map].sort(([a], [b]) => a - b)
      for (let step = 0; step < 200; step++) {
        const kind = upTo(10), first = upTo(3000)
        if (kind < 4) for (let number = first, end = first + upTo(200); number < end; number++) {
          const item = `item ${made++}`
          expect(pieces.set(number, item)).toBe(map.get(number))
          map.set(number, item)
        } else if (kind < 9) {
          const oldLast = first - 1 + upTo(upTo(4) ? 3 : 900), newLast = first - 1 + upTo(upTo(4) ? 3 : 900)
          const gone = sorted().filter(([number]) => number >= first && number <= oldLast).map(([, item]) => item)
          expect(pieces.replace(first, oldLast, newLast)).toEqual(gone)
          map = new Map(sorted().filter(([number]) => number < first || number > oldLast).map(([number, item]) => [number < first ? number : number + newLast - oldLast, item]))
        } else {
          const rest = upTo(7), gone = pieces.takeOut((_, number) => number % 7 === rest)
          expect(gone).toEqual(sorted().filter(([number]) => number % 7 === rest))
          for (const [number] of gone) map.delete(number)
        }
        expect([...pieces]).toEqual(sorted())
        for (let look = 0; look < 10; look++) { const number = upTo(4000); expect(pieces.get(number)).toBe(map.get(number)) }
      }
    }
  })

  it('a block more near the start of 50,000 held: its piece and the pieces after it are written', () => {
    const pieces = new NumberedPieces<number>()
    for (let number = 0; number < 50_000; number++) pieces.set(number, number)
    pieces.walked = 0
    expect(pieces.replace(100, 100, 101)).toEqual([100])
    expect(pieces.walked).toBeLessThan(512 + 50_000 / 256)
    expect(pieces.get(50_000)).toBe(49_999)
    expect(pieces.get(100)).toBeUndefined()
  })
})
