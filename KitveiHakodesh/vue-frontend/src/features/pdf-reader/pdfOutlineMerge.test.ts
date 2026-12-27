import { describe, expect, it } from 'vitest'
import { mergeOutline, outlinePlaces, type OutlinePlace } from './pdfOutlineMerge'
import type { PdfOutlineEntry } from './usePdfOutline'

/** 'א 1 (ב 2, ג 3), ד 4' as a list: titles, and each one's page. */
type Tree = [string, number | null, Tree?][]
let id = 0
const entries = (tree: Tree): PdfOutlineEntry[] => tree.map(([title, page, children]) => ({ id: ++id, title, dest: page === null ? null : [page], url: null, pageIndex: page ?? undefined, src: id, children: entries(children ?? []) }))
const told = (list: readonly PdfOutlineEntry[]): Tree => list.map(({ title, dest, children }) => children.length ? [title, (dest?.[0] as number) ?? null, told(children)] : [title, (dest?.[0] as number) ?? null])
/** What is left of a list with only these pages (pdf.worker.mjs PDFEditor #filterOutlineItems). */
const only = (tree: Tree, has: (page: number) => boolean): Tree => tree.flatMap(([title, page, children]) => {
  const left = only(children ?? [], has), isValid = page !== null && has(page)
  return isValid || left.length ? [left.length ? [title, isValid ? page : null, left] : [title, page]] as Tree : []
})
const placesOf = (tree: Tree, pages = 100): OutlinePlace[] => outlinePlaces(entries(tree), Array.from({ length: pages }, (_, i) => i))

describe('mergeOutline: the contents list after pages were taken out and brought back', () => {
  const list: Tree = [['שער', 0], ['פרק א', 1, [['סעיף', 1], ['סעיף', 2], ['סעיף', 3]]], ['פרק ב', 4, [['סעיף', 4], ['סעיף', 5]]], ['סוף', 6]]
  it('is as it was, whichever pages they were', () => {
    for (let taken = 1; taken < 127; taken++) {
      const isSide = (page: number) => !!(taken & (1 << page))
      expect(told(mergeOutline(placesOf(list), entries(only(list, (page) => !isSide(page))), entries(only(list, isSide)), isSide)), `pages ${taken.toString(2)}`).toEqual(list)
    }
  })
  it('keeps what was changed since: another order, a new entry, a new name', () => {
    const own = entries([['חדש', 0], ['סוף', 6], ['שם אחר', 1], ['פרק ב', 4]])
    expect(told(mergeOutline(placesOf([['שער', 0], ['פרק א', 1], ['פרק ב', 4], ['נספח', 5], ['סוף', 6]]), own, entries([['נספח', 5]]), (page) => page === 5)))
      .toEqual([['חדש', 0], ['סוף', 6], ['שם אחר', 1], ['פרק ב', 4], ['נספח', 5]])
  })
  it('copied pages bring no entry a second time', () => {
    const own = entries(list)
    expect(told(mergeOutline(placesOf(list), own, entries(only(list, (page) => page === 2 || page === 6)), (page) => page === 2 || page === 6))).toEqual(list)
  })
})
