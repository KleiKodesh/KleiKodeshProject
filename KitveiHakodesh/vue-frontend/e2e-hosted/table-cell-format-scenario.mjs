/**
 * `table-cell-format` scenario of the hosted rig: a table of 15,000 cells, a format in one of them. Told: the longest frame, the key to the look, and what the main thread did meanwhile
 * (Chromium's own trace), so that one cell's format can be held to one cell's cost.
 * TABLE_WINDOWS=2: the document is open in a second window too, the table drawn there as well.
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'

const WINDOWS = Number(process.env.TABLE_WINDOWS || 1), ROWS = Number(process.env.TABLE_ROWS || 3_000), COLUMNS = 5, KEYS = ['Control+b', 'Control+e', 'Control+Shift+Period', 'q']

export async function runTableCellFormat({ page, check, waitFor, root, log }) {
  const file = path.join(root, 'table-cell-format.docx')
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const paragraph = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
  const row = (r) => `<w:tr>${Array.from({ length: COLUMNS }, (_, c) => `<w:tc><w:tcPr><w:tcW w:w="1800" w:type="dxa"/></w:tcPr>${paragraph(`cell ${r}x${c} text`)}</w:tc>`).join('')}</w:tr>`
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph('before')}<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="1800"/>'.repeat(COLUMNS)}</w:tblGrid>${Array.from({ length: ROWS }, (_, r) => row(r)).join('')}</w:tbl>${paragraph('after')}</w:body></w:document>`,
  })
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const settled = () => waitFor('settled', async () => { const now = await state(); return now?.editorIdle === true && now.isSaved !== null && !now.asksUnderWay }, 60_000)
  await check('a format in a large table: open for editing', async () => {
    await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('the index', async () => { const now = await state(); return now?.isIndexComplete && now.editorIdle === true }, 60_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('the table', () => page.evaluate(() => document.querySelectorAll('[data-fast-doc-view-text-root] td').length > 100), 60_000)
    return `${ROWS * COLUMNS} cells`
  }, 180_000)
  if (WINDOWS > 1) await check('a format in a large table: open in a second window too', async () => {
    const rowsShown = (hook) => page.evaluate((hook) => window[hook].isConnected && window[hook].querySelectorAll('[data-fast-doc-view-text-root] td').length > 100, hook)
    const first = await page.evaluate((p) => {
      const { tabStore, allHostWindows } = window.__khTest, title = p.split(/[\\/]/).pop(), first = tabStore.activeTabId
      window.__firstHook = window.__fastDocViewTest
      window.__windowsBefore = new Set(allHostWindows())
      tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p, windowKey: '' })
      return first
    }, file)
    await waitFor('the second view', () => page.evaluate(() => !!window.__fastDocViewTest && window.__fastDocViewTest !== window.__firstHook), 60_000)
    await page.evaluate(() => { const { tabStore } = window.__khTest; tabStore.moveTabToWindow(tabStore.tabs.at(-1).id, null) })
    await waitFor('the second window', () => page.evaluate(() => { window.__other = window.__khTest.allHostWindows().find((one) => !window.__windowsBefore.has(one))?.document.documentElement; return !!window.__other?.querySelector('[data-fast-doc-view-text-root]') }), 60_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('the table there', () => rowsShown('__other'), 60_000)
    await page.evaluate((id) => { window.__otherHook = window.__fastDocViewTest; window.__khTest.tabStore.activeTabId = id }, first)
    await waitFor('the first again', () => page.evaluate(() => !!window.__fastDocViewTest && window.__fastDocViewTest !== window.__otherHook && document.querySelectorAll('[data-fast-doc-view-text-root] td').length > 100), 60_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await settled()
  }, 180_000)
  const cdp = await page.context().newCDPSession(page)
  for (const key of KEYS) await check(`a format in a large table: ${key} in one cell`, async () => {
    const told = []
    for (let time = 0; time < 3; time++) {
      const cell = page.locator('[data-fast-doc-view-text-root] td').nth(11 + time * 2)
      await cell.dblclick({ position: { x: 12, y: 8 } })
      await page.waitForTimeout(1200)
      await settled()
      await page.evaluate((at) => {
        const look = () => { const one = document.querySelectorAll('[data-fast-doc-view-text-root] td')[at]; return one?.innerHTML }
        const run = window.__cellRun = { was: look(), start: 0, first: null, frames: [], last: 0, isOn: true }
        const frame = (now) => { if (!run.isOn) return; if (run.start && run.last) run.frames.push(Math.round(now - run.last)); run.last = now; if (run.start && run.first === null && look() !== run.was) run.first = Math.round(performance.now() - run.start); requestAnimationFrame(frame) }
        requestAnimationFrame(frame)
        document.addEventListener('keydown', (event) => { if (!/Control|Shift/.test(event.key)) run.start = performance.now() }, { capture: true, once: false })
      }, 11 + time * 2)
      const events = []
      const isTraced = time === 1
      if (isTraced) {
        cdp.on('Tracing.dataCollected', ({ value }) => events.push(...value))
        await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-v8.cpu_profiler', 'v8.execute', 'blink.user_timing'] } })
      }
      await page.keyboard.press(key)
      await waitFor('the look', () => page.evaluate(() => window.__cellRun.first !== null), 30_000)
      await page.waitForTimeout(1500)
      await settled()
      if (isTraced) {
        const ended = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve))
        await cdp.send('Tracing.end')
        await ended
        cdp.removeAllListeners('Tracing.dataCollected')
        const main = events.filter((one) => one.ph === 'X' && one.dur > 8_000 && !/^(RunTask|ThreadControllerImpl::RunTask)$/.test(one.name)).sort((a, b) => a.ts - b.ts), from = main[0]?.ts ?? 0
        log(`trace ${key}: ${main.map((one) => `${one.name}${one.args?.data?.functionName ? `(${one.args.data.functionName})` : ''} ${Math.round(one.dur / 1000)}@${Math.round((one.ts - from) / 1000)}`).join(' | ')}`)
        if (process.env.TABLE_TRACE) (await import('node:fs')).writeFileSync(`${process.env.TABLE_TRACE}-${key}.json`, JSON.stringify(events))
      }
      const run = await page.evaluate(() => { window.__cellRun.isOn = false; return { first: window.__cellRun.first, longest: Math.max(...window.__cellRun.frames) } })
      told.push(`${run.first}/${run.longest}`)
      await page.keyboard.press('Control+z')
      await page.waitForTimeout(1500)
      await settled()
    }
    return `key to the look / longest frame, ms: ${told.join(', ')}`
  }, 180_000)
}
