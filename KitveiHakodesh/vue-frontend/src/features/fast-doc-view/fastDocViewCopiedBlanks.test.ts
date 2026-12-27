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
  it('marks one blank a part of a line begins with; one at its end stays', () => {
    expect(withBlanksKept('<span> two </span>')).toBe(`<span>${run('&nbsp;')}two </span>`)
  })
  it('raised text goes out with the size of its run, not the smaller one it is drawn at', () => {
    expect(withBlanksKept('<p style="white-space:pre"><span style="font-size:16pt;"><span style="vertical-align:super;font-size:58%;line-height:0;color:red;">2</span></span></p>'))
      .toBe('<p style="white-space:pre"><span style="font-size:16pt;"><span style="vertical-align:super;color:red;">2</span></span></p>')
  })
  it('its own paste reads them back', () => {
    expect(lines(withBlanksKept('<p> one  two\t\tthree </p><p>next   <b> line</b></p>'))).toEqual([' one  two\t\tthree ', 'next    line'])
  })
  it("reads Word's own marks as blanks and tabs", () => {
    expect(lines(`<p class=MsoNormal>one<span style='mso-spacerun:yes'>&nbsp;&nbsp; </span>two<span style='mso-tab-count:2'>&nbsp;&nbsp;&nbsp;&nbsp;
&nbsp;&nbsp; </span>three</p>`)).toEqual(['one   two\t\tthree'])
  })
  it('keeps one blank before a mark', () => {
    expect(lines(`<p>one <span style='mso-tab-count:1'>&nbsp; </span>two</p>`)).toEqual(['one \ttwo'])
    expect(lines(`<p>two <span style='mso-spacerun:yes'>&nbsp;</span></p>`)).toEqual(['two  '])
  })
  it("a list's label is not text, a tab in it neither", () => {
    expect(lines(`<p style='mso-list:l0 level1 lfo1'><span style='mso-list:Ignore;mso-tab-count:1'>1.</span>item</p>`)).toEqual(['item'])
  })
})
