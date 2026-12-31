/**
 * A PDF with something unsaved of both kinds - a note in the viewer and pages turned in the organizer's window - closed with "Save": both are in the
 * file, and nothing is asked a second time (PdfReaderView.vue `save`, tabStore.ts guardPdfClose).
 * And the app's X when the service does not answer (`holdService`, on Linux only): it can be closed all the same (unsavedQuitGuard.ts).
 * `connectAgain`: another connection to the app's browser (rig-tools.mjs).
 * `closeByX`: a window closed as by its X; on Linux with a stand-in for the host.
 * `localFileHost`: none in the app itself; on Linux (run-linux-rig.mjs) what stands in for its two actions, opening a file and writing it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeDocxParts } from './docx-files.mjs'
import { PARTS } from './file-editing-scenario.mjs'
import { inWindowOfApp } from './windows-of-app.mjs'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

const frontendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SAMPLE = 'word-math/math-v2.pdf'
const sleep = (ms) => new Promise((go) => setTimeout(go, ms))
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

export async function runPdfUnsaved({ page, check, waitFor, root, connectAgain, closeByX, localFileHost = null, holdService = null }) {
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
   * The organizer opened (or already open), and `work` done in its window as a page (windows-of-app.mjs).
   */
  async function inOrganizer(work) {
    if (!await organizersOpen()) await page.keyboard.press('KeyG')       // (its button may be in the bar's menu: shortcutRegistry.ts pdf organizer)
    await waitFor('the organizer opened by the app', organizersOpen, 30_000).catch(async (error) => {
      throw new Error(`${error.message}; ${JSON.stringify(await page.evaluate(() => ({ focus: document.activeElement?.outerHTML.slice(0, 200), dialog: document.querySelector('.dlg-card')?.innerText,
        windows: window.__khTest.allHostWindows().map((one) => `${one.document.title}: ${one.document.body.innerText.slice(0, 120)}`) })))}`)
    })
    await inWindowOfApp({ connectAgain, waitFor }, 'the organizer', () => !!document.querySelector('.card[data-index="0"]'), work)
  }
  /** The first page turned in the organizer. */
  const turnFirst = () => inOrganizer(async (window) => {
    await step('the first page in the organizer', window.locator('.card[data-index="0"]').click({ timeout: 30_000 }))
    await step('its turn', button(window, organizer.map((l) => l.rotateRight)).click({ timeout: 15_000 }))
  })
  const isOpen = (id) => page.evaluate((i) => window.__khTest.tabStore.tabs.some((one) => one.id === i), id)

  /** The file opened, and its first page drawn. */
  async function open() {
    const tab = await page.evaluate((p) => window.__khTest.openLocalFile(p), file)
    must(tab, 'no tab opened')
    await waitFor('the page drawn', () => page.evaluate(() => !!document.querySelector('.pdfViewer .page[data-page-number="1"] canvas')), 60_000)
    return tab
  }
  /** The file opened, a note `text` put on its first page, and the page turned in the organizer. */
  async function change(text) {
    const tab = await open()
    await step('the note tool', button(page, reader.map((l) => l.notes.tool)).click({ timeout: 15_000 }))
    const box = await page.locator('.pdfViewer .page[data-page-number="1"]').boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + 60)
    await page.locator('.kk-note-box textarea').fill(text, { timeout: 15_000 })
    await page.keyboard.press('Enter')
    await turnFirst()
    await waitFor('unsaved', () => page.evaluate((i) => window.__khTest.bookViewStore.unsavedTabIds().includes(i), tab), 10_000)
    return tab
  }

  await check('PDF: a note and a page turned in the organizer, closed with "Save": both in the file, asked once', async () => {
    const [before] = await readPdf(file)
    const tab = await change('הערה ראשונה')
    let questions = 0
    await page.exposeFunction('__rigAsked', () => { questions++ })
    await page.evaluate(() => {
      let isUp = false
      new MutationObserver(() => { const now = !!document.querySelector('.dlg-btn[data-answer="extra"]'); if (now && !isUp) window.__rigAsked(); isUp = now }).observe(document.body, { childList: true, subtree: true })
      window.__khTest.tabStore.closeTab(window.__khTest.tabStore.activeTabId, false, true)
    })
    await page.locator('.dlg-btn[data-answer="extra"]:visible').click({ timeout: 15_000 })
    await waitFor('the tab closed', async () => !(await isOpen(tab)) || questions > 1, 60_000)
    must(questions === 1 && !(await isOpen(tab)), `asked ${questions} times, the tab is ${await isOpen(tab) ? 'open' : 'closed'}`)
    const [after] = await readPdf(file)
    must(after.turn === (before.turn + 90) % 360, `the first page is turned ${after.turn}, was ${before.turn}`)
    must(after.notes.includes('הערה ראשונה'), `the notes in the file: ${JSON.stringify(after.notes)}`)
    return `turned to ${after.turn}, notes ${JSON.stringify(after.notes)}`
  }, 180_000)

  await check('PDF: closed with another tab: "Don\'t save", then Cancel for the other: it stays, and shows its file again', async () => {
    const before = fs.readFileSync(file), [{ turn, notes }] = await readPdf(file)
    const other = path.join(root, 'לידו.docx')
    writeDocxParts(other, PARTS)
    const beside = await page.evaluate((p) => window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: 'לידו', localFileName: 'לידו.docx', localFilePath: p }).id, other)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 30_000 })
    await page.locator('[contenteditable="true"] [data-fast-doc-view-text-root]:visible').first().click({ timeout: 30_000 })
    await page.keyboard.type('מילה', { delay: 20 })
    await waitFor('the document unsaved', () => page.evaluate((i) => window.__khTest.bookViewStore.unsavedTabIds().includes(i), beside), 10_000)
    const tab = await change('הערה שחוזרת לקובץ')
    const drawnAgain = await page.evaluate(() => window.__khPdfViewer.pdfDocument.fingerprints[0] && (window.__rigOldPdf = window.__khPdfViewer.pdfDocument, true))
    must(drawnAgain, 'no document open')
    await page.evaluate((all) => window.__khTest.tabStore.closeTabs(all), [tab, beside])
    await page.locator('.dlg-btn[data-answer="confirm"]:visible').click({ timeout: 15_000 })
    await waitFor('the question about the other', async () => (await page.locator('.confirm-desc:visible').allInnerTexts()).join().includes('לידו'), 30_000)
    await page.locator('.dlg-btn[data-answer="cancel"]:visible').click({ timeout: 15_000 })
    must(await isOpen(tab) && await isOpen(beside), 'a tab closed after Cancel')
    const unsaved = await page.evaluate(() => window.__khTest.bookViewStore.unsavedTabIds())
    must(unsaved.join() === beside, `unsaved: ${unsaved}, not ${beside} alone`)
    const shown = await page.evaluate(async () => { const { pdfDocument } = window.__khPdfViewer, first = await pdfDocument.getPage(1); return { isOld: pdfDocument === window.__rigOldPdf, turn: first.rotate, notes: (await first.getAnnotations()).map((one) => one.contentsObj?.str).filter(Boolean) } })
    must(!shown.isOld && shown.turn === turn && JSON.stringify(shown.notes) === JSON.stringify(notes), `the viewer shows ${JSON.stringify(shown)}, the file ${JSON.stringify({ turn, notes })}`)
    must(await organizersOpen() === 0, 'the organizer stayed open over the document given up')
    must(asksOfBrowser === 0, 'after "Don\'t save" the browser asked again, about the organizer\'s window')
    must(before.equals(fs.readFileSync(file)), 'the file changed')
    await page.evaluate((all) => window.__khTest.tabStore.closeTabs(all), [tab, beside])
    await page.locator('.dlg-btn[data-answer="confirm"]:visible').click({ timeout: 15_000 })
    await waitFor('both closed', async () => !(await isOpen(tab)) && !(await isOpen(beside)), 30_000)
    return `turned ${shown.turn}, notes ${JSON.stringify(shown.notes)}`
  }, 180_000)

  await check('PDF: closed without saving, the file stays as it was', async () => {
    const before = fs.readFileSync(file)
    const tab = await change('הערה שנזרקת')
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await page.locator('.dlg-btn[data-answer="confirm"]:visible').click({ timeout: 15_000 })
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 30_000)
    must(await dialog.count() === 0, 'a question is up')
    must(before.equals(fs.readFileSync(file)), 'the file changed')
    return 'unchanged'
  }, 180_000)

  await check('PDF: the organizer closed with "close without saving": asked once, by the app alone', async () => {
    const tab = await open()
    await turnFirst()
    await waitFor('unsaved', () => page.evaluate((i) => window.__khTest.bookViewStore.unsavedTabIds().includes(i), tab), 10_000)
    await page.keyboard.press('KeyG')
    // (the click is not told to be over when the window goes with it)
    await inOrganizer((window) => step('the answer', window.locator('.dlg-btn[data-answer="confirm"]:visible').click({ timeout: 15_000 }).catch((error) => { if (!/has been closed/.test(error.message)) throw error })))
    await waitFor('the organizer closed', async () => await organizersOpen() === 0, 15_000)
    must(asksOfBrowser === 0, 'the browser asked again')
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 15_000)
    return 'closed, nothing asked again'
  }, 180_000)

  const pressX = async () => {
    const title = await page.evaluate(() => window.__khTest.allHostWindows().find((one) => one.document.querySelector('.card[data-index="0"]')).document.title)
    await closeByX(title)
  }
  const answer = (which) => inOrganizer((window) => step(`the question's ${which}`, window.locator(`.dlg-btn[data-answer="${which}"]:visible`).click({ timeout: 10_000 }).catch((error) => { if (!/has been closed/.test(error.message)) throw error })))
  const isGone = () => waitFor('the organizer closed', async () => await organizersOpen() === 0, 30_000)
  await check('PDF: the organizer closed by its own X with a page turned: the app asks there; Cancel, "Save" and "Don\'t save" do as they say', async () => {
    const tab = await open(), [{ turn }] = await readPdf(file)
    const unsaved = () => page.evaluate((i) => window.__khTest.bookViewStore.unsavedTabIds().includes(i), tab)
    await turnFirst()
    await waitFor('unsaved', unsaved, 10_000)
    await pressX()
    await sleep(1500)
    must(await organizersOpen() === 1 && await unsaved(), 'closed over the turned page, and nothing asked')
    await answer('cancel')
    must(await organizersOpen() === 1 && await unsaved(), 'Cancel did not keep it')
    await pressX()
    await answer('extra')
    await isGone()
    await waitFor('saved', async () => !(await unsaved()), 30_000)
    must((await readPdf(file))[0].turn === (turn + 90) % 360, 'the page is not turned in the file')
    await turnFirst()
    await waitFor('unsaved again', unsaved, 10_000)
    await pressX()
    await answer('confirm')
    await isGone()
    must(!(await unsaved()) && (await readPdf(file))[0].turn === (turn + 90) % 360, 'given up, and still there')
    must(asksOfBrowser === 0, 'the browser asked too')
    await page.keyboard.press('KeyG')
    await waitFor('the organizer', organizersOpen, 30_000)
    await pressX()
    await isGone()
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 15_000)
    return 'asked each time, and not with nothing unsaved'
  }, 180_000)

  await check('PDF: the organizer closed by its own X while it saves: it goes once the file is written, with no question', async () => {
    const tab = await open(), [{ turn }] = await readPdf(file)
    await turnFirst()
    await page.evaluate(() => {
      const write = window.__webviewAction, held = window.__rigHeld = { writes: 0 }
      const gate = new Promise((go) => { held.release = () => { window.__webviewAction = write; go() } })
      window.__webviewAction = async (name, args) => { if (/^writePdf/.test(name)) { held.writes++; await gate } return write(name, args) }
    })
    try {
      await inOrganizer((window) => step('its save', button(window, organizer.map((l) => l.save)).click({ timeout: 15_000 })))
      await waitFor('the organizer writing', () => page.evaluate(() => window.__rigHeld.writes === 1), 30_000)
      await pressX()
      await sleep(1500)
      must(await organizersOpen() === 1, 'closed before it was saved')
      must(!(await page.evaluate(() => window.__khTest.allHostWindows().some((one) => one.document.querySelector('.dlg-btn')))), 'asked about what is being saved')
    } finally { await page.evaluate(() => window.__rigHeld.release()) }
    await isGone()
    must((await readPdf(file))[0].turn === (turn + 90) % 360, 'the page is not turned in the file')
    await waitFor('saved', () => page.evaluate((i) => !window.__khTest.bookViewStore.unsavedTabIds().includes(i), tab), 30_000)
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 15_000)
    return 'saved, then closed'
  }, 180_000)

  await check('PDF: the tab closed with "Save", and the app\'s X while it writes: the note is in the file, asked once, and the app closes', async () => {
    const tab = await change('הערה ביציאה')
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    const save = page.locator('.dlg-btn[data-answer="extra"]:visible')
    await save.waitFor({ timeout: 15_000 })
    // (what the host does at the X: AppViewer.cs PageAskedAboutUnsavedPdfAsync, and the message it closes at)
    const answers = await page.evaluate(() => {
      // (all but the message it closes at goes to the host: the write itself does, in the app)
      const { chrome } = window, had = chrome.webview
      window.__rigQuits = 0
      const postMessage = (message) => { if (message.action === 'unsavedQuitConfirmed') { window.__rigQuits++; chrome.webview = had } else had?.postMessage(message) }
      chrome.webview = new Proxy(had ?? {}, { get: (host, name) => name === 'postMessage' ? postMessage : typeof host[name] === 'function' ? host[name].bind(host) : host[name] })
      // (a slow disk: the wait for it is shown, after 0.8 s)
      const write = window.__webviewAction
      window.__webviewAction = async (name, args) => { if (/^writePdf/.test(name)) { window.__webviewAction = write; await new Promise((go) => setTimeout(go, 1500)) } return write(name, args) }
      document.querySelector('.dlg-btn[data-answer="extra"]').click()
      return [window.__khsAskUnsavedBeforeQuit(), window.__khsAskUnsavedBeforeQuit()]
    })
    must(answers.join() === 'asked,asked', `the page answered ${answers}`)
    // (a wait shown for a slow write is no question)
    await waitFor('the app told to close', async () => await save.count() > 0 || await page.evaluate(() => window.__rigQuits > 0), 60_000).catch(async (error) => { throw new Error(`${error.message}; on the screen: ${await shown()}`) })
    must(await save.count() === 0, `a second question is up: ${await shown()}`)
    must(!(await isOpen(tab)), 'the tab is open')
    const [{ notes }] = await readPdf(file)
    must(notes.includes('הערה ביציאה'), `the notes in the file: ${JSON.stringify(notes)}`)
    return `closed, notes ${JSON.stringify(notes)}`
  }, 180_000)

  if (holdService) await check('A .docx unsaved, the service not answering, the app\'s X: each wait can be stopped, and "Don\'t save" closes the app', async () => {
    const own = path.join(root, 'תקוע.docx')
    writeDocxParts(own, PARTS)
    const tab = await page.evaluate((p) => window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: 'תקוע', localFileName: 'תקוע.docx', localFilePath: p }).id, own)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 30_000 })
    await page.locator('[contenteditable="true"] [data-fast-doc-view-text-root]:visible').first().click({ timeout: 30_000 })
    await page.keyboard.type('מילה', { delay: 20 })
    await waitFor('the document unsaved', () => page.evaluate((i) => window.__khTest.bookViewStore.unsavedTabIds().includes(i), tab), 10_000)
    const pressX = () => page.evaluate(() => window.__khsAskUnsavedBeforeQuit())
    const answers = () => dialog.evaluateAll((all) => all.map((one) => one.dataset.answer).join())
    const question = (up) => waitFor(up === 'cancel' ? 'the wait shown' : 'the question', async () => await answers() === up, 15_000)
    const press = (which) => page.locator(`.dlg-btn[data-answer="${which}"]:visible`).click({ timeout: 15_000 })
    await page.evaluate(() => {
      const { chrome } = window, had = window.__rigHadHost = chrome.webview
      window.__rigQuits = 0
      chrome.webview = { postMessage: (message) => { if (message.action === 'unsavedQuitConfirmed') window.__rigQuits++; else had?.postMessage(message) } }
    })
    holdService(true)
    try {
      const steps = []
      must(await pressX() === 'asked', 'the page did not ask')
      await question('extra,confirm,cancel')
      await press('extra')                               // "Save": it hangs
      let since = Date.now()
      await question('cancel')
      steps.push(`the save's wait shown after ${Date.now() - since} ms`)
      await press('cancel')
      await waitFor('the wait gone', async () => await answers() === '', 5_000)
      must(await page.evaluate(() => window.__rigQuits) === 0 && await isOpen(tab), 'the app closed over a save that was stopped')
      must(await pressX() === 'asked', 'the page did not ask again')
      await question('cancel')                           // the save that hangs is waited for first
      await press('cancel')
      await question('extra,confirm,cancel')
      since = Date.now()
      await press('confirm')                             // "Don't save": it waits behind the save
      await question('cancel')
      await press('cancel')
      await waitFor('the app told to close', () => page.evaluate(() => window.__rigQuits === 1), 5_000)
      return [...steps, `"Don't save" to the app closed ${Date.now() - since} ms`].join('; ')
    } finally {
      holdService(false)
      await page.evaluate(() => { window.chrome.webview = window.__rigHadHost })
    }
  }, 120_000)

  // Last: it leaves the side panel open. (The file of a book is where the service has it: here the tab is told so, which needs the stand-in for the host)
  if (localFileHost) await check('PDF: a HebrewBooks book with its pages edited: Save writes into it in the reader\'s folder, and asks where for one in the app\'s cache', async () => {
    const [{ turn: before }] = await readPdf(file)
    /** The book in `folder` opened, its first page turned in the pages panel (a new document, as OCR's text layer makes), and Ctrl+S. */
    const turnAndSave = async (folder) => {
      const tab = await open()
      await page.evaluate(({ id, held, folder }) => {
        const { tabStore, settingsStore } = window.__khTest
        settingsStore.hebrewBooksLocalFolder = folder
        tabStore.updateTabWithoutHistory(id, { localFilePath: undefined, localFileHbBookId: '123', localFileHbBookTitle: 'ספר', localFileHbPath: held })
        const real = window.__rigRealAction ??= window.__webviewAction
        window.__rigSavesAs = 0
        window.__webviewAction = async (name, args) => name === 'savePdfAs' ? (window.__rigSavesAs++, { cancelled: true }) : real(name, args)
      }, { id: tab, held: file, folder })
      const pages = button(page, reader.map((l) => l.panel.thumbnails))
      if (!await pages.count()) await step('the side panel', button(page, reader.map((l) => l.sidePanel)).click({ timeout: 15_000 }))
      if (!await page.locator('.thumb-check:visible').count()) await step('the pages in it', pages.click({ timeout: 15_000 }))
      await step('the first page chosen', page.locator('.thumb-check:visible').first().check({ timeout: 15_000 }))
      await step('the menu', page.locator('.thumbs-status .manage:visible').click({ timeout: 15_000 }))
      await step('its turn', page.getByText(new RegExp(`^(${reader.map((l) => l.pageManage.rotateRight).join('|')})$`)).filter({ visible: true }).first().click({ timeout: 15_000 }))
      const isUnsaved = () => page.evaluate((i) => window.__khTest.bookViewStore.unsavedTabIds().includes(i), tab)
      await waitFor('unsaved', isUnsaved, 15_000)
      await page.keyboard.press('Control+KeyS')
      await waitFor('saved, or asked where', async () => !(await isUnsaved()) || await page.evaluate(() => window.__rigSavesAs > 0), 30_000)
      return { tab, isUnsaved: await isUnsaved(), asked: await page.evaluate(() => window.__rigSavesAs), turn: (await readPdf(file))[0].turn }
    }
    const hadFolder = await page.evaluate(() => window.__khTest.settingsStore.hebrewBooksLocalFolder)
    try {
      const inFolder = await turnAndSave(path.dirname(file))
      must(!inFolder.isUnsaved && inFolder.asked === 0 && inFolder.turn === (before + 90) % 360, `in the reader's folder: ${JSON.stringify(inFolder)}, the page was turned ${before}`)
      must(await page.evaluate((i) => window.__khTest.tabStore.tabs.find((one) => one.id === i).localFileHbBookId, inFolder.tab) === '123', 'the tab left its book')
      await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), inFolder.tab)
      const inCache = await turnAndSave(path.join(path.dirname(file), 'ספרים'))
      must(inCache.isUnsaved && inCache.asked === 1 && inCache.turn === inFolder.turn, `in the cache: ${JSON.stringify(inCache)}`)
      await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), inCache.tab)
      await page.locator('.dlg-btn[data-answer="confirm"]:visible').click({ timeout: 15_000 })
      await waitFor('the tab closed', async () => !(await isOpen(inCache.tab)), 15_000)
      return `turned ${before} -> ${inFolder.turn} in the book's file; asked where for the cache's`
    } finally {
      await page.evaluate((folder) => { window.__khTest.settingsStore.hebrewBooksLocalFolder = folder; if (window.__rigRealAction) window.__webviewAction = window.__rigRealAction }, hadFolder)
    }
  }, 120_000)
}
