/**
 * `--format-drawing` scenario of the hosted rig: what the page draws of a character format by itself (fastDocViewFormatDrawing.ts), held
 * against what the service draws after the same edit: random formats on random letters of paragraphs of every kind of run. Equal, or the page says it does not know.
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'

const PARAGRAPHS = 60, EDITS = Number(process.env.FORMAT_DRAWING_EDITS || 700)
/** The random numbers' start: another one, another document and other formats (FORMAT_DRAWING_SEED). */
const SEED = Number(process.env.FORMAT_DRAWING_SEED || 11)
/** The same numbers in every run. */
function makeRandom(state) { return (n) => { state = (Math.imul(state ^ state >>> 15, 0x2c1b3c6d) + 0x9e3779b9) >>> 0; return Math.floor(state / 2 ** 32 * n) } }

const LOOKS = ['', '', '', '<w:b/><w:bCs/>', '<w:b/>', '<w:bCs/>', '<w:i/><w:iCs/>', '<w:iCs/>', '<w:u w:val="single"/>', '<w:strike/>', '<w:u w:val="double"/>', '<w:dstrike/>',
  '<w:vertAlign w:val="superscript"/>', '<w:color w:val="C00000"/>', '<w:highlight w:val="yellow"/>', '<w:b w:val="0"/><w:bCs w:val="0"/>', '<w:sz w:val="40"/><w:szCs w:val="40"/>', '<w:rtl/>', '<w:rtl/><w:bCs/>', '<w:rStyle w:val="Strong"/>']
const WORDS = ['שלום', 'ספר ', 'word ', 'two words', ' ', 'מן הספר', '12', ' - ', 'א', '(סוף) ']

function writeDocument(file, random) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const main = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const run = () => `<w:r><w:rPr>${LOOKS[random(LOOKS.length)]}</w:rPr><w:t xml:space="preserve">${WORDS[random(WORDS.length)]}</w:t></w:r>`
  const properties = ['', '<w:bidi/>', '<w:bidi/>', '<w:pStyle w:val="Heading1"/><w:bidi/>', '<w:pStyle w:val="Slanted"/>', '<w:bidi/><w:rPr><w:b/><w:bCs/></w:rPr>', '<w:spacing w:line="360" w:lineRule="auto"/><w:bidi/>', '<w:spacing w:line="400" w:lineRule="exact"/>']
  const paragraph = (i) => {
    const runs = Array.from({ length: 1 + random(7) }, run)
    if (i % 12 === 7) runs.splice(1, 0, '<w:r><w:tab/></w:r>')
    if (i % 12 === 9) runs.splice(1, 0, `<w:r><w:br/></w:r>`)
    return `<w:p><w:pPr>${properties[random(properties.length)]}</w:pPr><w:r><w:t xml:space="preserve">שורה ${i} </w:t></w:r>${runs.join('')}</w:p>`
  }
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const style = (id, name, kind, inside) => `<w:style w:type="${kind}" w:styleId="${id}"><w:name w:val="${name}"/>${inside}</w:style>`
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${type}.styles+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    'word/styles.xml': `${head}<w:styles xmlns:w="${main}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${style('Heading1', 'heading 1', 'paragraph', '<w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>')}${style('Slanted', 'Slanted', 'paragraph', '<w:basedOn w:val="Normal"/><w:rPr><w:i/><w:iCs/></w:rPr>')}${style('Strong', 'Strong', 'character', '<w:rPr><w:b/><w:bCs/></w:rPr>')}</w:styles>`,
    'word/document.xml': `${head}<w:document xmlns:w="${main}"><w:body>${Array.from({ length: PARAGRAPHS }, (_, i) => paragraph(i)).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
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
  })
  await check('format drawing: the page draws a character format as the service does, or leaves it to the service', async () => {
    const edits = Array.from({ length: EDITS }, () => ({
      block: random(PARAGRAPHS), at: random(1000), length: random(1000), isWhole: random(8) === 0,
      format: [{ bold: true }, { bold: false }, { italic: true }, { italic: false }, { underline: true }, { underline: false }, { strike: true }, { strike: false }, { vertAlign: 'superscript' }, { vertAlign: 'subscript' }, { vertAlign: 'baseline' }][random(11)],
    }))
    const told = await page.evaluate(async (all) => {
      const hook = window.__fastDocViewTest, wrong = [], left = {}
      let drawn = 0
      for (const { block, at, length, isWhole, format } of all) {
        const html = await hook.blockFromService(block)
        const text = new DOMParser().parseFromString(html, 'text/html').body.textContent
        const from = isWhole ? 0 : at % text.length, to = isWhole ? text.length : from + 1 + length % (text.length - from)
        const mine = hook.drawRunFormat(html, from, to, format), name = JSON.stringify(format)
        const { error } = await hook.serviceEdit({ action: 'format', block, offset: from, endBlock: block, endOffset: to, ofSelection: true, ...format })
        if (error) { wrong.push({ name, error }); continue }
        if (mine === null) { left[name] = (left[name] ?? 0) + 1; continue }
        drawn++
        const theirs = await hook.blockFromService(block)
        if (!hook.isSameDrawing(mine, theirs)) wrong.push({ name, from, to, html, mine, theirs })
      }
      return { drawn, left, wrong: wrong.length, kinds: wrong.reduce((sum, one) => ({ ...sum, [one.name]: (sum[one.name] ?? 0) + 1 }), {}), first: wrong.slice(0, 12) }
    }, edits)
    for (const one of told.first) log(`DIFFERS ${JSON.stringify(one, null, 1)}`)
    if (told.wrong) throw new Error(`${told.wrong} of ${told.drawn} drawn otherwise than the service: ${JSON.stringify(told.kinds)}`)
    if (told.drawn < EDITS / 3) throw new Error(`only ${told.drawn} of ${EDITS} drawn by the page`)
    return `${told.drawn} of ${EDITS} drawn by the page, all as the service draws them; left to it: ${JSON.stringify(told.left)}`
  }, 240_000)
}
