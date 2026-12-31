/**
 * `select-all` scenario of both rigs: Ctrl+A, a key that moves the caret, and letters behind it, at once or later. They stand where VS Code's would (cursorMoveOperations.ts): behind Left or Right
 * at that end of the document (by the direction of its text), behind Up at its start, behind Down at its end, behind the others from the end of the selection. In both views, in a document
 * whose ends are on the screen and in one where they are not; then one undo takes the letters back. Left and Right go by the direction of the paragraph the caret of the selection is in, whatever
 * is on the screen (cursorMoveCommands.ts _moveLeft, _moveRight): the mixed documents.
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'

const RTL = ['ראשון כאן', 'שני כאן', 'שלישי כאן', 'אחרון כאן'], LTR = ['first here', 'second here', 'third here', 'last here']
/** `at`: [paragraph, letters before], from the end when negative (-1: the last one, or behind its last letter). */
const START = [0, 0], END = [-1, -1]
const MOVES = [
  { key: 'ArrowLeft', rtl: END, ltr: START }, { key: 'ArrowRight', rtl: START, ltr: END }, { key: 'ArrowUp', rtl: START, ltr: START }, { key: 'ArrowDown', rtl: END, ltr: END },
  { key: 'Home', rtl: [-1, 0], ltr: [-1, 0] }, { key: 'End', rtl: END, ltr: END },
  // from the end of the document, nothing selected: past its last letter there is only the section's mark, which holds no text
  { key: 'ArrowDown', from: 'Control+End', rtl: END, ltr: END }, { key: 'ArrowLeft', from: 'Control+End', rtl: END, ltr: [-1, -2] }, { key: 'ArrowRight', from: 'Control+End', rtl: [-1, -2], ltr: END }, { key: 'End', from: 'Control+End', rtl: END, ltr: END },
  { key: 'Control+ArrowLeft', rtl: END, ltr: [-1, 5] }, { key: 'Control+ArrowRight', rtl: [-1, 6], ltr: END },
]
/** The selection's caret is at the document's start, in its first paragraph (right to left): Right goes there. */
const TO_START = { key: 'ArrowRight', from: 'Control+Shift+Home', rtl: START, ltr: START }

export async function runSelectAll({ page, check, waitFor, root }) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const write = (file, texts) => writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${texts.map((text) => [text, /[א-ת]/.test(text)]).map(([text, isRtl]) => `<w:p><w:pPr>${isRtl ? '<w:bidi/>' : ''}</w:pPr><w:r>${isRtl ? '<w:rPr><w:rtl/></w:rPr>' : ''}<w:t>${text}</w:t></w:r></w:p>`).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const settled = () => waitFor('the edits made', async () => { const now = await state(); return now?.editorIdle === true && !now.editorPendingInputs && !now.unacknowledgedDraws }, 30_000, 10)
  /** The paragraphs as the service has them: the first and the last two. */
  const textsNow = (count) => page.evaluate(async (count) => {
    const texts = {}
    for (const block of new Set([0, 1, count - 2, count - 1])) { const box = document.createElement('div'); box.innerHTML = await window.__fastDocViewTest.blockFromService(block); texts[block] = box.textContent.replace(/[\u200b\u200e\u200f]/g, '') }
    return texts
  }, count)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  const DOCUMENTS = [true, false].flatMap((isRtl) => [false, true].map((isLong) => ({ isRtl, isLong, name: `${isRtl ? 'right to left' : 'left to right'}, ${isLong ? 'its ends off the screen' : 'its ends on the screen'}` })))
  // (`isRtl`: the last paragraph)
  DOCUMENTS.push(...[true, false].map((isRtl) => ({ isRtl, isLong: true, isMixed: true, name: `begins right to left, left to right on the screen, ends ${isRtl ? 'right to left' : 'left to right'}` })))
  for (const { isRtl, isLong, isMixed, name } of DOCUMENTS) {
    const some = isRtl ? RTL : LTR, [first, middle] = isMixed ? [RTL, LTR] : [some, some], texts = isLong ? [...first.slice(0, 2), ...Array.from({ length: 400 }, (_, i) => `${middle[1]} ${i}`), ...some.slice(2)] : some
    const moves = isMixed ? [...MOVES.filter((move) => !move.from && !move.key.startsWith('Control')), TO_START] : MOVES
    let isOpen = false
    await check(`select all: a document ${name}`, async () => {
      const file = path.join(root, `select-all-${isRtl}-${isLong}-${!!isMixed}.docx`)
      write(file, texts)
      await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
      await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
      isOpen = true
    }, 90_000)
    if (!isOpen) continue
    for (const isPages of [false, true]) await check(`select all, a key, letters: ${isPages ? 'Pages' : 'continuous'} view, ${name}`, async () => {
      await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), isPages)
      await waitFor('the view', async () => { const now = await page.evaluate(() => window.__fastDocViewTest.pagesState()); return isPages ? (now?.mountedPages ?? 0) > 0 : now === null }, 30_000, 20)
      const wrong = []
      for (const { key, from = 'Control+a', rtl, ltr } of moves) for (const gap of isLong ? [0, 700] : [0, 0, 40, 700]) {
        if (isLong) await page.evaluate((block) => window.__fastDocViewTest.scrollToBlock(block), 200)
        await page.waitForTimeout(150)
        const rows = page.locator('[data-fast-doc-view-text-root]:visible'), row = rows.nth(Math.min(1, await rows.count() - 1))
        await row.click({ position: { x: 5, y: 5 } })
        await settled()
        const [block, letters] = isRtl ? rtl : ltr, at = block < 0 ? texts.length + block : block, was = texts[at], offset = letters < 0 ? was.length + 1 + letters : letters
        const wanted = `${was.slice(0, offset)}xy${was.slice(offset)}`
        await page.keyboard.press(from)
        if (from !== 'Control+a') { await settled(); await page.waitForTimeout(150) }
        if (gap) await page.waitForTimeout(gap)
        await page.keyboard.press(key)
        if (gap) await page.waitForTimeout(gap)
        await page.keyboard.press('x')
        await page.keyboard.press('y')
        await page.waitForTimeout(180)      // (a letter the page drew is sent 100 ms after the last one)
        await settled()
        const now = await textsNow(texts.length), changed = Object.entries(now).filter(([block, text]) => text !== texts[block])
        if (changed.length !== 1 || Number(changed[0][0]) !== at || changed[0][1] !== wanted) wrong.push(`${from}, ${key}, ${gap} ms: ${changed.length ? changed.map(([block, text]) => `${block}: "${text}"`).join(', ') : 'nothing typed'}, wanted ${at}: "${wanted}"`)
        await page.keyboard.press('Control+z')
        await settled()
        const back = await textsNow(texts.length), left = Object.entries(back).filter(([block, text]) => text !== texts[block])
        if (left.length) { wrong.push(`${key}, ${gap} ms: undone to ${left.map(([block, text]) => `${block}: "${text}"`).join(', ')}`); for (let i = 0; i < 3 && Object.entries(await textsNow(texts.length)).some(([block, text]) => text !== texts[block]); i++) { await page.keyboard.press('Control+z'); await settled() } }
      }
      if (wrong.length) throw new Error(`${wrong.length} wrong:\n      ${wrong.join('\n      ')}`)
      return `${moves.length} keys`
    }, 170_000)
  }
}
