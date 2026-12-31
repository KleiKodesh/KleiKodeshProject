/**
 * `--notebook` scenario of the hosted rig: a notebook (FastDocView in editing mode) in the real desktop host, driven
 * with real keys through the real relay -> service -> Core path. Typing, Enter, Backspace, paste, undo / redo, B/I/U,
 * styles, find & replace (Replace All = one undo step), footnotes, spelling, and editing in the Pages view; the text
 * is checked in the page AND in the saved .docx. Prints RESULT lines (timings) for the log.
 *
 * The runner has no library (seforim.db): the notebook's book is given through the test-hook seam
 * `window.__khTestNotebookBooks` (NotebooksPage, test-hook builds only). The nav's DEV gates are untouched: the rig
 * opens the notebook tab directly. No Divine Name in any text typed here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { BREAK_NOTEBOOK, checkBreakKeys } from './break-checks.mjs'
import { NESTED_NOTEBOOK, checkNestedKeys } from './nested-checks.mjs'
import { checksOf, notebookChecks } from './notebook-parts.mjs'
import { readDocx, saveAndReadDocx, writeDocxParts } from './docx-files.mjs'
import { BOTH_SETS, bothSetsAre, bothSetsIn, emptyClipboard, lettersCopied, readClipboard } from './both-sets.mjs'

const BOOK_ID = 990001
const TITLE = 'מחברת בדיקה'
/** Typed right after the first key, while the notebook is made and handed to its editor. */
const HAND_OVER_KEYS = 'בגדהוזחטי'

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN }
const max = (xs) => xs.reduce((a, b) => Math.max(a, b), 0)
const fmt = (x) => Number.isFinite(x) ? x.toFixed(1) : 'n/a'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** The notebook's find bar (VsCodeFindBar.vue). */
const FIND_INPUT = '.fast-doc-view-main [data-test="find-input"]'
const REPLACE_INPUT = '.fast-doc-view-main [data-test="replace-input"]'
const REPLACE_ALL = '.fast-doc-view-main [data-test="replace-all"]'
/** A note typed where it stands (FastDocViewInlineNoteEditor.vue). */
const NOTE_FIELD = '.inline-note-text'
/** Types in the note just put in, and goes back to the text. */
async function typeNote(page, text) {
  await page.locator(NOTE_FIELD).waitFor({ timeout: 10_000 })
  await page.waitForFunction((field) => document.activeElement?.matches(field), NOTE_FIELD, { timeout: 10_000 })
  await page.keyboard.type(text)
  await page.waitForFunction(([field, want]) => document.querySelector(field)?.textContent.replace(/\u00a0/g, ' ').includes(want), [NOTE_FIELD, text], { timeout: 10_000 })
  await page.keyboard.press('Escape')
  await page.locator(NOTE_FIELD).waitFor({ state: 'detached', timeout: 10_000 })
}

/** The paragraphs the page shows, in block order (one copy per block; drawn-only parts left out). */
/**
 * A real Enter key and, in its own turn right after the editor took it, a jump (`block`), the Pages view (`pages`), or a scroll of
 * `down` px that no wheel made (as the scrollbar and touch scroll: the page is told of it by its scroll event alone); `pages` with
 * `block`: the Pages view and a jump in it. Returns the first paragraph on the screen then - the reader's place, before the Pages
 * view is switched to, after a scroll - with how far the view went (`went`: the browser stops it at the end of the rows drawn).
 * The browser runs what is waiting (a microtask: Vue's nextTick) between the listeners of one key, so a caret far away may be brought
 * into the view before this listener runs, as VS Code reveals the cursor in the edit's own turn (cursor.ts CursorsController._executeEdit).
 * (document.execCommand will not do: Chromium tells the page no beforeinput for it, so the editor makes no Enter and the browser
 * splits the row's element by itself.)
 */
const enterAndInItsTurn = async (page, then) => {
  await page.evaluate(({ block, pages, down }) => {
    window.__enterTurn = null
    window.addEventListener('beforeinput', (event) => {
      if (event.inputType !== 'insertParagraph') return
      const view = event.target.closest('.windowed-scroller-viewport'), from = view.scrollTop
      if (down) view.scrollTop += down
      const box = view.getBoundingClientRect()
      const first = [...view.querySelectorAll('[data-fast-doc-view-text-root]')]
        .find((root) => {
          const rect = root.getBoundingClientRect()
          return !root.closest('.pinned-out-of-window') && root.textContent.trim() !== '' && rect.height > 0 && rect.bottom > box.top + 1 && rect.top < box.bottom
        })
      window.__enterTurn = { went: Math.round(view.scrollTop - from), first: first && { text: first.textContent, top: Math.round(first.getBoundingClientRect().top - box.top) } }
      if (pages) window.__fastDocViewTest.setPagesView(true)
      if (block !== undefined) void window.__fastDocViewTest.scrollToBlock(block)
    }, { once: true })
  }, then)
  await page.keyboard.press('Enter')
  const turn = await page.evaluate(() => window.__enterTurn)
  if (!turn) throw new Error('the Enter key did not reach the page')
  return turn
}
/** Where the paragraph with exactly this text stands, from the view's top (px): its copy nearest `near` (a page draws copies past its end); null: not drawn. */
const topOnScreen = (page, text, near) => page.evaluate(([wanted, near]) => {
  const tops = [...document.querySelectorAll('[data-fast-doc-view-text-root]')]
    .filter((root) => root.offsetParent !== null && !root.closest('.pinned-out-of-window') && root.textContent === wanted)
    .map((root) => Math.round(root.getBoundingClientRect().top - root.closest('.windowed-scroller-viewport').getBoundingClientRect().top))
  return tops.sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0] ?? null
}, [text, near])
/** The paragraphs on the screen (view, text, top from the view's top) and how far the view is scrolled. */
const screenNow = (page) => page.evaluate(() => {
  const view = [...document.querySelectorAll('.windowed-scroller-viewport:has([data-fast-doc-view-text-root])')].find((one) => one.offsetParent !== null)
  if (!view) return 'no view'
  const box = view.getBoundingClientRect(), shown = []
  for (const root of view.querySelectorAll('[data-fast-doc-view-text-root]')) {
    const rect = root.getBoundingClientRect()
    if (rect.height > 0 && rect.bottom > box.top && rect.top < box.bottom) shown.push([root.closest('.paged-block') ? 'page' : 'row', root.textContent.slice(0, 30), Math.round(rect.top - box.top)])
  }
  return JSON.stringify({ scrolled: Math.round(view.scrollTop), of: view.scrollHeight, height: view.clientHeight, first: shown[0], last: shown.at(-1) })
})
/**
 * A paragraph (by `block`, or the first whose text has `text`) that is on the screen: its text and its middle, else null. In the Pages
 * view the copy its page shows, not the ones a page draws past its end (clipped). `byPage`: its page at the top of the view is enough -
 * a jump, and the switch to the Pages view, show the block's page from its top (PagedView.jumpToBlock, openingPosition), and a page is taller than the window.
 */
const onTheScreen = (page, wanted) => page.evaluate(({ block, text, byPage }) => {
  for (const root of document.querySelectorAll('[data-fast-doc-view-text-root]')) {
    const row = root.closest('.windowed-scroller-row[data-index], .paged-block[data-block]')
    if (!row || root.offsetParent === null) continue
    if (block !== undefined ? Number(row.dataset.index ?? row.dataset.block) !== block : !root.textContent.includes(text)) continue
    const box = root.closest('.windowed-scroller-viewport').getBoundingClientRect(), rect = root.getBoundingClientRect()
    const body = root.closest('.paged-page-body')?.getBoundingClientRect(), sheet = root.closest('.paged-page')?.getBoundingClientRect()
    if (rect.height === 0 || (body && (rect.left >= body.right || rect.right <= body.left || rect.top >= body.bottom || rect.bottom <= body.top))) continue
    const isSeen = rect.bottom > box.top && rect.top < box.bottom
    const isPageAtTop = !!byPage && !!sheet && sheet.top < box.top + box.height / 4 && sheet.bottom > box.top + box.height / 4
    if (isSeen || isPageAtTop) return { text: root.textContent, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }
  return null
}, wanted)
export const pageParagraphs = (page) => page.evaluate(() => {
  const byBlock = new Map()
  for (const root of document.querySelectorAll('[data-fast-doc-view-text-root]')) {
    const row = root.closest('[data-index], .paged-block[data-block]')
    if (!row || row.offsetParent === null) continue
    const index = Number(row.dataset.index ?? row.dataset.block)
    if (byBlock.has(index)) continue
    const copy = root.cloneNode(true)
    for (const locked of copy.querySelectorAll('[contenteditable="false"]')) locked.remove()
    byBlock.set(index, copy.textContent.replace(/​/g, ''))
  }
  return [...byBlock.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1])
})

/** The drawn rows, each with its block number and text (pageParagraphs; the page draws only the rows near the viewport). Two rows of one number are two here. */
const drawnRowList = (page) => page.evaluate(() => {
  const rows = []
  for (const root of document.querySelectorAll('[data-fast-doc-view-text-root]')) {
    const row = root.closest('[data-index], .paged-block[data-block]')
    if (!row || row.offsetParent === null) continue
    const copy = root.cloneNode(true)
    for (const locked of copy.querySelectorAll('[contenteditable="false"]')) locked.remove()
    rows.push([Number(row.dataset.index ?? row.dataset.block), copy.textContent.replace(/\u200b/g, '')])
  }
  return rows
})

/** Their text by block. */
const drawnRows = async (page) => new Map(await drawnRowList(page))

/** The run properties (<w:rPr>) of the run (<w:r>) whose text holds `text`, or null. */
function runPropertiesOf(documentXml, text) {
  for (const run of documentXml.split('</w:r>')) {
    const start = Math.max(run.lastIndexOf('<w:r>'), run.lastIndexOf('<w:r '))
    if (start < 0) continue
    const body = run.slice(start)
    if (![...body.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].some((m) => m[1].includes(text))) continue
    return body.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/)?.[1] ?? ''
  }
  return null
}
/**
 * Every run with text in the first paragraph that reads `line`: { text, rPr }. Text looked for with runPropertiesOf must stand in one run, and a line of two directions, or typed in parts, is in several.
 * No such paragraph: an error with what the file has.
 */
export function runsOfLine(documentXml, line) {
  const textOf = (xml) => [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('')
  const paragraphs = (documentXml.split(/<w:body>/)[1] ?? '').split('</w:p>').slice(0, -1)
  const paragraph = paragraphs.find((p) => textOf(p) === line)
  if (paragraph === undefined) throw new Error(`no paragraph of the file reads "${line}": ${JSON.stringify(paragraphs.map(textOf))}`)
  return [...paragraph.matchAll(/<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>/g)]
    .map((m) => ({ text: textOf(m[1]), rPr: m[1].match(/^<w:rPr>([\s\S]*?)<\/w:rPr>/)?.[1] ?? '' }))
    .filter((run) => run.text !== '')
}
/** Of `wanted` ([name, pattern]), what a run lacks, with that run: '' when every run has all of it. */
export const lacking = (runs, wanted) => runs.map(({ text, rPr }) => [text, rPr, wanted.filter(([, re]) => !re.test(rPr)).map(([name]) => name)])
  .filter(([, , names]) => names.length).map(([text, rPr, names]) => `the run "${text}" lacks ${names.join(', ')}: <w:rPr>${rPr}</w:rPr>`).join('; ')
/** A toggle property on (<w:b/>, <w:b w:val="1|true|on"/>) - exact element name, so <w:bidi/> or <w:ind> never count. */
const toggleOn = (rPr, name) => new RegExp(`<w:${name}(?:\\s+w:val="(?:1|true|on)")?\\s*/>`).test(rPr)

/**
 * Another window to leave the app's for (`take`: it has the focus then; `isInFront`: the system says so; `leave`: it is gone); null: none can be had here. On Linux another page of the browser. On Windows a page of WebView2 is no
 * window on the screen and takes nothing from the app's: another program's own is (other-window.ps1), on the CI runner only, whose screen is nobody's.
 */
async function otherWindow(page) {
  if (process.platform !== 'win32') {
    const other = await page.context().newPage().catch(() => null)
    return other && { take: async () => { await other.bringToFront(); return { told: '', isInFront: false } }, leave: () => other.close() }
  }
  if (!process.env.CI) return null
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'other-window.ps1')
  const program = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', script], { stdio: ['pipe', 'pipe', 'pipe'] })
  let errors = ''
  program.stderr.on('data', (data) => { errors += data })
  const ended = new Promise((resolve) => { program.on('exit', resolve); program.on('error', (error) => { errors += error; resolve() }) })
  const lines = readline.createInterface({ input: program.stdout })[Symbol.asyncIterator]()
  const said = async (what, ms) => {
    let limit
    const line = await Promise.race([lines.next(), new Promise((resolve) => { limit = setTimeout(() => resolve({ value: `nothing in ${ms} ms` }), ms) })])
    clearTimeout(limit)
    if (!line.value?.startsWith(what)) { program.kill(); throw new Error(`the other window says "${line.value}", not "${what}": ${errors.slice(0, 400)}`) }
    return line.value
  }
  const ready = await said('ready', 60_000)
  return {
    take: async () => { program.stdin.write('take\n'); const there = await said('there', 5_000); return { told: ` (the app in front first: ${ready}; the other window: ${there})`, isInFront: /True$/.test(there.trim()) } },
    leave: async () => { program.stdin.end(); await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 5_000))]); program.kill() },
  }
}

/** `part`: only the checks of that part (notebook-parts.mjs), in a notebook of their own; null: all of them, one after the other. */
export async function runNotebookChecks({ page, check: runCheck, waitFor, root, consoleErrors, log, serviceErrors, part: asked = null }) {
  const names = asked ? checksOf(notebookChecks(), asked) : null
  // NB_ONLY=<regular expression>: while working on one check, only those it matches (a notebook is always opened first)
  const only = process.env.NB_ONLY ? new RegExp(`^notebook: a new notebook|no console errors|${process.env.NB_ONLY}`) : null
  // NB_REPEAT=<regular expression>: the checks it matches run eight times, where the whole scenario meets them (a failure that comes and goes)
  const repeated = process.env.NB_REPEAT ? new RegExp(process.env.NB_REPEAT) : null
  const check = async (name, run) => {
    if (only && !only.test(name)) return
    if (names && !names.includes(name)) return
    await runCheck(name, run)
    if (repeated?.test(name)) for (let time = 2; time <= 8; time++) await runCheck(`${name} (time ${time})`, run)
  }
  /** The checks from here on belong to this part (notebook-parts.mjs reads these lines): a new check goes among the ones it stands on. */
  const part = () => {}
  /** A ribbon tab clicked. The banner of a machine with no library (as the runner) hangs over the tabs: closed first, as a user would. */
  async function closeBanner() {
    const banner = page.locator('.service-banner')
    if (await banner.count()) {
      log(`banner closed: ${(await banner.first().innerText()).replace(/\s+/g, ' ')}`)
      await banner.first().locator('.service-banner-close').click()
      await banner.first().waitFor({ state: 'detached', timeout: 5_000 })
    }
  }
  async function ribbonTab(name) {
    await closeBanner()
    await page.locator(`[data-test="ribbon-tab-${name}"]`).click()
  }
  const call = (op, args) => page.evaluate(([o, a]) => window.__khTest.serviceCall(o, a), [op, args])
  const fdv = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  // the ribbon shows by default; checks before the Format Painter one ran without it (they find their inputs in the page)
  await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = false })
  const result = (name, value) => console.log(`RESULT ${name} ${value}`)
  const shot = async (name) => { try { await page.screenshot({ path: path.join(shots, `${name}.png`) }) } catch (e) { log(`screenshot ${name} failed: ${e.message}`) } }
  const shots = path.resolve(process.env.NOTEBOOK_ARTIFACTS ?? path.join(root, 'notebook-artifacts'))
  fs.mkdirSync(shots, { recursive: true })
  const folder = path.join(root, 'notebooks')
  fs.mkdirSync(folder, { recursive: true })
  let file = null
  let noDictionary = false

  // keydown -> next paint, for every key from here on
  await page.evaluate(() => {
    window.__nbPerf = []
    window.addEventListener('keydown', (e) => {
      const t0 = performance.now()
      requestAnimationFrame(() => setTimeout(() => window.__nbPerf.push({ key: e.key, ms: performance.now() - t0 }), 0))
    }, true)
  })
  const takePerf = () => page.evaluate(() => window.__nbPerf.splice(0))

  const editingHost = () => page.locator('[contenteditable="true"]:has([data-fast-doc-view-text-root])').first()
  /** The caret at the end of the document (Ctrl+End), in the editing host. */
  async function caretToEnd() {
    await page.locator('[data-fast-doc-view-text-root]:visible').last().click()
    // the click can land beside the text (an empty last row): the editing host takes the focus, as a user's click would
    await page.evaluate(() => {
      const host = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
      if (host && !host.contains(document.activeElement)) host.focus()
    })
    await page.keyboard.press('Control+End')
    await sleep(100)
  }
  // the typing run is sent (100-500 ms) and drawn back; on a busy machine the keys may still be queued after that
  const settle = async () => { await sleep(700); await waitFor('the keys typed taken in', async () => (await fdv())?.editorIdle !== false, 30_000) }

  /** The notebook saved (Ctrl+S) and read: what is in the file must be as `expectFn` says. */
  async function saveAndRead(expectFn, what) {
    const saved = await saveAndReadDocx(page, waitFor, file)
    if (!expectFn(saved)) throw new Error(`saved docx: ${what}; docx paragraphs: ${JSON.stringify(saved.paragraphs.slice(0, 200))}`)
    return saved
  }

  part('every')
  await check('notebook: a new notebook opens and takes the first key', async () => {
    await page.evaluate(([id, title, dir]) => {
      window.__khTestNotebookBooks = { [id]: { title, categoryPath: [] } }
      window.__khTest.settingsStore.notebooksFolder = dir
      window.__khTest.tabStore.openTab({ route: '/notebooks', bookId: id, title })
    }, [BOOK_ID, TITLE, folder])
    const draft = page.locator('.notebook-draft')
    await draft.waitFor({ timeout: 30_000 })
    await page.evaluate(() => {
      const trail = window.__nbKeyTrail = []
      const where = (t) => t ? `${t.tagName ?? t.nodeName}.${String(t.className ?? '').slice(0, 40)}` : String(t)
      for (const type of ['keydown', 'beforeinput', 'input', 'focusin', 'compositionend'])
        window.addEventListener(type, (e) => trail.push(`${type} ${e.key ?? e.data ?? ''} -> ${where(e.target)} active=${where(document.activeElement)}`), true)
    })
    await draft.click()
    await page.keyboard.type('א')
    // more keys at once, while the notebook is made and its editor comes up (the hand-over): none may be lost
    await page.keyboard.type(HAND_OVER_KEYS, { delay: 15 })
    // a key and its Backspace in the hand-over too (deletes are typed into the model as well)
    await page.keyboard.type('ך', { delay: 15 })
    await page.keyboard.press('Backspace')
    await waitFor('the editor on the made file', async () => {
      const s = await fdv()
      return s && s.blockCount > 0 && await page.locator('[data-fast-doc-view-text-root]').count() > 0
    }, 30_000)
    // the continuous view first (the Pages view has its own check below)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('the continuous view', () => page.evaluate(() => !document.querySelector('.paged-block[data-block]')), 15_000)
    // the editor settled: no key waiting for its caret or replay, no edit running (the test hook's flag)
    // and the page drawn from the model (the hand-over's last edit may still be redrawing when the editor goes idle)
    let first = ''
    await waitFor('the editor idle with the hand-over keys in order', async () => {
      first = (await pageParagraphs(page))[0] ?? ''
      return (await fdv())?.editorIdle === true && first === 'א' + HAND_OVER_KEYS
    }, 15_000).catch(() => undefined)
    if (first !== 'א' + HAND_OVER_KEYS || (await fdv())?.editorIdle !== true) throw new Error(`keys typed while the notebook was made: trail ${JSON.stringify(await page.evaluate(() => window.__nbKeyTrail))}; page shows ${JSON.stringify(first)} (all ${JSON.stringify(await pageParagraphs(page))}, editorIdle ${(await fdv())?.editorIdle})`)
    const view = await page.evaluate(() => ({ pages: !!document.querySelector('.paged-block[data-block]'), active: document.activeElement?.className ?? null }))
    log(`notebook open settled: ${JSON.stringify(view)}`)
    file = (await call('notebookFile', { folder, categoryPath: [], title: TITLE, create: false })).path
    if (!fs.existsSync(file)) throw new Error(`no notebook file at ${file}`)
    await shot('01-opened')
    return path.basename(file)
  })
  if (!file) return
  // a part of its own starts with the lines the typing check leaves (the find in the Pages view looks for one of them)
  if (asked && asked !== 'text') {
    await caretToEnd()
    for (const line of ['בדיקה ראשונה', 'שורה שנייה', 'שלישית']) {
      await page.keyboard.type(line, { delay: 15 })
      if (line !== 'שלישית') await page.keyboard.press('Enter')
    }
    await settle()
    await saveAndRead((d) => d.paragraphs[0] === 'א' + HAND_OVER_KEYS + 'בדיקה ראשונה' && d.paragraphs.includes('שורה שנייה') && d.paragraphs.includes('שלישית'), `the start of the part ${asked}`)
  }

  part('text')

  // A font that is not installed ("Frank Ruehl Libre", the notebook's own, on most machines) once had every installed font file read inside the
  // first draw, under the document's lock: 1.1 to 3.2 s here, 50 s once, and the first key waited behind it. Windows is asked for the file now
  // (LibreOffice: vcl/win/gdi/salfont.cxx ImplEnumDWriteSystemFonts). Counted: no font file opened to find one (Office's cloud fonts, in no folder on
  // the runner, are the only ones searched)
  await check('notebook: a new notebook - its first draw searches no font files', async () => {
    const line = /\[edit-timing\] service (\w+): waited ([\d.]+)ms for the document, held it ([\d.]+)ms \(index ([\d.]+)ms, read ([\d.]+)ms, fonts ([\d.]+)ms: (\d+) looked up ([\d.]+)ms, (\d+) files searched, slowest "([^"]*)"\)/g
    const tell = () => [...serviceErrors().matchAll(line)].map(([, asked, waited, held, , , fonts, lookUps, lookUpMs, files, slowest]) =>
      ({ asked, waited: +waited, held: +held, fonts: +fonts, lookUps: +lookUps, lookUpMs: +lookUpMs, files: +files, slowest }))
    await waitFor('the service to tell of a draw that met a font (KH_EDIT_TIMINGS=1?)', () => tell().some((one) => one.lookUps > 0), 30_000)
    const told = tell(), draws = told.filter((one) => one.lookUps > 0)
    const sum = (key) => draws.reduce((total, one) => total + one[key], 0)
    result('notebook.first-draw.held.ms', fmt(Math.max(...draws.map((one) => one.held)))); result('notebook.first-draw.font-look-up.ms', fmt(sum('lookUpMs')))
    if (sum('files') > 0) throw new Error(`${sum('files')} font files searched for ${sum('lookUps')} fonts: ${JSON.stringify(draws)}`)
    // the times are only told: they measure the runner too
    const longest = (key) => fmt(Math.max(...told.map((one) => one[key])))
    result('notebook.first-notebook.longest-wait.ms', longest('waited'))
    return `${sum('lookUps')} fonts looked up in ${fmt(sum('lookUpMs'))} ms, none searched for in the font files; the longest such draw ${fmt(Math.max(...draws.map((one) => one.held)))} ms, the longest wait for the document ${longest('waited')} ms`
  })

  await check('notebook: typing, Enter, Backspace (page and docx)', async () => {
    await caretToEnd()
    await page.keyboard.type('בדיקה ראשונה', { delay: 15 })
    await page.keyboard.press('Enter')
    await page.keyboard.type('שורה שנייה', { delay: 15 })
    await page.keyboard.press('Enter')
    await page.keyboard.type('שלישית ומחוקה', { delay: 15 })
    for (let i = 0; i < ' ומחוקה'.length; i++) await page.keyboard.press('Backspace')
    await settle()
    const shown = await pageParagraphs(page)
    if (!shown.some((p) => p.endsWith('בדיקה ראשונה')) || !shown.includes('שורה שנייה') || !shown.includes('שלישית'))
      throw new Error(`page: ${JSON.stringify(shown)}`)
    await saveAndRead((d) => d.paragraphs[0] === 'א' + HAND_OVER_KEYS + 'בדיקה ראשונה' && d.paragraphs.includes('שורה שנייה') && d.paragraphs.includes('שלישית'), 'typed lines')
    const perf = await takePerf()
    const keys = perf.filter((p) => p.key.length === 1).map((p) => p.ms)
    const enters = perf.filter((p) => p.key === 'Enter').map((p) => p.ms)
    const backs = perf.filter((p) => p.key === 'Backspace').map((p) => p.ms)
    result('keydown-to-paint.char.median.ms', fmt(median(keys))); result('keydown-to-paint.char.max.ms', fmt(max(keys)))
    result('keydown-to-paint.enter.median.ms', fmt(median(enters)))
    result('keydown-to-paint.backspace.median.ms', fmt(median(backs)))
    return `${shown.length} paragraphs; key ${fmt(median(keys))} ms median (n=${keys.length}), Enter ${fmt(median(enters))}, Backspace ${fmt(median(backs))}`
  })

  await check('notebook: Backspace at a paragraph start joins it', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await page.keyboard.type('מצורפת', { delay: 15 })
    await page.keyboard.press('Home')
    await page.keyboard.press('Backspace')
    await settle()
    const shown = await pageParagraphs(page)
    if (!shown.includes('שלישיתמצורפת')) throw new Error(`page: ${JSON.stringify(shown)}`)
    await saveAndRead((d) => d.paragraphs.includes('שלישיתמצורפת') && !d.paragraphs.includes('מצורפת'), 'joined paragraph')
    return 'joined (page and docx)'
  })

  await check('notebook: paste (clipboard, two lines)', async () => {
    const lines = ['הדבקה אחת', 'הדבקה שתיים']
    const set = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `Set-Clipboard -Value ([string]::Join([char]13 + [char]10, @('${lines[0]}', '${lines[1]}')))`])
    await caretToEnd()
    await page.keyboard.press('Enter')
    let how = 'OS clipboard + Ctrl+V'
    if (set.status === 0) await page.keyboard.press('Control+v')
    await sleep(1500)
    let shown = await pageParagraphs(page)
    if (!shown.includes(lines[1])) {
      how = 'beforeinput insertFromPaste (OS clipboard paste not seen)'
      await page.evaluate((text) => {
        const host = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
        const dt = new DataTransfer(); dt.setData('text/plain', text)
        host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: dt, bubbles: true, cancelable: true }))
      }, lines.join('\r\n'))
      await sleep(1500)
      shown = await pageParagraphs(page)
    }
    if (!shown.includes(lines[0]) || !shown.includes(lines[1])) throw new Error(`page: ${JSON.stringify(shown)}`)
    await saveAndRead((d) => d.paragraphs.includes(lines[0]) && d.paragraphs.includes(lines[1]), 'pasted lines')
    return how
  })

  await check('notebook: undo / redo (Ctrl+Z, Ctrl+Y)', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await settle()
    const before = await pageParagraphs(page)
    await page.keyboard.type('לביטול', { delay: 15 })
    await settle()
    const typed = await pageParagraphs(page)
    const changed = typed.map((p, i) => p !== before[i] ? i : -1).filter((i) => i >= 0)
    if (typed.length !== before.length || changed.length !== 1 || typed[changed[0]] !== before[changed[0]] + 'לביטול') throw new Error(`typed: ${JSON.stringify(typed)} before ${JSON.stringify(before)}`)
    const same = (want) => async () => JSON.stringify(await pageParagraphs(page)) === JSON.stringify(want)
    await page.keyboard.press('Control+z')
    await waitFor('undo restores the paragraphs exactly', same(before), 10_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await pageParagraphs(page))} want ${JSON.stringify(before)}`) })
    await page.keyboard.press('Control+y')
    await waitFor('redo restores the typed paragraphs exactly', same(typed), 10_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await pageParagraphs(page))} want ${JSON.stringify(typed)}`) })
    return 'undo and redo give back the exact paragraph lists'
  })

  await check('notebook: an Enter, a join, their undo and redo draw no row after them again', async () => {
    const started = await pageParagraphs(page)
    if (started.length < 5) throw new Error(`too few paragraphs: ${started.length}`)
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('End')
    await settle()
    // every row's text element marked, and what is drawn into it from now on
    await page.evaluate(() => {
      const roots = () => [...document.querySelectorAll('[data-fast-doc-view-text-root]')]
      window.__nbRows = {
        mark() {
          this.drawn = new Set()
          this.observer?.disconnect()
          this.observer = new MutationObserver((records) => { for (const { target } of records) { const root = (target.closest ? target : target.parentElement)?.closest('[data-fast-doc-view-text-root]'); if (root) this.drawn.add(root) } })
          for (const root of roots()) { root.__nbMarked = true; this.observer.observe(root, { childList: true, subtree: true, characterData: true }) }
        },
        // by place: the rows made anew, and the rows drawn again
        told() { return { made: roots().flatMap((root, i) => root.__nbMarked ? [] : [i]), drawn: roots().flatMap((root, i) => this.drawn.has(root) ? [i] : []) } },
      }
    })
    const told = []
    for (const [name, key, count] of [['Enter', 'Enter', 1], ['join', 'Backspace', 0], ['undo of the join', 'Control+z', 1], ['redo of the join', 'Control+y', 0], ['undo of the join again', 'Control+z', 1], ['undo of the Enter', 'Control+z', 0]]) {
      await page.evaluate(() => window.__nbRows.mark())
      await page.keyboard.press(key)
      await waitFor(`${name} drawn`, async () => (await pageParagraphs(page)).length === started.length + count, 10_000)
      await settle()
      const rows = await page.evaluate(() => window.__nbRows.told())
      told.push(`${name}: made ${JSON.stringify(rows.made)}, drawn again ${JSON.stringify(rows.drawn)}`)
      if (rows.made.length > 1 || [...rows.made, ...rows.drawn].some((at) => at > 1)) throw new Error(told.join('; '))
    }
    await page.evaluate(() => { window.__nbRows.observer.disconnect(); delete window.__nbRows })
    const now = await pageParagraphs(page)
    if (JSON.stringify(now) !== JSON.stringify(started)) throw new Error(`the text after them: ${JSON.stringify(now)} want ${JSON.stringify(started)}`)
    return `of ${started.length} rows, ${told.join('; ')}`
  })

  // ── Home > Clipboard (useFastDocViewClipboard) ──
  /** A paste event with this clipboard (text/html + text/plain) on the editing host, as Ctrl+V gives it. */
  const dispatchPaste = (html, text) => page.evaluate(([h, t]) => {
    const host = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
    const data = new DataTransfer()
    if (h) data.setData('text/html', h)
    data.setData('text/plain', t)
    host.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, [html, text])
  const clipboardState = () => page.evaluate(() => window.__fastDocViewTest.clipboardState())
  const pasteDone = async (what) => {
    await waitFor(`${what}: the paste done`, async () => { const s = await fdv(); const c = await clipboardState(); return s.editorIdle === true && c.pasting === 0 }, 60_000)
    await settle()
  }
  await check('notebook: a long document keeps its rows - a paste of 400 paragraphs, then an Enter in the middle, continuous and Pages view', async () => {
    const started = await pageParagraphs(page), blocksBefore = (await fdv()).blockCount, told = []
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('End')
    await settle()
    const CONTINUOUS = '.windowed-scroller-row'
    // the page of the change and the one after it, for the edit as drawn and as it comes back from the file
    const MOST_PAGES_DRAWN = 4
    const rowsMounted = () => page.evaluate((s) => document.querySelectorAll(s).length, CONTINUOUS)
    const before = await rowsMounted()
    await dispatchPaste('', Array.from({ length: 400 }, (_, i) => `שורה ${i}`).join('\n'))
    await pasteDone('400 lines')
    const count = (await fdv()).blockCount
    if (count < blocksBefore + 390) throw new Error(`blocks ${blocksBefore} -> ${count}`)
    const pasted = await rowsMounted()
    told.push(`paste of 400: ${before} -> ${pasted} rows mounted`)
    if (pasted > 300) throw new Error(told.join('; '))
    // the caret on a drawn paragraph near the middle of the screen, by a real click
    const clickIn = async () => {
      const at = await page.evaluate(() => {
        const roots = [...document.querySelectorAll('[data-fast-doc-view-text-root]')]
        const box = roots[0].closest('.windowed-scroller-viewport').getBoundingClientRect()
        const inView = roots.map((e) => e.getBoundingClientRect()).filter((r) => r.height > 0 && r.top > box.top + 40 && r.bottom < box.bottom - 40)
        const row = inView[Math.floor(inView.length / 2)]
        return row ? { x: row.left + row.width / 2, y: row.top + row.height / 2 } : null
      })
      if (!at) throw new Error('no paragraph in view to click')
      await page.mouse.click(at.x, at.y)
      await page.keyboard.press('End')
      await settle()
    }
    // the first text that starts in view and where: it must not move (the caret is further down); and the pages drawn from now on
    const readerText = () => page.evaluate(() => {
      const roots = [...document.querySelectorAll('[data-fast-doc-view-text-root]')], box = roots[0].closest('.windowed-scroller-viewport').getBoundingClientRect()
      const seen = roots.map((root) => ({ text: root.textContent, top: root.getBoundingClientRect().top - box.top, height: root.getBoundingClientRect().height })).filter((one) => one.height > 0 && one.top >= 0)
      return seen.sort((a, b) => a.top - b.top)[0]
    })
    const watchPages = () => page.evaluate(() => {
      window.__nbPages = { drawn: 0, observer: new MutationObserver((records) => { for (const { addedNodes } of records) for (const node of addedNodes) if (node.nodeType === 1 && node.matches('.paged-page')) window.__nbPages.drawn++ }) }
      window.__nbPages.observer.observe(document.body, { childList: true, subtree: true })
    })
    const pagesDrawn = () => page.evaluate(() => { window.__nbPages.observer.disconnect(); return window.__nbPages.drawn })
    /** Enter, join, undo and redo: every row shown before stays the same element, one new row at most, the reader's text in its place. */
    const keepsRows = async (where, selector) => {
      for (const [name, key] of [['Enter', 'Enter'], ['join', 'Backspace'], ['undo of the join', 'Control+z'], ['redo of the join', 'Control+y'], ['undo of the join again', 'Control+z'], ['undo of the Enter', 'Control+z']]) {
        const blocks = (await fdv()).blockCount
        const rows = await page.evaluate((s) => { const all = [...document.querySelectorAll(s)]; for (const row of document.querySelectorAll(s)) row.__nbKept = true; return all.length }, selector)
        const reader = await readerText()
        await watchPages()
        await page.keyboard.press(key)
        await waitFor(`${where}: ${name} drawn`, async () => (await fdv()).blockCount !== blocks, 20_000)
        await settle()
        const now = await page.evaluate((s) => { const all = [...document.querySelectorAll(s)]; return { all: all.length, made: all.filter((row) => !row.__nbKept).length } }, selector)
        const pages = await pagesDrawn(), after = await readerText()
        told.push(`${where}, ${name}: ${rows} -> ${now.all} rows, ${now.made} made${pages ? `, ${pages} pages drawn` : ''}`)
        if (after?.text !== reader.text || Math.abs(after.top - reader.top) > 1) throw new Error(`the reader's text moved: ${JSON.stringify(reader)} became ${JSON.stringify(after)}; ${told.join('; ')}`)
        if (pages > MOST_PAGES_DRAWN) throw new Error(`pages drawn again: ${told.join('; ')}`)
        if (now.all > rows + 1 || now.made > 1) throw new Error(told.join('; '))
      }
    }
    try {
      const middle = await page.evaluate(() => { const r = document.querySelector('.windowed-scroller-viewport:has([data-fast-doc-view-text-root])').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
      // in the middle of the document and at its end (scrolled to the last line: what is above it must not slide either)
      const edited = async (where, selector) => {
        for (const place of ['middle', 'end']) {
          await page.evaluate((block) => window.__fastDocViewTest.scrollToBlock(block), blocksBefore + 200)
          await settle()
          await page.mouse.move(middle.x, middle.y)
          if (place === 'end') for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, 1500); await sleep(40) }
          await settle()
          if (place === 'end' && !await page.evaluate(() => { const v = document.querySelector('[data-fast-doc-view-text-root]').closest('.windowed-scroller-viewport'); return v.scrollTop >= v.scrollHeight - v.clientHeight - 1 })) throw new Error(`${where}: the end was not reached`)
          await clickIn()
          await keepsRows(`${where}, ${place}`, selector)
        }
      }
      /** The drawn text of block `block`, or null; `inView`: only when it is on the screen. */
      const textAt = (block) => page.evaluate((index) => {
        for (const one of document.querySelectorAll(`.windowed-scroller-row[data-index="${index}"], .paged-block[data-block="${index}"]`)) {
          const root = one.matches('[data-fast-doc-view-text-root]') ? one : one.querySelector('[data-fast-doc-view-text-root]')
          if (root) return root.textContent
        }
        return null
      }, block)
      const jumpTarget = blocksBefore + 300
      /** `byPage` (a jump): in the Pages view its page at the top is enough; typing shows its own line. */
      const comesUp = async (what, block, text, byPage = true) => {
        await waitFor(`${what}: block ${block} ("${text}") on the screen`, async () => (await onTheScreen(page, { block, byPage }))?.text === text, 10_000)
          .catch(async (e) => { throw new Error(`${e.message}; on the screen: ${await screenNow(page)}`) })
        told.push(what)
      }
      /** Goes back above the jump's target and clicks at a paragraph's end: that paragraph. */
      const enterFrom = async (where) => {
        await page.evaluate((block) => window.__fastDocViewTest.scrollToBlock(block), blocksBefore + 20)
        await settle()
        await clickIn()
        const at = await page.evaluate(() => {
          const row = getSelection().focusNode?.parentElement?.closest('.windowed-scroller-row[data-index], .paged-block[data-block]')
          return row ? Number(row.dataset.index ?? row.dataset.block) : null
        })
        if (at === null) throw new Error(`${where}: the caret is in no paragraph`)
        return { block: at, text: await textAt(at) }
      }
      const undoneTo = async (what, blocks) => {
        for (let step = 0; step < 4 && (await fdv()).blockCount !== blocks; step++) {
          await page.keyboard.press('Control+z')
          await settle()
        }
        await waitFor(what, async () => (await fdv()).blockCount === blocks, 20_000)
        await settle()
      }
      /** An Enter and, in the same turn, a jump far below it: the jump ends on its block. */
      const jumpAfterEnter = async (where) => {
        await page.evaluate((block) => window.__fastDocViewTest.scrollToBlock(block), jumpTarget)
        await waitFor(`${where}: the jump's target drawn`, async () => !!(await textAt(jumpTarget)), 20_000)
        const text = await textAt(jumpTarget), blocks = (await fdv()).blockCount
        await page.evaluate((block) => window.__fastDocViewTest.scrollToBlock(block), blocksBefore + 20)
        await settle()
        await clickIn()
        await enterAndInItsTurn(page, { block: jumpTarget + 1 })
        await comesUp(`${where}: a jump in the turn of an Enter`, jumpTarget + 1, text)
        if ((await fdv()).blockCount !== blocks + 1) throw new Error(`${where}: no Enter was made; ${told.join('; ')}`)
        await settle()
        await page.keyboard.press('Control+z')
        await waitFor(`${where}: the Enter undone`, async () => (await fdv()).blockCount === blocks, 20_000)
        await settle()
        // keys typed after the jump go in the new paragraph, in order, and bring it back (typing shows its caret): typed at once, and
        // typed when the wait for the caret's paragraph is over (it is not drawn, the caret stands in no paragraph)
        const typed = 'אבגדה'
        for (const [when, wait] of [['at once', 0], ['a moment', 1500]]) {
          const before = await enterFrom(where)
          await enterAndInItsTurn(page, { block: jumpTarget + 1 })
          if (wait > 0) {
            await comesUp(`${where}: a jump, before typing`, jumpTarget + 1, text)
            await sleep(wait)
          }
          await page.keyboard.type(typed)
          await comesUp(`${where}: typed ${when} after an Enter and a jump`, before.block + 1, typed, false)
          await settle()
          if (await textAt(before.block) !== before.text) throw new Error(`${where}: the paragraph above was typed in: ${JSON.stringify([before.text, await textAt(before.block)])}`)
          await undoneTo(`${where}: the typing and the Enter undone`, blocks)
        }
        // a scroll no wheel made stands too: the Enter's caret does not take the view back
        await enterFrom(where)
        // (what stands is the text the reader scrolled to: the scroll position itself changes as rows above are taken out)
        const { went, first } = await enterAndInItsTurn(page, { down: 5000 })
        if (went < 1000 || !first) throw new Error(`${where}: the scroll in the turn of an Enter went ${went} px only, nothing was tested; ${await screenNow(page)}`)
        await waitFor(`${where}: the Enter before a scroll`, async () => (await fdv()).blockCount === blocks + 1, 20_000)
        await settle()
        await sleep(500)
        const stands = await topOnScreen(page, first.text, first.top)
        if (stands === null || Math.abs(stands - first.top) > 200) throw new Error(`${where}: scrolled ${went} px in the turn of an Enter to "${first.text}" ${first.top} px down, it stands at ${stands}; ${await screenNow(page)}`)
        told.push(`${where}: a scroll in the turn of an Enter stands (${went} px)`)
        await undoneTo(`${where}: the Enter before the scroll undone`, blocks)
        return text
      }
      await edited('continuous', CONTINUOUS)
      const targetText = await jumpAfterEnter('continuous')
      await page.evaluate((block) => window.__fastDocViewTest.scrollToBlock(block), 0)
      await settle()
      // the Pages view is there a frame later and still opens: a jump then is not lost
      await page.evaluate((block) => new Promise((resolve) => {
        window.__fastDocViewTest.setPagesView(true)
        requestAnimationFrame(() => setTimeout(() => { void window.__fastDocViewTest.scrollToBlock(block); resolve() }))
      }), jumpTarget)
      await comesUp('a jump while the Pages view opens', jumpTarget, targetText)
      // and in the very turn of the switch, when there is no Pages view at all
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
      await settle()
      await page.evaluate((block) => window.__fastDocViewTest.scrollToBlock(block), 0)
      await settle()
      await page.evaluate((block) => { window.__fastDocViewTest.setPagesView(true); void window.__fastDocViewTest.scrollToBlock(block) }, jumpTarget)
      await comesUp('a jump in the turn of the switch to the Pages view', jumpTarget, targetText)
      await waitFor('pages drawn', async () => page.evaluate(() => document.querySelector('.paged-block[data-block]') !== null && !document.querySelector('.paged-page-loading')), 60_000)
      await sleep(1500)
      await edited('Pages view', '.paged-row')
      await jumpAfterEnter('Pages view')
    } finally {
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
      await settle()
      // back to the text the next checks expect (the caret back in the text first: the view was switched under it)
      await clickIn()
      for (let i = 0; i < 4 && (await fdv()).blockCount !== blocksBefore; i++) { await page.keyboard.press('Control+z'); await settle() }
      await page.keyboard.press('Control+Home')
      await settle()
    }
    const now = await pageParagraphs(page)
    if (JSON.stringify(now) !== JSON.stringify(started)) throw new Error(`the text after them: ${JSON.stringify(now).slice(0, 300)} want ${JSON.stringify(started).slice(0, 300)}; ${told.join('; ')}`)
    return told.join('; ')
  })

  /** The first drawn occurrence of `word`: its box (window coordinates), or null. */
  const wordBox = (word, whole) => page.evaluate(([w, all]) => {
      for (const root of document.querySelectorAll('[data-fast-doc-view-text-root]')) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.data.indexOf(w)
          if (at < 0) continue
          const range = document.createRange()
          if (all) { range.setStart(node, at); range.setEnd(node, at + w.length) } else { range.setStart(node, at + 1); range.setEnd(node, at + 2) }
          const rect = range.getBoundingClientRect()
          if (rect.width === 0) continue
          return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 }
        }
      }
      return null
    }, [word, whole])
  /** Double-clicks the first drawn occurrence of `word` (selects it). */
  async function doubleClickWord(word) {
    const box = await wordBox(word, false)
    if (!box) throw new Error(`"${word}" is not drawn`)
    await page.mouse.dblclick((box.left + box.right) / 2, box.y)
    await sleep(300)
  }
  /** Selects `word` with one press-drag-release (one pointerup, as a user's selection for the Format Painter). */
  async function dragSelectWord(word) {
    const box = await wordBox(word, true)
    if (!box) throw new Error(`"${word}" is not drawn`)
    await page.mouse.move(box.right + 4, box.y)
    await page.mouse.down()
    await page.mouse.move((box.left + box.right) / 2, box.y, { steps: 3 })
    await page.mouse.move(box.left - 4, box.y, { steps: 3 })
    await page.mouse.up()
    await sleep(400)
  }
  const paragraphOf = (documentXml, text) => documentXml.split('</w:p>').find((p) => [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('').includes(text)) ?? ''
  const WORD_HTML = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p.MsoNormal{margin:0}</style></head><body lang=HE dir=RTL>
<!--StartFragment--><h1 dir=RTL>כותרת מודבקת</h1>
<p class=MsoNormal dir=RTL>רגיל <b>מודגש מודבק</b> <span style='color:#C00000'>אדום מודבק</span><o:p></o:p></p>
<p class=MsoNormal dir=RTL><i>נטוי מודבק</i><o:p></o:p></p><!--EndFragment--></body></html>`
  const WORD_TEXT = 'כותרת מודבקת\r\nרגיל מודגש מודבק אדום מודבק\r\nנטוי מודבק'

  await check('notebook: rich paste from Word (Keep Source Formatting), page and docx', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await settle()
    const before = (await fdv()).blockCount
    const t0 = Date.now()
    await dispatchPaste(WORD_HTML, WORD_TEXT)
    await pasteDone('Word HTML')
    const ms = Date.now() - t0
    const shown = await pageParagraphs(page)
    for (const want of ['כותרת מודבקת', 'רגיל מודגש מודבק אדום מודבק', 'נטוי מודבק'])
      if (!shown.includes(want)) throw new Error(`page lacks ${JSON.stringify(want)}: ${JSON.stringify(shown.slice(-5))}`)
    if ((await fdv()).blockCount !== before + 2) throw new Error(`blocks ${before} -> ${(await fdv()).blockCount}, expected +2`)
    const c = await clipboardState()
    if (c.lastOption !== 'keepSource' || !c.optionsShown) throw new Error(`paste options ${JSON.stringify(c)}`)
    const d = await saveAndRead((x) => x.paragraphs.includes('נטוי מודבק'), 'rich paste')
    const bold = runPropertiesOf(d.documentXml, 'מודגש מודבק'), red = runPropertiesOf(d.documentXml, 'אדום מודבק'), italic = runPropertiesOf(d.documentXml, 'נטוי מודבק')
    if (!bold || !toggleOn(bold, 'b')) throw new Error(`bold run: ${bold}`)
    if (!red || !/<w:color w:val="C00000"/.test(red)) throw new Error(`red run: ${red}`)
    if (!italic || !toggleOn(italic, 'i')) throw new Error(`italic run: ${italic}`)
    const heading = paragraphOf(d.documentXml, 'כותרת מודבקת')
    const style = heading.match(/<w:pStyle w:val="([^"]+)"/)?.[1]
    const styleName = style && d.stylesXml.split('</w:style>').find((x) => x.includes(`w:styleId="${style}"`))?.match(/<w:name w:val="([^"]+)"/)?.[1]
    if (style !== 'Heading1' && !/^heading 1$/i.test(styleName ?? '')) throw new Error(`the pasted heading is not Heading 1: ${heading.slice(0, 300)}`)
    await shot('03-rich-paste')
    result('rich-paste-word-ms', ms)
    return `${ms} ms; bold, red, italic runs and Heading 1 in the docx; paste options shown`
  })

  await check('notebook: paste options (Ctrl, then M / Ctrl+., then T) re-paste as one undo step', async () => {
    const blocks = (await fdv()).blockCount
    await page.keyboard.down('Control'); await page.keyboard.up('Control')
    await waitFor('the options open (lone Ctrl)', async () => (await clipboardState()).optionsMenuOpen, 5_000)
    await page.keyboard.press('m')
    await waitFor('merged', async () => (await clipboardState()).lastOption === 'merge', 30_000)
    await pasteDone('merge')
    let d = await saveAndRead((x) => x.paragraphs.includes('נטוי מודבק') && !/C00000/.test(runPropertiesOf(x.documentXml, 'אדום מודבק') ?? 'C00000'), 'merge formatting')
    if (!toggleOn(runPropertiesOf(d.documentXml, 'מודגש מודבק') ?? '', 'b')) throw new Error('merge lost the bold emphasis')
    if (/<w:pStyle w:val="Heading1"/.test(paragraphOf(d.documentXml, 'כותרת מודבקת'))) throw new Error('merge kept the source heading style')
    if ((await fdv()).blockCount !== blocks) throw new Error(`blocks ${blocks} -> ${(await fdv()).blockCount}: the option did not replace the paste`)
    await page.keyboard.press('Control+Period')
    await waitFor('the options open (Ctrl+.)', async () => (await clipboardState()).optionsMenuOpen, 5_000)
    await page.keyboard.press('t')
    await waitFor('text only', async () => (await clipboardState()).lastOption === 'textOnly', 30_000)
    await pasteDone('text only')
    d = await saveAndRead((x) => x.paragraphs.includes('נטוי מודבק') && !toggleOn(runPropertiesOf(x.documentXml, 'מודגש מודבק') ?? '<w:b/>', 'b'), 'keep text only')
    if (toggleOn(runPropertiesOf(d.documentXml, 'נטוי מודבק') ?? '', 'i')) throw new Error('text only kept the italic')
    if ((await fdv()).blockCount !== blocks) throw new Error(`blocks ${blocks} -> ${(await fdv()).blockCount}`)
    // the whole paste is one undo step
    await page.keyboard.press('Control+z')
    await waitFor('the paste undone in one step', async () => !(await pageParagraphs(page)).some((p) => p.includes('מודבק')), 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await pageParagraphs(page)).slice(-5))}`) })
    if ((await fdv()).blockCount !== blocks - 2) throw new Error(`after undo ${(await fdv()).blockCount} blocks, expected ${blocks - 2}`)
    return 'keep source -> merge (red gone, bold kept, no heading) -> text only (plain); one Ctrl+Z took the paste back'
  })

  // ── Letters with both of Word's sets of looks, Latin and right-to-left (both-sets.mjs) ──
  const text2 = BOTH_SETS.text, kept = BOTH_SETS.kept, count = async () => (await pageParagraphs(page)).filter((one) => one === text2).length
  const saved = async (what, ...wanted) => {
    let last = null
    await saveAndRead((x) => { last = x; return bothSetsAre(x.documentXml, wanted) }, what).catch(() => {})
    if (!last || !bothSetsAre(last.documentXml, wanted)) throw new Error(`${what}: ${JSON.stringify(last && bothSetsIn(last.documentXml))}, wanted ${JSON.stringify(wanted)}`)
  }
  await check('notebook: a paste keeps both sets of letters, Latin and right-to-left, from Word and from its own copy', async () => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
    const option = async (key, name) => {
      await page.keyboard.press('Control+Period')
      await waitFor('the options open', async () => (await clipboardState()).optionsMenuOpen, 5_000)
      await page.keyboard.press(key)
      await waitFor(name, async () => (await clipboardState()).lastOption === name, 30_000)
      await pasteDone(name)
    }
    await caretToEnd()
    await page.keyboard.press('Enter')
    await settle()
    await dispatchPaste(`<html><body><!--StartFragment-->${BOTH_SETS.paragraph.repeat(2)}<!--EndFragment--></body></html>`, `${text2}\r\n${text2}`)
    await pasteDone('two sets')
    await saved('Keep Source Formatting', kept, kept)
    // its own copy, by the keys: over paragraphs
    await emptyClipboard(page)
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+ArrowDown')
    await page.keyboard.press('Shift+End')
    await page.keyboard.press('Control+c')
    await waitFor('the copy', () => page.evaluate(async () => (await navigator.clipboard.readText()).includes('ab')), 10_000)
    await caretToEnd()
    await page.keyboard.press('Enter')
    await settle()
    await page.keyboard.press('Control+v')
    await waitFor('pasted', async () => await count() === 4, 10_000)
    await pasteDone('its own copy')
    await saved('its own copy', kept, kept, kept, kept)
    await option('t', 'textOnly')
    await option('m', 'merge')
    const looks = bothSetsIn((await saveAndRead((x) => bothSetsIn(x.documentXml).length === 4, 'merged')).documentXml)
    if (!BOTH_SETS.merged.every((one) => looks.slice(2).flat().every((run) => run.includes(one)))) throw new Error(`Merge Formatting: ${JSON.stringify(looks)}`)
    await option('k', 'keepSource')
    await saved('Keep Source Formatting again', kept, kept, kept, kept)
    await page.keyboard.press('Control+z')
    await waitFor('undone', async () => await count() === 2, 10_000)
    await page.keyboard.press('Control+y')
    await waitFor('made again', async () => await count() === 4, 10_000)
    await saved('undone and made again', kept, kept, kept, kept)
    // the next check starts on a line of its own look
    await page.keyboard.press('Control+z')
    await settle()
    return 'fonts, sizes, bold and italic of both sets in the docx; merged: bold and italic'
  })

  await check('notebook: a part of one paragraph copied and cut keeps both sets of letters, in both views, behind letters still on their way and with the window left at once', async () => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
    const others = (await pageParagraphs(page)).length, told = []
    const wholeLine = async () => { await page.keyboard.press('Home'); await page.keyboard.press('Shift+End') }
    for (const pages of [false, true]) {
      const view = pages ? 'Pages view' : 'continuous view'
      await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), pages)
      await settle()
      await caretToEnd()
      await page.keyboard.press('Enter')
      await settle()
      await dispatchPaste(BOTH_SETS.letters, text2)
      await pasteDone(`${view}: two sets`)
      if ((await pageParagraphs(page)).length !== others + 1) throw new Error(`${view}: letters pasted made paragraphs`)
      // copied, and put into a line of its own
      await wholeLine()
      await emptyClipboard(page)
      await page.keyboard.press('Control+c')
      await lettersCopied(page, waitFor, text2)
      await page.keyboard.press('End')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Control+v')
      await waitFor(`${view}: pasted`, async () => await count() === 4, 10_000)
      await pasteDone(view)
      await saved(`${view}: its own copy of one line`, kept, kept, kept, kept)
      // cut right behind a letter typed: the letter is in it
      await emptyClipboard(page)
      await page.keyboard.press('End')
      await page.keyboard.type('x')
      await wholeLine()
      await page.keyboard.press('Control+x')
      await lettersCopied(page, waitFor, `${text2}x`)
      await waitFor(`${view}: cut`, async () => await count() === 3, 10_000)
      await settle()
      await page.keyboard.press('Control+v')
      await waitFor(`${view}: pasted back`, async () => (await pageParagraphs(page)).includes(`${text2}x`), 10_000)
      await pasteDone(view)
      await page.keyboard.press('Backspace')
      await settle()
      await saved(`${view}: cut and pasted back`, kept, kept, kept, kept)
      told.push(view)
      for (let i = 0; i < 30 && (await pageParagraphs(page)).length > others; i++) { await page.keyboard.press('Control+z'); await settle() }
      if (await count() !== 2) throw new Error(`${view}: undone: ${await count()} lines`)
    }
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await settle()
    // how long from the key until the clipboard has all of it: a word, 30,000 letters of one paragraph, that and the one before it
    await caretToEnd()
    await page.keyboard.press('Enter')
    await settle()
    await dispatchPaste('', 'word '.repeat(6_000).trim())
    await pasteDone('30,000 letters')
    await page.evaluate(() => {
      const clipboard = navigator.clipboard, write = clipboard.write.bind(clipboard)
      window.__copy = { at: 0, took: null }
      window.addEventListener('keydown', (event) => { if (event.code === 'KeyC') window.__copy = { at: performance.now(), took: null } }, true)
      clipboard.write = async (items) => { await write(items); window.__copy.took = performance.now() - window.__copy.at }
    })
    for (const [what, back, letters] of [['a word', 0, 4], ['30,000 letters', 0, 29_999], ['those and the paragraph before', 1, null]]) {
      const times = []
      for (let i = 0; i < 5; i++) {
        const length = await page.evaluate(([back, letters]) => {
          const roots = [...document.querySelectorAll('[data-fast-doc-view-text-root]')].filter((one) => one.textContent), last = roots.at(-1), texts = (root) => { const all = [], walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); while (walker.nextNode()) all.push(walker.currentNode); return all }
          const start = texts(roots.at(-1 - back))[0], ends = texts(last)
          let left = letters ?? last.textContent.length
          const end = ends.find((one) => left <= one.length || (left -= one.length, false)) ?? ends.at(-1)
          getSelection().setBaseAndExtent(start, 0, end, Math.min(left, end.length))
          return getSelection().toString().length
        }, [back, letters])
        await page.waitForTimeout(150)
        await emptyClipboard(page)
        await page.keyboard.press('Control+c')
        await waitFor(`${what}: copied`, () => page.evaluate(() => window.__copy.took !== null), 10_000)
        const held = await readClipboard(page)
        if (!held?.['text/html'] || held['text/plain'].length < (letters ?? 30_000)) throw new Error(`${what}: ${held?.['text/plain'].length} letters copied of ${length} selected`)
        times.push(await page.evaluate(() => window.__copy.took))
      }
      told.push(`${what} ${times.sort((a, b) => a - b)[2].toFixed(1)} ms`)
    }
    await page.evaluate(() => { delete navigator.clipboard.write })
    for (let i = 0; i < 10 && (await pageParagraphs(page)).length > others; i++) { await caretToEnd(); await page.keyboard.press('Control+z'); await settle() }
    // the window left right after the key, the service's answer only then
    await caretToEnd()
    await page.keyboard.press('Enter')
    await settle()
    await dispatchPaste(BOTH_SETS.letters, text2)
    await pasteDone('two sets')
    const cdp = await page.context().newCDPSession(page).catch(() => null), other = cdp && await otherWindow(page)
    if (other) {
      await page.bringToFront()
      await wholeLine()
      await emptyClipboard(page)
      await page.evaluate(() => {
        const Real = window.__realClipboardItem = window.ClipboardItem
        window.ClipboardItem = class extends Real { constructor(data) { super(Object.fromEntries(Object.entries(data).map(([type, blob]) => [type, Promise.resolve(blob).then((one) => new Promise((done) => setTimeout(() => done(one), 1500)))]))) } }
      })
      let left = ''
      try {
        await page.keyboard.press('Control+c')
        await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false })
        const how = await other.take()
        // (told to the page a moment after the system has done it; the clipboard's answer is 1.5 s away)
        for (let i = 0; i < 20 && await page.evaluate(() => document.hasFocus()); i++) await page.waitForTimeout(25)
        // (another program's window in front is the proof itself: the browser in the app may not have been told)
        const isTold = !await page.evaluate(() => document.hasFocus())
        if (!isTold && !how.isInFront) throw new Error(`the window still has the focus${how.told}`)
        left = `the window left before the answer${how.told}${isTold ? '' : ', the page not told of it'}`
        await page.waitForTimeout(2_500)
      } finally {
        await other.leave()
        await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
        await page.bringToFront()
        await page.evaluate(() => { window.ClipboardItem = window.__realClipboardItem })
      }
      await lettersCopied(page, waitFor, text2)
      told.push(left)
    } else told.push('the window left: not tried, this rig opens no other window')
    await page.keyboard.press('Control+z')
    await settle()
    return told.join(', ')
  })

  await check('notebook: copy, paste, cut and longer selections key on key, nothing waited for: a paste is of the copy before it, a copy of what is selected then', async () => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
    const others = (await pageParagraphs(page)).length, lines = await count(), as = Array(lines + 2).fill(kept)
    const wholeLine = async () => { await page.keyboard.press('Home'); await page.keyboard.press('Shift+End') }
    for (const pages of [false, true]) {
      const view = pages ? 'Pages view' : 'continuous view'
      await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), pages)
      await settle()
      // a paste takes the copy pressed right before it, looks and all; a selection made longer right behind a copy is what the next one takes
      const undone = async () => { for (let i = 0; i < 30 && (await pageParagraphs(page)).length > others; i++) { await page.keyboard.press('Control+z'); await settle() } }
      const copiedIs = async (what, wanted) => {
        let held = null
        await waitFor(what, async () => { held = await readClipboard(page); return held?.['text/plain'] === wanted }, 5_000).catch(() => { throw new Error(`${view}: ${what}: "${held?.['text/plain']}" on the clipboard, not "${wanted}"`) })
      }
      for (let round = 0; round < 3; round++) {
        await caretToEnd()
        await page.keyboard.press('Enter')
        await settle()
        await dispatchPaste(BOTH_SETS.letters, text2)
        await pasteDone(`${view}: two sets again`)
        await wholeLine()
        await emptyClipboard(page)
        for (const key of ['Control+c', 'End', 'Enter', 'Control+v']) await page.keyboard.press(key)
        await waitFor(`${view}: pasted at once`, async () => await count() === lines + 2, 10_000).catch((e) => { throw new Error(`${e.message}: ${round}`) })
        await pasteDone(view)
        await saved(`${view}: pasted right after the copy`, ...as)
        await undone()
      }
      for (let round = 0; round < 3; round++) for (const isBehindEnter of [false, true]) for (const cuts of [false, true]) {
        await caretToEnd()
        await page.keyboard.press('Enter')
        if (!isBehindEnter) await settle()
        await page.keyboard.type('אבגד')
        if (!isBehindEnter) await settle()
        await emptyClipboard(page)
        if (isBehindEnter) { await page.keyboard.press('Enter'); await page.keyboard.type('אבגד') }
        for (const key of ['Shift+ArrowRight', 'Control+c', 'Shift+ArrowRight', cuts ? 'Control+x' : 'Control+c']) await page.keyboard.press(key)
        await copiedIs(`${cuts ? 'cut' : 'copied'} after a copy and a longer selection${isBehindEnter ? ', behind an Enter' : ''}, round ${round}`, 'גד')
        await settle()
        const left = await pageParagraphs(page)
        if (!left.includes(cuts ? 'אב' : 'אבגד') || cuts && !isBehindEnter && left.includes('אבגד')) throw new Error(`${view}: ${cuts ? 'cut' : 'copied'}${isBehindEnter ? ', behind an Enter' : ''}, round ${round}: ${JSON.stringify(left)} are left`)
        await undone()
      }
    }
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await settle()
    if (await count() !== lines) throw new Error(`undone: ${await count()} lines`)
    return 'pasted 3 times, copied and cut 6 times each, in both views'
  })

  await check('notebook: a copy or cut the service refuses, or of nothing in its turn, leaves the clipboard as it was; a paste behind a whole copy waits for it', async () => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
    const onClipboard = () => page.evaluate(() => navigator.clipboard.readText()), errorsBefore = consoleErrors.length
    // the service's answer to a copy: held, refused
    await page.evaluate(() => {
      const real = window.__realFetch = window.fetch
      window.__copies = { asked: 0, refuses: false }
      window.fetch = async (url, init) => {
        const body = init?.body, isCopy = String(url).includes('SelectionCopy') || (body && new TextDecoder('latin1').decode(body).includes('fastDocViewSelectionCopy'))
        if (!isCopy) return real(url, init)
        window.__copies.asked++
        await new Promise((done) => setTimeout(done, 300))
        return window.__copies.refuses ? new Response('refused by the test', { status: 500 }) : real(url, init)
      }
    })
    const asked = () => page.evaluate(() => window.__copies.asked), refuses = (on) => page.evaluate((on) => { window.__copies.refuses = on }, on)
    try {
      for (const pages of [false, true]) {
        const view = pages ? 'Pages view' : 'continuous view'
        await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), pages)
        await settle()
        const before = await pageParagraphs(page)
        await refuses(true)
        for (const key of ['Control+c', 'Control+x']) {
          await caretToEnd()
          await emptyClipboard(page)
          const had = await asked()
          await page.keyboard.press('Control+a')
          await page.keyboard.press(key)
          await waitFor(`${view}: ${key} asked for`, async () => await asked() > had, 5_000)
          await page.waitForTimeout(600)
          await settle()
          if (await onClipboard() !== 'nothing copied') throw new Error(`${view}: all, ${key} refused: "${await onClipboard()}" on the clipboard`)
          if (JSON.stringify(await pageParagraphs(page)) !== JSON.stringify(before)) throw new Error(`${view}: ${key} refused: the text changed: ${JSON.stringify((await pageParagraphs(page)).slice(-3))}, not ${JSON.stringify(before.slice(-3))}`)
        }
        await refuses(false)
        // selected, a format, and the selection let go again: the copy has nothing in its turn
        for (const key of ['Control+c', 'Control+x']) {
          await caretToEnd()
          await emptyClipboard(page)
          for (const one of ['Shift+Home', 'Control+b', 'ArrowLeft', key]) await page.keyboard.press(one)
          await page.waitForTimeout(700)
          await settle()
          if (await onClipboard() !== 'nothing copied') throw new Error(`${view}: ${key} of nothing: "${await onClipboard()}" on the clipboard`)
          await page.keyboard.press('Control+z')
          await settle()
        }
        // all copied, and something in a field of the app right behind it: the field's, though the service answers later
        await page.evaluate(() => { const field = window.__field = document.body.appendChild(document.createElement('input')); field.value = 'of the field' })
        await caretToEnd()
        const had = await asked()
        await page.keyboard.press('Control+a')
        await page.keyboard.press('Control+c')
        await page.evaluate(() => { window.__field.focus(); window.__field.select() })
        await page.keyboard.press('Control+c')
        await waitFor(`${view}: the copy of all asked for`, async () => await asked() > had, 5_000)
        await page.waitForTimeout(700)
        if (await onClipboard() !== 'of the field') throw new Error(`${view}: a field's copy behind the copy of all: "${(await onClipboard()).slice(0, 40)}" on the clipboard`)
        await page.evaluate(() => window.__field.remove())
        await caretToEnd()
        // the whole copied, a paste at once behind it
        await emptyClipboard(page)
        const lines = await count()
        await page.keyboard.press('Control+a')
        for (const key of ['Control+c', 'Control+End', 'Enter', 'Control+v']) await page.keyboard.press(key)
        await waitFor(`${view}: the whole pasted`, async () => await count() === 2 * lines && (await pageParagraphs(page)).at(-1) === before.at(-1), 15_000).catch(async (e) => { throw new Error(`${e.message}: ${await count()} lines of ${lines}, ${JSON.stringify((await pageParagraphs(page)).slice(-3))}`) })
        await pasteDone(`${view}: the whole`)
        for (let i = 0; i < 5 && await count() !== lines; i++) { await page.keyboard.press('Control+z'); await settle() }
        if (await count() !== lines) throw new Error(`${view}: undone: ${await count()} lines, not ${lines}`)
      }
    } finally {
      await page.evaluate(() => { window.fetch = window.__realFetch; window.__fastDocViewTest.setPagesView(false) })
      consoleErrors.splice(errorsBefore, consoleErrors.length - errorsBefore, ...consoleErrors.slice(errorsBefore).filter((e) => !e.includes("'fastDocViewSelectionCopy' failed")))
      await settle()
    }
    return 'both views'
  })

  await check('notebook: rich paste from a web page (divs, <br>, bold by CSS)', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await settle()
    const html = '<meta charset="utf-8"><div style="font-weight: 700; color: rgb(0, 0, 0);">אינטרנט מודגש</div><div>שורה<br>שבורה</div><ul><li>פריט ברשימה</li></ul><p>אחרי הרשימה</p>'
    // the paste ends on a plain paragraph: the checks after this one type after it, not in a list item (Word's Enter at a
    // list item's end makes the next item, so the next paste would land in the list)
    await dispatchPaste(html, 'אינטרנט מודגש\nשורה\nשבורה\nפריט ברשימה\nאחרי הרשימה')
    await pasteDone('web HTML')
    const shown = await pageParagraphs(page)
    // the page draws a line break as <br> (no text of its own): the row holds both halves and a <br> between them
    const brDrawn = await page.evaluate(() => [...document.querySelectorAll('[data-fast-doc-view-text-root]')]
      .some((root) => root.textContent.replace(/\u200b/g, '') === 'שורהשבורה' && !!root.querySelector('br')))
    if (!shown.includes('אינטרנט מודגש') || !brDrawn || !shown.includes('פריט ברשימה'))
      throw new Error(`page: ${JSON.stringify(shown.slice(-5))}; <br> drawn: ${brDrawn}`)
    const d = await saveAndRead((x) => x.paragraphs.includes('אחרי הרשימה'), 'web paste')
    if (!toggleOn(runPropertiesOf(d.documentXml, 'אינטרנט מודגש') ?? '', 'b')) throw new Error('the CSS bold was not pasted')
    if (!/<w:br\/>/.test(paragraphOf(d.documentXml, 'שבורה'))) throw new Error(`the <br> is not a line break: ${paragraphOf(d.documentXml, 'שבורה').slice(0, 300)}`)
    if (!/<w:numId w:val="\d+"/.test(paragraphOf(d.documentXml, 'פריט ברשימה'))) throw new Error('the pasted <li> is not a list item')
    if (/<w:numId w:val="\d+"/.test(paragraphOf(d.documentXml, 'אחרי הרשימה'))) throw new Error('the paragraph after the <li> became a list item')
    return 'CSS bold, a <br> as a line break, a list item as a docx list item'
  })

  /** A paragraph's list in the saved docx: its w:numId and w:ilvl, null when it is not a list item. */
  const listOf = (documentXml, text) => {
    const p = paragraphOf(documentXml, text)
    const numId = p.match(/<w:numId w:val="(\d+)"/)?.[1]
    return numId ? { numId, level: Number(p.match(/<w:ilvl w:val="(\d+)"/)?.[1] ?? 0) } : null
  }
  /** The w:numFmt of level 0 of list `numId` in numbering.xml (through its abstractNum). */
  const listFormat = (numberingXml, numId) => {
    const abstractId = numberingXml.match(new RegExp(`<w:num w:numId="${numId}"[^>]*>\\s*<w:abstractNumId w:val="(\\d+)"`))?.[1]
    const abstractNum = abstractId && numberingXml.split('</w:abstractNum>').find((x) => x.includes(`w:abstractNumId="${abstractId}"`))
    return abstractNum?.match(/<w:numFmt w:val="([^"]+)"/)?.[1] ?? null
  }
  const styleNameOf = (d, text) => {
    const style = paragraphOf(d.documentXml, text).match(/<w:pStyle w:val="([^"]+)"/)?.[1]
    return style && d.stylesXml.split('</w:style>').find((x) => x.includes(`w:styleId="${style}"`))?.match(/<w:name w:val="([^"]+)"/)?.[1]
  }
  const LISTS_HTML = '<meta charset="utf-8"><h4>כותרת רביעית</h4><h5>כותרת חמישית</h5><h6>כותרת שישית</h6>'
    + '<ul><li><b>תבליט ראשון</b></li><li>תבליט שני<ul><li>תבליט פנימי</li></ul></li></ul>'
    + '<ol><li>מספר ראשון</li><li><span style="color:#C00000">מספר שני</span></li></ol><p>סוף הרשימות</p>'
  const LISTS_TEXT = 'כותרת רביעית\nכותרת חמישית\nכותרת שישית\nתבליט ראשון\nתבליט שני\nתבליט פנימי\nמספר ראשון\nמספר שני\nסוף הרשימות'
  /** Checks the saved docx holds the lists and headings LISTS_HTML pasted (the `nth` pasted copy of each text). */
  const assertListsAndHeadings = (d) => {
    for (const [text, level] of [['כותרת רביעית', 4], ['כותרת חמישית', 5], ['כותרת שישית', 6]])
      if (!new RegExp(`^heading ${level}$`, 'i').test(styleNameOf(d, text) ?? '')) throw new Error(`${text}: style ${styleNameOf(d, text)}, expected heading ${level}`)
    const first = listOf(d.documentXml, 'תבליט ראשון'), second = listOf(d.documentXml, 'תבליט שני'), inner = listOf(d.documentXml, 'תבליט פנימי')
    const one = listOf(d.documentXml, 'מספר ראשון'), two = listOf(d.documentXml, 'מספר שני')
    if (!first || !second || !inner || !one || !two) throw new Error(`list items without numPr: ${JSON.stringify({ first, second, inner, one, two })}`)
    if (first.numId !== second.numId || inner.numId !== first.numId || first.level !== 0 || inner.level !== 1)
      throw new Error(`bullets ${JSON.stringify({ first, second, inner })}`)
    if (one.numId !== two.numId || one.numId === first.numId) throw new Error(`numbers ${JSON.stringify({ one, two, first })}`)
    if (listFormat(d.numberingXml, first.numId) !== 'bullet') throw new Error(`bullet list format ${listFormat(d.numberingXml, first.numId)}`)
    if (listFormat(d.numberingXml, one.numId) !== 'decimal') throw new Error(`number list format ${listFormat(d.numberingXml, one.numId)}`)
    if (listOf(d.documentXml, 'סוף הרשימות')) throw new Error('the paragraph after the lists became a list item')
    return { first, one }
  }

  await check('notebook: rich paste keeps lists (bullets, numbers, nesting) and headings 4-6', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await settle()
    await dispatchPaste(LISTS_HTML, LISTS_TEXT)
    await pasteDone('lists HTML')
    const shown = await pageParagraphs(page)
    for (const want of ['כותרת שישית', 'תבליט פנימי', 'מספר שני', 'סוף הרשימות'])
      if (!shown.some((p) => p.includes(want))) throw new Error(`page lacks ${JSON.stringify(want)}: ${JSON.stringify(shown.slice(-10))}`)
    const d = await saveAndRead((x) => x.paragraphs.includes('סוף הרשימות'), 'lists paste')
    const { first, one } = assertListsAndHeadings(d)
    await shot('03b-lists-paste')
    return `headings 4-6 as Word's heading 4-6; bullets numId ${first.numId} (nested level 1), numbers numId ${one.numId} (decimal)`
  })

  await check('notebook: copy over paragraphs puts HTML (headings, lists, run formatting) beside the text', async () => {
    // the clipboard writes are watched (the runner's clipboard may refuse a read): what the editor hands navigator.clipboard
    await page.evaluate(() => {
      const clipboard = navigator.clipboard
      const write = clipboard.write.bind(clipboard)
      window.__copiedHtml = null
      clipboard.write = async (items) => {
        for (const item of items) if (item.types.includes('text/html')) window.__copiedHtml = await (await item.getType('text/html')).text()
        return write(items).catch(() => {})
      }
    })
    const copied = async (what) => {
      await waitFor(`${what}: HTML written`, async () => !!(await page.evaluate(() => window.__copiedHtml)), 15_000)
      return page.evaluate(() => { const h = window.__copiedHtml; window.__copiedHtml = null; return h })
    }
    // drawn rows: from the fourth heading down through the lists
    await doubleClickWord('רביעית')
    for (let i = 0; i < 8; i++) await page.keyboard.press('Shift+ArrowDown')
    await sleep(200)
    await page.keyboard.press('Control+c')
    const html = await copied('copy of drawn paragraphs')
    const want = { h4: /<h4[\s>]/, h6: /<h6[\s>]/, ul: /<ul>\s*<li/, ol: /<ol>\s*<li/, nested: /<ul>\s*<li[^>]*>[^]*?<ul>/, bold: /font-weight:bold/, red: /color:#C00000/, text: /מספר שני/ }
    const missing = Object.entries(want).filter(([, re]) => !re.test(html)).map(([k]) => k)
    if (missing.length) throw new Error(`copied HTML lacks ${missing.join(', ')}: ${html.slice(0, 600)}`)
    // a selection whose rows are not all drawn (select all): the same HTML from the service
    await page.keyboard.press('Control+a')
    await sleep(300)
    await page.keyboard.press('Control+c')
    const all = await copied('copy of select all')
    if (!/<h4[\s>]/.test(all) || !/<ol>/.test(all) || !/כותרת מודבקת|לגזירה|אינטרנט מודגש/.test(all)) throw new Error(`select-all HTML: ${all.slice(0, 400)}`)
    await caretToEnd()
    // round trip: the copied HTML pasted back keeps its lists and headings
    await page.keyboard.press('Enter')
    await settle()
    const blocks = (await fdv()).blockCount
    await dispatchPaste(html, LISTS_TEXT)
    await pasteDone('copied HTML pasted back')
    if ((await fdv()).blockCount < blocks + 7) throw new Error(`blocks ${blocks} -> ${(await fdv()).blockCount}: the copy did not paste back as paragraphs`)
    const d = await saveAndRead((x) => x.paragraphs.filter((p) => p === 'תבליט פנימי').length === 2, 'copy pasted back')
    const pasted = d.documentXml.split('</w:p>').filter((p) => /<w:numId w:val="\d+"/.test(p)).length
    if (pasted < 10) throw new Error(`${pasted} list paragraphs after the round trip, expected at least 10`)
    // the copy began inside the fourth heading (at its second word): the pasted copy holds that word alone, still a heading
    const heading4 = d.documentXml.split('</w:p>').filter((p) => [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('').endsWith('רביעית'))
    if (heading4.length !== 2 || heading4.some((p) => !/<w:pStyle w:val="[^"]+"/.test(p))) throw new Error(`fourth headings: ${heading4.map((p) => p.slice(0, 200)).join(' | ')}`)
    return `${html.length} chars of HTML for 9 paragraphs (h4-h6, nested ul, ol, bold, colour); select all copied HTML too; pasted back: ${pasted} list paragraphs`
  })

  await check('notebook: cut and paste back (Ctrl+X, Ctrl+V), the browser never pastes by itself', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await page.keyboard.type('לגזירה והחזרה', { delay: 15 })
    await settle()
    await page.keyboard.press('Shift+Home')
    await page.keyboard.press('Control+x')
    await waitFor('cut', async () => !(await pageParagraphs(page)).includes('לגזירה והחזרה'), 15_000)
    await settle()
    const html = await page.evaluate(async () => { try { const items = await Promise.race([navigator.clipboard.read(), new Promise((_, no) => setTimeout(() => no(new Error('no answer in 3 s')), 3000))]); for (const i of items) if (i.types.includes('text/plain')) return await (await i.getType('text/plain')).text() } catch (e) { return 'read failed: ' + e } return '' })
    await page.keyboard.press('Control+v')
    let how = 'OS clipboard + Ctrl+V'
    try {
      await waitFor('pasted back', async () => (await pageParagraphs(page)).includes('לגזירה והחזרה'), 10_000)
    } catch {
      how = `the OS clipboard paste was not seen (clipboard read: ${JSON.stringify(html)}); a paste event with that text`
      await dispatchPaste(null, 'לגזירה והחזרה')
      await waitFor('pasted back', async () => (await pageParagraphs(page)).includes('לגזירה והחזרה'), 10_000)
    }
    await pasteDone('paste back')
    // the browser never inserted HTML of its own: no <b>/<span style> elements foreign to the renderer in the text
    const foreign = await page.evaluate(() => [...document.querySelectorAll('[data-fast-doc-view-text-root] meta, [data-fast-doc-view-text-root] [class^="Mso"]')].length)
    if (foreign > 0) throw new Error(`${foreign} element(s) the browser pasted by itself`)
    await saveAndRead((x) => x.paragraphs.includes('לגזירה והחזרה'), 'cut and paste back')
    return how
  })

  /** A ribbon control, its group's "more" panel opened first when the window is too narrow for it (RibbonOverflow). */
  const ribbonControl = async (id) => {
    await closeBanner()
    const control = page.locator(`[data-test="ribbon-${id}"]`).first()
    if (await control.count()) return control
    const more = page.locator('[data-test^="ribbon-overflow-"]')
    for (let i = 0; i < await more.count(); i++) {
      await more.nth(i).click()
      if (await control.count()) return control
      await more.nth(i).click()
    }
    throw new Error(`no "${id}" on the open ribbon tab, nor behind its more buttons`)
  }
  const pressRibbon = async (id) => (await ribbonControl(id)).click()

  part('format')
  await check('notebook: Format Painter (Ctrl+Shift+C / V, once, sticky, Esc)', async () => {
    // the ribbon shown for its brush, hidden again at the end: later checks find their inputs in the page (its font size box is one)
    await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = true })
    try {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await page.keyboard.type('מקורמברשת', { delay: 15 })
    // the targets typed before the source is made bold + italic: typed after it, they would take its look (Enter keeps it)
    for (const word of ['יעדמקשים', 'יעדפעם', 'יעדדביקא', 'יעדדביקב', 'יעדאחרי']) {
      await page.keyboard.press('Enter')
      await page.keyboard.type(word, { delay: 15 })
    }
    await settle()
    await waitFor('the edits done', async () => (await fdv()).editorIdle === true, 30_000)
    await doubleClickWord('מקורמברשת')
    await page.keyboard.press('Control+b'); await sleep(400)
    await page.keyboard.press('Control+i'); await sleep(400)
    const unpainted = await saveAndRead((x) => x.paragraphs.includes('יעדאחרי'), 'painter targets')
    if (toggleOn(runPropertiesOf(unpainted.documentXml, 'יעדאחרי') ?? '', 'b')) throw new Error('a target is bold before any painting')
    await waitFor('the edits done', async () => (await fdv()).editorIdle === true, 30_000)
    // keys: copy at the source, paste onto a selection
    await doubleClickWord('מקורמברשת')
    await page.keyboard.press('Control+Shift+KeyC')
    const copied = (await clipboardState()).copiedFormat
    if (!copied?.run?.bold || !copied.run.italic) throw new Error(`copied ${JSON.stringify(copied)}`)
    await doubleClickWord('יעדמקשים')
    await page.keyboard.press('Control+Shift+KeyV')
    await sleep(800)
    // once: one click on the brush, one selection painted, then off
    await doubleClickWord('מקורמברשת')
    const brush = await ribbonControl('format-painter')
    await brush.click()
    await waitFor('the brush on (once)', async () => (await clipboardState()).painter === 'once', 5_000)
    await dragSelectWord('יעדפעם')
    await waitFor('the brush off after one use', async () => (await clipboardState()).painter === null, 5_000)
    // sticky: a double click, two selections painted, Esc ends it
    await doubleClickWord('מקורמברשת')
    await (await ribbonControl('format-painter')).dblclick()
    await waitFor('the brush on (sticky)', async () => (await clipboardState()).painter === 'sticky', 5_000)
    await dragSelectWord('יעדדביקא')
    await dragSelectWord('יעדדביקב')
    if ((await clipboardState()).painter !== 'sticky') throw new Error('the sticky brush went off')
    await page.keyboard.press('Escape')
    await waitFor('Esc ends the brush', async () => (await clipboardState()).painter === null, 5_000)
    await dragSelectWord('יעדאחרי')
    await sleep(800)
    await waitFor('the edits done', async () => (await fdv()).editorIdle === true, 30_000)
    const d = await saveAndRead((x) => x.paragraphs.includes('יעדאחרי'), 'format painter')
    const painted = ['יעדמקשים', 'יעדפעם', 'יעדדביקא', 'יעדדביקב'].filter((w) => { const r = runPropertiesOf(d.documentXml, w) ?? ''; return toggleOn(r, 'b') && toggleOn(r, 'i') })
    if (painted.length !== 4) throw new Error(`painted ${JSON.stringify(painted)} of 4`)
    const after = runPropertiesOf(d.documentXml, 'יעדאחרי') ?? ''
    if (toggleOn(after, 'b')) throw new Error('a selection after Esc was painted')
    await shot('04-format-painter')
    return 'keys, once and sticky painted bold + italic; Esc ended the brush (the next selection unpainted)'
    } finally {
      await ribbonTab('home').catch(() => {}) // the open tab is kept while the ribbon is hidden
      await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = false })
    }
  })

  await check('notebook: bold / italic / underline and a heading style (docx)', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    // Enter keeps the last run's look (Word); an earlier check may leave it bold / italic, so start plain (Ctrl+Space)
    await page.keyboard.press('Control+Space')
    await page.keyboard.type('מודגש נטוי', { delay: 15 })
    await settle()
    await page.keyboard.press('Shift+Home')
    await page.keyboard.press('Control+b'); await sleep(400)
    await page.keyboard.press('Control+i'); await sleep(400)
    await page.keyboard.press('Control+u'); await sleep(400)
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('כותרת ראשית', { delay: 15 })
    await settle()
    await page.keyboard.press('Control+Alt+Digit1')
    await sleep(800)
    const looks = await page.evaluate(() => {
      for (const root of document.querySelectorAll('[data-fast-doc-view-text-root]')) {
        if (!root.textContent.includes('מודגש נטוי')) continue
        const el = [...root.querySelectorAll('*')].find((e) => e.textContent === 'מודגש נטוי' && e.children.length === 0) ?? root
        const cs = getComputedStyle(el)
        return { weight: cs.fontWeight, style: cs.fontStyle, deco: cs.textDecorationLine }
      }
      return null
    })
    if (!looks || Number(looks.weight) < 600 || looks.style !== 'italic' || !String(looks.deco).includes('underline')) throw new Error(`page looks ${JSON.stringify(looks)}`)
    const d = await saveAndRead((x) => x.paragraphs.includes('כותרת ראשית') && /<w:b\/>|<w:b /.test(x.documentXml), 'formatting')
    // the whole text: 'מודגש' alone is also the web paste check's bold run (אינטרנט מודגש), earlier in the file
    const rPr = runPropertiesOf(d.documentXml, 'מודגש נטוי')
    if (rPr === null) throw new Error('no run holds the formatted text')
    const missing = [['bold', toggleOn(rPr, 'b')], ['italic', toggleOn(rPr, 'i')], ['underline', /<w:u\s+w:val="(?!none")[^"]+"/.test(rPr)]].filter(([, on]) => !on).map(([n]) => n)
    if (missing.length) throw new Error(`the run lacks ${missing.join(', ')}: <w:rPr>${rPr}</w:rPr>`)
    const heading = d.documentXml.split('</w:p>').find((p) => p.includes('כותרת ראשית')) ?? ''
    const style = heading.match(/<w:pStyle w:val="([^"]+)"/)?.[1]
    const styleName = style && d.stylesXml.split('</w:style>').find((x) => x.includes(`w:styleId="${style}"`))?.match(/<w:name w:val="([^"]+)"/)?.[1]
    if (style !== 'Heading1' && !/^heading 1$/i.test(styleName ?? '')) throw new Error(`heading paragraph is not Heading 1: style ${style} (${styleName}): ${heading.slice(0, 300)}`)
    await shot('02-formatting')
    return `B/I/U in page and docx, heading style ${style}`
  })

  await check('notebook: ribbon Home > Font (strike, sub/sup, grow, font, case, colors, underline style, dialog, clear)', async () => {
    await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = true })
    try {
      const ribbon = (id) => page.locator(`[data-test="ribbon-${id}"]`).first()
      await ribbon('group-text').waitFor({ timeout: 10_000 })
      const idle = () => waitFor('the edits done', async () => (await fdv()).editorIdle === true, 30_000)
      const selectLine = async () => { await page.keyboard.press('End'); await page.keyboard.press('Shift+Home'); await sleep(200) }
      await caretToEnd()
      await page.keyboard.press('Enter')
      await page.keyboard.press('Control+Space')
      await page.keyboard.type('גופן abc def', { delay: 15 })
      await settle()
      await idle()
      await selectLine()
      const steps = []
      const step = async (name, act) => { const t0 = Date.now(); await act(); await sleep(500); await idle(); steps.push(`${name} ${Date.now() - t0} ms`) }
      await step('strike', async () => { await pressRibbon('strike') })
      await step('superscript Ctrl+Shift+=', () => page.keyboard.press('Control+Shift+Equal'))
      await step('subscript Ctrl+=', () => page.keyboard.press('Control+Equal'))
      await step('grow Ctrl+Shift+>', () => page.keyboard.press('Control+Shift+Period'))
      await step('grow button', () => pressRibbon('grow-font'))
      await step('shrink Ctrl+Shift+<', () => page.keyboard.press('Control+Shift+Comma'))
      await step('highlight', () => pressRibbon('highlight'))
      await step('font color', () => pressRibbon('font-color'))
      // the focus back in the text with the line still selected (Word's field Enter) - at once, not when the edit is drawn
      const inText = () => page.evaluate(() => ({ focus: !!document.activeElement?.closest('[contenteditable="true"]'), selected: getSelection().toString() }))
      let atOnce
      await step('font name', async () => {
        await ribbon('font-name').click(); await ribbon('font-name').fill('Arial'); await page.keyboard.press('Enter')
        atOnce = await inText()
      })
      const after = await inText()
      if (!atOnce.focus || !after.focus || after.selected.trim() !== 'גופן abc def') throw new Error(`the font name field kept the focus after Enter, or the line is not selected: at once ${JSON.stringify(atOnce)}, after ${JSON.stringify(after)}`)
      await step('change case Shift+F3', () => page.keyboard.press('Shift+F3'))
      await waitFor('lower -> UPPER case in the page', async () => (await pageParagraphs(page)).includes('גופן ABC DEF'), 10_000)
      await page.keyboard.press('Control+z')
      await waitFor('one undo takes the case back', async () => (await pageParagraphs(page)).includes('גופן abc def'), 10_000)
      await idle()
      await selectLine()
      await step('change case again', () => page.keyboard.press('Shift+F3'))
      await waitFor('Shift+F3 again: lower -> UPPER', async () => (await pageParagraphs(page)).includes('גופן ABC DEF'), 10_000)
      // Ctrl+D with the ribbon hidden: the page draws the dialog, not the ribbon
      await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = false })
      await ribbon('group-text').waitFor({ state: 'detached', timeout: 5_000 })
      await step('font dialog Ctrl+D (ribbon hidden)', async () => {
        await page.keyboard.press('Control+KeyD')
        const dialog = page.locator('[data-test="font-dialog"]')
        await dialog.waitFor({ timeout: 5_000 })
        await page.locator('[data-test="font-dialog-underline"]').selectOption('double')
        await page.locator('[data-test="text-dialog-ok"]').click()
        await dialog.waitFor({ state: 'detached', timeout: 5_000 })
      })
      await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = true })
      await ribbon('group-text').waitFor({ timeout: 10_000 })
      const d = await saveAndRead((x) => x.paragraphs.includes('גופן ABC DEF') && /<w:strike\/>/.test(x.documentXml), 'font group')
      const runs = runsOfLine(d.documentXml, 'גופן ABC DEF')
      const lacks = lacking(runs, [
        ['strike', /<w:strike\/>/], ['subscript', /<w:vertAlign w:val="subscript"\/>/], ['grown size', /<w:sz w:val="\d+"\/>/],
        ['highlight', /<w:highlight w:val="yellow"\/>/], ['color', /<w:color w:val="C00000"\/>/], ['font', /<w:rFonts w:ascii="Arial"[^>]*w:cs="Arial"/],
        ['double underline', /<w:u w:val="double"\/>/],
      ])
      if (lacks) throw new Error(lacks)
      const sizes = [...new Set(runs.map(({ rPr }) => Number(rPr.match(/<w:sz w:val="(\d+)"\/>/)[1])))]
      await idle()
      await selectLine()
      await step('clear all formatting', () => pressRibbon('clear-formatting'))
      const c = await saveAndRead((x) => x.paragraphs.includes('גופן ABC DEF') && !runsOfLine(x.documentXml, 'גופן ABC DEF').some(({ rPr }) => rPr.includes('<w:strike/>')), 'cleared')
      const left = runsOfLine(c.documentXml, 'גופן ABC DEF').filter(({ rPr }) => /strike|vertAlign|highlight|rFonts|<w:u /.test(rPr))
      if (left.length) throw new Error(`clear all formatting left ${left.map(({ text, rPr }) => `"${text}" <w:rPr>${rPr}</w:rPr>`).join('; ')}`)
      // a font set at a caret (nothing selected): back in the text at once, the next key typed there in that font
      await page.keyboard.press('End')
      await sleep(200)
      await ribbon('font-name').click(); await ribbon('font-name').fill('Arial'); await page.keyboard.press('Enter')
      await page.keyboard.type('ב')
      await waitFor('the key after a font set at a caret, in the text', async () => (await pageParagraphs(page)).includes('גופן ABC DEFב'), 10_000)
      await idle()
      const caretFont = await page.evaluate(() => {
        const root = [...document.querySelectorAll('[data-fast-doc-view-text-root]')].find((r) => r.textContent.includes('ABC DEFב'))
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        let last = null
        for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.data.includes('ב')) last = node
        return last && getComputedStyle(last.parentElement).fontFamily
      })
      if (!/^"?Arial/.test(caretFont ?? '')) throw new Error(`the key after a font set at a caret is drawn in ${caretFont}`)
      await page.keyboard.press('Control+z')
      await waitFor('its undo', async () => (await pageParagraphs(page)).includes('גופן ABC DEF'), 10_000)
      await idle()
      await shot('02b-font-group')
      return `strike, sub/sup, grow/shrink (sz ${sizes.join(',')}), highlight, color, font, case (one undo), dialog underline, clear - in page and docx; ${steps.join('; ')}`
    } finally {
      await ribbonTab('home').catch(() => {}) // a step that failed on More
      await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = false })
    }
  })

  await check('notebook: ribbon Home > Paragraph (lists incl. Hebrew numbering, indent, sort, marks, align keys, direction, spacing, shading, borders, dialog)', async () => {
    await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = true })
    try {
      const ribbon = (id) => page.locator(`[data-test="ribbon-${id}"]`).first()
      await ribbon('group-text').waitFor({ timeout: 10_000 })
      const idle = () => waitFor('the edits done', async () => (await fdv()).editorIdle === true, 30_000)
      const steps = []
      const step = async (name, act) => { const t0 = Date.now(); await act(); await sleep(400); await idle(); steps.push(`${name} ${Date.now() - t0} ms`) }
      // three new paragraphs, out of order; the caret in the middle one for the caret-only commands
      await caretToEnd()
      for (const word of ['פסקהגגג', 'פסקהאאא', 'פסקהבבב']) { await page.keyboard.press('Enter'); await page.keyboard.type(word, { delay: 10 }) }
      await settle()
      await idle()
      const selectLast3 = async () => {
        await caretToEnd()      // (End alone goes on from the caret's end of a selection, its first line when it was made upwards: cursorMoveCommands.ts moveToEndOfLine)
        for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowUp')
        await page.keyboard.press('Shift+Home')
        await sleep(200)
      }
      const blockOf = (text) => page.evaluate((t) => {
        const el = [...document.querySelectorAll('[data-fast-doc-view-text-root] :is(p,h1,h2,h3)')].find((p) => p.textContent.includes(t))
        if (!el) return null
        const style = getComputedStyle(el)
        return { align: style.textAlign, dir: style.direction, marker: el.querySelector('.list-marker')?.textContent ?? null, background: style.backgroundColor }
      }, text)
      // Sort over the three (Word: Sort A to Z)
      await selectLast3()
      await step('sort', async () => { await pressRibbon('sort'); await page.locator('.context-menu-item, [role="menuitem"]').filter({ hasText: /Sort A to Z|מיון בסדר עולה/ }).first().click() })
      await waitFor('sorted in the page', async () => { const ps = await pageParagraphs(page); const i = ps.indexOf('פסקהאאא'); return i >= 0 && ps[i + 1] === 'פסקהבבב' && ps[i + 2] === 'פסקהגגג' }, 10_000)
      // numbering library: Hebrew (hebrew1) over the selection
      await selectLast3()
      await step('Hebrew numbering', async () => { await ribbon('list-menu').click(); await page.locator('[data-test="ribbon-number-library-hebrew1:%1."]').click() })
      await waitFor('the list labels א. ב. ג.', async () => (await blockOf('פסקהגגג'))?.marker?.includes('ג') === true, 10_000)
        .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await blockOf('פסקהגגג'))}`) })
      // keys with a caret: Ctrl+E centers its paragraph only, Ctrl+M indents it, Ctrl+Left Shift makes it left-to-right
      await caretToEnd()
      await step('Ctrl+E', () => page.keyboard.press('Control+KeyE'))
      await waitFor('centered', async () => (await blockOf('פסקהגגג'))?.align === 'center', 10_000)
      const others = await blockOf('פסקהאאא')
      if (others?.align === 'center') throw new Error('Ctrl+E with a caret centered another paragraph')
      await step('Ctrl+Shift+8', () => page.keyboard.press('Control+Shift+Digit8'))
      const pilcrow = () => page.evaluate(() => decodeURIComponent(getComputedStyle([...document.querySelectorAll('[data-fast-doc-view-text-root]')].find((r) => r.textContent.includes('פסקהגגג')).parentElement, '::after').maskImage).includes('\u00b6'))
      await waitFor('Ctrl+Shift+8: the paragraph mark drawn', pilcrow, 10_000)
      // spaces and a tab drawn too (a mask over the block), the text, the caret and the DOM inside the paragraph as they were
      const spaced = ' רווח\tועוד'
      await page.keyboard.type(' רווח', { delay: 10 })
      await page.keyboard.insertText('\t')
      await page.keyboard.type('ועוד', { delay: 10 })
      await settle(); await idle()
      const spaces = () => page.evaluate(() => {
        const root = [...document.querySelectorAll('[data-fast-doc-view-text-root]')].find((r) => r.textContent.includes('ועוד'))
        if (!root) return null
        const mask = decodeURIComponent(getComputedStyle(root.parentElement, '::after').maskImage)
        return { drawn: (mask.match(/h0/g) ?? []).length, tabs: (mask.match(/H[-\d.]+m/g) ?? []).length, html: root.innerHTML, text: root.textContent }
      })
      const withMarks = await waitFor('the spaces drawn', async () => { const s = await spaces(); return s?.drawn === 1 && s.tabs === 1 ? s : null }, 10_000)
        .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await spaces())?.slice(0, 600)}`) })
      await page.keyboard.press('Control+Shift+Digit8')
      await waitFor('the space marks gone', async () => (await spaces())?.drawn === 0, 10_000)
      if ((await spaces()).html !== withMarks.html) throw new Error('the marks changed the paragraph\'s own HTML')
      for (let i = 0; i < spaced.length; i++) await page.keyboard.press('Backspace')
      await settle(); await idle()
      await step('Ctrl+Left Shift', async () => { await page.keyboard.down('Control'); await page.keyboard.down('ShiftLeft'); await page.keyboard.up('ShiftLeft'); await page.keyboard.up('Control') })
      await waitFor('left-to-right', async () => (await blockOf('פסקהגגג'))?.dir === 'ltr', 10_000)
      await step('Ctrl+Right Shift', async () => { await page.keyboard.down('Control'); await page.keyboard.down('ShiftRight'); await page.keyboard.up('ShiftRight'); await page.keyboard.up('Control') })
      await waitFor('right-to-left again', async () => (await blockOf('פסקהגגג'))?.dir === 'rtl', 10_000)
      // ribbon: shading, bottom border, line spacing 1.5 on the caret's paragraph
      await step('shading', async () => { await pressRibbon('shading') })
      await waitFor('shaded', async () => (await blockOf('פסקהגגג'))?.background === 'rgb(255, 255, 0)', 10_000)
      await step('bottom border', async () => { await pressRibbon('borders') })
      await step('line spacing 1.5', async () => { await pressRibbon('line-spacing'); await page.locator('.context-menu-item, [role="menuitem"], [role="menuitemcheckbox"]').filter({ hasText: /^\s*1\.5\s*$/ }).first().click() })
      // the Paragraph dialog: 12 pt after, opened with the ribbon's launcher
      await step('paragraph dialog', async () => {
        await pressRibbon('text-dialog')
        await page.locator('[data-test="text-dialog-tab-paragraph"]').click()
        await page.locator('[data-test="paragraph-dialog"]').waitFor({ timeout: 5_000 })
        await page.locator('[data-test="paragraph-dialog-after"]').fill('12')
        await page.locator('[data-test="text-dialog-ok"]').click()
        await page.locator('[data-test="paragraph-dialog"]').waitFor({ state: 'detached', timeout: 5_000 })
      })
      // bullets on the first, then one undo takes them back
      await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp')
      await step('bullets', async () => { await ribbon('list-menu').click(); await page.locator('[data-test^="ribbon-bullet-library-"]:not([data-test$="-none"])').first().click() })
      await waitFor('a bullet', async () => { const m = (await blockOf('פסקהאאא'))?.marker; return !!m && !m.includes('א') }, 10_000)
      await page.keyboard.press('Control+z')
      await waitFor('undo: Hebrew number back', async () => (await blockOf('פסקהאאא'))?.marker?.includes('א') === true, 10_000)
      const d = await saveAndRead((x) => /<w:shd [^>]*w:fill="FFFF00"/.test(x.documentXml) && /w:after="240"/.test(x.documentXml), 'paragraph group')
      const para = d.documentXml.split('</w:p>').find((p) => p.includes('פסקהגגג')) ?? ''
      const numId = para.match(/<w:numId w:val="(\d+)"/)?.[1]
      const want = [
        ['Hebrew list', numId && listFormat(d.numberingXml, numId) === 'hebrew1'], ['jc', /<w:jc w:val="center"\/>/.test(para)],
        ['bidi', /<w:bidi\/>/.test(para)], ['shading', /<w:shd [^>]*w:fill="FFFF00"/.test(para)], ['bottom border', /<w:pBdr><w:bottom /.test(para)],
        ['line 1.5', /w:line="360" w:lineRule="auto"/.test(para)], ['space after', /w:after="240"/.test(para)],
      ].filter(([, ok]) => !ok).map(([n]) => n)
      if (want.length) throw new Error(`the paragraph lacks ${want.join(', ')}: ${para.slice(0, 600)}`)
      const sorted = d.paragraphs.filter((p) => p.startsWith('פסקה'))
      if (sorted.join(',') !== 'פסקהאאא,פסקהבבב,פסקהגגג') throw new Error(`sort not saved: ${sorted.join(',')}`)
      await shot('02c-paragraph-group')
      // select-all center (Ctrl+A, Ctrl+E): the time to the last paragraph drawn centered, then undone
      await page.keyboard.press('Control+KeyA')
      const t0 = Date.now()
      await page.keyboard.press('Control+KeyE')
      await idle()
      await waitFor('select-all centered', async () => (await blockOf('פסקהאאא'))?.align === 'center', 10_000)
      const selectAllCenter = Date.now() - t0
      result('notebook.selectAllCenterMs', selectAllCenter)
      await page.keyboard.press('Control+z')
      await idle()
      // later checks type at the end: a new paragraph with no list and no paragraph formatting (Word's Enter would continue the list)
      await caretToEnd()
      await page.keyboard.press('Enter')
      await settle()
      await idle()
      const tail = () => page.evaluate(() => {
        const p = [...document.querySelectorAll('[data-fast-doc-view-text-root] p')].at(-1)
        return p ? { marker: !!p.querySelector('.list-marker'), background: getComputedStyle(p).backgroundColor } : null
      })
      await step('no list', async () => { await ribbon('list-menu').click(); await page.locator('[data-test="ribbon-bullet-library-none"]').click() })
      await waitFor('the last paragraph is no list item', async () => (await tail())?.marker === false, 10_000)
        .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await tail())}`) })
      await step('clear formatting', () => pressRibbon('clear-formatting'))
      await waitFor('the last paragraph unshaded', async () => !/255, 255, 0/.test((await tail())?.background ?? ''), 10_000)
        .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await tail())}`) })
      return `sort, Hebrew numbering (${numId}), Ctrl+E/caret only, ¶ marks, Ctrl+Left/Right Shift, shading, border, 1.5, dialog, bullets + undo - in page and docx; select-all center ${selectAllCenter} ms; ${steps.join('; ')}`
    } finally {
      await ribbonTab('home').catch(() => {}) // a step that failed on More
      await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = false })
    }
  })

  await check('notebook: lists while typing (- / * / 1. / 1) / a Hebrew letter, one undo back to the text, Tab, Shift+Tab, Enter and Backspace on an item)', async () => {
    const idle = () => waitFor('the edits done', async () => (await fdv()).editorIdle === true, 30_000)
    await caretToEnd()
    await idle()
    const rowsBefore = await drawnRows(page)
    const blocksBefore = (await fdv()).blockCount
    const stillBefore = async () => (await fdv()).blockCount === blocksBefore && [...await drawnRows(page)].every(([block, text]) => !rowsBefore.has(block) || rowsBefore.get(block) === text)
    /** The caret's row: its block, text and list label. */
    const row = () => page.evaluate(() => {
      const anchor = getSelection().anchorNode
      const element = (anchor?.nodeType === Node.ELEMENT_NODE ? anchor : anchor?.parentElement)?.closest('[data-index]')
      const root = element?.querySelector('[data-fast-doc-view-text-root]')
      if (!root) return null
      const marker = root.querySelector('.list-marker')
      const before = document.createRange()
      if (marker) { before.setStart(root, 0); before.setEndBefore(marker) }
      // text drawn before the label shows in the label, so it never passes
      const label = marker ? `${before.toString().replace(/\u200b/g, '').trim()}${marker.textContent.trim()}` : null
      const copy = root.cloneNode(true)
      for (const locked of copy.querySelectorAll('[contenteditable="false"]')) locked.remove()
      return { block: Number(element.dataset.index), text: copy.textContent.replace(/\u200b/g, ''), label }
    })
    let first = null
    const want = async (what, text, label, at = 0) => {
      let last = null
      await waitFor(what, async () => { last = await row(); return (await fdv()).editorIdle === true && last?.text === text && last.label === label && (first === null || last.block === first + at) }, 10_000)
        .catch((e) => { throw new Error(`${e.message}: the caret's row ${JSON.stringify(last)}, wanted ${JSON.stringify({ text, label, at })} (first ${first})`) })
    }
    try {
      await page.keyboard.press('Enter')
      await idle()
      await want('a plain new paragraph', '', null)
      first = (await row()).block
      // "- " becomes a bullet; one undo gives the typed text back, redo the bullet
      await page.keyboard.type('- ', { delay: 30 })
      await want('"- " a bullet', '', '•')
      await page.keyboard.press('Control+z')
      await want('one undo: the typed text', '- ', null)
      await page.keyboard.press('Control+y')
      await want('redo: the bullet', '', '•')
      // a key typed at once after the Space goes into the item; Enter makes an item, Tab / Shift+Tab its level
      await page.keyboard.type('אחד', { delay: 15 })
      await want('text in the item', 'אחד', '•')
      await page.keyboard.press('Enter')
      await want('the next item', '', '•', 1)
      await page.keyboard.press('Tab')
      await want('Tab: a level down', '', 'o', 1)
      await page.keyboard.press('Shift+Tab')
      await want('Shift+Tab: back', '', '•', 1)
      // Enter on the empty item ends the list in place
      await page.keyboard.press('Enter')
      await want('Enter on an empty item ends the list', '', null, 1)
      await page.keyboard.type('1. אב')      // no delay: the keys after the Space wait for the list
      await want('"1. " a number, the keys after it in the item', 'אב', '1.', 1)
      // Home: the browser puts the caret in the locked label; it goes to the item's start, and stays there
      await page.keyboard.press('Home')
      await sleep(150)
      await page.keyboard.type('ג')
      await want('a key after Home: in the item, after its label', 'גאב', '1.', 1)
      await page.keyboard.press('Home')
      await page.keyboard.press('ArrowLeft')      // right to left: one letter on
      await page.keyboard.press('Backspace')
      await want('Home, one letter on, Backspace: that letter', 'אב', '1.', 1)
      await page.keyboard.press('Home')
      await page.keyboard.press('ArrowRight')      // the browser stops once before the label
      await page.keyboard.type('ד')
      await want('a key typed at the stop before the label: after it', 'דאב', '1.', 1)
      await page.keyboard.press('Backspace')
      await want('that letter gone', 'אב', '1.', 1)
      await page.keyboard.press('Home')
      await page.keyboard.press('Backspace')
      await want('Backspace at the item\'s start: the marker alone goes', 'אב', null, 1)
      await page.keyboard.press('End')
      await page.keyboard.press('Enter')
      await want('a plain paragraph after it', '', null, 2)
      for (const [typed, label] of [['ב. ', 'ב.'], ['3) ', '3)'], ['* ', '•']]) {
        await page.keyboard.type(typed, { delay: 15 })
        await want(`"${typed}" a list`, '', label, 2)
        await page.keyboard.press('Backspace')
        await want(`Backspace on the empty item of "${typed}"`, '', null, 2)
      }
      const d = await saveAndRead((x) => x.paragraphs.includes('אחד') && x.paragraphs.includes('אב'), 'lists while typing')
      const item = d.documentXml.match(/<w:p[ >](?:(?!<\/w:p>)[\s\S])*?אחד/)?.[0] ?? ''
      if (!/<w:numPr>/.test(item)) throw new Error(`the bullet item has no w:numPr in the docx: ${item}`)
      return '"- ", "* ", "1. ", "ב. ", "3) " make lists; undo / redo; Tab, Shift+Tab, Enter, Backspace on items; in page and docx'
    } finally {
      for (let i = 0; i < 60 && !(await stillBefore()); i++) { await page.keyboard.press('Control+z'); await sleep(80); await idle() }
      if (!(await stillBefore())) log(`lists while typing: the document was not put back: ${(await fdv()).blockCount} blocks of ${blocksBefore}`)
      await caretToEnd()
      await idle()
    }
  })

  await check('notebook: Tab / Shift+Tab over several selected list items: every item a level, one undo, the selection kept; plain paragraphs stay', async () => {
    const idle = () => waitFor('the edits done', async () => (await fdv()).editorIdle === true, 30_000)
    await caretToEnd()
    await idle()
    const blocksBefore = (await fdv()).blockCount
    const texts = ['פריט אלף', 'פריט בית', 'פריט גימל', 'שורה פשוטה', 'פריט דלת']
    /** label|text of each of the check's rows, and the text selected. */
    const state = () => page.evaluate((texts) => ({
      rows: texts.map((text) => {
        const root = [...document.querySelectorAll('[data-fast-doc-view-text-root]')].filter((r) => r.textContent.includes(text)).at(-1)
        return root ? root.querySelector('.list-marker')?.textContent.trim() ?? '-' : null
      }).join(' '),
      selected: texts.filter((text) => getSelection().toString().includes(text)).length,
      tabs: document.querySelector('[contenteditable="true"]')?.textContent.split('\t').length,
    }), texts)
    const want = async (what, rows, selected) => {
      let last = null
      await waitFor(what, async () => { last = await state(); return (await fdv()).editorIdle === true && last.rows === rows && (selected === undefined || last.selected === selected) }, 10_000)
        .catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(last)}, wanted "${rows}", ${selected} selected`) })
    }
    try {
      await page.keyboard.press('Enter')
      await page.keyboard.type(`1. ${texts[0]}`, { delay: 15 })
      for (const text of [texts[1], texts[2]]) { await page.keyboard.press('Enter'); await page.keyboard.type(text, { delay: 15 }) }
      await page.keyboard.press('Enter')
      // at once: the new item has no label drawn yet, and this Enter must end the list all the same
      await page.keyboard.press('Enter')
      await page.keyboard.type(texts[3], { delay: 15 })
      await page.keyboard.press('Enter')
      await page.keyboard.type(`1. ${texts[4]}`, { delay: 15 })
      await want('the list typed', '1. 2. 3. - 1.')
      const { tabs } = await state()
      // the second and third items, the plain paragraph and the last item
      for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowUp')
      await page.keyboard.press('Shift+Home')
      await want('four paragraphs selected', '1. 2. 3. - 1.', 4)
      await page.keyboard.press('Tab')
      await want('Tab: the items a level down, the selection kept', '1. a. b. - a.', 4)
      // two more while the edits are held back: the second Tab comes before the first one's edit is made
      await page.evaluate(() => { window.__fdvEditGate = new Promise((resolve) => { window.__fdvReleaseEdits = resolve }) })
      try {
        await page.keyboard.press('Tab')
        await page.keyboard.press('Tab')
        const waiting = (await fdv()).editorPendingInputs
        if (!(waiting >= 2)) throw new Error(`the two Tabs did not wait together (${waiting} pending)`)
      } finally {
        await page.evaluate(() => { window.__fdvEditGate = undefined; window.__fdvReleaseEdits?.() })
      }
      await want('two more at once', '1. 1. 2. - 1.', 4)
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Shift+Tab')
      await want('three Shift+Tab: the first level', '1. 2. 3. - 1.', 4)
      await page.keyboard.press('Shift+Tab')
      await idle()
      await sleep(300)
      await want('Shift+Tab at the first level changes nothing', '1. 2. 3. - 1.', 4)
      await page.keyboard.press('Tab')
      await want('Tab again', '1. a. b. - a.', 4)
      if ((await state()).tabs !== tabs) throw new Error('a tab was typed into the text')
      await page.keyboard.press('Control+z')
      await want('one undo: all of them back', '1. 2. 3. - 1.')
      await page.keyboard.press('Control+y')
      await want('redo', '1. a. b. - a.')
      const d = await saveAndRead((x) => texts.every((text) => x.paragraphs.includes(text)), 'the list levels')
      const levels = texts.map((text) => paragraphOf(d.documentXml, text).match(/<w:ilvl w:val="(\d)"/)?.[1] ?? '-').join(' ')
      if (levels !== '0 1 1 - 1') throw new Error(`the docx levels are ${levels}`)
      // one item selected from its start: it alone moves, and the item after it, not in the edit, is numbered again
      await page.keyboard.press('Control+z')
      await want('undone again', '1. 2. 3. - 1.')
      await caretToEnd()
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp')
      await page.keyboard.press('End')
      await page.keyboard.press('Shift+Home')
      await want('the second item selected', '1. 2. 3. - 1.', 1)
      await page.keyboard.press('Tab')
      await want('the item after the moved one is numbered again', '1. a. 2. - 1.', 1)
      return 'every selected item moved, labels right (the item after too), selection kept, quick Tabs, one undo, plain paragraph untouched; docx levels 0 1 1 - 1'
    } finally {
      for (let i = 0; i < 80 && (await fdv()).blockCount > blocksBefore; i++) { await page.keyboard.press('Control+z'); await sleep(80); await idle() }
      await caretToEnd()
      await idle()
    }
  })

  await check('notebook: Ctrl+R in the editor aligns right and never reloads the page (a real OS key: the browser\'s own accelerators see it)', async () => {
    if (!process.env.CI) return { notChecked: 'a real OS key is pressed on the CI runner only' }
    await caretToEnd()
    const aligned = () => page.evaluate(() => { const n = getSelection()?.anchorNode; const p = (n?.nodeType === 3 ? n.parentElement : n)?.closest?.('p,h1,h2,h3'); return p ? { align: getComputedStyle(p).textAlign, dir: getComputedStyle(p).direction } : null })
    const before = await aligned()
    const idle = () => waitFor('the edits done', async () => (await fdv()).editorIdle === true, 30_000)
    let undos = 0
    try {
    if (before?.align !== 'center') { undos = 1; await page.keyboard.press('Control+KeyE'); await idle() }
    await waitFor('centered first', async () => (await aligned())?.align === 'center', 10_000)
    await page.evaluate(() => {
      window.__ctrlRKeys = []
      const note = (e) => { if (e.code === 'KeyR') setTimeout(() => window.__ctrlRKeys?.push({ ctrl: e.ctrlKey, prevented: e.defaultPrevented }), 0) }
      window.addEventListener('keydown', note, { capture: true })
      window.__ctrlROff = () => window.removeEventListener('keydown', note, { capture: true })
    })
    // the app's process has a Hebrew name: the only one on the runner
    const ps = `
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class K {
  public delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public struct R { public int l, t, r, b; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
}
'@
$script:best = [IntPtr]::Zero; $script:area = 0; $script:seen = @()
[void][K]::EnumWindows({ param($h, $l)
  if ([K]::IsWindowVisible($h)) {
    $p = 0; [void][K]::GetWindowThreadProcessId($h, [ref]$p); $r = New-Object K+R; [void][K]::GetWindowRect($h, [ref]$r)
    $a = ($r.r - $r.l) * ($r.b - $r.t); $n = (Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName
    if ($a -gt 0) { $script:seen += "$h $n $($r.l),$($r.t) $($r.r - $r.l)x$($r.b - $r.t)" }
    if ($n -match '[^ -~]' -and $a -gt $script:area) { $script:area = $a; $script:best = $h }
  }; $true }, [IntPtr]::Zero)
[K]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero); [K]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
$set = [K]::SetForegroundWindow($script:best); Start-Sleep -Milliseconds 500
$name = New-Object Text.StringBuilder 200; [void][K]::GetWindowText([K]::GetForegroundWindow(), $name, 200)
if ([K]::GetForegroundWindow() -eq $script:best) {
  [K]::keybd_event(0x11, 0x1D, 0, [UIntPtr]::Zero); [K]::keybd_event(0x52, 0x13, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60
  [K]::keybd_event(0x52, 0x13, 2, [UIntPtr]::Zero); [K]::keybd_event(0x11, 0x1D, 2, [UIntPtr]::Zero)
}
"window $($script:best) area $($script:area) set $set foreground '$name' same $([K]::GetForegroundWindow() -eq $script:best) is $([K]::GetForegroundWindow()); windows: $($script:seen -join ' | ')"`
    const sent = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 60_000 })
    await sleep(3000)
    const keys = await page.evaluate(() => window.__ctrlRKeys ?? null)
    const how = `page at ${JSON.stringify(await page.evaluate(() => [screenX, screenY, outerWidth, outerHeight, document.visibilityState, document.hasFocus()]).catch(() => null))}; ${(sent.stdout ?? '').trim()} ${(sent.stderr ?? '').trim().slice(0, 300)}; keys ${JSON.stringify(keys)}`
    if (keys === null) throw new Error(`Ctrl+R reloaded the page: ${how}`)
    if (!keys.some((k) => k.ctrl)) return { notChecked: `the OS key did not reach the page: ${how}` }
    if (!keys.every((k) => k.prevented)) throw new Error(`the editor let the key through: ${how}`)
    await waitFor('no longer centered', async () => { const a = await aligned(); return !!a && a.align !== 'center' }, 10_000)
    undos++
    await waitFor('aligned to the visual right', async () => {
      const a = await aligned()
      return a?.align === 'right' || a?.align === (a?.dir === 'rtl' ? 'start' : 'end')
    }, 10_000)
    return how
    } finally {
      // back to how the paragraph was: each alignment made is undone
      try {
        await page.evaluate(() => window.__ctrlROff?.())
        for (let i = 0; i < undos; i++) {
          await idle()
          await page.keyboard.press('Control+z')
          await sleep(400)
        }
        await idle()
      } catch (e) { log(`Ctrl+R check: not put back: ${e.message}`) }      // never over the check's own error
    }
  })

  await check('notebook: the ribbon at every width: two rows, nothing cut off, the rest behind the more buttons', async () => {
    await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = true })
    const setWidth = (px) => page.evaluate((w) => { document.querySelector('.fdv-ribbon').style.width = w ? `${w}px` : '' }, px)
    try {
      await page.locator('[data-test="ribbon-group-text"]').waitFor({ timeout: 10_000 })
      await caretToEnd()
      const seen = []
      for (const tab of ['home', 'insert', 'view']) {
        await ribbonTab(tab)
        for (const width of [0, 800, 640, 520, 420, 340, 520, 0]) {
          await setWidth(width)
          await sleep(150)
          const m = await page.evaluate(() => {
            const ribbon = document.querySelector('.fdv-ribbon').getBoundingClientRect()
            const groups = [...document.querySelectorAll('.fdv-ribbon-group, .fdv-ribbon .tb-zone, .fdv-ribbon .tb-more-column')].map((g) => g.getBoundingClientRect()).filter((r) => r.width > 0)
            return {
              width: Math.round(ribbon.width), height: Math.round(ribbon.height), more: document.querySelectorAll('[data-test^="ribbon-overflow-"]').length,
              out: Math.round(Math.max(0, ribbon.left - Math.min(...groups.map((g) => g.left)), Math.max(...groups.map((g) => g.right)) - ribbon.right)),
              tall: Math.round(Math.max(...groups.map((g) => g.height))),
            }
          })
          seen.push(`${tab} ${m.width}: ${m.more} more`)
          if (m.out > 0) throw new Error(`${tab} at ${m.width} px: groups ${m.out} px outside the ribbon (${seen.join(', ')})`)
          if (m.tall > 56 || m.height > 83) throw new Error(`${tab} at ${m.width} px: more than two rows (groups ${m.tall} px, ribbon ${m.height} px)`)
        }
      }
      // a command behind a more button: the panel inside the ribbon's width, the command run, the panel closed, the caret kept
      await ribbonTab('home')
      await setWidth(420)
      await sleep(150)
      const superscript = await ribbonControl('superscript')
      const panel = await page.evaluate(() => {
        const p = document.querySelector('.ribbon-overflow-panel')?.getBoundingClientRect(); const r = document.querySelector('.fdv-ribbon').getBoundingClientRect()
        return p ? { left: Math.round(p.left - r.left), right: Math.round(r.right - p.right) } : null
      })
      if (!panel || panel.left < 0 || panel.right < 0) throw new Error(`the panel is outside the ribbon: ${JSON.stringify(panel)}`)
      await superscript.click()
      await sleep(200)
      if (await page.locator('.ribbon-overflow-panel').count()) throw new Error('the panel stayed open after its command')
      const lit = await ribbonControl('superscript')
      if ((await lit.getAttribute('aria-pressed')) !== 'true') throw new Error('superscript from the more panel did not take')
      await lit.click()
      return seen.join(', ')
    } finally {
      await ribbonTab('home').catch(() => {})
      await setWidth(0).catch(() => {})
      await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = false })
    }
  })

  await check('notebook: ribbon Home > Styles (gallery, the paragraph\'s style lit, one undo step, the whole gallery, back to Normal), page and docx', async () => {
    await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = true })
    try {
      const ribbon = (id) => page.locator(`[data-test="ribbon-${id}"]`).first()
      await ribbon('style-gallery').waitFor({ timeout: 10_000 })
      const idle = () => waitFor('the edits done', async () => (await fdv()).editorIdle === true, 30_000)
      const steps = []
      const step = async (name, act) => { const t0 = Date.now(); await act(); await sleep(400); await idle(); steps.push(`${name} ${Date.now() - t0} ms`) }
      const words = ['סגנוןאחד', 'סגנוןשני']
      await caretToEnd()
      for (const word of words) { await page.keyboard.press('Enter'); await page.keyboard.type(word, { delay: 10 }) }
      await settle()
      await idle()
      // the tag each word's paragraph is drawn as (a heading style draws an h1-h6)
      const tags = () => page.evaluate((ws) => ws.map((w) => {
        const el = [...document.querySelectorAll('[data-fast-doc-view-text-root] p, [data-fast-doc-view-text-root] h1, [data-fast-doc-view-text-root] h2, [data-fast-doc-view-text-root] h3')]
          .find((e) => e.textContent.trim() === w)
        return el ? el.tagName : null
      }), words)
      const lit = () => page.evaluate(() => document.querySelector('[data-test="ribbon-style"].active')?.getAttribute('data-style') ?? null)
      const tile = (re) => page.evaluate((source) => {
        const pattern = new RegExp(source, 'i')
        return [...document.querySelectorAll('[data-test="ribbon-style"]')].findIndex((e) => pattern.test(e.getAttribute('data-style') ?? ''))
      }, re.source)
      await waitFor('the style gallery filled', async () => (await page.locator('[data-test="ribbon-style"]').count()) > 0, 10_000)
      const gallery = await page.evaluate(() => [...document.querySelectorAll('[data-test="ribbon-style"]')].map((e) => e.getAttribute('data-style')))
      if (!gallery.some((g) => /^normal$/i.test(g ?? ''))) throw new Error(`the gallery has no Normal: ${JSON.stringify(gallery)}`)
      const heading2 = await tile(/^(heading 2|Heading2)$/)
      // both paragraphs selected: Heading 2 on both, one edit
      await page.keyboard.press('End')
      await page.keyboard.press('Shift+ArrowUp')
      await page.keyboard.press('Shift+Home')
      await sleep(200)
      await step('heading 2 on two paragraphs', async () => {
        if (heading2 >= 0) return page.locator('[data-test="ribbon-style"]').nth(heading2).click()
        // a narrow window shows fewer tiles: from the whole gallery
        await ribbon('style-more').click()
        await page.locator('[data-test="ribbon-style-gallery-menu"] [data-style]').first().waitFor({ timeout: 10_000 })
        await page.locator('[data-test="ribbon-style-gallery-menu"] [data-style]').evaluateAll((els) => {
          const heading = els.find((e) => /^(heading 2|Heading2)$/i.test(e.getAttribute('data-style') ?? ''))
          if (!heading) throw new Error('no Heading 2 in the whole gallery')
          heading.click()
        })
      })
      await waitFor('both paragraphs drawn as Heading 2', async () => (await tags()).every((t) => t === 'H2'), 10_000)
        .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await tags())}`) })
      await waitFor('Heading 2 lit in the gallery', async () => /^(heading 2|Heading2)$/i.test((await lit()) ?? ''), 10_000)
        .catch(async (e) => { throw new Error(`${e.message}: lit ${await lit()}`) })
      // one undo step takes both back; redo makes both headings again
      await step('undo', () => page.keyboard.press('Control+z'))
      await waitFor('one undo: both paragraphs plain', async () => (await tags()).every((t) => t === 'P'), 10_000)
        .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await tags())}`) })
      await step('redo', () => page.keyboard.press('Control+y'))
      await waitFor('redo: both Heading 2 again', async () => (await tags()).every((t) => t === 'H2'), 10_000)
        .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await tags())}`) })
      const styleOf = (d, word) => {
        const p = d.documentXml.split('</w:p>').find((x) => x.includes(word)) ?? ''
        const id = p.match(/<w:pStyle w:val="([^"]+)"/)?.[1] ?? null
        const name = id && d.stylesXml.split('</w:style>').find((x) => x.includes(`w:styleId="${id}"`))?.match(/<w:name w:val="([^"]+)"/)?.[1]
        return { id, name: name ?? null }
      }
      const d = await saveAndRead((x) => words.every((w) => /^heading 2$/i.test(styleOf(x, w).name ?? '')), 'both paragraphs Heading 2')
      // the whole gallery (the arrow): Normal picked there, on the same two paragraphs (the caret kept the selection's paragraphs)
      await caretToEnd()
      await page.keyboard.press('Shift+ArrowUp')
      await page.keyboard.press('Shift+Home')
      await sleep(200)
      await ribbon('style-more').click()
      await page.locator('[data-test="ribbon-style-gallery-menu"]').waitFor({ timeout: 10_000 })
      const menuLit = await page.evaluate(() => document.querySelector('[data-test="ribbon-style-gallery-menu"] [aria-selected="true"]')?.getAttribute('data-style') ?? null)
      if (!/^(heading 2|Heading2)$/i.test(menuLit ?? '')) throw new Error(`the whole gallery does not light Heading 2: ${menuLit}`)
      await step('Normal from the whole gallery', () => page.locator('[data-test="ribbon-style-gallery-menu"] [data-style]').evaluateAll((els) => {
        const normal = els.find((e) => /^normal$/i.test(e.getAttribute('data-style') ?? ''))
        if (!normal) throw new Error('no Normal in the whole gallery')
        normal.click()
      }))
      await waitFor('both paragraphs Normal again', async () => (await tags()).every((t) => t === 'P'), 10_000)
        .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await tags())}`) })
      const n = await saveAndRead((x) => words.every((w) => { const s = styleOf(x, w); return s.id === null || /^normal$/i.test(s.name ?? '') }), 'both paragraphs Normal')
      if (!words.every((w) => n.paragraphs.includes(w))) throw new Error('the styled paragraphs lost their text')
      // later checks type at the end: a plain Normal paragraph
      await caretToEnd()
      await page.keyboard.press('Enter')
      await settle()
      await idle()
      await shot('05-styles')
      return `Heading 2 (${styleOf(d, words[0]).id}) on two paragraphs lit, one undo / redo, Normal from the whole gallery - page and docx; ${steps.join('; ')}`
    } finally {
      await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = false })
    }
  })

  await check('notebook: caret formatting (Ctrl+B at a caret: shown pressed, the next text bold in the same edit, one undo step)', async () => {
    await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = true })
    try {
      await caretToEnd()
      await page.keyboard.press('Enter')
      await page.keyboard.press('Control+Space')        // start plain (Enter keeps the last run's look)
      await settle()
      const before = await pageParagraphs(page)
      await page.keyboard.type('לפניהסמן', { delay: 15 })
      await page.keyboard.press('Control+b')
      // set in turn after the keys still going to the service (Word: Ctrl+B applies where the typing ends)
      const boldButton = page.locator('[data-test="ribbon-bold"]').first()
      await waitFor('Bold shown pressed at the caret', async () => (await boldButton.getAttribute('aria-pressed')) === 'true', 5_000)
        .catch(async () => { throw new Error(`Bold at a caret is not shown pressed (aria-pressed ${await boldButton.getAttribute('aria-pressed')})`) })
      await page.keyboard.type('מודגשבסמן', { delay: 15 })
      await settle()
      const d = await saveAndRead((x) => x.paragraphs.some((p) => p.endsWith('לפניהסמןמודגשבסמן')), 'caret format')
      const boldRun = runPropertiesOf(d.documentXml, 'מודגשבסמן'), plainRun = runPropertiesOf(d.documentXml, 'לפניהסמן')
      if (!boldRun || !toggleOn(boldRun, 'b')) throw new Error(`the text typed after Ctrl+B at the caret is not bold: <w:rPr>${boldRun}</w:rPr>`)
      if (plainRun && toggleOn(plainRun, 'b')) throw new Error(`the text before the caret became bold: <w:rPr>${plainRun}</w:rPr>`)
      // VS Code's typing merge: the plain and the bold typing are one undo step
      await page.keyboard.press('Control+z')
      await waitFor('one undo takes back the plain and the bold typing', async () => JSON.stringify(await pageParagraphs(page)) === JSON.stringify(before), 10_000)
        .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await pageParagraphs(page))} want ${JSON.stringify(before)}`) })
      await page.keyboard.press('Control+y')
      await settle()
      return 'Bold shown pressed at the caret; the next text bold in the docx, the text before plain; one undo step'
    } finally {
      await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = false })
    }
  })

  await check('notebook: Ctrl+B at the caret, then Enter: both paragraph marks and what is typed next bold (Word)', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Control+Space')
    await page.keyboard.type('שורהרגילה', { delay: 15 })
    await settle()
    await page.keyboard.press('Control+b')
    await settle()
    const before = await pageParagraphs(page)
    await page.keyboard.press('Enter')
    await settle()
    await page.keyboard.type('שורהבאה', { delay: 15 })
    await settle()
    const d = await saveAndRead((x) => x.paragraphs.some((p) => p.endsWith('שורהבאה')), 'bold, then Enter')
    const markOf = (text) => d.documentXml.split('</w:p>').find((p) => p.includes(text))?.match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0].match(/<w:rPr>([\s\S]*?)<\/w:rPr>/)?.[1] ?? ''
    if (!toggleOn(markOf('שורהרגילה'), 'b') || !toggleOn(markOf('שורהבאה'), 'b')) throw new Error(`the paragraph marks are not bold: ${markOf('שורהרגילה')} | ${markOf('שורהבאה')}`)
    const plain = runPropertiesOf(d.documentXml.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/g, ''), 'שורהרגילה'), next = runPropertiesOf(d.documentXml.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/g, ''), 'שורהבאה')
    if (plain && toggleOn(plain, 'b')) throw new Error(`the line before became bold: ${plain}`)
    if (!next || !toggleOn(next, 'b')) throw new Error(`the next line is not bold: ${next}`)
    for (let i = 0; i < 2; i++) { await page.keyboard.press('Control+z'); await settle() }
    const undone = await pageParagraphs(page)
    if (JSON.stringify(undone) !== JSON.stringify(before)) throw new Error(`undo of the typing and the Enter: ${JSON.stringify(undone)} want ${JSON.stringify(before)}`)
    return 'the marks and the next line bold, the line before plain; undone in two steps'
  })

  part('notes')
  await check('notebook: find & replace, Replace All is one undo step', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await page.keyboard.type('תפוח ועוד תפוח', { delay: 15 })
    await page.keyboard.press('Enter')
    await page.keyboard.type('גם כאן תפוח', { delay: 15 })
    // the find opened at once, the last word still in the typing buffer: the find must see it (3 matches)
    const t0 = Date.now()
    await page.keyboard.press('Control+h')
    const input = page.locator(FIND_INPUT).first()
    await input.waitFor({ timeout: 5_000 })
    await input.fill('תפוח')
    const s = await waitFor('3 matches', async () => { const st = (await fdv()).search; return !st.isSearching && st.matchCount === 3 ? st : false }, 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await fdv()).search)}`) })
    const findMs = Date.now() - t0
    const beforeReplace = await pageParagraphs(page)
    await page.locator(REPLACE_INPUT).fill('אגס')
    const t1 = Date.now()
    await page.locator(REPLACE_ALL).click()
    await waitFor('replaced', async () => { const p = await pageParagraphs(page); return p.includes('אגס ועוד אגס') && p.includes('גם כאן אגס') }, 15_000)
    const replaceMs = Date.now() - t1
    result('find.3matches.ms', findMs); result('replaceAll.ms', replaceMs)
    await shot('03-replaced')
    await page.keyboard.press('Escape')
    await caretToEnd()
    const afterReplace = await pageParagraphs(page)
    const shownIs = (want) => async () => JSON.stringify(await pageParagraphs(page)) === JSON.stringify(want)
    await page.keyboard.press('Control+z')
    await waitFor('one undo restores exactly the text before Replace All', shownIs(beforeReplace), 10_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await pageParagraphs(page))} want ${JSON.stringify(beforeReplace)}`) })
    // a second undo takes back the step before (the typing), not a part of the replace
    await page.keyboard.press('Control+z')
    await waitFor('the second undo is the typing before', async () => {
      const p = await pageParagraphs(page)
      return !p.includes('גם כאן תפוח') && !p.some((x) => x.includes('אגס'))
    }, 10_000).catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await pageParagraphs(page))}`) })
    await page.keyboard.press('Control+y')
    await waitFor('redo the typing', shownIs(beforeReplace), 10_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await pageParagraphs(page))} want ${JSON.stringify(beforeReplace)}`) })
    await page.keyboard.press('Control+y')
    await waitFor('redo the Replace All', shownIs(afterReplace), 10_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await pageParagraphs(page))} want ${JSON.stringify(afterReplace)}`) })
    await saveAndRead((d) => d.paragraphs.includes('אגס ועוד אגס') && d.paragraphs.includes('גם כאן אגס'), 'replaced text')
    return `${s.matchCount} matches in ${findMs} ms, Replace All ${replaceMs} ms, one Ctrl+Z restored all`
  })

  await check('notebook: find & replace has VS Code\'s syntax (toggles, expressions, groups, line ends, in selection, keys)', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    const lines = ['Kav kav KAV kavim', 'ראשון, שני', 'שלישי, רביעי', 'סְגַלְגַּל בהיר']
    await page.evaluate((text) => window.__fastDocViewTest.pastePlain(text), lines.join('\n'))
    await settle()
    const norm = async () => (await pageParagraphs(page)).map((p) => p.replace(/\u00a0/g, ' '))
    const shows = (what, want) => waitFor(what, async () => { const p = await norm(); return want.every((line) => p.includes(line)) }, 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await norm()).slice(-8))} want ${JSON.stringify(want)}`) })
    await shows('the lines drawn', lines)
    await page.keyboard.press('Control+h')
    const input = page.locator(FIND_INPUT).first()
    await input.waitFor({ timeout: 5_000 })
    const highlights = () => page.evaluate(() => ['fast-doc-view-find', 'fast-doc-view-find-current'].flatMap((name) => [...CSS.highlights?.get(name) ?? []].map((range) => range.toString())).sort())
    // the count, and the very places the page highlights
    const found = async (query, places) => {
      const want = JSON.stringify([...places].sort())
      await waitFor(`"${query}" found`, async () => {
        const st = (await fdv()).search
        return !st.isSearching && st.resultsQuery === query && st.matchCount === places.length && JSON.stringify(await highlights()) === want
      }, 15_000).catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await fdv()).search)}, page ${JSON.stringify(await highlights())}, want ${want}`) })
    }
    const replaceAll = async (text, want) => {
      await page.locator(REPLACE_INPUT).fill(text)
      await page.locator(REPLACE_ALL).click()
      await shows(`replaced by "${text}"`, want)
    }
    await input.fill('kav')
    await found('kav', ['Kav', 'kav', 'KAV', 'kav'])
    await input.press('Alt+c')
    await found('kav', ['kav', 'kav'])
    await input.press('Alt+w')
    await found('kav', ['kav'])
    await input.press('Alt+c')
    await found('kav', ['Kav', 'kav', 'KAV'])
    // preserve case
    await page.keyboard.press('Alt+p')
    await replaceAll('tav', ['Tav tav TAV kavim'])
    await page.keyboard.press('Alt+p')
    await input.press('Alt+w')
    // vowel signs are letters of the text, as in VS Code
    await input.fill('סגלגל')
    await found('סגלגל', [])
    // expressions: groups, one line at a time
    await input.press('Alt+r')
    await input.fill('^(ר[^,]*|ש[^,]*), (.*)$')
    await found('^(ר[^,]*|ש[^,]*), (.*)$', ['ראשון, שני', 'שלישי, רביעי'])
    await replaceAll('$2 - $1', ['שני - ראשון', 'רביעי - שלישי'])
    // a line end in the replacement makes a paragraph, and one found joins them again
    const blocks = (await fdv()).blockCount
    await input.fill('שני - ראשון')
    await found('שני - ראשון', ['שני - ראשון'])
    await replaceAll('שני\\nראשון', ['שני', 'ראשון'])
    if ((await fdv()).blockCount !== blocks + 1) throw new Error(`blocks ${blocks} -> ${(await fdv()).blockCount}, want one more`)
    await input.fill('שני\\nראשון')
    await replaceAll('שני-ראשון', ['שני-ראשון'])
    await input.fill('(')
    await waitFor('the expression\'s error told', () => page.evaluate(() => !!document.querySelector('.find-error')?.textContent), 5_000)
    await input.press('Alt+r')
    // Replace: the first press selects the match, the second replaces it
    await input.fill('tav')
    await waitFor('tav selected', () => page.evaluate(() => [...CSS.highlights?.get('fast-doc-view-find-current') ?? []].length === 1), 5_000)
    await page.locator(REPLACE_INPUT).fill('x')
    await page.locator(REPLACE_INPUT).press('Enter')
    await waitFor('one match replaced', async () => (await norm()).some((p) => /^(x tav TAV|Tav x TAV|Tav tav x) kavim$/.test(p)), 10_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await norm()).slice(-8))}`) })
    await page.keyboard.press('Escape')
    await waitFor('the bar closed, the text focused', () => page.evaluate(() => !document.querySelector('[data-test="find-input"]') && document.activeElement?.isContentEditable), 5_000)
    await saveAndRead((d) => ['שני-ראשון', 'רביעי - שלישי', lines[3]].every((line) => d.paragraphs.includes(line)), 'the replaced lines')
    return 'case, whole word, preserve case, expressions with groups, line ends both ways, the error told, Replace one match'
  })

  await check('notebook: footnote (Ctrl+Alt+F), page and docx', async () => {
    await caretToEnd()
    await page.keyboard.press('Control+Alt+f')
    await typeNote(page, 'הערה ראשונה לבדיקה')
    await waitFor('a note reference in the text', () => page.evaluate(() => document.querySelectorAll('[data-fast-doc-view-text-root] .note-reference').length > 0), 10_000)
    const d = await saveAndRead((x) => x.footnotesXml.includes('הערה ראשונה לבדיקה') && x.documentXml.includes('w:footnoteReference'), 'footnote')
    await shot('04-footnote')
    return `reference in page; footnotes.xml ${d.footnotesXml.length} chars`
  })

  await check('notebook: a paste into a footnote, and a copy and a cut in it, keep both sets of letters', async () => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {})
    const inNote = async (wanted) => waitFor(`the note: "${wanted}"`, () => page.evaluate(([field, text]) => document.querySelector(field)?.textContent.replace(/\u00a0/g, ' ').replace(/^\S+ /, '') === text, [NOTE_FIELD, wanted]), 10_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await page.evaluate((field) => document.querySelector(field)?.innerHTML, NOTE_FIELD))}`) })
    await caretToEnd()
    await page.keyboard.press('Control+Alt+f')
    await page.waitForFunction((field) => document.activeElement?.matches(field), NOTE_FIELD, { timeout: 10_000 })
    await page.evaluate(([field, html, text]) => {
      const data = new DataTransfer()
      data.setData('text/html', html)
      data.setData('text/plain', text)
      document.querySelector(field).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, [NOTE_FIELD, BOTH_SETS.letters, text2])
    await inNote(text2)
    const selected = async () => { await page.keyboard.press('End'); for (let i = 0; i < text2.length; i++) await page.keyboard.press('Shift+ArrowLeft') }
    // (the arrows go by the line's direction: the other way when nothing was taken to the left)
    const isAll = () => page.evaluate((text) => getSelection().toString().trim() === text, text2)
    await selected()
    if (!await isAll()) { await page.keyboard.press('End'); for (let i = 0; i < text2.length; i++) await page.keyboard.press('Shift+ArrowRight') }
    if (!await isAll()) throw new Error(`selected "${await page.evaluate(() => getSelection().toString())}"`)
    await emptyClipboard(page)
    await page.keyboard.press('Control+x')
    await lettersCopied(page, waitFor, text2)
    await inNote('')
    await page.keyboard.press('Control+v')
    await inNote(text2)
    await page.keyboard.press('Control+v')
    await inNote(text2 + text2)
    // a copy and a paste right behind it
    await selected()
    if (!await isAll()) { await page.keyboard.press('End'); for (let i = 0; i < text2.length; i++) await page.keyboard.press('Shift+ArrowRight') }
    await emptyClipboard(page)
    for (const key of ['Control+c', 'End', 'Control+v']) await page.keyboard.press(key)
    await inNote(text2 + text2 + text2)
    await page.keyboard.press('Escape')
    await page.locator(NOTE_FIELD).waitFor({ state: 'detached', timeout: 10_000 })
    const d = await saveAndRead((x) => x.footnotesXml.includes('שתיהן'), 'a paste in a footnote')
    if (!bothSetsAre(d.footnotesXml, [kept])) throw new Error(`in the footnote: ${JSON.stringify(bothSetsIn(d.footnotesXml))}`)
    return 'pasted, cut and pasted twice, copied and pasted at once: fonts, sizes, bold and italic of both sets in footnotes.xml'
  })

  await check('notebook: endnote (Ctrl+Alt+D) and Hebrew footnote numbers (the Notes tab of the dialog), page and docx', async () => {
    const references = (kind) => page.evaluate((k) => [...document.querySelectorAll(`[data-fast-doc-view-text-root] .note-reference[data-note-kind="${k}"]`)].map((e) => e.textContent), kind)
    await caretToEnd()
    await page.keyboard.press('Control+Alt+d')
    await typeNote(page, 'הערת סיום לבדיקה')
    await waitFor('an endnote reference "i" in the text', async () => (await references('endnote')).includes('i'), 10_000)
      .catch(async (e) => { throw new Error(`${e.message}: endnotes ${JSON.stringify(await references('endnote'))}`) })
    const footnotesBefore = await references('footnote')
    if (footnotesBefore.length === 0 || footnotesBefore[0] === 'א') throw new Error(`no decimal footnote before the dialog (the footnote check comes first): ${JSON.stringify(footnotesBefore)}`)
    await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = true })
    try {
      await page.locator('[data-test="ribbon-group-text"]').waitFor({ timeout: 10_000 })
      await pressRibbon('text-dialog')
      await page.locator('[data-test="text-dialog-tab-notes"]').click()
      await page.locator('[data-test="note-dialog"]').waitFor({ timeout: 10_000 })
      await page.locator('[data-test="note-dialog-format"]').selectOption('hebrew1')
      await page.locator('[data-test="text-dialog-ok"]').click()
      await waitFor('the footnote references drawn in Hebrew letters', async () => { const now = await references('footnote'); return now.length > 0 && now[0] === 'א' }, 10_000)
        .catch(async (e) => { throw new Error(`${e.message}: footnotes ${JSON.stringify(await references('footnote'))} (before ${JSON.stringify(footnotesBefore)})`) })
      const d = await saveAndRead((x) => x.endnotesXml.includes('הערת סיום לבדיקה') && x.documentXml.includes('w:endnoteReference')
        && /<w:footnotePr>(?:(?!<\/w:footnotePr>).)*<w:numFmt w:val="hebrew1"\/>/.test(x.documentXml), 'endnote + hebrew1 footnotes')
      await shot('04b-endnote-hebrew-footnotes')
      // Next Footnote's menu: Previous Endnote lands on the endnote's reference
      await ribbonTab('view')
      await page.locator('[data-test="ribbon-next-footnote-menu"]').click()
      await page.locator('.context-menu-item, [role="menuitem"]').filter({ hasText: /Previous Endnote|הערת הסיום הקודמת/ }).first().click()
      // the caret just before the mark: no text between the caret and the mark (a caret at a text node's end before it counts)
      const caretAtEndnote = () => page.evaluate(() => {
        const selection = getSelection()
        const marks = [...document.querySelectorAll('[data-fast-doc-view-text-root] .note-reference[data-note-kind="endnote"]')]
        if (!selection?.focusNode) return { ok: false, why: 'no selection' }
        const caret = document.createRange()
        caret.setStart(selection.focusNode, selection.focusOffset)
        for (const mark of marks) {
          const between = document.createRange()
          between.setStart(selection.focusNode, selection.focusOffset)
          between.setEndBefore(mark)
          if (!between.collapsed && between.toString() === '' ) return { ok: true }
          if (between.collapsed && caret.comparePoint(mark, 0) >= 0) return { ok: true }
        }
        const row = selection.focusNode.parentElement?.closest('[data-index]')
        return { ok: false, why: `focus in row ${row?.getAttribute('data-index')} at ${selection.focusOffset} of ${selection.focusNode.nodeName}; endnote marks ${marks.length} in rows ${marks.map((m) => m.closest('[data-index]')?.getAttribute('data-index'))}` }
      })
      await waitFor('Previous Endnote: the caret just before the endnote mark', async () => (await caretAtEndnote()).ok, 10_000)
        .catch(async (e) => { throw new Error(`${e.message}: ${(await caretAtEndnote()).why}`) })
      // one Ctrl+Z takes the dialog's change back
      await page.keyboard.press('Control+z')
      await waitFor('undo: the footnote numbers back as before', async () => (await references('footnote'))[0] === footnotesBefore[0], 10_000)
        .catch(async (e) => { throw new Error(`${e.message}: footnotes ${JSON.stringify(await references('footnote'))}`) })
      await page.keyboard.press('Control+y')
      await waitFor('redo: Hebrew again', async () => (await references('footnote'))[0] === 'א', 10_000)
      return `endnote "i" in page; footnotes ${JSON.stringify(footnotesBefore)} -> Hebrew; endnotes.xml ${d.endnotesXml.length} chars; settings footnotePr ${/<w:footnotePr>.*?<\/w:footnotePr>/s.exec(d.settingsXml)?.[0] ?? 'none (no settings part)'}`
    } finally {
      await ribbonTab('home').catch(() => {})
      await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = false })
    }
  })

  // ── Insert > Table (ribbon/groups/TableGroup.vue) ──
  /** The last drawn table's rows: each cell's paragraphs joined by '|' (one copy of the block; no repeated header rows). */
  const drawnTable = () => page.evaluate(() => {
    const tables = [...document.querySelectorAll('[data-fast-doc-view-text-root] table:not(.paged-repeated-header)')].filter((t) => t.offsetParent !== null)
    const table = tables.at(-1)
    if (!table) return null
    const textOf = (p) => { const copy = p.cloneNode(true); for (const locked of copy.querySelectorAll('[contenteditable="false"]')) locked.remove(); return copy.textContent.replace(/\u200b/g, '') }
    return [...table.rows].map((row) => [...row.cells].map((cell) => [...cell.querySelectorAll('p, h1, h2, h3')].map(textOf).join('|')))
  })
  const tableIs = async (want, what) => waitFor(what, async () => JSON.stringify(await drawnTable()) === JSON.stringify(want), 15_000)
    .catch(async (e) => { throw new Error(`${e.message}: drawn ${JSON.stringify(await drawnTable())}, want ${JSON.stringify(want)}`) })
  /** The caret's (or selection's) cell: row, column and the text selected. */
  const cellOfCaret = () => page.evaluate(() => {
    const selection = getSelection(), node = selection?.focusNode
    const cell = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('td')
    return cell ? { row: cell.parentElement.rowIndex, column: cell.cellIndex, selected: selection.toString() } : null
  })
  const caretIn = async (row, column, selected, what) => waitFor(what, async () => { const at = await cellOfCaret(); return at?.row === row && at.column === column && at.selected === selected }, 10_000)
    .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await cellOfCaret())}, want row ${row} column ${column} selected "${selected}"`) })
  const editorIdle = (what) => waitFor(what, async () => (await fdv()).editorIdle === true, 15_000)

  async function insertTableByRibbon(rows, columns) {
    await ribbonTab('insert')
    await page.locator('[data-test="ribbon-insert-table"]').click()
    const cell = page.locator(`[data-test="ribbon-table-${rows}x${columns}"]`)
    await cell.waitFor({ timeout: 10_000 })
    await cell.hover()
    const t0 = Date.now()
    await cell.click()
    return t0
  }

  const tableButton = async (id) => { await ribbonControl(`table-${id}`); await page.locator(`[data-test="ribbon-table-${id}"]:not([disabled])`).click({ timeout: 10_000 }) }

  /** A cell of the last drawn table. A table over a page edge is drawn whole on both pages, each cut to its own rows: the copy whose page shows the cell. */
  async function drawnCell(row, column, columns, rows) {
    const cells = page.locator('[data-fast-doc-view-text-root] table:not(.paged-repeated-header) td:visible')
    const last = (await cells.count()) - rows * columns + row * columns + column
    for (let at = last; at >= 0; at -= rows * columns) {
      const shown = await cells.nth(at).evaluate((cell) => {
        const body = cell.closest('.paged-page-body')?.getBoundingClientRect()
        const r = cell.getBoundingClientRect(), x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2
        return !body || (x > body.left && x < body.right && y > body.top && y < body.bottom)   // rows past the cut go on beside the body
      })
      if (shown) return cells.nth(at)
    }
    return cells.nth(last)
  }

  /** A click in a cell of the last drawn table, the caret in it. */
  async function clickCell(row, column, columns, rows) {
    await (await drawnCell(row, column, columns, rows)).click()
    await waitFor(`the caret in row ${row} column ${column}`, async () => { const at = await cellOfCaret(); return at?.row === row && at.column === column }, 10_000)
  }

  /** The row and column buttons from the middle cell of a right-to-left 3 x 3 table: each drawn, the caret where it belongs, one undo step. */
  async function rowsAndColumns(view, filled) {
    const none = ['', '', ''], [r0, r1, r2] = filled
    const addedAt = (column) => filled.map((r) => [...r.slice(0, column), '', ...r.slice(column)])
    const steps = [
      ['row-above', [r0, none, r1, r2], 1, 0],
      ['row-below', [r0, r1, none, r2], 2, 0],
      ['column-right', addedAt(1), 1, 1],      // right to left: the column before stands to the right
      ['column-left', addedAt(2), 1, 2],
      ['delete-row', [r0, r2], 1, 0],          // the first cell of the row after (LibreOffice's fetab.cxx SwFEShell::DeleteRow: FindNextBox from the row's last box)
      ['delete-column', filled.map((r) => [r[0], r[2]]), 1, 1],
    ]
    // Up / Down keep the column (the browser's own move goes to the next cell of the row); out of the table and back into it
    const inRow = (row, column, what) => waitFor(`${view}: ${what}`, async () => { const at = await cellOfCaret(); return row === null ? at === null : at?.row === row && at.column === column }, 10_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await cellOfCaret())}`) })
    await clickCell(1, 1, 3, 3)
    await settle()
    await page.keyboard.press('ArrowDown'); await inRow(2, 1, 'Down: the cell below')
    await page.keyboard.press('ArrowUp'); await inRow(1, 1, 'Up: the cell above')
    await page.keyboard.press('ArrowUp'); await inRow(0, 1, 'Up again')
    await page.keyboard.press('Shift+ArrowDown'); await inRow(1, 1, 'Shift+Down: the selection in the cell below')
    await page.keyboard.press('ArrowDown'); await inRow(2, 1, 'Down from the selection')
    await page.keyboard.press('ArrowDown'); await inRow(null, 0, 'Down out of the table')
    await page.keyboard.press('ArrowUp'); await waitFor(`${view}: Up into the last row`, async () => (await cellOfCaret())?.row === 2, 10_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await page.evaluate(() => { const { focusNode: n, focusOffset } = getSelection(); const row = (n?.nodeType === 1 ? n : n?.parentElement)?.closest('[data-index], .paged-block'); return { node: n?.nodeName, focusOffset, row: row?.outerHTML.slice(0, 600) } }))}`) })
    // the table's last cell, empty: the place its text ends
    await clickCell(1, 2, 3, 3)
    await page.keyboard.press('ArrowDown'); await inRow(2, 2, 'Down into the last cell')
    const times = {}
    for (const [id, want, row, column] of steps) {
      await clickCell(1, 1, 3, 3)
      await settle()
      const t0 = Date.now()
      await tableButton(id)
      await tableIs(want, `${view}: ${id}`)
      times[id] = Date.now() - t0
      await caretIn(row, column, '', `${view}: the caret after ${id}`)
      // a key right after it goes into that cell
      await page.keyboard.type('z')
      const typed = want.map((r) => [...r]); typed[row][column] = id.startsWith('delete') ? `z${typed[row][column]}` : 'z'
      await tableIs(typed, `${view}: a key after ${id}`)
      await page.keyboard.press('Control+z')
      await page.keyboard.press('Control+z')
      await tableIs(filled, `${view}: ${id} undone`)
      await editorIdle(`${id} undone`)
    }
    // two rows selected: both go
    await clickCell(1, 1, 3, 3)
    await page.keyboard.press('Shift+ArrowDown')
    await waitFor('the selection in the last row', async () => (await cellOfCaret())?.row === 2, 10_000)
    await tableButton('delete-row')
    await tableIs([r0], `${view}: two selected rows deleted`)
    await page.keyboard.press('Control+z')
    await tableIs(filled, `${view}: the two rows back`)
    await editorIdle('the two rows back')
    // two cells selected, one over the other: merged; the merged one split back to the same table; a cell split across
    const splitInto = async (size) => { await tableButton('split-cell'); await page.locator(`[data-test="ribbon-table-${size}"]`).click({ timeout: 10_000 }) }
    await clickCell(1, 1, 3, 3)
    if (await page.locator('[data-test="ribbon-table-merge-cells"]:not([disabled])').count()) throw new Error(`${view}: Merge Cells is on for one cell`)
    await page.keyboard.press('Shift+ArrowDown')
    await waitFor('the selection in the last row', async () => (await cellOfCaret())?.row === 2, 10_000)
    let t = Date.now()
    await tableButton('merge-cells')
    const merged = [r0, r1, [r2[0], r2[2]]]
    await tableIs(merged, `${view}: two cells merged`)
    times.merge = Date.now() - t
    await caretIn(1, 1, '', `${view}: the caret in the merged cell`)
    if (await page.evaluate(() => getSelection().focusNode && (getSelection().focusNode.nodeType === 1 ? getSelection().focusNode : getSelection().focusNode.parentElement).closest('td').rowSpan) !== 2) throw new Error(`${view}: the merged cell is not two rows high`)
    await page.keyboard.type('z')
    await tableIs([r0, [r1[0], 'z', r1[2]], merged[2]], `${view}: a key in the merged cell`)
    await editorIdle('the key in the merged cell')
    await splitInto('2x1')
    await tableIs([r0, [r1[0], 'z', r1[2]], r2], `${view}: the merged cell split back`)
    await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z')
    await tableIs(filled, `${view}: merge, key and split undone`)
    await editorIdle('merge and split undone')
    await clickCell(0, 1, 3, 3)
    await settle()
    t = Date.now()
    await splitInto('2x2')
    await tableIs([[r0[0], r0[1], '', r0[2]], ['', ''], r1, r2], `${view}: a cell split two by two`)
    times.split = Date.now() - t
    await caretIn(0, 1, '', `${view}: the caret in the split cell`)
    await page.keyboard.press('Control+z')
    await tableIs(filled, `${view}: the split undone`)
    await editorIdle('the split undone')
    // a triple click selects one cell's paragraph: the commands take that cell only
    const tripleClick = async (row, column) => {
      await clickCell(row, column, 3, 3)
      await (await drawnCell(row, column, 3, 3)).click({ clickCount: 3 })
      await waitFor('the cell\'s text selected', () => page.evaluate(() => !getSelection().isCollapsed), 10_000)
      await settle()
    }
    await tripleClick(0, 0)
    await ribbonControl('table-merge-cells')
    if (await page.locator('[data-test="ribbon-table-merge-cells"]:not([disabled])').count()) throw new Error(`${view}: Merge Cells is on after a triple click in one cell`)
    await splitInto('1x2')
    await tableIs([[r0[0], '', r0[1], r0[2]], r1, r2], `${view}: the triple-clicked cell split`)
    await page.keyboard.press('Control+z')
    await tableIs(filled, `${view}: its split undone`)
    await editorIdle('its split undone')
    await tripleClick(0, 0)
    await tableButton('delete-column')
    await tableIs(filled.map((row) => row.slice(1)), `${view}: the triple-clicked cell's column deleted, not the next`)
    await page.keyboard.press('Control+z')
    await tableIs(filled, `${view}: the column back`)
    await editorIdle('the column back')
    for (const [id, ms] of Object.entries(times)) result(`table.${view}.${id}-to-drawn.ms`, ms)
  }

  async function tableRoundTrip(view) {
    await caretToEnd()
    await settle()
    const before = await waitFor('the paragraphs drawn', async () => { const drawn = await pageParagraphs(page); return drawn.length > 0 && drawn }, 15_000)
    const blocksBefore = (await fdv()).blockCount
    await page.keyboard.press('Enter')
    await settle()
    const t0 = await insertTableByRibbon(2, 3)
    await tableIs([['', '', ''], ['', '', '']], `${view}: the table drawn`)
    result(`table.${view}.insert-to-drawn.ms`, Date.now() - t0)
    await caretIn(0, 0, '', `${view}: the caret in the first cell`)
    if (await page.locator('.table-size').count() !== 0) throw new Error('the size grid stayed open')
    // right to left, as the paragraph: the first column is the rightmost
    const lefts = await page.evaluate(() => [...[...document.querySelectorAll('[data-fast-doc-view-text-root] table')].filter((t) => t.offsetParent !== null).at(-1).rows[0].cells].map((c) => Math.round(c.getBoundingClientRect().left)))
    if (!(lefts[0] > lefts[1] && lefts[1] > lefts[2])) throw new Error(`the table is not right to left: cells at ${lefts}`)
    // typing with Tab from cell to cell, no pause: every key in its own cell
    await page.keyboard.type('אחד', { delay: 15 })
    await page.keyboard.press('Tab')
    await page.keyboard.type('שתיים', { delay: 15 })
    await page.keyboard.press('Tab')
    await page.keyboard.type('שלוש', { delay: 15 })
    await page.keyboard.press('Tab')
    await page.keyboard.type('ארבע', { delay: 15 })
    await tableIs([['אחד', 'שתיים', 'שלוש'], ['ארבע', '', '']], `${view}: typed over cells with Tab`)
    await editorIdle('the cells typed')
    // keys in a cell at rest are drawn by the page (none through the model)
    await settle()
    const modelBefore = (await fdv()).editorKeysViaModel
    await takePerf()
    await page.keyboard.type('abcd', { delay: 15 })      // Latin: Playwright presses no key for Hebrew letters (no sample)
    await settle()
    await tableIs([['אחד', 'שתיים', 'שלוש'], ['ארבעabcd', '', '']], `${view}: typing in a cell at rest`)
    const keys = (await takePerf()).filter((p) => p.key.length === 1).map((p) => p.ms)
    result(`table.${view}.keydown-to-paint.char.median.ms`, fmt(median(keys)))
    if ((await fdv()).editorKeysViaModel !== modelBefore) throw new Error(`keys in a cell went through the model: ${JSON.stringify((await fdv()).editorKeysViaModelReasons)}`)
    // Shift+Tab: the cell before selected whole; a key replaces it
    await page.keyboard.press('Shift+Tab')
    await caretIn(0, 2, 'שלוש', `${view}: Shift+Tab selects the cell before`)
    await page.keyboard.type('ג')
    await tableIs([['אחד', 'שתיים', 'ג'], ['ארבעabcd', '', '']], `${view}: a key over the selected cell`)
    // Enter in a cell: a paragraph of that cell; Backspace joins it back, and at the cell's start does nothing
    await page.keyboard.press('Enter')
    await page.keyboard.type('ד')
    await tableIs([['אחד', 'שתיים', 'ג|ד'], ['ארבעabcd', '', '']], `${view}: Enter in a cell`)
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await tableIs([['אחד', 'שתיים', 'ג'], ['ארבעabcd', '', '']], `${view}: Backspace joins the cell's paragraphs`)
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    await settle()
    await tableIs([['אחד', 'שתיים', ''], ['ארבעabcd', '', '']], `${view}: Backspace at a cell's start keeps the cells apart`)
    // Tab in the last cell: a new row, the caret in its first cell
    await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab')
    await caretIn(1, 2, '', `${view}: the last cell`)
    const t1 = Date.now()
    await page.keyboard.press('Tab')
    await tableIs([['אחד', 'שתיים', ''], ['ארבעabcd', '', ''], ['', '', '']], `${view}: Tab in the last cell adds a row`)
    result(`table.${view}.new-row-to-drawn.ms`, Date.now() - t1)
    await caretIn(2, 0, '', `${view}: the caret in the new row`)
    await page.keyboard.type('חדש', { delay: 15 })
    await settle()
    const filled = [['אחד', 'שתיים', ''], ['ארבעabcd', '', ''], ['חדש', '', '']]
    await tableIs(filled, `${view}: typed in the new row`)
    await rowsAndColumns(view, filled)
    await clickCell(1, 1, 3, 3)
    const d = await saveAndRead((x) => x.paragraphs.includes('ארבעabcd') && x.paragraphs.includes('חדש'), 'the table')
    const xml = /<w:tbl>[\s\S]*<\/w:tbl>/.exec(d.documentXml)?.[0] ?? ''
    if ((xml.match(/<w:tr[ >]/g) ?? []).length !== 3 || (xml.match(/<w:tc>/g) ?? []).length !== 9 || (xml.match(/<w:gridCol /g) ?? []).length !== 3)
      throw new Error(`saved table: ${xml.slice(0, 1500)}`)
    if (!/<w:bidiVisual\s*\/>/.test(xml)) throw new Error(`the saved table is not right to left: ${xml.slice(0, 600)}`)
    if (!/<w:style [^>]*w:type="table"[^>]*>(?:(?!<\/w:style>)[\s\S])*<w:name w:val="Table Grid"/.test(d.stylesXml)) throw new Error('styles.xml has no Table Grid style')
    await shot(`04c-table-${view}`)
    // the save keeps the page drawn and the caret in its cell (the Pages view goes on under the saved copy's id)
    await caretIn(1, 1, '', `${view}: the caret in its cell after the save`)
    if (!(await page.evaluate(() => document.activeElement?.isContentEditable))) throw new Error(`${view}: the save took the focus out of the text`)
    // undo to before the row, redo it, then the table deleted by its button: one undo step each
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await tableIs(filled.slice(0, 2), `${view}: undo takes the typing and the row back`)
    await page.keyboard.press('Control+y')
    await tableIs([...filled.slice(0, 2), ['', '', '']], `${view}: redo adds the row`)
    await editorIdle('the redo done')
    await page.locator('[data-fast-doc-view-text-root] td:visible').last().click()
    await page.locator('[data-test="ribbon-delete-table"]:not([disabled])').click({ timeout: 10_000 })
    await waitFor(`${view}: the table gone`, async () => (await drawnTable()) === null, 15_000)
    await editorIdle('the delete done')
    await page.keyboard.press('Control+z')
    await waitFor(`${view}: undo brings the table back`, async () => (await drawnTable())?.length === 3, 15_000)
    await editorIdle('the undo done')
    await page.keyboard.press('Control+y')
    await waitFor(`${view}: redo deletes it`, async () => (await drawnTable()) === null, 15_000)
    await editorIdle('the redo done')
    // as it was: the empty paragraph the table took the place beside joined back
    for (let i = 0; i < 4 && (await fdv()).blockCount > blocksBefore; i++) { await caretToEnd(); await page.keyboard.press('Backspace'); await settle(); await editorIdle('the empty paragraph taken back') }
    const after = await pageParagraphs(page)
    if ((await fdv()).blockCount !== blocksBefore || JSON.stringify(after.slice(-3)) !== JSON.stringify(before.slice(-3)))
      throw new Error(`${view}: not as before: ${blocksBefore} -> ${(await fdv()).blockCount} blocks, ${JSON.stringify(after.slice(-4))}, was ${JSON.stringify(before.slice(-4))}`)
    return `${view}: key in a cell ${fmt(median(keys))} ms`
  }

  /** A table left in the document by a check that failed midway: taken out, so the next checks meet the document they know. */
  async function removeTableLeft() {
    if ((await drawnTable()) === null) return
    await page.locator('[data-fast-doc-view-text-root] td:visible').last().click()
    await ribbonTab('insert')
    await page.locator('[data-test="ribbon-delete-table"]:not([disabled])').click({ timeout: 10_000 })
    await editorIdle('the table left taken out')
  }

  /** Pages: a table over two pages - Tab and Shift+Tab over the cut select the cell on the page that shows it. */
  async function tableOverPages() {
    await caretToEnd()
    await settle()
    const blocksBefore = (await fdv()).blockCount
    await page.keyboard.press('Enter')
    await settle()
    await insertTableByRibbon(1, 1)
    await tableIs([['']], 'pages: a table of one cell')
    const copies = () => page.evaluate(() => new Set([...document.querySelectorAll('.paged-block[data-block]')].filter((b) => b.querySelector('table:not(.paged-repeated-header)')).map((b) => b.closest('.paged-page'))).size)
    let rows = 1
    for (; rows < 70 && (rows % 5 !== 0 || (await copies()) < 2); rows++) {
      await page.keyboard.type('a')
      await page.keyboard.press('Tab')
      await waitFor(`row ${rows + 1}`, async () => (await drawnTable())?.length === rows + 1, 15_000)
    }
    if ((await copies()) < 2) throw new Error(`the table is on one page with ${rows} rows`)
    await page.keyboard.type('a')
    await editorIdle('the rows typed')
    await settle()
    // the selected cell: its row, and whether the page shows it, inside the window
    const at = () => page.evaluate(() => {
      const node = getSelection().focusNode, cell = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('td')
      const body = cell?.closest('.paged-page-body')?.getBoundingClientRect(), r = cell?.querySelector('p')?.getBoundingClientRect()
      const view = document.querySelector('.paged-view-sc, .paged-row')?.closest('.windowed-scroller-viewport')?.getBoundingClientRect()
      return cell && body && r ? { row: cell.parentElement.rowIndex, selected: getSelection().toString(), shown: r.height > 0 && r.top >= body.top - 2 && r.bottom <= body.bottom + 2 && r.left >= body.left - 2 && r.right <= body.right + 2 && r.bottom > view.top && r.top < view.bottom } : null
    })
    const steps = Math.min(rows - 1, 12)
    for (const [key, step] of [['Shift+Tab', -1], ['Tab', 1]]) {
      const from = (await at())?.row
      for (let i = 1; i <= steps; i++) {
        await page.keyboard.press(key)
        await waitFor(`${key} ${i}`, async () => { const now = await at(); return now && now.row === from + step * i && now.shown && now.selected.trim() === 'a' }, 10_000)
          .catch(async (e) => { throw new Error(`pages: ${e.message} over a page cut (${rows} rows, from row ${from}): ${JSON.stringify(await at())}`) })
      }
    }
    await page.locator('[data-test="ribbon-delete-table"]:not([disabled])').click({ timeout: 10_000 })
    await waitFor('the long table gone', async () => (await drawnTable()) === null, 15_000)
    await editorIdle('the long table deleted')
    for (let i = 0; i < 4 && (await fdv()).blockCount > blocksBefore; i++) { await caretToEnd(); await page.keyboard.press('Backspace'); await settle(); await editorIdle('the empty paragraph taken back') }
    if ((await fdv()).blockCount !== blocksBefore) throw new Error(`pages: ${blocksBefore} -> ${(await fdv()).blockCount} blocks after the long table`)
    return `a table of ${rows} rows over two pages`
  }

  await check('notebook: Insert > Table (size grid, typing, Tab / Shift+Tab, rows and columns in and out, cells merged and split, delete), page and docx, both views', async () => {
    await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = true })
    try {
      const told = [await tableRoundTrip('continuous')]
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
      await waitFor('pages drawn', () => page.evaluate(() => document.querySelectorAll('.paged-block[data-block][data-fast-doc-view-text-root]').length > 0), 30_000)
      told.push(await tableRoundTrip('pages'))
      told.push(await tableOverPages())
      return told.join('; ')
    } finally {
      await removeTableLeft().catch((e) => log(`a table was left in the document: ${e.message}`))
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
      await ribbonTab('home').catch(() => {})
      await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = false })
      await waitFor('the continuous view', async () => !(await page.evaluate(() => !!document.querySelector('.paged-block[data-block]'))), 15_000)
    }
  })

  await check('notebook: spelling', async () => {
    let ms
    try {
      const t0 = Date.now()
      await call('spellCheck', { language: 'he', texts: ['בדיקה ראשונה', 'שורה שנייה', 'מלהשגויהבכוונה'] })
      ms = Date.now() - t0
    } catch (e) {
      if (/no spell checking dictionary/i.test(e.message)) { noDictionary = true; log('spelling: this runner has no Windows Hebrew spelling dictionary - not checked'); console.log('RESULT spelling not-checked'); return { notChecked: 'no Windows Hebrew spelling dictionary on the runner' } }
      throw e
    }
    const texts = Array.from({ length: 50 }, (_, i) => `שורה מספר ${i} עם כמה מילים לבדיקת האיות`)
    const t1 = Date.now()
    await call('spellCheck', { language: 'he', texts })
    const fifty = Date.now() - t1
    result('spellCheck.3texts.ms', ms); result('spellCheck.50paragraphs.ms', fifty)
    await caretToEnd()
    await page.keyboard.press('Enter')
    await page.keyboard.type('מלהשגויהבכוונה ', { delay: 15 })
    const underlined = await waitFor('an underline', () => page.evaluate(() => (CSS.highlights?.get('fast-doc-view-spelling')?.size ?? 0) > 0), 8_000).then(() => true, () => false)
    if (!underlined) throw new Error(`no misspelling underlined (service answered in ${ms} ms)`)
    return `${ms} ms for 3 texts, ${fifty} ms for 50 paragraphs, underline drawn`
  })

  await check('notebook: pipe round trip (ping)', async () => {
    const times = []
    for (let i = 0; i < 30; i++) times.push(await page.evaluate(async () => { const t = performance.now(); await window.__khTest.serviceCall('ping', {}); return performance.now() - t }))
    result('pipe.ping.median.ms', fmt(median(times))); result('pipe.ping.max.ms', fmt(max(times)))
    return `median ${fmt(median(times))} ms, max ${fmt(max(times))} ms (n=30)`
  })

  await check('notebook: editing in the Pages view', async () => {
    await takePerf()
    if (process.env.NB_NO_MARK_STOP === '1') { await page.evaluate(() => { window.__fdvNoMarkStop = true }); log('diagnostics: caret normalization after a note mark is off') }
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
    await waitFor('pages drawn', () => page.evaluate(() => document.querySelectorAll('.paged-block[data-block] [data-fast-doc-view-text-root], .paged-block[data-block][data-fast-doc-view-text-root]').length > 0), 30_000)
    await shot('05-pages')
    // the last body paragraph (the endnotes drawn after the text are not text to click into)
    await page.locator('.paged-block[data-block][data-fast-doc-view-text-root]:visible').last().click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type('בעמודים', { delay: 15 })
    await settle()
    if (!(await pageParagraphs(page)).some((p) => p.endsWith('בעמודים'))) throw new Error(`page: ${JSON.stringify(await pageParagraphs(page))}`)
    // Enter -> the new block on a page, timed inside the page: from the keydown to the frame after the pages show it
    await page.evaluate(() => {
      const highest = () => Math.max(...[...document.querySelectorAll('.paged-block[data-block]')].map((x) => Number(x.dataset.block)))
      const before = highest()
      window.__nbRelayout = new Promise((resolve) => {
        window.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter') return
          const t0 = performance.now()
          const seen = () => requestAnimationFrame(() => resolve(performance.now() - t0))
          if (highest() > before) { seen(); return }
          const observer = new MutationObserver(() => { if (highest() > before) { observer.disconnect(); seen() } })
          observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-block'] })
          setTimeout(() => { observer.disconnect(); resolve(NaN) }, 10_000)
        }, { capture: true, once: true })
      })
    })
    await page.keyboard.press('Enter')
    const relayout = await page.evaluate(() => window.__nbRelayout)
    if (!Number.isFinite(relayout)) throw new Error('no new block on the pages within 10 s of Enter')
    const viaModelBefore = (await fdv()).editorKeysViaModel
    const reasonsBefore = (await fdv()).editorKeysViaModelReasons ?? {}
    const perfBeforeLine = await takePerf()
    await page.keyboard.type('שורה בעמודים', { delay: 15 })
    await settle()
    // keys typed while the pages lay the new paragraph out go through the model, one service edit each: waited for, not lost
    await waitFor('the typed line on the pages', async () => (await pageParagraphs(page)).includes('שורה בעמודים'), 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: the keys after Enter did not all reach the page within 15 s: ${JSON.stringify((await pageParagraphs(page)).slice(-3))}`) })
    const lineKeys = (await takePerf()).filter((p) => p.key.length === 1).map((p) => p.ms)
    const viaModel = (await fdv()).editorKeysViaModel - viaModelBefore
    result('pages.afterEnter.keydown-to-paint.median.ms', fmt(median(lineKeys))); result('pages.afterEnter.keydown-to-paint.max.ms', fmt(max(lineKeys)))
    result('pages.afterEnter.keysViaModel', viaModel)
    const reasonsAfter = (await fdv()).editorKeysViaModelReasons ?? {}
    const reasons = Object.fromEntries(Object.entries(reasonsAfter).map(([k, v]) => [k, v - (reasonsBefore[k] ?? 0)]).filter(([, v]) => v > 0))
    log(`pages after Enter: keys via the model, by reason: ${JSON.stringify(reasons)}`)
    // every key typed while the pages lay the new paragraph out is typed in the page (the replaced page stays drawn until
    // its replacement is filled, VS Code viewLayer.ts _finishRenderingInvalidLines): none through the model
    if (viaModel !== 0) throw new Error(`${viaModel} key(s) after Enter went through the model: ${JSON.stringify(reasons)}`)
    const perf = [...perfBeforeLine, ...lineKeys.map((ms) => ({ key: 'x', ms }))]
    const keys = perf.filter((p) => p.key.length === 1).map((p) => p.ms)
    result('pages.keydown-to-paint.char.median.ms', fmt(median(keys))); result('pages.enter-relayout.ms', fmt(relayout))
    const shown = await pageParagraphs(page)
    if (!shown.includes('שורה בעמודים')) {
      const caret = await page.evaluate(() => {
        const n = getSelection()?.anchorNode; const el = n && (n.nodeType === 1 ? n : n.parentElement)
        const b = el?.closest('.paged-block[data-block]')
        return b ? { block: b.dataset.block, text: b.textContent, offset: getSelection().anchorOffset, html: b.innerHTML.slice(0, 1500) } : null
      })
      throw new Error(`page: ${JSON.stringify(shown)}; caret ${JSON.stringify(caret)}`)
    }
    // Show ¶ on the pages: the spaces of the page's text drawn over the page
    const pageMarks = () => page.evaluate(() => [...document.querySelectorAll('.paged-page')].reduce((n, p) => n + (decodeURIComponent(getComputedStyle(p, '::after').maskImage).match(/h0/g) ?? []).length, 0))
    await page.keyboard.press('Control+Shift+Digit8')
    await waitFor('the spaces drawn on the pages', async () => (await pageMarks()) > 0, 10_000)
    await page.keyboard.press('Control+Shift+Digit8')
    await waitFor('the pages\' space marks gone', async () => (await pageMarks()) === 0, 10_000)
    // a Pages relayout of the row while a key is still in flight, then the next key: both land in order, the caret after them
    const caretNow = () => page.evaluate(() => {
      const sel = getSelection(); const n = sel?.anchorNode; const el = n && (n.nodeType === 1 ? n : n.parentElement)
      const b = el?.closest('.paged-block[data-block]')
      if (!b) return null
      const r = document.createRange(); r.selectNodeContents(b); r.setEnd(sel.anchorNode, sel.anchorOffset)
      return { block: Number(b.dataset.block), offset: r.toString().length, text: b.textContent }
    })
    const lineCaret = await caretNow()
    // (the row's text may carry a note mark drawn after it, e.g. "1")
    if (!lineCaret || !lineCaret.text.startsWith('שורה בעמודים') || lineCaret.offset !== 'שורה בעמודים'.length) throw new Error(`the caret is not at the end of the typed line: ${JSON.stringify(lineCaret)}`)
    await page.keyboard.type('ס')                                     // in flight ...
    await page.evaluate((b) => window.__fastDocViewTest.refetchRange(b, b), lineCaret.block)   // ... while the row is laid out again
    await page.keyboard.type('ע')                                     // the next key
    await waitFor('both keys around the relayout, in order', async () => (await pageParagraphs(page)).includes('שורה בעמודיםסע'), 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await pageParagraphs(page)).slice(-3))}`) })
    await settle()
    const caretAfter = await caretNow()
    if (!caretAfter || caretAfter.block !== lineCaret.block || caretAfter.offset !== 'שורה בעמודיםסע'.length)
      throw new Error(`the caret after the relayout and the next key: ${JSON.stringify(caretAfter)}, want block ${lineCaret.block} offset ${'שורה בעמודיםסע'.length}`)
    await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace')
    await waitFor('the two keys taken back', async () => (await pageParagraphs(page)).includes('שורה בעמודים'), 15_000)
    // Ctrl+Z, then a key at once: the key lands after the undone text, never on the row as it was drawn before the undo
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('the continuous view', async () => !(await page.evaluate(() => !!document.querySelector('.paged-block[data-block]'))), 15_000)
    await caretToEnd()
    await page.keyboard.type('צק', { delay: 15 })
    const typedRow = await waitFor('typed before the undo', async () => (await pageParagraphs(page)).find((p) => p.endsWith('צק')), 15_000)
    const rowBefore = typedRow.slice(0, -2)
    await settle()
    await page.keyboard.press('Control+z')
    await page.keyboard.type('ר')
    await waitFor('the key after the undo', async () => (await pageParagraphs(page)).includes(rowBefore + 'ר'), 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: want ${JSON.stringify(rowBefore + 'ר')}; rows ${JSON.stringify((await pageParagraphs(page)).slice(-4))}`) })
    await settle()
    if ((await pageParagraphs(page)).some((p) => p.includes('צק'))) throw new Error('Ctrl+Z then a key: the undone typing is back')
    await page.keyboard.press('Backspace')
    await waitFor('the key taken back', async () => (await pageParagraphs(page)).includes(rowBefore) && !(await pageParagraphs(page)).includes(rowBefore + 'ר'), 15_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
    await saveAndRead((d) => d.paragraphs.some((p) => p.endsWith('בעמודים')) && d.paragraphs.includes('שורה בעמודים'), 'Pages-view typing')
    // fast scrolling while the pages lay an Enter out: no page left hidden (a replaced page's swap) or stuck loading
    {
      const pagesBox = await page.evaluate(() => { const r = document.querySelector('.paged-page')?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 200) } : null })
      if (pagesBox) await page.mouse.move(pagesBox.x, pagesBox.y)
      await page.keyboard.press('Enter')
      for (let i = 0; i < 12; i++) await page.mouse.wheel(0, i % 4 < 2 ? 1500 : -1500)
      await page.keyboard.press('Backspace')
      const pageState = () => page.evaluate(() => {
        const shown = [...document.querySelectorAll('.paged-page')].filter((p) => { const r = p.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 0 })
        return { shown: shown.length, hidden: shown.filter((p) => p.style.visibility === 'hidden').length, loading: shown.filter((p) => p.classList.contains('paged-page-loading')).length,
          retiring: document.querySelectorAll('.paged-page[data-retiring]').length }
      })
      await waitFor('every visible page drawn after fast scrolling during a relayout', async () => { const st = await pageState(); return st.shown > 0 && st.hidden === 0 && st.loading === 0 && st.retiring === 0 }, 15_000)
        .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await pageState())}`) })
      log(`pages after fast scrolling during a relayout: ${JSON.stringify(await pageState())}`)
    }
    await shot('06-pages-typed')
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    return `key ${fmt(median(keys))} ms median, Enter relayout ${fmt(relayout)} ms`
  })

  await check('notebook: Pages view - a drag from the text into the endnotes selects up to the text\'s end (Word), and a key replaces it', async () => {
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
    const lastNow = async () => (await pageParagraphs(page)).filter((p) => p.trim()).at(-1)
    // the document's own count, not the drawn blocks' (the last page may not be drawn)
    const blockCount = async () => (await fdv()).blockCount
    let original = null, blocksBefore = -1
    /** The test's own edits undone, a step at a time: its paragraph's Enter is the first of them, so never a step past it. */
    const undoOwnEdits = async () => {
      for (let undo = 0; undo < 12 && (await blockCount()) > blocksBefore; undo++) {
        const state = async () => `${await blockCount()} ${await lastNow()}`
        const was = await state()
        await page.keyboard.press('Control+z')
        await waitFor('an undo step drawn', async () => (await state()) !== was, 10_000)
        await settle()      // the text can change on the page before the count does
      }
      await waitFor('the document as before the check', async () => (await blockCount()) === blocksBefore && (await lastNow()) === original, 10_000)
    }
    try {
      await waitFor('the endnotes drawn after the text', () => page.evaluate(() => !!document.querySelector('.paged-block[data-block] > .paged-endnote')), 30_000)
      await page.locator('.paged-block[data-block][data-fast-doc-view-text-root]:visible').last().click()
      await page.keyboard.press('Control+End')
      await settle()
      original = await lastNow()
      blocksBefore = await blockCount()
      // a paragraph of the test's own (an Enter ends the typing step before it)
      await page.keyboard.press('Enter')
      await waitFor('the new paragraph', async () => (await blockCount()) > blocksBefore, 10_000)
      await settle()
      await page.keyboard.type('קטע גרירה', { delay: 15 })
      await settle()
      const before = (await pageParagraphs(page)).filter((p) => p.trim()).at(-1)
      if (before !== 'קטע גרירה') throw new Error(`the typed word: last paragraph ${JSON.stringify(before)}`)
      // the word's paragraph scrolled near the view's top through the Pages view's own scroller (scrollIntoView does not move
      // it); the endnotes follow right after it
      await page.evaluate(() => {
        const root = [...document.querySelectorAll('.paged-block[data-block][data-fast-doc-view-text-root]')].filter((r) => (r.textContent ?? '').includes('גרירה')).at(-1)
        const scroller = root?.closest('.paged-view-scroll')
        if (root && scroller) scroller.scrollTop += root.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 120
      })
      await settle()
      // from inside the word (after its first letter) to the endnote's middle, with the mouse
      const points = await page.evaluate(() => {
        // the word's second letter in a shown copy (the typed text may be split over several text nodes; a block cut by a
        // page edge has a copy per page; hidden columns are not shown)
        let letter = null
        const seen = []
        for (const root of document.querySelectorAll('.paged-block[data-block][data-fast-doc-view-text-root]')) {
          const text = root.textContent ?? ''
          const word = text.lastIndexOf('גרירה')
          if (word < 0) continue
          let skip = word + 1
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
          for (let node; (node = walker.nextNode());) {
            if (skip >= node.data.length) { skip -= node.data.length; continue }
            const range = document.createRange()
            range.setStart(node, skip); range.setEnd(node, skip + 1)
            const box = range.getBoundingClientRect()
            seen.push({ top: Math.round(box.top), left: Math.round(box.left), width: Math.round(box.width) })
            if (box.width > 0 && box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth) letter = box
            break
          }
        }
        if (!letter) return { missing: { seen, innerHeight } }
        const note = [...document.querySelectorAll('.paged-block[data-block] > .paged-endnote')].map((n) => n.getBoundingClientRect()).find((r) => r.top > letter.top && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth)
        if (!note) return { missing: { seen, innerHeight, endnotes: [...document.querySelectorAll('.paged-block[data-block] > .paged-endnote')].map((n) => Math.round(n.getBoundingClientRect().top)) } }
        return { from: { x: letter.left + letter.width / 2, y: letter.top + letter.height / 2 }, to: { x: note.left + note.width / 2, y: note.top + Math.min(note.height / 2, 8) } }
      })
      if (points.missing) throw new Error(`the typed word or the endnote after it is not shown on the pages: ${JSON.stringify(points.missing)}`)
      const hit = await page.evaluate((p) => {
        const at = (x, y) => { const e = document.elementFromPoint(x, y); return e ? `${e.tagName}.${e.className}[${e.closest('[data-block]')?.dataset.block ?? '-'}]` : null }
        return { from: at(p.from.x, p.from.y), to: at(p.to.x, p.to.y), onEndnote: !!document.elementFromPoint(p.to.x, p.to.y)?.closest('.paged-endnote') }
      }, points)
      if (!hit.onEndnote) throw new Error(`the drag would not end on an endnote: ${JSON.stringify({ points, hit })}`)
      await page.mouse.move(points.from.x, points.from.y)
      await page.mouse.down()
      await page.mouse.move(points.to.x, points.to.y, { steps: 8 })
      await page.mouse.up()
      const dragged = await page.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))      // the selection is set a frame after the button is up
        const selection = getSelection()
        const where = (node) => { const element = node?.nodeType === 1 ? node : node?.parentElement; return element ? `${element.tagName}.${element.className}[${element.closest('[data-block]')?.dataset.block ?? '-'}]` : null }
        return { text: selection?.toString().slice(0, 40), collapsed: selection?.isCollapsed, anchor: where(selection?.anchorNode), focus: where(selection?.focusNode), active: document.activeElement?.className }
      })
      await page.keyboard.type('ש', { delay: 15 })
      // the selection ran from inside the word (after its first or second letter, as the click fell) to the text's end
      await waitFor('the key replaced the selection up to the text\'s end', async () => {
        const last = (await pageParagraphs(page)).filter((p) => p.trim()).at(-1)
        return last === before.slice(0, -4) + 'ש' || last === before.slice(0, -3) + 'ש'
      }, 15_000).catch(async (e) => { throw new Error(`${e.message}: before ${JSON.stringify(before)}, now ${JSON.stringify((await pageParagraphs(page)).slice(-2))}; the drag ${JSON.stringify(points)} over ${JSON.stringify(hit)} selected ${JSON.stringify(dragged)}`) })
      if ((await pageParagraphs(page)).some((p) => p.includes('הערת סיום'))) throw new Error('endnote text drawn as a body paragraph')
      await waitFor('the endnotes still there after the key', () => page.evaluate(() => !!document.querySelector('.paged-block[data-block] > .paged-endnote')), 10_000)
      await undoOwnEdits()
      return `last paragraph ${JSON.stringify(before.slice(-12))} -> replaced to the end`
    } catch (error) {
      // the checks after this one read the document: its edits taken back here too
      if (blocksBefore >= 0) await undoOwnEdits().catch((e) => log(`drag check clean-up: ${e.message}`))
      throw error
    } finally {
      // the continuous view back whatever happened: the checks after this one start there
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    }
  })

  await check('notebook: Ctrl+Backspace over punctuation (VS Code word deletes)', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await page.keyboard.type('אבג, דהו.', { delay: 15 })
    await settle()
    // the browser may draw a trailing space as a non-breaking one: compared as the text's space
    const last = async () => (await pageParagraphs(page)).map((p) => p.replace(/\u00a0/g, ' ')).filter((p) => p.trim()).at(-1)
    await page.keyboard.press('Control+Backspace')
    await waitFor('the dot alone deleted', async () => (await last()) === 'אבג, דהו', 10_000)
      .catch(async (e) => { throw new Error(`${e.message}: last paragraph ${JSON.stringify(await last())}`) })
    await page.keyboard.press('Control+Backspace')
    await waitFor('the word deleted, the comma kept', async () => (await last()) === 'אבג, ', 10_000)
      .catch(async (e) => { throw new Error(`${e.message}: last paragraph ${JSON.stringify(await last())}`) })
    await page.keyboard.press('Control+Backspace')
    await waitFor('the comma and the space deleted, the word kept', async () => (await last()) === 'אבג', 10_000)
      .catch(async (e) => { throw new Error(`${e.message}: last paragraph ${JSON.stringify(await last())}`) })
    await saveAndRead((d) => d.paragraphs.includes('אבג') && !d.paragraphs.some((p) => p.startsWith('אבג,')), 'word deletes')
    return 'dot, word, then comma with its space: each its own word'
  })

  await check('notebook: a click right after a queued edit, then a key, types where the click put the caret', async () => {
    await caretToEnd()
    const nonEmpty = async () => (await pageParagraphs(page)).filter((x) => x !== '')
    const before = await nonEmpty()
    // a paste goes through the model (queued) and is held back (a test gate on the editor's edits), so the click and the
    // key surely come while it waits; then it is let go
    await page.evaluate(() => {
      window.__fdvEditGate = new Promise((resolve) => { window.__fdvReleaseEdits = resolve })
      const host = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
      const dt = new DataTransfer(); dt.setData('text/plain', 'קליק')
      host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: dt, bubbles: true, cancelable: true }))
    })
    let pendingAtClick
    try {
      await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
      pendingAtClick = (await fdv())?.editorPendingInputs
      await page.keyboard.type('צ')
    } finally {
      await page.evaluate(() => { window.__fdvEditGate = undefined; window.__fdvReleaseEdits?.() })
    }
    if (!(pendingAtClick > 0)) throw new Error(`the paste was not pending at the click (pending inputs ${pendingAtClick}): the race was not raced`)
    await waitFor('the key at the click, the paste at the end', async () => {
      const p = await nonEmpty()
      // the paste lands in the last paragraph, or in the empty one the document ends with (then one more is not empty)
      const intoEmpty = p.at(-1) === 'קליק'
      return p.length === before.length + (intoEmpty ? 1 : 0) && p[0].includes('צ') && p[0].replace('צ', '') === before[0]
        && (intoEmpty || p.at(-1) === before.at(-1) + 'קליק')
    }, 15_000).catch(async (e) => { throw new Error(`${e.message}: page ${JSON.stringify(await nonEmpty())} before ${JSON.stringify(before)}`) })
    return `pending inputs at the click: ${pendingAtClick}; exactly the paragraphs expected; the key went to the clicked paragraph`
  })

  await check('notebook: the find bar closed right after a queued edit, then a key, types at the caret', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await page.keyboard.type('יעד ענבלים כאן', { delay: 15 })
    await page.keyboard.press('Enter')
    await page.keyboard.type('סוף', { delay: 15 })
    await settle()
    const nonEmpty = async () => (await pageParagraphs(page)).map((p) => p.replace(/\u00a0/g, ' ')).filter((x) => x.trim())
    // the find first (a search waits for the queued edits, so it is run before the paste is held back)
    await page.keyboard.press('Control+f')
    const input = page.locator(FIND_INPUT).first()
    await input.waitFor({ timeout: 5_000 })
    await input.fill('ענבלים')
    await waitFor('1 match', async () => { const st = (await fdv()).search; return st.resultsQuery === 'ענבלים' && !st.isSearching && st.matchCount === 1 }, 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await fdv()).search)}`) })
    await page.keyboard.press('Escape')
    await caretToEnd()
    let pendingAtKey
    try {
      // a paste at the end (the text has the focus) goes through the model (queued) and is held back; meanwhile the find
      // bar comes back and steps to its match (a user command), Escape gives the text the focus, and a key is typed
      await page.evaluate(() => {
        window.__fdvEditGate = new Promise((resolve) => { window.__fdvReleaseEdits = resolve })
        const host = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
        const dt = new DataTransfer(); dt.setData('text/plain', 'מוצמד')
        host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: dt, bubbles: true, cancelable: true }))
      })
      await page.keyboard.press('Control+f')
      await input.waitFor({ timeout: 5_000 })
      // the step is the find box's own Enter: the box must hold the focus (else the Enter would be the text's)
      await waitFor('the find box focused', () => page.evaluate(() => document.activeElement?.matches('[data-test="find-input"]')), 5_000)
        .catch(async (e) => { throw new Error(`${e.message}: focus on ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 200))}`) })
      await page.keyboard.press('Enter')
      await sleep(700)      // (not settle: the gate holds the paste, the editor is not idle)
      await page.keyboard.press('Escape')
      pendingAtKey = (await fdv())?.editorPendingInputs
      await page.keyboard.type('ש')
    } finally {
      await page.evaluate(() => { window.__fdvEditGate = undefined; window.__fdvReleaseEdits?.() })
    }
    if (!(pendingAtKey > 0)) throw new Error(`the paste was not pending at the key (pending inputs ${pendingAtKey}): the race was not raced`)
    await waitFor('the found word kept, the key after the paste at the end', async () => {
      const p = await nonEmpty()
      return p.includes('יעד ענבלים כאן') && p.some((x) => x.endsWith('מוצמדש'))
    }, 15_000).catch(async (e) => { throw new Error(`${e.message}: page ${JSON.stringify(await nonEmpty())}`) })
    return `pending inputs at the key: ${pendingAtKey}; the bar closed before the find was made: the key went to the caret`
  })

  await check('notebook: the Pages view opened while a save is out is drawn (the save gives the document a new id under it)', async () => {
    const drawn = () => page.evaluate(() => document.querySelectorAll('.paged-block[data-block]').length > 0)
    const told = []
    try {
      // (a pause below 0: the save comes that long after the view was opened, in the middle of its first reads)
      for (const pause of [0, 25, -1, -10, -20, -30, -40, -50, -60, -80, -100]) {
        await caretToEnd()
        await page.keyboard.type('x')
        const id = (await fdv()).documentId
        const t0 = Date.now()
        // (pressed in the page: a key from the script takes longer than the reads)
        await page.evaluate(async (pause) => {
          const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
          const save = () => { if (document.querySelector('.notebook-fast-doc-view').dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))) throw new Error('Ctrl+S was not taken: no save was asked for') }
          if (pause >= 0) { save(); await wait(pause) }
          window.__fastDocViewTest.setPagesView(true)
          if (pause < 0) { await wait(-pause); save() }
        }, pause)
        await waitFor(`pages drawn, opened ${pause} ms after Ctrl+S`, drawn, 15_000)
        told.push(Date.now() - t0)
        await waitFor(`the save made, ${pause} ms`, async () => (await fdv()).documentId !== id, 15_000)
        await settle()
        if (!(await drawn())) throw new Error(`the pages are gone after the save (${pause} ms)`)
        await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
        await waitFor('the continuous view', async () => !(await drawn()), 15_000)
        await caretToEnd()
        await page.keyboard.press('Backspace')
        await settle()
      }
    } finally {
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    }
    return `drawn after ${told.join(', ')} ms`
  })

  await check('notebook: find in the Pages view lands the caret on the match', async () => {
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
    try {
      await waitFor('pages drawn', () => page.evaluate(() => document.querySelectorAll('.paged-block[data-block]').length > 0), 30_000)
      // the last block is an endnote: its editor is still opening when the find takes the keys (they must not go into the note)
      await page.locator('.paged-block[data-block]:visible').last().click()
      await page.keyboard.press('Control+f')
      const input = page.locator(FIND_INPUT).first()
      await input.waitFor({ timeout: 5_000 })
      await input.fill('שנייה')
      await waitFor('1 match', async () => { const st = (await fdv()).search; return st.resultsQuery === 'שנייה' && !st.isSearching && st.matchCount === 1 }, 15_000)
        .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await fdv()).search)}`) })
      await input.press('Enter')
      await settle()
      await page.keyboard.press('Escape')
      await page.keyboard.type('ז')
      const norm = async () => (await pageParagraphs(page)).map((p) => p.replace(/\u00a0/g, ' '))
      await waitFor('the key replaced the found word on the pages', async () => (await norm()).includes('שורה ז'), 15_000)
        .catch(async (e) => { throw new Error(`${e.message}: page ${JSON.stringify(await norm())}`) })
      await saveAndRead((d) => d.paragraphs.includes('שורה ז'), 'Pages-view find landing')
    } finally {
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    }
    return 'the find selected its match on the pages; the key replaced it'
  })

  await check('notebook: a find landing is on the right offset after a tab', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await page.evaluate(() => window.__fastDocViewTest.pastePlain('טאב\tבגד צהוב'))
    await settle()
    const norm = async () => (await pageParagraphs(page)).map((p) => p.replace(/\u00a0/g, ' '))
    await waitFor('the tab paragraph drawn', async () => (await norm()).includes('טאב\tבגד צהוב'), 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: page ${JSON.stringify((await norm()).slice(-4))}`) })
    await page.keyboard.press('Control+f')
    const input = page.locator(FIND_INPUT).first()
    await input.waitFor({ timeout: 5_000 })
    await input.fill('צהוב')
    await waitFor('1 match', async () => { const st = (await fdv()).search; return st.resultsQuery === 'צהוב' && !st.isSearching && st.matchCount === 1 }, 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await fdv()).search)}`) })
    await input.press('Enter')
    await settle()
    await page.keyboard.press('Escape')
    const selected = await page.evaluate(() => getSelection()?.toString() ?? null)
    if (selected !== 'צהוב') throw new Error(`the landing selected ${JSON.stringify(selected)}, not the match (offset after the tab)`)
    await page.keyboard.type('ירוק')
    await waitFor('the key replaced exactly the match', async () => (await norm()).includes('טאב\tבגד ירוק'), 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: page ${JSON.stringify((await norm()).slice(-4))}`) })
    return `the landing is on offset ${'טאב\tבגד '.length} (after a tab); the key replaced the match`
  })

  await check('notebook: an Enter drawn while a save is out counts its row once', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await page.keyboard.type('לפני', { delay: 15 })
    await settle()
    const before = (await fdv()).blockCount
    const shownBefore = await drawnRows(page)
    const wholeBefore = (await fdv()).ownEditsCameBackWhole
    try {
      // edits held back (the test gate): the save and the Enter both wait in the queue, the Enter drawn at once
      // the Enter's change comes back whole, as after a reopen (test hook in the notebook's applyEdit): the 'all' path
      await page.evaluate(() => { window.__fdvNextDrawnEditWhole = true; window.__fdvEditGate = new Promise((resolve) => { window.__fdvReleaseEdits = resolve }) })
      await page.keyboard.press('Control+s')
      await page.keyboard.press('Enter')
      await page.keyboard.type('אחרי', { delay: 15 })
    } finally {
      await page.evaluate(() => { window.__fdvEditGate = undefined; window.__fdvReleaseEdits?.() })
    }
    // the flag stays until the Enter's own change came back (the editor can look idle while the Enter still waits behind the save)
    await waitFor('the Enter came back whole', async () => (await fdv()).ownEditsCameBackWhole > wholeBefore, 30_000)
      .catch((e) => { throw new Error(`${e.message}: the path was not raced`) })
      .finally(() => page.evaluate(() => { window.__fdvNextDrawnEditWhole = false }))
    await waitFor('the edits done', async () => (await fdv()).editorIdle === true, 30_000)
    await settle()
    const after = (await fdv()).blockCount
    const rowsAfter = await drawnRowList(page), shownAfter = new Map(rowsAfter)
    if (after !== before + 1) throw new Error(`block count ${before} -> ${after}, expected exactly ${before + 1}`)
    const wholeAfter = (await fdv()).ownEditsCameBackWhole
    if (!(wholeAfter > wholeBefore)) throw new Error(`the Enter's change did not come back whole (${wholeBefore} -> ${wholeAfter}): the path was not raced`)
    // the page draws only the rows near the viewport (the scroller takes the far ones off the top as a row comes in): each drawn row is held to its block, up to the last one
    const drawn = [...shownAfter.keys()].sort((a, b) => a - b), at = [...shownAfter].find(([, text]) => text === 'לפני')?.[0] ?? -1
    const told = JSON.stringify([...shownAfter].slice(-4))
    if (drawn.at(-1) !== after - 1 || drawn.length !== after - drawn[0]) throw new Error(`rows drawn ${drawn[0]}..${drawn.at(-1)}, ${drawn.length} of them, in ${after} blocks: ${told}`)
    if (at < 0 || shownAfter.get(at + 1) !== 'אחרי') throw new Error(`rows ${told}`)
    if (rowsAfter.length !== shownAfter.size) throw new Error(`${rowsAfter.length} rows drawn for ${shownAfter.size} blocks: ${JSON.stringify(rowsAfter.slice(-6))}`)
    // no row twice, none lost: those before the Enter stand where they stood, those after it one further
    const moved = [...shownBefore].filter(([block, text]) => { const now = block <= at ? block : block + 1; return now >= drawn[0] && shownAfter.get(now) !== text })
    if (moved.length > 0) throw new Error(`rows not where they were: ${JSON.stringify(moved)}; now ${told}`)
    await saveAndRead((d) => { const i = d.paragraphs.indexOf('לפני'); return i >= 0 && d.paragraphs[i + 1] === 'אחרי' }, 'Enter during a save')
    return `${before} -> ${after} blocks, rows ${drawn[0]}..${drawn.at(-1)} drawn; ${wholeAfter - wholeBefore} own edit(s) came back whole; the saved file has the two rows once`
  })

  await check('notebook: Ctrl+End while keys still wait in the model goes past them (no key split off)', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await settle()
    const nonEmpty = async () => (await pageParagraphs(page)).filter((x) => x !== '')
    const before = await nonEmpty()
    try {
      // a paste held in the queue (test gate): the keys after it wait in the editor's own queue, not in the file yet
      await page.evaluate(() => {
        window.__fdvEditGate = new Promise((resolve) => { window.__fdvReleaseEdits = resolve })
        const host = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
        const dt = new DataTransfer(); dt.setData('text/plain', 'קצה')
        host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: dt, bubbles: true, cancelable: true }))
      })
      await page.keyboard.type('אב')
      await page.keyboard.press('Control+End')
      await page.keyboard.type('ס')
    } finally {
      await page.evaluate(() => { window.__fdvEditGate = undefined; window.__fdvReleaseEdits?.() })
    }
    await waitFor('the keys in order, the last after Ctrl+End', async () => (await nonEmpty()).at(-1) === 'קצהאבס', 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: page ${JSON.stringify((await nonEmpty()).slice(-3))} before ${JSON.stringify(before.slice(-2))}`) })
    return 'paste, two queued keys, Ctrl+End, a key: "קצהאבס"'
  })

  await check('notebook: an arrow key while keys still wait in the model moves from the model caret', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await settle()
    const nonEmpty = async () => (await pageParagraphs(page)).filter((x) => x !== '')
    try {
      await page.evaluate(() => {
        window.__fdvEditGate = new Promise((resolve) => { window.__fdvReleaseEdits = resolve })
        const host = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
        const dt = new DataTransfer(); dt.setData('text/plain', 'חץ')
        host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: dt, bubbles: true, cancelable: true }))
      })
      await page.keyboard.type('אב')
      // right-to-left text: ArrowRight steps one letter back (before the ב)
      await page.keyboard.press('ArrowRight')
      await page.keyboard.type('ס')
    } finally {
      await page.evaluate(() => { window.__fdvEditGate = undefined; window.__fdvReleaseEdits?.() })
    }
    await waitFor('the key one letter back from the end', async () => (await nonEmpty()).at(-1) === 'חץאסב', 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: page ${JSON.stringify((await nonEmpty()).slice(-2))}`) })
    await saveAndRead((d) => d.paragraphs.includes('חץאסב'), 'the arrow-in-turn line')
    return 'paste, two queued keys, ArrowRight (RTL: back), a key: "חץאסב" (page and docx)'
  })

  await check('notebook: a queued arrow steps over a whole pointed letter (strings.ts prevCharLength)', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await settle()
    const nonEmpty = async () => (await pageParagraphs(page)).filter((x) => x !== '')
    // shin with its dot and qamats, then bet with dagesh and segol: two letters, three units each
    const pointed = 'שָׁבֶּ'
    try {
      await page.evaluate((text) => {
        window.__fdvEditGate = new Promise((resolve) => { window.__fdvReleaseEdits = resolve })
        const host = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
        const dt = new DataTransfer(); dt.setData('text/plain', text)
        host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: dt, bubbles: true, cancelable: true }))
      }, pointed)
      // right-to-left: ArrowRight steps back over the whole pointed bet
      await page.keyboard.press('ArrowRight')
      await page.keyboard.type('ס')
    } finally {
      await page.evaluate(() => { window.__fdvEditGate = undefined; window.__fdvReleaseEdits?.() })
    }
    const want = 'שָׁסבֶּ'
    await waitFor('the key between the two pointed letters', async () => (await nonEmpty()).at(-1) === want, 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: page ${JSON.stringify((await nonEmpty()).slice(-2))}`) })
    await saveAndRead((d) => d.paragraphs.includes(want), 'the pointed line')
    return 'paste of two pointed letters, ArrowRight, a key: between them (page and docx)'
  })

  // keys queued behind an edit still out (the edit gate holds it): each runs in turn from the model's caret
  const gatedPaste = async (text, keys) => {
    try {
      await page.evaluate((t) => {
        window.__fdvEditGate = new Promise((resolve) => { window.__fdvReleaseEdits = resolve })
        const host = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
        const dt = new DataTransfer(); dt.setData('text/plain', t)
        host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: dt, bubbles: true, cancelable: true }))
      }, text)
      await keys()
    } finally {
      await page.evaluate(() => { window.__fdvEditGate = undefined; window.__fdvReleaseEdits?.() })
    }
  }
  const rowsNow = async () => (await pageParagraphs(page)).filter((x) => x !== '')

  await check('notebook: word moves (Ctrl+Left / Ctrl+Right, VS Code WordOperations), queued and at once', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await settle()
    // queued: right-to-left, so Ctrl+Right goes back to the start of the last word
    await gatedPaste('אחת שתיים שלוש', async () => {
      await page.keyboard.press('Control+ArrowRight')
      await page.keyboard.type('ק')
    })
    await waitFor('the key at the last word\'s start', async () => (await rowsNow()).at(-1) === 'אחת שתיים קשלוש', 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await rowsNow()).slice(-2))}`) })
    await settle()
    // at once (nothing queued): End, two words back, a key
    await page.keyboard.press('End')
    await page.keyboard.press('Control+ArrowRight')
    await page.keyboard.press('Control+ArrowRight')
    await page.keyboard.type('ז')
    await waitFor('the key two words back', async () => (await rowsNow()).at(-1) === 'אחת זשתיים קשלוש', 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await rowsNow()).slice(-2))}`) })
    await settle()
    // Ctrl+Left (forward in right-to-left text) to the end of the next word, a key
    await page.keyboard.press('Home')
    await page.keyboard.press('Control+ArrowLeft')
    await page.keyboard.type('ע')
    await waitFor('the key at the first word\'s end', async () => (await rowsNow()).at(-1) === 'אחתע זשתיים קשלוש', 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await rowsNow()).slice(-2))}`) })
    await saveAndRead((d) => d.paragraphs.includes('אחתע זשתיים קשלוש'), 'word moves')
    return 'queued Ctrl+Right and at-once Ctrl+Right x2, Ctrl+Left: "אחתע זשתיים קשלוש" (page and docx)'
  })

  await check('notebook: queued Home / End, Up / Down, PageUp / PageDown move from the model caret', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    await page.keyboard.type('עליון')
    await page.keyboard.press('Enter')
    await settle()
    // Home / End queued
    await gatedPaste('ראשון', async () => { await page.keyboard.press('Home'); await page.keyboard.type('ט') })
    await waitFor('queued Home', async () => (await rowsNow()).at(-1) === 'טראשון', 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await rowsNow()).slice(-2))}`) })
    await settle()
    await page.keyboard.press('Home')
    await gatedPaste('ג', async () => { await page.keyboard.press('End'); await page.keyboard.type('ד') })
    await waitFor('queued End', async () => (await rowsNow()).at(-1) === 'גטראשוןד', 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await rowsNow()).slice(-2))}`) })
    await settle()
    // Up queued: the key goes into the row above; Down queued back: the key into the last row
    await gatedPaste('ה', async () => { await page.keyboard.press('ArrowUp'); await page.keyboard.type('ו') })
    await waitFor('queued Up', async () => { const r = await rowsNow(); return r.at(-1) === 'גטראשוןדה' && r.at(-2).includes('ו') && r.at(-2).length === 'עליון'.length + 1 }, 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await rowsNow()).slice(-2))}`) })
    await settle()
    await gatedPaste('י', async () => { await page.keyboard.press('ArrowDown'); await page.keyboard.type('ל') })
    await waitFor('queued Down', async () => { const r = await rowsNow(); return r.at(-2).includes('וי') && r.at(-1).includes('ל') && r.at(-1).length === 'גטראשוןדה'.length + 1 }, 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await rowsNow()).slice(-2))}`) })
    await settle()
    // PageUp queued: the key lands in a row above the paste's; PageDown queued: in a row below it
    const all = async () => pageParagraphs(page)
    const before = await all()
    const count = (rows, letter) => rows.join('').split(letter).length - 1
    await gatedPaste('מ', async () => { await page.keyboard.press('PageUp'); await page.keyboard.type('נ') })
    await waitFor('queued PageUp', async () => { const r = await all(); return count(r, 'נ') === count(before, 'נ') + 1 && count(r, 'מ') === count(before, 'מ') + 1 }, 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await all()).slice(-6))}`) })
    await settle()
    const afterUp = await all()
    const pastedUp = afterUp.length - 1 - [...afterUp].reverse().findIndex((x) => x.includes('מ'))
    const newN = afterUp.findIndex((x, i) => x.split('נ').length - 1 > (before[i] ?? '').split('נ').length - 1)
    if (!(newN >= 0 && newN < pastedUp)) throw new Error(`queued PageUp: the key in row ${newN}, the paste in row ${pastedUp} (want above)`)
    await page.keyboard.press('Control+Home')
    await settle()
    const base = await saveAndRead(() => true, 'before PageDown')
    await gatedPaste('ס', async () => { await page.keyboard.press('PageDown'); await page.keyboard.type('ת') })
    // read from the saved file: the row PageDown lands in may be off the drawn window
    const saved = await saveAndRead((d) => count(d.paragraphs, 'ס') === count(base.paragraphs, 'ס') + 1 && count(d.paragraphs, 'ת') === count(base.paragraphs, 'ת') + 1, 'queued PageDown')
    const rowS = saved.paragraphs.findIndex((x) => x.startsWith('ס'))
    const rowT = saved.paragraphs.findIndex((x, i) => i > rowS && x.includes('ת'))
    if (!(rowS >= 0 && rowT > rowS)) throw new Error(`queued PageDown: the key in row ${rowT}, the paste in row ${rowS} (want below)`)
    return `queued Home, End, Up, Down; PageUp (key row ${newN} above paste row ${pastedUp}), PageDown (key row ${rowT} below paste row ${rowS})`
  })

  await check('notebook: a caret put in the final section mark (a click there) goes to the last paragraph\'s end; the key lands there', async () => {
    await page.keyboard.press('Control+End')
    await settle()
    const base = await saveAndRead(() => true, 'before the section-mark caret')
    const lastRow = base.paragraphs.length - 1
    const put = await page.evaluate(() => {
      const roots = [...document.querySelectorAll('[data-index] [data-fast-doc-view-text-root]')]
      const indexOf = (r) => Number(r.closest('[data-index]').getAttribute('data-index'))
      const last = roots.sort((a, b) => indexOf(a) - indexOf(b)).at(-1)
      if (!last) return null
      const range = document.createRange(); range.setStart(last, 0); range.collapse(true)
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range)
      return { index: indexOf(last), text: last.textContent }
    })
    if (!put) throw new Error('no drawn block to put the caret in')
    if (put.index !== lastRow + 1) throw new Error(`the last drawn block ${put.index} is not the section mark (want ${lastRow + 1})`)
    await settle()
    await page.keyboard.type('ש')
    const saved = await saveAndRead((d) => d.paragraphs.join('').split('ש').length === base.paragraphs.join('').split('ש').length + 1, 'section-mark caret key')
    if (saved.paragraphs.length !== base.paragraphs.length) throw new Error(`a paragraph was added: ${saved.paragraphs.length} vs ${base.paragraphs.length}`)
    if (saved.paragraphs[lastRow] !== base.paragraphs[lastRow] + 'ש') throw new Error(`the key is not at the last paragraph's end: ${JSON.stringify(saved.paragraphs.slice(-2))} (caret put in block ${put.index})`)
    return `caret put in block ${put.index} (${JSON.stringify(put.text)}); the key at the end of row ${lastRow}`
  })

  await check('notebook: Ctrl+A right after a queued edit, then a key, replaces the selection', async () => {
    await caretToEnd()
    const before = await drawnRows(page)
    const blocksBefore = (await fdv()).blockCount
    const pasted = Math.max(...[...before].filter(([, text]) => text !== '').map(([block]) => block))
    // a paste goes through the model (queued); Ctrl+A and a key right after it wait for it, then go where the user put them
    await page.evaluate(() => {
      const host = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
      const dt = new DataTransfer(); dt.setData('text/plain', 'זמני')
      host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: dt, bubbles: true, cancelable: true }))
    })
    await page.keyboard.press('Control+a')
    await page.keyboard.type('ט')
    await waitFor('the whole text replaced by the key', async () => {
      // the empty block the document ends with (its section) stays
      const p = (await pageParagraphs(page)).filter((x) => x !== '')
      return p.length === 1 && p[0] === 'ט'
    }, 15_000).catch(async (e) => { const f = await fdv(); throw new Error(`${e.message}: page ${JSON.stringify(await pageParagraphs(page))}; editorIdle ${f?.editorIdle}, pending ${f?.editorPendingInputs}, focus ${await page.evaluate(() => document.activeElement?.className)}`) })
    await page.keyboard.press('Control+z')
    // every block back (the count), each row drawn as it was: the page draws only the rows near the viewport (the document's
    // start here), as many as its row heights ask for - the pasted row at the end is looked at there
    const asBefore = (rows) => rows.size > 0 && [...rows].every(([block, text]) => block === pasted ? text === `${before.get(block)}זמני` : before.has(block) ? text === before.get(block) : text !== 'ט')
    const told = async (e) => { throw new Error(`${e.message}: blocks ${(await fdv())?.blockCount} of ${blocksBefore}; page ${JSON.stringify([...await drawnRows(page)])} before ${JSON.stringify([...before])}`) }
    await waitFor('one undo brings every block back', async () => (await fdv()).blockCount === blocksBefore && asBefore(await drawnRows(page)), 15_000).catch(told)
    await waitFor('the editor idle after the undo', async () => (await fdv()).editorIdle === true, 10_000)
    await sleep(500)
    const atStart = await drawnRows(page)
    const heights = await page.evaluate(() => {
      const view = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
      const first = [...view.querySelectorAll('[data-index]')].filter((row) => Number(row.dataset.index) < 46)
      if (!first.length) return { rows: 0, px: 0, viewport: view.clientHeight, scroll: Math.round(view.scrollTop) }
      return { rows: first.length, px: Math.round(first.at(-1).getBoundingClientRect().bottom - first[0].getBoundingClientRect().top), viewport: view.clientHeight, scroll: Math.round(view.scrollTop) }
    })
    await caretToEnd()
    await waitFor('the pasted row back at the end', async () => { const rows = await drawnRows(page); return rows.get(pasted) === `${before.get(pasted)}זמני` && asBefore(rows) }, 15_000).catch(told)
    return `the key replaced the selection; undo restored it (${blocksBefore} blocks, ${atStart.size} drawn at the start; the first ${heights.rows} rows ${heights.px} px, viewport ${heights.viewport} px, scrolled ${heights.scroll})`
  })

  // VS Code textFileEditorModel.ts doSave closes the undo element (pushStackElement): typing after a save is a step of its own
  await check('notebook: typing, its autosave, typing on: one Ctrl+Z takes back only what came after the save', async () => {
    const autoSaved = await page.evaluate(() => { const s = window.__khTest.settingsStore, was = s.fastDocViewAutoSave; s.fastDocViewAutoSave = true; return was })
    try {
      await caretToEnd()
      await settle()
      const lastText = async () => [...await drawnRows(page)].filter(([, text]) => text !== '').sort(([a], [b]) => a - b).at(-1)[1]
      const start = await lastText()
      await page.keyboard.type('אב', { delay: 30 })
      const t0 = Date.now()
      // no Ctrl+S: the file is only watched
      await waitFor('the autosave in the file', async () => { try { return readDocx(file).paragraphs.includes(start + 'אב') } catch { return false } }, 20_000, 200)
      const savedMs = Date.now() - t0
      await page.keyboard.type('גד', { delay: 30 })
      await settle()
      if (await lastText() !== start + 'אבגד') throw new Error(`typed on after the autosave: ${JSON.stringify(await lastText())}`)
      for (const [want, what] of [[start + 'אב', 'one Ctrl+Z: the typing after the save'], [start, 'the next: the typing before it']]) {
        await page.keyboard.press('Control+z')
        await settle()
        if (await lastText() !== want) throw new Error(`${what}: ${JSON.stringify(await lastText())}, want ${JSON.stringify(want)}`)
      }
      return `autosaved after ${savedMs} ms; two steps`
    } finally { await page.evaluate((was) => { window.__khTest.settingsStore.fastDocViewAutoSave = was }, autoSaved) }
  })

  await check('notebook: a typed service error round-trips the pipe (code + data through the AOT MessagePack envelope)', async () => {
    const errorsBefore = consoleErrors.length
    // a split far past the first paragraph's text: FastDocView refuses it as a place outside the paragraph
    const r = await page.evaluate(() => window.__fastDocViewTest.serviceEditError({ action: 'split', block: 0, offset: 1_000_000 }))
    // the probe's own '[service] ... failed' console line is expected, not a failure
    consoleErrors.splice(errorsBefore, consoleErrors.length - errorsBefore, ...consoleErrors.slice(errorsBefore).filter((e) => !e.includes("'fastDocViewEdit' failed")))
    if (r.typed?.code !== 'FastDocViewPlaceOutsideParagraph' || r.typed?.data?.block !== '0') throw new Error(`got ${JSON.stringify(r)}`)
    return `code ${r.typed.code}, data ${JSON.stringify(r.typed.data)}`
  })

  part('format')
  let big = false
  await check('notebook: 50k paragraphs pasted and saved', async () => {
    const lines = Array.from({ length: 50_000 }, (_, i) => `שורה ${i}`).join('\n')
    await page.locator('[data-fast-doc-view-text-root]:visible').last().click()
    // the click can land beside the text (an empty last row): the editing host takes the focus, as a user's click would
    await page.evaluate(() => {
      const host = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
      if (host && !host.contains(document.activeElement)) host.focus()
    })
    await page.keyboard.press('Control+End')
    await page.evaluate((text) => window.__fastDocViewTest.pastePlain(text), lines)
    await waitFor('50k paragraphs', async () => (await fdv()).blockCount >= 50_000, 60_000)
    await waitFor('the paste done', async () => (await fdv()).editorIdle === true, 60_000)
    // saved first: a save opens the copy anew (a new document id), not to race the measurements
    await saveAndRead((d) => d.paragraphs.length >= 50_000, '50k paragraphs pasted')
    big = true
    return `${(await fdv()).blockCount} blocks`
  }, 300_000)   // 60 + 60 s waits plus the save

  await check('notebook: rich paste 1 MB / 10 MB on 50k paragraphs (one edit each, undone)', async () => {
    if (!big) throw new Error('no 50k document')
    const richHtml = (n) => '<html><body>' + Array.from({ length: n }, (_, i) => `<p class=MsoNormal>שורה ${i} עם <b>מילים מודגשות</b> ועוד <i><span style='color:#C00000'>טקסט נטוי צבעוני לבדיקת מהירות ההדבקה</span></i></p>`).join('') + '</body></html>'
    const out = []
    for (const [label, n] of [['1MB', 4_000], ['10MB', 40_000]]) {
      const html = richHtml(n)
      const before = (await fdv()).blockCount
      await page.evaluate(() => window.__fastDocViewTest.scrollToBlock(25_000))
      await sleep(500)
      await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
      await settle()
      const t0 = Date.now()
      await dispatchPaste(html, 'x')
      await waitFor(`${label}: the paragraphs in`, async () => (await fdv()).blockCount >= before + n - 1, 120_000)
      const inMs = Date.now() - t0
      await pasteDone(label)
      const doneMs = Date.now() - t0
      result(`rich-paste-${label}-ms`, inMs)
      result(`rich-paste-${label}-settled-ms`, doneMs)
      out.push(`${label} (${(html.length / 1e6).toFixed(1)} MB HTML): ${inMs} ms to the block count, ${doneMs} ms settled`)
      await page.keyboard.press('Control+z')
      await waitFor(`${label}: undone`, async () => (await fdv()).blockCount === before, 120_000)
      await waitFor('the undo done', async () => (await fdv()).editorIdle === true, 60_000)
    }
    return out.join('; ')
  }, 660_000)   // up to 2 x (120 s paste + 120 s undo + 60 s settle)

  await check('notebook: a 10 MB paste on 50k paragraphs, saved, is undone, redone and undone again past the saves', async () => {
    if (!big) throw new Error('no 50k document')
    const n = 40_000
    const before = (await fdv()).blockCount
    const inFile = (await saveAndRead((d) => d.paragraphs.length >= 50_000, 'before the paste')).paragraphs.length
    await page.evaluate(() => window.__fastDocViewTest.scrollToBlock(25_000))
    await sleep(500)
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await settle()
    await dispatchPaste('<html><body>' + Array.from({ length: n }, (_, i) => `<p class=MsoNormal>שורה ${i} עם <b>מילים מודגשות</b> ועוד <i><span style='color:#C00000'>טקסט נטוי צבעוני לבדיקת הדבקה גדולה</span></i></p>`).join('') + '</body></html>', 'x')
    await waitFor('the paragraphs in', async () => (await fdv()).blockCount >= before + n - 1, 120_000)
    await pasteDone('10MB')
    const pasted = (await fdv()).blockCount
    const press = async (key, count, what) => {
      const t0 = Date.now()
      await page.keyboard.press(key)
      await waitFor(what, async () => (await fdv()).blockCount === count, 60_000)
      await waitFor(`${what}: done`, async () => (await fdv()).editorIdle === true, 60_000)
      return `${what} ${Date.now() - t0} ms`
    }
    // the save is seen in the file, never left to the autosave's timing: a big document's undo steps read the file it replaces
    // (the file's own paragraphs are counted: a table is one block and several of them)
    await saveAndRead((d) => d.paragraphs.length >= inFile + n - 1, 'the paste saved')
    const times = [await press('Control+z', before, 'undone past the save')]
    await saveAndRead((d) => d.paragraphs.length === inFile, 'the undo saved')
    times.push(await press('Control+y', pasted, 'redone past the next save'))
    await saveAndRead((d) => d.paragraphs.length >= inFile + n - 1, 'the redo saved')
    times.push(await press('Control+z', before, 'undone past three saves'))
    return times.join('; ')
  }, 660_000)

  await check('notebook: a table on 50k paragraphs (insert, type, rows and columns, delete: edits local, undone)', async () => {
    await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = true })
    try {
      await caretToEnd()
      await settle()
      const blocks = (await fdv()).blockCount
      const t0 = await insertTableByRibbon(8, 10)
      await waitFor('the table drawn', async () => (await drawnTable())?.length === 8, 30_000)
      const insert = Date.now() - t0
      await caretIn(0, 0, '', 'the caret in the first cell')
      await settle()
      await takePerf()
      await page.keyboard.type('cell', { delay: 15 })
      await waitFor('typed in the cell', async () => (await drawnTable())?.[0][0] === 'cell', 15_000)
      const keys = (await takePerf()).filter((p) => p.key.length === 1).map((p) => p.ms)
      await settle()
      await page.keyboard.press('Shift+Tab')      // the first cell: stays
      await page.locator('[data-fast-doc-view-text-root] td:visible').last().click()
      await settle()
      const t1 = Date.now()
      await page.keyboard.press('Tab')
      await waitFor('the new row', async () => (await drawnTable())?.length === 9, 30_000)
      const row = Date.now() - t1
      await editorIdle('the row added')
      const structure = {}
      for (const [id, done] of [['row-above', (t) => t.length === 10], ['column-left', (t) => t[0].length === 11], ['delete-column', (t) => t[0].length === 10], ['delete-row', (t) => t.length === 9]]) {
        const t = Date.now()
        await tableButton(id)
        await waitFor(id, async () => { const drawn = await drawnTable(); return !!drawn && done(drawn) }, 30_000)
        structure[id] = Date.now() - t
        result(`table.50k.${id}.ms`, structure[id])
        await editorIdle(id)
      }
      let cells = 0
      for (const [id, size, done] of [['split-cell', '2x3', (t) => t.length === 10], ['merge-cells', null, (t) => t.flat().length === cells - 1]]) {
        if (!size) { await page.keyboard.press('Shift+ArrowDown'); await settle() }      // the new cell below: the two merged again
        cells = (await drawnTable()).flat().length
        const t = Date.now()
        await tableButton(id)
        if (size) await page.locator(`[data-test="ribbon-table-${size}"]`).click({ timeout: 10_000 })
        let drawn
        await waitFor(id, async () => { drawn = await drawnTable(); return !!drawn && done(drawn) }, 30_000).catch((e) => { throw new Error(`${e.message}: ${drawn?.map((row) => row.length)}`) })
        structure[id] = Date.now() - t
        result(`table.50k.${id}.ms`, structure[id])
        await editorIdle(id)
      }
      const t2 = Date.now()
      await page.locator('[data-test="ribbon-delete-table"]').click()
      await waitFor('the table gone', async () => (await drawnTable()) === null, 30_000)
      const deleted = Date.now() - t2
      result('table.50k.insert.ms', insert); result('table.50k.keydown-to-paint.char.median.ms', fmt(median(keys))); result('table.50k.new-row.ms', row); result('table.50k.delete.ms', deleted)
      for (let i = 0; i < 10; i++) { await page.keyboard.press('Control+z'); await editorIdle('undone') }
      await waitFor('the document as before', async () => (await fdv()).blockCount === blocks && (await drawnTable()) === null, 30_000)
        .catch(async (e) => { throw new Error(`${e.message}: ${blocks} -> ${(await fdv()).blockCount} blocks, table ${JSON.stringify(await drawnTable())}`) })
      return `insert 8x10 ${insert} ms, key ${fmt(median(keys))} ms, new row ${row} ms, ${Object.entries(structure).map(([id, ms]) => `${id} ${ms} ms`).join(', ')}, delete ${deleted} ms`
    } finally {
      await removeTableLeft().catch((e) => log(`a table was left in the document: ${e.message}`))
      await ribbonTab('home').catch(() => {})
      await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = false })
    }
  })

  await check('notebook: find lands on an off-screen match: inside the viewport, an inactive selection while the bar has the focus', async () => {
    if (!big) throw new Error('no 50k document')
    await page.evaluate(() => window.__fastDocViewTest.scrollToBlock(0))
    await sleep(500)
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await page.keyboard.press('Control+f')
    const input = page.locator(FIND_INPUT).first()
    await input.waitFor({ timeout: 5_000 })
    await input.fill('שורה 45000')
    await waitFor('1 match', async () => { const st = (await fdv()).search; return st.resultsQuery === 'שורה 45000' && !st.isSearching && st.matchCount === 1 }, 30_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await fdv()).search)}`) })
    await input.press('Enter')
    const seen = await waitFor('the inactive selection on the match, in the viewport', () => page.evaluate(() => {
      const highlight = CSS.highlights.get('fast-doc-view-inactive-selection')
      const range = highlight && [...highlight][0]
      if (!range || range.toString() !== 'שורה 45000') return false
      const box = range.getBoundingClientRect()
      const view = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])').getBoundingClientRect()
      const focusInBar = !!document.activeElement?.matches('[data-test="find-input"]')
      return box.height > 0 && box.top >= view.top && box.bottom <= view.bottom && focusInBar ? { top: box.top - view.top, height: view.height } : false
    }), 15_000).catch(async (e) => { throw new Error(`${e.message}: trail in the page log above`) })
    const matchBlock = await page.evaluate(() => {
      for (const root of document.querySelectorAll('[data-index] [data-fast-doc-view-text-root]'))
        if (root.textContent.replace(/\u200b/g, '') === 'שורה 45000') return Number(root.closest('[data-index]').dataset.index)
      return null
    })
    if (matchBlock === null) throw new Error('the block of the match is not drawn')
    await page.keyboard.press('Escape')
    await page.keyboard.type('ע')
    const block45000 = () => page.evaluate((index) => {
      const root = document.querySelector(`[data-index="${index}"] [data-fast-doc-view-text-root]`)
      if (!root) return null
      const copy = root.cloneNode(true)
      for (const locked of copy.querySelectorAll('[contenteditable="false"]')) locked.remove()
      return copy.textContent.replace(/\u200b/g, '')
    }, matchBlock)
    await waitFor('the key replaced the match: block 45000 is exactly the key', async () => (await block45000()) === 'ע', 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: block ${matchBlock} ${JSON.stringify(await block45000())}`) })
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify((await pageParagraphs(page)).slice(0, 8))}`) })
    await page.keyboard.press('Control+z')
    await waitFor('the key undone', async () => (await pageParagraphs(page)).includes('שורה 45000'), 15_000)
    return `the match at ${Math.round(seen.top)} px of a ${Math.round(seen.height)} px viewport; selected inactive while the bar had the focus; the key replaced it`
  })

  await check('notebook: a refetch over 50k paragraphs in the Pages view lays out only the shown pages, the rest when shown', async () => {
    if (!big) throw new Error('no 50k document')
    const count = (await fdv()).blockCount
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
    try {
    await waitFor('pages shown', async () => {
      const st = await page.evaluate(() => window.__fastDocViewTest.pagesState())
      return st && st.mountedPages > 0 && (await pageParagraphs(page)).length > 0
    }, 60_000)
    await sleep(1_000)
    // a shown block changed in the file behind the page's back: the page still shows the old text
    // the block at the middle of the window (on screen, not a mounted page above or below it)
    const shownBlock = await page.evaluate(() => {
      for (let y = innerHeight / 2; y < innerHeight - 20; y += 20) {
        const block = document.elementFromPoint(innerWidth / 2, y)?.closest('.paged-block[data-block]')
        if (block && /שורה \d/.test(block.textContent)) return Number(block.dataset.block)
      }
      return NaN
    })
    if (!Number.isFinite(shownBlock)) throw new Error('no block with text inside the Pages viewport')
    const changed = await page.evaluate((block) => window.__fastDocViewTest.serviceEdit({ action: 'text', block, offset: 0, length: 0, text: 'קקק ' }), shownBlock)
    if (changed.error) throw new Error(`the service edit failed: ${changed.error}`)
    const shownText = () => page.evaluate((block) => document.querySelector(`.paged-block[data-block="${block}"]`)?.textContent ?? null, shownBlock)
    // The idle steps (pagedView.ts idleLayoutStep) lay out waiting blocks a few at a time, at any moment: counted apart, each by its
    // own range (its 'paged idle step first-last' measure), read when none is under way.
    // A step is a pass of its own only when a layout ran inside it ('paged pass'): one over blocks no page has yet lays out nothing.
    await page.evaluate(() => { window.__pagedViewTimings = true; for (const m of performance.getEntriesByType('measure')) if (m.name.startsWith('paged ')) performance.clearMeasures(m.name) })
    const stepsAtStart = (await page.evaluate(() => window.__fastDocViewTest.pagesState())).idleSteps
    const layoutState = () => waitFor('no idle step under way', () => page.evaluate((start) => {
      const st = window.__fastDocViewTest.pagesState()
      const measures = performance.getEntriesByType('measure'), layouts = measures.filter((m) => /^paged pass .* pages /.test(m.name))
      const steps = measures.map((m) => ({ m, range: /^paged idle step (\d+)-(\d+)$/.exec(m.name) })).filter((s) => s.range)
      if (!st || st.idleSteps - start !== steps.length) return false
      return { ...st, idleBlocks: steps.reduce((sum, { range: [, first, last] }) => sum + (last - first + 1), 0),
               idlePasses: steps.filter(({ m }) => layouts.some((l) => l.startTime >= m.startTime && l.startTime + l.duration <= m.startTime + m.duration)).length,
               mountedBlocks: new Set([...document.querySelectorAll('.paged-block[data-block]')].map((b) => b.dataset.block)).size }
    }, stepsAtStart), 30_000)
    /** What the edit itself laid out: the passes and blocks that were not idle steps'. */
    const laidOut = (from, to) => ({ passes: to.editPasses - from.editPasses - (to.idlePasses - from.idlePasses), blocks: count - to.dirtyBlocks - (to.idleBlocks - from.idleBlocks) })
    const tooWide = (from, to) => {
      const { passes, blocks } = laidOut(from, to)
      const most = Math.ceil(from.mountedBlocks * (from.mountedPages + 1) / from.mountedPages)      // the shown pages', and one page over
      return passes > 1 || blocks > most ? `the refetch laid out ${blocks} blocks in ${passes} passes, idle steps apart; the ${from.mountedPages} shown pages hold ${from.mountedBlocks} blocks` : null
    }
    const before = await layoutState()
    // timed inside the page: the call, then until the shown pages are filled again and two frames painted
    const ms = await page.evaluate(async (last) => {
      const t0 = performance.now()
      window.__fastDocViewTest.refetchRange(0, last)
      const frame = () => new Promise((r) => requestAnimationFrame(r))
      await frame()
      for (let i = 0; i < 600 && document.querySelector('.paged-page-loading'); i++) await frame()
      await frame()
      return Math.round(performance.now() - t0)
    }, count - 1)
    const visibleBlocks = () => page.evaluate(() => [...document.querySelectorAll('.paged-block[data-block]')].filter((b) => b.offsetParent).map((b) => Number(b.dataset.block)))
    const shownAfter = await visibleBlocks()
    // the block's page brought back into view if the redraw moved it (the view keeps its reading position by anchor)
    // the view keeps its reading position across a refetch: the block must still be shown, no jump to bring it back
    if (!shownAfter.includes(shownBlock)) throw new Error(`block ${shownBlock} not shown after the refetch (shown ${shownAfter.slice(0, 3)}..${shownAfter.slice(-3)}): the view moved`)
    await waitFor('the shown page shows the file\'s new text', async () => (await shownText())?.startsWith('קקק '), 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: block ${shownBlock} shows ${JSON.stringify(await shownText())}; shown blocks ${JSON.stringify((await visibleBlocks()).slice(0, 20))}; pages ${JSON.stringify(await page.evaluate(() => { const st = window.__fastDocViewTest.pagesState(); return st && { mounted: st.mountedPages, dirty: st.dirtyBlocks, err: st.lastError, visible: st.visiblePages } }))}`) })
    const after = await layoutState()
    if (after?.lastError) throw new Error(`pages: ${after.lastError}`)
    result('pages.refetch50k.ms', ms)
    const watch = (await fdv()).editorRedrawWatchCost
    if (watch) {
      result('redrawWatch.batches', watch.batches); result('redrawWatch.records', watch.records); result('redrawWatch.roots', watch.roots)
      result('redrawWatch.total.ms', fmt(watch.ms)); result('redrawWatch.maxBatch.ms', fmt(watch.maxMs))
      result('redrawWatch.perRecord.ms', fmt(watch.records ? watch.ms / watch.records : 0))
    }
    result('pages.refetch50k.dirtyBlocks', after.dirtyBlocks)
    result('pages.refetch50k.editPasses', after.editPasses - before.editPasses)
    if (!(after.dirtyBlocks > count / 2)) throw new Error(`most blocks should wait until shown: dirty ${after.dirtyBlocks} of ${count}`)
    // one pass over the shown pages' blocks, no more: those blocks are batched into one blocksChanged (FastDocView a29b4d7a)
    const wide = tooWide(before, after)
    if (wide) throw new Error(wide)
    const { passes: editPasses, blocks: editBlocks } = laidOut(before, after)
    // far away: those pages are laid out when shown, so fewer blocks wait
    await page.evaluate(() => window.__fastDocViewTest.scrollToBlock(40_000))
    const later = await waitFor('the dirty blocks shrink once far pages are shown', async () => {
      const st = await page.evaluate(() => window.__fastDocViewTest.pagesState())
      return st && st.dirtyBlocks < after.dirtyBlocks ? st : false
    }, 30_000)
    // the check above can fail: with the pages of the jump laid out too (other pages than the refetch's), it does
    await waitFor('the check tells pages laid out beyond the shown ones', async () => tooWide(before, await layoutState()), 30_000)
    // a whole redraw from the file (reloadAll), the count unchanged: windowed too
    const reloadMs = await page.evaluate(async () => {
      const t0 = performance.now()
      await window.__fastDocViewTest.reloadAll()
      const frame = () => new Promise((r) => requestAnimationFrame(r))
      await frame()
      for (let i = 0; i < 600 && document.querySelector('.paged-page-loading'); i++) await frame()
      await frame()
      return Math.round(performance.now() - t0)
    })
    const reloaded = await page.evaluate(() => window.__fastDocViewTest.pagesState())
    result('pages.reloadAll50k.ms', reloadMs)
    if (!(reloaded.dirtyBlocks > count / 2)) throw new Error(`a whole redraw laid out every page: dirty ${reloaded.dirtyBlocks} of ${count}`)
    return `refetch ${ms} ms (${editBlocks} blocks in ${editPasses} passes, ${after.idleSteps - before.idleSteps} idle steps apart, ${before.mountedPages} shown pages of ${before.mountedBlocks} blocks; with the jump's pages too the check fails, as it should); ${after.dirtyBlocks} -> ${later.dirtyBlocks} dirty after a jump; reloadAll ${reloadMs} ms`
    } finally {
      // a failure here must not leave the checks after it in the Pages view
      await page.evaluate(() => { delete window.__pagedViewTimings; return window.__fastDocViewTest.setPagesView(false) })
    }
  })

  await check('notebook: the 50k paste undone', async () => {
    if (!big) throw new Error('no 50k document')
    await page.evaluate(() => window.__fastDocViewTest.scrollToBlock(0))
    await sleep(300)
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    // the service edit above is its own undo step, then the paste: undone until the paste is gone (at most 3)
    for (let presses = 0; presses < 3 && (await fdv()).blockCount >= 1_000; presses++) {
      await page.keyboard.press('Control+z')
      await waitFor('an undo done', async () => (await fdv()).editorIdle === true, 60_000)
      await sleep(500)
    }
    await waitFor('the paste undone', async () => (await fdv()).blockCount < 1_000, 60_000)
    return `${(await fdv()).blockCount} blocks`
  })

  part('every')
  await check('notebook: Word opens the saved docx without repair', async () => {
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', "if (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Winword.exe' -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }"], { encoding: 'utf8' })
    if (!r.stdout?.includes('yes')) { console.log('RESULT word-repair not-checked'); return { notChecked: 'Word is not installed on this runner' } }
    const ps = `$w = New-Object -ComObject Word.Application; $w.Visible = $false; $w.DisplayAlerts = 0
try { $d = $w.Documents.Open('${file}', $false, $true, $false); $n = $d.Paragraphs.Count; $d.Close($false); "ok $n" } finally { $w.Quit() }`
    const o = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 120_000 })
    if (!o.stdout.includes('ok')) throw new Error(`Word: ${o.stdout} ${o.stderr}`)
    return o.stdout.trim()
  })

  try { fs.copyFileSync(file, path.join(shots, 'notebook-saved.docx')) } catch { /* best effort */ }
  // the runner has no library: the home page's library calls fail (not the notebook's doing)
  // the browser's ResizeObserver loop notice is a deferred-delivery report, not a failure (the observers get the sizes next frame)
  const noise = (e) => /ResizeObserver loop completed with undelivered notifications/.test(e) || /no seforim database is configured/.test(e) || (noDictionary && /no spell checking dictionary/i.test(e))
  part('text')
  // last on this notebook: its paragraph taller than the viewport hides the rows the checks above read
  await check('notebook: find in a paragraph taller than the viewport: no scroll when the match shows, centred when not', async () => {
    await caretToEnd()
    await page.keyboard.press('Enter')
    const words = (n) => Array.from({ length: n }, (_, i) => `מילה${i % 10}`).join(' ')
    // the match well inside the paragraph: 2500 words before it (its top far below the paragraph's top, so the paragraph's
    // top at the viewport's top leaves it hidden) and 300 after (the paragraph goes on past it: its box, not the match's,
    // is taller than the viewport, and the match is not where the caret of Ctrl+End would sit)
    await page.evaluate((text) => window.__fastDocViewTest.pastePlain(text), `${words(2500)} כתום ${words(300)}`)
    await settle()
    const geometry = () => page.evaluate(() => {
      const host = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
      const row = [...document.querySelectorAll('[data-index]')].find((r) => r.textContent.includes('כתום'))
      const view = host.getBoundingClientRect()
      const box = row?.getBoundingClientRect()
      const highlight = CSS.highlights.get('fast-doc-view-inactive-selection')
      const range = highlight && [...highlight][0]
      const sel = range?.toString() === 'כתום' ? range.getBoundingClientRect() : null
      return { scrollTop: host.scrollTop, viewTop: view.top, viewHeight: view.height, rowTop: box?.top ?? null, rowHeight: box?.height ?? 0,
               match: sel && { top: sel.top - view.top, bottom: sel.bottom - view.top } }
    })
    await waitFor('the tall paragraph drawn', async () => { const g = await geometry(); return g.rowHeight > g.viewHeight * 1.5 }, 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await geometry())}`) })
    // the paragraph's top at the viewport's top: the match (near its end) is below the viewport
    await page.evaluate(() => {
      const host = document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
      const row = [...document.querySelectorAll('[data-index]')].find((r) => r.textContent.includes('כתום'))
      host.scrollTop += row.getBoundingClientRect().top - host.getBoundingClientRect().top
    })
    await sleep(300)
    const findOnce = async () => {
      await page.keyboard.press('Control+f')
      const input = page.locator(FIND_INPUT).first()
      await input.waitFor({ timeout: 5_000 })
      await input.fill('כתום')
      await waitFor('1 match', async () => { const st = (await fdv()).search; return st.resultsQuery === 'כתום' && !st.isSearching && st.matchCount === 1 }, 15_000)
      await input.press('Enter')
      await waitFor('the match selected', async () => !!(await geometry()).match, 15_000)
      // the match is revealed as it is selected, at once: a view that still moves later is not where it was put
      const at = (await geometry()).scrollTop
      await sleep(500)
      const later = (await geometry()).scrollTop
      if (Math.abs(later - at) > 1) throw new Error(`the view goes on moving after the match is shown: ${at} -> ${later}`)
      return geometry()
    }
    const first = await findOnce()
    const mid = (first.match.top + first.match.bottom) / 2
    if (Math.abs(mid - first.viewHeight / 2) > 40) throw new Error(`not centred: ${JSON.stringify(first)}`)
    await page.keyboard.press('Escape')
    // the match now shows (the paragraph still taller than the viewport): a second find does not scroll
    const second = await findOnce()
    if (Math.abs(second.scrollTop - first.scrollTop) > 1) throw new Error(`scrolled though the match showed: ${first.scrollTop} -> ${second.scrollTop}`)
    await page.keyboard.press('Escape')
    return `paragraph ${Math.round(first.rowHeight)} px in a ${Math.round(first.viewHeight)} px viewport; hidden match centred (middle at ${Math.round(mid)} px); shown match not scrolled`
  })

  /** Writes a notebook file holding `files` (part name -> XML) and opens it in a tab of its own. */
  async function openWrittenNotebook(id, title, files) {
    const target = path.join(folder, `${title}.docx`)
    writeDocxParts(target, files)
    await page.evaluate(([id, title]) => {
      window.__khTestNotebookBooks = { ...window.__khTestNotebookBooks, [id]: { title, categoryPath: [] } }
      window.__khTest.tabStore.openTab({ route: '/notebooks', bookId: id, title })
    }, [id, title])
  }

  await check('notebook: find never takes part of a custom note mark (w:customMarkFollows), page and service agree', async () => {
    // a notebook file holding "אב", a footnote whose custom mark is "גד", then "הו" (as Word writes a custom mark)
    const markTitle = 'מחברת סימון'
    const markFile = path.join(folder, `${markTitle}.docx`)
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    const files = {
      '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/></Types>',
      '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      'word/_rels/document.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>',
      'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body><w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>אב</w:t></w:r><w:r><w:footnoteReference w:customMarkFollows="1" w:id="1"/><w:t>גד</w:t></w:r><w:r><w:t>הו</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`,
      'word/footnotes.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:t>הערה בסימן</w:t></w:r></w:p></w:footnote></w:footnotes>`,
    }
    await openWrittenNotebook(BOOK_ID + 1, markTitle, files)
    await waitFor('the custom-mark notebook drawn', async () => (await pageParagraphs(page)).includes('אבגדהו'), 30_000)
      .catch(async (e) => { throw new Error(`${e.message}: page ${JSON.stringify(await pageParagraphs(page))}`) })
    // the continuous view (an earlier check may leave Pages on), drawn again
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('the continuous view drawn', async () => !(await page.evaluate(() => !!document.querySelector('.paged-block[data-block]'))) && (await pageParagraphs(page)).includes('אבגדהו'), 15_000)
    // the row of this notebook (another notebook's tab may still hold numbered notes in the page)
    const marked = await page.evaluate(() => [...document.querySelectorAll('[data-fast-doc-view-text-root]')]
      .find((r) => r.textContent.includes('אבגדהו'))?.outerHTML ?? null)
    if (!/class="note-reference"[^>]*data-note-mark-length="2"/.test(marked ?? '')) throw new Error(`the custom mark's length is not drawn: ${marked}`)
    await caretToEnd()
    await page.keyboard.press('Control+h')
    const input = page.locator(FIND_INPUT).first()
    await input.waitFor({ timeout: 5_000 })
    const counted = {}
    // a positive control first: the page has drawn its highlights before the 0-match queries are trusted
    for (const [query, want] of [['גד', 1], ['בג', 0], ['ג', 0], ['דה', 0], ['בגדה', 1], ['אב', 1]]) {
      await input.fill(query)
      const st = await waitFor(`find "${query}"`, async () => { const s = (await fdv()).search; return !s.isSearching && s.resultsQuery === query ? s : false }, 15_000)
      // the page's own count of the drawn row (its highlights) agrees with the service's
      const highlightCount = () => page.evaluate(() => (CSS.highlights?.get('fast-doc-view-find')?.size ?? 0) + (CSS.highlights?.get('fast-doc-view-find-current')?.size ?? 0))
      // drawn after the result comes (a frame or two)
      await waitFor(`the page's highlights for "${query}"`, async () => (await highlightCount()) === want, 5_000).catch(() => undefined)
      const highlighted = await highlightCount()
      counted[query] = [st.matchCount, highlighted]
      if (st.matchCount !== want || highlighted !== want) throw new Error(`"${query}": service ${st.matchCount}, page ${highlighted}, want ${want}`)
    }
    // Replace All over part of the mark changes nothing
    await input.fill('ג')
    await waitFor('find "ג" settled', async () => { const s = (await fdv()).search; return !s.isSearching && s.resultsQuery === 'ג' }, 15_000)
    await page.locator(REPLACE_INPUT).fill('ש')
    // no match: Replace All is disabled (nothing to replace); were it enabled, a click must change nothing either
    const replaceAll = page.locator(REPLACE_ALL)
    const disabled = await replaceAll.getAttribute('aria-disabled') === 'true'
    if (!disabled) { await replaceAll.click(); await sleep(800) }
    if (!(await pageParagraphs(page)).includes('אבגדהו')) throw new Error(`replace changed part of the mark: ${JSON.stringify(await pageParagraphs(page))}`)
    // Replace over the WHOLE custom mark: as typing over it, the mark goes with its note reference (DocxParagraphSearch.ReplacePlaces)
    await input.fill('גד')
    await waitFor('find "גד" settled', async () => { const s = (await fdv()).search; return !s.isSearching && s.resultsQuery === 'גד' && s.matchCount === 1 }, 15_000)
    await page.locator(REPLACE_INPUT).fill('ש')
    await replaceAll.click()
    await waitFor('the whole mark replaced', async () => (await pageParagraphs(page)).includes('אבשהו'), 15_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await pageParagraphs(page))}`) })
    const rowOf = () => page.evaluate(() => [...document.querySelectorAll('[data-fast-doc-view-text-root]')].find((r) => r.textContent.includes('אבשהו'))?.outerHTML ?? null)
    await waitFor('the note reference gone', async () => !(await rowOf())?.includes('note-reference'), 10_000)
      .catch(async () => { throw new Error(`the note's reference is still drawn after its whole mark was replaced: ${await rowOf()}`) })
    // saved: no reference and no orphan note body (the save drops a note no reference names: Word's rule)
    await page.keyboard.press('Escape')
    const savedMark = await saveAndReadDocx(page, waitFor, markFile)
    if (!savedMark.paragraphs.includes('אבשהו')) throw new Error(`saved: ${JSON.stringify(savedMark.paragraphs)}`)
    if (/footnoteReference/.test(savedMark.documentXml) || savedMark.footnotesXml.includes('הערה בסימן'))
      throw new Error(`saved after replacing the whole mark: a reference or an orphan note body is left: ${savedMark.footnotesXml.slice(0, 600)}`)
    await page.keyboard.press('Escape')
    return `matches (service, page): ${JSON.stringify(counted)}; Replace All of part of the mark ${disabled ? 'disabled' : 'changed nothing'}; of the whole mark: "אבשהו", the reference gone`
  })

  await check('notebook: a note holding fields: typed beside, deleted, undone, a field\'s text split by Enter (page and docx)', async () => {
    const title = 'מחברת שדות'
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
    const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    const run = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`
    const begin = (code, attributes = '') => `<w:r><w:fldChar w:fldCharType="begin"${attributes}/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>`
    const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    const page1 = begin('PAGE', ' w:fldLock="1"') + run('7') + end, cited = begin('ADDIN Cited 1')
    await openWrittenNotebook(BOOK_ID + 4, title, {
      '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${main}.document.main+xml"/><Override PartName="/word/footnotes.xml" ContentType="${main}.footnotes+xml"/></Types>`,
      '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relationships}/officeDocument" Target="word/document.xml"/></Relationships>`,
      'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relationships}/footnotes" Target="footnotes.xml"/></Relationships>`,
      'word/document.xml': `${head}<w:document ${W}><w:body><w:p><w:r><w:t>text with a note</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p><w:sectPr/></w:body></w:document>`,
      'word/footnotes.xml': `${head}<w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>${run(' aa ')}${page1}</w:p><w:p>${run('aa ')}${cited}${run('cdef')}${end}${run(' bb')}</w:p></w:footnote></w:footnotes>`,
    })
    await waitFor('the notebook with the note drawn', async () => (await pageParagraphs(page)).includes('text with a note'), 30_000)
      .catch(async (e) => { throw new Error(`${e.message}: page ${JSON.stringify(await pageParagraphs(page))}`) })
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('the continuous view drawn', async () => !(await page.evaluate(() => !!document.querySelector('.paged-block[data-block]'))) && (await pageParagraphs(page)).includes('text with a note'), 15_000)
    await page.locator('[data-fast-doc-view-text-root]:visible .note-reference').last().click()
    await page.locator(NOTE_FIELD).waitFor({ timeout: 10_000 })
    await page.waitForFunction((field) => document.activeElement?.matches(field), NOTE_FIELD, { timeout: 10_000 })
    /** The note's paragraphs, a field as [field], the note's number left out. */
    const noteText = () => page.evaluate((field) => [...document.querySelector(field)?.children ?? []].map((paragraph) => {
      const copy = paragraph.cloneNode(true)
      for (const mark of copy.querySelectorAll('.note-mark')) mark.remove()
      for (const one of copy.querySelectorAll('.field-object')) one.replaceWith('[field]')
      return copy.textContent.replace(/\u200b/g, '').replace(/\u00a0/g, ' ').trim()
    }).join('|'), NOTE_FIELD)
    const reads = (what, want) => waitFor(what, async () => (await noteText()) === want, 10_000)
      .catch(async (e) => { throw new Error(`${e.message}: "${await noteText()}", want "${want}"; ${await page.evaluate((field) => document.querySelector(field)?.innerHTML, NOTE_FIELD)}`) })
    await reads('the note with its fields', 'aa [field]|aa cdef bb')
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('End')
    await page.keyboard.type('XY', { delay: 15 })
    await reads('typed right after the field', 'aa [field]XY|aa cdef bb')
    const sent = () => waitFor('the note\'s typing in the document', async () => (await fdv())?.noteEditorSettled === true && (await fdv())?.editorIdle === true, 10_000)
    await sent()                                            // the deletes are steps of their own
    for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace')
    await reads('the letters, then the field whole, deleted', 'aa|aa cdef bb')
    for (let i = 0; i < 4 && (await noteText()) !== 'aa [field]XY|aa cdef bb'; i++) { await page.keyboard.press('Control+z'); await sent() }
    await reads('undone: the field and the letters again', 'aa [field]XY|aa cdef bb')
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Home')
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Z', { delay: 15 })
    await reads('Enter in a field\'s text, a key right after it', 'aa [field]XY|aa cd|Zef bb')
    await shot('30-note-fields')
    await sent()
    await page.keyboard.press('Escape')
    await page.locator(NOTE_FIELD).waitFor({ state: 'detached', timeout: 10_000 })
    const saved = (await saveAndReadDocx(page, waitFor, path.join(folder, `${title}.docx`))).footnotesXml.replace(/ \/>/g, '/>')
    if (!saved.includes('Zef')) throw new Error(`saved: ${saved}`)
    const note = saved.slice(saved.indexOf('w:id="1"')), paragraphs = note.split('</w:p>')
    if (!paragraphs[0].includes(page1) || !/XY<\/w:t><\/w:r>$/.test(paragraphs[0])) throw new Error(`the PAGE field is not as it was, or the letters not after it: ${note}`)
    if (!paragraphs[1].endsWith(cited + run('cd')) || !paragraphs[2].includes(`Zef</w:t></w:r>${end}`) || (note.match(/"begin"/g) ?? []).length !== 2 || (note.match(/"end"/g) ?? []).length !== 2)
      throw new Error(`the split field is not one field over two paragraphs: ${note}`)
    return 'PAGE (locked) kept byte for byte, deleted whole and undone; an ADDIN field split by Enter is one field over two paragraphs'
  })

  await check('notebook: Enter on an empty list item that ends a section: out of the list, the section break stays in it (page, undo, docx)', async () => {
    const title = 'מחברת מקטע'
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
    const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    const section = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>'
    const item = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'
    await openWrittenNotebook(BOOK_ID + 2, title, {
      '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${main}.document.main+xml"/><Override PartName="/word/numbering.xml" ContentType="${main}.numbering+xml"/></Types>`,
      '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relationships}/officeDocument" Target="word/document.xml"/></Relationships>`,
      'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relationships}/numbering" Target="numbering.xml"/></Relationships>`,
      'word/numbering.xml': `${head}<w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
      'word/document.xml': `${head}<w:document ${W}><w:body><w:p><w:pPr>${item}<w:bidi/></w:pPr><w:r><w:t>לפני המעבר</w:t></w:r></w:p><w:p><w:pPr>${item}<w:bidi/>${section}</w:pPr></w:p><w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>אחרי המעבר</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`,
    })
    /** The notebook's rows around the break: text, label (null: none), whether the row draws the section break; the caret's row marked. */
    const rows = () => page.evaluate(() => {
      const all = [...document.querySelectorAll('[data-index]')].filter((row) => row.offsetParent)
      const from = all.findIndex((row) => row.textContent.includes('לפני המעבר'))
      const anchor = getSelection().anchorNode
      return from < 0 ? null : all.slice(from).map((row) => {
        const root = row.querySelector('[data-fast-doc-view-text-root]')
        const copy = root?.cloneNode(true)
        for (const locked of copy?.querySelectorAll('[contenteditable="false"], .list-marker') ?? []) locked.remove()
        return { text: (copy?.textContent ?? '').replace(/\u200b/g, '').trim(), label: row.querySelector('.list-marker')?.textContent.trim() ?? null, break: !!row.querySelector('.section-break'), caret: row.contains(anchor) }
      }).slice(0, 4)
    })
    /** What the ribbon's list button shows for the caret's paragraph: pressed in a list item, by the file (its number may not be drawn). */
    const inList = () => page.evaluate(() => [...document.querySelectorAll('[data-test="ribbon-list"]')].find((button) => button.offsetParent)?.getAttribute('aria-pressed') ?? null)
    /** The paragraph that ends the section: its text, and no label unless something is in it; the caret in it, in the list or not. */
    const want = async (what, { listed, text = '', label = null }) => {
      let last = null, idle = null, pressed = null
      await waitFor(what, async () => {
        last = await rows()
        idle = (await fdv())?.editorIdle
        pressed = await inList()
        return last && idle === true && pressed === String(listed) && last[0].label === '1.' && last[1]?.text === text && last[1].break && last[1].label === label && last[1].caret
          && last[2]?.text === 'אחרי המעבר' && !last[2].break
      }, 15_000).catch((e) => { throw new Error(`${e.message}: idle ${idle}, list button ${pressed}, rows ${JSON.stringify(last)}, trail ${trail.slice(-25).join(' | ')}`) })
    }
    const seen = async () => JSON.stringify({ paragraphs: await pageParagraphs(page), rows: await rows(), pages: await page.evaluate(() => document.querySelectorAll('.paged-block[data-block]').length) })
    // drawn first: the view switch is the shown notebook's own (a notebook opens in the Pages view)
    await waitFor('the section notebook drawn', async () => (await pageParagraphs(page)).includes('לפני המעבר'), 30_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${await seen()}`) })
    const trail = []
    page.on('console', (message) => { if (message.text().includes('[edit-trail]')) trail.push(message.text().slice(13, 260)) })
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('its continuous view drawn', async () => (await rows())?.length >= 3, 30_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${await seen()}`) })
    await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = true })
    await closeBanner()
    await page.locator('[data-test="ribbon-tab-home"]:visible').first().click()
    await waitFor("the ribbon's list button shown", async () => (await inList()) !== null, 10_000)
    /** A click on the empty item's own line (`p`), or on its break's line (the caret is then beside the paragraph). */
    const clickOn = async (part) => {
      const at = await page.evaluate((selector) => {
        const all = [...document.querySelectorAll('[data-index]')].filter((row) => row.offsetParent)
        const root = all[all.findIndex((row) => row.textContent.includes('לפני המעבר')) + 1].querySelector('[data-fast-doc-view-text-root]')
        const box = root.getBoundingClientRect(), line = root.querySelector(selector).getBoundingClientRect()
        return { x: box.left + box.width / 2, y: line.top + line.height / 2 }
      }, part)
      await page.mouse.click(at.x, at.y)
      await want(`${part} clicked: the caret in the empty item, no number shown on it (Word)`, { listed: true })
    }
    // a letter in it: it is counted now
    await clickOn('p')
    await page.keyboard.type('א')
    await want('a letter typed in the empty item: its number shown', { listed: true, text: 'א', label: '2.' })
    await page.keyboard.press('Control+z')
    await want('undo: the letter and the number gone', { listed: true })
    for (const part of ['p', '.section-break']) {
      await clickOn(part)
      await page.keyboard.press('Enter')
      await want(`${part} clicked, Enter: no list item, the break in the same paragraph, no paragraph added`, { listed: false })
      await page.keyboard.press('Control+z')
      await want('undo: the item again, without a number', { listed: true })
    }
    await page.keyboard.press('Control+y')
    await want('redo', { listed: false })
    await page.evaluate(() => { window.__khTest.settingsStore.fastDocViewFormatBar = false })
    const saved = (await saveAndReadDocx(page, waitFor, path.join(folder, `${title}.docx`))).documentXml
    if ((saved.match(/<w:numPr>/g) ?? []).length !== 1) throw new Error(`saved: ${saved}`)
    const paragraphs = saved.split('</w:p>')
    if (paragraphs.length !== 4 || !paragraphs[1].includes(section) || paragraphs[0].includes('sectPr') || paragraphs[2].includes('sectPr')) throw new Error(`the section break is not where it was: ${saved}`)
    return 'no number on the empty item, "2." with a letter in it; Enter took it out of the list in place; its section break stayed in page, undo, redo and docx'
  })

  await check('notebook: the reader far from the caret keeps their place: an Enter as the Pages view is switched to, back, another tab and back', async () => {
    const title = 'מחברת מקום', count = 400, far = 300, edited = 20
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    const text = (n) => `פסקה מספר ${n} כאן`
    await openWrittenNotebook(BOOK_ID + 3, title, {
      '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
      '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
      'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${Array.from({ length: count }, (_, n) => `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>${text(n)}</w:t></w:r></w:p>`).join('')}<w:sectPr/></w:body></w:document>`,
    })
    await waitFor('the notebook drawn', async () => (await pageParagraphs(page)).includes(text(0)), 30_000)
    const id = await page.evaluate(() => window.__khTest.tabStore.activeTabId)
    /** The middle of the paragraph with this text when it (or its page's top) is on the screen, else null. */
    const onScreen = (wanted) => onTheScreen(page, { text: wanted, byPage: true })
    const shown = async (what, n) => waitFor(`${what}: paragraph ${n} on the screen`, () => onScreen(text(n)), 20_000)
      .catch(async (e) => { throw new Error(`${e.message}; on the screen: ${await screenNow(page)}`) })
    let place = far
    const stays = async (what) => {
      await shown(what, place)
      await settle()
      await sleep(500)
      if (!await onScreen(text(place))) throw new Error(`${what}: the reader's place was left for ${await screenNow(page)}`)
    }
    const goTo = async (n) => { await page.evaluate((block) => { void window.__fastDocViewTest.scrollToBlock(block) }, n); return shown('scrolled', n) }
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await settle()
    const at = await goTo(edited)
    await settle()
    await page.mouse.click(at.x, at.y)
    await settle()
    await goTo(far)
    await settle()
    // the Pages view opens where the reader was at the switch: at the caret's paragraph if the Enter brought it into the view already
    const blocks = (await fdv()).blockCount      // (one more than the paragraphs: the section's own)
    const { first: seen } = await enterAndInItsTurn(page, { pages: true })
    place = Number(/\d+/.exec(seen?.text ?? '')?.[0] ?? NaN)
    if (Number.isNaN(place)) throw new Error(`no paragraph on the screen at the switch: ${JSON.stringify(seen)}`)
    const opened = place
    await stays('the Pages view opened in the turn of an Enter far above')
    if ((await fdv()).blockCount !== blocks + 1) throw new Error(`no Enter was made: ${blocks} blocks, then ${(await fdv()).blockCount}`)
    // with a jump in it, in the same turn: the caret of the Enter is put a moment later, when there is no Pages view yet, and does not
    // say where that opens
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await settle()
    const again = await goTo(edited)
    await settle()
    await page.mouse.click(again.x, again.y)
    await settle()
    // (one Enter above it: paragraph `far` is block far + 1, and with this one far + 2)
    await enterAndInItsTurn(page, { pages: true, block: far + 2 })
    place = far
    await stays('the Pages view and a jump in it, in the turn of an Enter')
    if ((await fdv()).blockCount !== blocks + 2) throw new Error(`no second Enter was made: ${blocks} blocks, then ${(await fdv()).blockCount}`)
    // the Pages view opens at the top of the reader's page (openingPosition): the paragraph there is the place from now on
    const topText = (JSON.parse(await screenNow(page)).first ?? [])[1] ?? ''
    place = Number(/\d+/.exec(topText)?.[0] ?? NaN)
    if (!(place <= far && place > far - 80)) throw new Error(`the page of paragraph ${far} is not at the top: ${await screenNow(page)}`)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await stays('back in the continuous view')
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
    await stays('the Pages view again')
    // another tab and back: the page comes up anew at the saved place
    await page.evaluate(() => window.__khTest.tabStore.openTab({ route: '/user-space', title: 'x' }))
    await waitFor('the notebook left', () => page.evaluate(() => !document.querySelector('.paged-page')), 30_000)
    await page.evaluate((one) => { window.__khTest.tabStore.activeTabId = one }, id)
    await stays('the notebook opened again')
    return `paragraph ${far}'s page stayed on the screen (paragraph ${place} at its top), the caret in paragraph ${edited}; switched at paragraph ${opened} in the turn of an Enter`
  })

  await check('notebook: a word an IME composes after an Enter and a scroll away goes in the new paragraph, never loose in the view', async () => {
    const title = 'מחברת הרכבה', count = 200, edited = 5, word = 'שלום'
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    const text = (n) => `שורה מספר ${n} כאן`
    await openWrittenNotebook(BOOK_ID + 5, title, {
      '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
      '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
      'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${Array.from({ length: count }, (_, n) => `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>${text(n)}</w:t></w:r></w:p>`).join('')}<w:sectPr/></w:body></w:document>`,
    })
    await waitFor('the notebook drawn', async () => (await pageParagraphs(page)).includes(text(0)), 30_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await settle()
    const blocks = (await fdv()).blockCount
    const session = await page.context().newCDPSession(page)
    const compose = async () => {
      for (let to = 1; to <= word.length; to++) await session.send('Input.imeSetComposition', { text: word.slice(0, to), selectionStart: to, selectionEnd: to })
      // the paragraphs it is drawn in while it is composed
      const within = await page.evaluate((part) => [...document.querySelectorAll('[data-fast-doc-view-text-root]')].filter((root) => root.textContent.includes(part))
        .map((root) => ({ block: Number(root.closest('[data-index]')?.dataset.index), text: root.textContent })), word)
      await session.send('Input.insertText', { text: word })
      return within
    }
    /** Text in the view that is in no row. */
    const loose = () => page.evaluate(() => {
      const view = [...document.querySelectorAll('.windowed-scroller-viewport:has([data-fast-doc-view-text-root])')].find((one) => one.offsetParent !== null)
      const found = [], walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.data.trim() && !node.parentElement.closest('.windowed-scroller-row')) found.push(node.data)
      return found
    })
    // at once, and when the wait for it is over (the caret stands in no paragraph)
    for (const [when, wait] of [['at once', 0], ['a moment later', 1500]]) {
      await page.evaluate(() => { void window.__fastDocViewTest.scrollToBlock(0) })
      await settle()
      const at = await onTheScreen(page, { text: text(edited) })
      if (!at) throw new Error(`${when}: paragraph ${edited} is not on the screen: ${await screenNow(page)}`)
      await page.mouse.click(at.x, at.y)
      await page.keyboard.press('End')
      await settle()
      await enterAndInItsTurn(page, { down: 20_000 })
      if (wait > 0) await sleep(wait)
      const within = await compose()
      // the new paragraph is drawn in the Enter's own turn: the word is composed in it, or in no paragraph when its row is not shown by then
      if (within.length > 1 || within.some((one) => one.block !== edited + 1 || one.text !== word)) throw new Error(`${when}: composed in ${JSON.stringify(within)}`)
      const shown = () => onTheScreen(page, { block: edited + 1 })
      await waitFor(`${when}: the word composed in its own paragraph, on the screen`, async () => (await shown())?.text === word, 10_000)
        .catch(async (e) => { throw new Error(`${e.message}; paragraphs with it: ${JSON.stringify((await pageParagraphs(page)).filter((one) => one.includes(word)))}; on the screen: ${await screenNow(page)}; loose: ${JSON.stringify(await loose())}`) })
      await settle()
      const left = await loose()
      if (left.length > 0) throw new Error(`${when}: text in no paragraph: ${JSON.stringify(left)}`)
      const around = (await pageParagraphs(page)).filter((one) => one.includes(word))
      if (around.length !== 1 || around[0] !== word) throw new Error(`${when}: the word is in ${JSON.stringify(around)}`)
      for (let step = 0; step < 4 && (await fdv()).blockCount !== blocks; step++) { await page.keyboard.press('Control+z'); await settle() }
      if ((await fdv()).blockCount !== blocks) throw new Error(`${when}: not undone: ${(await fdv()).blockCount} paragraphs`)
    }
    return `composed at once and 1.5 s after the scroll: in paragraph ${edited + 1} both times, none loose`
  })

  part('breaks')
  await check('notebook: keys beside a page or column break inside a paragraph, and at a page\'s first line (both views)', async () => {
    await openWrittenNotebook(BOOK_ID + 3, 'מחברת מעבר עמוד', BREAK_NOTEBOOK)
    await waitFor('the notebook with breaks drawn', async () => (await pageParagraphs(page)).includes('abcdefgh'), 30_000)
      .catch(async (e) => { throw new Error(`${e.message}: page ${JSON.stringify(await pageParagraphs(page))}`) })
    return checkBreakKeys(page, waitFor)
  })

  await check('notebook: keys beside a tracked insertion and a content control (both views)', async () => {
    const title = 'מחברת הוספה'
    await openWrittenNotebook(BOOK_ID + 7, title, NESTED_NOTEBOOK)
    await waitFor('the notebook with an insertion drawn', async () => (await page.locator('[data-fast-doc-view-text-root]:visible').allTextContents()).some((text) => text.includes('ab new cd')), 30_000)
      .catch(async (e) => { throw new Error(`${e.message}: page ${JSON.stringify(await pageParagraphs(page))}`) })
    const nested = path.join(folder, `${title}.docx`)
    return checkNestedKeys(page, waitFor, () => readDocx(nested).documentXml, async () => (await saveAndReadDocx(page, waitFor, nested)).documentXml)
  })

  part('every')
  await check('notebook: no console errors', async () => {
    // the spelling check is another part's: whether this machine has the dictionary is asked here
    if (!noDictionary && consoleErrors.some((e) => /no spell checking dictionary/i.test(e)))
      noDictionary = await call('spellCheck', { language: 'he', texts: ['בדיקה'] }).then(() => false, (e) => /no spell checking dictionary/i.test(e.message))
    const errors = consoleErrors.filter((e) => !noise(e))
    if (errors.length) throw new Error(errors.join(' | '))
    return 'none'
  })
}
