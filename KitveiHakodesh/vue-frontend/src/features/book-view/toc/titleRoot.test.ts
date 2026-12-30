import { describe, expect, it } from 'vitest'
import cases from './titleRoot.cases.json'
import { rootRepeatsTitle } from './titleRoot'
import { stripTocTitleRoots } from './tocSearchUtils'

describe('rootRepeatsTitle', () => {
  it.each(cases)('$title / $root: $repeats', ({ title, root, repeats }) => {
    expect(rootRepeatsTitle(title, root)).toBe(repeats)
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
