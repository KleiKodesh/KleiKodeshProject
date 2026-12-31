/**
 * `service-dies` scenario: the service ends as a crash ends it while the user types, and is started again. What was typed before, while it was gone and after it is back stands where it
 * was typed, in the page, in the other window and in the file; or the user is told, in plain words, which text was not kept.
 * In each case: letters `known` (the service has them), `taken` (the service has it, its answer is lost), `out` (sent, no answer: the service stands still), `waiting` (typed while that one is out), then it ends; `gone` is typed while
 * there is none, `back` once it is there again.
 */
import path from 'node:path'
import { readDocx, writeDocxParts } from './docx-files.mjs'

const CASES = [
  { name: 'letters waiting, more typed while it is gone', out: 'A', waiting: 'BC', gone: 'DE', back: 'F' },
  { name: 'nothing waiting, typed while it is gone', known: 'A', gone: 'BCD', back: 'E' },
  { name: 'letters waiting, nothing typed till it is back', out: 'A', waiting: 'BC', back: 'DE' },
  { name: 'letters it had, one out, more while it is gone', known: 'AB', out: 'C', gone: 'DE', back: 'F' },
  { name: 'letters it had, nothing typed till it is back', known: 'AB', back: 'CD' },
  { name: 'only waiting', out: 'A', waiting: 'BC' },
  { name: 'only typed while it is gone', gone: 'ABC' },
  { name: 'a letter it has, its answer lost', taken: 'A' },
  { name: 'a letter it has, its answer lost, dies at once', taken: 'A', soon: true },
  { name: 'a letter it has, its answer lost, letters waiting', taken: 'A', waiting: 'BC' },
  { name: 'letters it had, one its answer lost, more waiting, typed while it is gone and after', known: 'AA', taken: 'A', waiting: 'A', gone: 'BA', back: 'A' },
]
const textOf = (i) => `alfa beta gama delta ${i}`
const AT = 9      // behind "beta"

export async function runServiceDies({ page, check, waitFor, root, log, holdService, serviceDies }) {
  if (!serviceDies) throw new Error('service-dies: run-linux-rig.mjs alone ends the service and starts it again')
  const file = path.join(root, 'service-dies.docx')
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${CASES.map((_, i) => `<w:p><w:r><w:t>${textOf(i)}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
  })
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const shown = (block) => page.evaluate((block) => document.querySelector(`[data-index="${block}"] [data-fast-doc-view-text-root]`)?.textContent ?? '', block)
  const saved = () => readDocx(file).paragraphs

  await check('service dies: a document open for editing', async () => {
    await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('its text to edit', async () => { const now = await state(); return now?.isIndexComplete && now.editorIdle === true }, 60_000)
    // (the page takes up its tab's own view as it comes, after its editor says it is idle: a view set sooner is gone again)
    await waitFor('its text drawn', () => page.evaluate(() => [...document.querySelectorAll('[data-fast-doc-view-text-root]')].some((one) => one.offsetParent !== null)), 30_000)
    await page.evaluate(() => {
      window.__fastDocViewTest.setPagesView(false)
      window.__told = []
      new MutationObserver((records) => { for (const { addedNodes } of records) for (const node of addedNodes) { const text = node.querySelector?.('.toast-text')?.textContent ?? (node.matches?.('.toast-text') ? node.textContent : null); if (text) window.__told.push(text.trim()) } }).observe(document.body, { childList: true, subtree: true })
    })
    await waitFor('the rows', async () => (await shown(CASES.length - 1)) !== '', 30_000)
  })
  for (const [block, { name, known = '', taken = '', soon = false, out = '', waiting = '', gone = '', back = '' }] of CASES.entries()) await check(`service dies: ${name}`, async () => {
    const type = async (letters) => { for (const one of letters) { await page.keyboard.press(one); await page.waitForTimeout(30) } }
    const whole = known + taken + out + waiting + gone + back, was = textOf(block), wanted = was.slice(0, AT) + whole + was.slice(AT)
    await page.evaluate(([block, offset]) => {
      window.__told = []
      const root = document.querySelector(`[data-index="${block}"] [data-fast-doc-view-text-root]`), text = document.createTreeWalker(root, NodeFilter.SHOW_TEXT).nextNode()
      root.closest('[contenteditable="true"]').focus()
      getSelection().collapse(text, offset)
    }, [block, AT])
    await page.waitForTimeout(500)
    await type(known)
    if (known) await page.waitForTimeout(1_500)
    if (taken) {
      await page.evaluate((letter) => {
        if (!window.__realFetch) {
          window.__realFetch = window.fetch
          window.fetch = async (input, init) => {
            let isIt = false
            try { const body = new TextDecoder('latin1').decode(init?.body); isIt = !!window.__cut && body.includes('fastDocViewEdit') && body.includes('text') && body.includes(window.__cut) && !body.includes('flush') } catch { /* no body */ }
            if (!isIt) return window.__realFetch(input, init)
            window.__cut = null
            window.__taken = (await window.__realFetch(input, init)).status
            await new Promise((go) => { window.__lose = go })
            throw new TypeError('Failed to fetch')
          }
        }
        window.__taken = null
        window.__cut = letter
      }, taken)
      await type(taken)
      await waitFor('the letter taken', () => page.evaluate(() => window.__taken !== null), 10_000, 5)
    }
    if (out) { holdService(true); await type(out); await page.waitForTimeout(1_200) }
    await type(waiting)
    if (taken && !soon) await page.waitForTimeout(1_200)
    await serviceDies(async () => { if (taken) await page.evaluate(() => window.__lose()); await type(gone); await page.waitForTimeout(300) })
    if (back) { await page.waitForTimeout(back.length > 1 ? 50 : 3_000); await type(back) }
    let now = null
    await waitFor('the edits made', async () => { now = await state(); return now?.editorIdle === true && !now.editorPendingInputs && !now.unacknowledgedDraws }, 60_000)
    await page.waitForTimeout(1_000)
    const seen = await shown(block)
    await page.keyboard.press('Control+s')
    await waitFor('the save', async () => (await state())?.isSaved === true, 20_000).catch(() => {})
    await page.waitForTimeout(500)
    const [inFile, told] = [saved()[block], await page.evaluate(() => window.__told)]
    log(`${name}: page "${seen}", file "${inFile}", told ${JSON.stringify(told)}`)
    if (seen !== wanted || inFile !== wanted) throw new Error(`wanted "${wanted}", the page "${seen}", the file "${inFile}", told ${JSON.stringify(told)}`)
    return `"${whole}"`
  }, 120_000)
}
