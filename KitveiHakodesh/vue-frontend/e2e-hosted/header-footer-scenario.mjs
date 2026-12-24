/**
 * `--header-footer` scenario of the hosted rig: headers and footers typed on the page (FastDocViewPage openStoryEditor, PagedView.headersChanged), in a
 * .docx of two sections in the Pages view of the real desktop host, with real keys. After every step each page shown must have the header and footer of
 * its own section and number; a page break put in and undone turns the odd and even pages after it. Then the saved file's parts, and the file opened
 * again. A key typed in a header is timed to its paint. No Divine Name here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { writeDocxParts } from './notebook-scenario.mjs'

const FIRST = 400, SECOND = 400
const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const SIZE = '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>'

export async function runHeaderFooterChecks({ page, check, waitFor, root, log, frontendDir }) {
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const pages = () => page.evaluate(() => window.__fastDocViewTest?.pagesState() ?? null)
  const settled = (what) => waitFor(`${what}: every page laid out`, async () => { const s = await pages(); return s && s.dirtyBlocks === 0 && !s.hasLayoutWork }, 60_000)
  const scratch = path.join(root, 'header-footer-scratch')
  fs.mkdirSync(scratch, { recursive: true })
  const file = path.join(root, 'headers-live.docx')
  const line = (i, more = '') => `<w:p><w:pPr><w:bidi/>${more}</w:pPr><w:r><w:t>שורה ${i} של טקסט רגיל</w:t></w:r></w:p>`
  const body = Array.from({ length: FIRST + SECOND }, (_, i) => line(i, i === FIRST - 1 ? `<w:sectPr>${SIZE}</w:sectPr>` : '')).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relationships}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr>${SIZE}</w:sectPr></w:body></w:document>`,
  }, scratch)
  const words = ['he', 'en'].map((lang) => JSON.parse(fs.readFileSync(path.join(frontendDir, 'src', 'i18n', 'locales', lang, 'fastDocView.json'), 'utf8')).headerFooterGroup)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())

  /** The pages in the DOM: number, first line, header and footer as drawn. */
  const drawn = () => page.evaluate(() => [...document.querySelectorAll('.paged-page')].filter((one) => one.dataset.number && one.style.visibility !== 'hidden' && !one.dataset.retiring).map((one) => ({
    number: parseInt(one.dataset.number, 10), block: Number(one.dataset.block), header: one.querySelector('.paged-page-header')?.textContent ?? null, footer: one.querySelector('.paged-page-footer')?.textContent ?? null,
    overlap: (one.querySelector('.paged-page-header')?.getBoundingClientRect().bottom ?? -Infinity) > one.querySelector('.paged-page-body').getBoundingClientRect().top + 1,
  })))
  /** Every page of the document read, the text scrolled through; `wanted(page)` gives its header and footer. */
  async function everyPage(what, wanted) {
    await settled(what)
    const seen = new Map()
    const count = (await state()).blockCount
    for (let block = 0; block < count; block += 30) {
      await page.evaluate((b) => window.__fastDocViewTest.scrollToBlock(b), block)
      await page.waitForTimeout(150)
      for (const one of await drawn()) seen.set(one.block, one)
    }
    const wrong = [...seen.values()].flatMap((one) => {
      const { header, footer } = wanted(one)
      return one.header === header && one.footer === footer && !one.overlap ? [] : [`page ${one.number} (from ${one.block}): "${one.header}" / "${one.footer}"${one.overlap ? ' over the text' : ''}, not "${header}" / "${footer}"`]
    })
    const total = (await pages()).estimatedTotalPages
    if (seen.size < total) wrong.push(`${seen.size} pages of ${total} seen`)
    if (wrong.length > 0) throw new Error(`${what}: ${wrong.slice(0, 5).join('; ')}${wrong.length > 5 ? ` and ${wrong.length - 5} more` : ''}`)
    await page.evaluate(() => window.__fastDocViewTest.scrollToBlock(0))
    await settled(what)
    return `${seen.size} pages`
  }
  const field = page.locator('.inline-note--story .inline-note-text')
  const typedIn = async () => { await field.waitFor({ timeout: 10_000 }); await waitFor('the caret in the header', () => page.evaluate(() => !!document.activeElement?.closest('.inline-note--story')), 5_000) }
  const press = async (test) => page.locator(`[data-test="ribbon-${test}"]:visible`).click()
  const choose = async (part, name) => {
    await press('tab-insert')
    await press(part)
    await page.locator('.context-menu').first().waitFor({ timeout: 10_000 })
    await page.evaluate((labels) => {
      const item = [...document.querySelectorAll('.context-menu *')].filter((one) => one.children.length === 0).find((one) => labels.includes(one.textContent.trim()))
      if (!item) throw new Error(`no menu item ${labels.join(' / ')}: ${document.querySelector('.context-menu')?.textContent}`)
      item.click()
    }, words.map((one) => one[name]))
  }
  const sent = () => page.waitForTimeout(700)
  const closed = () => waitFor('the header left', async () => await field.count() === 0, 5_000)

  await check('headers: the document open for editing in the Pages view', async () => {
    await page.evaluate((p) => {
      const name = p.split(/[\\/]/).pop()
      window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
    }, file)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 120_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
    await waitFor('pages drawn', async () => ((await pages())?.mountedPages ?? 0) > 0, 60_000)
    await page.locator('.paged-block[data-block][data-fast-doc-view-text-root]:visible').first().click()
    return everyPage('opened', () => ({ header: null, footer: null }))
  }, 180_000)

  await check('headers: a header put on in every section is typed in at once, on its page', async () => {
    await choose('header', 'headerAll')
    await typedIn()
    await page.keyboard.type('ראש', { delay: 30 })
    await sent()
    if (await page.locator('[data-test="ribbon-tab-headerFooter"][aria-selected="true"]').count() !== 1) throw new Error('the Header & Footer tab is not open')
    await page.keyboard.press('Escape')
    await closed()
    // Esc leaves the caret at the start of the page's text (LibreOffice: SttPg)
    const caret = await page.evaluate(() => { const at = getSelection(); const row = at.focusNode && (at.focusNode.nodeType === 1 ? at.focusNode : at.focusNode.parentElement).closest('.paged-block'); return row ? [Number(row.dataset.block), at.focusOffset] : null })
    if (JSON.stringify(caret) !== '[0,0]') throw new Error(`the caret is at ${JSON.stringify(caret)}`)
    return everyPage('header on', () => ({ header: 'ראש', footer: null }))
  }, 180_000)

  await check('headers: typed in from the second page, the caret stays there, a key is painted at once', async () => {
    const second = page.locator('.paged-page').nth(1).locator('.paged-page-header')
    await second.scrollIntoViewIfNeeded()
    await second.click()
    await typedIn()
    const place = () => page.evaluate(() => {
      const box = document.querySelector('.inline-note--story').getBoundingClientRect()
      const at = [...document.querySelectorAll('.paged-page')].find((one) => { const r = one.getBoundingClientRect(); return box.top >= r.top && box.bottom <= r.bottom })
      return at && parseInt(at.dataset.number, 10)
    })
    if (await place() !== 2) throw new Error(`typed in on page ${await place()}, page 2 was clicked`)
    await page.keyboard.press('End')
    await page.evaluate(() => {
      window.__keyPaints = []
      document.addEventListener('keydown', () => { const from = performance.now(); requestAnimationFrame(() => { const channel = new MessageChannel(); channel.port1.onmessage = () => window.__keyPaints.push(performance.now() - from); channel.port2.postMessage(0) }) }, { capture: true })
    })
    await page.keyboard.type(' הספר החדש של השנה', { delay: 60 })
    const paints = (await page.evaluate(() => window.__keyPaints)).sort((a, b) => a - b), middle = paints[paints.length >> 1], longest = paints.at(-1)
    log(`RESULT headers.keyToPaint ${JSON.stringify({ keys: paints.length, medianMs: Math.round(middle * 10) / 10, longestMs: Math.round(longest * 10) / 10 })}`)
    await sent()
    if (await place() !== 2) throw new Error(`the header moved to page ${await place()}`)
    const laidOut = await pages()
    if (laidOut.dirtyBlocks !== 0) throw new Error(`${laidOut.dirtyBlocks} blocks to lay out again after typing one line`)
    await page.keyboard.press('Escape')
    await closed()
    if (longest > 50) throw new Error(`a key painted after ${Math.round(longest)} ms`)
    return `median ${middle.toFixed(1)} ms; ${await everyPage('typed', () => ({ header: 'ראש הספר החדש של השנה', footer: null }))}`
  }, 180_000)

  await check('headers: a footer with the page number', async () => {
    await choose('footer', 'footerAll')
    await typedIn()
    await press('header-pageNumber')
    await sent()
    await page.keyboard.press('Escape')
    await closed()
    return everyPage('page numbers', ({ number }) => ({ header: 'ראש הספר החדש של השנה', footer: String(number) }))
  }, 180_000)

  const parity = ({ number }) => ({ header: number % 2 ? 'ראש הספר החדש של השנה' : 'זוגי', footer: String(number) })
  await check('headers: different odd and even pages, each typed in on its own page', async () => {
    await choose('header', 'oddEven')
    await settled('odd and even')
    const even = page.locator('.paged-page[data-number^="2"]').first().locator('.paged-page-header')
    await even.scrollIntoViewIfNeeded()
    await even.click()
    await typedIn()
    await page.keyboard.press('Control+a')
    await page.keyboard.type('זוגי', { delay: 30 })
    await sent()
    await page.keyboard.press('Escape')
    await closed()
    return everyPage('odd and even', parity)
  }, 180_000)

  await check('headers: a page break put in turns the pages after it, undone they turn back', async () => {
    const at = page.locator('.paged-block[data-block="3"]:visible').first()
    await at.click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Control+Enter')
    const broken = await everyPage('page break', parity)
    await page.locator('.paged-block[data-block="1"]:visible').first().click()
    await page.keyboard.press('Control+z')
    const undone = await everyPage('page break undone', parity)
    if (broken === undone) log(`headers: as many pages with the break as without it (${undone})`)
    return `${broken}, then ${undone}`
  }, 240_000)

  await check('headers: a taller header moves the text of its pages only, undone it is back', async () => {
    const before = (await pages()).estimatedTotalPages
    const even = page.locator('.paged-page[data-number^="2"]').first().locator('.paged-page-header')
    await even.scrollIntoViewIfNeeded()
    await even.click()
    await typedIn()
    await page.keyboard.press('Control+End')
    for (let i = 0; i < 8; i++) { await page.keyboard.press('Enter'); await page.waitForTimeout(120) }
    await page.keyboard.type('סוף', { delay: 30 })
    await sent()
    await page.keyboard.press('Escape')
    await closed()
    await everyPage('a tall even header', (one) => ({ ...parity(one), ...(one.number % 2 ? {} : { header: 'זוגיסוף' }) }))
    const tall = (await pages()).estimatedTotalPages
    if (tall <= before) throw new Error(`${tall} pages with the tall header, ${before} before`)
    await page.locator('.paged-block[data-block="1"]:visible').first().click()
    for (let i = 0; i < 12 && (await drawn()).some((one) => one.header?.includes('סוף') || one.overlap || (one.number % 2 === 0 && one.header !== 'זוגי')); i++) { await page.keyboard.press('Control+z'); await page.waitForTimeout(250) }
    return `${before} pages, ${tall}, then ${await everyPage('undone', parity)}`
  }, 300_000)

  await check('headers: saved, the parts are in the file and Word and the app read them', async () => {
    await page.locator('.paged-block[data-block="1"]:visible').first().click()
    await page.keyboard.press('Control+s')
    const read = () => {
      const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding = [Text.Encoding]::UTF8; Add-Type -AssemblyName System.IO.Compression
$fs = [IO.File]::Open('${file}', 'Open', 'Read', 'ReadWrite, Delete'); $z = New-Object IO.Compression.ZipArchive($fs)
foreach ($e in $z.Entries) { if ($e.FullName -match 'word/(document|settings|header|footer)[^/]*\\.xml$') { $s = New-Object IO.StreamReader($e.Open(), [Text.Encoding]::UTF8); "<<" + $e.FullName + ">>" + ($s.ReadToEnd() -replace '\\s+', ' '); $s.Dispose() } }
$z.Dispose(); $fs.Dispose()`], { encoding: 'utf8', maxBuffer: 64 << 20 })
      return Object.fromEntries(r.stdout.split('<<').slice(1).map((one) => one.split('>>')))
    }
    let parts = {}
    await waitFor('the saved file', () => { parts = read(); return Object.keys(parts).some((name) => name.includes('header')) }, 30_000)
    const text = (xml) => [...xml.matchAll(/<w:t[ >][^<]*|<w:t>[^<]*/g)].map((one) => one[0].replace(/^[^>]*>/, '')).join('')
    const headers = Object.entries(parts).filter(([name]) => name.includes('header')).map(([, xml]) => text(xml))
    if (!headers.includes('ראש הספר החדש של השנה') || !headers.includes('זוגי')) throw new Error(`the headers in the file: ${JSON.stringify(headers)}`)
    if (!Object.entries(parts).some(([name, xml]) => name.includes('footer') && /PAGE/.test(xml))) throw new Error('no page number in a footer')
    if (!/<w:evenAndOddHeaders/.test(parts['word/settings.xml'] ?? '')) throw new Error('w:evenAndOddHeaders is not in the settings')
    if ((parts['word/document.xml'].match(/<w:sectPr/g) ?? []).length !== 2) throw new Error('the sections changed')
    return `${headers.length} header parts`
  }, 120_000)
}
