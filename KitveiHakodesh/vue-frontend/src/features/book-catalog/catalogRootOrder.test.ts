import { describe, expect, it } from 'vitest'
import { moveRoot, orderRoots } from './catalogRootOrder'

const roots = [1, 2, 3, 4].map((id) => ({ id }))
const ids = (list: { id: number }[]) => list.map((r) => r.id)

describe('catalog root order', () => {
  it('leaves the library order alone until a shelf was dragged', () => {
    expect(orderRoots(roots, [])).toBe(roots)
  })
  it('puts a dragged shelf in the place of the one it was dropped on, both ways', () => {
    expect(ids(orderRoots(roots, moveRoot([], [1, 2, 3, 4], 4, 2)))).toEqual([1, 4, 2, 3])
    expect(ids(orderRoots(roots, moveRoot([], [1, 2, 3, 4], 1, 3)))).toEqual([2, 3, 1, 4])
  })
  it('puts shelves the saved order does not name last, in the library order', () => {
    expect(ids(orderRoots(roots, [3, 1]))).toEqual([3, 1, 2, 4])
  })
  it('keeps the place of a saved shelf that is not shown now', () => {
    const order = moveRoot([9, 1, 2, 3], [1, 2, 3], 3, 1)
    expect(order).toEqual([9, 3, 1, 2])
    expect(ids(orderRoots([1, 2, 3, 9].map((id) => ({ id })), order))).toEqual([9, 3, 1, 2])
  })
  it('changes nothing for a drop on itself or an unknown shelf', () => {
    expect(moveRoot([], [1, 2], 1, 1)).toEqual([])
    expect(moveRoot([], [1, 2], 1, 7)).toEqual([])
  })
})
