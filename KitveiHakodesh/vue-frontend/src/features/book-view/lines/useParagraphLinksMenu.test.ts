// @vitest-environment jsdom
// A commentary's context menu (issue #431): its source, and the source's other commentaries on the same page.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, ref, type App } from 'vue'
import { i18n } from '@/i18n'
import type { ContextMenuTextItem } from '@/components/ContextMenu.vue'
import type { LinesTable } from './linesTable'
import { useParagraphLinksMenu } from './useParagraphLinksMenu'

const api = vi.hoisted(() => ({ getCommentaryGroupDetails: vi.fn(), getCommentaryRows: vi.fn(), resolveParallelPlace: vi.fn() }))
vi.mock('@/webview-host/seforimApi', () => api)

const TOSAFOT = 1, GEMARA = 2, RASHBA = 3, OTHER = 4
// firstLineIndex is -1, as Core's GetCommentaryGroupDetails leaves it.
const group = (bookId: number, type: string) =>
  ({ bookId, type, groupIndex: 0, connectionTypes: [type], firstLineIndex: -1, bookTitle: `b${bookId}`, category: 'c', sectionLabel: 's', placeholder: false })
const section = { lineIndex: 40, endIndex: 60 }
const settle = () => new Promise((resolve) => setTimeout(resolve))

let app: App | null = null
let onOpenLink = vi.fn()
let menu: ReturnType<typeof useParagraphLinksMenu>
let row: HTMLElement

beforeEach(() => {
  onOpenLink = vi.fn()
  api.getCommentaryGroupDetails.mockReset().mockImplementation(async (args: { bookId: number }) =>
    args.bookId === TOSAFOT
      ? [group(GEMARA, 'SOURCE'), group(OTHER, 'REFERENCE')]
      : [group(TOSAFOT, 'COMMENTARY'), group(RASHBA, 'COMMENTARY'), group(OTHER, 'REFERENCE')])
  const first: Record<number, number> = { [GEMARA]: 50, [RASHBA]: 11, [OTHER]: 7 }
  api.getCommentaryRows.mockReset().mockImplementation(async (_: unknown, [range]: [{ bookId: number }]) =>
    ({ details: [], rows: [{ groupIndex: 0, position: 0, lineIndex: first[range.bookId], lineId: 1000 + first[range.bookId]! }] }))
  api.resolveParallelPlace.mockReset().mockImplementation(async (_: unknown, target: number) =>
    target === GEMARA ? { method: 'link', targetLineIndex: 50, section } : { method: 'link', targetLineIndex: 14, section: null })
  const scroller = document.body.appendChild(document.createElement('div'))
  for (const index of [0, 1]) scroller.appendChild(document.createElement('div')).dataset['index'] = String(index)
  row = scroller.firstElementChild as HTMLElement
  app = createApp(defineComponent({
    setup() {
      menu = useParagraphLinksMenu({
        bookId: TOSAFOT, scrollerEl: ref(scroller), onOpenLink,
        lines: () => ({ at: (i: number) => ({ id: 100 + i, lineIndex: i }) }) as unknown as LinesTable,
      })
      return () => h('div')
    },
  })).use(i18n)
  app.mount(document.body.appendChild(document.createElement('div')))
})
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = '' })
const rightClick = (el: Element = row) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
const rows = () => menu.moreCommentariesItem.items.filter((i): i is ContextMenuTextItem => 'action' in i && !i.disabled)

it('opens the source at the linked line, also when picked before the list is in', async () => {
  rightClick()
  menu.sourceItem.action()
  await settle()
  expect(onOpenLink.mock.calls).toEqual([[GEMARA, 50, 'b2']])
  expect(menu.sourceItem.label).toContain('b2')
})

it('lists the other commentaries of the source\'s section, read only when the submenu opens', async () => {
  rightClick()
  await settle()
  expect(api.getCommentaryGroupDetails).toHaveBeenCalledTimes(1)
  expect(api.resolveParallelPlace).not.toHaveBeenCalled()
  menu.moreCommentariesItem.onOpen!()
  await settle()
  expect(api.getCommentaryGroupDetails.mock.calls[1]![0]).toMatchObject({ lineIds: [], bookId: GEMARA, fromIndex: 40, toIndex: 60 })
  expect(rows().map((r) => r.label)).toEqual(['b3'])
  rows()[0]!.action()
  await settle()
  expect(onOpenLink.mock.calls).toEqual([[RASHBA, 14, 'b3']])
})

it('without a link to the place: the commentary\'s first line on the section; without a section: the source line alone', async () => {
  api.resolveParallelPlace.mockResolvedValue({ method: 'toc', targetLineIndex: 99, section: null })
  rightClick()
  menu.moreCommentariesItem.onOpen!()
  await settle()
  expect(api.getCommentaryGroupDetails.mock.calls[1]![0]).toMatchObject({ fromIndex: 50, toIndex: 51 })
  rows()[0]!.action()
  await settle()
  expect(onOpenLink.mock.calls).toEqual([[RASHBA, 11, 'b3']])
})

it('a menu on another line while the first is loading: only the new line\'s list is shown', async () => {
  rightClick()
  menu.moreCommentariesItem.onOpen!()
  rightClick(row.nextElementSibling!)
  await settle()
  expect(rows()).toEqual([])
  menu.moreCommentariesItem.onOpen!()
  await settle()
  expect(rows().map((r) => r.label)).toEqual(['b3'])
  expect(api.getCommentaryRows.mock.calls.every(([list]) => list.lineIds[0] === 101)).toBe(true)
})

it('the same line pressed again while it is loading: the list still comes', async () => {
  rightClick()
  menu.moreCommentariesItem.onOpen!()
  rightClick()
  menu.moreCommentariesItem.onOpen!()
  await settle()
  expect(rows().map((r) => r.label)).toEqual(['b3'])
})

it('the "links" rows open at the linked line', async () => {
  rightClick()
  await settle()
  const link = menu.linksItem.items.find((i) => 'label' in i && i.label === 'b4') as ContextMenuTextItem
  link.action()
  await settle()
  expect(onOpenLink.mock.calls).toEqual([[OTHER, 7, 'b4']])
})

it('opened by the selection dot on another line: that line is loaded', async () => {
  api.getCommentaryGroupDetails.mockResolvedValueOnce([])
  rightClick()
  await settle()
  expect(menu.sourceItem.disabled).toBe(true)
  const text = row.nextElementSibling!.appendChild(document.createTextNode('abc'))
  window.getSelection()!.setBaseAndExtent(text, 0, text, 3)
  menu.commentatorsItem.onMenuOpen!()
  await settle()
  expect(menu.sourceItem.disabled).toBe(false)
  window.getSelection()!.removeAllRanges()
})

it('a line of an extra library as the source: its line alone, no place lookup', async () => {
  api.getCommentaryRows.mockResolvedValue({ details: [], rows: [{ groupIndex: 0, position: 0, lineIndex: 50, lineId: 2 ** 41 }] })
  rightClick()
  menu.moreCommentariesItem.onOpen!()
  await settle()
  expect(api.resolveParallelPlace).not.toHaveBeenCalled()
  expect(rows().map((r) => r.label)).toEqual(['b3'])
})

it('a book that is no commentary has neither', async () => {
  api.getCommentaryGroupDetails.mockResolvedValue([group(RASHBA, 'COMMENTARY')])
  rightClick()
  await settle()
  expect(menu.sourceItem.disabled).toBe(true)
  expect(menu.moreCommentariesItem.disabled).toBe(true)
})
