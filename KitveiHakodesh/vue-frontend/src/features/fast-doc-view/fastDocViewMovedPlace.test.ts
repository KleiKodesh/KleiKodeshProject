import { describe, expect, it } from 'vitest'
import { placeMovedWithBlocks } from './fastDocViewMovedPlace'

describe('placeMovedWithBlocks', () => {
  it('keeps the place on its blocks while another window adds and deletes blocks', () => {
    let spliced!: (first: number, oldLast: number, newLast: number) => void
    const place = placeMovedWithBlocks(() => [7, 9], (listener) => { spliced = listener })()
    spliced(2, 2, 5)
    expect(place).toEqual([10, 12])
    spliced(0, 4, 0)
    expect(place).toEqual([6, 8])
    spliced(20, 20, 25)
    expect(place).toEqual([6, 8])
    spliced(5, 7, 5)            // its first block deleted: the one left there
    expect(place).toEqual([5, 6])
  })

  it('keeps a place a command still waits with after another menu was opened', () => {
    let spliced!: (first: number, oldLast: number, newLast: number) => void
    const read = placeMovedWithBlocks(() => [100, 100], (listener) => { spliced = listener }), waiting = read(), open = read()
    spliced(0, 0, 50)
    expect([waiting, open]).toEqual([[150, 150], [150, 150]])
  })
})
