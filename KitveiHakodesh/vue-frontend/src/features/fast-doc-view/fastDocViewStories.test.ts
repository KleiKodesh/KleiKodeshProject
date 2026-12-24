// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { drawnStory, storyLabel, type EditedStory } from './fastDocViewStories'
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
