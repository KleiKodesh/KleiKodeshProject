// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { domOffset, domPosition, domText } from '@/features/notebooks/notebookDomText'

// the filter's own rules are for names no test holds: here it changes a neutral word, where it stands whole
vi.mock('@/utils/censorDivineNames', async (original) => ({
  ...(await original<typeof import('@/utils/censorDivineNames')>()),
  censorDivineNames: (text: string) => text.replace(/שלום(?![א-ת])/g, 'ש-לום'),
}))

import { removePageDrawing } from '@fast-doc-view-paged'
import { censorDivineNamesInHtml, fastDocViewDisplayHtml } from './fastDocViewDisplayHtml'
import { placeMarksDrawn, placeMarksIn, removePlaceMarks, withoutPlaceMarks } from './fastDocViewPlaceMarks'
import { highlightFastDocViewSearchMatches } from './fastDocViewSearchHighlight'
import { copiedHtml, selectedDrawing } from './fastDocViewSelectedDrawing'

/** Each as the library draws it with marks, and as it drew it before them. */
const DRAWN: Record<string, [marked: string, before: string]> = {
  'an insertion inside a word': ['<p>של<fdv-place>ום</fdv-place> רב</p>', '<p>שלום רב</p>'],
  'an insertion with a look inside a word': ['<p>של<span style="font-weight:bold;" data-place>ום</span> רב</p>', '<p>של<span style="font-weight:bold;">ום</span> רב</p>'],
  'nothing drawn inside a word': ['<p>של<fdv-place></fdv-place>ום רב</p>', '<p>שלום רב</p>'],
  'a no-break hyphen inside a word': ['<p>של<fdv-place>\u2011</fdv-place>ום רב שלום</p>', '<p>של\u2011ום רב שלום</p>'],
  'a no-break hyphen after a word': ['<p>שלום<fdv-place>\u2011</fdv-place>רב</p>', '<p>שלום\u2011רב</p>'],
  'a soft hyphen inside a word': ['<p>של<fdv-place>\u00AD</fdv-place>ום רב</p>', '<p>של\u00ADום רב</p>'],
  'a ruby': ['<p>שלום <fdv-place><ruby>רב<rt>ום</rt></ruby></fdv-place> שלום</p>', '<p>שלום <ruby>רב<rt>ום</rt></ruby> שלום</p>'],
  'one in another': ['<p>ש<fdv-place>ל<fdv-place>ו</fdv-place></fdv-place>ם רב</p>', '<p>שלום רב</p>'],
  'the words of a mark in the text': ['<p>שלום data-place &lt;fdv-place&gt; data-place&gt;</p>', '<p>שלום data-place &lt;fdv-place&gt; data-place&gt;</p>'],
}

describe('marks of places', () => {
  beforeEach(() => setActivePinia(createPinia()))

  for (const [name, [marked, before]] of Object.entries(DRAWN)) {
    it(`${name}: shown as before there were marks`, () => {
      expect(withoutPlaceMarks(marked)).toBe(before)
      expect(fastDocViewDisplayHtml(marked)).toBe(fastDocViewDisplayHtml(before))
      expect(censorDivineNamesInHtml(withoutPlaceMarks(marked), 'yudKuf')).toBe(censorDivineNamesInHtml(before, 'yudKuf'))
    })

    it(`${name}: a search marks the same text on an edited page`, () => {
      const markedText = (html: string, query: string) => {
        const holder = document.createElement('div')
        holder.innerHTML = highlightFastDocViewSearchMatches(html, query, null, { phrase: true })
        return { text: holder.textContent, found: [...holder.querySelectorAll('mark')].map((one) => one.textContent).join(''), matches: holder.querySelectorAll('mark.search-match').length }
      }
      for (const query of ['שלום', 'שלום רב', 'ום', 'רב']) expect(markedText(marked, query)).toEqual(markedText(before, query))
    })

    it(`${name}: what is marked has no letter in the caret's offsets, and both its edges are one`, () => {
      const drawn = (html: string) => { const holder = document.createElement('div'); holder.innerHTML = html; return holder.firstElementChild! }
      const own = drawn(marked), without = drawn(marked)
      for (const mark of without.querySelectorAll('fdv-place, [data-place]')) mark.remove()
      const text = domText(own)
      expect(text).toBe(domText(without))
      for (let offset = 0; offset <= text.length; offset++) {
        const place = domPosition(own, offset)!
        expect(domOffset(own, place.node, place.offset)).toBe(offset)
      }
      for (const mark of own.querySelectorAll('fdv-place, [data-place]')) {
        const at = domOffset(own, mark.parentNode!, [...mark.parentNode!.childNodes].indexOf(mark as ChildNode))
        expect(domOffset(own, mark, 0)).toBe(at)
        expect(domOffset(own, mark, mark.childNodes.length)).toBe(at)
      }
    })

    it(`${name}: a copy has no mark`, () => {
      document.body.innerHTML = marked
      const range = document.createRange()
      range.selectNodeContents(document.body)
      const copy = copiedHtml(range, selectedDrawing(range))
      document.body.innerHTML = before
      const plain = document.createRange()
      plain.selectNodeContents(document.body)
      expect(copy).toBe(copiedHtml(plain, selectedDrawing(plain)))
      expect(copy).not.toMatch(/<fdv-place|<[^>]* data-place/)
    })
  }

  it('the word with an insertion in it is recognised', () => {
    expect(fastDocViewDisplayHtml(DRAWN['an insertion inside a word']![0])).toBe('<p>ש-לום רב</p>')
  })

  it('the same taken out of a drawing', () => {
    const holder = document.createElement('div')
    holder.innerHTML = '<p>a<fdv-place>b<img data-place></fdv-place><span data-place>c</span></p>'
    removePlaceMarks(holder)
    expect(holder.innerHTML).toBe('<p>ab<img><span>c</span></p>')
  })
})

it('counts the marks alike in the HTML and in its drawing', () => {
  for (const [html, count] of [['<p>ab</p>', 0], ['<p class="in-place">a</p>', 0], ['<p>a<img alt="" data-place>b<fdv-place></fdv-place></p>', 2], ['<p><fdv-place kept><span data-place="kept">x</span></fdv-place></p>', 2]] as const) {
    const drawn = document.createElement('div')
    drawn.innerHTML = html
    expect([placeMarksIn(html), placeMarksDrawn(drawn)]).toEqual([count, count])
  }

  // a page's own copies are not counted, what it keeps in a template is (pagedFlow.ts removePageDrawing)
  const page = document.createElement('div')
  page.innerHTML = '<div class="paged-repeated-header"><p><img alt="" data-place><fdv-place></fdv-place></p></div><p>a<fdv-place></fdv-place><template class="paged-object-kept"><span><img alt="" data-place></span></template></p>'
  expect(placeMarksDrawn(page)).toBe(2)
  removePageDrawing(page)
  expect([placeMarksDrawn(page), placeMarksIn(page.innerHTML.replace(/data-place=""/g, 'data-place'))]).toEqual([2, 2])
})
