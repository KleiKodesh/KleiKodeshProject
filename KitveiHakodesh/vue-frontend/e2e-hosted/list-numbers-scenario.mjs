/**
 * `--list-numbers` scenario of the hosted rig: one list of 50,000 items, an Enter at its top, then its end, in the continuous
 * and the Pages view. Every drawn item must show its own number, by itself, without scrolling away, saving or reopening.
 * An edit leaves the list states after it to be counted on when idle (FastDocView FoldListNumbering; VS Code
 * tokenizationTextModelPart's background tokenizer, LibreOffice SwLayIdle); blocks drawn before that show guessed numbers.
 */
import fs from 'node:fs'
import path from 'node:path'
import { writeDocxParts } from './notebook-scenario.mjs'

const ITEMS = 50_000
/** How long the numbers may take to come right once the end is shown. */
const RIGHT_WITHIN_MS = 3_000

function writeList(file, scratch) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const body = Array.from({ length: ITEMS }, (_, i) =>
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr><w:t>סעיף ברשימה, שורה ${i} של טקסט רגיל לבדיקה</w:t></w:r></w:p>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/numbering.xml" ContentType="${type}.numbering+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/numbering" Target="numbering.xml"/></Relationships>`,
    'word/numbering.xml': `${head}<w:numbering ${w}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="720"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    'word/document.xml': `${head}<w:document ${w}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  }, scratch)
}

export async function runListNumbers({ page, check, waitFor, root, log }) {
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const scratch = path.join(root, 'list-numbers-scratch')
  fs.mkdirSync(scratch, { recursive: true })
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())

  /** The items drawn now: how many, and those whose number is not their own (every block is an item: block i is number i + 1). */
  const items = () => page.evaluate(() => {
    const wrong = []
    let shown = 0
    for (const marker of document.querySelectorAll('.list-marker')) {
      if (!marker.getClientRects().length) continue
      const row = marker.closest('.paged-block[data-block], [data-index]')
      if (!row) continue
      const block = Number(row.dataset.block ?? row.dataset.index)
      shown++
      const number = Number.parseInt(marker.textContent, 10)
      if (number !== block + 1) wrong.push([block + 1, number])
    }
    return { shown, wrong }
  })
  const words = ({ shown, wrong }) => (wrong.length ? `${wrong.length} of ${shown} wrong (item ${wrong[0][0]} shows ${wrong[0][1]})` : `${shown} right`)
  const jump = async (block) => {
    await page.evaluate((b) => window.__fastDocViewTest.scrollToBlock(b), block)
    await waitFor(`block ${block} shown`, () => page.evaluate((b) =>
      [...document.querySelectorAll('.list-marker')].some((marker) => {
        const row = marker.closest('.paged-block[data-block], [data-index]')
        return !!row && marker.getClientRects().length > 0 && Math.abs(Number(row.dataset.block ?? row.dataset.index) - b) < 40
      }), block), 60_000)
  }
  /** The numbers once right, or as they stand after RIGHT_WITHIN_MS; `ms`: how long it took. */
  const settled = async () => {
    const began = Date.now()
    let seen = await items()
    while ((seen.wrong.length || !seen.shown) && Date.now() - began < RIGHT_WITHIN_MS) { await page.waitForTimeout(50); seen = await items() }
    return { ...seen, ms: Date.now() - began }
  }

  for (const view of ['continuous', 'pages']) for (const before of ['the end not seen before', 'the end seen before']) {
    await check(`list numbers, ${view} view, ${before}: an Enter at the top of ${ITEMS} items, then the end`, async () => {
      const file = path.join(root, `list-${view}-${before.includes('not') ? 1 : 2}.docx`)
      writeList(file, scratch)
      const open = async () => {
        await page.evaluate((p) => {
          const name = p.split(/[\\/]/).pop()
          window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
        }, file)
        await waitFor('the text', async () => ((await state())?.blockCount ?? 0) > 0, 90_000)
        await waitFor('the index', async () => (await state())?.isIndexComplete, 120_000)
        await inView()
      }
      const inView = async () => {
        await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), view === 'pages')
        if (view === 'pages') await waitFor('pages', () => page.evaluate(() => !!document.querySelector('.paged-page')), 60_000)
      }
      await open()
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
      // the file is closed and opened again for editing: no state meanwhile
      await waitFor('the document open for editing', async () => {
        const now = await state()
        return now?.isIndexComplete && now.blockCount > ITEMS && now.editorIdle === true
      }, 60_000)
      await page.locator('[contenteditable="true"] [data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
      await inView()
      // the items and the block of the section's properties after them
      const count = (await state()).blockCount
      if (before === 'the end seen before') { await jump(ITEMS - 1); await settled() }
      await jump(0)
      const first = page.locator('.list-marker:visible').first()
      await first.waitFor({ timeout: 60_000 })
      await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
      await page.keyboard.press('End')
      await page.keyboard.press('Enter')
      await waitFor('the new item', async () => (await state())?.blockCount === count + 1, 15_000)
      const notes = []
      await jump(ITEMS)
      notes.push(`at once ${words(await items())}`)
      const own = await settled()
      notes.push(`by itself after ${own.ms} ms ${words(own)}`)
      const failed = own.wrong.length > 0 || !own.shown
      // what else would bring them right, for the cause
      await jump(ITEMS / 2)
      const middle = await settled()
      notes.push(`the middle after ${middle.ms} ms ${words(middle)}`)
      await jump(ITEMS)
      notes.push(`back at the end ${words(await settled())}`)
      const written = fs.statSync(file).mtimeMs
      await page.keyboard.press('Control+s')
      await waitFor('the file written', async () => fs.statSync(file).mtimeMs !== written, 30_000)
      await page.waitForTimeout(1500)
      const saved = await settled()
      notes.push(`after a save ${words(saved)}`)
      await page.evaluate((p) => { const { tabStore } = window.__khTest; tabStore.closeTab(tabStore.tabs.find((tab) => tab.localFilePath === p).id, false, true) }, file)
      await page.waitForTimeout(1000)
      await open()
      await jump(ITEMS)
      const reopened = await settled()
      notes.push(`after a reopen ${words(reopened)}`)
      await page.evaluate((p) => { const { tabStore } = window.__khTest; tabStore.closeTab(tabStore.tabs.find((tab) => tab.localFilePath === p).id, false, true) }, file)
      log(`RESULT listNumbers.${view} ${notes.join('; ')}`)
      if (failed || middle.wrong.length || saved.wrong.length || reopened.wrong.length) throw new Error(notes.join('; '))
      return notes.join('; ')
    }, 300_000)
  }
}
