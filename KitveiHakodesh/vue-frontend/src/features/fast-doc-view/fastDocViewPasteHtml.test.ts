// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { cssColorToHex, htmlToPasteBlocks, htmlToPasteParagraphs, pastedBlocks, pastedParagraphs, pastedTable, pasteParagraphLines, pasteTableOf, type PasteTable } from './fastDocViewPasteHtml'
import type { FastDocViewPastedTable } from '@/webview-host/notebooksApi'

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
      name: 'My style', gallery: true, bold: true, bidiBold: true, color: 'C00000', fontName: 'David', bidiFontName: 'David', sizeHalfPoints: 32, bidiSizeHalfPoints: 32, alignment: 'left', indentStart: 1440,
    })
    expect(sent[1]!.style).toBeUndefined()
    expect(sent[2]!.style).toEqual({ name: 'Quote', gallery: false, italic: true, bidiItalic: true, underline: true, alignment: 'center' })
    expect(sent[0]!.runs.find((run) => run.text === 'green')!.color).toBe('00B050')
    expect(pastedParagraphs(paragraphs, 'merge')[0]!.styleId).toBeUndefined()
  })

  it('reads a Hebrew style and font name, written as Word escapes them', () => {
    const sent = pastedParagraphs(parse(String.raw`<style>p.a5 {mso-style-name:"\05DB\05D5\05EA\05E8\05EA 1";mso-style-link:"\05EA\05D5";font-family:"\05D3\05D5\05D3",serif;line-height:1.2.3%;margin-left:99999999999pt;}</style><p class=a5>a</p>`), 'keepSource')
    expect(sent[0]!.styleId).toBe('כותרת 1')
    expect(sent[0]!.style).toEqual({ name: 'כותרת 1', gallery: true, fontName: 'דוד', bidiFontName: 'דוד', indentStart: 31680 })
  })

  it("reads the notebook's own copy: its style sheet, as the service writes it (DocxCellSelectionTest.RunCopiedParagraphsForWord)", () => {
    const place = 'margin-top:0pt;margin-bottom:0pt;margin-left:0pt;margin-right:0pt;line-height:100%;', plain = 'font-weight:normal;font-style:normal;text-decoration:none;'
    const copy = `<html><head><style><!--
p.MsoNormal, li.MsoNormal {${place}font-size:10pt;${plain}color:windowtext;}
h1 {margin-top:12pt;${place}font-size:14pt;${plain}color:#C00000;mso-outline-level:1;}
p.fdv-style-3, li.fdv-style-3 {mso-style-name:"Mine \\00221\\0022";${place}font-family:"Arial";mso-bidi-font-family:"David";font-size:14pt;mso-bidi-font-size:17pt;font-weight:bold;mso-bidi-font-weight:normal;font-style:normal;text-decoration:none;color:#C00000;}
p.fdv-style-4, li.fdv-style-4 {mso-style-name:"Right";${place}font-family:"David";mso-ascii-font-family:"Arial";mso-hansi-font-family:"Arial";font-size:17pt;mso-ansi-font-size:14pt;${plain}color:windowtext;direction:rtl;}
--></style></head><body><!--StartFragment--><h1 dir="ltr">head</h1><p class="fdv-style-3" dir="ltr">a</p><p class="fdv-style-3" dir="ltr">b<span style="font-weight:normal;">c</span></p><p class="fdv-style-4" dir="rtl">d</p><p class="MsoNormal" dir="ltr" style="margin-left:36pt;">e</p><!--EndFragment--></body></html>`
    const sent = pastedParagraphs(parse(copy), 'keepSource')
    expect(sent.map((paragraph) => paragraph.styleId)).toEqual(['Heading1', 'Mine "1"', 'Mine "1"', 'Right', 'Normal'])
    expect(sent.map((paragraph) => paragraph.style)).toEqual([undefined,
      { name: 'Mine "1"', gallery: true, bold: true, color: 'C00000', fontName: 'Arial', bidiFontName: 'David', sizeHalfPoints: 28, bidiSizeHalfPoints: 34 }, undefined,
      { name: 'Right', gallery: true, fontName: 'Arial', bidiFontName: 'David', sizeHalfPoints: 28, bidiSizeHalfPoints: 34 }, undefined])
    // the style's letters are the style's: the text has only its own
    expect(sent[1]!.runs).toEqual([{ text: 'a', clearFormat: true }])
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

  // Word's answers (scripts/word-font-nested-probe.ps1 of FastDocView, run); what it says is Times New Roman 12, its default, is undefined here: the destination's
  const TWO = 'font-family:Verdana;mso-bidi-font-family:Tahoma;font-size:14pt;mso-bidi-font-size:17pt;font-weight:bold;mso-bidi-font-weight:normal;font-style:italic;mso-bidi-font-style:normal'
  const ONCE = 'font-family:Georgia;font-size:20pt;font-weight:bold;font-style:italic'
  const BIDI = 'mso-bidi-font-family:Georgia;mso-bidi-font-size:20pt;mso-bidi-font-weight:bold;mso-bidi-font-style:italic'
  const LATIN = 'mso-ascii-font-family:Georgia;mso-hansi-font-family:Georgia;mso-ansi-font-size:20pt;mso-ansi-font-weight:bold;mso-ansi-font-style:italic'
  for (const [name, html, fonts, sizes, bold] of [
    ['two sets', `<span style="${TWO}">ab</span>`, 'Verdana / Tahoma', '14 / 17', 'on / off'],
    ['said once inside two sets', `<span style="${TWO}"><span style="${ONCE}">ab</span></span>`, 'Georgia / Tahoma', '20 / 20', 'on / on'],
    ['the right-to-left ones inside two sets', `<span style="${TWO}"><span style="${BIDI}">ab</span></span>`, 'Verdana / Georgia', '14 / 20', 'on / on'],
    ['the Latin ones inside two sets', `<span style="${TWO}"><span style="${LATIN}">ab</span></span>`, 'Georgia / Tahoma', '20 / 17', 'on / off'],
    ['<b><i> inside two sets', `<span style="${TWO}"><b><i>ab</i></b></span>`, 'Verdana / Tahoma', '14 / 17', 'on / on'],
    ['normal inside two sets', `<span style="${TWO}"><span style="font-weight:normal;font-style:normal">ab</span></span>`, 'Verdana / Tahoma', '14 / 17', 'none / none'],
    ['the Latin ones alone', `<span style="${LATIN}">ab</span>`, 'Georgia / none', '20 / none', 'on / none'],
    ['the right-to-left ones alone', `<span style="${BIDI}">ab</span>`, 'none / Georgia', 'none / 20', 'none / on'],
    ['<b><i> with the right-to-left ones normal', "<b style='mso-bidi-font-weight:normal'><i style='mso-bidi-font-style:normal'>ab</i></b>", 'none / none', 'none / none', 'on / off'],
    ['a class', '<span class=Two>ab</span>', 'Verdana / Tahoma', '14 / 17', 'on / off'],
    ['a class, its own once', `<span class=Two style="${ONCE}">ab</span>`, 'Georgia / Tahoma', '20 / 20', 'on / on'],
    ['a font tag', "<font face=Verdana><span style='mso-bidi-font-family:Tahoma'>ab</span></font>", 'Verdana / Tahoma', 'none / none', 'none / none'],
    ['a name too long for Word, then one that is not', "<span style=\"font-family:'A Font Name That Is Far Too Long For Word To Take',system-ui,Tahoma,serif\">ab</span>", 'Tahoma / Tahoma', 'none / none', 'none / none'],
    ['no font but too long a one', "<span style=\"font-family:'A Font Name That Is Far Too Long For Word To Take'\">ab</span>", 'none / none', 'none / none', 'none / none'],
  ] as const) it(`keeps both sets of letters: ${name}`, () => {
    const paragraphs = parse(`<style>span.Two{mso-style-name:Two;${TWO}}</style><p>${html}</p>`)
    const run = pastedParagraphs(paragraphs, 'keepSource')[0]!.runs[0]!
    const pair = (latin: unknown, bidi: unknown) => [latin, run.setsApart ? bidi : latin].map((one) => one === undefined ? 'none' : one === true ? 'on' : one === false ? 'off' : `${one}`).join(' / ')
    expect([pair(run.fontName, run.bidiFontName), pair(run.fontSizeHalfPoints && run.fontSizeHalfPoints / 2, run.bidiFontSizeHalfPoints && run.bidiFontSizeHalfPoints / 2), pair(run.bold, run.bidiBold), pair(run.italic, run.bidiItalic)])
      .toEqual([fonts, sizes, bold, bold])
    const merged = pastedParagraphs(paragraphs, 'merge')[0]!.runs[0]!
    const isOn = (text: string) => text === 'on' || undefined, [latin, bidi] = bold.split(' / ').map((one) => isOn(one!))
    expect([merged.bold, merged.setsApart ? merged.bidiBold : merged.bold, merged.italic, merged.setsApart ? merged.bidiItalic : merged.italic]).toEqual([latin, bidi, latin, bidi])
    expect([merged.fontName, merged.bidiFontName, merged.fontSizeHalfPoints, merged.bidiFontSizeHalfPoints, merged.clearFormat]).toEqual([undefined, undefined, undefined, undefined, undefined])
  })

  it('sends bold off where the style may bring it', () => {
    const runs = (html: string) => pastedParagraphs(parse(html), 'keepSource')[0]!.runs
    expect(runs('<h1>a<span style="font-weight:normal">b</span></h1>')).toEqual([{ text: 'a', clearFormat: true, bold: true }, { text: 'b', clearFormat: true, bold: false }])
    expect(runs('<p style="font-weight:400">a</p>')).toEqual([{ text: 'a', clearFormat: true }])
    expect(runs('<style>p.x{mso-style-name:Mine;font-weight:bold;mso-bidi-font-weight:normal}</style><p class=x>a<span style="font-weight:normal">b</span></p>'))
      .toEqual([{ text: 'a', clearFormat: true }, { text: 'b', clearFormat: true, bold: false, setsApart: true }])
  })

  it('sends the automatic colour where the style has another (Word, run)', () => {
    const colours = (html: string) => pastedParagraphs(parse(html), 'keepSource')[0]!.runs.map((run) => run.color)
    const sheet = '<style>p.x{mso-style-name:Mine;color:red} p.y{mso-style-name:Plain;font-size:20pt}</style>'
    expect(colours(`${sheet}<p class=x>a<span style="color:windowtext">b</span></p>`)).toEqual([undefined, 'auto'])
    expect(colours(`${sheet}<p class=y>a<span style="color:windowtext">b</span></p>`)).toEqual([undefined])
    expect(colours('<p>a<span style="color:windowtext">b</span></p>')).toEqual([undefined])
    expect(colours('<h1>a<span style="color:windowtext">b<span style="color:#00F">c</span></span></h1>')).toEqual([undefined, 'auto', '0000FF'])
  })

  it('reads CSS colours', () => {
    expect(cssColorToHex('rgb(192, 0, 0)')).toBe('C00000')
    expect(cssColorToHex('#f00')).toBe('FF0000')
    expect(cssColorToHex('rgba(0, 0, 0, 0)')).toBeNull()
  })
})

describe('pasteTableOf', () => {
  const tableIn = (document: Document) => { const blocks = htmlToPasteBlocks(document); return blocks && blocks !== 'tooBig' ? pasteTableOf(document, blocks) : null }
  const read = (html: string) => tableIn(new DOMParser().parseFromString(html, 'text/html'))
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
    ['a cell to the end of its thead, tbody or tfoot (rowspan 0), one of more rows on past it', '<table><thead><tr><th rowspan=0>h</th><th>i</th></tr><tr><th>j</th></tr></thead><tbody><tr><td rowspan=9>a</td><td>b</td></tr><tr><td>c</td></tr></tbody><tfoot><tr><td>f</td><td>g</td></tr></tfoot></table>', 'h|i/^|j/a|b/^|c/^|f|g'],
    ['a header cell merged down into the body', '<table><thead><tr><th rowspan=2>H1</th><th>H2</th><th>H3</th></tr></thead><tbody><tr><td>b2</td><td>b3</td></tr><tr><td>c1</td><td>c2</td><td>c3</td></tr></tbody></table>', 'H1|H2|H3/^|b2|b3/c1|c2|c3'],
  ] as const) it(name, () => { expect(tableOf(html)).toBe(wanted) })

  it('widths no table has are cut to the widest one, or are none', () => {
    const cell = read('<table cellpadding="1.5"><tr height="999999999999"><td width="1000000000000">a</td><td width="0">b</td><td width="1.5">c</td></tr></table>')!.table
    expect(cell.rows[0]!.cells.map(({ properties }) => /<w:tcW w:w="(\d+)"/.exec(properties ?? '')?.[1])).toEqual(['31680', undefined, undefined])
    expect(cell.rows[0]!.properties).toContain('<w:trHeight w:val="31680"/>')
    expect(cell.properties).toMatch(/<w:left w:w="23"/)
    const grid = (value: string) => read(`<table data-word-properties="" data-word-grid="${value}"><tr><td>a</td><td>b</td></tr></table>`)!.table.widths
    expect([grid('500 1000'), grid('500 1000000000000'), grid('500.5 1000'), grid('500 -5'), grid('0 500'), grid('5e2 500'), grid('500')]).toEqual([[500, 1000], [500, 31680], ...Array(5).fill(undefined)])
  })

  it('tables in one another past what is written: the text of the inner ones', () => {
    const deep = (depth: number): string => depth ? `<table><tr><td>t${depth}${deep(depth - 1)}</td><td>u${depth}</td></tr></table>` : ''
    const read40 = short(read(deep(40))!.table)
    expect(read40.match(/\{/g)).toHaveLength(31)
    for (let i = 1; i <= 40; i++) for (const text of [`t${i}`, `u${i}`]) expect(read40).toMatch(new RegExp(`${text}(?!\\d)`))
  })

  it('many rows', () => {
    const document = new DOMParser().parseFromString('<table><tbody><tr><td>a</td></tr></tbody></table>', 'text/html'), body = document.querySelector('tbody')!
    const rows = Array.from({ length: 99_999 }, () => ({ parentElement: body, cells: [], hasAttribute: () => false, getAttribute: () => null, tagName: 'TR' }))
    Object.defineProperty(document.querySelector('table')!, 'rows', { value: [...rows, document.querySelector('tr')!] })
    expect(read('')).toBeNull()
    expect(tableIn(document)!.table.rows).toHaveLength(100_000)
  })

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

describe('htmlToPasteBlocks', () => {
  const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html')
  const read = (html: string) => { const blocks = htmlToPasteBlocks(parse(html)); if (blocks === 'tooBig') throw new Error('too big'); return blocks }
  const short = (html: string) => read(html)?.map((one) => 'rows' in one ? `{${one.rows.map((row) => row.cells.map((cell) => cell.content.map((part) => 'rows' in part ? '{}' : part.runs.map((run) => run.text).join('')).join()).join('|')).join('/')}}` : one.runs.map((run) => run.text).join('')).join(' ')
  const T = '<table><tr><td>a</td><td>b</td></tr></table>'
  for (const [name, html, wanted] of [
    ['a table', T, '{a|b}'],
    ['between paragraphs', `<p>s</p>${T}<p>e</p>`, 's {a|b} e'],
    ['an empty paragraph between two', `${T}<p></p>${T}`, '{a|b}  {a|b}'],
    ['text around it with no paragraph of its own', `<div>s${T}e</div>`, 's {a|b} e'],
    ['its caption is a paragraph before it', '<table><caption>c</caption><tr><td>a</td></tr></table>', 'c {a}'],
    ['the paragraph Word ends its copy with is nothing', `${T}<p class=MsoNormal><o:p>&nbsp;</o:p></p>`, '{a|b}'],
    ['no table', '<p>s</p>', undefined],
    ['a table without a cell', '<p>s</p><table></table>', undefined],
  ] as const) it(name, () => { expect(short(html)).toBe(wanted) })

  /** What is sent of the first table: its w:tblPr, its columns, and each row's w:trPr and cells' w:tcPr. */
  const looks = (html: string, option: 'keepSource' | 'merge' = 'keepSource') => {
    const { table } = pastedBlocks(read(html)!, option).find((one) => 'table' in one) as { table: FastDocViewPastedTable }
    const lookOf = ({ look }: { look?: number }) => look === undefined ? undefined : table.looks![look]
    return { table: table.properties, widths: table.widths, styles: table.styles, rows: table.rows.map(lookOf), cells: table.rows.flatMap((row) => row.cells.map(lookOf)) }
  }
  it('our own copy: as the file has it', () => {
    const html = `<table style="border:solid red 1pt" data-word-properties='<w:tblPr><w:tblStyle w:val="Mine"/></w:tblPr>' data-word-grid="1000 2000" data-word-styles='<w:style w:type="table" w:styleId="A"/><w:style w:type="table" w:styleId="B"/>'><tr data-word-properties="<w:trPr><w:cantSplit/></w:trPr>"><td style="background:red" data-word-properties="<w:tcPr><w:noWrap/></w:tcPr>">a</td><td>b</td></tr></table>`
    expect(looks(html)).toEqual({ table: '<w:tblPr><w:tblStyle w:val="Mine"/></w:tblPr>', widths: [1000, 2000], styles: ['<w:style w:type="table" w:styleId="A"/>', '<w:style w:type="table" w:styleId="B"/>'], rows: ['<w:trPr><w:cantSplit/></w:trPr>'], cells: ['<w:tcPr><w:noWrap/></w:tcPr>', undefined] })
    expect(looks(html, 'merge')).toEqual({ table: undefined, widths: undefined, styles: undefined, rows: [undefined], cells: [undefined, undefined] })
  })
  it('a style goes once', () => {
    const one = `<table data-word-properties="<w:tblPr></w:tblPr>" data-word-styles='<w:style w:styleId="A"/>'><tr><td>a</td></tr></table>`
    expect(pastedBlocks(read(`${one}<p>m</p>${one}`)!, 'keepSource').map((block) => 'table' in block ? (block.table as { styles?: string[] }).styles?.length ?? 0 : '-')).toEqual([1, '-', 0])
  })
  it('of Word: its style by its name, the direction, widths, heights, borders, what differs from the table\'s margins', () => {
    const got = looks(`<html><head><style>table.MsoTable15Grid4Accent1 {mso-style-name:"Grid Table 4 - Accent 1"; mso-style-priority:49;}</style></head><body><div align=center><table class=MsoTable15Grid4Accent1 dir=rtl border=1 cellspacing=0 cellpadding=0 style='border-collapse:collapse;border:none;mso-border-alt:solid #45B0E1 .5pt;mso-yfti-tbllook:1184;mso-padding-alt:0in 5.4pt 0in 5.4pt'>
      <thead><tr style='mso-yfti-irow:-1'><td width=80 valign=top style='width:60.0pt;border:solid #156082 1.0pt;border-right:none;mso-border-top-alt:solid #156082 .5pt;mso-border-left-alt:solid #156082 .5pt;mso-border-bottom-alt:solid #156082 .5pt;background:#156082;padding:0in 5.4pt 0in 5.4pt'>1</td></tr></thead>
      <tr style='page-break-inside:avoid;height:56.7pt;mso-height-rule:exactly'><td style='width:60.0pt;border:none;border-bottom:double red 4.5pt;padding:6.0pt 5.4pt 0in 5.4pt' valign=bottom>2</td></tr></table></div></body></html>`)
    expect(got.table).toBe('<w:tblPr><w:tblStyle w:val="Grid Table 4 - Accent 1"/><w:bidiVisual/><w:jc w:val="center"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="04A0"/></w:tblPr>')
    expect(got.widths).toEqual([1200])
    expect(got.rows).toEqual(['<w:trPr><w:tblHeader/></w:trPr>', '<w:trPr><w:cantSplit/><w:trHeight w:val="1134" w:hRule="exact"/></w:trPr>'])
    expect(got.cells[0]).toBe('<w:tcPr><w:tcW w:w="1200" w:type="dxa"/><w:tcBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="156082"/><w:left w:val="single" w:sz="4" w:space="0" w:color="156082"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="156082"/></w:tcBorders><w:shd w:val="clear" w:color="auto" w:fill="156082"/></w:tcPr>')
    expect(got.cells[1]).toBe('<w:tcPr><w:tcW w:w="1200" w:type="dxa"/><w:tcBorders><w:bottom w:val="double" w:sz="36" w:space="0" w:color="FF0000"/></w:tcBorders><w:tcMar><w:top w:w="120" w:type="dxa"/></w:tcMar><w:vAlign w:val="bottom"/></w:tcPr>')
  })
  it('of a web page or a spreadsheet: its attributes, its classes, plain CSS', () => {
    const got = looks('<style>.xl65 {border:.5pt solid windowtext; background:#FFFF00; white-space:nowrap}</style><table border=1 align=right cellpadding=4><tr height=20><td class=xl65 width=64>a</td><td width=100 style="border:2px dashed rgb(1, 2, 3); vertical-align:middle" bgcolor="#00FF00">b</td></tr></table>')
    expect(got.table).toContain('<w:jc w:val="right"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/>')
    expect(got.widths).toEqual([960, 1500])
    expect(got.rows).toEqual(['<w:trPr><w:trHeight w:val="300"/></w:trPr>'])
    expect(got.cells[0]).toContain('<w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/>')
    expect(got.cells[0]).toContain('<w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/><w:noWrap/>')
    expect(got.cells[1]).toContain('<w:top w:val="dashed" w:sz="12" w:space="0" w:color="010203"/>')
    expect(got.cells[1]).toContain('w:fill="00FF00"')
    expect(got.cells[1]).toContain('<w:vAlign w:val="center"/>')
  })
  it('each look goes once', () => {
    const { table } = pastedBlocks(read(('<table>' + '<tr height=20><td width=10>a</td><td width=20>b</td><td width=10>c</td></tr>'.repeat(3) + '</table>'))!, 'keepSource')[0] as { table: FastDocViewPastedTable }
    expect(table.looks).toHaveLength(3)
    expect(table.rows.map((row) => [row.look, ...row.cells.map((cell) => cell.look)])).toEqual(Array(3).fill([0, 1, 2, 1]))
  })
  it('the same cell in rows of another look: its text is that row\'s', () => {
    const { table } = pastedBlocks(read(('<table><tr style="color:red"><td width=10>a</td></tr><tr><td width=10>b</td></tr></table>'))!, 'keepSource')[0] as { table: FastDocViewPastedTable }
    expect(table.rows.map((row) => row.cells[0]!.content.map((one) => 'paragraph' in one && one.paragraph.runs[0]!.color))).toEqual([['FF0000'], [undefined]])
  })
  it('no borders: none; a name is text', () => {
    expect(looks('<table><tr><td>a</td></tr></table>')).toEqual({ table: '<w:tblPr></w:tblPr>', widths: undefined, styles: undefined, rows: [undefined], cells: [undefined] })
    expect(looks(`<style>table.x {mso-style-name:"A&<\\0022>"}</style><table class=x><tr><td>a</td></tr></table>`).table).toBe('<w:tblPr><w:tblStyle w:val="A&amp;&lt;&quot;>"/></w:tblPr>')
  })
})
