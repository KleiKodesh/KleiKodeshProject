/**
 * `--find-expression` scenario of the hosted rig: Replace All in the real desktop host by an expression with groups, with the case kept, and over a
 * paragraph with a field and one with a note's mark: a match runs over them and takes them, one undo brings all back. An expression only the page's
 * engine reads finds and replaces the same way. Continuous and Pages view; the saved file keeps the field and the note that stayed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { readDocx, writeDocxParts } from './notebook-scenario.mjs'

const PARAGRAPHS = 400
/** Two words, one word in three cases, a number between two words, a note between two words. */
const PAIR = 3, CASES = 5, NUMBER = 7, NOTE = 9
const FIND_INPUT = '.fast-doc-view-main [data-test="find-input"]', REPLACE_INPUT = '.fast-doc-view-main [data-test="replace-input"]'

function writeDocument(file, scratch) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', main = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const run = (content) => `<w:r>${content}</w:r>`
  const text = (value) => run(`<w:t xml:space="preserve">${value}</w:t>`)
  const mark = (kind) => run(`<w:fldChar w:fldCharType="${kind}"/>`)
  const content = {
    [PAIR]: text('ראשון שני'),
    [CASES]: text('word Word WORD'),
    [NUMBER]: `${text('איור ')}${mark('begin')}${run('<w:instrText xml:space="preserve"> SEQ Figure \\* ARABIC </w:instrText>')}${mark('separate')}${text('1')}${mark('end')}${text(' סוף')}`,
    [NOTE]: `${text('לפני')}<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="2"/></w:r>${text(' אחרי')}`,
  }
  const body = Array.from({ length: PARAGRAPHS }, (_, i) => `<w:p>${i === CASES ? '' : '<w:pPr><w:bidi/></w:pPr>'}${content[i] ?? text(`שורה ${i}`)}</w:p>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/footnotes.xml" ContentType="${type}.footnotes+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/footnotes" Target="footnotes.xml"/></Relationships>`,
    'word/footnotes.xml': `${head}<w:footnotes ${main}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r>${text(' הערה')}</w:p></w:footnote></w:footnotes>`,
    'word/document.xml': `${head}<w:document ${main}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  }, scratch)
}

export async function runFindExpression({ page, check, waitFor, root, consoleErrors }) {
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const file = path.join(root, 'find-expression.docx')
  const scratch = path.join(root, 'find-expression-scratch')
  fs.mkdirSync(scratch, { recursive: true })
  writeDocument(file, scratch)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())

  /** The paragraph as it is drawn, its number and its note's mark too. */
  const textOf = (block) => page.evaluate((index) => {
    const row = [...document.querySelectorAll(`[data-index="${index}"], .paged-page:not([data-retiring]) .paged-block[data-block="${index}"]`)].find((one) => one.offsetParent !== null)
    if (!row) return null
    const textRoot = row.matches('[data-fast-doc-view-text-root]') ? row : row.querySelector('[data-fast-doc-view-text-root]') ?? row
    return textRoot.textContent.replace(/[\u200b\u200e\u200f]/g, '').replace(/\u00a0/g, ' ')
  }, block)
  async function shows(block, expected) {
    const began = Date.now()
    let last = null
    await waitFor(`"${expected}" in paragraph ${block}`, async () => (last = await textOf(block)) === expected, 10_000, 20).catch((e) => { throw new Error(`${e.message}: drawn "${last}"`) })
    return Date.now() - began
  }
  const idle = () => waitFor('the edits taken in', async () => (await state())?.editorIdle !== false, 30_000)
  const setToggle = async (name, on) => {
    const button = page.locator(`.fast-doc-view-main [data-test="${name}"]`).first()
    if ((await button.getAttribute('aria-pressed') === 'true') !== on) await button.click()
  }
  /** Looks for it and waits for the count. */
  async function find(query, count, { isRegex = true, preserveCase = false } = {}) {
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await page.keyboard.press('Control+h')
    await page.locator(FIND_INPUT).first().waitFor({ timeout: 5_000 })
    await setToggle('find-regex', isRegex)
    await setToggle('replace-preserve-case', preserveCase)
    await page.locator(FIND_INPUT).first().fill(query)
    let last = null
    await waitFor(`${count} matches of ${query}`, async () => { last = (await state()).search; return last.resultsQuery === query && !last.isSearching && last.matchCount === count }, 15_000)
      .catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(last)}`) })
  }
  /** Replaces all of it, sees the paragraph, and takes it back with one Ctrl+Z; the ms until the new text was drawn. */
  async function replacedAndBack(block, by, expected) {
    const before = await textOf(block)
    await page.locator(REPLACE_INPUT).first().fill(by)
    await page.locator('.fast-doc-view-main [data-test="replace-all"]').click()
    const ms = await shows(block, expected)
    await idle()
    await page.keyboard.press('Escape')
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await page.keyboard.press('Control+z')
    await shows(block, before)
    await idle()
    return ms
  }

  await check('find by an expression: a document with a field and a note open for editing', async () => {
    await page.evaluate((p) => {
      const name = p.split(/[\\/]/).pop()
      window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
    }, file)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 90_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
    await waitFor('editing', async () => await page.locator('[contenteditable="true"]:has([data-fast-doc-view-text-root]):visible').count() > 0, 30_000)
    await idle()
    return `${(await state()).blockCount} blocks`
  }, 180_000)

  for (const pages of [false, true]) {
    const view = pages ? 'Pages view' : 'continuous view'
    await check(`find by an expression: ${view}, groups, the case kept, a field and a note's mark inside the match`, async () => {
      await page.evaluate((p) => window.__fastDocViewTest.setPagesView(p), pages)
      await waitFor(`the ${view}`, async () => {
        const shown = await page.evaluate(() => window.__fastDocViewTest.pagesState())
        return pages ? (shown?.mountedPages ?? 0) > 0 : shown === null
      }, 60_000)
      await shows(NUMBER, 'איור 1 סוף')
      const times = []
      await find('(ראשון) (שני)', 1)
      times.push(await replacedAndBack(PAIR, '$2 - $1', 'שני - ראשון'))
      await find('word', 3, { isRegex: false, preserveCase: true })
      times.push(await replacedAndBack(CASES, 'other', 'other Other OTHER'))
      // no match across the number; one over it takes it, and none of it is in the group's text
      await find('איור  סוף', 0)
      await find('איור.*(סוף)', 1)
      times.push(await replacedAndBack(NUMBER, '$1', 'סוף'))
      // beside the number: it stays
      await find('איור ', 1)
      times.push(await replacedAndBack(NUMBER, 'ציור ', 'ציור 1 סוף'))
      await find('לפני.*אחרי', 1)
      times.push(await replacedAndBack(NOTE, '[$&]', '[לפני אחרי]'))
      // what only the page's engine reads
      await find('\\p{Script=Hebrew}+ (?=שני)', 1)
      times.push(await replacedAndBack(PAIR, 'x', 'xשני'))
      return `drawn after ${times.join(', ')} ms`
    }, 180_000)
  }

  await check('find by an expression: the saved file keeps the number and the note beside a replace', async () => {
    await find('(איור|לפני)', 2)
    await page.locator(REPLACE_INPUT).first().fill('<$1>')
    await page.locator('.fast-doc-view-main [data-test="replace-all"]').click()
    await shows(NUMBER, '<איור> 1 סוף')
    await idle()
    await page.keyboard.press('Escape')
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await page.keyboard.press('Control+s')
    let saved = null
    await waitFor('the save', async () => { try { saved = readDocx(file, scratch) } catch { return false } return saved.documentXml.includes('&lt;איור') }, 30_000, 500)
    if (saved.documentXml.split('SEQ Figure').length !== 2 || saved.documentXml.split('<w:footnoteReference ').length !== 2 || !saved.footnotesXml.includes('הערה')) throw new Error('the field or the note is not in the file')
    return 'both there'
  }, 60_000)

  await check('find by an expression: no console errors', async () => {
    const errors = consoleErrors.filter((e) => !/ResizeObserver loop completed|no seforim database is configured|no spell checking dictionary/.test(e))
    if (errors.length) throw new Error(errors.join(' | '))
    return 'none'
  })
}
