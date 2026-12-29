/**
 * `--header-footer` scenario of the rigs: headers and footers typed on the page (FastDocViewPage openStoryEditor, PagedView.headersChanged), in a
 * .docx of two sections in the Pages view, with real presses and keys. After every step each page shown must have the header and footer of
 * its own section and number; a page of lines put in and undone turns the odd and even pages after it. Then the saved file's parts. A key typed in a header is timed to its paint. No Divine Name here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { installHeldMeter, typeKeys, TYPED_TEXT } from './held-enter-meter.mjs'
import { saveAndReadDocx, writeDocxParts } from './docx-files.mjs'
import { BOTH_SETS, bothSetsAre, bothSetsIn, emptyClipboard, lettersCopied, readClipboard } from './both-sets.mjs'
import { inWindowOfApp } from './windows-of-app.mjs'

const FIRST = 200, SECOND = 200
/** One frame more than Monaco's is the measure's own grain (held-enter-scenario.mjs). */
const FRAME_MS = 17
const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const SIZE = '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>'

/** `monacoResults`: the same letters typed in Monaco just before on this machine (monaco-held-enter.mjs); null where speed is not judged (run-linux-rig.mjs). `connectAgain`: another connection to the app's browser (rig-tools.mjs). */
export async function runHeaderFooter({ page, check, waitFor, root, log, connectAgain, monacoResults = null }) {
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const pages = () => page.evaluate(() => window.__fastDocViewTest?.pagesState() ?? null)
  const settled = (what) => waitFor(`${what}: every page laid out`, async () => { const s = await pages(); return s && s.dirtyBlocks === 0 && !s.hasLayoutWork }, 60_000)
  const file = path.join(root, 'headers-live.docx')
  const line = (i, more = '') => `<w:p><w:pPr><w:bidi/>${more}</w:pPr><w:r><w:t>שורה ${i} של טקסט רגיל</w:t></w:r></w:p>`
  const body = Array.from({ length: FIRST + SECOND }, (_, i) => line(i, i === FIRST - 1 ? `<w:sectPr>${SIZE}</w:sectPr>` : '')).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relationships}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr>${SIZE}</w:sectPr></w:body></w:document>`,
  })
  const words = ['he', 'en'].map((lang) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'i18n', 'locales', lang, 'fastDocView.json'), 'utf8')).headerFooterGroup)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())

  /** The pages in the DOM: number, first line, header and footer as drawn. */
  const drawn = () => page.evaluate(() => [...document.querySelectorAll('.paged-page')].filter((one) => one.dataset.number && one.style.visibility !== 'hidden' && !one.dataset.retiring).map((one) => ({
    number: parseInt(one.dataset.number, 10), block: Number(one.dataset.block), header: one.querySelector('.paged-page-header')?.textContent ?? null, footer: one.querySelector('.paged-page-footer')?.textContent ?? null,
    overlap: (one.querySelector('.paged-page-header')?.getBoundingClientRect().bottom ?? -Infinity) > one.querySelector('.paged-page-body').getBoundingClientRect().top + 1,
  })))
  let opened = null      // the blocks when it was opened
  /** Every page of the document read, the text scrolled through; `wanted(page)` gives its header and footer. */
  async function everyPage(what, wanted) {
    await settled(what)
    const seen = new Map()
    const count = (await state()).blockCount
    opened ??= count
    for (let block = 0; block < count; block += 30) {
      await page.evaluate((b) => window.__fastDocViewTest.scrollToBlock(b), block)
      await page.waitForTimeout(150)
      for (const one of await drawn()) seen.set(one.block, one)
    }
    const wrong = [...seen.values()].flatMap((one) => {
      const { header, footer } = wanted({ ...one, second: FIRST + count - opened })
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

  /** The middle of page `index`'s empty strip above (below) its text. */
  const marginPoint = (index, kind) => page.evaluate(([i, k]) => {
    const one = document.querySelectorAll('.paged-page')[i], paper = one.getBoundingClientRect(), body = one.querySelector('.paged-page-body').getBoundingClientRect()
    const view = one.closest('.paged-view-scroll').getBoundingClientRect(), left = Math.max(paper.left, view.left), right = Math.min(paper.right, view.right)      // (of a narrow window: what is seen of the paper)
    return { x: left + (right - left) * 0.05, y: k === 'header' ? (paper.top + body.top) / 2 : (paper.bottom + body.bottom) / 2 }
  }, [index, kind])
  /** A message in the window's corner lies over the pages and takes the presses there: closed first, as a user does, with a press on it (ToastBanner.vue onBannerClick). */
  const closeToast = async () => {
    for (let i = 0; i < 5; i++) {
      const toast = page.locator('.toast .toast-text')
      if (await toast.count() === 0) return
      log(`closed a message over the page: ${await toast.first().textContent({ timeout: 1_000 }).catch(() => 'gone by itself')}`)
      await toast.first().click({ timeout: 2_000 }).catch(() => {})
      await waitFor('the message gone', async () => await page.locator('.toast').count() === 0, 2_000).catch(() => {})      // (another one may have waited behind it)
    }
    throw new Error('messages over the page do not end')
  }
  const pressMargin = async (index, kind) => {
    await page.evaluate(([i, k]) => document.querySelectorAll('.paged-page')[i].querySelector(`.paged-page-body`).scrollIntoView({ block: k === 'header' ? 'start' : 'end' }), [index, kind])
    if (kind === 'footer') await page.evaluate((i) => { const one = document.querySelectorAll('.paged-page')[i]; one.closest('.paged-view-scroll').scrollTop += 90 }, index)
    else await page.evaluate((i) => { const one = document.querySelectorAll('.paged-page')[i]; one.closest('.paged-view-scroll').scrollTop -= 90 }, index)
    await page.waitForTimeout(200)
    await closeToast()
    const at = await marginPoint(index, kind)
    pressed = await page.evaluate(([x, y, i]) => {
      const one = document.querySelectorAll('.paged-page')[i], view = one.closest('.paged-view-scroll'), under = document.elementFromPoint(x, y)
      const box = (element) => { const { left, top, right, bottom } = element.getBoundingClientRect(); return [left, top, right, bottom].map(Math.round) }
      return { at: [x, y].map(Math.round), window: [innerWidth, innerHeight, devicePixelRatio], view: box(view), scrollTop: view.scrollTop, page: one.dataset.number, paper: box(one), body: box(one.querySelector('.paged-page-body')),
        under: under && `${under.tagName}.${under.className}`, isItsPage: under?.closest('.paged-page') === one }
    }, [at.x, at.y, index])
    await page.mouse.click(at.x, at.y)
    await page.waitForTimeout(300)
  }
  /** Where the last press on a margin went, for a failure's words; with a picture of the window. */
  let pressed = null
  const whereItWent = async () => {
    if (process.env.NOTEBOOK_ARTIFACTS) {
      fs.mkdirSync(process.env.NOTEBOOK_ARTIFACTS, { recursive: true })
      await page.screenshot({ path: path.join(process.env.NOTEBOOK_ARTIFACTS, 'header-footer-press.png') }).catch((e) => log(`no picture: ${e.message}`))
    }
    return JSON.stringify(pressed)
  }
  /** A press on the header (footer) of the page numbered `number`, at its middle. */
  const pressStory = async (number, kind = 'header') => {
    // (looked up anew each time: a command may draw the page again between two looks, and a page taken out scrolls nothing)
    const boxInView = (scrolls) => page.evaluate(([n, k, scrolls]) => {
      const story = [...document.querySelectorAll('.paged-page')].find((one) => parseInt(one.dataset.number, 10) === n)?.querySelector(`.paged-page-${k}`)
      if (!story) return null
      if (scrolls) story.scrollIntoView({ block: 'center' })
      const { x, y, width, height } = story.getBoundingClientRect(), under = document.elementFromPoint(x + width / 2, y + height / 2)
      return under && (story.contains(under) || under.closest('.paged-page') === story.closest('.paged-page')) ? { x, y, width, height } : null
    }, [number, kind, scrolls])
    await waitFor(`the ${kind} of page ${number} in view`, () => boxInView(true), 5_000)
    await page.waitForTimeout(250)
    await closeToast()
    const box = await boxInView(false)
    if (!box) throw new Error(`the ${kind} of page ${number} went out of view`)
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await typedIn()
  }
  const caretBlock = () => page.evaluate(() => { const at = getSelection().focusNode; const row = at && (at.nodeType === 1 ? at : at.parentElement).closest('.paged-block'); return row ? Number(row.dataset.block) : null })
  const controls = (kind) => page.locator(`[data-test="${kind}-control"]`).count()

  await check('headers: a press on an empty margin shows the control and hides it again; an empty footer leaves the caret where it is', async () => {
    const before = await caretBlock()
    await pressMargin(0, 'footer')
    if (await controls('footer') < 1 || await controls('header') !== 0) throw new Error(`${await controls('footer')} footer and ${await controls('header')} header controls after a press on the footer's place: ${await whereItWent()}`)
    if (await caretBlock() !== before) throw new Error(`the caret went from ${before} to ${await caretBlock()}`)
    await pressMargin(0, 'footer')
    if (await controls('footer') !== 0) throw new Error('the control is still there after a second press')
    await pressMargin(0, 'header')
    if (await controls('header') < 1) throw new Error(`no header control: ${await whereItWent()}`)
    await page.locator('.paged-block[data-block="2"]:visible').first().click()
    await waitFor('the control gone after a press in the text', async () => await controls('header') === 0, 3_000)
    if (await field.count() !== 0) throw new Error('something is typed in')
  }, 60_000)

  await check('headers: a paste into a header and into a footer, and a cut in each, keep both sets of letters', async () => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
    const { text } = BOTH_SETS
    for (const kind of ['header', 'footer']) {
      const reads = (wanted) => waitFor(`the ${kind}: "${wanted}"`, async () => (await field.textContent()).replace(/\u00a0/g, ' ') === wanted, 10_000).catch(async (e) => { throw new Error(`${e.message}: "${await field.textContent()}"`) })
      await pressMargin(0, kind)
      await page.locator(`[data-test="${kind}-control-add"]`).first().click()
      await typedIn()
      await field.evaluate((element, [html, plain]) => {
        const data = new DataTransfer()
        data.setData('text/html', html)
        data.setData('text/plain', plain)
        element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      }, [BOTH_SETS.letters, text])
      await reads(text)
      await page.keyboard.press('Home')
      await page.keyboard.press('Shift+End')
      await emptyClipboard(page)
      await page.keyboard.press('Control+x')
      await lettersCopied(page, waitFor, text)
      await reads('')
      await page.keyboard.press('Control+v')
      await reads(text)
      await sent()
      await page.keyboard.press('Escape')
      await closed()
    }
    const { headerFooterXml: parts } = await saveAndReadDocx(page, waitFor, file)
    for (const kind of ['header', 'footer']) {
      const xml = Object.entries(parts).filter(([name]) => name.includes(kind)).map(([, one]) => one).join('')
      if (!bothSetsAre(xml, [BOTH_SETS.kept])) throw new Error(`the ${kind} in the file: ${JSON.stringify(bothSetsIn(xml))}`)
    }
    await page.locator('.paged-block[data-block="2"]:visible').first().click()
    for (let i = 0; i < 30 && (await drawn()).some((one) => one.header !== null || one.footer !== null); i++) { await page.keyboard.press('Control+z'); await page.waitForTimeout(300) }
    return everyPage('undone', () => ({ header: null, footer: null }))
  }, 180_000)

  await check('headers: put on from its control, typed in, taken out from its menu after a question; each undone', async () => {
    await pressMargin(0, 'header')
    await page.locator('[data-test="header-control-add"]').first().click()
    await typedIn()
    await page.keyboard.type('זמני', { delay: 30 })
    await sent()
    if ((await drawn())[0].header !== 'זמני') throw new Error(`page 1 has "${(await drawn())[0].header}"`)
    // the strip beside its text is the header too: the caret stays in it
    await pressMargin(0, 'header')
    await typedIn()
    await page.locator('[data-test="header-control-menu"]').first().click()
    await page.locator('.context-menu').first().waitFor({ timeout: 5_000 })
    await page.locator('.context-menu .context-menu-item').first().click()
    await page.locator('[role="dialog"], [role="alertdialog"]').first().waitFor({ timeout: 5_000 })
    if ((await drawn())[0].header !== 'זמני') throw new Error('taken out before the answer')
    await page.keyboard.press('Enter')
    await closed()
    await waitFor('the header gone', async () => (await drawn())[0].header === null, 10_000)
    await page.locator('.paged-block[data-block="2"]:visible').first().click()
    await page.keyboard.press('Control+z')
    await waitFor('the header back', async () => (await drawn())[0].header === 'זמני', 10_000)
    // the text's caret stays where it is (LibreOffice: SwUndoPageDesc::UndoImpl); the header's text undone next goes to the header (SwUndoInsert::UndoImpl)
    if (await caretBlock() !== 2) throw new Error(`the caret went from 2 to ${await caretBlock()}`)
    await page.keyboard.press('Control+z')
    await typedIn()
    for (let i = 0; i < 6 && (await drawn())[0].header !== null; i++) { await page.keyboard.press('Control+z'); await page.waitForTimeout(400) }
    return everyPage('undone', () => ({ header: null, footer: null }))
  }, 120_000)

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
    return everyPage('header on', ({ block }) => ({ header: block < FIRST ? 'ראש' : '', footer: null }))
  }, 180_000)

  await check('headers: every section has its own, linked to the one before it shows that one', async () => {
    // (LibreOffice's "All" puts a header on each page style, every one empty: wrtsh1.cxx SwWrtShell::ChangeHeaderOrFooter)
    await page.evaluate((b) => window.__fastDocViewTest.scrollToBlock(b), FIRST)
    await settled('the second section')
    const number = (await drawn()).find((one) => one.block === FIRST).number
    await pressStory(number)
    await waitFor('the link button', () => page.locator('[data-test="ribbon-header-link"]:enabled').count(), 5_000)
    await press('header-link')
    await waitFor('the header of the section before', async () => (await drawn()).find((one) => one.block === FIRST)?.header === 'ראש', 10_000)
    await typedIn()
    await page.keyboard.press('Escape')
    await closed()
    return everyPage('linked', () => ({ header: 'ראש', footer: null }))
  }, 120_000)

  await check('headers: typed in from the second page, the caret stays there, a key is painted at once', async () => {
    await pressStory(2)
    const place = () => page.evaluate(() => {
      const box = document.querySelector('.inline-note--story').getBoundingClientRect()
      const at = [...document.querySelectorAll('.paged-page')].find((one) => { const r = one.getBoundingClientRect(); return box.top >= r.top && box.bottom <= r.bottom })
      return at && parseInt(at.dataset.number, 10)
    })
    await waitFor('typed in on page 2', async () => await place() === 2, 2_000)
    await page.keyboard.press('End')
    await page.evaluate(installHeldMeter)
    await page.evaluate(() => {
      const letters = () => document.querySelector('.inline-note--story .inline-note-text')?.textContent.length ?? 0, at = letters()
      window.__heldMeter.caret = () => letters() - at
    })
    const ours = await typeKeys(page, TYPED_TEXT)
    for (const _ of TYPED_TEXT) await page.keyboard.press('Backspace')
    await page.keyboard.type(' הספר החדש של השנה', { delay: 30 })
    log(`RESULT headers.keyToPaint ${JSON.stringify(ours)}`)
    await sent()
    if (await place() !== 2) throw new Error(`the header moved to page ${await place()}`)
    const laidOut = await pages()
    if (laidOut.dirtyBlocks !== 0) throw new Error(`${laidOut.dirtyBlocks} blocks to lay out again after typing one line`)
    await page.keyboard.press('Escape')
    await closed()
    if (ours.shown !== TYPED_TEXT.length) throw new Error(`${ours.shown} of ${TYPED_TEXT.length} letters drawn`)
    if (ours.worst > 50) throw new Error(`a key painted after ${ours.worst} ms`)
    let beside = ''
    if (monacoResults !== null) {
      const theirs = JSON.parse(fs.readFileSync(monacoResults, 'utf8')).sort((a, b) => a.median - b.median)[1]
      beside = `, p95 ${ours.p95}, longest frame ${ours.longestFrame}; Monaco's ${theirs.median}, ${theirs.p95}, ${theirs.longestFrame}`
      if (ours.median > theirs.median + FRAME_MS || ours.p95 > theirs.p95 + FRAME_MS) throw new Error(`slower than Monaco: median ${ours.median} ms${beside}`)
    }
    return `median ${ours.median} ms${beside}; ${await everyPage('typed', () => ({ header: 'ראש הספר החדש של השנה', footer: null }))}`
  }, 180_000)

  await check('headers: an undo goes to its place in the header, in it and from the text', async () => {
    // the caret's (the selection's) letters in the header typed in
    const selected = () => page.evaluate(() => {
      const root = document.activeElement?.closest('.inline-note--story'), selection = getSelection()
      if (!root || !selection.rangeCount || !root.contains(selection.focusNode)) return null
      const before = document.createRange(), range = selection.getRangeAt(0)
      before.selectNodeContents(root.querySelector('p'))
      before.setEnd(range.startContainer, range.startOffset)
      return `${before.toString().length}+${range.toString().length}`
    })
    const at = (what, place) => waitFor(`${what}: ${place}`, async () => await selected() === place, 5_000).catch(async (error) => { throw new Error(`${error.message}; it is at ${await selected()}`) })
    await pressStory(2)
    await page.keyboard.press('Control+a')
    // (three letters on, whatever way the keys go in a left-to-right paragraph of Hebrew)
    await page.evaluate(() => { const selection = getSelection(); selection.collapseToStart(); for (let i = 0; i < 3; i++) selection.modify('move', 'forward', 'character') })
    await at('three letters on', '3+0')
    await page.keyboard.type('אבג', { delay: 30 })
    await sent()
    await page.keyboard.press('Control+z')
    await at('undone in it', '3+0')
    await page.keyboard.press('Control+y')
    await at('made again in it', '6+0')
    await page.keyboard.press('Escape')
    await closed()
    await page.keyboard.press('Control+z')
    await at('undone from the text', '3+0')
    await page.keyboard.press('Escape')
    await closed()
    await page.keyboard.press('Control+y')
    await at('made again from the text', '6+0')
    await page.keyboard.press('Control+z')
    await at('undone again', '3+0')
    // a look on a range: the range
    await page.keyboard.press('Shift+End')
    const range = await selected()
    await page.keyboard.press('Control+b')
    await sent()
    await page.keyboard.press('Escape')
    await closed()
    await page.keyboard.press('Control+z')
    await at('bold undone from the text', range)
    await page.keyboard.press('Escape')
    await closed()
    return `the place each time, ${range} selected again; ${await everyPage('undone', () => ({ header: 'ראש הספר החדש של השנה', footer: null }))}`
  }, 120_000)

  await check('headers: a footer with the page number', async () => {
    await choose('footer', 'footerAll')
    await typedIn()
    await press('header-pageNumber')
    await sent()
    // the ribbon's paragraph commands act on the footer typed in
    await press('tab-home')
    await press('align-center')
    await waitFor('the footer centred on its page', () => page.evaluate(() => { const one = document.querySelector('.paged-page-footer p'); return !!one && getComputedStyle(one).textAlign === 'center' }), 5_000)
    await page.keyboard.press('Escape')
    await closed()
    return everyPage('page numbers', ({ number, block }) => ({ header: 'ראש הספר החדש של השנה', footer: block < FIRST ? String(number) : '' }))
  }, 180_000)

  await check('headers: Page Up and Page Down go from a header or footer into the text, a window away', async () => {
    const seen = () => page.evaluate(() => {
      const view = document.querySelector('.paged-page').closest('[class*="paged"]:not(.paged-page)')
      let scroller = view
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement
      const { focusNode, focusOffset, isCollapsed } = getSelection()
      const element = focusNode && (focusNode.nodeType === 1 ? focusNode : focusNode.parentElement), range = document.createRange()
      if (focusNode) { range.setStart(focusNode, focusOffset); range.collapse(true) }
      const top = focusNode ? (range.getClientRects()[0] ?? element.getBoundingClientRect()).top : null, box = scroller.getBoundingClientRect()
      return { top, place: top === null ? null : scroller.scrollTop + top, scrollTop: scroller.scrollTop, height: scroller.clientHeight, isInView: top >= box.top && top < box.bottom, isCollapsed,
        inHeader: !!element?.closest('.inline-note--story'), block: Number(element?.closest('.paged-block')?.dataset.block ?? -1) }
    })
    const told = []
    const go = async (kind, key) => {
      await page.evaluate(() => document.addEventListener('pointerdown', () => { for (let at = document.querySelector('.paged-page'); at; at = at.parentElement) if (at.scrollTop) window.__pressedAt = at.scrollTop }, { capture: true, once: true }))
      await pressStory(2, kind)
      await page.keyboard.press('End')
      await page.waitForTimeout(100)
      const before = await seen(), pressed = await page.evaluate(() => window.__pressedAt)
      if (Math.abs(before.scrollTop - pressed) > 1) throw new Error(`the pages scrolled from ${pressed} to ${before.scrollTop} as the ${kind} opened, in view`)
      if (!before.inHeader) throw new Error(`the caret is not in the ${kind}`)
      await page.keyboard.press(key)
      await closed()
      await waitFor(`${key} from the ${kind}: the caret in the text`, async () => { const now = await seen(); return now.block >= 0 && now.isInView }, 5_000)
      await page.waitForTimeout(200)
      const now = await seen(), went = (now.place - before.place) / now.height
      told.push(`${kind} ${key} ${went.toFixed(2)} (block ${now.block})`)
      if (key === 'PageDown' ? went < 0.5 || went > 1.2 : went > -0.5 || went < -1.2) throw new Error(`${key} from the ${kind} went ${went.toFixed(2)} windows: ${JSON.stringify({ before, now })}`)
    }
    for (const kind of ['header', 'footer']) for (const key of ['PageDown', 'PageUp']) await go(kind, key)
    // nothing is selected from a header into the text: the pages scroll alone
    await pressStory(2)
    const before = await seen()
    await page.keyboard.press('Shift+PageDown')
    await waitFor('the pages scrolled', async () => (await seen()).scrollTop > before.scrollTop + before.height / 2, 3_000)
    if (await field.count() !== 1 || !(await seen()).isCollapsed) throw new Error('Shift+PageDown left the header or selected')
    await page.keyboard.press('Escape')
    await closed()
    // the pages stand at the document's start: nothing
    await pressStory(1)
    await page.evaluate(() => { for (let at = document.querySelector('.paged-page'); at; at = at.parentElement) at.scrollTop = 0 })
    await page.waitForTimeout(200)
    await page.keyboard.press('PageUp')
    await page.waitForTimeout(300)
    if (await field.count() !== 1) throw new Error('PageUp at the start left the header')
    await page.keyboard.press('Escape')
    await closed()
    return told.join(', ')
  }, 120_000)

  /** The second section's footer is its own, and empty; `second`: its first block (one more with a paragraph put in above it). */
  const parity = ({ number, block, second }) => ({ header: number % 2 ? 'ראש הספר החדש של השנה' : 'זוגי', footer: block < second ? String(number) : '' })
  await check('headers: different odd and even pages, each typed in on its own page', async () => {
    await choose('header', 'oddEven')
    await waitFor('page 2 an even page', () => page.evaluate(() => [...document.querySelectorAll('.paged-page')].find((one) => parseInt(one.dataset.number, 10) === 2)?.dataset.headerKind === 'even'), 10_000)
    await settled('odd and even')
    await pressStory(2)
    await page.keyboard.press('Control+a')
    await page.keyboard.type('זוגי', { delay: 30 })
    await sent()
    await page.keyboard.press('Escape')
    await closed()
    return everyPage('odd and even', parity)
  }, 180_000)

  await check('headers: a page of lines put in turns the pages after it, undone they turn back', async () => {
    // (a page break is the Layout tab's, not here yet)
    const { blockCount } = await state(), pagesBefore = (await pages()).estimatedTotalPages
    await page.locator('.paged-block[data-block="3"]:visible').first().click()
    await page.keyboard.press('Home')
    for (let i = 0; i < 56; i++) await page.keyboard.press('Enter')
    await waitFor('the lines put in', async () => (await state()).blockCount === blockCount + 56, 15_000)
    const turned = await everyPage('a page more', parity)
    if ((await pages()).estimatedTotalPages !== pagesBefore + 1) throw new Error(`${(await pages()).estimatedTotalPages} pages, ${pagesBefore} before: nothing turned`)
    await page.locator('.paged-block[data-block="1"]:visible').first().click()
    for (let i = 0; i < 60 && (await state()).blockCount > blockCount; i++) { await page.keyboard.press('Control+z'); await page.waitForTimeout(60) }
    return `${turned}, then ${await everyPage('undone', parity)}`
  }, 120_000)

  await check('headers: a taller header moves the text of its pages only, undone it is back', async () => {
    const before = (await pages()).estimatedTotalPages
    await pressStory(2)
    await page.keyboard.press('Control+End')
    for (let i = 0; i < 14; i++) { await page.keyboard.press('Enter'); await page.waitForTimeout(120) }
    await page.keyboard.type('סוף', { delay: 30 })
    await sent()
    await page.keyboard.press('Escape')
    await closed()
    await everyPage('a tall even header', (one) => ({ ...parity(one), ...(one.number % 2 ? {} : { header: 'זוגיסוף' }) }))
    const tall = (await pages()).estimatedTotalPages
    if (tall <= before) throw new Error(`${tall} pages with the tall header, ${before} before`)
    await page.locator('.paged-block[data-block="1"]:visible').first().click()
    for (let i = 0; i < 40 && (await pages()).estimatedTotalPages !== before; i++) { await page.keyboard.press('Control+z'); await page.waitForTimeout(150); await settled('undone') }
    if ((await pages()).estimatedTotalPages !== before) throw new Error(`${(await pages()).estimatedTotalPages} pages after the undo, ${before} before`)
    return `${before} pages, ${tall}, then ${await everyPage('undone', parity)}`
  }, 300_000)

  await check('headers: saved, the parts are in the file', async () => {
    await page.locator('.paged-block[data-block="1"]:visible').first().click()
    const { headerFooterXml: parts, settingsXml, documentXml } = await saveAndReadDocx(page, waitFor, file)
    const text = (xml) => [...xml.matchAll(/<w:t[ >][^<]*|<w:t>[^<]*/g)].map((one) => one[0].replace(/^[^>]*>/, '')).join('')
    const headers = Object.entries(parts).filter(([name]) => name.includes('header')).map(([, xml]) => text(xml))
    if (!headers.includes('ראש הספר החדש של השנה') || !headers.includes('זוגי')) throw new Error(`the headers in the file: ${JSON.stringify(headers)}`)
    if (!Object.entries(parts).some(([name, xml]) => name.includes('footer') && /PAGE/.test(xml))) throw new Error('no page number in a footer')
    if (!/<w:evenAndOddHeaders/.test(settingsXml)) throw new Error('w:evenAndOddHeaders is not in the settings')
    if ((documentXml.match(/<w:sectPr/g) ?? []).length !== 2) throw new Error('the sections changed')
    return `${headers.length} header parts`
  }, 120_000)

  // one page draws every window: the header's box, its caret, menus and controls belong to the window the document is in
  await check('headers: typed in and undone in a second window', async () => {
    await page.evaluate(() => {
      window.__firstHook = window.__fastDocViewTest
      const { tabStore } = window.__khTest
      tabStore.moveTabToWindow(tabStore.tabs.find((one) => one.localFileName === 'headers-live.docx').id, null)
    })
    await waitFor('the document in the second window', () => page.evaluate(() => !!window.__fastDocViewTest && window.__fastDocViewTest !== window.__firstHook), 60_000)
    await waitFor('its index', async () => (await state())?.isIndexComplete, 60_000)
    let told = ''
    await inWindowOfApp({ connectAgain, waitFor }, 'the document\'s window', () => !!document.querySelector('.paged-page, [data-fast-doc-view-text-root], [data-test="edit-file-enable"]'), async (other) => {
      const problems = []
      other.on('pageerror', (error) => problems.push(String(error)))
      await other.bringToFront()
      await other.locator('.paged-block[data-block][data-fast-doc-view-text-root]:visible, [data-test="edit-file-enable"]:visible').first().waitFor({ timeout: 60_000 })
      if (await other.locator('[data-test="edit-file-enable"]:visible').count() > 0) await other.locator('[data-test="edit-file-enable"]:visible').click()
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
      await waitFor('its editor', async () => (await state())?.editorIdle === true, 60_000)
      await settled('the second window')
      const story = other.locator('.paged-page-header').filter({ visible: true }).first()
      await story.waitFor({ timeout: 30_000 })
      await story.scrollIntoViewIfNeeded()
      const before = await story.textContent()
      // (its text takes no pointer events: the page under it does)
      const at = await story.boundingBox()
      await other.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
      const box = other.locator('.inline-note--story .inline-note-text')
      await box.waitFor({ timeout: 10_000 })
      await waitFor('the caret in it', () => other.evaluate(() => !!document.activeElement?.closest('.inline-note--story')), 5_000)
      if (await page.locator('.inline-note--story').count() > 0) throw new Error('the header opened in the first window')
      if (await other.locator('[data-test="header-control"]').count() !== 1) throw new Error('no header control in the second window')
      // (as wide and as high as the header it lies on, in this window)
      const [drawnAt, boxAt] = [await story.boundingBox(), await box.boundingBox()]
      if (Math.abs(drawnAt.y - boxAt.y) > 2) throw new Error(`the field stands at ${boxAt.y}, the header at ${drawnAt.y}`)
      await other.keyboard.press('Control+End')
      await other.keyboard.type('חלון', { delay: 30 })
      await sent()
      await other.keyboard.press('Escape')
      await waitFor('the header left', async () => await box.count() === 0, 5_000)
      await waitFor('typed there', async () => await story.textContent() === `${before}חלון`, 5_000)
      // copied in that window, by its own clipboard
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
      await other.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
      await box.waitFor({ timeout: 10_000 })
      await waitFor('the caret in it again', () => other.evaluate(() => !!document.activeElement?.closest('.inline-note--story')), 5_000)
      await other.keyboard.press('Home')
      await other.keyboard.press('Shift+End')
      await other.keyboard.press('Control+c')
      await waitFor('copied there', async () => { const held = await readClipboard(other); return held?.['text/plain'] === `${before}חלון` && !!held['text/html'] }, 10_000)
      await other.keyboard.press('Escape')
      await waitFor('the header left again', async () => await box.count() === 0, 5_000)
      for (let i = 0; i < 5 && await story.textContent() !== before; i++) { await other.keyboard.press('Control+z'); await sent() }
      if (await story.textContent() !== before) throw new Error(`undone: "${await story.textContent()}", not "${before}"`)
      await waitFor('the undo in the header there', () => other.evaluate(() => !!document.activeElement?.closest('.inline-note--story')), 5_000)
      await other.keyboard.press('PageDown')
      await waitFor('Page Down into the text there', () => other.evaluate(() => { const at = getSelection().focusNode; return !!(at?.nodeType === 1 ? at : at?.parentElement)?.closest('.paged-block') }), 5_000)
      if (problems.length > 0) throw new Error(`errors in the second window: ${problems.join('; ')}`)
      told = `"${before}" typed in, undone, left by Page Down`
    })
    return told
  }, 180_000)
}
