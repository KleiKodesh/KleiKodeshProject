/**
 * `--file-editing` scenario of the hosted rig: the user's own .docx in the real desktop host - the read / edit toggle and how
 * it is remembered, File > Save / Save As, AutoSave, the close and quit prompts, recovery after the app died, and the
 * conversion another file type is offered. What was saved is read from the .docx on the disk.
 * The host's Save dialog is native: its answer is given in its place. No Divine Name in any text typed here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { readDocx, writeDocxParts } from './docx-files.mjs'

const BASE = 'שורת מקור'
/** An edit is saved by itself 2 s after it (AutoSave), so by now it would have been. */
const PAST_AUTO_SAVE_MS = 5000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const must = (cond, msg) => { if (!cond) throw new Error(msg) }

const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
export const PARTS = {
  '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relationships}/officeDocument" Target="word/document.xml"/></Relationships>`,
  'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>${BASE}</w:t></w:r></w:p></w:body></w:document>`,
}

/** The same line, a link in it. */
const LINK_PARTS = {
  ...PARTS,
  'word/document.xml': PARTS['word/document.xml'].replace('</w:t></w:r></w:p>',
    '</w:t></w:r><w:hyperlink w:anchor="place"><w:r><w:t xml:space="preserve">אל המקום הזה</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve"> וסוף</w:t></w:r></w:p>'),
}

/** A line with a link that holds a page number's code (as a table of contents' entry), whose text the file's own does not count, and enough lines after it that it is scrolled out of the page. */
const CODED_LINK = '<w:hyperlink w:anchor="place"><w:r><w:t xml:space="preserve">כותרת </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGEREF place \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:hyperlink>'
const FILLER = Array.from({ length: 400 }, (_, index) => `שורה מספר ${index + 1}`)
/** A contents entry alone at the document's start and at its end, lines between. */
const EDGE_LINK_PARTS = {
  ...PARTS,
  'word/document.xml': PARTS['word/document.xml'].replace(/<w:body>.*<\/w:body>/s, `<w:body><w:p>${CODED_LINK}</w:p>${['השורה הראשונה', 'השורה השנייה', 'השורה האחרונה'].map((line) => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`).join('')}<w:p>${CODED_LINK}</w:p></w:body>`),
}
/** A contents field over two paragraphs, among the lines: no cut or delete runs over it (its code runs on past its first paragraph). */
const CONTENTS_AT = 200
const CONTENTS_LINES = ['פרק ראשון', 'פרק שני']
const CODED_LINES = [...FILLER.slice(0, CONTENTS_AT), ...CONTENTS_LINES, ...FILLER.slice(CONTENTS_AT)]
const CONTENTS_CODE = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>'
const CODED_LINK_PARTS = {
  ...PARTS,
  'word/document.xml': PARTS['word/document.xml'].replace('</w:t></w:r></w:p>', () => `</w:t></w:r>${CODED_LINK}<w:r><w:t xml:space="preserve"> עכשיו ועוד מילים</w:t></w:r></w:p>`
    + CODED_LINES.map((line) => `<w:p><w:pPr><w:bidi/></w:pPr>${line === CONTENTS_LINES[0] ? CONTENTS_CODE : ''}<w:r><w:t>${line}</w:t></w:r>${line === CONTENTS_LINES[1] ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : ''}</w:p>`).join('')),
}

/** The scenario in parts, each on the page of one start of the app: the rig kills and starts it again between them. */
export function fileEditingScenario({ check, waitFor, root, frontendDir, dataDir }) {
  const folder = path.join(root, 'own-files')
  fs.mkdirSync(folder, { recursive: true })
  const localesOf = (name) => ['he', 'en'].map((lang) => JSON.parse(fs.readFileSync(path.join(frontendDir, 'src', 'i18n', 'locales', lang, name), 'utf8')))
  const locales = localesOf('fastDocView.json')
  const notebookLocales = localesOf('notebooks.json')
  /** A text of the page in either language; `whole`: nothing after it ("Save", not "Save As"). */
  const textOf = (pick, whole = false, of = locales) =>
    new RegExp(`^\\s*(?:${of.map((l) => pick(l).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})${whole ? '\\s*$' : ''}`)

  const makeDocx = (name, parts = PARTS) => {
    const file = path.join(folder, name)
    writeDocxParts(file, parts)
    return file
  }
  /** The text of the file on the disk. */
  const savedText = (file) => readDocx(file).paragraphs.join('|')

  /** What the checks do on one page. */
  function driver(page) {
    const editor = page.locator('[contenteditable="true"]:has([data-fast-doc-view-text-root]):visible')
    const dialogButtons = page.locator('.dlg-btn:visible')
    const tab = (id) => page.evaluate((i) => {
      const found = window.__khTest.tabStore.tabs.find((one) => one.id === i)
      return found ? { path: found.localFilePath ?? null, editing: found.editingFile ?? null } : null
    }, id)
    const tabOf = (file) => page.evaluate((p) => window.__khTest.tabStore.tabs.find((one) => one.localFilePath === p)?.id ?? null, file)
    const show = (id) => page.evaluate((i) => { window.__khTest.tabStore.activeTabId = i }, id)
    /** The blocks drawn, for reading or editing (the mark pageParagraphs goes by is there only while editing). */
    const shownText = () => page.evaluate(() => {
      const byBlock = new Map()
      for (const text of document.querySelectorAll('[data-index] .fast-doc-view-block-text, .paged-page:not([data-retiring]) .paged-block[data-block]')) {
        const row = text.closest('[data-index], .paged-block[data-block]')
        if (!row || row.offsetParent === null) continue
        const block = Number(row.dataset.index ?? row.dataset.block)
        if (byBlock.has(block)) continue
        const copy = text.cloneNode(true)
        for (const locked of copy.querySelectorAll('[contenteditable="false"]')) locked.remove()
        byBlock.set(block, copy.textContent.replace(/\u200b/g, '').trim())
      }
      return [...byBlock.entries()].sort((a, b) => a[0] - b[0]).map((one) => one[1]).join('|')
    })
    const open = (file) => page.evaluate((p) => {
      const name = p.split(/[\\/]/).pop()
      return window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }).id
    }, file)
    const shows = (text, what) => waitFor(`${what}: the page shows "${text}"`, async () => (await shownText()).includes(text), 60_000)
      .catch(async (e) => { throw new Error(`${e.message}; it shows "${await shownText()}"`) })
    const isEditing = async () => await editor.count() > 0
    /** The document drawn, for reading or editing. */
    const drawn = async (editing, what) => {
      await shows(BASE, what)
      await waitFor(`${what}: ${editing ? 'editing' : 'reading'}`, async () => await isEditing() === editing, 30_000)
    }
    const idle = () => waitFor('the keys typed taken in', () => page.evaluate(() => window.__fastDocViewTest?.state()?.editorIdle !== false), 30_000)
    const pressEdit = () => page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 }).catch(async (e) => {
      const why = await page.evaluate(() => ({
        buttons: [...document.querySelectorAll('[data-test="edit-file-enable"]')].map((one) => ({ class: one.className, width: one.getBoundingClientRect().width, isShown: one.offsetParent !== null })),
        tabs: window.__khTest.tabStore.tabs.map((one) => ({ path: one.localFilePath, editing: one.editingFile, isActive: one.id === window.__khTest.tabStore.activeTabId })),
        toolbarVisible: window.__khTest.settingsStore.toolbarVisible, isPagesView: [...document.querySelectorAll('.paged-view-frame')].some((one) => one.offsetParent !== null),
      }))
      throw new Error(`${e.message} ${JSON.stringify(why)}`)
    })
    const startEditing = async () => {
      await pressEdit()
      await drawn(true, 'edit pressed')
      await idle()
    }
    const stopEditing = async () => {
      await page.locator('[data-test="edit-file-stop"]:visible').click({ timeout: 15_000 })
      await drawn(false, 'stop pressed')
    }
    const type = async (text) => {
      await page.locator('[data-fast-doc-view-text-root]:visible').last().click()
      await page.keyboard.press('Control+End')
      await page.keyboard.type(text, { delay: 20 })
      await sleep(700)                                   // the typing run is sent
      await idle()
      await shows(text, 'typed')
    }
    const unsaved = () => page.evaluate(() => window.__khTest.bookViewStore.unsavedTabIds())
    const nothingUnsaved = () => waitFor('nothing unsaved', async () => (await unsaved()).length === 0, 10_000)
    const fileMenu = async (pick) => {
      await page.locator('[data-test="ribbon-tab-file"]:visible').click({ timeout: 15_000 })
      await page.getByText(textOf(pick, true)).last().click({ timeout: 10_000 })
    }
    const closeTab = (id) => page.evaluate((i) => window.__khTest.tabStore.closeTab(i, false, true), id)
    /** Back to the continuous view, drawn, before the tab closes: the next file does not open in the pages. */
    const leavePagesView = async () => {
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
      await waitFor('the pages gone', () => page.evaluate(() => ![...document.querySelectorAll('.paged-block[data-block][data-fast-doc-view-text-root]')].some((one) => one.offsetParent !== null)), 30_000)
    }
    /** Keeps what the editor hands the clipboard (the runner's may refuse a read); a write that fails is the editor's to know. */
    const keepCopied = () => page.evaluate(() => {
      const clipboard = navigator.clipboard
      const real = window.__rigRealClipboard ??= { write: clipboard.write.bind(clipboard), writeText: clipboard.writeText.bind(clipboard) }
      window.__copiedText = null
      clipboard.write = async (items) => {
        let text = null
        for (const item of items) if (item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text()
        await real.write(items)
        window.__copiedText = text
      }
      clipboard.writeText = async (text) => { await real.writeText(text); window.__copiedText = text }
    })
    /** Selects from `offset` into the drawn text that holds `from` to the end of the one that is `to` (null: a caret). */
    const selectDrawn = async (from, offset, to) => {
      await page.evaluate(([start, at, end]) => {
        const roots = [...document.querySelectorAll('[contenteditable="true"] [data-fast-doc-view-text-root]')].filter((one) => one.offsetParent !== null && !one.closest('.paged-page[data-retiring]'))
        const textWith = (text) => {
          for (const root of roots) {
            const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
            for (let node = walk.nextNode(); node; node = walk.nextNode()) if (node.data.includes(text)) return node
          }
          throw new Error(`"${text}" is not drawn`)
        }
        const first = textWith(start), last = end === null ? null : textWith(end)
        first.parentElement.closest('[contenteditable="true"]').focus()
        const place = first.data.indexOf(start) + at
        getSelection().setBaseAndExtent(first, place, last ?? first, last ? last.data.length : place)
      }, [from, offset, to])
      await sleep(300)
    }
    /** What was copied since the last call, once it is written. */
    const copied = async (what) => {
      await waitFor(what, () => page.evaluate(() => window.__copiedText !== null), 15_000)
      return page.evaluate(() => { const text = window.__copiedText; window.__copiedText = null; return text })
    }
    const closed = (id) => waitFor('the tab closed', async () => !(await tab(id)), 15_000)
      .catch(async (e) => { throw new Error(`${e.message}; the question up: ${JSON.stringify(await dialogButtons.allInnerTexts())}, unsaved: ${JSON.stringify(await unsaved())}, the tab ${id}`) })
    const answer = async (which) => {
      const about = async () => (await page.locator('.dlg-card:visible').allInnerTexts()).join()
      const button = page.locator(`.dlg-btn[data-answer="${which}"]:visible`)
      await button.waitFor({ timeout: 15_000 })
      const asked = await about()
      await button.click({ timeout: 15_000 })
      // (the next question, about another file, may be up at once)
      await waitFor('the dialog closed', async () => await about() !== asked, 15_000)
    }
    const noDialog = async (what) => must(await dialogButtons.count() === 0, `${what}: a dialog is up: ${await dialogButtons.allInnerTexts()}`)
    /** The host's Save dialog answers `picked` (null: cancelled); `playWord`: the conversion waits for `__rigConverted.done()`. */
    const answerHost = (picked, playWord = false) => page.evaluate(([target, play]) => {
      const real = window.__rigRealAction ??= window.__webviewAction
      window.__rigConverted = null
      window.__webviewAction = (name, args) => {
        if (name === 'pickDocxSavePath') return Promise.resolve(target ? { filePath: target } : { cancelled: true })
        if (play && name === 'convertFileToDocx') return new Promise((done) => { window.__rigConverted = { args, done: () => done({ ok: true }) } })
        return real(name, args)
      }
    }, [picked, playWord])
    const onDisk = (file, text, what) => {
      let last = null
      return waitFor(what, () => { try { last = savedText(file) } catch (e) { last = String(e); return false } return last.includes(text) }, 20_000, 400)
        .catch((e) => { throw new Error(`${e.message}; the file holds "${last}"`) })
    }
    /**
     * A check that opens its own tabs: failed, it leaves the app as it found it (a question answered, its tabs closed with nothing
     * saved, the clipboard and the AutoSave setting put back), so the checks after it run for themselves. Every check starts with
     * the reading toolbar shown (the Edit button is on it), whatever the one before left.
     */
    const checkAlone = (name, work) => check(name, async () => {
      const before = await page.evaluate(() => ({ tabs: window.__khTest.tabStore.tabs.map((one) => one.id), active: window.__khTest.tabStore.activeTabId, autoSave: window.__khTest.settingsStore.fastDocViewAutoSave }))
      await page.evaluate(() => { window.__khTest.settingsStore.toolbarVisible = true })
      try { return await work() } catch (error) {
        try { await putBack(before) } catch (e) { error.message += `; not cleaned up after: ${e.message}` }
        throw error
      }
    })
    const putBack = async ({ tabs, active, autoSave }) => {
      if (await dialogButtons.count() > 0) await answer('cancel')
      await page.evaluate((on) => {
        window.__khTest.settingsStore.fastDocViewAutoSave = on
        if (window.__rigRealClipboard) Object.assign(navigator.clipboard, window.__rigRealClipboard)
      }, autoSave)
      const opened = await page.evaluate((known) => window.__khTest.tabStore.tabs.map((one) => one.id).filter((id) => !known.includes(id)), tabs)
      for (const id of opened) {
        await closeTab(id)
        await waitFor('the tab closed or asking', async () => !(await tab(id)) || await dialogButtons.count() > 0, 15_000)
        if (await dialogButtons.count() > 0) await answer('confirm')
        await closed(id)
      }
      if (await tab(active)) await show(active)
    }
    return { checkAlone, tab, tabOf, show, open, shows, shownText, isEditing, drawn, pressEdit, startEditing, stopEditing, type, unsaved, nothingUnsaved, fileMenu, closeTab, leavePagesView, keepCopied, selectDrawn, copied, closed, answer, noDialog, answerHost, onDisk, idle }
  }

  const noErrors = (consoleErrors) => {
    // expected here: no library, no Hebrew spelling dictionary in the runner's Windows, the conversion that must fail with no Word, and the clipboard the cut check refuses
    const errors = consoleErrors.filter((e) => !/ResizeObserver loop completed|no seforim database is configured|no spell checking dictionary|converting to \.docx failed|convertFileToDocx failed|an edit could not be saved Error: refused by the check/.test(e))
    must(errors.length === 0, errors.join(' | '))
    return 'none'
  }

  const changed = { file: path.join(folder, 'שונה.docx'), edit: 'שלי', outside: 'מבחוץ' }
  /** The journals and originals kept for unsaved edits. */
  const journals = path.join(dataDir, 'FastDocViewEditJournals')
  const keptForRecovery = () => fs.existsSync(journals) ? fs.readdirSync(journals) : []
  /**
   * What the page stored so far is on the disk: before the app is killed. The browser writes it when it chooses, up to a minute after the last time
   * (measured: a mark written 4 s after it was stored, the next not in 50 s), in files of its own (SQLite or LevelDB, by its version): a mark stored last is looked for there.
   */
  let marks = 0
  async function storageOnDisk(page) {
    const mark = `rig-mark-${++marks}-${Date.now()}`
    await sleep(2000)                                    // the page gathers what it stores for a moment
    await page.evaluate((text) => localStorage.setItem('rig-mark', text), mark)
    const stores = fs.readdirSync(root, { recursive: true }).map((name) => path.join(root, name)).filter((name) => /LocalStorage(-wal)?$|Local Storage[\\/]leveldb$/.test(name))
    must(stores.length > 0, `no storage of a browser under ${root}`)
    await waitFor('the storage on the disk', () => stores
      .flatMap((name) => fs.statSync(name).isDirectory() ? fs.readdirSync(name).filter((one) => /\.(log|ldb)$/.test(one)).map((one) => path.join(name, one)) : [name])
      .some((name) => fs.readFileSync(name).includes(mark)), 100_000, 500)
  }
  const crash = { file: path.join(folder, 'קריסה.docx'), first: 'לפניקריסה', second: 'שני' }

  /** The rig has no library: the banner that says so covers the ribbon, and is closed whenever it is in the way. */
  const closeLibraryBanner = (page) => page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())

  async function beforeCrash(page, consoleErrors) {
    const d = driver(page)
    await closeLibraryBanner(page)
    await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = true })
    const autoSave = page.locator('[data-test="ribbon-autosave"]:visible')
    const file = makeDocx('עריכה.docx')
    let id = null

    await check('own file: opens for reading; edit shows the editor, AutoSave off', async () => {
      id = await d.open(file)
      await d.drawn(false, 'opened')
      await d.pressEdit()
      await d.drawn(true, 'edit pressed')
      await autoSave.waitFor({ timeout: 15_000 })
      must(!(await autoSave.isChecked()), 'AutoSave is on')
      return 'editing'
    })
    if (!id) return

    await check('own file: an edit is written only by Ctrl+S and by File > Save', async () => {
      await d.type('אחת')
      await sleep(PAST_AUTO_SAVE_MS)
      must(savedText(file) === BASE, `written by itself: "${savedText(file)}"`)
      must((await d.unsaved()).includes(id), 'the tab is not marked unsaved')
      await page.keyboard.press('Control+s')
      await d.onDisk(file, 'אחת', 'Ctrl+S wrote the file')
      await d.nothingUnsaved()
      await d.type('שתיים')
      await d.fileMenu((l) => l.saveFile.save)
      await d.onDisk(file, 'שתיים', 'File > Save wrote the file')
      return savedText(file)
    })

    await check('own file: back to reading and another tab keep the unsaved edit and its undo, and never ask', async () => {
      await d.type('שלוש')
      await d.stopEditing()
      await d.noDialog('stop pressed')
      await d.startEditing()
      await d.shows('שלוש', 'editing again')
      const other = await d.open(makeDocx('אחר.docx'))
      await waitFor('the other tab for reading', async () => !(await d.isEditing()) && await d.shownText() === BASE, 30_000)
      await d.noDialog('another tab')
      await d.closeTab(other)
      await d.show(id)
      await d.drawn(true, 'the tab again')
      await d.shows('שלוש', 'the tab again')
      must(!savedText(file).includes('שלוש'), 'written without a save')
      await page.locator('[data-test="ribbon-undo"]:visible').click()
      await waitFor('undone', async () => !(await d.shownText()).includes('שלוש'), 10_000)
      await page.locator('[data-test="ribbon-redo"]:visible').click()
      await d.shows('שלוש', 'redo')
      return 'kept'
    })

    await check('own file: closing the tab asks: cancel stays, save writes and closes', async () => {
      await d.closeTab(id)
      await d.answer('cancel')
      must(await d.tab(id), 'the tab closed on cancel')
      await d.shows('שלוש', 'cancelled')
      await d.closeTab(id)
      await d.answer('extra')
      await d.closed(id)
      must(savedText(file).includes('שלוש'), `closed, but the file holds "${savedText(file)}"`)
      return 'cancelled, then saved and closed'
    })

    await check('own file: opens as it was last left; closing without saving leaves the file', async () => {
      id = await d.open(file)
      await d.drawn(true, 'opened again')
      await d.type('נזרק')
      await page.keyboard.type('ך')                      // closed at once: a key not sent yet counts too
      await d.closeTab(id)
      await d.answer('confirm')
      await d.closed(id)
      must(!savedText(file).includes('נזרק'), 'written')
      id = await d.open(file)
      await d.drawn(true, 'opened after the edit was dropped')
      await sleep(1500)
      await d.noDialog('opened after the edit was dropped')
      must(!(await d.shownText()).includes('נזרק'), 'the dropped edit is back')
      await d.stopEditing()
      await d.closeTab(id)
      await d.closed(id)
      id = await d.open(file)
      await d.drawn(false, 'last left for reading')
      return 'editing, then reading'
    })

    await check('own file: the first key typed counts at once: a close right after it asks', async () => {
      const quick = makeDocx('מיד.docx')
      const tab = await d.open(quick)
      await waitFor('the file for reading', async () => !(await d.isEditing()) && await d.shownText() === BASE, 30_000)
      await d.startEditing()
      await page.locator('[data-fast-doc-view-text-root]:visible').last().click()
      await page.keyboard.press('Control+End')
      await d.idle()                                     // a key before the caret is placed waits in the editor, with no input event
      await page.evaluate((i) => { document.addEventListener('input', () => queueMicrotask(() => window.__khTest.tabStore.closeTab(i, false, true)), { once: true }) }, tab)
      await page.keyboard.type('ך')
      await d.answer('extra')
      await d.closed(tab)
      must(savedText(quick) === `${BASE}ך`, `the file holds "${savedText(quick)}"`)
      return 'asked, saved with the key'
    })

    await d.checkAlone('own file: closed while its save is running: it waits for the save and asks only about what came after it', async () => {
      const held = makeDocx('נשמר.docx')
      // the save's answer comes late, as of a long document: the file is written, the page does not know it yet
      await page.evaluate(() => {
        const real = window.__rigRealFetch = window.fetch
        window.__rigSaveAnswer = null
        window.fetch = async (...call) => {
          const answer = await real(...call)
          if (String(call[0]).includes('fastDocViewSaveEdits')) await new Promise((go) => { window.__rigSaveAnswer = go })
          return answer
        }
      })
      try {
        const saving = async (id, text) => {
          await d.type(text)
          await page.evaluate(() => { window.__rigSaveAnswer = null })
          await page.keyboard.press('Control+s')
          await d.onDisk(held, text, 'the save wrote the file')
          await waitFor('its answer held', () => page.evaluate(() => window.__rigSaveAnswer !== null), 10_000)
          await d.closeTab(id)
          await d.closeTab(id)                           // pressed twice: still one close
          await sleep(500)
          await d.noDialog('while the save runs')
          must(await d.tab(id), 'closed before the save was over')
        }
        const first = await d.open(held)
        await d.startEditing()
        await saving(first, 'אחד')
        await page.evaluate(() => window.__rigSaveAnswer())
        await d.closed(first)
        await d.noDialog('after the save')

        const second = await d.open(held)
        await d.drawn(true, 'opened as it was left')
        await saving(second, 'שתיים')
        await page.keyboard.type('שלוש', { delay: 20 })      // it waits in the editor for the save before it
        await page.evaluate(() => { window.__rigSaveAnswer(); window.__rigSaveAnswer = null })
        await d.answer('extra')                          // it asks: save
        await d.onDisk(held, 'שלוש', 'saved from the question')
        const release = () => waitFor('the save answered', () => page.evaluate(() => { const go = window.__rigSaveAnswer; window.__rigSaveAnswer = null; go?.(); return !!go }), 10_000)
        await waitFor('the text has the focus again', () => page.evaluate(() => !!document.activeElement?.closest('[contenteditable="true"]')), 5_000, 20)
        await page.keyboard.type('ארבע', { delay: 20 })      // typed while it saves
        await release()
        await sleep(500)
        await d.noDialog('after a save with more typed meanwhile')      // it stays open, as VS Code's (doHandleCloseConfirmation: `return editor.isDirty()`)
        must(await d.tab(second), 'closed with letters in no file')
        await d.closeTab(second)
        await d.answer('extra')                          // these are in no file
        await d.onDisk(held, 'ארבע', 'what was typed after the answer')
        await release()
        await d.closed(second)
        await d.noDialog('after both')

        // an Enter the service has not answered yet is unsaved already
        const third = await d.open(held)
        await d.drawn(true, 'opened as it was left')
        await page.locator('[data-fast-doc-view-text-root]:visible').last().click()
        await page.keyboard.press('Control+End')
        await d.idle()
        await page.evaluate(() => { window.__fdvEditGate = new Promise((go) => { window.__rigEditAnswer = go }) })
        await page.keyboard.press('Enter')
        await sleep(200)
        await d.closeTab(third)
        await page.evaluate(() => { window.__fdvEditGate = undefined; window.__rigEditAnswer() })
        await d.answer('confirm')                        // without saving
        await d.closed(third)
        return savedText(held)
      } finally { await page.evaluate(() => { window.fetch = window.__rigRealFetch; window.__rigSaveAnswer?.() }) }
    })
    await d.checkAlone('own file: a cut from a file with nothing unsaved, closed in the same moment: asked', async () => {
      const cut = makeDocx('גזור.docx')
      const tab = await d.open(cut)
      await d.drawn(false, 'opened')
      await d.startEditing()
      await page.locator('[data-fast-doc-view-text-root]:visible').last().click()
      await d.idle()
      await page.keyboard.press('Control+a')
      await d.idle()
      must((await d.unsaved()).length === 0, 'unsaved before the cut')
      // the cut reads its text first: no edit is given yet when the tab closes, and the file counts as unsaved from the key press on
      await page.evaluate((i) => { window.__rigClosedAtCut = null; window.addEventListener('keydown', function closeAt(event) { if (event.code !== 'KeyX') return; window.removeEventListener('keydown', closeAt, true); setTimeout(() => { window.__rigClosedAtCut = window.__khTest.bookViewStore.unsavedTabIds().length; window.__khTest.tabStore.closeTab(i, false, true) }) }, true) }, tab)
      await page.keyboard.press('Control+x')
      await d.answer('confirm')
      must(await page.evaluate(() => window.__rigClosedAtCut) === 1, 'the file did not count as unsaved at the cut')
      await d.closed(tab)
      must(savedText(cut) === BASE, `the file holds "${savedText(cut)}"`)
      return 'asked, the file as it was'
    })
    await d.checkAlone('own file: two unsaved files closed together: Enter answers "Save all", both are written', async () => {
      const files = [makeDocx('ראשון.docx'), makeDocx('שני.docx')]
      const tab = await d.open(files[0])
      await d.drawn(false, 'the first')
      await d.startEditing()
      await d.type('אלף')
      await page.evaluate(([i, p]) => window.__khTest.tabStore.openSplitPane(i, { route: '/fast-doc-view', title: 'שני', localFileName: 'שני.docx', localFilePath: p }), [tab, files[1]])
      const pane = page.locator('[contenteditable="true"]:has([data-fast-doc-view-text-root]):visible')
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
      await waitFor('both in editing mode', async () => await pane.count() === 2, 30_000)
      // the second pane's text is the one without the first's letters
      await pane.filter({ hasNotText: 'אלף' }).locator('[data-fast-doc-view-text-root]').first().click()
      await page.keyboard.press('Control+End')
      await d.idle()
      await page.keyboard.type('בית', { delay: 20 })
      await d.closeTab(tab)
      const buttons = page.locator('.dlg-btn:visible')
      await waitFor('the question', async () => await buttons.count() > 0, 15_000)
      const order = await buttons.evaluateAll((all) => all.map((one) => one.dataset.answer))
      must(order.join() === 'extra,confirm,cancel', `the buttons: ${order}`)
      must(await page.evaluate(() => document.activeElement?.dataset.answer) === 'extra', 'the first button does not have the focus')
      if (process.env.RIG_SHOT) await page.screenshot({ path: process.env.RIG_SHOT })
      await page.keyboard.press('Enter')
      await d.closed(tab)
      const saved = files.map(savedText)
      must(saved[0].includes('אלף') && saved[1].includes('בית'), `the files hold ${JSON.stringify(saved)}`)
      await d.nothingUnsaved()
      return saved.join(' / ')
    })
    await d.checkAlone('own file: several tabs closed together: Cancel stops the rest, and none closes', async () => {
      const files = [makeDocx('אחד מהם.docx'), makeDocx('שני מהם.docx'), makeDocx('שלישי מהם.docx')], ids = []
      for (const [i, one] of files.entries()) {
        ids.push(await d.open(one))
        await d.drawn(false, 'opened')
        await d.startEditing()
        await d.type(['ראש', 'אמצע', 'סוף'][i])
      }
      const close = () => page.evaluate((all) => window.__khTest.tabStore.closeTabs(all), ids)
      const question = async (name) => waitFor(`the question about ${name}`, async () => (await page.locator('.confirm-desc:visible').allInnerTexts()).join().includes(name), 15_000)
      await close()
      await question('אחד מהם')
      await d.answer('extra')                            // saved
      await question('שני מהם')
      await d.answer('confirm')                          // back to the file
      await question('שלישי מהם')
      await d.answer('cancel')
      await sleep(500)
      await d.noDialog('after Cancel')
      for (const one of ids) must(await d.tab(one), 'a tab closed after Cancel')
      const saved = files.map(savedText)
      must(saved[0].includes('ראש') && saved[1] === BASE && saved[2] === BASE, `the files hold ${JSON.stringify(saved)}`)
      must((await d.unsaved()).join() === ids[2], `unsaved: ${await d.unsaved()}, not ${ids[2]} alone`)
      await d.shows('סוף', 'the third, as it was')
      await d.show(ids[1])
      await waitFor('the second shows its file', async () => await d.shownText() === BASE, 15_000)
      await d.type('שוב')                                // it goes on: unsaved again, and undone with the rest below
      await close()
      await question('שני מהם')
      await d.answer('extra')
      await question('שלישי מהם')
      await d.answer('confirm')
      for (const one of ids) await d.closed(one)
      must(savedText(files[1]) === `${BASE}שוב` && savedText(files[2]) === BASE, `the files hold ${JSON.stringify(files.map(savedText))}`)
      return 'saved, back to the file, kept; then all closed'
    })
    await d.checkAlone('own file: opened again while its close still drops the edits: the file as it is on the disk', async () => {
      const dropped = makeDocx('נסגר ונפתח.docx')
      const first = await d.open(dropped)
      await d.drawn(false, 'opened')
      await d.startEditing()
      await d.type('נזרק')
      // the service's answer to the edits given up comes late, as on a busy machine
      await page.evaluate(() => {
        const real = window.__rigRealFetch = window.fetch
        window.__rigDropAnswer = null
        window.fetch = async (...call) => {
          const answer = await real(...call)
          if (String(call[0]).includes('fastDocViewEdit') && !window.__rigDropAnswer) await new Promise((go) => { window.__rigDropAnswer = go })
          return answer
        }
      })
      try {
        await d.closeTab(first)
        await d.answer('confirm')
        await d.closed(first)
        await waitFor('the answer held', () => page.evaluate(() => window.__rigDropAnswer !== null), 10_000)
        const again = await d.open(dropped)
        await waitFor('the tab in editing mode, as it was left', async () => (await d.tab(again))?.editing === dropped, 10_000)
        await sleep(300)                                 // its view waits behind the close
        await page.evaluate(() => window.__rigDropAnswer())
        await d.drawn(true, 'opened again')
        must(await d.shownText() === BASE, `the page shows "${await d.shownText()}"`)
        must(savedText(dropped) === BASE, `the file holds "${savedText(dropped)}"`)
        return 'the file, without the edit'
      } finally { await page.evaluate(() => { window.fetch = window.__rigRealFetch; window.__rigDropAnswer?.() }) }
    })
    await check('own file: a tab reading the file stays so while another tab edits it', async () => {
      const reading = await page.evaluate((p) => {
        const { tabStore } = window.__khTest
        return tabStore.openTab({ route: '/fast-doc-view', title: 'reading', localFileName: 'reading', localFilePath: p, readingFile: p }).id
      }, file)
      if (reading === id) return { notChecked: 'the app shows one tab per file' }
      await d.drawn(false, 'the reading tab')
      await d.show(id)
      await d.startEditing()
      await d.show(reading)
      await d.drawn(false, 'the reading tab again')
      // both tabs closed together: asked once, and the edit given up is gone
      await d.show(id)
      await d.type('יחד')
      await page.evaluate(() => window.__khTest.tabStore.closeAllTabs())
      await d.answer('confirm')
      await d.closed(reading)
      await d.closed(id)
      await d.noDialog('both tabs closed')
      must((await d.unsaved()).length === 0 && !savedText(file).includes('יחד'), 'the edit given up is kept')
      id = await d.open(file)
      await d.drawn(true, 'opened again')
      await sleep(1500)
      await d.noDialog('opened again')
      must(!(await d.shownText()).includes('יחד'), 'the edit given up is back')
      await d.stopEditing()
      return 'reading; both closed, the edit gone'
    })

    await check('own file: Save As goes on in the new file, the old one stays as it was', async () => {
      await d.startEditing()
      await d.type('בשם')
      const before = savedText(file)
      const target = path.join(folder, 'בשם אחר.docx')
      await d.answerHost(null)
      await d.fileMenu((l) => l.saveFile.saveAs)
      await sleep(1000)
      must((await d.tab(id)).path === file, 'a cancelled Save As moved the tab')
      await d.answerHost(target)
      await d.fileMenu((l) => l.saveFile.saveAs)
      await waitFor('the tab on the new file', async () => (await d.tab(id)).path === target, 20_000)
      await d.drawn(true, 'the new file')
      await d.shows('בשם', 'the new file')
      must(savedText(target).includes('בשם'), `the new file holds "${savedText(target)}"`)
      must(savedText(file) === before, `the old file changed: "${savedText(file)}"`)
      await d.nothingUnsaved()
      await d.type('המשך')
      await page.keyboard.press('Control+s')
      await d.onDisk(target, 'המשך', 'the next save goes to the new file')
      must(savedText(file) === before, 'the next save changed the old file')
      // (the save's lock goes a moment after the new text is in its place: DocxSetAside.cs)
      await waitFor('nothing left beside the files', async () => !fs.readdirSync(folder).some((name) => name.startsWith('~')), 5_000).catch(() => { throw new Error(`left beside the files: ${fs.readdirSync(folder)}`) })
      return path.basename(target)
    })

    await check('own file: AutoSave on writes what waits and every edit after; off again stops', async () => {
      const { path: target } = await d.tab(id)
      await d.type('ממתין')
      await autoSave.click()
      await d.onDisk(target, 'ממתין', 'turned on: the waiting edit written')
      await d.type('לבד')
      await d.onDisk(target, 'לבד', 'written by itself')
      await d.nothingUnsaved()
      await autoSave.click()
      await d.type('ידני')
      await sleep(PAST_AUTO_SAVE_MS)
      must(!savedText(target).includes('ידני'), 'written with AutoSave off')
      await page.keyboard.press('Control+s')
      await d.onDisk(target, 'ידני', 'saved')
      await d.nothingUnsaved()
      return 'on and off'
    })

    await check('own file: a page reload brings the tab back in editing mode', async () => {
      const { path: target } = await d.tab(id)
      await sleep(2000)                                  // the tabs are written a moment after a change
      await page.reload({ waitUntil: 'domcontentloaded' })
      await waitFor('test hooks', () => page.evaluate(() => !!window.__khTest), 60_000)
      id = await waitFor('the tab', () => d.tabOf(target), 30_000)
      await d.show(id)
      await d.drawn(true, 'after the reload')
      await d.noDialog('after the reload')
      return 'editing'
    })

    await check('own file: another type is never edited; converted, the .docx opens in the same tab for editing', async () => {
      const source = path.join(folder, 'טקסט.txt')
      fs.writeFileSync(source, BASE, 'utf8')
      const target = path.join(folder, 'טקסט.docx')
      const textTab = await d.open(source)
      await waitFor('the text file for reading', async () => !(await d.isEditing()) && await d.shownText() === BASE, 30_000)
      const offer = async (which) => { await d.pressEdit(); await d.answer(which) }
      await offer('cancel')
      // the real conversion first: through Word where this machine has it, else it must say it failed and change nothing
      await d.answerHost(target)
      await offer('confirm')
      const hasWord = spawnSync('reg', ['query', 'HKCR\\Word.Application\\CLSID'], { stdio: 'ignore' }).status === 0
      if (hasWord) await waitFor('Word wrote the .docx', () => fs.existsSync(target), 120_000)
      else {
        await page.getByText(textOf((l) => l.editFile.convertFailed.split('{')[0].trim())).first().waitFor({ timeout: 60_000 })
        must(!fs.existsSync(target), 'the failed conversion left a file')
        must((await d.tab(textTab)).path === source && !(await d.isEditing()), 'the tab moved though nothing was converted')
        await d.answerHost(target, true)
        await offer('confirm')
        await page.getByText(textOf((l) => l.pdfConversion.startingWord)).first().waitFor({ timeout: 10_000 })
        const args = await waitFor('the conversion asked for', () => page.evaluate(() => window.__rigConverted?.args), 10_000)
        must(args.filePath === source && args.targetPath === target, `asked for ${JSON.stringify(args)}`)
        makeDocx(path.basename(target))
        await page.evaluate(() => window.__rigConverted.done())
      }
      await waitFor('the tab on the .docx', async () => (await d.tab(textTab)).path === target, 30_000)
      await d.drawn(true, 'the converted file')
      must(fs.readFileSync(source, 'utf8') === BASE, 'the original changed')
      await d.closeTab(textTab)
      return hasWord ? 'through Word' : 'no Word here: the failure told, the rest with Word\'s answer played'
    })

    for (const pages of [false, true]) await d.checkAlone(`own file (${pages ? 'Pages' : 'continuous'} view): part of a link takes bold; text typed before and after it is beside it, typed inside is in it`, async () => {
      const linked = makeDocx(pages ? 'קישור בעמודים.docx' : 'קישור.docx', LINK_PARTS)
      const linkTab = await d.open(linked)
      await d.drawn(false, 'opened')
      await d.startEditing()
      await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), pages)
      await waitFor(pages ? 'pages drawn' : 'the continuous view', () => page.evaluate((on) =>
        [...document.querySelectorAll('.paged-block[data-block][data-fast-doc-view-text-root]')].some((one) => one.offsetParent !== null) === on, pages), 30_000)
      await d.shows(BASE, 'the view asked for')
      await d.idle()
      // the text nodes of the drawn link: it is drawn as an <a> for each of its runs, the run's look on an element around that <a>
      await page.evaluate(() => {
        window.__rigLinkTexts = (within = '') => [...document.querySelectorAll(`${within}[data-fast-doc-view-text-root] a`)]
          .filter((a) => a.offsetParent !== null && !a.closest('.paged-page[data-retiring]'))
          .flatMap((a) => { const walk = document.createTreeWalker(a, NodeFilter.SHOW_TEXT), texts = []; while (walk.nextNode()) texts.push(walk.currentNode); return texts })
      })
      /** The page's selection over [from, to) of the text drawn in the link (from === to: a caret there). */
      const selectInLink = async (from, to) => {
        await page.evaluate(([start, end]) => {
          const texts = window.__rigLinkTexts('[contenteditable="true"] ')
          texts[0].parentElement.closest('[contenteditable="true"]').focus()
          const at = (offset) => {
            let left = offset
            for (const node of texts) {
              if (left <= node.data.length) return [node, left]
              left -= node.data.length
            }
            throw new Error('past the link')
          }
          getSelection().setBaseAndExtent(...at(start), ...at(end))
        }, [from, to])
        await sleep(300)
      }
      await selectInLink(3, 8)
      await page.keyboard.press('Control+b')
      const boldDrawn = () => page.evaluate(() => window.__rigLinkTexts().filter((node) => Number(getComputedStyle(node.parentElement).fontWeight) >= 600).map((node) => node.data).join(''))
      await waitFor('the bold part drawn', async () => await boldDrawn() === 'המקום', 15_000).catch(async (e) => {
        throw new Error(`${e.message}; bold: "${await boldDrawn()}", drawn: ${await page.evaluate(() => window.__rigLinkTexts()[0]?.parentElement.closest('[data-fast-doc-view-text-root]').innerHTML)}`)
      })
      must(await page.evaluate(() => window.__khTest.settingsStore.toolbarVisible), 'Ctrl+B in the text also hid the reading toolbar')
      await d.idle()
      await selectInLink(12, 12)
      await page.keyboard.type('אחרי', { delay: 20 })
      await sleep(700)
      await d.idle()
      await selectInLink(0, 0)
      await page.keyboard.type('לפני', { delay: 20 })
      await sleep(700)
      await d.idle()
      await selectInLink(2, 2)
      await page.keyboard.type('בתוך', { delay: 20 })
      await sleep(700)
      await d.idle()
      await page.keyboard.press('Control+s')
      await d.onDisk(linked, 'אחרי', 'Ctrl+S wrote the file')
      const { documentXml, paragraphs } = readDocx(linked)
      must(paragraphs[0] === `${BASE}לפניאלבתוך המקום הזהאחרי וסוף`, `the file holds "${paragraphs[0]}"`)
      const links = [...documentXml.matchAll(/<w:hyperlink\b[^>]*>[\s\S]*?<\/w:hyperlink>/g)].map((m) => m[0])
      const text = (xml) => [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('')
      must(links.length === 1 && links[0].includes('w:anchor="place"') && text(links[0]) === 'אלבתוך המקום הזה', `the link: ${links.join(' ')}`)
      const bold = links[0].split('</w:r>').filter((run) => /<w:b\/>/.test(run)).map(text)
      must(bold.length === 1 && bold[0] === 'המקום', `bold in the link: ${JSON.stringify(bold)}`)
      if (pages) await d.leavePagesView()
      await d.closeTab(linkTab)
      await d.closed(linkTab)
      return paragraphs[0]
    })
    for (const pages of [false, true]) await d.checkAlone(`own file (${pages ? 'Pages' : 'continuous'} view): a selection begun after a link that holds a page number: copied, cut and formatted at its place, scrolled away too; a cut that is refused leaves the clipboard`, async () => {
      const coded = makeDocx(pages ? 'קישור לעמוד בעמודים.docx' : 'קישור לעמוד.docx', CODED_LINK_PARTS)
      const codedTab = await d.open(coded)
      await d.drawn(false, 'opened')
      await d.startEditing()
      await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), pages)
      await waitFor(pages ? 'pages drawn' : 'the continuous view', () => page.evaluate((on) =>
        [...document.querySelectorAll('.paged-block[data-block][data-fast-doc-view-text-root]')].some((one) => one.offsetParent !== null) === on, pages), 30_000)
      await d.shows(BASE, 'the view asked for')
      await d.idle()
      await d.keepCopied()
      await d.selectDrawn(' עכשיו', 0, FILLER[0])
      await page.keyboard.press('Control+c')
      const copied = await d.copied('the copy written')
      must(copied === ` עכשיו ועוד מילים\n${FILLER[0]}`, `copied "${copied}"`)
      // the cut takes that text alone: the link before it is as it was in the file, and the undo gives both paragraphs back
      const original = CODED_LINK_PARTS['word/document.xml'].split('</w:p>')
      await page.keyboard.press('Control+x')
      const cut = await d.copied('the cut written')
      must(cut === copied, `cut "${cut}"`)
      await waitFor('the cut drawn', async () => !(await d.shownText()).includes('עכשיו'), 15_000)
      await d.idle()
      await page.keyboard.press('Control+s')
      await waitFor('the cut in the file', () => { try { return !readDocx(coded).documentXml.includes('עכשיו') } catch { return false } }, 20_000, 400)
      const afterCut = readDocx(coded).documentXml.split('</w:p>')
      const linkEnd = original[0].indexOf(CODED_LINK) + CODED_LINK.length
      must(afterCut[0].startsWith(original[0].slice(0, linkEnd)) && !/<w:t[ >]|fldChar|instrText/.test(afterCut[0].slice(linkEnd)), `the line cut: ${afterCut[0]}`)
      must(afterCut.length === original.length - 1 && afterCut.slice(1).join('</w:p>') === original.slice(2).join('</w:p>'), 'the cut changed the lines after it')
      await page.keyboard.press('Control+z')
      await d.shows('עכשיו ועוד מילים', 'the cut taken back')
      await d.idle()
      await page.keyboard.press('Control+s')
      await waitFor('the undo in the file', () => { try { return readDocx(coded).documentXml.includes('עכשיו') } catch { return false } }, 20_000, 400)
      must(readDocx(coded).documentXml === CODED_LINK_PARTS['word/document.xml'], 'the undo did not give the text back as it was')
      // from inside the last word to the document's end, its row scrolled away
      await d.selectDrawn('מילים', 2, null)
      await page.keyboard.press('Control+Shift+End')
      await sleep(300)
      await page.evaluate((last) => window.__fastDocViewTest.scrollToBlock(last), CODED_LINES.length)
      await d.shows(FILLER.at(-1), 'the end scrolled to')
      // both views keep the rows of a selection's ends mounted (useVirtualizedTextSelection, PagedViewHost pinSelectionRows), the lines between go; a row gone is useFastDocViewEditor.links.test.ts's
      const shown = await d.shownText()
      must(shown.includes(BASE), 'the row of the selection\'s start is not kept in the page')
      must(!shown.includes(FILLER[100]), 'a line far from both ends is still in the page')
      await page.keyboard.press('Control+b')
      await sleep(1500)
      await d.idle()
      // the contents field is in it: neither a cut nor a Delete takes it out, and the clipboard stays what it was
      await page.keyboard.press('Control+x')
      await sleep(1500)
      await d.idle()
      must(await page.evaluate(() => window.__copiedText) === null, `a refused cut wrote "${await page.evaluate(() => window.__copiedText)}"`)
      await page.keyboard.press('Delete')
      await sleep(1500)
      await d.idle()
      await page.keyboard.press('Control+s')
      await waitFor('Ctrl+S wrote the file', () => { try { return /<w:b\/>/.test(readDocx(coded).documentXml) } catch { return false } }, 20_000, 400)
      const { documentXml } = readDocx(coded)
      const text = (xml) => [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('')
      const written = documentXml.split('</w:p>').slice(0, -1)
      // the text's own bold: the paragraph's properties, where its mark's bold is, stand before its first run
      const bold = (xml) => xml.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/, '').split('</w:r>').filter((run) => /<w:b\/>/.test(run)).map(text).join('')
      must(written.length === CODED_LINES.length + 1, `${written.length} paragraphs: the refused cut or Delete changed the file`)
      must(documentXml.includes(CODED_LINK), 'the link is not as it was')
      must(text(written[0]) === `${BASE}כותרת 7 עכשיו ועוד מילים` && bold(written[0]) === 'לים', `bold in the first line: "${bold(written[0])}" of "${text(written[0])}"`)
      must(written.slice(1).every((one, index) => bold(one) === CODED_LINES[index]), 'a line after it is not bold whole')
      // selected on to the document's end: every paragraph's mark is in it, as in Word
      must(written.every((one) => /<w:pPr>(?:(?!<\/w:pPr>)[\s\S])*<w:rPr><w:b\/>/.test(one)), 'a paragraph\'s mark is not bold')
      await page.evaluate(() => { Object.assign(navigator.clipboard, window.__rigRealClipboard) })
      if (pages) await d.leavePagesView()
      await d.closeTab(codedTab)
      await d.closed(codedTab)
      return 'copied and cut after the link, taken back; bold to the end of the document, a cut and a Delete over a contents field refused'
    })
    for (const pages of [false, true]) await d.checkAlone(`own file (${pages ? 'Pages' : 'continuous'} view): a cut over paragraphs; select all, then Delete and a cut, with contents links at the document's edges`, async () => {
      const file = makeDocx(pages ? 'גזירה בעמודים.docx' : 'גזירה.docx', EDGE_LINK_PARTS)
      const tab = await d.open(file)
      const first = 'השורה הראשונה', last = 'השורה האחרונה'
      await d.shows(first, 'opened')
      await d.pressEdit()
      await waitFor('editing', d.isEditing, 30_000)
      await d.idle()
      await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), pages)
      await waitFor(pages ? 'pages drawn' : 'the continuous view', () => page.evaluate((on) =>
        [...document.querySelectorAll('.paged-block[data-block][data-fast-doc-view-text-root]')].some((one) => one.offsetParent !== null) === on, pages), 30_000)
      await d.shows(first, 'the view asked for')
      await d.idle()
      await d.keepCopied()
      const saved = () => readDocx(file)
      const links = (xml) => (xml.match(/<w:hyperlink\b/g) ?? []).length
      // a clipboard that refuses (asked in the key, which draws the cut as well: looked at once the key is over): drawn as cut meanwhile, then the text is there again, in the page and in the file, and what was typed meanwhile after it
      await d.selectDrawn(first, 5, 'השורה השנייה')
      await page.evaluate(() => { const { clipboard } = navigator, { write, writeText } = clipboard, refuse = () => { setTimeout(() => { window.__shownAtCopy = document.body.innerText }, 0); return new Promise((_, no) => setTimeout(() => no(new Error('refused by the check')), 400)) }
        window.__takeCopies = () => Object.assign(clipboard, { write, writeText }); Object.assign(clipboard, { write: refuse, writeText: refuse }) })
      await page.keyboard.press('Control+x')
      await page.keyboard.type('חד')
      await waitFor('the clipboard asked', () => page.evaluate(() => window.__shownAtCopy !== undefined), 15_000)
      must(!(await page.evaluate(() => window.__shownAtCopy)).includes('השנייה'), 'the cut was not drawn in its key')
      await waitFor('the text drawn again', async () => (await d.shownText()).includes('השורה השנייה') && (await d.shownText()).includes(first), 20_000)
      await page.evaluate(() => window.__takeCopies())
      await d.idle()
      await page.keyboard.type('ש')
      await d.idle()
      await page.keyboard.press('Control+s')
      await waitFor('the letters typed behind the refused cut in the file', () => { try { return saved().paragraphs.some((one) => one === 'השורה השנייהחדש') } catch { return false } }, 20_000, 400)
        .catch((e) => { throw new Error(`${e.message}: ${saved().paragraphs.join(' | ')}`) })
      must(saved().paragraphs.some((one) => one.includes(first)), 'a cut the clipboard refused is in the file')
      for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace')
      await sleep(500)      // (a script selects within the row's own redraw, which no key or mouse does: 0 of 80 tried)
      await d.idle()
      // a letter pressed right after the cut is typed where the cut was
      await d.selectDrawn(first, 5, 'השורה השנייה')
      await page.keyboard.press('Control+x')
      await page.keyboard.type('ק')
      const cut = await d.copied('the cut written')
      must(cut === ` ${first.slice(6)}\nהשורה השנייה`, `cut "${cut}"`)
      await d.idle()
      await page.waitForTimeout(500)
      await page.keyboard.type('ר')      // (its row drawn from the file since)
      await d.idle()
      await page.keyboard.press('Control+s')
      await waitFor('the cut in the file', () => { try { return !saved().documentXml.includes('השנייה') } catch { return false } }, 20_000, 400)
      const after = saved()
      must(links(after.documentXml) === 2 && after.documentXml.includes(last) && !after.documentXml.includes('הראשונה') && after.paragraphs.some((one) => one.includes(`${first.slice(0, 5)}קר`)), `after the cut: ${after.paragraphs.join(' / ')}`)
      // everything, by Delete: taken back, then by a cut
      await d.selectDrawn(last, 0, null)
      await page.keyboard.press('Control+a')
      await page.keyboard.press('Delete')
      await waitFor('everything deleted', async () => !(await d.shownText()).includes('כותרת') && !(await d.shownText()).includes(last), 20_000)
      await d.idle()
      await page.keyboard.press('Control+z')
      await waitFor('undone', async () => (await d.shownText()).split('כותרת').length === 3 && (await d.shownText()).includes(last), 20_000)
      await d.idle()
      await page.keyboard.press('Control+a')
      await page.keyboard.press('Control+x')
      const all = await d.copied('the cut of everything written')
      must(all.split('כותרת').length === 3 && all.includes(last), `cut "${all}"`)
      await waitFor('everything cut', async () => !(await d.shownText()).includes('כותרת') && !(await d.shownText()).includes(last), 20_000)
      await d.idle()
      await page.keyboard.press('Control+s')
      await waitFor('the empty document in the file', () => { try { return links(saved().documentXml) === 0 } catch { return false } }, 20_000, 400)
      const { documentXml } = saved()
      must(!/<w:t[ >]|<w:fldChar/.test(documentXml), `left in the file: ${documentXml.slice(-600)}`)
      await page.evaluate(() => { Object.assign(navigator.clipboard, window.__rigRealClipboard) })
      if (pages) await d.leavePagesView()
      await d.closeTab(tab)
      await d.closed(tab)
      return 'cut, deleted, taken back, cut whole'
    })
    await d.checkAlone('own file: an unsaved edit in a file another program will change; its original is kept', async () => {
      makeDocx(path.basename(changed.file))
      await d.open(changed.file)
      await waitFor('the file for reading', async () => !(await d.isEditing()) && await d.shownText() === BASE, 30_000)
      await d.startEditing()
      await d.type(changed.edit)
      await waitFor('the original kept', () => keptForRecovery().some((name) => name.endsWith('.original.docx')), 15_000)
        .catch((e) => { throw new Error(`${e.message}; kept: ${keptForRecovery()}`) })
      return 'kept'
    })
    await d.checkAlone('own file: an unsaved edit waits for the app to die', async () => {
      makeDocx(path.basename(crash.file))
      await d.open(crash.file)
      await waitFor('the file for reading', async () => !(await d.isEditing()) && await d.shownText() === BASE, 30_000)
      await d.startEditing()
      await d.type(crash.first)
      await storageOnDisk(page)
      must(savedText(crash.file) === BASE, 'written by itself')
      return 'typed, not saved'
    })
    await check('own file: no console errors before the app died', async () => noErrors(consoleErrors))
  }

  /** The file's tab is back with the session, in editing mode, and asks about the edit. */
  async function askedAgain(page, d) {
    await d.show(await waitFor('the tab back after the start', () => d.tabOf(crash.file), 30_000))
    await page.getByText(textOf((l) => l.saveFile.recoveredTitle)).first().waitFor({ timeout: 60_000 })
  }

  async function afterCrash(page) {
    const d = driver(page)
    await closeLibraryBanner(page)
    await check('own file: changed in another program after the crash: the unsaved version is a separate file, the file stays as changed', async () => {
      const kept = keptForRecovery().length
      writeDocxParts(changed.file, { ...PARTS, 'word/document.xml': PARTS['word/document.xml'].replace(BASE, `${BASE} ${changed.outside}`) })
      const id = await waitFor('the tab back after the start', () => d.tabOf(changed.file), 30_000)
      await d.show(id)
      await page.getByText(textOf((l) => l.rescued.title, false, notebookLocales)).first().waitFor({ timeout: 60_000 })
      const copy = changed.file.replace('.docx', ' (my version).docx')
      must(savedText(copy) === BASE + changed.edit, `the separate file holds "${savedText(copy)}"`)
      must(savedText(changed.file) === `${BASE} ${changed.outside}`, `the file holds "${savedText(changed.file)}"`)
      must(keptForRecovery().length === kept - 2, `the journal and the original are still kept: ${keptForRecovery()}`)
      await d.answer('extra')
      const copyTab = await waitFor('the separate file in a tab', () => d.tabOf(copy), 15_000)
      await d.shows(changed.edit, 'the separate file')
      await d.closeTab(copyTab)
      await d.closed(copyTab)
      await d.show(id)
      await d.shows(changed.outside, 'the file')
      await d.noDialog('the file again')
      await d.closeTab(id)
      await d.closed(id)
      return path.basename(copy)
    })
    await check('own file: the app and the service died: the unsaved edit is offered; restored, it waits for a save', async () => {
      await askedAgain(page, d)
      await d.answer('extra')
      await d.drawn(true, 'restored')
      await d.shows(crash.first, 'restored')
      must(savedText(crash.file) === BASE, 'written without a save')
      must((await d.unsaved()).length === 1, 'not marked unsaved')
      await page.keyboard.press('Control+s')
      await d.onDisk(crash.file, crash.first, 'saved after the restore')
      await d.type(crash.second)
      // AutoSave is on at the next start, with this edit not written yet: turned on past the save the edit itself set off
      await sleep(PAST_AUTO_SAVE_MS)
      await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewAutoSave = true })
      await storageOnDisk(page)
      must(!savedText(crash.file).includes(crash.second), 'written')
      return 'restored, saved; another edit waits'
    })
  }

  /** `closeApp` asks the app's windows to close, as their X does (null: no window here to close); `appGone` says whether it ended. */
  async function afterSecondCrash(page, consoleErrors, { closeApp, appGone }) {
    const d = driver(page)
    await closeLibraryBanner(page)
    await check('own file: the app alone died, AutoSave on: nothing is written while it asks; deleted, the file stays as saved', async () => {
      await askedAgain(page, d)
      await sleep(PAST_AUTO_SAVE_MS)
      must(!savedText(crash.file).includes(crash.second), 'written before the answer')
      await d.answer('confirm')
      await waitFor('the edit gone', async () => { const text = await d.shownText(); return text.includes(crash.first) && !text.includes(crash.second) }, 20_000)
      await d.nothingUnsaved()
      must(!savedText(crash.file).includes(crash.second), 'written')
      await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewAutoSave = false })
      return 'gone'
    })
    await check('own file: no console errors after the starts', async () => noErrors(consoleErrors))
    await check('own file: closing the app asks: cancel stays, save writes and the app ends', async () => {
      if (!closeApp) return { notChecked: 'the app has no window of its own here' }
      await d.type('ביציאה')
      closeApp()
      await d.answer('cancel')
      await sleep(1500)
      must(!appGone(), 'the app ended on cancel')
      closeApp()
      await page.locator('.dlg-btn[data-answer="extra"]:visible').click({ timeout: 15_000 })
      await waitFor('the app ended', appGone, 30_000)
      must(savedText(crash.file).includes('ביציאה'), `the app ended, the file holds "${savedText(crash.file)}"`)
      return 'cancelled, then saved and ended'
    })
  }

  return { beforeCrash, afterCrash, afterSecondCrash }
}
