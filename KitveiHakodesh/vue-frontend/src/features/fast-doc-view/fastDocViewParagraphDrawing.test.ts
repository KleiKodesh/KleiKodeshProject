import { describe, expect, it } from 'vitest'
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
  it('leaves an indent to the service: a list item, a neighbour not known, a box of borders', () => {
    expect(drawParagraphFormat(one('<p dir="rtl">א</p>', true), { indentSteps: 1 }, [null, null])).toBeNull()
    expect(drawParagraphFormat(one('<p dir="rtl">א</p>'), { indentSteps: 1 }, [undefined, null])).toBeNull()
    expect(drawParagraphFormat(one('<p dir="rtl" data-enter-read="always">א</p>'), { indentSteps: 1 }, [null, null])).toBeNull()
  })
})
