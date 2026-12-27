/**
 * A PDF with something unsaved of both kinds - a note in the viewer and pages turned in the organizer's window - closed with "Save": both are in the
 * file, and nothing is asked a second time (PdfReaderView.vue `save`, tabStore.ts guardPdfClose).
 * And the app's X when the service does not answer (`holdService`, on Linux only): it can be closed all the same (unsavedQuitGuard.ts).
 * `connectAgain`: another connection to the app's browser (rig-tools.mjs).
 * `localFileHost`: none in the app itself; on Linux (run-linux-rig.mjs) what stands in for its two actions, opening a file and writing it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeDocxParts } from './docx-files.mjs'
import { PARTS } from './file-editing-scenario.mjs'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

const frontendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SAMPLE = 'word-math/math-v2.pdf'
/** What failed is told with the step it was. */
const step = (name, work) => work.catch((error) => { throw new Error(`${name}: ${error.message}`) })
const must = (is, why) => { if (!is) throw new Error(why) }

/** Each page's turn, and the texts of the notes on them, as the file on the disk has them. */
async function readPdf(file) {
  const document = await getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 }).promise
  try {
    const pages = []
    for (let i = 1; i <= document.numPages; i++) {
      const page = await document.getPage(i)
      pages.push({ turn: page.rotate, notes: (await page.getAnnotations()).map((one) => one.contentsObj?.str).filter(Boolean) })
    }
    return pages
  } finally { await document.loadingTask.destroy() }
}

export async function runPdfUnsaved({ page, check, waitFor, root, connectAgain, localFileHost = null, holdService = null }) {
  const texts = (name) => ['he', 'en'].map((lang) => JSON.parse(fs.readFileSync(path.join(frontendDir, 'src', 'i18n', 'locales', lang, `${name}.json`), 'utf8')))
  const reader = texts('pdfReader'), organizer = texts('pdfOrganizer')
  const button = (where, names) => where.locator(names.map((name) => `button[title^="${name}"]:visible`).join(', ')).first()
  // (begun again after a hang, the app offers the draft of the file it was killed over: another name each time)
  let file = path.join(root, 'שינויים בקובץ.pdf')
  for (let i = 2; fs.existsSync(file); i++) file = path.join(root, `שינויים בקובץ ${i}.pdf`)
  fs.copyFileSync(path.join(frontendDir, '..', 'FastDocView', 'test-data', SAMPLE), file)
  if (localFileHost) await localFileHost(page, file)
  // (no library on these machines: the app says so over the page's top till the user closes it, ServiceUnavailableBanner.vue)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  const dialog = page.locator('.dlg-btn:visible')
  /** The questions and waits on the screen, by their words. */
  const shown = async () => JSON.stringify(await page.locator('.dlg-card:visible, .long-wait-strip:visible').allInnerTexts())
  // (and the tabs it had open come back)
  await page.evaluate(() => { const { tabStore } = window.__khTest; tabStore.closeTabs(tabStore.tabs.filter((one) => one.route !== '/').map((one) => one.id)) })
  await waitFor('nothing over the page', async () => await dialog.count() === 0, 15_000).catch(async (error) => { throw new Error(`${error.message}: ${await shown()}`) })
  // The browser's own questions ("leave the page?"): counted, and answered with yes, or both windows stand still. (On Windows the organizer's is not seen here: there it hangs.)
  let asksOfBrowser = 0
  page.context().on('dialog', (one) => { asksOfBrowser++; void one.accept().catch(() => {}) })
  /** The windows the app itself shows the organizer in: they are drawn by its page (openDetachedWindow.ts), so the page is asked. */
  const organizersOpen = () => page.evaluate(() => window.__khTest.allHostWindows().filter((one) => one !== window && one.document.querySelector('.card[data-index="0"]')).length)
  /**
   * The organizer opened (or already open), and `work` done in its window as a page, over a connection of its own made after it opened. The app's host
   * puts the page's popup into a WebView2 of its own (AppViewerPopup.cs OnNewWindowRequested), and the first connection saw the popup's page close and
   * never the one that stayed (Windows, runs 52053835606 and 52058385858); one made now is told of every window there is, as speed-audit.mjs `attach`
   * finds them. Only for the while of `work`: each connection answers a window's "leave the page?" by itself, and two answers end the run.
   */
  async function inOrganizer(work) {
    if (!await organizersOpen()) await page.keyboard.press('KeyG')       // (its button may be in the bar's menu: shortcutRegistry.ts pdf organizer)
    await waitFor('the organizer opened by the app', organizersOpen, 30_000).catch(async (error) => {
      throw new Error(`${error.message}; ${JSON.stringify(await page.evaluate(() => ({ focus: document.activeElement?.outerHTML.slice(0, 200), dialog: document.querySelector('.dlg-card')?.innerText,
        windows: window.__khTest.allHostWindows().map((one) => `${one.document.title}: ${one.document.body.innerText.slice(0, 120)}`) })))}`)
    })
    const browser = await connectAgain()
    try {
      await work(await waitFor('the organizer as a page', async () => {
        for (const one of browser.contexts().flatMap((context) => context.pages()))
          if (await one.evaluate(() => !!window.opener && !!document.querySelector('.card[data-index="0"]')).catch(() => false)) return one
      }, 30_000).catch(async (error) => { throw new Error(`${error.message}; the browser has: ${JSON.stringify(await connectAgain.targets())}`) }))
    } finally { await browser.close().catch(() => {}) }
  }
  /** The first page turned in the organizer. */
  const turnFirst = () => inOrganizer(async (window) => {
    await step('the first page in the organizer', window.locator('.card[data-index="0"]').click({ timeout: 30_000 }))
    await step('its turn', button(window, organizer.map((l) => l.rotateRight)).click({ timeout: 15_000 }))
  })
  const isOpen = (id) => page.evaluate((i) => window.__khTest.tabStore.tabs.some((one) => one.id === i), id)

  /** The file opened, a note `text` put on its first page, and the page turned in the organizer. */
  async function change(text) {
    const tab = await page.evaluate((p) => window.__khTest.openLocalFile(p), file)
    must(tab, 'no tab opened')
    await waitFor('the page drawn', () => page.evaluate(() => !!document.querySelector('.pdfViewer .page[data-page-number="1"] canvas')), 60_000)
    await step('the note tool', button(page, reader.map((l) => l.notes.tool)).click({ timeout: 15_000 }))
    const box = await page.locator('.pdfViewer .page[data-page-number="1"]').boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + 60)
    await page.locator('.kk-note-box textarea').fill(text, { timeout: 15_000 })
    await page.keyboard.press('Enter')
    await turnFirst()
    await waitFor('unsaved', () => page.evaluate((i) => window.__khTest.bookViewStore.unsavedTabIds().includes(i), tab), 10_000)
    return tab
  }

  // (this branch runs one check alone)
  await check('PDF: a note unsaved and a new tab opened (Ctrl+T): asked first; Cancel stays at the note, "Save" has it in the file', async () => {
    const tab = await page.evaluate((p) => window.__khTest.openLocalFile(p), file)
    must(tab, 'no tab opened')
    await waitFor('the page drawn', () => page.evaluate(() => !!document.querySelector('.pdfViewer .page[data-page-number="1"] canvas')), 60_000)
    await step('the note tool', button(page, reader.map((l) => l.notes.tool)).click({ timeout: 15_000 }))
    const box = await page.locator('.pdfViewer .page[data-page-number="1"]').boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + 200)
    await page.locator('.kk-note-box textarea').fill('ולשונית חדשה', { timeout: 15_000 })
    await page.keyboard.press('Enter')
    const isUnsaved = () => page.evaluate((i) => window.__khTest.bookViewStore.unsavedTabIds().includes(i), tab)
    const active = () => page.evaluate(() => window.__khTest.tabStore.activeTabId)
    await waitFor('unsaved', isUnsaved, 10_000)
    await page.keyboard.press('Control+t')
    await step('the question', page.locator('.dlg-btn[data-answer="cancel"]:visible').click({ timeout: 10_000 }))
    must(await isUnsaved() && await active() === tab, 'the note is not there after Cancel')
    must(await page.locator('.kk-note-bubble').count() > 0, 'the note is not drawn')
    await page.keyboard.press('Control+t')
    await page.locator('.dlg-btn[data-answer="extra"]:visible').click({ timeout: 10_000 })
    await waitFor('the new tab shown', async () => await active() !== tab, 30_000)
    const [{ notes }] = await readPdf(file)
    must(notes.includes('ולשונית חדשה'), `the notes in the file: ${JSON.stringify(notes)}`)
    return JSON.stringify(notes)
  }, 60_000)
}
