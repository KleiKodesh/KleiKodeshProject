/**
 * `watch-limit` scenario of both rigs: every document shown has one call to the service open all the time, which waits for its file to change (useFastDocViewFileWatch.ts). Eight documents, each
 * in a window of its own: an ordinary call must not wait for those. (A page that talks HTTP to the service has six connections to it; the app's calls go through ServiceRpcRelay's pipe.) Not checked on Linux: the watch fails there at once (ExplorerDriveWatch.Window asks for an STA thread), so none is open.
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'

const WINDOWS = 8, LIMIT = 1_000
export async function runWatchLimit({ page, check, waitFor, root, log, consoleErrors }) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await check(`watch limit: a call with 1 to ${WINDOWS} documents shown`, async () => {
    const told = []
    let slowest = 0      // (of the calls)
    for (let n = 1; n <= WINDOWS; n++) {
      const file = path.join(root, `watch-limit-${n}.docx`)
      writeDocxParts(file, {
        '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
        '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
        'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${['one', 'two', 'three'].map((text) => `<w:p><w:r><w:t>${text} ${n}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
      })
      const at = Date.now()
      const id = await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__watchLimitHook = window.__fastDocViewTest; return window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p, windowKey: '' }).id }, file)
      await waitFor(`document ${n} shown`, () => page.evaluate(() => window.__fastDocViewTest !== window.__watchLimitHook && (window.__fastDocViewTest?.state()?.blockCount ?? 0) > 0), 60_000, 20)
      const open = Date.now() - at
      await page.waitForTimeout(1_000)      // (its watch is asked for by then)
      const took = await page.evaluate(async () => {
        const all = []
        for (let i = 0; i < 5; i++) { const began = performance.now(); await window.__fastDocViewTest.blockFromService(0); all.push(Math.round(performance.now() - began)) }
        return all
      })
      slowest = Math.max(slowest, ...took)
      told.push(`${n}: opened ${open}, a call ${took.join(' ')}`)
      log(`watch limit, ${n} shown: opened in ${open} ms, a call takes ${took.join(' ')} ms`)
      if (n < WINDOWS) {
        await page.evaluate((id) => { window.__watchLimitHook = window.__fastDocViewTest; window.__khTest.tabStore.moveTabToWindow(id, null) }, id)
        await waitFor(`document ${n} in its window`, () => page.evaluate(() => window.__fastDocViewTest !== window.__watchLimitHook && (window.__fastDocViewTest?.state()?.blockCount ?? 0) > 0), 60_000, 20)
      }
    }
    if (slowest > LIMIT) throw new Error(`a call waited over ${LIMIT} ms (documents shown: ms): ${told.join('; ')}`)
    const failed = consoleErrors.filter((error) => error.includes('watching the file failed')).length
    return failed ? { notChecked: `the watches do not stay open here (${failed} failed); ${told.join('; ')}` } : told.join('; ')
  }, 400_000)
}
