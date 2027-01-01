/**
 * `pages-reread` scenario of both rigs: a file open for editing in the Pages view, written by another program. The pages stay (the same view, its focus and caret, the paragraph read at the same height) and are laid
 * out anew in place: with paragraphs put in above, another page size, another font, another header. And how long the page's own thread is busy with it in a document of 50,000 paragraphs.
 */
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { writeDocxParts } from './docx-files.mjs'

const PAGE = '.paged-page:not([data-retiring])', SIZES = { A4: [11906, 16838], A5: [8391, 11906] }

/** A picture file of that size in which no two dots are alike, so that it takes its time to be read. */
function pictureFile(width, height) {
  const lines = Buffer.alloc((width * 3 + 1) * height)
  for (let i = 0, seed = 1; i < lines.length; i++) lines[i] = i % (width * 3 + 1) === 0 ? 0 : (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16
  const part = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const size = Buffer.alloc(13)
  size.writeUInt32BE(width, 0)
  size.writeUInt32BE(height, 4)
  size.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', size), part('IDAT', deflateSync(lines)), part('IEND', Buffer.alloc(0))])
}

export async function runPagesReread({ page, check, waitFor, root, log }) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', main = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const DRAWN = `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="2857500" cy="1905000"/><wp:docPr id="1" name="p"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="0" name="p"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId3"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2857500" cy="1905000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
  const write = (file, { texts, size = 'A4', letters = 24, header = 'header one', picture = null }) => writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${type}.styles+xml"/><Override PartName="/word/header1.xml" ContentType="${type}.header+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${rel}/header" Target="header1.xml"/>${picture ? `<Relationship Id="rId3" Type="${rel}/image" Target="media/picture.png"/>` : ''}</Relationships>`,
    ...(picture && { 'word/media/picture.png': picture }),
    'word/styles.xml': `${head}<w:styles ${main}><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="${letters}"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`,
    'word/header1.xml': `${head}<w:hdr ${main}><w:p><w:r><w:t>${header}</w:t></w:r></w:p></w:hdr>`,
    'word/document.xml': `${head}<w:document ${main} xmlns:r="${rel}"><w:body>${picture ? DRAWN : ''}${texts.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}<w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:pgSz w:w="${SIZES[size][0]}" w:h="${SIZES[size][1]}"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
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
  const seen = () => page.evaluate(() => { const { fewest, focusLost, before, busy, host, watch } = window.__seen; watch?.disconnect(); window.__seen = null; return { fewest, focusLost, before, after: window.__heightOf(), busy, isBelowHost: host.isConnected && host === document.activeElement } })
  function mustStay({ fewest, focusLost, isBelowHost }) {
    if (fewest === 0 || focusLost > 0 || !isBelowHost) throw new Error(`the pages did not stay: ${JSON.stringify({ fewest, focusLost, isBelowHost })}`)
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

  for (const isPages of [true, false]) for (const isBelow of [false, true]) await check(`pages reread: the pictures shown stay on the screen, ${isPages ? 'Pages' : 'continuous'} view, ${isBelow ? 'a word changed below' : 'a paragraph put in above'}`, async () => {
    const file = path.join(root, `reread-picture-${isPages}-${isBelow}.docx`), texts = LINES.slice(0, 40), picture = pictureFile(900, 600)
    write(file, { texts, picture })
    await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 120_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
    await page.evaluate((isPages) => window.__fastDocViewTest.setPagesView(isPages), isPages)
    const rows = isPages ? `${PAGE} .paged-block` : '[data-index]'
    await waitFor('the picture', () => page.evaluate((rows) => [...document.querySelectorAll(`${rows} img`)].some((one) => one.offsetParent && one.complete && one.naturalWidth > 0), rows), 30_000)
    await page.locator(`${rows}:visible`, { hasText: 'line 1 of it' }).first().click({ position: { x: 3, y: 5 } })
    await page.waitForTimeout(800)
    await page.evaluate((rows) => {
      const seen = window.__pictures = { frames: 0, missing: 0, sources: new Set() }
      const look = () => {
        if (window.__pictures !== seen) return
        const shown = [...document.querySelectorAll(`${rows} img`)].filter((one) => one.offsetParent)
        seen.frames++
        if (!shown.some((one) => one.complete && one.naturalWidth > 0)) seen.missing++
        for (const one of shown) seen.sources.add(one.src)
        requestAnimationFrame(look)
      }
      look()
    }, rows)
    write(file, { texts: isBelow ? texts.map((text, i) => i === 3 ? 'another line' : text) : ['new one', ...texts], picture })
    await page.keyboard.press('Q')      // (on Linux the edit finds the change)
    await page.waitForTimeout(3_000)
    await idle()
    const { frames, missing, sources } = await page.evaluate(() => { const { frames, missing, sources } = window.__pictures; window.__pictures = null; return { frames, missing, sources: sources.size } })
    if (sources < 2) throw new Error(`the file was not read again: one source in ${frames} frames`)
    if (missing > 0) throw new Error(`missing in ${missing} of ${frames} frames`)
    return `${frames} frames, ${sources} sources`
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
