// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { CLEAN_TEXT_LEGACY } from '@/utils/hebrewTextProcessing'
import { claimPassageLanding, markPassage, passagePartOnLine, selectionTextEnds, shownRange, sourcePosition } from './linkPassage'
import { annotationRangeText, annotationOffsetLength, contentInAnnotationOffsetSpace } from './useBookViewLineRenderer'

const RAW = '<b>אָמַר</b> רַבִּי: "כָּל הָעוֹסֵק" בַּתּוֹרָה, שֶׁנֶּאֱמַר (תהלים א:ב)&nbsp;וְכוּ\'. סוֹף דָּבָר:'
const plain = (html: string) => html.replace(/<[^>]*>/g, '').replace(/[\u0591-\u05C7]/g, '')
const marked = (html: string) => [...html.matchAll(/<span class="link-passage">(.*?)<\/span>/g)].map((m) => m[1]).join('')

describe('link passage positions', () => {
  for (const flags of [0, CLEAN_TEXT_LEGACY]) {
    const shown = contentInAnnotationOffsetSpace(RAW, flags, 'none')
    const length = annotationOffsetLength(shown)
    it(`every selection comes back as itself (clean-text flags ${flags})`, () => {
      for (let start = 0; start < length; start++)
        for (let end = start + 1; end <= length; end++) {
          const from = sourcePosition(RAW, shown, start, 'start'), to = sourcePosition(RAW, shown, end, 'end')
          expect(shownRange(RAW, shown, from, to)).toEqual({ start, end })
        }
    })
  }

  it('copied with one display, opened with another: the same words', () => {
    const clean = contentInAnnotationOffsetSpace(RAW, CLEAN_TEXT_LEGACY, 'none')
    const full = contentInAnnotationOffsetSpace(RAW, 0, 'none')
    const at = plain(clean).indexOf('העוסק')
    const from = sourcePosition(RAW, clean, at, 'start'), to = sourcePosition(RAW, clean, at + 5, 'end')
    expect(plain(RAW.slice(from, to))).toBe('העוסק')
    const range = shownRange(RAW, full, from, to)
    expect(plain(annotationRangeText(full, range.start, range.end))).toBe('העוסק')
  })

  // A made-up word standing in for a name the display rewrites: longer, shorter, or letter for letter.
  for (const [name, rewritten] of [['אבגד', 'א-ב-ג-ד'], ['אבגד', 'אא'], ['אבגד', "ג'"], ['אבגד', 'אקגק']] as const) {
    const source = `ראשון שני ${name} שלישי רביעי ${name} חמישי`
    const shown = source.split(name).join(rewritten)
    it(`words after a rewritten word keep their place (${rewritten})`, () => {
      const at = shown.indexOf('חמישי')
      const from = sourcePosition(source, shown, at, 'start'), to = sourcePosition(source, shown, at + 5, 'end')
      expect(source.slice(from, to)).toBe('חמישי')
      expect(shownRange(source, shown, from, to)).toEqual({ start: at, end: at + 5 })
    })
    it(`a rewritten word taken whole from the source is whole on screen (${rewritten})`, () => {
      const at = source.indexOf(name)
      const { start, end } = shownRange(source, shown, at, at + name.length)
      expect(shown.slice(start, end)).toContain(rewritten.slice(-1))
      expect(shown.slice(end)).toMatch(/^ שלישי/)
    })
  }

  it('normal text after a long run of tiny differences keeps its place', () => {
    const letters = Array.from({ length: 700 }, (_, n) => String.fromCharCode(0x5d0 + (n * 7) % 27))
    const source = `${letters.join(', ')}, סוף הרשימה: ויש אומרים שכך נשמע הדבר`
    const shown = source.replace(/[,:]/g, '')
    for (const word of ['נשמע', 'הרשימה']) {
      const at = shown.indexOf(word)
      const from = sourcePosition(source, shown, at, 'start'), to = sourcePosition(source, shown, at + word.length, 'end')
      expect(source.slice(from, to)).toBe(word)
      expect(shownRange(source, shown, from, to)).toEqual({ start: at, end: at + word.length })
    }
  })

  it('a position past the line (its text changed) ends at the line', () => {
    expect(shownRange('אבג', 'אבג', 1, 900)).toEqual({ start: 1, end: 3 })
    expect(shownRange('אבג', 'אבג', 800, 900)).toEqual({ start: 3, end: 3 })
  })
})

describe('passagePartOnLine', () => {
  const passage = { index: 5, from: 3, endIndex: 7, to: 9 }
  it('first line from, middle whole, last line to', () => {
    expect(passagePartOnLine(passage, 4)).toBeNull()
    expect(passagePartOnLine(passage, 5)).toEqual({ from: 3, to: Infinity })
    expect(passagePartOnLine(passage, 6)).toEqual({ from: 0, to: Infinity })
    expect(passagePartOnLine(passage, 7)).toEqual({ from: 0, to: 9 })
    expect(passagePartOnLine(passage, 8)).toBeNull()
  })
})

it('a passage is landed on once', () => {
  const passage = { index: 5, from: 3, endIndex: 7, to: 9 }
  expect([claimPassageLanding(passage), claimPassageLanding(passage), claimPassageLanding({ ...passage })]).toEqual([true, false, true])
})

describe('markPassage', () => {
  it('never crosses a tag, and keeps every other character', () => {
    const html = 'אב<b>גד</b>הו&amp;ז'
    const out = markPassage(html, 1, 6)
    expect(out).toBe('א<span class="link-passage">ב</span><b><span class="link-passage">גד</span></b><span class="link-passage">הו</span>&amp;ז')
    expect(marked(markPassage(html, 5, 8))).toBe('ו&amp;ז')
    expect(markPassage(html, 3, 3)).toBe(html)
  })
})

describe('selectionTextEnds', () => {
  const pane = document.createElement('div')
  pane.innerHTML = ['<b>אָב</b>גד', 'הוזח', 'טיכל']
    .map((html, index) => `<div data-index="${index + 10}"><div class="line">${html}</div></div>`).join('')
  document.body.append(pane)
  const line = (n: number) => pane.querySelectorAll('.line')[n]!
  const select = (start: [Node, number], end: [Node, number]) => {
    const selection = document.getSelection()!
    selection.setBaseAndExtent(start[0], start[1], end[0], end[1])
    return selectionTextEnds(pane, selection)
  }

  it('counts letters without nikud, across tags', () => {
    expect(select([line(0).querySelector('b')!.firstChild!, 2], [line(0).lastChild!, 1]))
      .toEqual({ start: { rowIndex: 10, offset: 1 }, end: { rowIndex: 10, offset: 3 } })
  })
  it('spans lines', () => {
    expect(select([line(0).lastChild!, 1], [line(2).firstChild!, 2]))
      .toEqual({ start: { rowIndex: 10, offset: 3 }, end: { rowIndex: 12, offset: 2 } })
  })
  it('a triple click, which ends at the next line\'s start, is the one line', () => {
    expect(select([line(1).firstChild!, 0], [line(2), 0]))
      .toEqual({ start: { rowIndex: 11, offset: 0 }, end: { rowIndex: 11, offset: 4 } })
  })
  it('a selection starting at a line\'s end starts at the next line', () => {
    expect(select([line(0).lastChild!, 2], [line(1).firstChild!, 2]))
      .toEqual({ start: { rowIndex: 11, offset: 0 }, end: { rowIndex: 11, offset: 2 } })
  })
  it('nothing selected, or selected elsewhere: null', () => {
    expect(select([line(1).firstChild!, 1], [line(1).firstChild!, 1])).toBeNull()
    const outside = document.body.appendChild(document.createElement('p'))
    outside.textContent = 'אבג'
    expect(select([outside.firstChild!, 0], [outside.firstChild!, 2])).toBeNull()
  })
})
