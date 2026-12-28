/**
 * `--format-drawing` scenario of the hosted rig: what the page draws of a character format by itself (fastDocViewFormatDrawing.ts), held
 * against what the service draws after the same edit: random formats on random letters of paragraphs of every kind of run. Equal, or the page says it does not know.
 * Paragraph formats (alignment, indent: fastDocViewParagraphDrawing.ts) the same way, on paragraphs of every kind of indent, border and list.
 * Then the editor's own keys, over one paragraph and several: drawn at the key, while the service has not answered, its rows not written again when it has.
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'

const PARAGRAPHS = 60, KEY_ROUNDS = 120, EDITS = Number(process.env.FORMAT_DRAWING_EDITS || 700)
/** The random numbers' start: another one, another document and other formats (FORMAT_DRAWING_SEED). */
const SEED = Number(process.env.FORMAT_DRAWING_SEED || 11)
/** The widths (px) two drawings are measured at (a list's indent takes 48 of them: no narrower, there would be no room for a letter). */
const WIDTHS = [62, 75, 110, 160, 230, 330, 700]
/** The same numbers in every run. */
function makeRandom(state) { return (n) => { state = (Math.imul(state ^ state >>> 15, 0x2c1b3c6d) + 0x9e3779b9) >>> 0; return Math.floor(state / 2 ** 32 * n) } }

const LOOKS = ['', '', '', '<w:b/><w:bCs/>', '<w:b/>', '<w:bCs/>', '<w:i/><w:iCs/>', '<w:iCs/>', '<w:u w:val="single"/>', '<w:strike/>', '<w:u w:val="double"/>', '<w:dstrike/>',
  '<w:vertAlign w:val="superscript"/>', '<w:sz w:val="40"/><w:szCs w:val="40"/><w:vertAlign w:val="superscript"/>', '<w:rFonts w:ascii="David" w:hAnsi="David" w:cs="David"/>', '<w:color w:val="C00000"/>', '<w:highlight w:val="yellow"/>', '<w:b w:val="0"/><w:bCs w:val="0"/>', '<w:sz w:val="40"/><w:szCs w:val="40"/>', '<w:rtl/>', '<w:rtl/><w:bCs/>', '<w:rStyle w:val="Strong"/>']
const WORDS = ['שלום', 'ספר ', 'word ', 'two words', ' ', 'מן הספר', '12', ' - ', 'א', '(סוף) ']

function writeDocument(file, random) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const main = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const run = () => `<w:r><w:rPr>${LOOKS[random(LOOKS.length)]}</w:rPr><w:t xml:space="preserve">${WORDS[random(WORDS.length)]}</w:t></w:r>`
  const properties = ['', '<w:bidi/>', '<w:bidi/>', '<w:pStyle w:val="Heading1"/><w:bidi/>', '<w:pStyle w:val="Slanted"/>', '<w:bidi/><w:rPr><w:b/><w:bCs/></w:rPr>', '<w:spacing w:line="360" w:lineRule="auto"/><w:bidi/>', '<w:spacing w:line="400" w:lineRule="exact"/>', '<w:spacing w:line="400" w:lineRule="atLeast"/>',
    '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:bidi/>',
    '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr><w:rPr><w:u w:val="single"/></w:rPr>', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr><w:rPr><w:sz w:val="40"/><w:szCs w:val="40"/><w:vertAlign w:val="superscript"/></w:rPr>']
  const paragraph = (i) => {
    const runs = Array.from({ length: 1 + random(7) }, run)
    if (i % 12 === 7) runs.splice(1, 0, '<w:r><w:tab/></w:r>')
    if (i % 12 === 9) runs.splice(1, 0, `<w:r><w:br/></w:r>`)
    if (i % 12 === 5) runs.splice(1, 0, `<w:hyperlink w:anchor="place">${run()}${run()}</w:hyperlink>`)
    return `<w:p><w:pPr>${properties[random(properties.length)]}</w:pPr><w:r><w:t xml:space="preserve">שורה ${i} </w:t></w:r>${runs.join('')}</w:p>`
  }
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const style = (id, name, kind, inside) => `<w:style w:type="${kind}" w:styleId="${id}"><w:name w:val="${name}"/>${inside}</w:style>`
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${type}.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${type}.numbering+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${rel}/numbering" Target="numbering.xml"/></Relationships>`,
    'word/numbering.xml': `${head}<w:numbering xmlns:w="${main}"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`,
    'word/styles.xml': `${head}<w:styles xmlns:w="${main}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${style('Heading1', 'heading 1', 'paragraph', '<w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>')}${style('Slanted', 'Slanted', 'paragraph', '<w:basedOn w:val="Normal"/><w:rPr><w:i/><w:iCs/></w:rPr>')}${style('Strong', 'Strong', 'character', '<w:rPr><w:b/><w:bCs/></w:rPr>')}</w:styles>`,
    'word/document.xml': `${head}<w:document xmlns:w="${main}"><w:body>${Array.from({ length: PARAGRAPHS }, (_, i) => paragraph(i)).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
}

const FORMAT_PARAGRAPHS = 80
const PARAGRAPH_KEYS = [['Control+e'], ['Control+r'], ['Control+l'], ['Control+j'], ['Control+m'], ['Control+Shift+m']]
/** Paragraphs of every kind the paragraph formats meet: indents of odd twips too, tab stops, borders, lists, spacing by the style, breaks, a table. */
function writeParagraphDocument(file, random) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', main = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const one = (...all) => all[random(all.length)]
  const indent = () => one('', '', '', '<w:ind w:left="720"/>', '<w:ind w:left="357"/>', '<w:ind w:left="1000" w:right="300"/>', '<w:ind w:left="567" w:hanging="283"/>', '<w:ind w:firstLine="720"/>', '<w:ind w:firstLine="333"/>', '<w:ind w:left="400" w:firstLine="200"/>', '<w:ind w:left="-200"/>', '<w:ind w:hanging="360"/>')
  const paragraph = (i) => {
    // (the schema's order: pStyle, keepNext, numPr, pBdr, tabs, bidi, spacing, ind, contextualSpacing, jc)
    const list = random(9) === 0 ? `<w:numPr><w:ilvl w:val="${random(2)}"/><w:numId w:val="1"/></w:numPr>` : ''
    const border = random(9) === 0 ? '<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="auto"/></w:pBdr>' : ''
    const properties = one('', '', '<w:pStyle w:val="Indented"/>', '<w:pStyle w:val="Heading1"/>') + one('', '', '<w:keepNext/>') + list + border
      + one('', '', '', '<w:tabs><w:tab w:val="left" w:pos="1000"/><w:tab w:val="decimal" w:pos="3001"/></w:tabs>') + one('<w:bidi/>', '<w:bidi/>', '')
      + one('', '', '<w:spacing w:before="120" w:after="160"/>', '<w:spacing w:before="100" w:beforeAutospacing="1" w:after="100" w:afterAutospacing="1"/>') + indent() + one('', '', '<w:contextualSpacing/>')
      + one('', '', '<w:jc w:val="center"/>', '<w:jc w:val="both"/>', '<w:jc w:val="right"/>')
    const inside = one('<w:r><w:t>מן הספר</w:t></w:r>', '<w:r><w:t>words</w:t></w:r>', '<w:r><w:rPr><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr><w:t>גדול</w:t></w:r>', '<w:r><w:tab/><w:t>סוף</w:t></w:r>', '<w:r><w:t>שורה</w:t><w:br/><w:t>שנייה</w:t></w:r>', '')
    const table = random(16) === 0 ? '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>תא</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' : ''
    return `${table}<w:p><w:pPr>${properties}</w:pPr>${random(12) ? `<w:r><w:t xml:space="preserve">שורה ${i} </w:t></w:r>${inside}` : ''}</w:p>`
  }
  const level = (i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%${i + 1}."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`
  const override = (part, kind) => `<Override PartName="/word/${part}.xml" ContentType="${type}.${kind}+xml"/>`, link = (id, kind) => `<Relationship Id="rId${id}" Type="${rel}/${kind}" Target="${kind}.xml"/>`
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${override('document', 'document.main')}${override('styles', 'styles')}${override('numbering', 'numbering')}</Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${link(1, 'styles')}${link(2, 'numbering')}</Relationships>`,
    'word/styles.xml': `${head}<w:styles xmlns:w="${main}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:bCs/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Indented"><w:name w:val="Indented"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="425" w:firstLine="100"/><w:jc w:val="center"/></w:pPr></w:style></w:styles>`,
    'word/numbering.xml': `${head}<w:numbering xmlns:w="${main}"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>${Array.from({ length: 9 }, (_, i) => level(i)).join('')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    'word/document.xml': `${head}<w:document xmlns:w="${main}"><w:body>${Array.from({ length: FORMAT_PARAGRAPHS }, (_, i) => paragraph(i)).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
}

export async function runFormatDrawing({ page, check, waitFor, root, log }) {
  const file = path.join(root, 'format-drawing.docx'), random = makeRandom(SEED)
  writeDocument(file, random)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await check('format drawing: a document of every kind of run open for editing', async () => {
    await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, file)
    await waitFor('the index', () => page.evaluate(() => window.__fastDocViewTest?.state()?.isIndexComplete === true), 60_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    // two drawings called the same are laid out in a row's own look: as high, each letter at its place, at every width, a line's end among spaces too
    await page.evaluate((widths) => {
      window.__rigShownDifferently = (mine, theirs, at = widths) => {
        const row = [...document.querySelectorAll('[data-fast-doc-view-text-root]')].find((one) => one.offsetParent), holder = row.cloneNode(false)
        holder.style.cssText += ';position:absolute;visibility:hidden;inset:0 auto auto 0'
        holder.removeAttribute('data-fast-doc-view-text-root')
        row.parentElement.append(holder)
        // (neighbours of one look as one element, as the page writes them: where a file cuts its runs, Chromium rounds each one's width, by a 64th of a pixel)
        const join = (element) => {
          for (let one = element.firstChild; one; one = one.nextSibling) {
            while (['SPAN', 'A'].includes(one.nodeName) && one.nextSibling?.nodeName === one.nodeName && one.cloneNode(false).outerHTML === one.nextSibling.cloneNode(false).outerHTML) { one.append(...one.nextSibling.childNodes); one.nextSibling.remove() }
            if (one.nodeType === Node.ELEMENT_NODE) join(one)
          }
          element.normalize()
        }
        const look = (html, isJoined) => {
          holder.innerHTML = html
          if (isJoined) join(holder)
          const texts = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT), range = document.createRange(), places = []
          for (let node = texts.nextNode(); node; node = texts.nextNode()) for (let i = 0; i < node.length; i++) if (node.data[i].trim()) {
            range.setStart(node, i); range.setEnd(node, i + 1)
            const { left, top } = range.getBoundingClientRect(), from = holder.getBoundingClientRect()
            places.push([Math.round(left - from.left), Math.round(top - from.top)])
          }
          return { height: holder.firstElementChild.getBoundingClientRect().height, places }
        }
        try {
          for (const width of at) {
            holder.style.width = `${width}px`
            const a = look(mine, true), b = look(theirs, true)
            const letter = a.places.findIndex(([x, y], i) => Math.abs(x - (b.places[i]?.[0] ?? 1e9)) > 1 || Math.abs(y - (b.places[i]?.[1] ?? 1e9)) > 1)
            if (Math.abs(a.height - b.height) > 0.5 || letter >= 0 || a.places.length !== b.places.length) return { width, mine: a.height, theirs: b.height, letter, at: [a.places[letter], b.places[letter]] }
            const cut = look(theirs, false)
            if (Math.abs(cut.height - b.height) > 0.5) {
              // only that rounding: the cut runs' height is between those of the joined ones half a pixel narrower and wider
              const near = [-0.5, 0.5].map((more) => { holder.style.width = `${width + more}px`; return look(theirs, true).height })
              if (cut.height < Math.min(...near) - 0.5 || cut.height > Math.max(...near) + 0.5) return { width, cut: cut.height, joined: b.height, near }
              ;(window.__rigCut ??= {})[width] = (window.__rigCut[width] ?? 0) + 1
            }
          }
          return null
        } finally { holder.remove() }
      }
    }, WIDTHS)
  })
  await check('format drawing: two drawings are called the same only where no width shows a difference', async () => {
    const LINE = 'line-height:1.1499;', letters = (text, big, line = LINE) => `<span style="${line}${big ? 'font-size:20pt;' : ''}">${text}</span>`
    const paragraph = (inside) => `<p dir="ltr" style="line-height:0;font-size:11pt;font-family:'Arial';">${inside}</p>`
    // [the name, spaces with the letters' line, spaces without, whether it shows]
    const cases = [
      ['spaces that begin a run', letters('small words here', false) + letters(' big', true), letters('small words here', false) + letters(' ', true, '') + letters('big', true), true],
      ['spaces between letters of a run', letters('small ', false) + letters('big one', true), letters('small ', false) + letters('big', true) + letters(' ', true, '') + letters('one', true), false],
      ['long spaces between letters', letters('small ', false) + letters(`big${' '.repeat(40)}one`, true), letters('small ', false) + letters('big', true) + letters(' '.repeat(40), true, '') + letters('one', true), false],
      ['spaces after a break', letters('small ', false) + letters('big<br>  one', true), letters('small ', false) + letters('big<br>', true) + letters('  ', true, '') + letters('one', true), true],
      ['spaces that end the paragraph', letters('small ', false) + letters(`big${' '.repeat(40)}`, true), letters('small ', false) + letters('big', true) + letters(' '.repeat(40), true, ''), false],
      ['spaces that end the paragraph after spaces', letters('small', false) + letters('  ', true), letters('small', false) + letters('  ', true, ''), true],
    ]
    const told = await page.evaluate((all) => all.map(([name, one, other, shows]) => {
      const widths = Array.from({ length: 260 }, (_, i) => 20 + i), hook = window.__fastDocViewTest
      const differs = window.__rigShownDifferently(one, other, widths)
      return { name, shows, differs, isSame: hook.isSameDrawing(one, other) }
    }), cases.map(([name, one, other, shows]) => [name, paragraph(one), paragraph(other), shows]))
    for (const one of told) log(`SAME ${JSON.stringify(one)}`)
    const wrong = told.filter(({ shows, differs, isSame }) => shows !== !!differs || isSame === !!differs)
    if (wrong.length) throw new Error(JSON.stringify(wrong))
    return `${told.length} pairs at 260 widths each`
  })
  await check('format drawing: the page draws a character format as the service does, or leaves it to the service', async () => {
    const edits = Array.from({ length: EDITS }, () => ({
      block: random(PARAGRAPHS), at: random(1000), length: random(1000), isWhole: random(8) === 0,
      format: [{ bold: true }, { bold: false }, { italic: true }, { italic: false }, { underline: true }, { underline: false }, { strike: true }, { strike: false }, { vertAlign: 'superscript' }, { vertAlign: 'subscript' }, { vertAlign: 'baseline' }][random(11)],
    }))
    const told = await page.evaluate(async (all) => {
      const hook = window.__fastDocViewTest, wrong = [], left = {}, leftAt = []
      let drawn = 0, skipped = 0, measured = 0
      for (const { block, at, length, isWhole, format } of all) {
        const html = await hook.blockFromService(block)
        const body = new DOMParser().parseFromString(html, 'text/html').body
        // the text as the editor counts it: a break is a character, a list's label none
        body.querySelectorAll('.list-marker').forEach((one) => one.remove())
        body.querySelectorAll('br').forEach((one) => one.replaceWith('\n'))
        const text = body.textContent
        if (!text) { skipped++; continue }
        const from = isWhole ? 0 : at % text.length, to = isWhole ? text.length : from + 1 + length % (text.length - from)
        const mine = hook.drawRunFormat(html, from, to, format), name = JSON.stringify(format)
        const { error } = await hook.serviceEdit({ action: 'format', block, offset: from, endBlock: block, endOffset: to, ofSelection: true, ...format })
        if (error) { wrong.push({ name, error }); continue }
        if (mine === null) { left[name] = (left[name] ?? 0) + 1; if (leftAt.length < 400) leftAt.push({ name, from, to, html }); continue }
        drawn++
        const theirs = await hook.blockFromService(block)
        const same = hook.isSameDrawing(mine, theirs)
        if (!same) wrong.push({ name, from, to, html, mine, theirs })
        else if (mine !== theirs) {
          measured++
          const differs = window.__rigShownDifferently(mine, theirs)
          if (differs) wrong.push({ name: `${name} shown otherwise`, differs, from, to, html, mine, theirs })
        }
      }
      return { drawn, skipped, measured, cut: window.__rigCut, left, leftAt, wrong: wrong.length, kinds: wrong.reduce((sum, one) => ({ ...sum, [one.name]: (sum[one.name] ?? 0) + 1 }), {}), first: wrong.slice(0, 12) }
    }, edits)
    for (const one of told.first) log(`DIFFERS ${JSON.stringify(one, null, 1)}`)
    for (const one of told.leftAt) log(`LEFT ${JSON.stringify(one)}`)
    log(`CUT ${JSON.stringify(told.cut)} of ${told.measured}`)
    if (told.wrong) throw new Error(`${told.wrong} of ${told.drawn} drawn otherwise than the service: ${JSON.stringify(told.kinds)}`)
    if (told.drawn < EDITS / 3) throw new Error(`only ${told.drawn} of ${EDITS} drawn by the page`)
    return `${told.drawn} of ${EDITS} drawn by the page, all as the service draws them (${told.measured} in another HTML, measured at ${WIDTHS.length} widths); left to it: ${JSON.stringify(told.left)}`
  }, 240_000)
  await check('format drawing: a format by its key is drawn before the service answers, and its rows are not written again when it does', async () => {
    const keys = [['Control+b'], ['Control+i'], ['Control+u'], ['Control+Shift+Equal'], ...PARAGRAPH_KEYS]
    // the file was changed behind the page's back above: read again
    await page.evaluate(() => window.__fastDocViewTest.reloadAll())
    await waitFor('the edits taken in', async () => (await page.evaluate(() => window.__fastDocViewTest.state()))?.editorIdle !== false, 30_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('the first rows', () => page.evaluate(() => Array.from({ length: 11 }, (_, i) => document.querySelector(`[data-index="${i}"] [data-fast-doc-view-text-root]`)).every((root) => root?.textContent)), 30_000)
    // where the selection stands, counted in the rows' text (what Selection.toString gives goes by how it is drawn)
    await page.evaluate(() => {
      window.__rigSelection = () => {
        const place = (node, offset) => {
          const root = (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest('[data-fast-doc-view-text-root]')
          if (!root) return `none (${node?.nodeName})`
          const range = document.createRange()
          range.setStart(root, 0)
          range.setEnd(node, offset)
          // (a list's label is no text: the range may begin before it)
          const label = root.querySelector('.list-marker')
          return `${root.closest('[data-index]').dataset.index}:${range.toString().length - (label && range.intersectsNode(label) ? label.textContent.length : 0)}`
        }
        const selection = getSelection()
        return `${place(selection.anchorNode, selection.anchorOffset)} - ${place(selection.focusNode, selection.focusOffset)}`
      }
    })
    const wrong = []
    const left = {}
    let drawn = 0, unchanged = 0
    for (let round = 0; round < KEY_ROUNDS; round++) {
      const [key] = keys[random(keys.length)], first = random(8), last = first + (random(3) === 0 ? 1 + random(3) : 0)
      await page.evaluate(({ first, last, from, to }) => {
        const rootOf = (block) => document.querySelector(`[data-index="${block}"] [data-fast-doc-view-text-root]`)
        const place = (block, share, isEnd) => {
          const texts = document.createTreeWalker(rootOf(block), NodeFilter.SHOW_TEXT, (node) => node.parentElement.closest('.list-marker') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
          const length = rootOf(block).textContent.length - (rootOf(block).querySelector('.list-marker')?.textContent.length ?? 0)
          let left = isEnd ? Math.max(1, Math.round(share * length)) : Math.min(length - 1, Math.floor(share * length))
          for (let node = texts.nextNode(); node; node = texts.nextNode()) { if (left <= node.length) return [node, left]; left -= node.length }
        }
        const start = place(first, first === last ? from / 2 : from), end = place(last, first === last ? 0.5 + to / 2 : to, true)
        rootOf(first).closest('[contenteditable="true"]').focus({ preventScroll: true })
        // a press of the mouse, as a user selects: a format of the round before still waiting to put its own selection back leaves this one
        for (const type of ['mousedown', 'mouseup']) rootOf(first).dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 }))
        getSelection().setBaseAndExtent(...start, ...end)
      }, { first, last, from: random(1000) / 1000, to: random(1000) / 1000 })
      await page.waitForTimeout(30)      // selectionchange is told
      const before = await page.evaluate(({ first, last }) => {
        const roots = window.__rigRoots = Array.from({ length: last - first + 1 }, (_, i) => document.querySelector(`[data-index="${first + i}"] [data-fast-doc-view-text-root]`))
        window.__rigWrites = 0
        window.__rigWatch = new MutationObserver((records) => { window.__rigWrites += new Set(records.map((one) => one.target)).size })
        for (const root of roots) window.__rigWatch.observe(root, { childList: true })
        window.__rigHtml = roots.map((root) => root.innerHTML)
        window.__fdvEditGate = new Promise((go) => { window.__rigAnswer = go })
        window.__rigFirstFrame = null
        // the first frame after the key: what it is about to show
        const atKey = (event) => {
          if (['Control', 'Shift'].includes(event.key)) return      // pressed before the key itself
          removeEventListener('keydown', atKey, true)
          requestAnimationFrame(() => { window.__rigFirstFrame = roots.map((root) => root.innerHTML); window.__rigFirstSelection = window.__rigSelection() })
        }
        addEventListener('keydown', atKey, true)
        return window.__rigSelection()
      }, { first, last })
      await page.keyboard.press(key)
      await page.waitForTimeout(40)
      const atKey = await page.evaluate(() => ({ isDrawn: window.__rigFirstFrame?.some((html, i) => html !== window.__rigHtml[i]), selected: window.__rigFirstSelection, writes: window.__rigWrites, before: window.__rigHtml, mine: window.__rigFirstFrame }))
      await page.evaluate(() => { window.__fdvEditGate = undefined; window.__rigAnswer() })
      await waitFor('the edit taken in', async () => (await page.evaluate(() => window.__fastDocViewTest.state()))?.editorIdle !== false, 30_000, 20)
      await page.waitForTimeout(60)
      const after = await page.evaluate(async ({ first, last }) => {
        window.__rigWatch.disconnect()
        const hook = window.__fastDocViewTest, differs = []
        for (let block = first; block <= last; block++) {
          const theirs = await hook.blockFromService(block), mine = window.__rigRoots[block - first].innerHTML.replaceAll(' contenteditable="false"', '')
          // (a tab's row and a break's hold what the page adds to them: no drawing of the page's own)
          if (!/<br|tab/.test(theirs) && !hook.isSameDrawing(mine, theirs)) differs.push({ block, mine, theirs })
        }
        return { differs, theirs: window.__rigRoots.map((root) => root.innerHTML), writes: window.__rigWrites, selected: window.__rigSelection() }
      }, { first, last })
      const at = { round, key, first, last }
      if (after.differs.length) wrong.push({ ...at, why: 'not as the file', ...after.differs[0] })
      if (after.selected !== before) wrong.push({ ...at, why: 'the selection', before, after: after.selected })
      if (!atKey.isDrawn) {
        // (a format the letters have already shows nothing, now or later)
        if (after.theirs.every((html, i) => html === atKey.before[i])) unchanged++
        else { left[key] = (left[key] ?? 0) + 1; log(`LEFT AT KEY ${JSON.stringify({ ...at, selected: before, before: atKey.before, after: after.theirs })}`) }
        continue
      }
      drawn++
      if (atKey.selected !== before) wrong.push({ ...at, why: 'the selection in the first frame', before, after: atKey.selected })
      if (after.writes !== atKey.writes) wrong.push({ ...at, why: 'written again', atKey: atKey.writes, after: after.writes, before: atKey.before, mine: atKey.mine, theirs: after.theirs })
    }
    for (const one of wrong.slice(0, 8)) log(`WRONG ${JSON.stringify(one, null, 1)}`)
    if (wrong.length) throw new Error(`${wrong.length} faults in ${KEY_ROUNDS} formats: ${JSON.stringify(wrong.reduce((sum, { why }) => ({ ...sum, [why]: (sum[why] ?? 0) + 1 }), {}))}`)
    if (drawn < KEY_ROUNDS / 5) throw new Error(`only ${drawn} of ${KEY_ROUNDS} drawn at the key`)
    return `${drawn} of the ${KEY_ROUNDS - unchanged} that change how the text looks drawn in the key's first frame, no row of them written again; left to the service: ${JSON.stringify(left)}`
  }, 240_000)
  await check('format drawing: the page draws an alignment and an indent as the service does, or leaves them to the service', async () => {
    const other = path.join(root, 'paragraph-drawing.docx')
    writeParagraphDocument(other, random)
    await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, other)
    // (the first document is edited already: the button is the second one's)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 30_000 })
    await waitFor('the second document', () => page.evaluate(() => window.__fastDocViewTest?.state()?.isIndexComplete === true), 60_000)
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    const edits = Array.from({ length: EDITS }, () => ({
      first: random(FORMAT_PARAGRAPHS), more: random(3) === 0 ? 1 + random(3) : 0,
      format: [{ alignment: 'left' }, { alignment: 'center' }, { alignment: 'right' }, { alignment: 'both' }, { indentSteps: 1 }, { indentSteps: 1 }, { indentSteps: -1 }, { indentSteps: -1 }][random(8)],
    }))
    const told = await page.evaluate(async ({ all, count }) => {
      const hook = window.__fastDocViewTest, wrong = [], left = {}
      let drawn = 0, skipped = 0
      for (const { first, more, format } of all) {
        const last = Math.min(first + more, count - 1), read = await hook.paragraphsFromService(first - 1, last + 2), range = read.slice(1, -1), name = JSON.stringify(format)
        if (range.includes(null)) { skipped++; continue }
        const beside = [read[0], read[2] ?? null].map((one) => one && one.html)
        const mine = hook.drawParagraphFormat(range, format, beside)
        const { error } = await hook.serviceEdit({ action: 'paragraph', block: first, offset: 0, endBlock: last, endOffset: 0, ...format })
        if (error) { wrong.push({ name, error }); continue }
        if (mine === null) { left[name] = (left[name] ?? 0) + 1; continue }
        drawn++
        const theirs = await hook.paragraphsFromService(first - 1, last + 2)
        const at = mine.findIndex((html, i) => !hook.isSameDrawing(html, theirs[i + 1].html))
        if (at >= 0) wrong.push({ name, first, last, at, html: range[at].html, mine: mine[at], theirs: theirs[at + 1].html, beside })
        const shown = at < 0 ? mine.map((html, i) => html !== theirs[i + 1].html && window.__rigShownDifferently(html, theirs[i + 1].html)).find(Boolean) : null
        if (shown) wrong.push({ name: `${name} shown otherwise`, first, last, shown, mine, theirs: theirs.map((one) => one?.html) })
        // what stands beside the range is drawn as before: nothing but the range changes at the key
        else if ([0, theirs.length - 1].some((i) => theirs[i]?.html !== read[i]?.html)) wrong.push({ name: `${name} beside`, first, last, before: [read[0], read.at(-1)], after: [theirs[0], theirs.at(-1)] })
      }
      return { drawn, skipped, left, wrong: wrong.length, kinds: wrong.reduce((sum, one) => ({ ...sum, [one.name]: (sum[one.name] ?? 0) + 1 }), {}), first: wrong.slice(0, 8) }
    }, { all: edits, count: FORMAT_PARAGRAPHS })
    for (const one of told.first) log(`DIFFERS ${JSON.stringify(one, null, 1)}`)
    if (told.wrong) throw new Error(`${told.wrong} of ${told.drawn} drawn otherwise than the service: ${JSON.stringify(told.kinds)}`)
    // (most of these paragraphs have something that is the service's: a list, a border, tab stops, a break)
    if (told.drawn < EDITS / 5) throw new Error(`only ${told.drawn} of ${EDITS} drawn by the page`)
    return `${told.drawn} of ${EDITS} drawn by the page, all as the service draws them; ${told.skipped} over a table; left to it: ${JSON.stringify(told.left)}`
  }, 240_000)
}
