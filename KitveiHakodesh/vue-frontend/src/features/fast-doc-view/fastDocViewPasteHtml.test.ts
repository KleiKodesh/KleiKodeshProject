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
    expect(paragraphs[0]!.style?.id).toBe('Heading1')
    const runs = paragraphs[1]!.runs
    expect(runs.find((run) => run.text.trim() === 'bold')!.look.bold).toBe(true)
    const red = runs.find((run) => run.text === 'red marked')!.look
    expect(red.color).toBe('C00000')
    expect(red.highlight).toBe('yellow')
    expect(paragraphs[3]!.runs[0]!.look).toMatchObject({ italic: true, halfPoints: 28 })
  })

  it('reads Word\'s Title and Subtitle by their class', () => {
    const paragraphs = parse('<p class=MsoTitle dir=RTL><span lang=HE>name</span><o:p></o:p></p><p class=MsoSubtitle>under it</p><h2>part</h2><p class=MsoNormal>text</p>')
    expect(pastedParagraphs(paragraphs, 'keepSource').map((paragraph) => paragraph.styleId)).toEqual(['Title', 'Subtitle', 'Heading2', 'Normal'])
  })

  it('brings any other Word style by its name, with what differs from Normal', () => {
    const paragraphs = parse(String.raw`<html><head><style><!--
 /* Style Definitions */
 p.MsoNormal, li.MsoNormal, div.MsoNormal
	{margin-top:0cm;margin-right:0cm;margin-bottom:8.0pt;margin-left:0cm;line-height:115%;font-size:12.0pt;font-family:"Aptos",sans-serif;mso-bidi-font-family:Arial;}
p.a1, li.a1, div.a1
	{mso-style-name:"My style\,alias";mso-style-qformat:yes;margin-top:0cm;margin-right:1.0in;margin-bottom:8.0pt;margin-left:0cm;text-align:right;direction:rtl;line-height:115%;
	font-size:16.0pt;font-family:"David",serif;mso-bidi-font-family:David;color:#C00000;font-weight:bold;}
p.MsoQuote, li.MsoQuote {margin-bottom:8.0pt;text-align:center;font-style:italic;}
span.a2 {mso-style-name:"char";color:#00B050;}
@media print { p.zz {color:red} } p.MsoQuote {text-decoration:underline}
--></style></head><body><p class=a1>one <span class=a2>green</span></p><p class=a1>two</p><p class=MsoQuote>three</p><p class=MsoListParagraph>four</p></body></html>`)
    const sent = pastedParagraphs(paragraphs, 'keepSource')
    expect(sent.map((paragraph) => paragraph.styleId)).toEqual(['My style', 'My style', 'Quote', 'Normal'])
    expect(sent[0]!.style).toEqual({
      name: 'My style', gallery: true, bold: true, color: 'C00000', fontName: 'David', bidiFontName: 'David', sizeHalfPoints: 32, bidiSizeHalfPoints: 32, alignment: 'left', indentStart: 1440,
    })
    expect(sent[1]!.style).toBeUndefined()
    expect(sent[2]!.style).toEqual({ name: 'Quote', gallery: false, italic: true, underline: true, alignment: 'center' })
    expect(sent[0]!.runs.find((run) => run.text === 'green')!.color).toBe('00B050')
    expect(pastedParagraphs(paragraphs, 'merge')[0]!.styleId).toBeUndefined()
  })

  it('reads a Hebrew style and font name, written as Word escapes them', () => {
    const sent = pastedParagraphs(parse(String.raw`<style>p.a5 {mso-style-name:"\05DB\05D5\05EA\05E8\05EA 1";mso-style-link:"\05EA\05D5";font-family:"\05D3\05D5\05D3",serif;line-height:1.2.3%;margin-left:99999999999pt;}</style><p class=a5>a</p>`), 'keepSource')
    expect(sent[0]!.styleId).toBe('כותרת 1')
    expect(sent[0]!.style).toEqual({ name: 'כותרת 1', gallery: true, fontName: 'דוד', bidiFontName: 'דוד', indentStart: 31680 })
  })

  it('reads the notebook\'s own copy: the rule on the style\'s first paragraph', () => {
    const sent = pastedParagraphs(parse('<p class="fdv-style-1" data-word-style="mso-style-name:&quot;Mine&quot;;font-size:20pt">a</p><p class="fdv-style-1">b</p>'), 'keepSource')
    expect(sent.map((paragraph) => paragraph.styleId)).toEqual(['Mine', 'Mine'])
    expect(sent[0]!.style).toEqual({ name: 'Mine', gallery: true, sizeHalfPoints: 40, bidiSizeHalfPoints: 40 })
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
