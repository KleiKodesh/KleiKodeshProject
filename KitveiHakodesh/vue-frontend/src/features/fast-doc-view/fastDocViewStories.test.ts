// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { drawnStory, marginAt, nearestIn, pageHeaderLabel, pageTextEdge, storyLabel, storyOfPage, type EditedStory } from './fastDocViewStories'
import { NO_HEADERS_FOOTERS } from '@/webview-host/notebooksApi'

/** Pages as PagedView draws them: [printed number, first block, header's story id]. */
function drawn(...pages: [number, number, number][]) {
  const view = document.createElement('div')
  view.innerHTML = pages.map(([number, block, story]) => `<div class="paged-page" data-number="${number}true" data-block="${block}"><div class="paged-story paged-page-header" data-story="${story}"></div></div>`).join('')
  document.body.replaceChildren(view)
  return view
}
const edited = (view: HTMLElement, at: number, story = 1): EditedStory => {
  const page = view.children[at] as HTMLElement
  return { kind: 'header', noteId: story, partName: 'word/header1.xml', ordinal: 0, block: 0, content: { html: '', paragraphs: [''] }, clickedAt: null, page, number: parseInt(page.dataset.number!, 10), pageBlock: Number(page.dataset.block), label: 'header' }
}
const pageOf = (story: HTMLElement | null) => story && Number(story.parentElement!.dataset.number!.replace('true', ''))

describe('drawnStory', () => {
  it('stays on the page clicked when the pages are drawn again and start elsewhere', () => {
    const one = edited(drawn([1, 0, 1], [2, 40, 1], [3, 80, 1]), 1)
    expect(pageOf(drawnStory(drawn([1, 0, 1], [2, 38, 1], [3, 76, 1]), one))).toBe(2)
    expect(one.pageBlock).toBe(38)
  })
  it('is on the nearest page that shows it once the page clicked shows another', () => {
    const one = edited(drawn([1, 0, 1], [2, 40, 2], [3, 80, 1]), 2)
    expect(pageOf(drawnStory(drawn([1, 0, 1], [2, 10, 2], [3, 40, 3], [4, 80, 2], [5, 120, 1]), one))).toBe(5)
  })
  it('is not drawn while its page is scrolled away', () => {
    const one = edited(drawn([7, 280, 1]), 0)
    expect(drawnStory(drawn([1, 0, 1], [2, 40, 1]), one)).toBeNull()
    expect(one.number).toBe(7)
  })
  it('is on the page of its own section where the numbers begin again', () => {
    const one = edited(drawn([2, 300, 1]), 0)
    one.page = document.createElement('div')
    const view = drawn([2, 40, 1], [2, 310, 1])
    expect(drawnStory(view, one)?.parentElement).toBe(view.children[1])
  })
})

it('names a story by the page it is for', () => {
  const state = { ...NO_HEADERS_FOOTERS, shown: [1, 2, 3, 4, 5, 6] }
  expect(storyLabel('header', 1, state)).toBe('header')
  expect(storyLabel('header', 2, { ...state, hasDifferentFirstPage: true })).toBe('headerFirst')
  expect(storyLabel('footer', 6, { ...state, hasDifferentOddAndEven: true })).toBe('footerEven')
  expect(storyLabel('footer', 4, { ...state, hasDifferentOddAndEven: true })).toBe('footerOdd')
})

describe('the area above and below a page\'s text', () => {
  const box = (element: Element, top: number, bottom: number) => { element.getBoundingClientRect = () => new DOMRect(0, top, 100, bottom - top) }
  function page(notes: [number, number] | null = null) {
    const view = drawn([1, 0, 1]), one = view.children[0] as HTMLElement
    one.insertAdjacentHTML('beforeend', '<div class="paged-page-body"><p>x</p></div>' + (notes ? '<div class="paged-page-notes"></div>' : ''))
    box(one.querySelector('.paged-page-body')!, 100, 800)
    if (notes) box(one.querySelector('.paged-page-notes')!, ...notes)
    return one
  }
  it('is the header\'s above the text, the footer\'s below it, neither in it', () => {
    const one = page()
    expect(marginAt(one, 99)).toEqual({ page: one, kind: 'header' })
    expect(marginAt(one.querySelector('p'), 500)).toBeNull()
    expect(marginAt(one, 801)).toEqual({ page: one, kind: 'footer' })
    expect(marginAt(document.body, 50)).toBeNull()
  })
  it('begins below the footnotes', () => {
    const one = page([810, 900])
    expect(marginAt(one, 850)).toBeNull()
    expect(marginAt(one, 901)?.kind).toBe('footer')
  })
  it('tells which header or footer a page has', () => {
    const one = page()
    expect(storyOfPage(one, 'header')?.dataset.story).toBe('1')
    expect(storyOfPage(one, 'footer')).toBeNull()
  })
  it('names the header of a page that has none by the page', () => {
    const one = page()
    expect(pageHeaderLabel(one, 'header')).toBe('header')
    for (const [kind, name] of [['first', 'footerFirst'], ['even', 'footerEven'], ['odd', 'footerOdd'], ['default', 'footer']] as const) {
      one.dataset.headerKind = kind
      expect(pageHeaderLabel(one, 'footer')).toBe(name)
    }
  })
  it('takes the text nearest to a press beside it', () => {
    expect(nearestIn(new DOMRect(10, 20, 100, 30), 500, 0)).toEqual({ x: 109, y: 21 })
    expect(nearestIn(new DOMRect(10, 20, 100, 30), 50, 30)).toEqual({ x: 50, y: 30 })
  })
})

it('leaves a header at the start of a paragraph by its own direction, not its row\'s', () => {
  const view = drawn([1, 0, 1]), one = view.children[0] as HTMLElement
  one.insertAdjacentHTML('beforeend', '<div class="paged-page-body"><div class="paged-block" data-block="0" style="direction:ltr"><p style="direction:rtl">x</p></div></div>')
  const all = () => new DOMRect(10, 100, 200, 20)
  view.getBoundingClientRect = () => new DOMRect(0, 0, 300, 600)
  one.querySelector('.paged-page-body')!.getBoundingClientRect = () => new DOMRect(0, 90, 300, 500)
  Range.prototype.getClientRects = () => [all()] as unknown as DOMRectList
  const at = vi.fn(() => null)
  document.caretRangeFromPoint = at
  pageTextEdge(view, one, false)
  pageTextEdge(view, one, true)
  expect(at.mock.calls).toEqual([[209, 110], [11, 110]])
})
