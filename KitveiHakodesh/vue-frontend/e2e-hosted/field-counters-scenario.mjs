/**
 * `--field-counters` scenario of the hosted rig: a .docx with SEQ captions edited in the real desktop host. A heading deleted, put
 * back and made above captions: the ones shown below get their new number at once, in the continuous and the Pages view;
 * captions far below have it when scrolled to. A reference (REF) above the edit to a caption below it follows once the page is idle.
 */
import fs from 'node:fs'
import path from 'node:path'
import { writeDocxParts } from './notebook-scenario.mjs'

const PARAGRAPHS = 3000
/** Every tenth paragraph from 5 on is a caption, counted anew after a heading (\s 1). */
const isCaption = (i) => i % 10 === 5
const CAPTION = 'איור'
const lineText = (i) => `שורה ${i}`
/** The paragraph with the reference, and the caption it names. */
const REFERENCE = 2, REFERRED = 25
/** The document's heading: the captions below it are counted from it. */
const HEADING = 8

function writeDocument(file, scratch) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const main = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const run = (content) => `<w:r>${content}</w:r>`
  const mark = (type) => run(`<w:fldChar w:fldCharType="${type}"/>`)
  const fieldOf = (code) => `${mark('begin')}${run(`<w:instrText xml:space="preserve"> ${code} </w:instrText>`)}${mark('separate')}${run('<w:t>0</w:t>')}${mark('end')}`
  const caption = run(`<w:t xml:space="preserve">${CAPTION} </w:t>`) + fieldOf('SEQ Figure \\* ARABIC \\s 1')
  const content = (i) => i === REFERENCE ? run('<w:t xml:space="preserve">ראה </w:t>') + fieldOf('REF Fig \\h')
    : i === REFERRED ? `<w:bookmarkStart w:id="1" w:name="Fig"/>${caption}<w:bookmarkEnd w:id="1"/>` : isCaption(i) ? caption : run(`<w:t>${lineText(i)}</w:t>`)
  const body = Array.from({ length: PARAGRAPHS }, (_, i) => `<w:p><w:pPr>${i === HEADING ? '<w:pStyle w:val="Heading1"/>' : ''}<w:bidi/></w:pPr>${content(i)}</w:p>`).join('')
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${type}.styles+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    'word/styles.xml': `${head}<w:styles xmlns:w="${main}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/></w:rPr></w:style></w:styles>`,
    'word/document.xml': `${head}<w:document xmlns:w="${main}"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  }, scratch)
}

export async function runFieldCounters({ page, check, waitFor, root, consoleErrors }) {
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const file = path.join(root, 'field-counters.docx')
  const scratch = path.join(root, 'field-counters-scratch')
  fs.mkdirSync(scratch, { recursive: true })
  writeDocument(file, scratch)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())

  /** The blocks drawn now, by their index: their text. */
  const shown = () => page.evaluate(() => {
    const blocks = {}
    for (const text of document.querySelectorAll('[data-index] .fast-doc-view-block-text, .paged-page:not([data-retiring]) .paged-block[data-block]')) {
      const row = text.closest('[data-index], .paged-block[data-block]')
      if (!row || row.offsetParent === null) continue
      blocks[row.dataset.index ?? row.dataset.block] ??= text.textContent.replace(/[\u200b\u200e\u200f]/g, '').trim()
    }
    return blocks
  })
  /** Waits until each of these blocks is drawn as said; the ms it took. */
  async function shows(what, expected) {
    const began = Date.now()
    let last = {}
    await waitFor(what, async () => { last = await shown(); return Object.entries(expected).every(([block, text]) => last[block] === text) }, 10_000, 20)
      .catch((e) => { throw new Error(`${e.message}: expected ${JSON.stringify(expected)}, drawn ${JSON.stringify(Object.fromEntries(Object.keys(expected).map((b) => [b, last[b] ?? null])))}`) })
    return Date.now() - began
  }
  const idle = () => waitFor('the edits taken in', async () => (await state())?.editorIdle !== false, 30_000)
  /** A selection by blocks and offsets, as a drag leaves it. */
  async function select(from, fromAtEnd, to) {
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await page.evaluate(([a, atEnd, b]) => {
      const rootOf = (block) => {
        const row = [...document.querySelectorAll(`[data-index="${block}"], .paged-page:not([data-retiring]) .paged-block[data-block="${block}"]`)].find((one) => one.offsetParent !== null)
        return row.matches('[data-fast-doc-view-text-root]') ? row : row.querySelector('[data-fast-doc-view-text-root]') ?? row
      }
      const textOf = (node, last) => { const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT); let found = null; for (let n; (n = walker.nextNode());) { found = n; if (!last) break } return found }
      const start = textOf(rootOf(a), atEnd), end = textOf(rootOf(b), false)
      getSelection().setBaseAndExtent(start, atEnd ? start.data.length : 0, end, 0)
    }, [from, fromAtEnd, to])
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  }
  const caption = (number) => `${CAPTION} ${number}`
  /**
   * Asked again only because of a known fault of the Pages view, not of this check: a jump made while its pages are being laid out (the view
   * coming up, or right after an edit) can be lost, the reader left where they were (notebook-live 51540860454: 2005 after a heading was made;
   * pagedView.ts showAnchor drops the false showRow answers). To be asked once again when that is fixed.
   */
  async function scrollTo(block) {
    for (let i = 0; i < 5; i++) {
      await page.evaluate((b) => window.__fastDocViewTest.scrollToBlock(b), block)
      if (await waitFor(`block ${block} drawn`, async () => (await shown())[block] !== undefined, 3_000, 20).then(() => true, () => false)) return
    }
    throw new Error(`block ${block} not drawn after 5 jumps`)
  }
  const refers = (number) => ({ [REFERENCE]: `ראה ${caption(number)}` })

  await check('field counters: a document with SEQ captions open for editing', async () => {
    await page.evaluate((p) => {
      const name = p.split(/[\\/]/).pop()
      window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
    }, file)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 90_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
    await waitFor('editing', async () => await page.locator('[contenteditable="true"]:has([data-fast-doc-view-text-root]):visible').count() > 0, 30_000)
    await idle()
    await shows('the captions, counted', { ...refers(2), 5: caption(1), 15: caption(1), 25: caption(2) })
    return `${(await state()).blockCount} blocks`
  }, 180_000)

  for (const pages of [false, true]) {
    const view = pages ? 'Pages view' : 'continuous view'
    const isShown = async () => {
      const pagesState = await page.evaluate(() => window.__fastDocViewTest.pagesState())
      return pages ? (pagesState?.mountedPages ?? 0) > 0 : pagesState === null
    }
    await check(`field counters: ${view}, a heading deleted and put back above: the captions below follow at once`, async () => {
      await page.evaluate((p) => window.__fastDocViewTest.setPagesView(p), pages)
      await waitFor(`the ${view}`, isShown, 60_000)
      await scrollTo(0)
      await shows('the captions', { 7: lineText(7), 8: lineText(8), 9: lineText(9), 5: caption(1), 15: caption(1), 25: caption(2) })
      await select(7, true, 9)
      await page.keyboard.press('Delete')
      const gone = await shows('counted on, two blocks fewer', { 7: lineText(7) + lineText(9), 13: caption(2), 23: caption(3) })
      const referred = await shows('the reference above to a caption below', refers(3))
      await idle()
      await page.keyboard.press('Control+z')
      const back = await shows('the heading put back', { 8: lineText(8), 5: caption(1), 15: caption(1), 25: caption(2) })
      await idle()
      await shows('the reference, put back', refers(2))
      return `deleted ${gone} ms, the reference ${referred} ms later, put back ${back} ms`
    }, 120_000)

    await check(`field counters: ${view}, a heading made above: the captions after it start over at once, no others change`, async () => {
      await scrollTo(0)
      await shows('the captions', { 5: caption(1), 22: lineText(22), 15: caption(1), 25: caption(2) })
      await select(22, false, 22)
      await page.keyboard.press('Control+Alt+Digit1')
      const over = await shows('counted from the heading', { 5: caption(1), 15: caption(1), 25: caption(1), ...refers(1) })
      await idle()
      await scrollTo(2005)
      await shows('a caption far below', { 2005: caption(199) })
      await scrollTo(0)
      await shows('back at the heading', { 25: caption(1) })
      await page.keyboard.press('Control+z')
      const undone = await shows('the heading undone', { 5: caption(1), 15: caption(1), 25: caption(2), ...refers(2) })
      await idle()
      await scrollTo(2005)
      await shows('a caption far below, undone', { 2005: caption(200) })
      return `made ${over} ms, undone ${undone} ms`
    }, 120_000)
  }

  await check('field counters: no console errors', async () => {
    const errors = consoleErrors.filter((e) => !/ResizeObserver loop completed|no seforim database is configured|no spell checking dictionary/.test(e))
    if (errors.length) throw new Error(errors.join(' | '))
    return 'none'
  })
}
