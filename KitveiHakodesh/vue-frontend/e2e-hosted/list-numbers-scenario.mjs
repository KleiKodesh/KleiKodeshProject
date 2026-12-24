/**
 * `--list-numbers` scenario of the hosted rig: one list of 50,000 items, an Enter at its top, then its end, in the continuous
 * and the Pages view. Every drawn item must show its own number, by itself, without scrolling away, saving or reopening.
 * An edit leaves the list states after it to be counted on when idle (FastDocView FoldListNumbering; VS Code
 * tokenizationTextModelPart's background tokenizer, LibreOffice SwLayIdle); blocks drawn before that show guessed numbers.
 */
import fs from 'node:fs'
import path from 'node:path'
import { HELD_PRESSES, holdEnter, installHeldMeter, keyAfterPause } from './held-enter-meter.mjs'
import { writeDocxParts } from './notebook-scenario.mjs'

const ITEMS = 50_000
/** How long the numbers may take to come right once the end is shown. */
const RIGHT_WITHIN_MS = 1_500

/** `numbered` false: the same paragraphs with no list (nothing to count), to see what the counting costs. */
function writeList(file, scratch, numbered = true) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const body = Array.from({ length: ITEMS }, (_, i) =>
    `<w:p><w:pPr>${numbered ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : ''}<w:bidi/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr><w:t>סעיף ברשימה, שורה ${i} של טקסט רגיל לבדיקה</w:t></w:r></w:p>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/numbering.xml" ContentType="${type}.numbering+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/numbering" Target="numbering.xml"/></Relationships>`,
    'word/numbering.xml': `${head}<w:numbering ${w}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="720"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    'word/document.xml': `${head}<w:document ${w}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  }, scratch)
}

export async function runListNumbers({ page, check, waitFor, root, log }) {
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const scratch = path.join(root, 'list-numbers-scratch')
  fs.mkdirSync(scratch, { recursive: true })
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())

  /** The items drawn now: how many, and those whose number is not their own (every block is an item: block i is number i + 1). */
  const items = () => page.evaluate(() => {
    const wrong = []
    let shown = 0, last = -1
    for (const marker of document.querySelectorAll('.list-marker')) {
      if (!marker.getClientRects().length) continue
      const row = marker.closest('.paged-block[data-block], [data-index]')
      if (!row) continue
      const block = Number(row.dataset.block ?? row.dataset.index)
      shown++
      last = Math.max(last, block)
      const number = Number.parseInt(marker.textContent, 10)
      if (number !== block + 1) wrong.push([block + 1, number])
    }
    return { shown, wrong, last }
  })
  const words = ({ shown, wrong }) => (wrong.length ? `${wrong.length} of ${shown} wrong (item ${wrong[0][0]} shows ${wrong[0][1]})` : `${shown} right`)
  const jump = async (block) => {
    await page.evaluate((b) => window.__fastDocViewTest.scrollToBlock(b), block)
    await waitFor(`block ${block} shown`, () => page.evaluate((b) =>
      [...document.querySelectorAll('.list-marker')].some((marker) => {
        const row = marker.closest('.paged-block[data-block], [data-index]')
        return !!row && marker.getClientRects().length > 0 && Math.abs(Number(row.dataset.block ?? row.dataset.index) - b) < 40
      }), block), 60_000)
  }
  /** The numbers once right, or as they stand after RIGHT_WITHIN_MS; `ms`: how long it took. */
  const settled = async () => {
    const began = Date.now()
    let seen = await items()
    while ((seen.wrong.length || !seen.shown) && Date.now() - began < RIGHT_WITHIN_MS) { await page.waitForTimeout(50); seen = await items() }
    return { ...seen, ms: Date.now() - began }
  }

  for (const view of ['continuous', 'pages']) for (const before of ['the end not seen before', 'the end seen before']) {
    await check(`list numbers, ${view} view, ${before}: an Enter at the top of ${ITEMS} items, then the end`, async () => {
      const file = path.join(root, `list-${view}-${before.includes('not') ? 1 : 2}.docx`)
      writeList(file, scratch)
      const open = async () => {
        await page.evaluate((p) => {
          const name = p.split(/[\\/]/).pop()
          window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
        }, file)
        await waitFor('the text', async () => ((await state())?.blockCount ?? 0) > 0, 90_000)
        await waitFor('the index', async () => (await state())?.isIndexComplete, 120_000)
        await inView()
      }
      const inView = async () => {
        await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), view === 'pages')
        if (view === 'pages') await waitFor('pages', () => page.evaluate(() => !!document.querySelector('.paged-page')), 60_000)
      }
      await open()
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
      // the file is closed and opened again for editing: no state meanwhile
      await waitFor('the document open for editing', async () => {
        const now = await state()
        return now?.isIndexComplete && now.blockCount > ITEMS && now.editorIdle === true
      }, 60_000)
      await page.locator('[contenteditable="true"] [data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
      await inView()
      // the items and the block of the section's properties after them
      const count = (await state()).blockCount
      if (before === 'the end seen before') { await jump(ITEMS - 1); await settled() }
      await jump(0)
      const first = page.locator('.list-marker:visible').first()
      await first.waitFor({ timeout: 60_000 })
      await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
      await page.keyboard.press('End')
      await page.keyboard.press('Enter')
      await waitFor('the new item', async () => (await state())?.blockCount === count + 1, 15_000)
      const notes = []
      await jump(ITEMS)
      notes.push(`at once ${words(await items())}`)
      const own = await settled()
      notes.push(`by itself after ${own.ms} ms ${words(own)}`)
      // the reader stays at the end while the numbers come right: pages between it and the caret's are nobody's to lay out now
      const stayed = own.last > ITEMS - 100
      if (!stayed) notes.push(`the end is not shown any more: the last item drawn is ${own.last + 1}`)
      const failed = own.wrong.length > 0 || !own.shown || !stayed
      // what else would bring them right, for the cause
      await jump(ITEMS / 2)
      const middle = await settled()
      notes.push(`the middle after ${middle.ms} ms ${words(middle)}`)
      await jump(ITEMS)
      notes.push(`back at the end ${words(await settled())}`)
      const written = fs.statSync(file).mtimeMs
      await page.keyboard.press('Control+s')
      await waitFor('the file written', async () => fs.statSync(file).mtimeMs !== written, 30_000)
      await page.waitForTimeout(1500)
      const saved = await settled()
      notes.push(`after a save ${words(saved)}`)
      await page.evaluate((p) => { const { tabStore } = window.__khTest; tabStore.closeTab(tabStore.tabs.find((tab) => tab.localFilePath === p).id, false, true) }, file)
      await page.waitForTimeout(1000)
      await open()
      await jump(ITEMS)
      const reopened = await settled()
      notes.push(`after a reopen ${words(reopened)}`)
      await page.evaluate((p) => { const { tabStore } = window.__khTest; tabStore.closeTab(tabStore.tabs.find((tab) => tab.localFilePath === p).id, false, true) }, file)
      log(`RESULT listNumbers.${view} ${notes.join('; ')}`)
      if (failed || middle.wrong.length || saved.wrong.length || reopened.wrong.length) throw new Error(notes.join('; '))
      return notes.join('; ')
    }, 300_000)
  }

  // Enter held at the top while the same document's end is shown in another window: what the counting costs the keys, and what
  // the other window shows meanwhile. Beside it the same text with no list, and Monaco (monaco-held-enter.mjs, same run).
  await page.evaluate(installHeldMeter)
  for (const view of ['continuous', 'pages']) for (const numbered of [false, true]) {
    await check(`Enter held at the top, ${view} view, ${numbered ? 'a list' : 'no list'} of ${ITEMS}, its end in another window`, async () => {
      const file = path.join(root, `held-${view}-${numbered ? 'list' : 'plain'}.docx`)
      writeList(file, scratch, numbered)
      const openTab = () => page.evaluate((p) => {
        const name = p.split(/[\\/]/).pop()
        return window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p, windowKey: '' }).id
      }, file)
      const close = () => page.evaluate((p) => { const { tabStore } = window.__khTest; for (const tab of tabStore.tabs.filter((one) => one.localFilePath === p)) tabStore.closeTab(tab.id, false, true) }, file)
      try {
        const ready = async () => {
          await waitFor('the text', async () => ((await state())?.blockCount ?? 0) > 0, 90_000)
          await waitFor('the index', async () => (await state())?.isIndexComplete, 120_000)
        }
        const inView = async () => {
          await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), view === 'pages')
          if (view === 'pages') await waitFor('pages', () => page.evaluate(() => !!document.querySelector('.paged-page')), 60_000)
        }
        const editorTab = await openTab()
        await ready()
        await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
        await waitFor('the document open for editing', async () => {
          const now = await state()
          return now?.isIndexComplete && now.blockCount > ITEMS && now.editorIdle === true
        }, 60_000)
        await inView()
        // a second tab of the file, moved to a window of its own; the test hook is the last mounted view's, so both are kept
        await page.evaluate(() => { window.__editorHook = window.__fastDocViewTest; window.__windowsBefore = new Set(window.__khTest.allHostWindows()) })
        await openTab()
        await waitFor('the second view', () => page.evaluate(() => !!window.__fastDocViewTest && window.__fastDocViewTest !== window.__editorHook), 60_000)
        await page.evaluate(() => { const { tabStore } = window.__khTest; tabStore.moveTabToWindow(tabStore.tabs.at(-1).id, null) })
        await waitFor('the other window', () => page.evaluate(() => {
          window.__other = window.__khTest.allHostWindows().find((one) => !window.__windowsBefore.has(one))
          return !!window.__other?.document.querySelector('[data-fast-doc-view-text-root]')
        }), 60_000)
        await ready()
        await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), view === 'pages')
        if (view === 'pages') await waitFor('pages in the other window', () => page.evaluate(() => !!window.__other.document.querySelector('.paged-page')), 60_000)
        await page.evaluate((b) => window.__fastDocViewTest.scrollToBlock(b), ITEMS - 1)
        /** The other window's drawn blocks past the middle: how many, and how far their numbers are from their places at most. */
        const other = () => page.evaluate((middle) => {
          let shown = 0, off = 0
          for (const marker of window.__other.document.querySelectorAll('.list-marker')) {
            const row = marker.closest('.paged-block[data-block], [data-index]')
            const block = Number(row?.dataset.block ?? row?.dataset.index)
            if (!(block > middle)) continue
            shown++
            off = Math.max(off, Math.abs(Number.parseInt(marker.textContent, 10) - block - 1))
          }
          return { shown, off }
        }, ITEMS / 2)
        if (numbered) await waitFor('the end in the other window', async () => (await other()).shown > 0, 60_000)
        else await page.waitForTimeout(1500)
        const count = (await page.evaluate(() => window.__editorHook.state().blockCount))
        // the window a tab left shows its first tab, not the one it showed before (tabStore leaveWindowIfEmpty)
        await page.evaluate((id) => { window.__khTest.tabStore.activeTabId = id }, editorTab)
        await page.bringToFront()
        await page.locator('[contenteditable="true"] [data-fast-doc-view-text-root]:visible').first().click()
        await page.keyboard.press('End')
        await page.evaluate(() => {
          performance.setResourceTimingBufferSize(5000)
          const block = () => {
            const node = document.getSelection()?.anchorNode
            const row = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('.paged-block[data-block], [data-index]')
            return row ? Number(row.dataset.block ?? row.dataset.index) : -1
          }
          const at = block()
          window.__heldMeter.caret = () => block() - at
          performance.clearResourceTimings()
        })
        let most = 0
        const { released, ...numbers } = await holdEnter(page, numbered ? async (press) => { if (press % 10 === 9) most = Math.max(most, (await other()).off) } : undefined)
        await waitFor('every Enter in the file', () => page.evaluate((n) => { const now = window.__editorHook.state(); return now.blockCount === n && now.editorIdle === true && now.unacknowledgedDraws === 0 }, count + HELD_PRESSES), 120_000)
        let end = numbered ? await other() : { shown: 1, off: 0 }
        while ((end.off || !end.shown) && Date.now() - released < 60_000) { await page.waitForTimeout(20); end = await other() }
        const rightAfter = Date.now() - released
        await page.waitForTimeout(500)
        const calls = await page.evaluate(() => {
          const seen = {}
          for (const one of performance.getEntriesByType('resource')) { const op = /op=(\w+)/.exec(one.name)?.[1]; if (op) seen[op] = (seen[op] ?? 0) + 1 }
          return seen
        })
        // the first key after a pause, the numbers being counted: Enter, 200 ms, then one more key
        const paused = {}
        for (const [name, key] of [['Enter', 'Enter'], ['letter', 'q']]) paused[name] = await keyAfterPause(page, key, () => page.evaluate((letter) => {
          const row = () => { const node = document.getSelection()?.anchorNode; return (node?.nodeType === 1 ? node : node?.parentElement)?.closest('.paged-block[data-block], [data-index]') ?? null }
          const place = () => { const at = row(); return at ? Number(at.dataset.block ?? at.dataset.index) : -1 }
          const block = place(), length = row()?.textContent.length ?? 0
          window.__heldMeter.caret = letter ? () => (place() === block ? row().textContent.length - length : 0) : () => place() - block
        }, key !== 'Enter'))
        const notes = `${JSON.stringify(numbers)}; the first key after a pause ${JSON.stringify(paused)}; ${numbered ? `the end in the other window: off by ${most} at most while held, right ${rightAfter} ms after the key was let go; ` : ''}calls ${JSON.stringify(calls)}`
        log(`RESULT heldEnter.${view}.${numbered ? 'list' : 'plain'} ${notes}`)
        if (numbers.shown !== HELD_PRESSES || end.off || !end.shown) throw new Error(notes)
        return notes
      } catch (error) {
        log(`tabs when it failed: ${await page.evaluate(() => { const { tabStore } = window.__khTest; return JSON.stringify({ active: tabStore.activeTabId, focused: tabStore.focusedWindow, tabs: tabStore.tabs.map((tab) => [tab.id, tab.route, tab.windowKey ?? '', tab.localFileName ?? '']) }) })}`)
        throw error
      } finally { await close() }                               // its window too: the next check starts from the main one
    }, 300_000)
  }
}
