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
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'

const frontendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SAMPLE = 'word-math/math-v2.pdf'
const sleep = (ms) => new Promise((go) => setTimeout(go, ms))
/** What failed is told with the step it was. */
const step = (name, work) => work.catch((error) => { throw new Error(`${name}: ${error.message}`) })
const must = (is, why) => { if (!is) throw new Error(why) }

/** A file of `count` pages, each told by its width: 501, 502...; `apart`: bytes between one page and the next. The pages in tens, as a tree: one far in is not read at the opening. */
function writePages(file, count, apart = 0, contents = []) {
  const tens = Math.ceil(count / 10), first = 3 + tens
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${count} /Kids [${Array.from({ length: tens }, (_, i) => `${i + 3} 0 R`).join(' ')}] >>`,
    ...Array.from({ length: tens }, (_, ten) => {
      const pages = Array.from({ length: Math.min(10, count - ten * 10) }, (_, i) => `${first + ten * 10 + i} 0 R`)
      return `<< /Type /Pages /Parent 2 0 R /Count ${pages.length} /Kids [${pages.join(' ')}] >>`
    }),
    ...Array.from({ length: count }, (_, i) => `<< /Type /Page /Parent ${3 + Math.floor(i / 10)} 0 R /MediaBox [0 0 ${501 + i} 700] /Resources << >> >>`)]
  // the contents list: `contents`, each [title, page, those under it]
  const listAt = objects.length + 1, entry = (list, parent) => {
    const numbers = list.map(() => objects.push('')), ref = (n) => `${n} 0 R`
    list.forEach(([title, at, under = []], i) => {
      const inner = under.length ? entry(under, numbers[i]) : null
      objects[numbers[i] - 1] = `<< /Title (${title}) /Parent ${ref(parent)} /Dest [${ref(first + at - 1)} /Fit]${i ? ` /Prev ${ref(numbers[i - 1])}` : ''}${i + 1 < list.length ? ` /Next ${ref(numbers[i + 1])}` : ''}${inner ? ` /First ${ref(inner[0])} /Last ${ref(inner.at(-1))} /Count ${inner.length}` : ''} >>`
    })
    return numbers
  }
  if (contents.length) {
    objects.push('')
    const all = entry(contents, listAt)
    objects[listAt - 1] = `<< /Type /Outlines /First ${all[0]} 0 R /Last ${all.at(-1)} 0 R /Count ${all.length} >>`
    objects[0] = `<< /Type /Catalog /Pages 2 0 R /Outlines ${listAt} 0 R >>`
  }
  let text = '%PDF-1.7\n'
  const places = objects.map((object, i) => { const at = text.length; text += `${i + 1} 0 obj\n${object}\nendobj\n${apart && i + 1 >= first ? `%${'-'.repeat(apart)}\n` : ''}`; return at })
  const table = text.length
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`
  fs.writeFileSync(file, text, 'latin1')
}

/** Each page's turn, and the texts of the notes on them, as the file on the disk has them. */
async function readPdf(file) {
  const document = await getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 }).promise
  try {
    const pages = []
    for (let i = 1; i <= document.numPages; i++) {
      const page = await document.getPage(i)
      pages.push({ turn: page.rotate, width: page.view[2], notes: (await page.getAnnotations()).map((one) => one.contentsObj?.str).filter(Boolean), drawings: (await page.getAnnotations()).filter((one) => one.subtype === 'Ink').length, texts: (await page.getAnnotations()).filter((one) => one.subtype === 'FreeText').map((one) => one.contentsObj?.str) })
    }
    return pages
  } finally { await document.loadingTask.destroy() }
}

export async function runPdfUnsaved({ page, check: checkOne, waitFor, root, connectAgain, closeByX, localFileHost = null, holdService = null }) {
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
  /** What a failed check left behind is taken away, so that one fault is one red: what was held is let go, the questions answered, the tabs closed. */
  async function tidyUp() {
    await page.evaluate(() => {
      window.__rigHeld?.release(); window.__rigBuilds?.give()
      if (window.__rigFetch) window.fetch = window.__rigFetch
      window.__khTest.bookViewStore.longWait = null
    })
    for (let i = 0; i < 10; i++) {
      const isUp = await dialog.count() > 0
      if (isUp) await page.locator('.dlg-btn[data-answer="confirm"]:visible, .dlg-btn:visible').first().click({ timeout: 5_000 })
      else if (await page.evaluate(() => { const { tabStore: store } = window.__khTest, open = store.tabs.filter((one) => one.route !== '/'); store.closeTabs(open.map((one) => one.id)); return open.length === 0 })) return
      await sleep(300)
    }
  }
  const check = (name, fn, timeoutMs) => checkOne(name, async () => {
    try { return await fn() } catch (error) { await tidyUp().catch((left) => console.log(`tidying up after "${name}": ${left.message}`)); throw error }
  }, timeoutMs)
  /**
   * `work` with the page at another size, by `size(width, height)`, and then its window's own again. In the app no size was given (`viewportSize` is null), and only the
   * connection that set one takes it back: set by page.setViewportSize it stayed 320x240 for all that came after (Windows, run 52069751007).
   */
  async function inSizes(work) {
    const own = page.viewportSize(), devTools = own ? null : await page.context().newCDPSession(page)
    try {
      return await work((width, height) => own ? page.setViewportSize({ width, height }) : devTools.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false }))
    } finally {
      if (own) await page.setViewportSize(own)
      else { await devTools.send('Emulation.clearDeviceMetricsOverride'); await devTools.detach() }
    }
  }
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
  const saveOrganizer = () => inOrganizer((window) => step('its save', button(window, organizer.map((l) => l.save)).click({ timeout: 15_000 })))
  const isOpen = (id) => page.evaluate((i) => window.__khTest.tabStore.tabs.some((one) => one.id === i), id)

  /** The file opened, and its first page drawn. */
  async function open() {
    const tab = await page.evaluate((p) => window.__khTest.openLocalFile(p), file)
    must(tab, 'no tab opened')
    await waitFor('the page drawn', () => page.evaluate(() => !!document.querySelector('.pdfViewer .page[data-page-number="1"] canvas')), 60_000)
    return tab
  }
  /** A note's box opened on the first page, `down` from its top, and `text` typed in it. */
  async function typeNote(text, down = 60) {
    await step('the note tool', button(page, reader.map((l) => l.notes.tool)).click({ timeout: 15_000 }))
    const box = await page.locator('.pdfViewer .page[data-page-number="1"]').boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + down)
    await page.locator('.kk-note-box textarea').fill(text, { timeout: 15_000 })
  }
  async function addNote(text, down) { await typeNote(text, down); await page.keyboard.press('Enter') }
  async function drawLine() {
    await page.evaluate(() => { window.__khPdfViewer.annotationEditorMode = { mode: 15 } })       // (ink)
    await page.locator('.pdfViewer .page[data-page-number="1"] .annotationEditorLayer.inkEditing').waitFor({ timeout: 15_000 })
    const box = await page.locator('.pdfViewer .page[data-page-number="1"]').boundingBox()
    await page.mouse.move(box.x + 80, box.y + 220)
    await page.mouse.down()
    for (let i = 1; i <= 8; i++) await page.mouse.move(box.x + 80 + i * 12, box.y + 220 + (i % 2) * 14)
    await page.mouse.up()
  }
  /** The file opened, a note `text` put on its first page, and the page turned in the organizer. */
  async function change(text) {
    const tab = await open()
    await addNote(text)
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

  /** The writes of the file wait till `release`. */
  const holdWrites = () => page.evaluate(() => {
    const real = window.__webviewAction, held = window.__rigHeld = { writes: 0 }
    const gate = new Promise((go) => { held.release = () => { window.__webviewAction = real; go() } })
    window.__webviewAction = async (name, args) => {
      if (/^writePdf/.test(name)) { held.writes++; await gate }
      return real(name, args)
    }
  })
  const heldWrites = () => page.evaluate(() => window.__rigHeld.writes)
  const release = () => page.evaluate(() => window.__rigHeld.release())
  const isUnsaved = (tab) => page.evaluate((i) => window.__khTest.bookViewStore.unsavedTabIds().includes(i), tab)
  const saveKey = async () => { await page.keyboard.press('Control+s') }

  await check('PDF: a note and a drawing made while the save writes stay, unsaved, and the next save has them', async () => {
    const tab = await open()
    await addNote('לפני השמירה', 60)
    await holdWrites()
    await saveKey()
    await waitFor('the save writing', async () => await heldWrites() === 1, 30_000)
    await addNote('בזמן השמירה', 160)
    await drawLine()
    await release()
    await waitFor('the first note in the file', async () => (await readPdf(file))[0].notes.includes('לפני השמירה'), 30_000)
    await sleep(3000)                                    // (a reopening of the file would be over)
    const [first] = await readPdf(file)
    must(!first.notes.includes('בזמן השמירה') && first.drawings === 0, `the first save holds what came after it: ${JSON.stringify(first)}`)
    must(await isUnsaved(tab), 'the file counts as saved')
    await page.evaluate(() => { window.__khPdfViewer.annotationEditorMode = { mode: 0 } })
    await saveKey()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    const [second] = await readPdf(file)
    must(['לפני השמירה', 'בזמן השמירה'].every((one) => second.notes.filter((note) => note === one).length === 1) && second.drawings === 1, `the file after the second save: ${JSON.stringify(second)}`)
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 30_000)
    return `notes ${JSON.stringify(second.notes)}, ${second.drawings} drawing`
  }, 180_000)

  await check('PDF: a note still being typed when the save ends stays in its box', async () => {
    const tab = await open()
    await addNote('שמורה', 260)
    await holdWrites()
    await saveKey()
    await waitFor('the save writing', async () => await heldWrites() === 1, 30_000)
    await typeNote('באמצע הכתיבה', 360)
    await release()
    await waitFor('the note in the file', async () => (await readPdf(file))[0].notes.includes('שמורה'), 30_000)
    await sleep(3000)
    must(await page.locator('.kk-note-box textarea').inputValue({ timeout: 1000 }) === 'באמצע הכתיבה', 'the box is empty')
    await page.keyboard.press('Enter')
    await saveKey()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    const [{ notes }] = await readPdf(file)
    must(['שמורה', 'באמצע הכתיבה'].every((one) => notes.filter((note) => note === one).length === 1), `the notes in the file: ${JSON.stringify(notes)}`)
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 30_000)
    return JSON.stringify(notes)
  }, 180_000)

  await check('PDF: undone after a save that went on beside it, all of it: unsaved still, and the next save gives the file back what it held', async () => {
    const before = await readPdf(file), tab = await open()
    await addNote('יוחזר', 460)
    await holdWrites()
    await saveKey()
    await waitFor('the save writing', async () => await heldWrites() === 1, 30_000)
    await addNote('יוחזר גם', 560)
    await release()
    await waitFor('the note in the file', async () => (await readPdf(file))[0].notes.includes('יוחזר'), 30_000)
    await sleep(2000)
    for (let i = 0; i < 2; i++) await page.keyboard.press('Control+z')
    await waitFor('both notes undone', async () => await page.locator('.kk-note-bubble').count() === before[0].notes.length, 10_000)
    must(await isUnsaved(tab), 'counts as saved, and the file has the note')
    await saveKey()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    must(JSON.stringify(await readPdf(file)) === JSON.stringify(before), `the file: ${JSON.stringify(await readPdf(file))}, was ${JSON.stringify(before)}`)
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 30_000)
    return `${before[0].notes.length} notes, as before`
  }, 180_000)

  await check('PDF: a note made while the saved file is being opened again stays', async () => {
    const tab = await open()
    await addNote('לפני הפתיחה', 460)
    // the file opened again waits at its first bytes
    await page.evaluate(() => {
      const real = window.fetch, held = window.__rigOpening = { isAsked: false }
      const gate = new Promise((go) => { held.release = () => { window.fetch = real; go() } })
      window.fetch = async (...call) => { if (String(call[0]?.url ?? call[0]).includes('kk-saved=')) { held.isAsked = true; await gate } return real(...call) }
    })
    await saveKey()
    await waitFor('the file being opened again', () => page.evaluate(() => window.__rigOpening.isAsked), 30_000)
    await addNote('בזמן הפתיחה', 560)
    await page.evaluate(() => window.__rigOpening.release())
    await sleep(3000)
    must(await isUnsaved(tab), 'the file counts as saved')
    must(!(await readPdf(file))[0].notes.includes('בזמן הפתיחה'), 'the note is in the file already')
    await saveKey()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    const [{ notes }] = await readPdf(file)
    must(['לפני הפתיחה', 'בזמן הפתיחה'].every((one) => notes.filter((note) => note === one).length === 1), `the notes in the file: ${JSON.stringify(notes)}`)
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 30_000)
    return `${notes.length} notes`
  }, 180_000)

  /** The document made of the pages (after the one of the pages taken out) waits before it is given: PDF.js's extractPages. */
  const holdBuild = () => page.evaluate(() => {
    const doc = window.__khPdfViewer.pdfDocument, real = doc.extractPages, held = window.__rigBuilding = { builds: 0 }
    const gate = new Promise((go) => { held.release = go })
    doc.extractPages = async function (...how) { const at = ++held.builds, made = await real.apply(this, how); if (at === 2) await gate; return made }
  })
  const pageCount = async () => (await readPdf(file)).length

  await check('PDF: a note made while pages are deleted stays', async () => {
    const pages = await pageCount(), tab = await open()
    must(pages > 1, `a file of ${pages} page`)
    await holdBuild()
    await page.evaluate((last) => { const { pageEdits } = window.__khPdfPages; pageEdits.selectPage(last, true); void pageEdits.remove() }, pages)
    await waitFor('the pages being made', () => page.evaluate(() => window.__rigBuilding.builds > 1), 30_000)
    await addNote('בזמן המחיקה', 660)
    await page.evaluate(() => window.__rigBuilding.release())
    await waitFor('the page deleted', () => page.evaluate((count) => window.__khPdfViewer.pdfDocument?.numPages === count, pages - 1), 30_000)
    await saveKey()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    const all = await readPdf(file)
    must(all.length === pages - 1 && all[0].notes.filter((note) => note === 'בזמן המחיקה').length === 1, `the file: ${all.length} pages, ${JSON.stringify(all[0].notes)}`)
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 30_000)
    return `${pages} pages, then ${all.length}; the note is there`
  }, 180_000)

  await check('PDF: a note still in its box when the organizer saves is saved; the viewer takes no input meanwhile, and says so when it takes long', async () => {
    const tab = await open()
    await turnFirst()
    await waitFor('unsaved', () => isUnsaved(tab), 10_000)
    await typeNote('עדיין בתיבה', 200)
    await holdWrites()
    await saveOrganizer()
    await waitFor('the organizer writing', async () => await heldWrites() === 1, 30_000)
    const bubbles = () => page.locator('.kk-note-bubble').count()
    const were = await bubbles()
    await page.locator('.pdf-reader-wait').waitFor({ timeout: 5_000 })
    // (what a user would try: the note's tool, a click on the page, undo)
    await page.keyboard.press('Alt+n')
    const box = await page.locator('.pdfViewer .page[data-page-number="1"]').boundingBox()
    await page.mouse.click(box.x + 200, box.y + 300)
    await page.keyboard.press('Control+z')
    must(await page.locator('.kk-note-box').count() === 0 && await bubbles() === were, 'something was made or undone in the document that is given up')
    await release()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    await page.locator('.pdf-reader-wait').waitFor({ state: 'detached', timeout: 10_000 })
    must((await readPdf(file))[0].notes.filter((note) => note === 'עדיין בתיבה').length === 1, `the notes in the file: ${JSON.stringify((await readPdf(file))[0].notes)}`)
    await addNote('אחריה', 420)                          // the viewer takes input again
    must(await isUnsaved(tab), 'the note after it was not made')
    await saveKey()
    await waitFor('saved again', async () => !(await isUnsaved(tab)), 30_000)
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 30_000)
    return 'saved from its box'
  }, 180_000)

  // (the host's Save dialog stood in for: SavePdfAs in LocalFileHandler.cs copies the file and writes the section into the copy)
  await page.exposeFunction('__rigSaveAs', (from, to, offset, tail) => {
    const was = fs.readFileSync(from)
    fs.writeFileSync(to, tail ? Buffer.concat([was.subarray(0, offset), Buffer.from(tail, 'base64')]) : was)
  })
  await check('PDF: a note made while Save As writes stays, unsaved, in the new file', async () => {
    const copy = path.join(root, 'עותק.pdf'), before = fs.readFileSync(file), tab = await open()
    await addNote('בעותק', 500)
    await page.evaluate((to) => {
      const real = window.__webviewAction, held = window.__rigHeld = { writes: 0 }
      const gate = new Promise((go) => { held.release = () => { window.__webviewAction = real; go() } })
      window.__webviewAction = async (name, args) => {
        if (name !== 'savePdfAs') return real(name, args)
        await window.__rigSaveAs(args.sourcePath, to, args.offset, args.tail)
        held.writes++
        await gate
        return { filePath: to, fileName: to.split(/[\\/]/).pop() }
      }
    }, copy)
    await page.keyboard.press('Control+Shift+s')
    await waitFor('the copy written', async () => await heldWrites() === 1, 30_000)
    await addNote('אחרי העותק', 580)
    await release()
    await waitFor('the tab on the copy', () => page.evaluate(([i, to]) => window.__khTest.tabStore.tabs.find((one) => one.id === i).localFilePath === to, [tab, copy]), 30_000)
    await sleep(2000)
    must(await isUnsaved(tab), 'the new file counts as saved')
    await saveKey()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    const [{ notes }] = await readPdf(copy)
    must(['בעותק', 'אחרי העותק'].every((one) => notes.filter((note) => note === one).length === 1), `the notes in the copy: ${JSON.stringify(notes)}`)
    must(before.equals(fs.readFileSync(file)), 'the first file changed')
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 30_000)
    return `${notes.length} notes in the copy, the first file as it was`
  }, 180_000)

  await check('PDF: pages deleted while a save writes: deleted once it is over, the pages selected still', async () => {
    fs.copyFileSync(path.join(frontendDir, '..', 'FastDocView', 'test-data', SAMPLE), file)
    const pages = await pageCount(), tab = await open()
    must(pages > 1, `a file of ${pages} page`)
    await addNote('נשמרת לפני', 60)
    await holdWrites()
    await saveKey()
    await waitFor('the save writing', async () => await heldWrites() === 1, 30_000)
    await page.evaluate((last) => { const { pageEdits } = window.__khPdfPages; pageEdits.selectPage(last, true); void pageEdits.remove() }, pages)
    await release()
    await waitFor('the page deleted', () => page.evaluate((count) => window.__khPdfViewer.pdfDocument?.numPages === count, pages - 1), 30_000)
    must((await readPdf(file)).length === pages && await isUnsaved(tab), 'the deletion is in the file, or counts as saved')
    await saveKey()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    const all = await readPdf(file)
    must(all.length === pages - 1 && all[0].notes.filter((note) => note === 'נשמרת לפני').length === 1, `the file: ${all.length} pages, ${JSON.stringify(all[0].notes)}`)
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 30_000)
    return `${pages} pages, then ${all.length}`
  }, 180_000)

  const fresh = () => fs.copyFileSync(path.join(frontendDir, '..', 'FastDocView', 'test-data', SAMPLE), file)
  await check('PDF: "Don\'t save" on two tabs and the file gone meanwhile: both close', async () => {
    fresh()
    const other = await page.evaluate(() => window.__khTest.tabStore.openTab({ route: '/settings', title: 'other' }).id)
    const tab = await open()
    await addNote('נעלם', 200)
    await waitFor('unsaved', () => isUnsaved(tab), 10_000)
    fs.renameSync(file, `${file}.away`)
    try {
      await page.evaluate((all) => window.__khTest.tabStore.closeTabs(all), [tab, other])
      await page.locator('.dlg-btn[data-answer="confirm"]:visible').click({ timeout: 15_000 })
      await waitFor('both closed', async () => !(await isOpen(tab)) && !(await isOpen(other)), 15_000)
    } finally { fs.renameSync(`${file}.away`, file) }
    return 'closed'
  }, 180_000)

  const closeTab = async (tab) => {
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 30_000)
  }

  await check('PDF: pages turned in the organizer stay so, unsaved, when a note is saved in the viewer', async () => {
    fresh()
    const [{ turn }] = await readPdf(file), tab = await open()
    await turnFirst()
    await waitFor('unsaved', () => isUnsaved(tab), 10_000)
    await addNote('בצד הסידור', 200)
    await saveKey()
    await waitFor('the note in the file', async () => (await readPdf(file))[0].notes.includes('בצד הסידור'), 30_000)
    await sleep(2500)
    must(await isUnsaved(tab), 'the turned page counts as saved')
    must((await readPdf(file))[0].turn === turn, 'the page is turned in the file already')
    await saveOrganizer()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    const [after] = await readPdf(file)
    must(after.turn === (turn + 90) % 360 && after.notes.filter((note) => note === 'בצד הסידור').length === 1, `the file: turned ${after.turn}, notes ${JSON.stringify(after.notes)}`)
    await closeTab(tab)
    return `turned ${after.turn}, with the note`
  }, 180_000)

  await check('PDF: a note unsaved and a new tab opened (Ctrl+T): asked first; Cancel stays at the note, "Save" has it in the file', async () => {
    fresh()
    const tab = await open()
    await addNote('ולשונית חדשה', 200)
    await waitFor('unsaved', () => isUnsaved(tab), 10_000)
    await page.keyboard.press('Control+t')
    await step('the question', page.locator('.dlg-btn[data-answer="cancel"]:visible').click({ timeout: 10_000 }))
    must(await isUnsaved(tab) && await page.evaluate(() => window.__khTest.tabStore.activeTabId) === tab, 'the note is not there after Cancel')
    must(await page.locator('.kk-note-bubble').count() > 0, 'the note is not drawn')
    await page.keyboard.press('Control+t')
    await page.locator('.dlg-btn[data-answer="extra"]:visible').click({ timeout: 10_000 })
    await waitFor('the new tab shown', () => page.evaluate((i) => window.__khTest.tabStore.activeTabId !== i, tab), 30_000)
    const [{ notes }] = await readPdf(file)
    must(notes.includes('ולשונית חדשה'), `the notes in the file: ${JSON.stringify(notes)}`)
    await page.evaluate(() => { const { tabStore } = window.__khTest; tabStore.closeTabs(tabStore.tabs.map((one) => one.id)) })
    return JSON.stringify(notes)
  }, 60_000)

  await check('PDF: a note still in its box counts as unsaved: closed by a key, it is asked about', async () => {
    fresh()
    const tab = await open()
    await typeNote('עוד לא סגורה', 200)
    must(await isUnsaved(tab), 'counts as saved')
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await page.locator('.dlg-btn[data-answer="extra"]:visible').click({ timeout: 5_000 })
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 30_000)
    must((await readPdf(file))[0].notes.includes('עוד לא סגורה'), 'the note is not in the file')
    return 'asked, saved with the note'
  }, 180_000)

  await check('PDF: a text still being typed on the page counts as unsaved', async () => {
    fresh()
    const tab = await open()
    await page.evaluate(() => { window.__khPdfViewer.annotationEditorMode = { mode: 3 } })       // (a text on the page)
    const box = await page.locator('.pdfViewer .page[data-page-number="1"]').boundingBox()
    await page.mouse.click(box.x + 300, box.y + 250)
    await page.locator('.freeTextEditor .internal[contenteditable="true"]').waitFor({ timeout: 15_000 })
    await page.keyboard.type('typed', { delay: 20 })
    must(await isUnsaved(tab), 'counts as saved')
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await page.locator('.dlg-btn[data-answer="extra"]:visible').click({ timeout: 5_000 })
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 30_000)
    must((await readPdf(file))[0].texts.includes('typed'), 'the text is not in the file')
    return 'asked, saved with the text'
  }, 180_000)

  // ── What is done to one document at the same time ──
  /** What PDF.js builds from the document shown now (`name`: saveDocument, extractPages) is given back only at `giveBuilds`; one asked for meanwhile ends after it. */
  const holdBuilds = (name) => page.evaluate((method) => {
    const doc = window.__khPdfViewer.pdfDocument, real = doc[method], held = window.__rigBuilds = { count: 0 }
    const gate = new Promise((go) => { held.give = () => { delete doc[method]; go() } })
    doc[method] = async function (...args) { 
      if (held.count++ > 0) { await gate; await new Promise((go) => setTimeout(go, 100)); return real.apply(this, args) }
      const built = await real.apply(this, args)
      await gate
      return built
    }
  }, name)
  const heldBuilds = (count = 1) => waitFor('it being built', () => page.evaluate((wanted) => window.__rigBuilds.count >= wanted, count), 30_000)
  const giveBuilds = () => page.evaluate(() => window.__rigBuilds.give())
  const pagesShown = () => page.evaluate(() => window.__khPdfViewer.pdfDocument?.numPages)

  await check('PDF: a page cut and pasted, Ctrl+S while the paste is made: the page is in the file', async () => {
    fresh()
    const pages = (await readPdf(file)).length, tab = await open()
    await page.evaluate((last) => { const { pageEdits } = window.__khPdfPages; pageEdits.selectPage(last, true); void pageEdits.cut() }, pages)
    await waitFor('the page cut', async () => await pagesShown() === pages - 1, 30_000)
    await holdBuilds('extractPages')
    await page.evaluate(() => { void window.__khPdfPages.pageEdits.paste(0) })
    await heldBuilds()
    await saveKey()
    await sleep(500)
    await giveBuilds()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    must(await pagesShown() === pages && (await readPdf(file)).length === pages, `${await pagesShown()} pages shown, ${(await readPdf(file)).length} in the file, of ${pages}`)
    await closeTab(tab)
    return `${pages} pages`
  }, 180_000)

  await check('PDF: a drawing is still unsaved after a save that failed, also when the recovery draft was being made', async () => {
    fresh()
    const tab = await open()
    await holdBuilds('saveDocument')
    await drawLine()
    await page.evaluate(() => { window.__khPdfViewer.annotationEditorMode = { mode: 0 } })
    await heldBuilds()                                    // (the draft's, 3 s after the change)
    await page.evaluate(() => {
      const write = window.__webviewAction
      window.__rigFails = 0
      window.__webviewAction = async (name, args) => { if (!/^writePdf/.test(name)) return write(name, args); window.__rigFails++; window.__webviewAction = write; return { ok: false, error: 'the disk is full' } }
    })
    await saveKey()
    await sleep(500)
    await giveBuilds()
    await waitFor('the save failed', () => page.evaluate(() => window.__rigFails === 1), 30_000)
    await sleep(1000)
    must(await isUnsaved(tab), 'counts as saved')
    await saveKey()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    must((await readPdf(file))[0].drawings === 1, 'the drawing is not in the file')
    await closeTab(tab)
    return 'unsaved, and saved by the next'
  }, 180_000)

  await check('PDF: the organizer closed while it writes: the viewer is free again, and shows the file', async () => {
    fresh()
    const [{ turn }] = await readPdf(file), tab = await open()
    await turnFirst()
    await waitFor('unsaved', () => isUnsaved(tab), 10_000)
    await holdWrites()
    await saveOrganizer()
    await waitFor('the organizer writing', async () => await heldWrites() === 1, 30_000)
    await page.evaluate(() => window.__khTest.allHostWindows().find((one) => one.document.querySelector('.card[data-index="0"]')).close())
    await isGone()
    must(asksOfBrowser === 0, 'the browser asked, which stops both windows of the app')
    await release()
    await waitFor('the page turned in the file', async () => (await readPdf(file))[0].turn === (turn + 90) % 360, 30_000)
    await waitFor('the viewer free', () => page.evaluate(() => !document.querySelector('.pdf-reader').inert), 15_000)
    must(await page.evaluate(async () => (await window.__khPdfViewer.pdfDocument.getPage(1)).rotate) === (turn + 90) % 360, 'the viewer shows the file as it was')
    must(!(await isUnsaved(tab)), 'counts as unsaved')
    await closeTab(tab)
    return 'free, the file shown'
  }, 180_000)

  await check('PDF: the recovery draft kept after a save fits the file as it is now', async () => {
    fresh()
    const tab = await open()
    await addNote('בקובץ', 60)
    await holdWrites()
    await saveKey()
    await waitFor('the save writing', async () => await heldWrites() === 1, 30_000)
    await addNote('בטיוטה', 160)
    await sleep(3500)                                     // (the draft's first time, 3 s after the change, goes by while it writes)
    await release()
    await waitFor('the first note in the file', async () => (await readPdf(file))[0].notes.includes('בקובץ'), 30_000)
    const drafts = () => page.evaluate(async (path) => {
      const db = await new Promise((done, fail) => { const asked = indexedDB.open('app-pdf-drafts'); asked.onsuccess = () => done(asked.result); asked.onerror = () => fail(asked.error) })
      if (!db.objectStoreNames.length) return []
      const all = await new Promise((done) => { const asked = db.transaction(db.objectStoreNames[0]).objectStore(db.objectStoreNames[0]).getAll(); asked.onsuccess = () => done(asked.result) })
      db.close()
      return all.flat().filter((one) => one.filePath === path).map((one) => one.length)
    }, file)
    await waitFor('a draft of the file as it is', async () => (await drafts()).includes(fs.statSync(file).size), 6_000)
      .catch(async (error) => { throw new Error(`${error.message}: drafts of ${JSON.stringify(await drafts())} bytes, the file has ${fs.statSync(file).size}`) })
    await saveKey()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    await closeTab(tab)
    return 'fits'
  }, 180_000)

  const widths = async () => (await readPdf(file)).map((one) => one.width - 500).join()
  const shownWidths = () => page.evaluate(async () => { const doc = window.__khPdfViewer.pdfDocument, all = []; for (let i = 1; i <= doc.numPages; i++) all.push((await doc.getPage(i)).view[2] - 500); return all.join() })

  await check('PDF: page edits asked for while a save writes are of the pages chosen then', async () => {
    writePages(file, 6)
    const tab = await open()
    await addNote('נשמרת', 60)
    await holdWrites()
    await saveKey()
    await waitFor('the save writing', async () => await heldWrites() === 1, 30_000)
    // page 2 deleted, then page 5 only ticked
    await page.evaluate(() => { const { pageEdits } = window.__khPdfPages; pageEdits.selectPage(2, true); void pageEdits.remove(); pageEdits.selectPage(5, true) })
    await release()
    await waitFor('it is done', () => page.evaluate(() => !window.__khPdfPages.pageEdits.busy.value), 30_000)
    must(await shownWidths() === '1,3,4,5,6', `deleted 2 of 6: ${await shownWidths()}`)
    await page.evaluate(() => { const { pageEdits } = window.__khPdfPages; pageEdits.selectPage(3, true); return pageEdits.copy() })
    await page.evaluate(() => window.__khPdfPages.pageEdits.paste(4))
    must(await shownWidths() === '1,3,4,5,4,6', `4 put after 5: ${await shownWidths()}`)
    await saveKey()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    must(await widths() === '1,3,4,5,4,6', `the file: ${await widths()}`)
    await closeTab(tab)
    return await widths()
  }, 180_000)

  await check('PDF: pages turned in the organizer stay so when pages are deleted and brought back in the panel', async () => {
    writePages(file, 5)
    const tab = await open()
    await turnFirst()
    await waitFor('unsaved', () => isUnsaved(tab), 10_000)
    const cards = () => page.evaluate(() => { const one = window.__khTest.allHostWindows().find((w) => w !== window && w.document.querySelector('.card')); return one ? one.document.querySelectorAll('.card').length : 0 })
    await page.evaluate(() => { const { pageEdits } = window.__khPdfPages; pageEdits.selectPage(2, true); return pageEdits.remove() })
    await waitFor('gone from the organizer', async () => await cards() === 4, 10_000).catch(async (error) => { throw new Error(`${error.message}: ${await cards()} pages`) })
    await page.evaluate(() => window.__khPdfPages.pageEdits.undo())
    await waitFor('back in the organizer', async () => await cards() === 5, 10_000)
    await page.evaluate(() => { const { pageEdits } = window.__khPdfPages; pageEdits.selectPage(4, true); return pageEdits.remove() })
    await waitFor('gone from the organizer', async () => await cards() === 4, 10_000)
    must((await readPdf(file)).length === 5, 'the file was written')
    await saveOrganizer()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    must(await widths() === '1,2,3,5' && (await readPdf(file)).map((one) => one.turn).join() === '90,0,0,0', `the file: ${await widths()}, turned ${(await readPdf(file)).map((one) => one.turn)}`)
    await closeTab(tab)
    return `${await widths()}, the first turned`
  }, 180_000)

  await check('PDF: "Don\'t save" while a page edit is made that never ends: the tab closes, the file as it was', async () => {
    writePages(file, 4)
    const other = await page.evaluate(() => window.__khTest.tabStore.openTab({ route: '/settings', title: 'other' }).id), tab = await open()
    await holdBuilds('extractPages')
    await page.evaluate(() => { const { pageEdits } = window.__khPdfPages; pageEdits.selectPage(2, true); void pageEdits.rotate(90) })
    await heldBuilds()
    await addNote('מוותרים עליה', 60)
    await saveKey()                                       // (waits behind it)
    await page.evaluate((all) => window.__khTest.tabStore.closeTabs(all), [tab, other])
    await page.locator('.dlg-btn[data-answer="confirm"]:visible').click({ timeout: 10_000 })
    await waitFor('both closed', async () => !(await isOpen(tab)) && !(await isOpen(other)), 10_000)
    await sleep(1500)
    const all = await readPdf(file)
    must(all.length === 4 && all.every((one) => one.turn === 0 && one.notes.length === 0), `the file: ${JSON.stringify(all)}`)
    return 'closed, nothing written'
  }, 180_000)

  await check('PDF: a part of the file that cannot be read while it is saved: told, and the next save works', async () => {
    writePages(file, 200, 40_000)
    // the part in the middle of the file, where a page in its middle is
    await page.evaluate((middle) => {
      const real = window.__rigFetch = window.fetch
      window.fetch = (address, options, ...rest) => {
        const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(options?.headers?.Range ?? '') ?? []
        return Number(from) <= middle && middle <= Number(to) ? Promise.reject(new TypeError('no way to the file')) : real(address, options, ...rest)
      }
    }, Math.floor(fs.statSync(file).size / 2))
    const tab = await open()
    await addNote('חלק חסר', 60)
    await saveKey()
    await waitFor('the failure told', async () => (await page.locator('body').innerText()).includes('no way to the file'), 20_000)
    must(await isUnsaved(tab), 'counts as saved')
    await page.evaluate(() => { window.fetch = window.__rigFetch })
    await saveKey()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 60_000)
    must((await readPdf(file))[0].notes.includes('חלק חסר'), 'the note is not in the file')
    await closeTab(tab)
    return 'told, then saved'
  }, 180_000)

  await check('PDF: the organizer closed while its save waits: it is saved, then closes, with no question', async () => {
    writePages(file, 3)
    const tab = await open()
    await addNote('לפניה', 60)
    await turnFirst()
    await holdWrites()
    await saveKey()
    await waitFor('the save writing', async () => await heldWrites() === 1, 30_000)
    await saveOrganizer()
    await pressX()
    await sleep(500)
    must(await organizersOpen() === 1, 'closed before it was saved')
    await release()
    await isGone()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    const [first] = await readPdf(file)
    must(first.turn === 90 && first.notes.length === 1, `the file: ${JSON.stringify(first)}`)
    await closeTab(tab)
    return 'saved, closed'
  }, 180_000)

  await check('PDF: pages deleted, saved, and then brought back by "Undo"', async () => {
    writePages(file, 4)
    const tab = await open()
    await page.evaluate(() => { const { pageEdits } = window.__khPdfPages; pageEdits.selectPage(2, true); return pageEdits.remove() })
    await saveKey()
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    must(await widths() === '1,3,4', `the file: ${await widths()}`)
    await page.evaluate(() => window.__khPdfPages.pageEdits.undo())
    must(await shownWidths() === '1,2,3,4', `shown: ${await shownWidths()}`)
    await saveKey()
    await waitFor('saved again', async () => !(await isUnsaved(tab)), 30_000)
    must(await widths() === '1,2,3,4', `the file: ${await widths()}`)
    await closeTab(tab)
    return await widths()
  }, 180_000)

  await check('PDF: pages deleted and brought back by "Undo", saved in between or not, or cut and pasted: the contents list is as it was, each entry on its page', async () => {
    const contents = [['one', 1, [['one b', 2], ['one c', 3]]], ['four', 4, [['four a', 4]]], ['five', 5]]
    const inFile = async () => {
      const document = await getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 }).promise
      const read = (list) => Promise.all(list.map(async ({ title, dest, items }) => { const at = dest ? await document.getPageIndex(dest[0]) + 1 : null; return items.length ? [title, at, await read(items)] : [title, at] }))
      try { return JSON.stringify(await read(await document.getOutline() ?? [])) } finally { await document.loadingTask.destroy() }
    }
    for (const way of ['saved', 'not saved', 'cut']) {
      writePages(file, 5, 0, contents)
      must(await inFile() === JSON.stringify(contents), `the check's own file: ${await inFile()}`)
      const tab = await open()
      await sleep(500)
      if (way === 'not saved') await addNote('לפני כן', 60)
      await page.evaluate((cut) => { const { pageEdits } = window.__khPdfPages; pageEdits.selectPage(1, true); pageEdits.selectPage(3, true); return cut ? pageEdits.cut() : pageEdits.remove() }, way === 'cut')
      if (way === 'saved') {
        await saveKey()
        await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
      }
      await page.evaluate((cut) => cut ? window.__khPdfPages.pageEdits.paste(3) : window.__khPdfPages.pageEdits.undo(), way === 'cut')
      await sleep(500)
      await saveKey()
      await waitFor('saved again', async () => !(await isUnsaved(tab)), 30_000)
      const wanted = JSON.stringify(way === 'cut' ? [['one', 4, [['one b', 1], ['one c', 5]]], ['four', 2, [['four a', 2]]], ['five', 3]] : contents)
      must(await inFile() === wanted, `${way}: ${await inFile()}`)
      await closeTab(tab)
    }
    return 'as it was'
  }, 180_000)

  await check('PDF: a page deleted, saved, another cropped, then "Undo": the page is back, the crop stays, and the next save has both', async () => {
    writePages(file, 5)
    const tab = await open(), crop = () => page.evaluate(() => { const { pageEdits } = window.__khPdfPages; return pageEdits.crop(new Map([[pageEdits.pageIds.value[0], [0, 0, 401, 300]]])) })
    const shownNow = async (wanted) => { const now = await shownWidths(); must(now === wanted, `shown: ${now}, not ${wanted}`) }
    for (const saves of [true, false]) {
      await page.evaluate(() => { const { pageEdits } = window.__khPdfPages; pageEdits.selectPage(3, true); return pageEdits.remove() })
      if (saves) {
        await saveKey()
        await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
        must(await widths() === '1,2,4,5', `the file: ${await widths()}`)
      }
      must(await crop(), 'not cropped')
      must(await page.evaluate(() => window.__khPdfPages.pageEdits.undo()), 'not undone')
      await shownNow('-99,2,3,4,5')
      must(await isUnsaved(tab), 'counts as saved')
      await saveKey()
      await waitFor('saved again', async () => !(await isUnsaved(tab)), 30_000)
      must(await widths() === '-99,2,3,4,5', `the file: ${await widths()}`)
    }
    await closeTab(tab)
    return await widths()
  }, 180_000)

  /** "Don't save" for a tab that stays open after all, for another tab was cancelled: what the store then does (bookViewStore.ts). */
  const giveUp = (tab) => page.evaluate((i) => { window.__rigGivenUp = window.__khTest.bookViewStore.getPdfBridge(i).revert() }, tab)
  const givenUp = () => step('the document given up', page.evaluate(() => window.__rigGivenUp))
  await check('PDF: "Don\'t save" while a page edit is opened that was built already: the file is shown, not the edit', async () => {
    writePages(file, 4)
    const tab = await open()
    await holdBuilds('extractPages')
    await page.evaluate(() => { const { pageEdits } = window.__khPdfPages; pageEdits.selectPage(2, true); void pageEdits.rotate(90) })
    await heldBuilds()
    await sleep(1000)                                     // (it is built, and not given yet)
    // the edit is built when the file is asked for again, and before it is there
    await page.evaluate(() => {
      const real = window.__rigFetch = window.fetch, held = window.__rigReopening = { count: 0 }
      const gate = new Promise((go) => { held.give = () => { window.fetch = real; go() } })
      window.fetch = async (address, ...rest) => { if (String(address).includes('kk-saved')) { held.count++; await gate } return real(address, ...rest) }
    })
    await giveUp(tab)
    await waitFor('the file asked for again', () => page.evaluate(() => window.__rigReopening.count > 0), 15_000)
    await giveBuilds()
    await sleep(1500)
    await page.evaluate(() => window.__rigReopening.give())
    await givenUp()
    await sleep(1500)
    const turn = await page.evaluate(async () => (await window.__khPdfViewer.pdfDocument.getPage(2)).rotate)
    must(await isOpen(tab) && turn === 0, `the second page is shown turned ${turn}`)
    must(!(await isUnsaved(tab)), 'counts as unsaved')
    await closeTab(tab)
    return 'the file'
  }, 180_000)

  await check('PDF: "Don\'t save" while the organizer writes: what is written is what is shown', async () => {
    writePages(file, 3)
    const tab = await open()
    await turnFirst()
    await waitFor('unsaved', () => isUnsaved(tab), 10_000)
    await holdWrites()
    await saveOrganizer()
    await waitFor('the organizer writing', async () => await heldWrites() === 1, 30_000)
    await giveUp(tab)
    await sleep(1000)
    must(await page.evaluate(() => Promise.race([window.__rigGivenUp.then(() => false), new Promise((go) => setTimeout(() => go(true), 100))])), 'told to be over while the file is still written')
    await release()
    await givenUp()
    await waitFor('written', async () => (await readPdf(file))[0].turn === 90, 30_000)
    await sleep(1500)
    must(await page.evaluate(async () => (await window.__khPdfViewer.pdfDocument.getPage(1)).rotate) === 90, 'the viewer shows the file as it was')
    must(!(await isUnsaved(tab)) && await page.evaluate(() => !document.querySelector('.pdf-reader').inert), 'unsaved, or not free')
    await closeTab(tab)
    return 'the file as written'
  }, 180_000)

  await check('PDF: saved, and the file cannot be read again just then: the document stays, and saves on', async () => {
    fresh()
    const tab = await open()
    await addNote('נשמרה', 60)
    await page.evaluate(() => {
      const real = window.__rigFetch = window.fetch
      window.fetch = (address, ...rest) => /kk-saved/.test(String(address?.url ?? address)) ? Promise.reject(new TypeError('no way to the file')) : real(address, ...rest)
    })
    await saveKey()
    await waitFor('the note in the file', async () => (await readPdf(file))[0].notes.includes('נשמרה'), 30_000)
    await sleep(2000)
    await page.evaluate(() => { window.fetch = window.__rigFetch })
    must(await page.locator('.pdf-reader-error').count() === 0, `the document is gone: ${await page.locator('.pdf-reader-error').allInnerTexts()}`)
    await addNote('אחריה', 160)
    await saveKey()
    await waitFor('both in the file', async () => (await readPdf(file))[0].notes.length === 2, 10_000)
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    await closeTab(tab)
    return 'both saved'
  }, 180_000)

  await check('PDF: a page turned in the panel that cannot be shown: told, and the document stays as it was', async () => {
    fresh()
    const tab = await open()
    await page.evaluate(() => { const doc = window.__khPdfViewer.pdfDocument; doc.extractPages = async () => { delete doc.extractPages; return new Uint8Array([1, 2, 3]) } })
    await page.evaluate(() => { const { pageEdits } = window.__khPdfPages; pageEdits.selectPage(1, true); void pageEdits.rotate(90) })
    await waitFor('it is over', () => page.evaluate(() => !window.__khPdfPages.pageEdits.busy.value), 30_000)
    must(await page.locator('.pdf-reader-error').count() === 0, 'the document is gone')
    must(!(await isUnsaved(tab)), 'the document as it was counts as changed')
    await addNote('אחרי הכשל', 60)
    await saveKey()
    await waitFor('the note in the file', async () => (await readPdf(file))[0].notes.includes('אחרי הכשל'), 10_000)
    await closeTab(tab)
    return 'stays'
  }, 180_000)

  await check('PDF: Ctrl+S while a save writes: what was made meanwhile is saved after it', async () => {
    fresh()
    const tab = await open()
    await addNote('ראשונה', 60)
    await holdWrites()
    await saveKey()
    await waitFor('the save writing', async () => await heldWrites() === 1, 30_000)
    await addNote('שנייה', 160)
    await saveKey()
    await release()
    await waitFor('both in the file', async () => (await readPdf(file))[0].notes.length === 2, 10_000)
    await waitFor('saved', async () => !(await isUnsaved(tab)), 30_000)
    await closeTab(tab)
    return 'both saved'
  }, 180_000)

  await check('PDF: lines drawn, the pen still in hand, count as unsaved', async () => {
    fresh()
    const tab = await open()
    await drawLine()
    must(await isUnsaved(tab), 'count as saved')
    await page.keyboard.press('Control+z')
    await sleep(200)
    must(!(await isUnsaved(tab)), 'undone, and still unsaved')
    await page.keyboard.press('Control+y')
    await sleep(200)
    must(await isUnsaved(tab), 'done again, and counts as saved')
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
    await page.locator('.dlg-btn[data-answer="extra"]:visible').click({ timeout: 5_000 })
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 30_000)
    must((await readPdf(file))[0].drawings === 1, 'the drawing is not in the file')
    return 'asked, saved with the drawing'
  }, 180_000)

  await check('the wait shown at the foot of the window: F6 goes to its Cancel and back, and it covers no question, in a very short window either', async () => {
    const tab = await open()
    await addNote('לשאלה', 200)
    await page.evaluate(() => { window.__khTest.bookViewStore.longWait = { title: 'saving', files: [{ asksUser: () => true }], stop: () => { window.__khTest.bookViewStore.longWait = null } } })
    const strip = page.locator('.long-wait-strip')
    try {
      await strip.waitFor({ timeout: 10_000 })
      const isOnCancel = () => page.evaluate(() => !!document.activeElement?.closest('.long-wait-strip'))
      await page.locator('.pdf-reader-scroller').focus()
      await page.keyboard.press('F6')
      must(await isOnCancel(), 'F6 did not go to it')
      await page.keyboard.press('F6')
      must(await page.evaluate(() => document.activeElement?.classList.contains('pdf-reader-scroller')), 'F6 did not go back')
      await page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), tab)
      await page.locator('.dlg-card:visible').waitFor({ timeout: 10_000 })
      await inSizes(async (size) => { for (const [width, height] of [[1280, 800], [320, 240]]) {
        await size(width, height)
        await sleep(300)
        const [bar, card] = [await strip.boundingBox(), await page.locator('.dlg-card:visible').boundingBox()]
        if (process.env.RIG_SHOT) await page.screenshot({ path: `${process.env.RIG_SHOT}-${width}.png` })
        must(await page.locator('.dlg-card .dlg-btn:visible').evaluateAll((all, top) => all.every((one) => one.getBoundingClientRect().bottom <= top + 1), bar.y), `at ${width}x${height} a button is behind it`)
        must(card.y + card.height <= bar.y + 1, `at ${width}x${height} it stands over the question: ${JSON.stringify({ bar, card })}`)
      } })
      await page.keyboard.press('F6')
      must(await isOnCancel(), 'F6 did not go to it from the question')
      await page.keyboard.press('Enter')
      await strip.waitFor({ state: 'detached', timeout: 5_000 })
      must(await dialog.count() > 0, 'the question went with it')
      must(await page.evaluate(() => !!document.activeElement?.closest('.dlg-card')), 'the focus did not go back to the question')
    } finally { await page.evaluate(() => { window.__khTest.bookViewStore.longWait = null }) }
    await page.locator('.dlg-btn[data-answer="confirm"]:visible').click({ timeout: 5_000 })
    await waitFor('the tab closed', async () => !(await isOpen(tab)), 30_000)
    return 'F6 there and back, no question covered'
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
}
