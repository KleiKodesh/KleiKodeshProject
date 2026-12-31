// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { isSameDrawing } from './fastDocViewFormatDrawing'
import { drawParagraphFormat } from './fastDocViewParagraphDrawing'

const one = (html: string, isListed = false) => [{ html, isListed }]

describe('drawParagraphFormat', () => {
  it('aligns by the paragraph\'s direction', () => {
    expect(drawParagraphFormat(one('<p dir="rtl">א</p>'), { alignment: 'left' }, [])).toEqual(['<p dir="rtl" style="text-align:right;">א</p>'])
    expect(drawParagraphFormat(one('<p dir="ltr" style="text-align:center;color:red;">a</p>'), { alignment: 'right' }, [])).toEqual(['<p dir="ltr" style="text-align:right;color:red;">a</p>'])
    expect(drawParagraphFormat(one('<p dir="rtl" data-keep-next="">א</p>'), { alignment: 'both' }, [])).toEqual(['<p dir="rtl" style="text-align:justify;" data-keep-next="">א</p>'])
  })
  it('leaves a justified paragraph with a line break, a removed alignment and anything else to the service', () => {
    expect(drawParagraphFormat(one('<p dir="rtl">א<br>ב</p>'), { alignment: 'both' }, [])).toBeNull()
    expect(drawParagraphFormat(one('<p dir="rtl" style="text-align:justify;"><span class="justified-lines">א</span><span>ב</span></p>'), { alignment: 'center' }, [])).toBeNull()
    expect(drawParagraphFormat(one('<p dir="rtl">א</p>'), { alignment: '' }, [])).toBeNull()
    expect(drawParagraphFormat(one('<p dir="rtl">א</p>'), { rightToLeft: false }, [])).toBeNull()
    expect(drawParagraphFormat(one('<table><tr><td>א</td></tr></table>'), { alignment: 'center' }, [])).toBeNull()
  })
  it('indents to the next tab stop and back to the margin', () => {
    const at36 = '<p dir="rtl" style="text-align:right;margin-inline-start:36pt;" data-tabs="36 36 0 0">א</p>'
    expect(drawParagraphFormat(one('<p dir="rtl" style="text-align:right;">א</p>'), { indentSteps: 1 }, [null, null])).toEqual([at36])
    expect(drawParagraphFormat(one(at36), { indentSteps: -1 }, [null, null])).toEqual(['<p dir="rtl" style="text-align:right;">א</p>'])
  })
  it('stops at a nearer place of the paragraph beside it, a hanging line first', () => {
    const beside = '<p dir="rtl" style="margin-inline-start:20pt;text-indent:-10pt;" data-tabs="36 20 -10 0">א</p>'
    expect(drawParagraphFormat(one('<p dir="rtl">א</p>'), { indentSteps: 1 }, [beside, null])).toEqual(['<p dir="rtl" style="margin-inline-start:10pt;" data-tabs="36 10 0 0">א</p>'])
  })
  it('leaves an indent to the service: a list item, a neighbour not known, a box of borders, tab stops of its own', () => {
    expect(drawParagraphFormat(one('<p dir="rtl">א</p>', true), { indentSteps: 1 }, [null, null])).toBeNull()
    expect(drawParagraphFormat(one('<p dir="rtl">א</p>'), { indentSteps: 1 }, [undefined, null])).toBeNull()
    expect(drawParagraphFormat(one('<p dir="rtl" data-enter-read="always">א</p>'), { indentSteps: 1 }, [null, null])).toBeNull()
    expect(drawParagraphFormat(one('<p dir="rtl" style="tab-size:50pt;" data-tabs="36 0 0 0;50 l ">א</p>'), { indentSteps: 1 }, [null, null])).toBeNull()
  })
  it('is the same drawing as the service\'s, wherever that writes the line height; another value or another tab stop is not', () => {
    const [mine] = drawParagraphFormat(one('<p dir="rtl" style="line-height:0;">א<span class="tab-space">\t</span></p>'), { alignment: 'center' }, [])!
    const theirs = '<p dir="rtl" style="line-height:0;text-align:center;">א<span class="tab-space">\t</span></p>'
    expect(isSameDrawing(mine!, theirs)).toBe(true)
    expect(isSameDrawing(mine!, theirs.replace('center', 'left'))).toBe(false)
    expect(isSameDrawing(mine!, theirs.replace('<p ', '<p data-tabs="36 0 0 0" '))).toBe(false)
  })
})

it('attributes without a value stay', () => {
  expect(drawParagraphFormat([{ html: '<p data-keep-next data-tabs="36 0 0 0">a</p>', isListed: false }], { alignment: 'center' }, [])).toEqual(['<p style="text-align:center;" data-keep-next data-tabs="36 0 0 0">a</p>'])
})

describe('spacing, lines, shading and borders', () => {
  const drawn = (html: string | string[], format: Parameters<typeof drawParagraphFormat>[1], beside: (string | null | undefined)[] = [null, null, null]) =>
    drawParagraphFormat([html].flat().map((its) => ({ html: its, isListed: false })), format, beside)
  it('a space button takes the space away by the first paragraph, else puts it', () => {
    expect(drawn('<p dir="rtl">a</p>', { spaceAfter: 240, toggle: 'spaceAfter' })).toEqual(['<p dir="rtl" style="margin-bottom:12pt;">a</p>'])
    expect(drawn(['<p style="margin-bottom:8pt;">a</p>', '<p>b</p>'], { spaceAfter: 240, toggle: 'spaceAfter' })).toEqual(['<p>a</p>', '<p>b</p>'])
    expect(drawn('<p data-enter-space="none">a</p>', { spaceAfter: 240 })).toBeNull()
    expect(drawn('<p data-enter-read="always">a</p>', { spaceBefore: 240 })).toBeNull()
  })
  it('a line spacing: each line height as many times larger, the multiple told', () => {
    expect(drawn('<p>a</p>', { line: 480, lineRule: 'auto' })).toEqual(['<p style="line-height:2.3;" data-line="480">a</p>'])
    expect(drawn('<p style="line-height:0;" data-line="480"><span style="line-height:2.3;">a</span><span style="line-height:0;"> </span></p>', { line: 240, lineRule: 'auto' }))
      .toEqual(['<p style="line-height:0;"><span style="line-height:1.15;">a</span><span style="line-height:0;"> </span></p>'])
    expect(drawn('<p style="line-height:20pt;">a</p>', { line: 480, lineRule: 'auto' })).toBeNull()
    expect(drawn('<p>a</p>', { line: 480, lineRule: 'exact' })).toBeNull()
  })
  it('borders: paragraphs of one indent are one box, with the space between them in it', () => {
    const line = '0.5pt solid light-dark(#000,#ffffff)'
    expect(drawn(['<p style="margin-bottom:8pt;">a</p>', '<p>b</p>'], { borders: 'bottom+', toggle: 'borders' })).toEqual([
      '<p style="padding:0pt 0pt 8pt;" data-enter-read="always">a</p>', `<p style="border-bottom:${line};padding:0pt 0pt 1pt;" data-enter-read="always">b</p>`])
    expect(drawn('<p>a</p>', { borders: 'bottom+' }, [`<p style="border-bottom:${line};" data-enter-read="always">b</p>`, null, null])).toBeNull()
    expect(drawn('<p>a</p>', { borders: 'bottom+' }, [null, null, undefined])).toBeNull()
    expect(drawn('<p>a</p>', { borders: 'none' })).toBeNull()
  })
})
