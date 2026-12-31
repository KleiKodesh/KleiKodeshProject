import { describe, expect, it } from 'vitest'
import cases from './titleRoot.cases.json'
import { addedToTitle } from './titleRoot'
import { stripTocTitleRoots } from './tocSearchUtils'

describe('addedToTitle', () => {
  it.each(cases)('$title / $root: $added', ({ title, root, added }) => {
    expect(addedToTitle(title, root)).toBe(added)
  })
})

it('a root written a little differently than the title is left out of the TOC tree', () => {
  const rows = [
    { id: 1, parentId: null, text: 'חידושי רמב"ן על שבת', level: 0 },
    { id: 2, parentId: 1, text: 'דף עד.', level: 1 },
  ]
  expect(stripTocTitleRoots(rows, 'חידושי הרמב"ן על שבת', { singleRootOnly: true }))
    .toEqual([{ id: 2, parentId: null, text: 'דף עד.', level: 0 }])
})

it('a root that adds something keeps only that in the TOC tree', () => {
  const rows = () => [
    { id: 1, parentId: null, text: 'ראש יוסף על חולין חלק א', level: 0 },
    { id: 2, parentId: 1, text: 'דף ב.', level: 1 },
  ]
  const expected = [{ ...rows()[0], text: 'חלק א' }, rows()[1]]
  for (const inPlace of [false, true])
    expect(stripTocTitleRoots(rows(), 'ראש יוסף על חולין', { singleRootOnly: true, inPlace })).toEqual(expected)
})
