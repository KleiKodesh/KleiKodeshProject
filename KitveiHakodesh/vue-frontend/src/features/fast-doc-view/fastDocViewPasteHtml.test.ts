// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { cssColorToHex, htmlToPasteParagraphs, pastedParagraphs, pasteParagraphLines } from './fastDocViewPasteHtml'

const parse = (html: string) => htmlToPasteParagraphs(new DOMParser().parseFromString(html, 'text/html'))

// Word's clipboard HTML, shortened (mso classes, o:p, spans with inline styles, a heading)
const WORD = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p.MsoNormal{margin:0}</style></head><body lang=HE>
<!--StartFragment--><h1>Chapter one</h1>
<p class=MsoNormal>plain <b>bold</b> <span style='color:#C00000;mso-highlight:yellow;background:yellow'>red marked</span><o:p></o:p></p>
<p class=MsoNormal><o:p>&nbsp;</o:p></p>
<p class=MsoNormal><i><span style='font-size:14.0pt'>big italic</span></i><o:p></o:p></p>
<!--EndFragment--></body></html>`

// a web page's copy (Chromium: inline computed styles, divs, br)
const WEB = `<meta charset="utf-8"><div style="font-weight: 700;">web bold</div><div>line one<br>line two</div><ul><li>item</li></ul>
<table><tr><td>a</td><td>b</td></tr></table>`

describe('htmlToPasteParagraphs', () => {
  it('reads Word HTML: paragraphs, runs, a heading, an empty paragraph', () => {
    const paragraphs = parse(WORD)
    expect(pasteParagraphLines(paragraphs)).toEqual(['Chapter one', 'plain bold red marked', '', 'big italic'])
    expect(paragraphs[0]!.styleId).toBe('Heading1')
    const runs = paragraphs[1]!.runs
    expect(runs.find((run) => run.text.trim() === 'bold')!.look.bold).toBe(true)
    const red = runs.find((run) => run.text === 'red marked')!.look
    expect(red.color).toBe('C00000')
    expect(red.highlight).toBe('yellow')
    expect(paragraphs[3]!.runs[0]!.look).toMatchObject({ italic: true, halfPoints: 28 })
  })

  it('reads web HTML: divs, line breaks, lists, table cells by tab', () => {
    const paragraphs = parse(WEB)
    expect(pasteParagraphLines(paragraphs)).toEqual(['web bold', 'line one\nline two', 'item', 'a\tb'])
    expect(paragraphs[0]!.runs[0]!.look.bold).toBe(true)
  })

  it('keeps source formatting, or only the emphasis when merged', () => {
    const paragraphs = parse(WORD)
    const kept = pastedParagraphs(paragraphs, 'keepSource')
    expect(kept[0]!.styleId).toBe('Heading1')
    expect(kept[1]!.styleId).toBe('Normal')
    expect(kept[1]!.runs.find((run) => run.text === 'red marked')).toMatchObject({ clearFormat: true, color: 'C00000', highlight: 'yellow' })
    const merged = pastedParagraphs(paragraphs, 'merge')
    expect(merged[1]!.styleId).toBeUndefined()
    expect(merged[1]!.runs.find((run) => run.text === 'red marked')).toEqual({ text: 'red marked' })
    expect(merged[1]!.runs.find((run) => run.text.trim() === 'bold')).toEqual({ text: 'bold ', bold: true })
  })

  it('reads CSS colours', () => {
    expect(cssColorToHex('rgb(192, 0, 0)')).toBe('C00000')
    expect(cssColorToHex('#f00')).toBe('FF0000')
    expect(cssColorToHex('rgba(0, 0, 0, 0)')).toBeNull()
  })
})
