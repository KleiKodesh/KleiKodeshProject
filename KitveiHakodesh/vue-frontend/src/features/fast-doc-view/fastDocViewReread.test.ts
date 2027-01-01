import { describe, expect, it } from 'vitest'
import { spliceOfReread } from './fastDocViewReread'

const WAS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
/** The change, with rows [from, to] of WAS drawn. */
const splice = (now: string[], from = 0, to = WAS.length - 1, was = WAS) => spliceOfReread(new Map(was.slice(from, to + 1).map((text, at) => [from + at, text])), (at) => now[at], was.length, now.length)

describe('a file read again: what changed, as one splice', () => {
  it('as many blocks: each in place', () => expect(splice(['x', ...WAS.slice(1)])).toBeNull())
  it('put in or taken out in the middle', () => {
    expect(splice(['a', 'b', 'x', 'y', ...WAS.slice(2)])).toEqual({ first: 2, oldLast: 1, newLast: 3 })
    expect(splice(['a', 'b', ...WAS.slice(4)])).toEqual({ first: 2, oldLast: 3, newLast: 1 })
    expect(splice(['a', 'b', 'x', ...WAS.slice(4)])).toEqual({ first: 2, oldLast: 3, newLast: 2 })
  })
  it('above the rows drawn, or below them', () => {
    expect(splice(['x', ...WAS], 3, 5)).toEqual({ first: 3, oldLast: 2, newLast: 3 })
    expect(splice(WAS.slice(2), 3, 5)).toEqual({ first: 1, oldLast: 2, newLast: 0 })
    expect(splice([...WAS, 'x'], 3, 5)).toEqual({ first: 6, oldLast: 5, newLast: 6 })
    expect(splice(WAS.slice(0, -1), 3, 5)).toEqual({ first: 6, oldLast: 6, newLast: 5 })
  })
  it('at the start and at the end of the document', () => {
    expect(splice(['x', ...WAS])).toEqual({ first: 0, oldLast: -1, newLast: 0 })
    expect(splice(WAS.slice(1))).toEqual({ first: 0, oldLast: 0, newLast: -1 })
    expect(splice([...WAS, 'x'])).toEqual({ first: 8, oldLast: 7, newLast: 8 })
  })
  it('alike side by side: by the common start, as VS Code', () => {
    const was = ['a', 'same', 'same', 'b']
    expect(splice(['a', 'same', 'same', 'same', 'b'], 0, 3, was)).toEqual({ first: 3, oldLast: 2, newLast: 3 })
    expect(splice(['a', 'same', 'b'], 0, 3, was)).toEqual({ first: 2, oldLast: 2, newLast: 1 })
  })
  it('another document altogether, or no row drawn: all of it', () => {
    expect(splice(['1', '2', '3'])).toEqual({ first: 0, oldLast: 7, newLast: 2 })
    expect(splice(['1', '2', '3'], 5, 4)).toEqual({ first: 0, oldLast: 7, newLast: 2 })
  })
  it('always the blocks there are', () => {
    let seed = 7
    const random = (below: number) => (seed = seed * 16807 % 2147483647) % below
    for (let round = 0; round < 3000; round++) {
      const text = () => 'abc'[random(3)]!, was = Array.from({ length: 1 + random(7) }, text), now = Array.from({ length: 1 + random(7) }, text)
      const from = random(was.length), to = from + random(was.length - from), made = splice(now, from, to, was)
      if (was.length === now.length) { expect(made).toBeNull(); continue }
      const { first, oldLast, newLast } = made!
      expect([first >= 0, oldLast >= first - 1, newLast >= first - 1, oldLast < was.length, newLast < now.length, newLast - oldLast]).toEqual([true, true, true, true, true, now.length - was.length])
      for (let at = from; at <= to; at++) if (at < first) expect(now[at]).toBe(was[at])
    }
  })
})
