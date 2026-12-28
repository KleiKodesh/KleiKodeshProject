/**
 * `--join-at-key` scenario of the hosted rig: a Backspace or a Delete that joins two paragraphs, and a delete over paragraphs, where the caret was never beside
 * them before: drawn in the key's first frame, while the service has not answered. The page must know the texts by then (useFastDocViewEditor.ts knowTextsAhead).
 * What it drew is held against the service's drawing after the answer.
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'

const PARAGRAPHS = 30
const textOf = (i) => i % 7 === 5 ? '' : `פסקה ${i} words`

function writeDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${Array.from({ length: PARAGRAPHS }, (_, i) => `<w:p>${textOf(i) && `<w:r><w:t xml:space="preserve">${textOf(i)}</w:t></w:r>`}</w:p>`).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`,
  })
}

/** From the last to the first, so that each stands at paragraphs no key was near: [what, the key, the selection's start and end as [paragraph, offset (null: its end)], how often]. */
const CASES = [
  ['Backspace at a paragraph\'s start', 'Backspace', [27, 0], null, 1],
  ['Delete at a paragraph\'s end', 'Delete', [23, null], null, 1],
  ['Backspace in an empty paragraph', 'Backspace', [19, 0], null, 1],
  ['Backspace over two paragraphs selected in part', 'Backspace', [15, 3], [16, 4], 1],
  ['Delete over four paragraphs selected in part', 'Delete', [9, 2], [13, 3], 1],
  ['two Backspaces, the first through an empty paragraph', 'Backspace', [6, 0], null, 2],
]

export async function runJoinAtKey({ page, check, waitFor, root, log }) {
  const file = path.join(root, 'join-at-key.docx')
  writeDocument(file)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await check('join at the key: a plain document open for editing', async () => {
    await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, file)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('the index', () => page.evaluate(() => window.__fastDocViewTest?.state()?.isIndexComplete === true), 60_000)
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('the rows', () => page.evaluate((count) => document.querySelectorAll('[data-index] [data-fast-doc-view-text-root]').length >= count, PARAGRAPHS), 30_000)
    await page.evaluate(() => {
      window.__rigRow = (block) => document.querySelector(`[data-index="${block}"] [data-fast-doc-view-text-root]`)
      window.__rigTexts = () => [...document.querySelectorAll('[data-index]')].map((row) => [Number(row.dataset.index), row.querySelector('[data-fast-doc-view-text-root]')?.textContent ?? null]).sort((a, b) => a[0] - b[0]).map(([, text]) => text)
    })
  })
  for (const [what, key, from, to, times] of CASES) {
    await check(`join at the key: ${what}, never there before: drawn in the key's first frame`, async () => {
      await page.evaluate(([from, to]) => {
        const place = ([block, offset]) => {
          const row = window.__rigRow(block), text = document.createTreeWalker(row, NodeFilter.SHOW_TEXT).nextNode()
          return text ? [text, offset ?? text.length] : [row.firstElementChild, 0]
        }
        window.__rigRow(from[0]).closest('[contenteditable="true"]').focus({ preventScroll: true })
        for (const type of ['mousedown', 'mouseup']) window.__rigRow(from[0]).dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 }))
        getSelection().setBaseAndExtent(...place(from), ...place(to ?? from))
      }, [from, to])
      await page.waitForTimeout(100)      // as long as a hand takes from the mouse or an arrow to the key
      for (let time = 1; time <= times; time++) {
        const before = await page.evaluate(() => {
          window.__fdvEditGate = new Promise((go) => { window.__rigAnswer = go })
          window.__rigFirstFrame = null
          addEventListener('keydown', () => requestAnimationFrame(() => { window.__rigFirstFrame = window.__rigTexts() }), { capture: true, once: true })
          return window.__rigTexts()
        })
        await page.keyboard.press(key)
        await page.waitForTimeout(40)
        const atKey = await page.evaluate(() => window.__rigFirstFrame)
        await page.evaluate(() => { window.__fdvEditGate = undefined; window.__rigAnswer() })
        await waitFor('the edit taken in', async () => (await page.evaluate(() => window.__fastDocViewTest.state()))?.editorIdle !== false, 30_000, 20)
        await page.waitForTimeout(100)
        const { after, theirs } = await page.evaluate(async () => {
          const after = window.__rigTexts(), theirs = []
          for (let i = 0; i < after.length; i++) theirs.push(new DOMParser().parseFromString(await window.__fastDocViewTest.blockFromService(i), 'text/html').body.textContent)
          return { after, theirs }
        })
        const [start, end] = to ? [from, to] : key === 'Delete' ? [from, [from[0] + 1, 0]] : [[from[0] - time, null], [from[0] - time + 1, 0]]
        const joined = (before[start[0]] ?? '').slice(0, start[1] ?? undefined) + (before[end[0]] ?? '').slice(end[1])
        const expected = [...before.slice(0, start[0]), joined, ...before.slice(end[0] + 1)]
        const show = (texts) => JSON.stringify(texts?.slice(Math.max(0, start[0] - 1), start[0] + 3))
        if (JSON.stringify(theirs) !== JSON.stringify(expected)) throw new Error(`key ${time}: the file holds ${show(theirs)}, expected ${show(expected)}`)
        if (JSON.stringify(after) !== JSON.stringify(expected)) throw new Error(`key ${time}: after the answer the page shows ${show(after)}, expected ${show(expected)}`)
        if (JSON.stringify(atKey) !== JSON.stringify(expected)) throw new Error(`key ${time}: not drawn in its first frame: ${show(atKey)}, expected ${show(expected)}`)
      }
      log(`${what}: drawn at the key`)
      return `${times === 1 ? 'the key' : `each of ${times} keys`} drawn in its first frame, as the service draws it`
    }, 60_000)
  }
}
