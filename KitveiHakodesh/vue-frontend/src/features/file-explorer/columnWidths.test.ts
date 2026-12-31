import { expect, it } from 'vitest'
import { layOutColumns, moveEdge } from './columnWidths'

const wanted = { modified: 120, type: 150, size: 60 }
const shown = (total: number) => layOutColumns(total, wanted).map((one) => `${one.column} ${one.width}`)
it('all in full while there is room; then the type is cut, then the columns go one by one', () => {
  expect(shown(600)).toEqual(['modified 120', 'size 60', 'type 150'])
  expect(shown(430)).toEqual(['modified 120', 'size 60', 'type 110'])
  expect(shown(380)).toEqual(['modified 120', 'size 60'])
  expect(shown(300)).toEqual(['modified 120'])
  expect(shown(200)).toEqual([])
})
it('an edge gives to one column what it takes from the next, down to a least width', () => {
  const columns = layOutColumns(600, wanted)
  expect(moveEdge(600, columns, 'name', 30)).toEqual({ modified: 90 })
  expect(moveEdge(600, columns, 'name', -500)).toEqual({ modified: 250 })
  expect(moveEdge(600, columns, 'modified', 10)).toEqual({ modified: 130, size: 50 })
  expect(moveEdge(600, columns, 'size', 200)).toEqual({ size: 166, type: 44 })
  expect(moveEdge(600, columns, 'type', 10)).toEqual({})
})
