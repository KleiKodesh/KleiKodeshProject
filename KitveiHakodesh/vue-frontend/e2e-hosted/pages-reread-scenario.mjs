/**
 * `pages-reread` scenario of both rigs: a file open for editing in the Pages view, written by another program. The pages stay (the same view, its focus and caret, the paragraph read at the same height) and are laid
 * out anew in place: with paragraphs put in above, another page size, another font, another header. And how long the page's own thread is busy with it in a document of 50,000 paragraphs.
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'

const PAGE = '.paged-page:not([data-retiring])', SIZES = { A4: [11906, 16838], A5: [8391, 11906] }

export async function runPagesReread({ page, check, waitFor, root, log }) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', main = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const write = (file, { texts, size = 'A4', letters = 24, header = 'header one' }) => writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${type}.styles+xml"/><Override PartName="/word/header1.xml" ContentType="${type}.header+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${rel}/header" Target="header1.xml"/></Relationships>`,
    'word/styles.xml': `${head}<w:styles ${main}><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="${letters}"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`,
    'word/header1.xml': `${head}<w:hdr ${main}><w:p><w:r><w:t>${header}</w:t></w:r></w:p></w:hdr>`,
    'word/document.xml': `${head}<w:document ${main} xmlns:r="${rel}"><w:body>${texts.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}<w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:pgSz w:w="${SIZES[size][0]}" w:h="${SIZES[size][1]}"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const idle = () => waitFor('the edits made', async () => { const now = await state(); return now?.editorIdle === true && !now.editorPendingInputs && !now.unacknowledgedDraws }, 60_000)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())

  /** `texts` open for editing in the Pages view, the caret in paragraph `at`, every frame looked at from now on. */
  async function open(name, was, at) {
    const file = path.join(root, `${name}.docx`)
    write(file, was)
    await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 120_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
    await waitFor('the pages', async () => (await page.locator(`${PAGE} .paged-block[data-block]:visible`).count()) > 0, 60_000)
    await page.evaluate((at) => window.__fastDocViewTest.scrollToBlock(at), at)
    const paragraph = page.locator(`${PAGE} .paged-block[data-block="${at}"]:visible`).first()
    await paragraph.waitFor({ timeout: 60_000 })
    await page.waitForTimeout(1_000)
    await paragraph.click({ position: { x: 3, y: 5 } })
    await page.waitForTimeout(500)
    await page.evaluate((text) => {
      const PAGE = '.paged-page:not([data-retiring])'
      const seen = window.__seen = { fewest: Infinity, heights: [], focusLost: 0, busy: [], host: document.activeElement }
      window.__heightOf = () => [...document.querySelectorAll(`${PAGE} .paged-block[data-block]`)].find((one) => one.textContent.startsWith(text))?.getBoundingClientRect().top ?? null
      seen.before = window.__heightOf()
      try { (seen.watch = new PerformanceObserver((list) => seen.busy.push(...list.getEntries().map(({ duration }) => Math.round(duration))))).observe({ type: 'longtask' }) } catch { /* not told here */ }
      const look = () => {
        if (window.__seen !== seen) return
        seen.fewest = Math.min(seen.fewest, document.querySelectorAll(`${PAGE} .paged-block[data-block]`).length)
        if (document.activeElement !== seen.host || !seen.host.isConnected) seen.focusLost++
        requestAnimationFrame(look)
      }
      look()
    }, was.texts[at])
    return file
  }
  const seen = () => page.evaluate(() => { const { fewest, focusLost, before, busy, host, watch } = window.__seen; watch?.disconnect(); window.__seen = null; return { fewest, focusLost, before, after: window.__heightOf(), busy, isSameHost: host.isConnected && host === document.activeElement } })
  function mustStay({ fewest, focusLost, isSameHost }) {
    if (fewest === 0 || focusLost > 0 || !isSameHost) throw new Error(`the pages did not stay: ${JSON.stringify({ fewest, focusLost, isSameHost })}`)
  }
  const LINES = Array.from({ length: 300 }, (_, i) => `line ${i} of it`)

  await check('pages reread: paragraphs put in above: the paragraph read stays at its height, a letter goes into it', async () => {
    const file = await open('reread-above', { texts: LINES }, 150)
    write(file, { texts: ['new one', 'new two', 'new three', ...LINES] })
    await waitFor('its new number', () => page.evaluate((PAGE) => [...document.querySelectorAll(`${PAGE} .paged-block[data-block="153"]`)].some((one) => one.textContent.startsWith('line 150 ')), PAGE), 20_000)
    await idle()
    await page.waitForTimeout(1_000)
    const now = await seen()
    mustStay(now)
    if (now.after === null || Math.abs(now.after - now.before) > 3) throw new Error(`it stood at ${now.before}, now at ${now.after}`)
    await page.keyboard.press('Home')
    await page.keyboard.press('Q')
    await idle()
    const text = await page.locator(`${PAGE} .paged-block[data-block="153"]:visible`).first().textContent()
    if (!text.startsWith('Qline 150 ')) throw new Error(`the letter: "${text}"`)
    return `at ${Math.round(now.before)}, then ${Math.round(now.after)} px`
  }, 120_000)

  const shown = () => page.evaluate((PAGE) => {
    const one = document.querySelector(PAGE), block = one.querySelector('.paged-block[data-block] p') ?? one.querySelector('.paged-block[data-block]')
    return { width: Math.round(one.getBoundingClientRect().width), letters: Math.round(parseFloat(getComputedStyle(block).fontSize) * 10) / 10, blocks: one.querySelectorAll('.paged-block[data-block]').length, header: one.textContent.includes('header two') }
  }, PAGE)
  for (const [what, change, isRight] of [
    ['another page size', { size: 'A5' }, (was, now) => Math.abs(now.width / was.width - SIZES.A5[0] / SIZES.A4[0]) < 0.02 && now.blocks < was.blocks],
    ['another font size', { letters: 40 }, (was, now) => Math.abs(now.letters / was.letters - 40 / 24) < 0.02 && now.blocks < was.blocks],
    ['another header', { header: 'header two' }, (was, now) => !was.header && now.header],
  ]) await check(`pages reread: ${what}: the pages shown are laid out anew by it, in place`, async () => {
    const file = await open(`reread-${what.replaceAll(' ', '-')}`, { texts: LINES }, 2), was = await shown()
    write(file, { texts: LINES, ...change })
    let now = null
    await waitFor('it is shown', async () => { now = await shown(); return isRight(was, now) }, 20_000).catch(() => { throw new Error(`was ${JSON.stringify(was)}, now ${JSON.stringify(now)}`) })
    await idle()
    mustStay(await seen())
    return `${JSON.stringify(was)} -> ${JSON.stringify(now)}`
  }, 120_000)

  await check('pages reread: a file only read, written by another program: its page breaks are kept for the next opening', async () => {
    const file = path.join(root, 'reread-kept.docx'), saves = [], texts = Array.from({ length: 3_000 }, (_, i) => `line ${i} of it`)
    const note = (request) => { if (request.url().includes('op=fastDocViewPagedLayoutSave')) saves.push(Date.now()) }
    write(file, { texts })
    page.on('request', note)
    try {
      await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
      await waitFor('the index', async () => (await state())?.isIndexComplete, 120_000)
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
      await waitFor('the breaks of the first reading kept', async () => saves.length > 0, 30_000)
      await page.waitForTimeout(1_000)
      const before = saves.length
      write(file, { texts: ['new one', ...texts] })
      // (the watch of the file tells it; on Linux, where that does not stay open, the rows asked for next)
      for (const at of [2_500, 0]) { await page.evaluate((at) => window.__fastDocViewTest.scrollToBlock(at), at); await page.waitForTimeout(1_000) }
      await waitFor('the new text', () => page.evaluate((PAGE) => [...document.querySelectorAll(`${PAGE} .paged-block[data-block="0"]`)].some((one) => one.textContent.startsWith('new one')), PAGE), 30_000)
      await waitFor('the new breaks kept', async () => saves.length > before, 30_000)
      await page.waitForTimeout(1_500)
      if (saves.length !== before + 1) throw new Error(`kept ${saves.length - before} times`)
      return 'once each'
    } finally { page.off('request', note) }
  }, 120_000)

  await check('pages reread: 50,000 paragraphs, one put in at the start, the reader in the middle: the page stays, its thread free', async () => {
    const texts = Array.from({ length: 50_000 }, (_, i) => `line ${i} of it`), file = await open('reread-long', { texts }, 25_000)
    write(file, { texts: ['new', ...texts] })
    const began = Date.now()
    await waitFor('its new number', () => page.evaluate((PAGE) => [...document.querySelectorAll(`${PAGE} .paged-block[data-block="25001"]`)].some((one) => one.textContent.startsWith('line 25000 ')), PAGE), 60_000)
    const took = Date.now() - began
    await idle()
    await page.waitForTimeout(2_000)
    const now = await seen()
    log(`reread, 50,000 paragraphs: shown after ${took} ms (the watch of the file in it), tasks over 50 ms: ${JSON.stringify(now.busy)}`)
    mustStay(now)
    if (now.after === null || Math.abs(now.after - now.before) > 3) throw new Error(`it stood at ${now.before}, now at ${now.after}`)
    return `after ${took} ms, tasks over 50 ms: ${now.busy.join(' ') || 'none'}`
  }, 240_000)
}
