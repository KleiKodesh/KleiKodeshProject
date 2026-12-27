// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { carryPages } from './usePdfOrganizer'
import { PRIMARY_SOURCE, type OrganizerPage } from './pdfPageAssembly'

describe("carryPages: the organizer's list after the viewer edited the document's pages", () => {
  let key = 100
  const own = (pageIndex: number, rotation = 0): OrganizerPage => ({ key: pageIndex + 1, source: PRIMARY_SOURCE, pageIndex, rotation })
  const other: OrganizerPage = { key: 50, source: 7, pageIndex: 0, rotation: 0 }, blank: OrganizerPage = { key: 51, source: PRIMARY_SOURCE, pageIndex: -1, rotation: 0 }
  const carry = (list: OrganizerPage[], now: number[]) => carryPages(list, [11, 12, 13], now, () => key++).map((page) => `${page.source === PRIMARY_SOURCE ? page.pageIndex : 'other'}${page.rotation ? ` turned ${page.rotation}` : ''}`)
  it('a page deleted there goes, in every place it was copied to; the rest stay moved and turned, on their new numbers', () => {
    expect(carry([own(2, 90), own(1), own(0), own(1), other, blank], [11, 13])).toEqual(['1 turned 90', '0', 'other', '-1'])
  })
  it('a page that came is put after the one before it, or after the nearest that is still in the list', () => {
    expect(carry([own(2), own(0), own(1)], [11, 12, 20, 13])).toEqual(['3', '0', '1', '2'])
    expect(carry([own(2), own(0)], [11, 12, 20, 13])).toEqual(['3', '0', '2'])
    expect(carry([own(0), own(1), own(2)], [20, 21, 11, 12, 13])).toEqual(['0', '1', '2', '3', '4'])
  })
})
