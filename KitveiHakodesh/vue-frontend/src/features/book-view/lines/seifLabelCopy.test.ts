// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { htmlToPlainText } from '@/composables/useLineCopy'
import { useSettingsStore } from '@/stores/settingsStore'
import { selectionPointInRow } from './bookmarkPoint'
import { positionAtLetterCount } from './useBookViewLinesBookmarkPoint'
import { seifLabelHtml, selectedTextWithoutSeifLabels } from './seifLabel'
import { useBookViewLineCopyMenu } from './useBookViewLineCopyMenu'

const TEXT = ['סימן שסב', 'ויש להסתפק', 'כשיש פרוץ', 'המשך הסעיף', 'ויש לשאול']
const LABELS: Record<number, string> = { 1: 'סעיף א', 2: 'סעיף ב', 4: 'סעיף ג' }
const items = TEXT.map((content, lineIndex) => ({ id: 100 + lineIndex, lineIndex, content }))

/** `mounted`: the rows in the DOM (the others scrolled away). */
function setup(mounted: number[], selectAll = false) {
  const scroller = document.createElement('div')
  scroller.innerHTML = mounted
    .map((i) => `<div data-index="${i}">${seifLabelHtml(LABELS[i])}<div class="line">${TEXT[i]}</div></div>`).join('')
  document.body.replaceChildren(scroller)
  const row = (i: number) => scroller.querySelector<HTMLElement>(`[data-index="${i}"]`)!
  const menu = useBookViewLineCopyMenu({
    scrollerEl: ref(scroller), isSelectAll: ref(selectAll), selectAllInContainer: () => {},
    lines: () => ({ length: items.length, at: (i: number) => items[i], contentAt: (i: number) => items[i]?.content, idAt: (i: number) => items[i]?.id }) as never,
    selectedRowIndexRange: () => (selectAll ? null : { firstRowIndex: mounted[0]!, lastRowIndex: mounted[mounted.length - 1]! }),
    seifLabel: (i) => LABELS[i],
    bookTitle: 'ספר', tabStore: {} as never, readLines: async () => items as never,
  })
  function select(from: [Node, number], to: [Node, number]) {
    const range = document.createRange()
    range.setStart(...from)
    range.setEnd(...to)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    return range
  }
  const copied = () => htmlToPlainText(menu.buildFormattedHtml() ?? '').replace(/ +/g, ' ')
  return { scroller, row, select, copied }
}
const line = (row: HTMLElement) => row.querySelector('.line')!.firstChild!

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  setActivePinia(createPinia())
  useSettingsStore().copyJoinLines = false
})

const ALL = 'סעיף א|ויש להסתפק|סעיף ב|כשיש פרוץ|המשך הסעיף|סעיף ג|ויש לשאול'

describe('copying seif labels', () => {
  for (const joined of [false, true]) {
    const expected = (text: string) => (joined ? text.replace(/\|/g, ' ') : text.replace(/\|/g, '\n'))
    it(`each once, drawn or scrolled away (one run: ${joined})`, () => {
      useSettingsStore().copyJoinLines = joined
      for (const mounted of [[1, 2, 3, 4], [1, 4]]) {
        const { row, select, copied } = setup(mounted)
        select([row(1), 0], [line(row(4)), TEXT[4]!.length])
        expect(copied()).toBe(expected(ALL))
      }
    })
    it(`select all (one run: ${joined})`, () => {
      useSettingsStore().copyJoinLines = joined
      expect(setup([1], true).copied()).toBe(expected(`סימן שסב|${ALL}`))
    })
  }

  it('running text copies like rows', () => {
    const { row, select, copied } = setup([1, 4])
    for (const i of [1, 4]) row(i).innerHTML = `<span class="seif-label"><b>${LABELS[i]}</b> </span><span class="line">${TEXT[i]}</span>`
    select([row(1), 0], [line(row(4)), TEXT[4]!.length])
    expect(copied()).toBe(ALL.replace(/\|/g, '\n'))
  })

  it('one line: with its label when it is selected, without it when it is not', () => {
    const { row, select, copied } = setup([2])
    select([row(2), 0], [line(row(2)), 4])
    expect(copied()).toBe('סעיף ב\nכשיש')
    select([line(row(2)), 0], [line(row(2)), 4])
    expect(copied()).toBe('כשיש')
  })
})

describe('the label is not the line\'s text', () => {
  it('a selection read as the book\'s words leaves it out', () => {
    const { row, select } = setup([1, 2])
    select([row(1), 0], [line(row(2)), 4])
    expect(selectedTextWithoutSeifLabels(document.getSelection()).replace(/\s+/g, ' ').trim()).toBe('ויש להסתפק כשיש')
  })
  it('a bookmark counts the same letters with and without it', () => {
    const { scroller, row, select } = setup([1])
    const point = selectionPointInRow(select([line(row(1)), 4], [line(row(1)), 10]), scroller)!.point
    expect(point).toMatchObject({ letterOffset: 3, selectionLetterCount: 6, snippet: 'להסתפק' })
    expect(positionAtLetterCount(row(1), 3, 'start')).toEqual({ node: line(row(1)), offset: 4 })
    expect(selectionPointInRow(select([row(1), 0], [line(row(1)), 3]), scroller)!.point).toMatchObject({ letterOffset: 0, snippet: 'ויש' })
  })
})
