// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { cssColorToHex, htmlToPasteBlocks, htmlToPasteParagraphs, pastedBlocks, pastedParagraphs, pastedTable, pasteParagraphLines, pasteTableOf, type PasteTable } from './fastDocViewPasteHtml'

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

describe('htmlToPasteBlocks', () => {
  const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html')
  const short = (html: string) => htmlToPasteBlocks(parse(html))?.map((one) => 'rows' in one ? `{${one.rows.map((row) => row.cells.map((cell) => cell.content.map((part) => 'rows' in part ? '{}' : part.runs.map((run) => run.text).join('')).join()).join('|')).join('/')}}` : one.runs.map((run) => run.text).join('')).join(' ')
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
    const { table } = pastedBlocks(htmlToPasteBlocks(parse(html))!, option).find((one) => 'table' in one) as { table: { properties?: string; widths?: number[]; styles?: string[]; rows: { properties?: string; cells: { properties?: string }[] }[] } }
    return { table: table.properties, widths: table.widths, styles: table.styles, rows: table.rows.map((row) => row.properties), cells: table.rows.flatMap((row) => row.cells.map((cell) => cell.properties)) }
  }
  it('our own copy: as the file has it', () => {
    const html = `<table style="border:solid red 1pt" data-word-properties='<w:tblPr><w:tblStyle w:val="Mine"/></w:tblPr>' data-word-grid="1000 2000" data-word-styles='<w:style w:type="table" w:styleId="A"/><w:style w:type="table" w:styleId="B"/>'><tr data-word-properties="<w:trPr><w:cantSplit/></w:trPr>"><td style="background:red" data-word-properties="<w:tcPr><w:noWrap/></w:tcPr>">a</td><td>b</td></tr></table>`
    expect(looks(html)).toEqual({ table: '<w:tblPr><w:tblStyle w:val="Mine"/></w:tblPr>', widths: [1000, 2000], styles: ['<w:style w:type="table" w:styleId="A"/>', '<w:style w:type="table" w:styleId="B"/>'], rows: ['<w:trPr><w:cantSplit/></w:trPr>'], cells: ['<w:tcPr><w:noWrap/></w:tcPr>', undefined] })
    expect(looks(html, 'merge')).toEqual({ table: undefined, widths: undefined, styles: undefined, rows: [undefined], cells: [undefined, undefined] })
  })
  it('a style goes once', () => {
    const one = `<table data-word-properties="<w:tblPr></w:tblPr>" data-word-styles='<w:style w:styleId="A"/>'><tr><td>a</td></tr></table>`
    expect(pastedBlocks(htmlToPasteBlocks(parse(`${one}<p>m</p>${one}`))!, 'keepSource').map((block) => 'table' in block ? (block.table as { styles?: string[] }).styles?.length ?? 0 : '-')).toEqual([1, '-', 0])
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
  it('no borders: none; a name is text', () => {
    expect(looks('<table><tr><td>a</td></tr></table>')).toEqual({ table: '<w:tblPr></w:tblPr>', widths: undefined, styles: undefined, rows: [undefined], cells: [undefined] })
    expect(looks(`<style>table.x {mso-style-name:"A&<\\0022>"}</style><table class=x><tr><td>a</td></tr></table>`).table).toBe('<w:tblPr><w:tblStyle w:val="A&amp;&lt;&quot;>"/></w:tblPr>')
  })
})
