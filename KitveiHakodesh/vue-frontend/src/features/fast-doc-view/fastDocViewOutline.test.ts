import { describe, expect, it } from 'vitest'
import { buildFastDocViewOutline, outlineBreadcrumb } from './fastDocViewOutline'
import { changedSpans, flattenVisible } from '@/components/treeViewRows'

const heading = (blockIndex: number, level: number, text: string) => ({ blockIndex, level, text })
const HEADINGS = [heading(0, 1, 'a'), heading(3, 2, 'b'), heading(9, 1, 'c'), heading(12, 3, 'd'), heading(20, 1, 'e')]

describe('the contents panel rows', () => {
  it('nest by outline level, levels may skip', () => {
    expect(buildFastDocViewOutline(HEADINGS).map(({ id, parentId, level, hasChildren }) => [id, parentId, level, hasChildren]))
      .toEqual([[1, null, 0, true], [2, 1, 1, false], [3, null, 0, true], [4, 3, 1, false], [5, null, 0, false]])
  })

  it('a letter in the text changes nothing: the same rows', () => {
    const before = buildFastDocViewOutline(HEADINGS)
    expect(buildFastDocViewOutline(HEADINGS.map((one) => ({ ...one })), before)).toBe(before)
  })

  it('an Enter in the text: the same rows, the blocks after it moved', () => {
    const before = buildFastDocViewOutline(HEADINGS)
    const rows = [...before]
    const after = buildFastDocViewOutline(HEADINGS.map((one) => (one.blockIndex > 5 ? { ...one, blockIndex: one.blockIndex + 1 } : one)), before)
    expect(after).not.toBe(before)
    expect(after.every((node, i) => node === rows[i])).toBe(true)
    expect(after.map((node) => node.blockIndex)).toEqual([0, 3, 10, 13, 21])
  })

  it('a heading typed in: its row alone changes, under its id', () => {
    const before = buildFastDocViewOutline(HEADINGS)
    const after = buildFastDocViewOutline(HEADINGS.map((one) => (one.text === 'c' ? { ...one, text: 'cc' } : one)), before)
    expect(changedSpans(before, after)).toEqual([{ at: 2, removed: 1, inserted: 1 }])
    expect(after[2]).toMatchObject({ id: 3, text: 'cc' })
  })

  it('a heading added or taken out: the others keep their ids, so what is open stays open', () => {
    const before = buildFastDocViewOutline(HEADINGS)
    const expanded = new Set([1, 3])
    const added = buildFastDocViewOutline([...HEADINGS.slice(0, 2), heading(6, 1, 'new'), ...HEADINGS.slice(2)], before)
    expect(added.map((node) => node.id)).toEqual([1, 2, 6, 3, 4, 5])
    expect(changedSpans(flattenVisible(before, expanded), flattenVisible(added, expanded))).toEqual([{ at: 2, removed: 0, inserted: 1 }])
    const removed = buildFastDocViewOutline(HEADINGS, added)
    expect(removed.map((node) => node.id)).toEqual([1, 2, 3, 4, 5])
  })

  it('a heading that gains or loses its children is drawn again', () => {
    const before = buildFastDocViewOutline(HEADINGS)
    const after = buildFastDocViewOutline(HEADINGS.filter((one) => one.text !== 'd'), before)
    expect(after.map(({ id, hasChildren }) => [id, hasChildren])).toEqual([[1, true], [2, false], [3, false], [5, false]])
    expect(after[2]).not.toBe(before[2])
  })
})

describe('the title bar\'s breadcrumb', () => {
  it('headings only moved (an Enter above them): the list it was; renamed or added: a new one', () => {
    const nodes = buildFastDocViewOutline(HEADINGS)
    const shown = outlineBreadcrumb(nodes)
    expect(shown.map((entry) => entry.fullPath)).toEqual(['a', 'a · b', 'c', 'c · d', 'e'])
    const moved = buildFastDocViewOutline(HEADINGS.map((one) => ({ ...one, blockIndex: one.blockIndex + 1 })), nodes)
    expect(outlineBreadcrumb(moved, shown)).toBe(shown)
    const renamed = buildFastDocViewOutline(HEADINGS.map((one) => (one.text === 'c' ? { ...one, text: 'cc' } : one)), moved)
    expect(outlineBreadcrumb(renamed, shown).map((entry) => entry.fullPath)).toEqual(['a', 'a · b', 'cc', 'cc · d', 'e'])
    expect(outlineBreadcrumb(buildFastDocViewOutline([...HEADINGS, heading(30, 1, 'f')], moved), shown)).toHaveLength(6)
  })
})
