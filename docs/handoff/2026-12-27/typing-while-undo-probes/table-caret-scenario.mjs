/** The caret in a table of 20 rows and of 20,000: the script's time of one key, near its start and its end. */
import fs from 'node:fs'
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'

function writeDocument(file, body) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
}


const paragraphXml = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
const tableXml = (name, rows) => `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(3)}</w:tblGrid>${Array.from({ length: rows }, (_, i) =>
  `<w:tr>${['a', 'b', 'c'].map((cell) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraphXml(`${name}${i}${cell}`)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`

export async function runTableCaret({ page, check, waitFor, root, log }) {
  const file = path.join(root, 'table-caret.docx')
  writeDocument(file, paragraphXml('before') + tableXml('s', 20) + paragraphXml('between') + tableXml('t', 20_000) + paragraphXml('after'))
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await check('table caret: the time of a key', async () => {
    await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, file)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('the index', async () => (await page.evaluate(() => window.__fastDocViewTest?.state()))?.isIndexComplete === true, 120_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('the text', () => page.evaluate(() => [...document.querySelectorAll('[data-fast-doc-view-text-root]')].some((one) => one.textContent.includes('s0a'))), 60_000)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    const script = async () => (await cdp.send('Performance.getMetrics')).metrics.find((one) => one.name === 'ScriptDuration').value * 1000
    for (const [name, block, rows] of [['s', 1, 20], ['t', 3, 20_000]]) for (const [where, row] of [['start', 4], ['end', rows - 6]]) {
      const times = []
      for (const key of ['ArrowLeft', 'Shift+ArrowLeft', 'ArrowDown', 'Shift+ArrowDown', 'x']) {
        await page.evaluate(([block, text]) => {
          const paragraph = [...document.querySelectorAll(`[data-index="${block}"] [data-fast-doc-view-text-root] p`)].find((one) => one.textContent.replace(/x/g, '') === text)
          paragraph.scrollIntoView({ block: 'center' })
          paragraph.closest('[contenteditable="true"]').focus({ preventScroll: true })
          for (const type of ['mousedown', 'mouseup']) paragraph.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 }))
          getSelection().collapse(document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT).nextNode(), 2)
        }, [block, `${name}${row}b`])
        const rest = rows > 1000 ? 2500 : 300
        await page.waitForTimeout(rest * 2)
        const before = await script()
        if (process.env.PROFILE && rows > 1000) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.start') }
        await page.keyboard.press(key)
        await page.waitForTimeout(rest)
        if (process.env.PROFILE && rows > 1000) fs.writeFileSync(`${process.env.PROFILE}-${where}-${key}.json`, JSON.stringify((await cdp.send('Profiler.stop')).profile))
        times.push(`${key} ${Math.round((await script()) - before)}`)
      }
      log(`TABLE CARET ${rows} rows, ${where}: ${times.join(', ')} ms of script`)
    }
  })
}
