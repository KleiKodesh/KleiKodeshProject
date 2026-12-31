/**
 * `--view-switch` scenario of the hosted rig: a long document READ (not edited) in the real desktop host, switched
 * from the Pages view to the continuous view while the pages are still laid out, at many places and moments. Every mounted
 * row must show its paragraph: rows whose blocks were thrown out of the cache before they were mounted stayed blank for good.
 */
import fs from 'node:fs'
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'

const PARAGRAPHS = 50_000
/** Short paragraphs, so a page and every read of the layout hold many of them. */
function writeDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const body = Array.from({ length: PARAGRAPHS }, (_, i) => `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>שורה ${i} של טקסט רגיל לבדיקה</w:t></w:r></w:p>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
}

/** Ms from the jump in the Pages view, or from the return to the tab, to the switch: the pages' reads are then at different points. */
const DELAYS = [0, 30, 60, 100, 200, 400, 800, 1500]
const PLACES = [0.1, 0.35, 0.5, 0.8]

export async function runViewSwitch({ page, check, waitFor, root, log }) {
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const file = path.join(root, 'view-switch.docx')
  writeDocument(file)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  /** The continuous view's mounted rows, and those of them without their paragraph. */
  const rows = () => page.evaluate(() => {
    const all = [...document.querySelectorAll('.fast-doc-view-scroller .windowed-scroller-row')].filter((row) => !row.closest('.pinned-out-of-window'))
    const blank = all.map((row, i) => (row.childElementCount === 0 ? i : -1)).filter((i) => i >= 0)
    const { start } = window.__fastDocViewTest.state().renderedRange
    return { mounted: all.length, blank: blank.map((i) => start + i) }
  })

  await check('view switch: a long document open in the Pages view', async () => {
    await page.evaluate((p) => {
      const name = p.split(/[\\/]/).pop()
      window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
    }, file)
    await waitFor('the text', async () => ((await state())?.blockCount ?? 0) > 0, 90_000)
    await waitFor('the index', async () => (await state()).isIndexComplete, 120_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
    await waitFor('pages', () => page.evaluate(() => !!document.querySelector('.paged-page')), 60_000)
    return `${(await state()).blockCount} blocks`
  }, 300_000)

  await check('view switch: Left / Right turn the pages of a document read in the Pages view', async () => {
    /** The number of the first page showing at the top of the view. */
    const pageShown = () => page.evaluate(() => {
      const pages = [...document.querySelectorAll('.windowed-scroller .paged-page')], top = pages[0]?.closest('.windowed-scroller').getBoundingClientRect().top
      const shown = pages.filter((one) => one.getBoundingClientRect().bottom > top + 30).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0]
      return shown ? parseInt(shown.dataset.number, 10) : null
    })
    const at = (wanted) => waitFor(`page ${wanted}`, async () => (await pageShown()) === wanted, 10_000).catch(async () => { throw new Error(`page ${await pageShown()} shown, not ${wanted}`) })
    const press = async (key, wanted) => { await page.keyboard.press(key); await at(wanted) }
    await page.evaluate(() => { document.activeElement?.blur(); return window.__fastDocViewTest.scrollToBlock(0) })
    await at(1)
    // the first pages are laid out one after another: there is no page 2 to turn to before
    await waitFor('more pages', () => page.evaluate(() => { const view = document.querySelector('.paged-page')?.closest('.windowed-scroller-viewport'); return !!view && view.scrollHeight > view.clientHeight * 3 }), 30_000)
    // nothing focused, then the pages clicked; Left is the next page
    await press('ArrowLeft', 2)
    // by its place on the screen: a click on an element would scroll to it first
    const box = await page.locator('.paged-view-scroll').boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await at(2)
    await press('ArrowLeft', 3)
    await press('ArrowRight', 2)
    await press('ArrowRight', 1)
    return 'pages 1, 2, 3, 2, 1'
  }, 120_000)

  await check('view switch: "set as default" is the view and zoom of the documents opened next', async () => {
    const other = path.join(root, 'view-default.docx'), third = path.join(root, 'view-default-2.docx')
    fs.copyFileSync(file, other); fs.copyFileSync(file, third)
    const show = (p, how) => page.evaluate(([p, how]) => {
      const name = p.split(/[\\/]/).pop(), { tabStore } = window.__khTest
      const place = { route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }
      if (how === 'new tab') tabStore.openTab(place); else tabStore.updateTab(tabStore.activeTabId, place)
    }, [p, how])
    const isShown = (p) => waitFor(`${path.basename(p)} shown`, () => page.evaluate((p) => window.__khTest.tabStore.activeTab.localFilePath === p && (window.__fastDocViewTest?.state()?.blockCount ?? 0) > 0, p), 60_000)
    const look = () => page.evaluate(() => ({ pages: !!document.querySelector('.paged-view-scroll'), zoom: window.__fastDocViewTest.state().zoom }))
    const wanted = (what, pages, zoom) => waitFor(what, async () => { const now = await look(); return now.pages === pages && (zoom === null || now.zoom === zoom) }, 20_000)
      .catch(async () => { throw new Error(`${what}: ${JSON.stringify(await look())}`) })
    const home = await page.evaluate(() => window.__khTest.tabStore.activeTabId)
    try {
      await show(other, 'new tab'); await isShown(other)
      await wanted('pages before a default is set', true, null)
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
      const zoomIn = page.locator('.fast-doc-view-scroller')
      await zoomIn.click({ position: { x: 200, y: 200 } })
      await page.keyboard.press('Control+Equal')
      const zoom = (await look()).zoom
      if (zoom === 100) throw new Error('the zoom did not change')
      await page.locator('.fast-doc-view-toolbar .overflow-btn').click({ timeout: 5_000 })
      await page.getByText(/^(תצוגת עמודים|Page view)$/).last().click({ timeout: 5_000 })
      await page.getByText(/^(קבע כברירת מחדל|Set as default)$/).last().click({ timeout: 5_000 })
      await show(third, 'same tab'); await isShown(third); await wanted('another document in the same tab', false, zoom)
      await show(third, 'new tab'); await isShown(third); await wanted('a new tab', false, zoom)
      // the reader moves on, leaves at once, and comes back by Back: the place of that very moment
      await page.evaluate(() => window.__fastDocViewTest.scrollToBlock(20_000)); await page.waitForTimeout(800)
      const box = await page.locator('.fast-doc-view-scroller').boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 500)
      await page.waitForTimeout(60)
      const left = await page.evaluate(([p]) => {
        const at = window.__fastDocViewTest.state().firstVisible.index, { tabStore } = window.__khTest
        tabStore.updateTab(tabStore.activeTabId, { route: '/fast-doc-view', title: 'b', localFileName: 'b', localFilePath: p })
        return at
      }, [other])
      await isShown(other)
      await page.evaluate(() => { const { tabStore } = window.__khTest; tabStore.goHistory(tabStore.activeTabId, -1) })
      await isShown(third)
      const back = await waitFor('the place', async () => { const first = (await state())?.firstVisible; return first && Math.abs(first.index - left) <= 1 ? first : null }, 20_000)
        .catch(async () => { throw new Error(`left at ${left}, back at ${JSON.stringify((await state())?.firstVisible)}`) })
      return `continuous at ${zoom}%; left at ${left}, back at ${back?.index ?? left}`
    } catch (error) {
      if (process.env.NOTEBOOK_ARTIFACTS) await page.screenshot({ path: path.join(process.env.NOTEBOOK_ARTIFACTS, 'view-default.png') })
      throw error
    } finally {
      await page.evaluate((id) => { window.__khTest.settingsStore && (window.__khTest.settingsStore.fastDocViewDefaultLook = null); window.__khTest.tabStore.activeTabId = id }, home)
      await waitFor('the first document again', async () => (await state())?.isIndexComplete, 60_000)
    }
  }, 240_000)

  await check('view switch: Pages to continuous while the pages are laid out leaves no blank rows', async () => {
    const { blockCount } = await state()
    const faults = []
    let rounds = 0, mounted = 0
    for (const how of ['jump', 'return']) for (const place of PLACES) for (const delay of DELAYS) {
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
      await waitFor('pages', () => page.evaluate(() => !!document.querySelector('.paged-page')), 60_000)
      // the jump is not awaited: a reader switches whenever they like
      const block = Math.floor(blockCount * place) + rounds * 37
      await page.evaluate((b) => { void window.__fastDocViewTest.scrollToBlock(b) }, block)
      if (how === 'return') {
        // another tab and back: the page comes up anew at the saved place, and lays the document out again
        await page.waitForTimeout(1_500)
        await page.evaluate(() => window.__khTest.tabStore.openTab({ route: '/user-space', title: 'x' }))
        await waitFor('the document left', () => page.evaluate(() => !document.querySelector('.paged-page')), 30_000)
        await page.evaluate((p) => { const { tabStore } = window.__khTest; tabStore.activeTabId = tabStore.tabs.find((one) => one.localFilePath === p).id }, file)
        await waitFor('the document shown again', async () => (await state())?.isIndexComplete, 60_000)
      }
      await page.waitForTimeout(delay)
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
      await waitFor('rows', async () => (await rows()).mounted > 0, 30_000)
      // blank for a moment is loading; blank after two seconds, with nothing asked any more, is for good
      const isWhole = () => rows().then((r) => r.mounted > 0 && r.blank.length === 0)
      await waitFor('no blank rows', isWhole, 2_000).catch(() => {})
      await page.waitForTimeout(300)
      const seen = await rows()
      rounds++
      mounted += seen.mounted
      if (seen.blank.length) {
        const { renderedRange, firstVisible, cachedBlocks } = await state()
        faults.push(`block ${block}, ${how}, after ${delay} ms: ${seen.blank.length} of ${seen.mounted} rows blank (${seen.blank[0]}..${seen.blank.at(-1)})`)
        log(`BLANK ${faults.at(-1)} ${JSON.stringify({ renderedRange, firstVisible, cachedBlocks })}`)
        if (faults.length === 1 && process.env.NOTEBOOK_ARTIFACTS) {
          fs.mkdirSync(process.env.NOTEBOOK_ARTIFACTS, { recursive: true })
          await page.screenshot({ path: path.join(process.env.NOTEBOOK_ARTIFACTS, 'view-switch-blank.png') })
        }
      }
    }
    if (faults.length) throw new Error(`${faults.length} of ${rounds} switches left blank rows; the first: ${faults[0]}`)
    return `${rounds} switches, ${mounted} rows read, none blank`
  }, 900_000)
}
