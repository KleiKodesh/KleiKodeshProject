/**
 * `--held-enter` scenario of the hosted rig: Enter held for two seconds at the top of 50,000 paragraphs, the file open in one
 * window and in two. Each press in the file soon after it is made, few asks for blocks, a jump right after shown, and key to
 * paint beside Monaco's of the same run (monaco-held-enter.mjs, before this).
 */
import fs from 'node:fs'
import path from 'node:path'
import { HELD_PRESSES, holdEnter, installHeldMeter } from './held-enter-meter.mjs'
import { writeDocxParts } from './notebook-scenario.mjs'

const PARAGRAPHS = 50_000
/** The last press in the file at most this long after the key is let go. */
const IN_FILE_WITHIN_MS = 1_000
/** The middle shown at most this long after a jump there. */
const SHOWN_WITHIN_MS = 1_000
/** A frame: how much slower than Monaco's a time may be and still be the same to the eye. */
const FRAME_MS = 17

function writeParagraphs(file, scratch) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const body = Array.from({ length: PARAGRAPHS }, (_, i) => `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr><w:t>שורה ${i} של טקסט רגיל לבדיקה</w:t></w:r></w:p>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  }, scratch)
}

export async function runHeldEnter({ page, check, waitFor, root, log, monacoResults }) {
  const monaco = JSON.parse(fs.readFileSync(monacoResults, 'utf8'))
  /** Monaco's middle round of three, by its median. */
  const theirs = [...monaco].sort((a, b) => a.median - b.median)[1]
  const scratch = path.join(root, 'held-enter-scratch')
  fs.mkdirSync(scratch, { recursive: true })
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await page.evaluate(installHeldMeter)
  let asks = 0
  page.on('console', (message) => { if (message.text().includes('-> fastDocViewBlocks ')) asks++ })

  for (const windows of [1, 2]) {
    const name = `Enter held at the top of ${PARAGRAPHS} paragraphs, ${windows === 1 ? 'one window' : 'the end in a second window'}`
    let seen = null
    await check(`${name}: every press in the file ${IN_FILE_WITHIN_MS} ms after the key is let go, a jump right after shown`, async () => {
      const file = path.join(root, `held-enter-${windows}.docx`)
      writeParagraphs(file, scratch)
      const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
      const openTab = () => page.evaluate((p) => {
        const title = p.split(/[\\/]/).pop()
        return window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p, windowKey: '' }).id
      }, file)
      try {
        const editorTab = await openTab()
        await waitFor('the text', async () => ((await state())?.blockCount ?? 0) > 0, 90_000)
        await waitFor('the index', async () => (await state())?.isIndexComplete, 120_000)
        await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
        await waitFor('the document open for editing', async () => {
          const now = await state()
          return now?.isIndexComplete && now.blockCount > PARAGRAPHS && now.editorIdle === true
        }, 60_000)
        await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
        if (windows === 2) {
          // a second tab of the file, moved to a window of its own, at the end; the test hook is the last mounted view's, so the first is kept
          await page.evaluate(() => { window.__firstHook = window.__fastDocViewTest; window.__windowsBefore = new Set(window.__khTest.allHostWindows()) })
          await openTab()
          await waitFor('the second view', () => page.evaluate(() => !!window.__fastDocViewTest && window.__fastDocViewTest !== window.__firstHook), 60_000)
          await page.evaluate(() => { const { tabStore } = window.__khTest; tabStore.moveTabToWindow(tabStore.tabs.at(-1).id, null) })
          await waitFor('the second window', () => page.evaluate(() => {
            window.__other = window.__khTest.allHostWindows().find((one) => !window.__windowsBefore.has(one))
            return !!window.__other?.document.querySelector('[data-fast-doc-view-text-root]')
          }), 60_000)
          await waitFor('its index', async () => (await state())?.isIndexComplete, 60_000)
          await page.evaluate((b) => window.__fastDocViewTest.scrollToBlock(b), PARAGRAPHS - 1)
          await waitFor('the end in the second window', () => page.evaluate((n) => window.__other.document.body.textContent.includes(`שורה ${n} `), PARAGRAPHS - 1), 60_000)
          // the window a tab left shows its first tab, not the one it showed before (tabStore leaveWindowIfEmpty)
          await page.evaluate((id) => { window.__khTest.tabStore.activeTabId = id }, editorTab)
        }
        // the view of this window, whichever mounted last: found again after the tab was shown again
        await page.bringToFront()
        const text = page.locator('[contenteditable="true"] [data-fast-doc-view-text-root]:visible').first()
        await text.waitFor({ timeout: 60_000 })
        const hook = await page.evaluateHandle((n) => (n === 2 ? window.__firstHook : window.__fastDocViewTest), windows)
        const now = () => hook.evaluate((one) => one.state())
        const { blockCount } = await now()
        await text.click()
        await page.keyboard.press('Control+Home')
        await page.keyboard.press('End')
        await page.waitForTimeout(500)
        await page.evaluate(() => {
          const block = () => {
            const node = document.getSelection()?.anchorNode
            const row = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('[data-index]')
            return row ? Number(row.dataset.index) : -1
          }
          const at = block()
          window.__heldMeter.caret = () => block() - at
        })
        asks = 0
        const { released, ...numbers } = await holdEnter(page)
        seen = numbers
        let last = null
        const inFile = async () => { last = await now(); return last.blockCount === blockCount + HELD_PRESSES && last.editorIdle === true && last.unacknowledgedDraws === 0 }
        try { await waitFor('every Enter in the file', inFile, 120_000) }
        catch (error) { throw new Error(`${error.message}: ${JSON.stringify({ blocks: last?.blockCount - blockCount, idle: last?.editorIdle, unacknowledged: last?.unacknowledgedDraws, pending: last?.editorPendingInputs, asks, ...numbers })}`) }
        const written = Date.now() - released, held = asks
        // right after more presses: the reader jumps before they are all in the file
        for (let press = 0; press < 5; press++) await page.keyboard.press('Enter')
        const jumped = Date.now()
        const middle = PARAGRAPHS / 2
        await hook.evaluate((one, b) => { void one.scrollToBlock(b) }, middle)
        await waitFor('the middle shown', () => page.evaluate(([b, moved]) => [...document.querySelectorAll('[data-index]')].some((row) =>
          row.getClientRects().length > 0 && Math.abs(Number(row.dataset.index) - b) < 40 && row.textContent.includes(`שורה ${Number(row.dataset.index) - moved} `)), [middle, HELD_PRESSES + 5]), 30_000)
        const shown = Date.now() - jumped
        const notes = `every press in the file ${written} ms after the key was let go; ${held} asks for blocks; the middle shown ${shown} ms after a jump; ${JSON.stringify(numbers)}`
        log(`RESULT heldEnter.${windows}windows ${notes}`)
        const problems = []
        if (numbers.keys !== HELD_PRESSES || numbers.shown !== HELD_PRESSES) problems.push(`${numbers.shown} of ${HELD_PRESSES} presses drawn, ${numbers.keys} came`)
        if (written > IN_FILE_WITHIN_MS) problems.push(`the last press in the file only after ${written} ms`)
        // one ask a press and window at most (the rows on screen after it, nothing off screen), and the rows the caret's way down brings
        if (held > HELD_PRESSES * windows + HELD_PRESSES / 2) problems.push(`${held} asks for blocks`)
        if (shown > SHOWN_WITHIN_MS) problems.push(`the middle only after ${shown} ms`)
        if (problems.length) throw new Error(`${problems.join('; ')} (${notes})`)
        return notes
      } finally {
        await page.evaluate((p) => { const { tabStore } = window.__khTest; for (const tab of tabStore.tabs.filter((one) => one.localFilePath === p)) tabStore.closeTab(tab.id, false, true) }, file)
      }
    }, 300_000)
    await check(`${name}: key to paint as Monaco's`, async () => {
      if (!seen) throw new Error('not measured')
      const notes = `median ${seen.median} / ${theirs.median}, p95 ${seen.p95} / ${theirs.p95}, worst ${seen.worst} / ${theirs.worst}, longest frame ${seen.longestFrame} / ${theirs.longestFrame} ms (ours / Monaco's)`
      log(`RESULT heldEnter.${windows}windows.monaco ${notes}`)
      if (seen.median > theirs.median + FRAME_MS || seen.p95 > theirs.p95 + FRAME_MS) throw new Error(notes)
      return notes
    }, 10_000)
  }
}
