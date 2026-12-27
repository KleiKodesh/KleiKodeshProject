// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { pageCarrier } from './usePdfOrganizer'
import { PRIMARY_SOURCE, type OrganizerPage } from './pdfPageAssembly'

describe("pageCarrier: the organizer's list after the viewer edited the document's pages", () => {
  let key = 100
  const own = (pageIndex: number, rotation = 0): OrganizerPage => ({ key: pageIndex + 1, source: PRIMARY_SOURCE, pageIndex, rotation })
  const other: OrganizerPage = { key: 50, source: 7, pageIndex: 0, rotation: 0 }, blank: OrganizerPage = { key: 51, source: PRIMARY_SOURCE, pageIndex: -1, rotation: 0 }
  const carry = (list: OrganizerPage[], now: number[]) => pageCarrier([11, 12, 13], now, () => key++)(list).map((page) => `${page.source === PRIMARY_SOURCE ? page.pageIndex : 'other'}${page.rotation ? ` turned ${page.rotation}` : ''}`)
  it('a page deleted there goes, in every place it was copied to; the rest stay moved and turned, on their new numbers', () => {
    expect(carry([own(2, 90), own(1), own(0), own(1), other, blank], [11, 13])).toEqual(['1 turned 90', '0', 'other', '-1'])
  })
  it('a page that came is put after the one before it, or after the nearest that is still in the list', () => {
    expect(carry([own(2), own(0), own(1)], [11, 12, 20, 13])).toEqual(['3', '0', '1', '2'])
    expect(carry([own(2), own(0)], [11, 12, 20, 13])).toEqual(['3', '0', '2'])
    expect(carry([own(0), own(1), own(2)], [20, 21, 11, 12, 13])).toEqual(['0', '1', '2', '3', '4'])
  })
  it('5,000 pages, 100 steps of undo: at once', () => {
    const before = Array.from({ length: 5000 }, (_, i) => i), now = before.filter((id) => id % 7).flatMap((id) => id % 11 ? [id] : [id, 10_000 + id])
    const list = before.map((i) => own(i)), startedAt = performance.now(), carry = pageCarrier(before, now, () => key++)
    for (let i = 0; i < 100; i++) expect(carry(list).length).toBe(now.length)
    expect(performance.now() - startedAt).toBeLessThan(2000)
  })
})
