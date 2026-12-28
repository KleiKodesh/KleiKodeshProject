// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { cssColorToHex, htmlToPasteParagraphs, pastedParagraphs, pastedTable, pasteParagraphLines, pasteTableOf, type PasteTable } from './fastDocViewPasteHtml'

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

describe('pasteTableOf', () => {
  const read = (html: string) => pasteTableOf(new DOMParser().parseFromString(html, 'text/html'))
  /** Rows by /, cells by |, paragraphs by commas, a table in braces; [2] over two columns, ^ covered from above, <1 columns left out before. */
  const short = ({ rows }: PasteTable): string => rows.map(({ before, cells }) => (before ? `<${before} ` : '') + cells.map(({ span, isCovered, content }) =>
    (span > 1 ? `[${span}]` : '') + (isCovered ? '^' : '') + content.map((one) => 'rows' in one ? `{${short(one)}}` : one.runs.map((run) => run.text).join('')).join()).join('|')).join('/')
  const tableOf = (html: string) => { const table = read(html); return table && short(table.table) }

  for (const [name, html, wanted] of [
    ['rows and cells', '<table><tr><td>a</td><td>b</td></tr><tr><td><p>c</p><p>d</p></td><td></td></tr></table>', 'a|b/c,d|'],
    ['wide and tall cells', '<table><tr><td colspan=2>a</td><td rowspan=2>b</td></tr><tr><td>c</td><td>d</td></tr></table>', '[2]a|b/c|d|^'],
    ['a tall cell first', '<table><tr><td rowspan=3>a</td><td>b</td></tr><tr><td>c</td></tr><tr><td>d</td></tr></table>', 'a|b/^|c/^|d'],
    ['a tall and wide one', '<table><tr><td rowspan=2 colspan=2>a</td><td>b</td></tr><tr><td>c</td></tr></table>', '[2]a|b/[2]^|c'],
    ['room before and after a row', '<table><tr><td>a</td><td>b</td></tr><tr><td style="mso-cell-special:placeholder;border:none"></td><td>c</td></tr><tr><td>d</td><td style="mso-cell-special: placeholder">&nbsp;</td></tr></table>', 'a|b/<1 c/d'],
    ['head, body and foot, in the order drawn', '<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>b</td></tr></tbody><tfoot><tr><td>f</td></tr></tfoot></table>', 'h/b/f'],
    ['a table in a cell, between its paragraphs', '<table><tr><td><p>a</p><table><tr><td>x</td><td>y</td></tr></table><p>b</p></td></tr></table>', 'a,{x|y},b'],
    ['in divs, past styles and comments', '<html><head><style>td{color:red}</style></head><body><!--StartFragment--><style>p{}</style>\n<div dir=rtl><div><table><tr><td>a</td></tr></table></div></div><!--EndFragment--></body></html>', 'a'],
  ] as const) it(name, () => { expect(tableOf(html)).toBe(wanted) })

  it('null where it does not begin with a table', () => {
    for (const html of ['', '<p>a</p>', '<p>a</p><table><tr><td>b</td></tr></table>', 'a<table><tr><td>b</td></tr></table>', '<table></table>', '<table><caption>c</caption><tr><td>a</td></tr></table>', '<ul><li><table><tr><td>a</td></tr></table></li></ul>'])
      expect(read(html), html).toBeNull()
  })

  it('says whether anything follows', () => {
    const table = '<table><tr><td>a</td></tr></table>'
    for (const after of ['', '<br>', '<p>&nbsp;</p>', '<p class=MsoNormal><o:p>&nbsp;</o:p></p>\n']) expect(read(table + after)?.isAll, after).toBe(true)
    for (const after of ['<p>b</p>', 'b', table, `<div>${table}</div>`]) expect(read(table + after)?.isAll, after).toBe(false)
    expect(read(`<div>${table}</div><p>b</p>`)?.isAll).toBe(false)
  })

  it('the looks: a cell\'s background is not its text\'s highlight, a row\'s bold is its text\'s', () => {
    const { table } = read('<table><tr style="font-weight:bold"><td style="background:#ffff00">a<span style="background:#ffff00">b</span></td></tr></table>')!
    const runsOf = (option: 'keepSource' | 'merge') => pastedTable(table, option).rows[0]!.cells[0]!.content.flatMap((one) => 'paragraph' in one ? one.paragraph.runs : [])
    expect(runsOf('keepSource').map(({ text, bold, highlight }) => ({ text, bold, highlight }))).toEqual([{ text: 'a', bold: true, highlight: undefined }, { text: 'b', bold: true, highlight: 'yellow' }])
    expect(runsOf('merge').map((run) => run.text).join('')).toBe('ab')
  })

  it('what is sent leaves out what is as usual', () => {
    const { table } = read('<table><tr><td rowspan=2>a</td><td colspan=2>b</td></tr><tr><td>c</td><td>d</td></tr></table>')!
    const sent = pastedTable(table, 'merge').rows.map((row) => ({ ...row, cells: row.cells.map(({ content, ...cell }) => ({ ...cell, of: content.length })) }))
    expect(sent).toEqual([{ cells: [{ of: 1 }, { span: 2, of: 1 }] }, { cells: [{ isCovered: true, of: 0 }, { of: 1 }, { of: 1 }] }])
  })
})
