import { describe, expect, it } from 'vitest'
import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'
import type { BookRow } from '@/webview-host/queries.types'
import { categoryCheckStates, categoryResultTotals, createFilterTreeRows, expandableCategoryRowIds } from './fullTextSearchFilterTree'

const book = (id: number) => ({ id, title: `b${id}` }) as BookRow
const cat = (id: number, children: CategoryNode[], books: BookRow[]) =>
  ({ id, title: `c${id}`, children, books }) as unknown as CategoryNode

// c1 { c2 { b10, b11 }, b12 }, c3 { b13 }
const tree = () => [cat(1, [cat(2, [], [book(10), book(11)])], [book(12)]), cat(3, [], [book(13)])]

describe('fullTextSearchFilterTree', () => {
  it('sums results over each subtree', () => {
    const totals = categoryResultTotals(tree(), new Map([[10, 2], [12, 5]]))
    expect([...totals]).toEqual([[2, 2], [1, 7], [3, 0]])
  })

  it('gives each category its tri-state', () => {
    const states = categoryCheckStates(tree(), new Set([10, 11, 13]))
    expect(states.get(2)).toEqual({ checked: true, indet: false })
    expect(states.get(1)).toEqual({ checked: false, indet: true })
    expect(states.get(3)).toEqual({ checked: true, indet: false })
  })

  it('rolls computer files and unopened folders up to every folder above', () => {
    const folder = (id: number, children: CategoryNode[], files: string[]) =>
      ({ id, title: `f${id}`, children, books: [], files: files.map((path) => ({ path })) }) as unknown as CategoryNode
    // f1 { f2 { a, b }, f3 (unopened) }
    const roots = () => [folder(1, [folder(2, [], ['a', 'b']), folder(3, [], [])], [])]
    const fileOff = categoryCheckStates(roots(), new Set(), new Set(['b']), new Set())
    expect(fileOff.get(2)).toEqual({ checked: false, indet: true })
    expect(fileOff.get(1)).toEqual({ checked: false, indet: true })
    const folderOff = categoryCheckStates(roots(), new Set(), new Set(['a', 'b']), new Set([3]))
    expect(folderOff.get(3)).toEqual({ checked: false, indet: false })
    expect(folderOff.get(1)).toEqual({ checked: false, indet: true })
    const allOn = categoryCheckStates(roots(), new Set(), new Set(['a', 'b']), new Set())
    expect(allOn.get(1)).toEqual({ checked: true, indet: false })
    const partial = categoryCheckStates(roots(), new Set(), new Set(['a', 'b']), new Set(), new Set([3]))
    expect(partial.get(3)).toEqual({ checked: false, indet: true })
    expect(partial.get(1)).toEqual({ checked: false, indet: true })
  })

  it('a folder that is a top row too is not listed again inside the folder around it', () => {
    const inner = cat(2, [], [])
    const rows = createFilterTreeRows()([cat(1, [inner, cat(3, [], [])], []), inner])
    expect(rows.map((r) => r.key)).toEqual(['c1', 'c3', 'c2'])
    // and its box is its own: unchecked, it does not make the folder around it partial
    const states = categoryCheckStates([cat(1, [inner, cat(3, [], [])], []), inner], new Set(), undefined, new Set([2]))
    expect(states.get(1)).toEqual({ checked: true, indet: false })
    expect(states.get(2)).toEqual({ checked: false, indet: false })
  })

  it('lists every row in tree order, and keeps the row objects', () => {
    const roots = tree()
    const build = createFilterTreeRows()
    const all = build(roots)
    expect(all.map((r) => r.text)).toEqual(['c1', 'c2', 'b10', 'b11', 'b12', 'c3', 'b13'])
    // Same rows keep their objects, so TreeView sees the change as spans.
    const again = build(roots)
    all.forEach((row, i) => expect(again[i]).toBe(row))
    // A book row carries the folder it is filed in.
    const b10 = all[2]!.item
    expect(b10.kind === 'book' && b10.parent.id).toBe(2)
  })

  it('"expand all" opens only the categories with results', () => {
    const roots = tree()
    const rows = createFilterTreeRows()(roots)
    const ids = expandableCategoryRowIds(rows, categoryResultTotals(roots, new Map([[10, 2]])))
    expect(rows.filter((r) => ids.includes(r.id)).map((r) => r.text)).toEqual(['c1', 'c2'])
  })

  it('leaves lazily titled book rows without text, and opens folders known to hold books', () => {
    const lazyFolder = { id: 4, title: 'c4', children: [], books: [], bookCount: 3 } as unknown as CategoryNode
    const roots = [...tree(), lazyFolder]
    const rows = createFilterTreeRows()(roots, false)
    expect(rows.map((r) => r.text)).toEqual(['c1', 'c2', '', '', '', 'c3', '', 'c4'])
    expect(rows[rows.length - 1]!.hasChildren).toBe(true)
  })
})
