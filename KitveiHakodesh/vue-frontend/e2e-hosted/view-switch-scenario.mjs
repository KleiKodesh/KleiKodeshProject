/**
 * `--view-switch <file.docx>` scenario of the hosted rig: a long document READ (not edited) in the real desktop host, switched
 * from the Pages view to the continuous view while the pages are still laid out, at many places and moments. Every mounted
 * row must show its paragraph: rows whose blocks were thrown out of the cache before they were mounted stayed blank for good.
 */
import fs from 'node:fs'
import path from 'node:path'

/** Ms from the jump in the Pages view to the switch: the pages' reads are then at different points. */
const DELAYS = [0, 30, 60, 100, 200, 400, 800, 1500]
const PLACES = [0.1, 0.35, 0.5, 0.8]

export async function runViewSwitch({ page, check, waitFor, root, log, doc }) {
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const file = path.join(root, 'view-switch.docx')
  fs.copyFileSync(doc, file)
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

  await check('view switch: Pages to continuous while the pages are laid out leaves no blank rows', async () => {
    const { blockCount } = await state()
    const faults = []
    let rounds = 0, mounted = 0
    for (const place of PLACES) for (const delay of DELAYS) {
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
      await waitFor('pages', () => page.evaluate(() => !!document.querySelector('.paged-page')), 60_000)
      // the jump is not awaited: a reader switches whenever they like
      const block = Math.floor(blockCount * place) + rounds * 37
      await page.evaluate((b) => { void window.__fastDocViewTest.scrollToBlock(b) }, block)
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
        faults.push(`block ${block} after ${delay} ms: ${seen.blank.length} of ${seen.mounted} rows blank (${seen.blank[0]}..${seen.blank.at(-1)})`)
        log(`BLANK ${faults.at(-1)} ${JSON.stringify({ renderedRange, firstVisible, cachedBlocks })}`)
        if (faults.length === 1 && process.env.NOTEBOOK_ARTIFACTS) {
          fs.mkdirSync(process.env.NOTEBOOK_ARTIFACTS, { recursive: true })
          await page.screenshot({ path: path.join(process.env.NOTEBOOK_ARTIFACTS, 'view-switch-blank.png') })
        }
      }
    }
    if (faults.length) throw new Error(`${faults.length} of ${rounds} switches left blank rows; the first: ${faults[0]}`)
    return `${rounds} switches, ${mounted} rows read, none blank`
  }, 600_000)
}
