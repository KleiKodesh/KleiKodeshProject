/**
 * `--file-watch` scenario of the rigs: another program changes the file shown. The page shows the new text by itself, with no scroll, key or click, at the
 * place the reader was; edited here with nothing unsaved, so too; unsaved edits stay as they are, and the app's own save is no such change.
 */
import path from 'node:path'
import { readDocx, writeDocxParts } from './docx-files.mjs'
import { PARTS } from './file-editing-scenario.mjs'

const LINES = 400
const partsOf = (word) => ({
  ...PARTS,
  'word/document.xml': PARTS['word/document.xml'].replace(/<w:body>.*<\/w:body>/s, `<w:body>${Array.from({ length: LINES }, (_, i) => `<w:p><w:r><w:t>line ${i + 1} ${word}</w:t></w:r></w:p>`).join('')}</w:body>`),
})
const must = (cond, msg) => { if (!cond) throw new Error(msg) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function runFileWatch({ page, check, waitFor, root }) {
  const file = path.join(root, 'file-watch.docx')
  writeDocxParts(file, partsOf('first'))
  /** The lines in the window: number and word. */
  const shown = () => page.evaluate(() => [...document.querySelectorAll('[data-index] .fast-doc-view-block-text, .paged-page:not([data-retiring]) .paged-block[data-block]')]
    .filter((one) => { const box = one.getBoundingClientRect(); return one.offsetParent !== null && box.bottom > 150 && box.top < innerHeight })
    .map((one) => /line (\d+) (.*)/.exec(one.textContent.replace(/\u200b/g, '').trim())).filter(Boolean).map((one) => ({ line: Number(one[1]), word: one[2] })).sort((a, b) => a.line - b.line))
  const shows = async (word, what) => {
    let last = []
    const began = Date.now()
    await waitFor(what, async () => { last = await shown(); return last.length > 2 && last.every((one) => one.word === word) }, 15_000, 50)
      .catch((e) => { throw new Error(`${e.message}; it shows ${JSON.stringify(last.slice(0, 4))}`) })
    return Date.now() - began
  }

  await check('file watch: a small document open', async () => {
    await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, file)
    await waitFor('the text', () => page.evaluate(() => (window.__fastDocViewTest?.state()?.blockCount ?? 0) > 0), 60_000)
  })
  for (const [pages, word] of [[false, 'second'], [true, 'third']]) await check(`file watch: changed outside while read, ${pages ? 'pages' : 'continuous'}: shown by itself, at the same place`, async () => {
    await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), pages)
    await waitFor('lines', async () => (await shown()).length > 2, 60_000)
    await page.mouse.move(640, 450)
    await page.mouse.wheel(0, 3000)
    await sleep(1500)
    const before = await shown()
    must(before[0].line > 20, `not scrolled: line ${before[0].line}`)
    writeDocxParts(file, partsOf(word))
    const ms = await shows(word, 'the new text')
    await sleep(700)
    const after = await shown()
    must(Math.abs(after[0].line - before[0].line) <= 1, `at line ${before[0].line} before, ${after[0].line} after`)
    return `${ms} ms, line ${after[0].line}`
  })

  const editor = page.locator('[contenteditable="true"]:has([data-fast-doc-view-text-root]):visible')
  await check('file watch: changed outside while edited, nothing unsaved: shown by itself', async () => {
    await page.evaluate(() => { window.__khTest.settingsStore.toolbarVisible = true; window.__fastDocViewTest.setPagesView(false) })
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
    await waitFor('editing', async () => await editor.count() > 0, 30_000)
    await shows('third', 'the text, editable')
    writeDocxParts(file, partsOf('fourth'))
    return `${await shows('fourth', 'the new text')} ms`
  })
  await check('file watch: the app\'s own save is no change from outside', async () => {
    await page.locator('[data-fast-doc-view-text-root]:visible').nth(3).click()
    await page.keyboard.press('End')
    await page.keyboard.type('mine', { delay: 20 })
    await sleep(800)
    await page.keyboard.press('Control+s')
    await waitFor('saved', () => { try { return readDocx(file).paragraphs.some((one) => one.includes('mine')) } catch { return false } }, 20_000)
    await sleep(3000)
    must((await shown()).some((one) => one.word === 'fourthmine'), `it shows ${JSON.stringify(await shown())}`)
    must(await editor.count() > 0, 'no longer edited')
    await page.keyboard.press('Control+z')
    await waitFor('undo still there', async () => (await shown()).every((one) => one.word === 'fourth'), 10_000)
  })
  await check('file watch: changed outside over unsaved edits: they stay, nothing is asked', async () => {
    await page.keyboard.type('kept', { delay: 20 })
    await sleep(800)
    writeDocxParts(file, partsOf('fifth'))
    await sleep(3000)
    const now = await shown()
    must(now.some((one) => one.word.includes('kept')) && !now.some((one) => one.word === 'fifth'), `it shows ${JSON.stringify(now)}`)
    must(await page.locator('.dlg-btn:visible').count() === 0, 'a dialog is up')
  })
}
