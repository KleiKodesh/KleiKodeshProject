// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { withBlanksKept } from './fastDocViewCopiedBlanks'
import { htmlToPasteParagraphs, pasteParagraphLines } from './fastDocViewPasteHtml'

const lines = (html: string) => pasteParagraphLines(htmlToPasteParagraphs(new DOMParser().parseFromString(html, 'text/html')))
const run = (blanks: string) => `<span style="mso-spacerun:yes">${blanks}</span>`

describe('blanks and tabs of a copy', () => {
  it('marks what HTML would lose, and only that', () => {
    expect(withBlanksKept('<span>one two   three\tfour</span>')).toBe(`<span>one two${run('&nbsp;&nbsp; ')}three<span style="mso-tab-count:1">\t</span>four</span>`)
    expect(withBlanksKept('<span><b>one</b> two <i>three</i></span>')).toBe('<span><b>one</b> two <i>three</i></span>')
    expect(withBlanksKept('<p dir="rtl"> a <b> b </b></p>')).toBe(`<p style="white-space: pre-wrap" dir="rtl">${run('&nbsp;')}a <b>${run('&nbsp;')}b${run('&nbsp;')}</b></p>`)
    expect(withBlanksKept('<p title="a  > b" style="color:red">one<br>two</p>')).toBe('<p title="a  > b" style="white-space: pre-wrap; color:red">one<br>two</p>')
    expect(withBlanksKept('<svg><text>a  b</text></svg>')).toBe('<svg><text>a  b</text></svg>')
  })
  it('its own paste reads them back', () => {
    expect(lines(withBlanksKept('<p> one  two\t\tthree </p><p>next   <b> line</b></p>'))).toEqual([' one  two\t\tthree ', 'next    line'])
  })
  it("reads Word's own marks as blanks and tabs", () => {
    expect(lines(`<p class=MsoNormal>one<span style='mso-spacerun:yes'>&nbsp;&nbsp; </span>two<span style='mso-tab-count:2'>&nbsp;&nbsp;&nbsp;&nbsp;
&nbsp;&nbsp; </span>three</p>`)).toEqual(['one   two\t\tthree'])
  })
})
