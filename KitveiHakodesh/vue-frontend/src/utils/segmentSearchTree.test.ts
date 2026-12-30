import { describe, expect, it } from 'vitest'
import { SegmentSearchTree } from './segmentSearchTree'

const TEXTS = ['רש"ש', 'רש״י', "מהר''ל", 'דף י"א', 'דף י.', 'דף י:']
const nodes = TEXTS.map((text, id) => ({ id, parentId: null, text, hasChildren: false }))
const search = (query: string) => new SegmentSearchTree(nodes).search(nodes, query).map((n) => n.text)

describe('table of contents search: abbreviations', () => {
  it.each(['רשש', 'רש"ש', 'רש״ש', "רש''ש", 'רש”ש'])('%s finds the entry however its gershayim are written', (query) => {
    expect(search(query)).toEqual(['רש"ש'])
  })

  it('finds by the first letters, with the gershayim typed so far', () => {
    expect(search('רש')).toEqual(['רש"ש', 'רש״י'])
    expect(search('רש"')).toEqual(['רש"ש', 'רש״י'])
  })

  it('keeps page numbers apart: 10 is not 11, and both sides of a page are found', () => {
    expect(search('דף י')).toEqual(['דף י.', 'דף י:'])
    expect(search('דף י:')).toEqual(['דף י:'])
    expect(search('דף יא')).toEqual(['דף י"א'])
  })
})

describe('table of contents search: the full path', () => {
  const tree = [
    { id: 1, parentId: null, text: 'חידושי הרמב"ן', hasChildren: true },
    ...Array.from({ length: 300 }, (_, i) => ({ id: 10 + i, parentId: 1, text: `דף ${i + 1}`, hasChildren: false })),
    { id: 2, parentId: null, text: 'חידושי הרמב"ן השלם', hasChildren: false },
    { id: 3, parentId: null, text: 'רש"י', hasChildren: false },
  ]
  const ids = (query: string) => new SegmentSearchTree(tree).search(tree, query).map((n) => n.id)

  it('lists the matching entries, then everything under them in its order', () => {
    expect(ids('חידושי הרמב"ן')).toEqual([1, 2, ...Array.from({ length: 300 }, (_, i) => 10 + i)])
  })

  it('narrows to one page under the entry', () => {
    expect(ids('הרמבן 7')).toEqual([16])
  })
})
