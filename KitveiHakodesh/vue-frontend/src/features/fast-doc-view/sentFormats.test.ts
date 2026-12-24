import { expect, it, vi } from 'vitest'
import { createSentFormats } from './sentFormats'

function opened(...blocks: string[]) {
  const formats = createSentFormats((block) => blocks[block] ?? null, vi.fn())
  formats.add({ block: 1, offset: 4 }, { block: 1, offset: 7 }, { bold: true })      // the "def" of "abc def ghi"
  const isBold = (block: number, from: number, to = from + 1) => formats.at({ block, offset: from }, { block, offset: to })?.format.bold === true
  return { blocks, formats, isBold }
}
const all = ['first', 'abc def ghi', 'last']

it('typed before it in its own paragraph: it moves with its word', () => {
  const { blocks, isBold } = opened(...all)
  blocks[1] = 'abcxyz def ghi'
  expect([4, 6, 7, 9, 10].map((at) => isBold(1, at))).toEqual([false, false, true, true, false])
})
it('Enter in the paragraph above, and before it in its own: it moves with its word', () => {
  const { blocks, formats, isBold } = opened(...all)
  blocks.splice(0, 1, 'fi', 'rst')
  formats.spliced(0, 0, 1)
  expect([isBold(1, 1), isBold(2, 3), isBold(2, 4), isBold(2, 7)]).toEqual([false, false, true, false])
  blocks.splice(2, 1, 'ab', 'c def ghi')
  formats.spliced(2, 2, 3)
  expect([isBold(2, 1), isBold(3, 1), isBold(3, 2), isBold(3, 5)]).toEqual([false, false, true, false])
})
it('its paragraph joined to the one above: it moves with its word', () => {
  const { blocks, formats, isBold } = opened(...all)
  blocks.splice(0, 2, 'firstabc def ghi')
  formats.spliced(0, 1, 0)
  expect([isBold(0, 4), isBold(0, 8), isBold(0, 9), isBold(0, 12)]).toEqual([false, false, true, false])
})
it('the paragraph after it joined to its own: the joined text has not its format', () => {
  const formats = createSentFormats((block) => blocks[block] ?? null, vi.fn())
  const blocks = ['abc def', 'xyz']
  formats.add({ block: 0, offset: 4 }, { block: 0, offset: 7 }, { bold: true })
  blocks.splice(0, 2, 'abc defxyz')
  formats.spliced(0, 1, 0)
  expect([3, 4, 6, 7, 9].map((offset) => !!formats.at({ block: 0, offset }, { block: 0, offset: offset + 1 }))).toEqual([false, true, true, false, false])
})
it('the paragraph after it joined to its own, a letter typed before it: it moves with its word', () => {
  const formats = createSentFormats((block) => blocks[block] ?? null, vi.fn())
  const blocks = ['abc def', 'xyz']
  formats.add({ block: 0, offset: 0 }, { block: 0, offset: 7 }, { bold: true })
  blocks.splice(0, 2, 'abc defxyz')
  formats.spliced(0, 1, 0)
  blocks[0] = 'qabc defxyz'
  expect([0, 1, 7, 8].map((offset) => !!formats.at({ block: 0, offset }, { block: 0, offset: offset + 1 }))).toEqual([false, true, true, false])
})
it('an edit in place over its block moves nothing', () => {
  const { formats, isBold } = opened(...all)
  formats.spliced(0, 2, 2)
  expect([isBold(1, 4), isBold(0, 4), isBold(2, 1)]).toEqual([true, false, false])
})
