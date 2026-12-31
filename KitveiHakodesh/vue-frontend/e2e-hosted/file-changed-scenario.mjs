/**
 * `file-changed` scenario of both rigs: a file open for editing, all of it saved, is written by another program while the caret stands in it; then two letters are typed. They go in the
 * paragraph the caret was in, wherever that is now, or in no paragraph and the user is told; never in another one (VS Code: a file read again comes as edits between the lines that are
 * the same at its start and its end, modelService.ts updateModel, _computeEdits, and the cursor is tracked through them).
 */
import path from 'node:path'
import { readDocx, writeDocxParts } from './docx-files.mjs'

const WAS = ['alfa', 'beta', 'gama one', 'delta two', 'same', 'same', 'zeta'], AT = 3
/** `at`: the caret's paragraph and letters before it; `now`: the file after the other program; `right`: the file after Q and R; null: they are in no paragraph, and told. */
const CASES = [
  { name: 'a paragraph above', now: ['new', ...WAS], right: ['new', 'alfa', 'beta', 'gama one', 'delQRta two', 'same', 'same', 'zeta'] },
  { name: 'a paragraph above and one below', now: ['new', ...WAS, 'last'], right: null },
  { name: 'a paragraph gone above', now: WAS.slice(1), right: ['beta', 'gama one', 'delQRta two', 'same', 'same', 'zeta'] },
  { name: 'a paragraph below', now: [...WAS, 'last'], right: ['alfa', 'beta', 'gama one', 'delQRta two', 'same', 'same', 'zeta', 'last'] },
  { name: 'its own words changed, before the caret', now: WAS.map((one) => one === 'delta two' ? 'my delta two' : one), right: WAS.map((one) => one === 'delta two' ? 'my delQRta two' : one) },
  { name: 'its paragraph gone', now: WAS.filter((one) => one !== 'delta two'), right: null },
  { name: 'one of two alike, a paragraph above', at: 4, now: ['new', ...WAS], right: ['new', 'alfa', 'beta', 'gama one', 'delta two', 'samQRe', 'same', 'zeta'] },
  { name: 'nothing changed in it, saved again', now: WAS, right: WAS.map((one) => one === 'delta two' ? 'delQRta two' : one) },
]

export async function runFileChanged({ page, check, waitFor, root, log }) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const write = (file, texts) => writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${texts.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
  })
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  for (const [index, { name, at = AT, now, right }] of CASES.entries()) for (const typed of [false, true]) await check(`file changed: ${name}${typed ? ', a letter typed and saved before' : ''}`, async () => {
    const file = path.join(root, `file-changed-${index}${typed ? 'b' : 'a'}.docx`)
    write(file, WAS)
    await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
    await waitFor('the messages of the check before gone', () => page.evaluate(() => !document.querySelector('.toast-text')), 15_000)
    await page.evaluate(() => {
      window.__fastDocViewTest.setPagesView(false)
      window.__told = []
      window.__toldBy ??= new MutationObserver((records) => { for (const { addedNodes } of records) for (const node of addedNodes) { const text = node.nodeType === Node.TEXT_NODE ? node.parentElement?.closest('.toast-text')?.textContent : (node.querySelector?.('.toast-text') ?? node.closest?.('.toast-text'))?.textContent; if (text) window.__told.push(text.trim()) } })
      window.__toldBy.observe(document.body, { childList: true, subtree: true })
    })
    const roots = page.locator('[data-index]:visible [data-fast-doc-view-text-root]')
    await waitFor('the rows', async () => (await roots.count()) >= WAS.length, 30_000)
    await page.locator(`[data-index="${at}"]:visible [data-fast-doc-view-text-root]`).first().click({ position: { x: 3, y: 5 } })
    await page.keyboard.press('Home')
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
    if (typed) {      // (a letter typed and taken out again: the text as it was, the caret where typing left it)
      await page.keyboard.press('x')
      await page.keyboard.press('Backspace')
      await page.keyboard.press('Control+s')
      await waitFor('the save', async () => (await state())?.isSaved === true, 20_000)
    }
    await page.waitForTimeout(400)
    write(file, now)
    await page.waitForTimeout(400)
    for (const key of right ? ['Q', 'R'] : ['Q', 'R', 'S']) { await page.keyboard.press(key); await page.waitForTimeout(700) }
    await waitFor('the edits made', async () => { const one = await state(); return one?.editorIdle === true && !one.editorPendingInputs && !one.unacknowledgedDraws }, 60_000)
    await page.keyboard.press('Control+s')
    await waitFor('the save', async () => (await state())?.isSaved === true, 20_000).catch(() => {})
    await page.waitForTimeout(500)
    const inFile = readDocx(file).paragraphs, shown = await roots.allTextContents(), told = await page.evaluate(() => window.__told)
    log(`${name}: file ${JSON.stringify(inFile)}, told ${JSON.stringify(told)}`)
    // (Q was sent before the change was known: not made, if it is told; R was typed after it)
    const wanted = !right ? now : told.length > 0 && !inFile.some((text) => text.includes('Q')) ? right.map((text) => text.replace('Q', '')) : right
    if (JSON.stringify(inFile) !== JSON.stringify(wanted) || JSON.stringify(shown) !== JSON.stringify(wanted)) throw new Error(`wanted ${JSON.stringify(wanted)}, the file ${JSON.stringify(inFile)}, the page ${JSON.stringify(shown)}, told ${JSON.stringify(told)}`)
    if (!right && told.length === 0) throw new Error('the letters are in no paragraph, and nothing was told')
    return right ? inFile.find((text) => text.includes('R')) + (told.length ? `; told ${told.join(' / ')}` : '') : told.join(' / ')
  }, 120_000)
}
