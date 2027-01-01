/**
 * `file-changed` scenario of both rigs: a file open for editing is written by another program while the caret stands in it; then letters are typed, slowly and at once. They all go in the
 * paragraph the caret was in, wherever that is now, or none does and the user is told that they were not written; never in another one. With unsaved edits the user is asked at Ctrl+S and takes
 * the other program's version (VS Code: a file read again comes as edits between the lines that are
 * the same at its start and its end, modelService.ts updateModel, _computeEdits, and the cursor is tracked through them).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readDocx, writeDocxParts } from './docx-files.mjs'
import { inWindowOfApp } from './windows-of-app.mjs'

const textsOf = (name) => JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'i18n', 'locales', 'he', name), 'utf8'))
const NOTEBOOKS = textsOf('notebooks.json'), SAVE_AS = textsOf('fastDocView.json').saveFile.saveAs
const NOT_WRITTEN = NOTEBOOKS.changedMeanwhile, NOT_MADE = [NOT_WRITTEN, NOTEBOOKS.keysDropped.split(' | ')[0], ...[2, 3, 4, 5].map((count) => NOTEBOOKS.keysDropped.split(' | ')[1].replace('{count}', count))]
/** A paragraph on its page. */
const PAGED_ROWS = '.paged-page:not([data-retiring]) .paged-block[data-block]:visible', pagedRow = (at) => `.paged-page:not([data-retiring]) .paged-block[data-block="${at}"]:visible`
const WAS = ['alfa', 'beta', 'gama one', 'delta two', 'same', 'same', 'zeta'], AT = 3
/** `at`: the caret's paragraph and letters before it; `now`: the file after the other program; `right`: the file after Q and R; null: they are in no paragraph, and told. */
/** What was done before, and the letters' time apart. `unsaved`: a letter typed in the first paragraph, not saved: asked at Ctrl+S, the file's version taken. */
const WAYS = [{ name: '', gap: 700 }, { name: ', a letter typed and saved before', isTyped: true, gap: 700 }, { name: ', letters fast', gap: 120 }, { name: ', letters at once', gap: 0 }, { name: ', an edit not saved', isUnsaved: true, gap: 700 },
  // (with nothing unsaved the page reads the file again by itself, some 300 ms after the change: useFastDocViewFileWatch.ts)
  { name: ', read again before the letters', isReadFirst: true, gap: 700 }, { name: ', letters as it is read again', isAsRead: true, gap: 0 },
  { name: ', a letter taken back, read again before the letters', isTakenBack: true, isReadFirst: true, gap: 700 }, { name: ', a letter taken back, letters fast', isTakenBack: true, gap: 120 }]
const CASES = [
  { name: 'a paragraph above', now: ['new', ...WAS], right: ['new', 'alfa', 'beta', 'gama one', 'delQRta two', 'same', 'same', 'zeta'] },
  { name: 'a paragraph above and one below', now: ['new', ...WAS, 'last'], right: ['new', 'alfa', 'beta', 'gama one', 'delQRta two', 'same', 'same', 'zeta', 'last'] },
  { name: 'a paragraph above, the two beside it changed', now: ['new', 'alfa', 'beta', 'gama one too', 'delta two', 'same too', 'same', 'zeta'], right: null },
  { name: 'a paragraph gone above', now: WAS.slice(1), right: ['beta', 'gama one', 'delQRta two', 'same', 'same', 'zeta'] },
  { name: 'a paragraph below', now: [...WAS, 'last'], right: ['alfa', 'beta', 'gama one', 'delQRta two', 'same', 'same', 'zeta', 'last'] },
  { name: 'its own words changed, before the caret', now: WAS.map((one) => one === 'delta two' ? 'my delta two' : one), right: WAS.map((one) => one === 'delta two' ? 'my delQRta two' : one) },
  { name: 'its paragraph gone', now: WAS.filter((one) => one !== 'delta two'), right: null },
  { name: 'one of two alike, a paragraph above', at: 4, now: ['new', ...WAS], right: ['new', 'alfa', 'beta', 'gama one', 'delta two', 'samQRe', 'same', 'zeta'] },
  { name: 'nothing changed in it, saved again', now: WAS, right: WAS.map((one) => one === 'delta two' ? 'delQRta two' : one) },
]

/** `isPaged`: the rows of one caret in one window, in the Pages view; the other checks set their own views and run once, without it. */
export async function runFileChanged({ page, check: checkNamed, waitFor, root, log, connectAgain, isPaged = false }) {
  const IN_WINDOWS = /another window|window of its own|Ctrl\+S|Save As/
  const check = (name, ...rest) => isPaged ? IN_WINDOWS.test(name) ? undefined : checkNamed(name.replace('file changed:', 'file changed, Pages view:'), ...rest) : checkNamed(name, ...rest)
  const ROWS = isPaged ? PAGED_ROWS : '[data-index]:visible [data-fast-doc-view-text-root]', rowAt = (at) => isPaged ? pagedRow(at) : `[data-index="${at}"]:visible [data-fast-doc-view-text-root]`
  await page.evaluate((isPaged) => { window.__isPaged = isPaged }, isPaged)
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const write = (file, texts) => writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${texts.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
  })
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  /** Before the view is set: the page takes up its tab's own view as it comes (FastDocViewPage.vue, openingLook), after its editor says it is idle, and a view set sooner is gone again. */
  const isDrawn = () => waitFor('its text drawn', () => page.evaluate(() => [...document.querySelectorAll('[contenteditable="true"] [data-fast-doc-view-text-root]')].some((one) => one.offsetParent !== null)), 30_000)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  for (const [index, { name, at = AT, now, right }] of CASES.entries()) for (const [way, { name: how, isTyped, isUnsaved, isReadFirst, isAsRead, isTakenBack, gap }] of WAYS.entries()) await check(`file changed: ${name}${how}`, async () => {
    const file = path.join(root, `file-changed-${index}-${way}.docx`)
    write(file, WAS)
    await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
    await isDrawn()
    await waitFor('the messages of the check before gone', () => page.evaluate(() => { document.querySelector('.toast-text')?.click(); return !document.querySelector('.toast-text') }), 15_000)
    await page.evaluate(() => {
      window.__fastDocViewTest.setPagesView(window.__isPaged)
      window.__told = []
      // (a message put in place of another one: its text alone changes)
      window.__toldBy ??= new MutationObserver((records) => { for (const { type, target, addedNodes } of records) for (const node of type === 'characterData' ? [target] : addedNodes) {
        const text = ((node.nodeType === Node.TEXT_NODE ? node.parentElement?.closest('.toast-text') : node.querySelector?.('.toast-text') ?? node.closest?.('.toast-text')))?.textContent
        if (text) window.__told.push(text.trim())
      } })
      window.__toldBy.observe(document.body, { childList: true, subtree: true, characterData: true })
    })
    const roots = page.locator(ROWS)
    await waitFor('the rows', async () => (await roots.count()) >= WAS.length, 30_000)
    if (isUnsaved) {
      await page.locator(rowAt(0)).first().click({ position: { x: 3, y: 5 } })
      await page.keyboard.press('Home')
      await page.keyboard.press('x')
      await waitFor('the letter in the edits', async () => (await state())?.editorIdle === true && !(await state()).unacknowledgedDraws, 20_000)
    }
    await page.locator(rowAt(at)).first().click({ position: { x: 3, y: 5 } })
    await page.keyboard.press('Home')
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
    if (isTakenBack) {      // (a letter and its undo: nothing to save, the steps are there)
      await page.keyboard.press('x')
      await page.keyboard.press('Control+z')
      await waitFor('it is taken back', async () => (await state())?.editorIdle === true && !(await state()).unacknowledgedDraws, 20_000)
    }
    if (isTyped) {      // (a letter typed and taken out again: the text as it was, the caret where typing left it)
      await page.keyboard.press('x')
      await page.keyboard.press('Backspace')
      await page.keyboard.press('Control+s')
      await waitFor('the save', async () => (await state())?.isSaved === true, 20_000)
    }
    await page.waitForTimeout(400)
    write(file, now)
    await page.waitForTimeout(isAsRead ? 300 + 15 * index : 400)
    if (isReadFirst && now !== WAS) await waitFor('the new text by itself', async () => JSON.stringify(await roots.allTextContents()) === JSON.stringify(now) && (await state())?.editorIdle === true, 20_000)
    if (isUnsaved) {
      const asked = page.waitForEvent('dialog', { timeout: 20_000 })
      const pressed = page.keyboard.press('Control+s')      // (not awaited first: the question may be up before the key's end, and holds the page)
      await (await asked).dismiss()      // (the file's version is taken)
      await pressed
      await waitFor('that version shown', async () => { const shown = await roots.allTextContents(); return JSON.stringify(shown) === JSON.stringify(now) && (await state())?.editorIdle === true }, 20_000)
    }
    const keys = right ? ['Q', 'R'] : ['Q', 'R', 'S']
    for (const key of keys) { await page.keyboard.press(key); if (gap) await page.waitForTimeout(gap) }
    await waitFor('the edits made', async () => { const one = await state(); return one?.editorIdle === true && !one.editorPendingInputs && !one.unacknowledgedDraws }, 60_000)
    await page.keyboard.press('Control+s')
    await waitFor('the save', async () => (await state())?.isSaved === true, 20_000).catch(() => {})
    await page.waitForTimeout(500)
    const inFile = readDocx(file).paragraphs, shown = await roots.allTextContents(), told = await page.evaluate(() => window.__told)
    log(`${name}: file ${JSON.stringify(inFile)}, told ${JSON.stringify(told)}`)
    const wanted = right ?? now
    if (JSON.stringify(inFile) !== JSON.stringify(wanted) || JSON.stringify(shown) !== JSON.stringify(wanted)) throw new Error(`wanted ${JSON.stringify(wanted)}, the file ${JSON.stringify(inFile)}, the page ${JSON.stringify(shown)}, told ${JSON.stringify(told)}`)
    if (told.includes(NOT_WRITTEN) !== !right) throw new Error(`the letters are ${right ? 'in the text' : 'in no paragraph'}, told ${JSON.stringify(told)}`)
    return right ? inFile.find((text) => text.includes('R')) : 'none, told'
  }, 120_000)

  // an Enter still on its way when the file is read again, letters behind it: the file has not that paragraph yet
  const HALVES = { 'Enter Q R': ['del', 'QRta two'], 'Q Enter R': ['delQ', 'Rta two'], 'Enter Enter Q': ['del', '', 'Qta two'], 'End Enter Q R': ['delta two', 'QR'], 'Enter Q ArrowUp Home R': ['Rdel', 'Qta two'] }
  const ABOVE = { 'a paragraph above': ['new', ...WAS], 'a paragraph gone above': WAS.slice(1), 'a paragraph below': [...WAS, 'last'], 'nothing changed, saved again': WAS }
  for (const [name, now] of Object.entries(ABOVE)) await check(`file changed: ${name}, an Enter and letters pressed right after`, async () => {
    const wrong = []
    for (const [keys, halves] of Object.entries(HALVES)) for (const gap of [0, 40, 250]) {
      const file = path.join(root, `file-enter-${wrong.length}-${Date.now()}.docx`)
      write(file, WAS)
      await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
      await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
      await isDrawn()
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(window.__isPaged))
      const roots = page.locator(ROWS)
      await waitFor('the rows', async () => (await roots.count()) >= WAS.length, 30_000)
      await page.locator(rowAt(AT)).first().click({ position: { x: 3, y: 5 } })
      await page.keyboard.press('Home')
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
      await page.waitForTimeout(400)
      write(file, now)
      for (const key of keys.split(' ')) { await page.keyboard.press(key); if (gap) await page.waitForTimeout(gap) }
      await waitFor('the edits made', async () => { const one = await state(); return one?.editorIdle === true && !one.editorPendingInputs && !one.unacknowledgedDraws }, 60_000)
      await page.keyboard.press('Control+s')
      await waitFor('the save', async () => (await state())?.isSaved === true, 20_000).catch(() => {})
      await page.waitForTimeout(400)
      const inFile = readDocx(file).paragraphs, shown = await roots.allTextContents(), wanted = now.flatMap((one) => one === 'delta two' ? halves : one)
      if (JSON.stringify(inFile) !== JSON.stringify(wanted) || JSON.stringify(shown.map((one) => one.replace(/\u200b/g, ''))) !== JSON.stringify(wanted)) wrong.push(`${keys}, ${gap} ms: the file ${JSON.stringify(inFile)}, the page ${JSON.stringify(shown)}`)
    }
    if (wrong.length) throw new Error(`${wrong.length} of ${Object.keys(HALVES).length * 3} wrong:\n      ${wrong.join('\n      ')}`)
    return `${Object.keys(HALVES).length * 3} times`
  }, 170_000)

  /** From here on a file opens after `__slowOpen` ms. */
  const slowOpens = () => page.evaluate(() => {
    if (window.__slowOpen !== undefined) return
    window.__slowOpen = 0
    const real = window.fetch, asks = (body) => { try { return new TextDecoder('latin1').decode(body).includes('fastDocViewOpen') } catch { return false } }
    window.fetch = async (input, init) => { if (window.__slowOpen && asks(init?.body)) await new Promise((go) => setTimeout(go, window.__slowOpen)); return real(input, init) }
  })
  // the caret goes to other paragraphs by the keys before the page has read the file again: what is typed there is in the paragraph it was typed in, or in none and told
  const GONE = [['Q ArrowUp ArrowUp Home ArrowRight Enter ArrowDown Home R', { beta: ['b', 'eta'], 'gama one': ['Rgama one'], 'delta two': ['delQta two'] }], ['Q ArrowUp Home ArrowRight Enter R', { 'gama one': ['g', 'Rama one'], 'delta two': ['delQta two'] }]]
  await check('file changed: a paragraph above, arrows to other paragraphs, an Enter and letters there: each in its own, or in none and told', async () => {
    await slowOpens()
    const wrong = [], now = ['new', ...WAS]
    let refused = 0
    for (const [keys, changed] of GONE) for (const slow of [0, 700]) for (const gap of [0, 20, 60]) {
      const what = `${keys}, ${gap} ms${slow ? ', the file opened slowly' : ''}`, file = path.join(root, `file-gone-${Date.now()}.docx`)
      write(file, WAS)
      await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
      await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
      await isDrawn()
      await page.evaluate(() => {
        window.__fastDocViewTest.setPagesView(window.__isPaged)
        window.__toldGone = []
        window.__toldGoneBy ??= new MutationObserver(() => { for (const one of document.querySelectorAll('.toast-text')) window.__toldGone.push(one.textContent.trim()) })
        window.__toldGoneBy.observe(document.body, { childList: true, subtree: true, characterData: true })
      })
      await waitFor('the rows', async () => (await page.locator(ROWS).count()) >= WAS.length, 30_000)
      await page.locator(rowAt(AT)).first().click({ position: { x: 3, y: 5 } })
      await page.keyboard.press('Home')
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
      await page.waitForTimeout(400)
      await waitFor('the messages before gone', () => page.evaluate(() => { document.querySelector('.toast-text')?.click(); return !document.querySelector('.toast-text') }), 15_000)
      await page.evaluate((slow) => { window.__toldGone = []; window.__slowOpen = slow }, slow)
      write(file, now)
      for (const key of keys.split(' ')) { await page.keyboard.press(key); if (gap) await page.waitForTimeout(gap) }
      await waitFor('the edits made', async () => { const one = await state(); return one?.editorIdle === true && !one.editorPendingInputs && !one.unacknowledgedDraws }, 60_000)
      const told = await page.evaluate(() => { window.__slowOpen = 0; return window.__toldGone })
      await page.keyboard.press('Control+s')
      await waitFor('the save', async () => (await state())?.isSaved === true, 20_000).catch(() => {})
      await page.waitForTimeout(400)
      // each paragraph as it was, as its keys make it, or with some of them refused
      const inFile = readDocx(file).paragraphs, left = [...inFile]
      let missing = 0
      const isRight = now.every((text) => {
        const made = changed[text], unlettered = made?.map((one) => one.replace(/[QR]/, ''))
        if (made && JSON.stringify(left.slice(0, made.length)) === JSON.stringify(made)) { left.splice(0, made.length); return true }
        if (made) missing++
        if (made && JSON.stringify(left.slice(0, made.length)) === JSON.stringify(unlettered)) { left.splice(0, made.length); return true }
        return left.shift() === text
      }) && left.length === 0
      if (!isRight || (missing > 0 && !told.some((one) => NOT_MADE.includes(one)))) wrong.push(`${what}: ${JSON.stringify(inFile)}, told ${JSON.stringify([...new Set(told)])}`)
      else if (missing > 0) refused++
    }
    if (wrong.length) throw new Error(`${wrong.length} of 12 wrong:\n      ${wrong.join('\n      ')}`)
    return `12 times, ${refused} with something refused and told`
  }, 170_000)

  // arrows into paragraphs alike side by side, or blank: one put in above them, or the first taken out, moves them all, so which is which is known (VS Code: what is the same up to the file's end keeps its cursors, modelService.ts _computeEdits)
  const ALIKE = { 'two alike': ['same', 'same'], 'two blank': ['', ''], 'three blank': ['', '', ''] }
  for (const [name, alike] of Object.entries(ALIKE)) await check(`file changed: a paragraph put in above or the first one gone, arrows into ${name} side by side: the letters in the one they were typed in`, async () => {
    await slowOpens()
    const wrong = [], was = ['alfa', 'beta', 'gama one', 'delta two', ...alike, 'zeta']
    const made = (keys) => {
      const lines = [...was]
      let at = AT, offset = 3
      for (const key of keys) {
        if (key === 'Home') offset = 0
        else if (key === 'ArrowDown' || key === 'ArrowUp') offset = Math.min(offset, lines[at += key === 'ArrowDown' ? 1 : -1].length)
        else { lines[at] = lines[at].slice(0, offset) + key + lines[at].slice(offset); offset++ }
      }
      return lines
    }
    for (const [change, changed] of [['one above', (lines) => ['new', ...lines]], ['the first gone', (lines) => lines.slice(1)]]) for (const slow of [0, 700])
      for (const keys of [['Q', 'Home', 'ArrowDown', 'R'], ['Q', 'ArrowDown', 'Home', 'R', 'S'], ['ArrowDown', 'Home', 'R'], ['Q', 'Home', 'ArrowUp', 'R']]) for (const gap of [0, 20, 60, 150]) {
        const file = path.join(root, `file-alike-${Date.now()}.docx`)
        write(file, was)
        await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
        await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
        await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
        await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
        await isDrawn()
        await page.evaluate(() => window.__fastDocViewTest.setPagesView(window.__isPaged))
        await waitFor('the rows', async () => (await page.locator(ROWS).count()) >= was.length, 30_000)
        await page.locator(rowAt(AT)).first().click({ position: { x: 3, y: 5 } })
        await page.keyboard.press('Home')
        for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
        await page.waitForTimeout(250)
        await page.evaluate((slow) => { window.__slowOpen = slow }, slow)
        write(file, changed(was))
        for (const key of keys) { await page.keyboard.press(key); if (gap) await page.waitForTimeout(gap) }
        await waitFor('the edits made', async () => { const one = await state(); return one?.editorIdle === true && !one.editorPendingInputs && !one.unacknowledgedDraws }, 60_000)
        await page.evaluate(() => { window.__slowOpen = 0 })
        await page.keyboard.press('Control+s')
        await waitFor('the save', async () => (await state())?.isSaved === true, 20_000).catch(() => {})
        await page.waitForTimeout(250)
        const inFile = readDocx(file).paragraphs
        if (JSON.stringify(inFile) !== JSON.stringify(changed(made(keys)))) wrong.push(`${change}${slow ? ', opened slowly' : ''}, ${keys.join(' ')}, ${gap} ms: ${JSON.stringify(inFile)}`)
      }
    if (wrong.length) throw new Error(`${wrong.length} of 64 wrong:\n      ${wrong.join('\n      ')}`)
    return '64 times'
  }, 280_000)

  // one of three alike, an Enter and the Backspace that takes it back on their way as the file is opened again (modelService.ts _computeEdits: what is the same from the start, then from the end): known where it is.
  // One pressed while the file is read is refused and told, and what comes behind it: never made in another paragraph. On a quick machine few are at 40 ms and more
  await check('file changed: a paragraph put in above or the first one gone, in one of three alike End Q Enter Backspace R: the letters in the one they were typed in', async () => {
    const wrong = []
    let refused = 0, late = 0
    for (const text of ['same', '']) for (const isAbove of [true, false]) for (const at of [2, 3, 4]) for (const gap of [0, 20, 30, 40, 60]) {
      const file = path.join(root, `file-three-${Date.now()}.docx`), was = ['alfa', 'beta', text, text, text, 'zeta', 'eta']
      const changed = (lines) => isAbove ? ['new', ...lines] : lines.slice(1), typed = (letters) => JSON.stringify(changed(was.map((line, i) => i === at ? line + letters : line)))
      write(file, was)
      await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
      await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
      await isDrawn()
      await page.evaluate(() => {
        window.__fastDocViewTest.setPagesView(window.__isPaged)
        window.__toldRefused = []
        window.__toldRefusedBy ??= new MutationObserver(() => { for (const one of document.querySelectorAll('.toast-text')) window.__toldRefused.push(one.textContent.trim()) })
        window.__toldRefusedBy.observe(document.body, { childList: true, subtree: true, characterData: true })
      })
      await waitFor('the rows', async () => (await page.locator(ROWS).count()) >= was.length, 30_000)
      await page.locator(rowAt(at)).first().click({ position: { x: 3, y: 5 } })
      await page.waitForTimeout(250)
      await page.evaluate(() => { window.__toldRefused = [] })
      write(file, changed(was))
      for (const key of ['End', 'Q', 'Enter', 'Backspace', 'R']) { await page.keyboard.press(key); if (gap) await page.waitForTimeout(gap) }
      await waitFor('the edits made', async () => { const one = await state(); return one?.editorIdle === true && !one.editorPendingInputs && !one.unacknowledgedDraws }, 60_000)
      await page.waitForTimeout(250)      // (the keys lost are told together, 100 ms after the last: useFastDocViewRefusedKeys.ts tellKeysLost)
      const told = await page.evaluate(() => window.__toldRefused)
      await page.keyboard.press('Control+s')
      await waitFor('the save', async () => (await state())?.isSaved === true, 20_000).catch(() => {})
      await page.waitForTimeout(250)
      const inFile = JSON.stringify(readDocx(file).paragraphs)
      if (inFile === typed('QR')) continue
      const cut = JSON.stringify(changed(was.flatMap((line, i) => i === at ? [`${line}Q`, ''] : [line])))
      if (told.some((one) => NOT_MADE.includes(one)) && [typed(''), typed('Q'), cut].includes(inFile)) { refused++; if (gap >= 40) late++ }
      else wrong.push(`${isAbove ? 'one above' : 'the first gone'}, "${text}", paragraph ${at}, ${gap} ms: ${inFile}, told ${JSON.stringify([...new Set(told)])}`)
    }
    if (wrong.length) throw new Error(`${wrong.length} of 60 wrong, ${refused} refused and told:\n      ${wrong.join('\n      ')}`)
    // (how many go by the machine: none here on Linux, 15 on GitHub's Windows. All but a few: the paragraph is not known, as it once was not)
    if (late > 20) throw new Error(`${late} of the 24 at 40 and 60 ms refused`)
    return `60 times, ${refused} refused and told, ${late} of them at 40 or 60 ms`
  }, 280_000)

  await check('file changed: a paragraph put in above or the first one gone, a letter, Ctrl+Y with nothing to redo or Ctrl+Z, a letter: in their paragraph, or in none and told', async () => {
    const wrong = [], was = ['alfa', 'beta', 'gama', 'delta', 'epsil', 'zeta', 'eta']
    let refused = 0
    for (const keys of ['Q Control+y R', 'Q Control+z R', 'Control+y R']) for (const now of [['new', ...was], was.slice(1)]) for (const gap of [0, 8, 30]) for (const before of [0, 30, 60]) {
      const file = path.join(root, `file-redo-${Date.now()}.docx`), typed = (letters) => JSON.stringify(now.map((line) => line === 'delta' ? line + letters : line))
      write(file, was)
      await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
      await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
      await isDrawn()
      await page.evaluate(() => {
        window.__fastDocViewTest.setPagesView(false)
        window.__toldRefusedBy ??= new MutationObserver(() => { for (const one of document.querySelectorAll('.toast-text')) window.__toldRefused.push(one.textContent.trim()) })
        window.__toldRefusedBy.observe(document.body, { childList: true, subtree: true, characterData: true })
      })
      await waitFor('the messages before gone', () => page.evaluate(() => { document.querySelector('.toast-text')?.click(); window.__toldRefused = []; return !document.querySelector('.toast-text') }), 15_000)
      await waitFor('the rows', async () => (await page.locator('[data-index]:visible [data-fast-doc-view-text-root]').count()) >= was.length, 30_000)
      await page.locator('[data-index="3"]:visible [data-fast-doc-view-text-root]').first().click({ position: { x: 3, y: 5 } })
      await page.keyboard.press('End')
      await page.waitForTimeout(250)
      write(file, now)
      if (before) await page.waitForTimeout(before)
      for (const one of keys.split(' ')) { await page.keyboard.press(one); if (gap) await page.waitForTimeout(gap) }
      await waitFor('the edits made', async () => { const one = await state(); return one?.editorIdle === true && !one.editorPendingInputs && !one.unacknowledgedDraws }, 60_000)
      await page.waitForTimeout(250)
      const told = await page.evaluate(() => window.__toldRefused)
      await page.keyboard.press('Control+s')
      await waitFor('the save', async () => (await state())?.isSaved === true, 20_000).catch(() => {})
      await page.waitForTimeout(200)
      const inFile = JSON.stringify(readDocx(file).paragraphs)
      if (inFile === typed(keys === 'Q Control+y R' ? 'QR' : 'R')) continue
      if (told.some((one) => NOT_MADE.includes(one)) && ['', 'Q'].map(typed).includes(inFile)) refused++
      else wrong.push(`${now.length > was.length ? 'one above' : 'the first gone'}, ${keys}, ${before} ms after it, ${gap} ms: ${inFile}, told ${JSON.stringify([...new Set(told)])}`)
    }
    if (wrong.length) throw new Error(`${wrong.length} of 54 wrong, ${refused} refused and told:\n      ${wrong.join('\n      ')}`)
    return `54 times, ${refused} refused and told`
  }, 280_000)

  // as many paragraphs as before, all moved by one: the caret's is found by its text and both beside it; those changed too, it is not: the letter and the Enter are refused, and with them what is pressed behind them
  await check('file changed: a paragraph above and one less below, an Enter refused, and the Backspace behind it too: no two paragraphs joined', async () => {
    const wrong = [], texts = ['alfa', 'beta', 'gama', 'delta', 'epsil', 'zeta', 'eta']
    let refused = 0
    for (const isBesideOther of [true, false]) for (const isAbove of [true, false]) for (const keys of isBesideOther ? ['End Q Enter Backspace R', 'End Q Enter Delete R'] : ['End Q R']) for (const at of [2, 3, 4]) for (const gap of isBesideOther ? [30, 40, 50] : [0, 20, 40, 100]) {
      const others = texts.map((text, i) => isBesideOther && Math.abs(i - at) === 1 ? `${text} too` : text), now = isAbove ? ['new', ...others.slice(0, -1)] : [...others.slice(1), 'last']
      const file = path.join(root, `file-refused-${Date.now()}.docx`)
      write(file, texts)
      await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
      await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
      await isDrawn()
      await page.evaluate(() => {
        window.__fastDocViewTest.setPagesView(window.__isPaged)
        window.__toldRefused = []
        window.__toldRefusedBy ??= new MutationObserver(() => { for (const one of document.querySelectorAll('.toast-text')) window.__toldRefused.push(one.textContent.trim()) })
        window.__toldRefusedBy.observe(document.body, { childList: true, subtree: true, characterData: true })
      })
      await waitFor('the messages before gone', () => page.evaluate(() => { document.querySelector('.toast-text')?.click(); window.__toldRefused = []; return !document.querySelector('.toast-text') }), 15_000)
      await waitFor('the rows', async () => (await page.locator(ROWS).count()) >= texts.length, 30_000)
      await page.locator(rowAt(at)).first().click({ position: { x: 3, y: 5 } })
      await page.keyboard.press('Home')
      await page.waitForTimeout(300)
      write(file, now)
      for (const key of keys.split(' ')) { await page.keyboard.press(key); await page.waitForTimeout(gap) }
      await waitFor('the edits made', async () => { const one = await state(); return one?.editorIdle === true && !one.editorPendingInputs && !one.unacknowledgedDraws }, 60_000)
      await page.keyboard.press('Control+s')
      await waitFor('the save', async () => (await state())?.isSaved === true, 20_000).catch(() => {})
      await page.waitForTimeout(300)
      // all of them in their paragraph, or it is as the other program wrote it
      const inFile = readDocx(file).paragraphs, text = texts[at], isMade = now.includes(text) && JSON.stringify(inFile) === JSON.stringify(now.map((one) => one === text ? `${text}QR` : one))
      if (!isMade && JSON.stringify(inFile) !== JSON.stringify(now)) wrong.push(`${keys} in ${text}, ${gap} ms: ${JSON.stringify(inFile)}`)
      else if (!isMade && !(await page.evaluate(() => window.__toldRefused)).some((one) => NOT_MADE.includes(one))) wrong.push(`${keys} in ${text}, ${gap} ms: refused, and not told`)
      else if (!isMade && !isBesideOther) wrong.push(`${keys} in ${text}, ${gap} ms: refused, where only its number is another`)
      else if (!isMade) refused++
    }
    if (wrong.length) throw new Error(`${wrong.length} of 60 wrong:\n      ${wrong.join('\n      ')}`)
    return `60 times, ${refused} refused`
  }, 250_000)

  await check('file changed: a paragraph above, a letter here and an Enter in another window at the same time: each in its own paragraph', async () => {
    let refused = 0
    const wrong = [], DELAYS = [0, 30, 60, 90, 120, 160], now = ['new', ...WAS], wanted = ['new', 'al', 'fa', ...WAS.slice(1)].map((one) => one === 'delta two' ? 'delQta two' : one)
    for (const isEnterFirst of [false, true]) for (const delay of DELAYS) {
      const name = `file-both-${isEnterFirst}-${delay}`, file = path.join(root, `${name}.docx`)
      write(file, WAS)
      const open = () => page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); return window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p, windowKey: '' }).id }, file)
      const edited = async () => {
        await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
        await waitFor('its text to edit', async () => (await state())?.isIndexComplete && (await state()).editorIdle === true, 60_000)
        await isDrawn()
        await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
        await waitFor('the rows', async () => (await page.locator('[data-index]:visible [data-fast-doc-view-text-root]').count()) >= WAS.length, 30_000)
      }
      const theirs = await open()
      await edited()
      await page.evaluate((id) => window.__khTest.tabStore.moveTabToWindow(id, null), theirs)
      await inWindowOfApp({ connectAgain, waitFor }, 'the other window', `() => document.title.includes('${name}') && !!document.querySelector('[contenteditable="true"] [data-index="0"] [data-fast-doc-view-text-root]')`, async (other) => {
        await open()
        if (await page.locator('[data-test="edit-file-enable"]:visible').count()) await edited()
        else { await isDrawn(); await page.evaluate(() => window.__fastDocViewTest.setPagesView(false)) }
        const stand = async (where, block, letters) => {
          await where.bringToFront()
          await where.locator(`[data-index="${block}"]:visible [data-fast-doc-view-text-root]`).first().click({ position: { x: 3, y: 5 } })
          await where.keyboard.press('Home')
          for (let i = 0; i < letters; i++) await where.keyboard.press('ArrowRight')
        }
        await stand(other, 0, 2)
        await stand(page, AT, 3)
        await page.waitForTimeout(400)
        // (the message comes in the window that has the focus; without a head each says it has)
        const told = async () => (await Promise.all([page, other].map((where) => where.evaluate(() => window.__toldBoth ?? [])))).flat()
        for (const where of [page, other]) await where.evaluate(() => {
          window.__toldBoth = []
          window.__toldBothBy ??= new MutationObserver(() => { for (const one of document.querySelectorAll('.toast-text')) window.__toldBoth.push(one.textContent.trim()) })
          window.__toldBothBy.observe(document.body, { childList: true, subtree: true, characterData: true })
        })
        write(file, now)
        const keys = [() => page.keyboard.press('Q'), () => other.keyboard.press('Enter')]
        if (isEnterFirst) keys.reverse()
        const first = keys[0]()
        await page.waitForTimeout(delay)
        await Promise.all([first, keys[1]()])
        await page.waitForTimeout(500)
        await waitFor('the edits made', async () => { const one = await state(); return one?.editorIdle === true && !one.editorPendingInputs && !one.unacknowledgedDraws }, 60_000)
        await page.keyboard.press('Control+s')
        let inFile = []
        await waitFor('the save', async () => { try { inFile = readDocx(file).paragraphs } catch { return false } return JSON.stringify(inFile) === JSON.stringify(wanted) }, 6_000, 100).catch(() => {})
        // (all in one moment, the paragraph's text still being read: not written, and told)
        const isTold = JSON.stringify(inFile) === JSON.stringify(wanted.map((one) => one === 'delQta two' ? 'delta two' : one)) && (await told()).includes(NOT_WRITTEN)
        if (isTold) refused++
        else if (JSON.stringify(inFile) !== JSON.stringify(wanted)) wrong.push(`${isEnterFirst ? 'the Enter first' : 'the letter first'}, ${delay} ms: ${JSON.stringify(inFile)}, told ${JSON.stringify(await told())}`)
      })
      await page.evaluate((title) => { const { tabStore } = window.__khTest; for (const tab of tabStore.tabs.filter((one) => one.title?.includes(title))) tabStore.closeTab(tab.id) }, name)
    }
    if (refused > 4) wrong.push(`${refused} letters refused and told: only those of one moment may be`)
    if (wrong.length) throw new Error(`${wrong.length} of ${2 * DELAYS.length} wrong:\n      ${wrong.join('\n      ')}`)
    return `${2 * DELAYS.length} times, ${refused} refused and told`
  }, 170_000)

  // the paragraph's text comes slowly: what is typed before it is there waits, and Ctrl+S behind it
  const BEHIND = [
    { name: 'a letter', keys: ['Q'], right: ['Qdelta two'] }, { name: 'two letters', keys: ['Q', 'R'], right: ['QRdelta two'] }, { name: 'a letter, an arrow, a letter', keys: ['Q', 'ArrowRight', 'R'], right: ['QdRelta two'] },
    { name: 'Enter and a letter', keys: ['Enter', 'Q'], right: ['', 'Qdelta two'] }, { name: 'a letter selected, bold', keys: ['Shift+ArrowRight', 'Control+b'], right: ['delta two'], isBold: true },
  ]
  /** From here on a paragraph's text comes after `__slowText` ms; `__asked`: how many were asked for. */
  const slowTexts = () => page.evaluate(() => {
    if (window.__slowText !== undefined) return
    window.__slowText = 0
    const real = window.fetch, asks = (body) => { try { return new TextDecoder('latin1').decode(body).includes('fastDocViewParagraphText') } catch { return false } }
    window.fetch = async (input, init) => { if (window.__slowText && asks(init?.body)) { window.__asked++; await new Promise((go) => setTimeout(go, window.__slowText)) } return real(input, init) }
  })
  await check('file changed: Ctrl+S behind keys that wait for the paragraph\'s text', async () => {
    await slowTexts()
    const wrong = []
    for (const pages of [false, true]) for (const [index, { name, keys, right, isBold }] of BEHIND.entries()) {
      const file = path.join(root, `file-saved-${pages ? 'pages' : 'flow'}-${index}.docx`)
      write(file, WAS)
      await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
      await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
      await isDrawn()
      await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), pages)
      const row = page.locator('[data-fast-doc-view-text-root]:visible').filter({ hasText: 'delta two' }).first()
      await row.waitFor()
      await waitFor('the view still', async () => (await state())?.editorIdle === true, 20_000)
      await page.waitForTimeout(400)
      await page.evaluate(() => { window.__slowText = 600; window.__asked = 0 })
      await row.click({ position: { x: 1, y: 6 } })
      for (const key of keys) await page.keyboard.press(key)
      await page.keyboard.press('Control+s')
      let saved
      await waitFor('the save', async () => { try { saved = readDocx(file) } catch { return false } return (await state())?.isSaved === true }, 15_000).catch(() => {})
      const asked = await page.evaluate(() => { window.__slowText = 0; return window.__asked })
      const wanted = WAS.flatMap((one) => one === 'delta two' ? right : one), what = `${pages ? 'Pages' : 'continuous'}, ${name}`
      if (JSON.stringify(saved?.paragraphs) !== JSON.stringify(wanted)) wrong.push(`${what}: ${JSON.stringify(saved?.paragraphs)}`)
      if (isBold && !/<w:b\/>/.test(saved?.documentXml ?? '')) wrong.push(`${what}: not bold`)
      if (asked === 0) wrong.push(`${what}: no text was asked for, nothing waited`)
    }
    if (wrong.length) throw new Error(wrong.join('; '))
    return `${2 * BEHIND.length} of them`
  }, 170_000)

  // the same letter in ANOTHER window of the document: the save asked for here holds it too (VS Code: one model for all its editors)
  for (const isSaveAs of [false, true]) await check(`file changed: ${isSaveAs ? 'Save As' : 'Ctrl+S'} here, a letter in another window waits for its paragraph's text: the file written holds it`, async () => {
    const name = `file-waits-${isSaveAs}`, file = path.join(root, `${name}.docx`), target = isSaveAs ? path.join(root, `${name}-new.docx`) : file
    await slowTexts()
    write(file, WAS)
    const open = () => page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); return window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p, windowKey: '' }).id }, file)
    const edited = async () => {
      const button = page.locator('[data-test="edit-file-enable"]:visible'), text = page.locator('[contenteditable="true"]:visible [data-fast-doc-view-text-root]')
      await button.or(text).first().waitFor({ timeout: 60_000 })      // (open for editing in the other window, it may come so here)
      if (await button.count()) await button.click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => (await state())?.isIndexComplete && (await state()).editorIdle === true, 60_000)
      await isDrawn()
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
      await page.locator('[data-index="0"]:visible [data-fast-doc-view-text-root]').first().waitFor()
    }
    const theirs = await open()
    await edited()
    await page.evaluate((id) => window.__khTest.tabStore.moveTabToWindow(id, null), theirs)
    try {
      await inWindowOfApp({ connectAgain, waitFor }, 'the other window', `() => document.title.includes('${name}') && !!document.querySelector('[contenteditable="true"] [data-index="0"] [data-fast-doc-view-text-root]')`, async (other) => {
        await open()
        await edited()
        await page.locator('[data-index="0"]:visible [data-fast-doc-view-text-root]').first().click({ position: { x: 1, y: 5 } })
        await page.keyboard.press('Home')
        await page.keyboard.press('R')
        await waitFor('the letter here made', async () => { const one = await state(); return one?.editorIdle === true && one.isSaved === false }, 15_000)
        await page.waitForTimeout(700)
        await page.evaluate((picked) => {
          window.__asked = 0
          window.__slowText = 3000
          const real = window.__webviewAction
          window.__webviewAction = (action, args) => action === 'pickDocxSavePath' ? Promise.resolve({ filePath: picked }) : real(action, args)
          window.__realAction = real
        }, target)
        await other.bringToFront()
        await other.locator(`[data-index="${AT}"]:visible [data-fast-doc-view-text-root]`).first().click({ position: { x: 1, y: 5 } })
        await other.keyboard.press('Q')
        await page.bringToFront()
        if (isSaveAs) {
          await page.locator('[data-test="ribbon-tab-file"]:visible').click({ timeout: 15_000 })
          await page.getByText(SAVE_AS, { exact: true }).last().click({ timeout: 10_000 })
        } else await page.keyboard.press('Control+s')
        let inFile = []
        await waitFor('the save', async () => { try { inFile = readDocx(target).paragraphs } catch { return false } return inFile[0] === 'Ralfa' }, 20_000, 50)
        if (await page.evaluate(() => window.__asked) === 0) throw new Error('no text was asked for, nothing waited')
        if (inFile[AT] !== 'Qdelta two') throw new Error(`written without the other window's letter: ${JSON.stringify(inFile)}`)
        await waitFor('the letter shown there', () => other.evaluate(() => document.body.textContent.includes('Qdelta two')), 10_000)
        if (isSaveAs) {      // (the old file stays open there with its letters unsaved: saved, or its close asks)
          await other.bringToFront()
          await other.keyboard.press('Control+s')
          await waitFor('the old file saved there', () => { try { return readDocx(file).paragraphs[AT] === 'Qdelta two' } catch { return false } }, 15_000)
        }
      })
    } finally {
      await page.evaluate((title) => {
        window.__slowText = 0
        if (window.__realAction) window.__webviewAction = window.__realAction
        const { tabStore } = window.__khTest
        for (const tab of tabStore.tabs.filter((one) => one.title?.includes(title))) tabStore.closeTab(tab.id, false, true)
      }, name)
    }
  }, 90_000)

  for (const isPaged of [false, true]) for (const isTakenBack of [false, true]) await check(`file changed: read in a window of its own${isPaged ? ' in the Pages view' : ''}, edited in a tab${isTakenBack ? ', a letter taken back before' : ''}: both follow, and our own save is no such change`, async () => {
    const file = path.join(root, `file-changed-two-${isPaged}-${isTakenBack}.docx`)
    write(file, WAS)
    const open = () => page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); return window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p, windowKey: '' }).id }, file)
    const rowsOf = (where) => where.evaluate(() => [...document.querySelectorAll('[data-index] .fast-doc-view-block-text, .paged-page:not([data-retiring]) .paged-block[data-block]')].filter((one) => one.offsetParent !== null).map((one) => one.textContent.replace(/\u200b/g, '').trim()))
    const reads = await open()
    await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
    await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), isPaged)
    await page.waitForTimeout(700)
    await page.evaluate((id) => { window.__khTest.tabStore.moveTabToWindow(id, null) }, reads)
    await inWindowOfApp({ connectAgain, waitFor }, 'the reader\'s window', `() => document.title.includes('two-${isPaged}-${isTakenBack}') && !!document.querySelector('.fast-doc-view-block-text, .paged-block')`, async (other) => {
      await open()
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => (await state())?.isIndexComplete && (await state()).editorIdle === true, 60_000)
      await isDrawn()
      await page.evaluate(() => {
        window.__fastDocViewTest.setPagesView(false)
        window.__told = []
      })
      const isEditedThere = await other.evaluate(() => !!document.querySelector('[contenteditable="true"] [data-fast-doc-view-text-root]'))
      // (a window behind another draws nothing)
      const both = async (texts, what) => { await other.bringToFront(); await inBoth(texts, what); await page.bringToFront() }
      const inBoth = (texts, what) => waitFor(what, async () => JSON.stringify(await rowsOf(page)) === JSON.stringify(texts) && JSON.stringify(await rowsOf(other)) === JSON.stringify(texts), 20_000)
        .catch(async (error) => { throw new Error(`${error.message}: edited ${JSON.stringify(await rowsOf(page))}, read ${JSON.stringify(await rowsOf(other))}`) })
      await both(WAS, 'the text in both')
      await page.locator(`[data-index="${AT}"]:visible [data-fast-doc-view-text-root]`).first().click({ position: { x: 3, y: 5 } })
      await page.keyboard.press('Home')
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
      const withLetters = (letters) => ['new', ...WAS].map((one) => one === 'delta two' ? `del${letters}ta two` : one)
      if (isTakenBack) {      // (nothing unsaved, the steps are there)
        await page.keyboard.press('x')
        await page.keyboard.press('Control+z')
        await waitFor('it is taken back', async () => (await state())?.editorIdle === true && !(await state()).unacknowledgedDraws, 20_000)
      }
      write(file, ['new', ...WAS])
      await both(withLetters(''), 'the other program\'s text in both')
      await page.keyboard.press('Q')
      await page.keyboard.press('R')
      await both(withLetters('QR'), 'the letters in both')
      await page.keyboard.press('Control+s')
      await waitFor('the save', async () => { try { return JSON.stringify(readDocx(file).paragraphs) === JSON.stringify(withLetters('QR')) && (await state())?.isSaved === true } catch { return false } }, 20_000)
      await page.waitForTimeout(3_000)      // (the watch settles in some 300 ms)
      const told = await page.evaluate(() => window.__told)
      if (told.length) throw new Error(`told of our own save: ${JSON.stringify(told)}`)
      await page.keyboard.press('S')
      await both(withLetters('QRS'), 'a letter after the save, where the caret was')
      for (const letters of ['QR', '']) { await page.keyboard.press('Control+z'); await both(withLetters(letters), `undone to "${letters}", over the save`) }
      return isEditedThere ? 'both edited' : 'one read, one edited'
    })
  }, 170_000)
  await check('file changed: read in a window of its own, edited in a tab with an edit not saved, the file\'s version taken: letters kept or told', async () => {
    const file = path.join(root, 'file-changed-unsaved-two.docx')
    write(file, WAS)
    const open = () => page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); return window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p, windowKey: '' }).id }, file)
    const rowsOf = (where) => where.evaluate(() => [...document.querySelectorAll('[data-index] .fast-doc-view-block-text, .paged-page:not([data-retiring]) .paged-block[data-block]')].filter((one) => one.offsetParent !== null).map((one) => one.textContent.replace(/\u200b/g, '').trim()))
    const reads = await open()
    await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
    await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), false)      // (read in the Pages view it does not follow letters till they are saved: NOTES.md, open)
    await page.waitForTimeout(700)
    await page.evaluate((id) => { window.__khTest.tabStore.moveTabToWindow(id, null) }, reads)
    await inWindowOfApp({ connectAgain, waitFor }, 'the reader\'s window', `() => document.title.includes('unsaved-two') && !!document.querySelector('.fast-doc-view-block-text, .paged-block')`, async (other) => {
      await open()
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => (await state())?.isIndexComplete && (await state()).editorIdle === true, 60_000)
      await isDrawn()
      await page.evaluate(() => {
        window.__fastDocViewTest.setPagesView(false)
        window.__told = []
      })
      const isEditedThere = await other.evaluate(() => !!document.querySelector('[contenteditable="true"] [data-fast-doc-view-text-root]'))
      // (a window behind another draws nothing)
      const both = async (texts, what) => { await other.bringToFront(); await inBoth(texts, what); await page.bringToFront() }
      const inBoth = (texts, what) => waitFor(what, async () => JSON.stringify(await rowsOf(page)) === JSON.stringify(texts) && JSON.stringify(await rowsOf(other)) === JSON.stringify(texts), 20_000)
        .catch(async (error) => { throw new Error(`${error.message}: edited ${JSON.stringify(await rowsOf(page))}, read ${JSON.stringify(await rowsOf(other))}`) })
      await both(WAS, 'the text in both')
      await page.locator(`[data-index="${AT}"]:visible [data-fast-doc-view-text-root]`).first().click({ position: { x: 3, y: 5 } })
      await page.keyboard.press('Home')
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
      await page.keyboard.press('x')
      await page.waitForTimeout(700)
      write(file, ['new', ...WAS])
      await page.waitForTimeout(400)
      const asked = page.waitForEvent('dialog', { timeout: 20_000 }), saving = page.keyboard.press('Control+s')
      await asked      // (the other window's connection answers it, no: two answers end the run, windows-of-app.mjs)
      await saving
      await both(['new', ...WAS], 'the file\'s version in both')
      for (const key of ['Q', 'R']) await page.keyboard.press(key)
      await page.waitForTimeout(1500)
      const seen = await rowsOf(page), wanted = ['new', ...WAS].map((one) => one === 'delta two' ? 'delQRta two' : one)
      // (told in the window that has the focus: here, with no real windows, each one says it has)
      const told = await page.evaluate(() => window.__khTest.allHostWindows().map((one) => one.document.querySelector('.toast-text')?.textContent.trim() ?? null))
      const has = JSON.stringify(seen) === JSON.stringify(wanted), isTold = told.includes(NOT_WRITTEN)
      if (!has && !(isTold && JSON.stringify(seen) === JSON.stringify(['new', ...WAS]))) throw new Error(`the letters are not there and nothing says so: ${JSON.stringify(seen)}, told ${JSON.stringify(told)}`)
      return has ? 'kept' : 'told'
    })
  }, 170_000)
}
