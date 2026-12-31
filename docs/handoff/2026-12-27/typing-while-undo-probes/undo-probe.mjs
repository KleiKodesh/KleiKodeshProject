/**
 * `large-reply` scenario of both rigs: an answer larger than the memory the host shares with the page (ServiceReplyBuffer.cs: 256 KB). The host
 * leaves it out of there and it comes as the ordinary message: drawn all the same, and the next answer that fits is read in its click's frame again.
 */
import path from 'node:path'
import { writeDocxParts } from '/home/user/KleiKodeshProject/KitveiHakodesh/vue-frontend/e2e-hosted/docx-files.mjs'

const BUFFER = 256 * 1024, PARAGRAPHS = 6_000, LARGE = 3_000, LARGE_COUNT = 20
/** Paragraph `i`; those from LARGE on 20,000 letters each. */
const text = (i) => `שורה ${i} של טקסט${i >= LARGE && i < LARGE + LARGE_COUNT ? ' מילים לבדיקה'.repeat(1_540) : ''}`

export async function runUndoProbe({ page, check, waitFor, root }) {
  const file = path.join(root, 'large-reply.docx')
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const body = Array.from({ length: PARAGRAPHS }, (_, i) => `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>${text(i)}</w:t></w:r></w:p>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  })
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())

  await check('large reply: a document open, the shared memory asked for', async () => {
    await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, file)
    await waitFor('the index', () => page.evaluate(() => window.__fastDocViewTest?.state()?.isIndexComplete), 90_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('rows', () => page.evaluate(() => /שורה \d/.test(document.querySelector('.fast-doc-view-scroller .windowed-scroller-row')?.textContent ?? '')), 30_000)
    // the jump is asked for in the click itself, as a heading of the side bar is; the sizes of the answers that come as messages are noted
    await page.evaluate(() => {
      const real = window.fetch.bind(window), rig = window.__largeReply = { sizes: [], to: null }
      window.fetch = async (...args) => { const answer = await real(...args); void answer.clone().arrayBuffer().then((bytes) => rig.sizes.push(bytes.byteLength), () => {}); return answer }
      document.addEventListener('pointerup', () => { if (rig.to !== null) void window.__fastDocViewTest.scrollToBlock(rig.to); rig.to = null })
    })
    return `${PARAGRAPHS} paragraphs`
  }, 180_000)


  await page.locator('[data-test="edit-file-enable"]:visible').click()
  await waitFor('editing', () => page.evaluate(() => !!document.querySelector('[contenteditable="true"] [data-fast-doc-view-text-root]')))
  await page.evaluate(() => window.__fastDocViewTest.scrollToBlock(1200))
  await page.waitForTimeout(1500)
  await page.evaluate(() => {
    const log = window.__line = []; let t0 = 0
    const say = (what) => { if (t0) log.push([+(performance.now() - t0).toFixed(1), what]) }
    window.__say = say
    addEventListener('keydown', (e) => { if (e.code === 'KeyZ' || e.code === 'KeyV' || e.code === 'KeyB') { log.length = 0; t0 = e.timeStamp; say('key') } }, true)
    const fetchWas = window.fetch
    window.fetch = async (url, how) => { const m = /"method":"(\w+)"/.exec(String(how?.body))?.[1] ?? String(url).split('/').pop(); say('ask ' + m); const a = await fetchWas(url, how); say('got ' + m); return a }
    const raf = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (f) => { say('rAF asked ' + (new Error().stack.split('\n')[2] ?? '').trim().slice(0, 90)); return raf((t) => { say('frame'); f(t) }) }
    const c = new MessageChannel(); let on = false
    c.port1.onmessage = () => say('PAINTED')
    const tick = () => { c.port2.postMessage(0); if (performance.now() - t0 < 90) raf(tick); else on = false }
    new MutationObserver((r) => { say('DOM ' + r.length + ' ' + r.slice(0, 3).map((x) => x.type + ':' + (x.target.className || x.target.nodeName)).join(',').slice(0, 110)); if (!on) { on = true; raf(tick) } }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
  })
  const row = page.locator('.fast-doc-view-scroller .windowed-scroller-row').nth(3)
  await row.click(); await page.keyboard.press('End')
  await page.evaluate(() => navigator.clipboard?.writeText('sample').catch((e) => console.log('no clip ' + e)))
  await row.click(); await page.keyboard.press('End')


  const fs = await import('node:fs'), browser = page.context().browser()
  const round = async (key) => { await page.waitForTimeout(500); await page.keyboard.press(key); await page.waitForTimeout(250) }
  for (let i = 0; i < 6; i++) { await round('Control+v'); await round('Control+z') }
  await round('Control+v')
  await page.waitForTimeout(500)
  await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8', 'disabled-by-default-v8.compile', 'disabled-by-default-v8.gc', 'disabled-by-default-v8.cpu_profiler', 'blink.user_timing', 'cc', 'loading', 'toplevel', 'latencyInfo', 'devtools.timeline.frame'] })
  await page.keyboard.press('Control+z'); await page.waitForTimeout(200)
  fs.writeFileSync('/tmp/claude-0/s/349877130660/scratchpad/undo.trace.json', await browser.stopTracing())
  console.log('LINE ' + JSON.stringify((await page.evaluate(() => window.__line.slice(0, 8)))))
}
