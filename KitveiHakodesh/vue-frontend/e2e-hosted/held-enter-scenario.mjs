/**
 * `--held-enter` scenario of the hosted rig: Enter held for two seconds at the top of 50,000 paragraphs, the file open in one
 * window, in two, and in the Pages view. Each press in the file soon after it is made, few asks for blocks, a jump right after shown, and key to
 * paint beside Monaco's of the same run (monaco-held-enter.mjs, before this).
 */
import fs from 'node:fs'
import path from 'node:path'
import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping'
import { HELD_PRESSES, holdEnter, installHeldMeter, installHeldTrace } from './held-enter-meter.mjs'
import { writeDocxParts } from './docx-files.mjs'
import { logProfile } from './replace-speed-scenario.mjs'

const PARAGRAPHS = 50_000
/** The last press in the file at most this long after the key is let go. */
const IN_FILE_WITHIN_MS = 1_000
/** The middle shown at most this long after a jump there. */
const SHOWN_WITHIN_MS = 1_000
/** The asks have ended once none ran for this long (the rows beyond the window are read once the edits rest: useFastDocViewDocument.ts READ_AHEAD_AFTER_EDIT_MS). */
const QUIET_MS = 500
/**
 * The most requests for blocks a window may make for the held key. Its rows once for each Enter that got into the file and once after the last
 * (one ask of a place runs at a time, and fits one request); the rows beyond them, one request a side, once the edits rest; and each time
 * the view, following the caret down by a row of `rowPx` a press, mounts more rows (at least 1,200 px of them at once, or 40 rows:
 * useWindowedScrollerWindow.ts MIN_EDGE_PX, EXTEND_ROWS), those rows and the ones after them.
 */
const mostRequests = (rowPx) => HELD_PRESSES + 1 + 2 + 2 * Math.ceil(HELD_PRESSES / Math.min(40, Math.ceil(1200 / rowPx)))
/** Every page of the document laid out (as command-speed-scenario.mjs waits). */
const LAID_OUT_WITHIN_MS = 240_000
/** A frame: how much slower than Monaco's a time may be and still be the same to the eye. */
const FRAME_MS = 17

const PARAGRAPH = (i, properties = '', look = '') => `<w:p><w:pPr>${properties}<w:bidi/></w:pPr><w:r><w:rPr>${look}<w:rtl/></w:rPr><w:t>שורה ${i} של טקסט רגיל לבדיקה</w:t></w:r></w:p>`

function writeParagraphs(file, body = Array.from({ length: PARAGRAPHS }, (_, i) => PARAGRAPH(i)).join(''), styles = '') {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${styles && '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'}</Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    ...(styles && {
      'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
      'word/styles.xml': `${head}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`,
    }),
  })
}

/** Paragraphs whose second half is no copy of the first (DocxParagraphEditor.Split), and one whose runs carry the line heights: the Enters drawn here are those of the file. */
const UNLIKE_HALVES = [
  { at: 20, what: 'a page break before the paragraph says itself', properties: '<w:pageBreakBefore/>' },
  { at: 10, what: 'a style with contextual spacing', properties: '<w:pStyle w:val="Close"/>' },
  { at: 5, what: 'text larger than its paragraph', look: '<w:sz w:val="40"/><w:szCs w:val="40"/>' },
]
const CLOSE_STYLE = '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Close"><w:name w:val="Close"/><w:pPr><w:spacing w:before="200" w:after="160"/><w:contextualSpacing/></w:pPr></w:style>'

/** The source of a profile's place, by the source maps beside the rig's own build (`dir`). */
function sourcesOf(dir) {
  const maps = new Map()
  return ({ url, lineNumber, columnNumber }) => {
    if (!/\.js$/.test(url)) return null
    const name = new URL(url).pathname
    if (!maps.has(name)) {
      try { maps.set(name, new TraceMap(fs.readFileSync(path.join(dir, `${name}.map`), 'utf8'))) } catch { maps.set(name, null) }          // no map: told by the built place
    }
    const map = maps.get(name), at = map && originalPositionFor(map, { line: lineNumber + 1, column: columnNumber })
    return at?.source ? `${at.name ?? ''}@${at.source.split('/').pop()}:${at.line}` : null
  }
}

/** What each press of a traced hold cost, and the long frames, as lines of the log (ms from the hold's start). */
function logTrace({ keys, shown, from }, trace, log) {
  const at = (time) => time === undefined ? '-' : (time - from).toFixed(0)
  // (the pass's name gives the blocks it goes over and how many of them it laid out itself: the others stand by their kept heights)
  const blocksOf = ({ name }) => Number(/(\d+) blocks laid out/.exec(name)?.[1] ?? 0)
  keys.forEach((key, press) => {
    const edited = trace.edits[press], next = trace.edits[press + 1] ?? Infinity
    const passes = trace.passes.filter(({ startTime }) => startTime >= edited && startTime < next)
    log(`TRACE press ${press + 1}: key ${at(key)}, edit drawn ${at(edited)}, laid out ${at(trace.laidOut.find((time) => time >= edited))}, shown ${at(key + shown[press])}; `
      + `${passes.length} passes, ${passes.reduce((sum, one) => sum + blocksOf(one), 0)} blocks laid out: ${passes.map((one) => `${at(one.startTime)} +${one.duration.toFixed(1)} ms ${one.name.slice(11)}`).join(' | ')}`)
  })
  const { frames } = trace, gaps = frames.slice(1).map((time, i) => time - frames[i])
  log(`TRACE frames ${frames.length}, longest between two ${Math.max(0, ...gaps).toFixed(0)} ms; blocks laid out in all ${trace.passes.reduce((sum, one) => sum + blocksOf(one), 0)} in ${trace.passes.length} passes, ${trace.passes.reduce((sum, one) => sum + one.duration, 0).toFixed(0)} ms`)
  if (!trace.isLongTold) log('TRACE long frames: this browser does not tell them')
  for (const one of [...trace.long].sort((a, b) => b.duration - a.duration).slice(0, 12))
    log(`TRACE long frame at ${at(one.startTime)}, ${one.duration.toFixed(0)} ms, rendering from ${at(one.renderStart)}, style and layout from ${at(one.styleAndLayoutStart)}: `
      + one.scripts.sort((a, b) => b.duration - a.duration).slice(0, 5).map((script) => `${script.invoker} ${script.name}@${script.at} ${script.duration.toFixed(0)} ms (style / layout forced ${script.forced.toFixed(0)})`).join(' | '))
}

/** `monacoResults`: null where speed is not judged (run-linux-rig.mjs). */
export async function runHeldEnter({ page, check, waitFor, root, log, monacoResults }) {
  const monaco = monacoResults === null ? [] : JSON.parse(fs.readFileSync(monacoResults, 'utf8'))
  /** Monaco's middle round of three, by its median. */
  const theirs = [...monaco].sort((a, b) => a.median - b.median)[1]
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await page.evaluate(installHeldMeter)
  /** The asks for blocks since it was emptied. */
  let asks = []
  page.on('console', (message) => {
    const asked = /-> fastDocViewBlocks .*first: (\d+), count: (\d+)/.exec(message.text())
    if (asked) asks.push({ first: Number(asked[1]), count: Number(asked[2]) })
  })
  /** Of the window at the top, or the one at the end: how many asks, and how often the block asked for most was. */
  const asksOf = (isAtEnd) => {
    const times = new Map(), own = asks.filter((one) => (one.first >= PARAGRAPHS / 2) === isAtEnd)
    for (const { first, count } of own) for (let index = first; index < first + count; index++) times.set(index, (times.get(index) ?? 0) + 1)
    return { requests: own.length, mostOfOneBlock: Math.max(0, ...times.values()) }
  }

  // what is drawn while the key is held is what the file has: no page more then than after, and no line of another height once the file is read
  await check('Enter held where the halves differ, the Pages view: the pages and lines drawn meanwhile are the file\'s', async () => {
    const file = path.join(root, 'held-enter-halves.docx')
    writeParagraphs(file, Array.from({ length: 40 }, (_, i) => { const unlike = UNLIKE_HALVES.find(({ at }) => at === i); return PARAGRAPH(i, unlike?.properties, unlike?.look) }).join(''), CLOSE_STYLE)
    const id = await page.evaluate((p) => window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: 'halves', localFileName: 'held-enter-halves.docx', localFilePath: p, windowKey: '' }).id, file)
    const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
    const problems = [], notes = []
    await waitFor('the text', async () => (await state())?.isIndexComplete && (await state()).blockCount >= 40, 90_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
    await waitFor('the document open for editing', async () => (await state())?.editorIdle === true, 60_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
    await waitFor('the pages', () => page.evaluate(() => !!document.querySelector('.paged-block[data-block][data-fast-doc-view-text-root]')), 60_000)
    // from the last to the first: the numbers before are as they were
    for (const { at, what } of UNLIKE_HALVES) {
      await page.evaluate((b) => window.__fastDocViewTest.scrollToBlock(b), at)
      const row = page.locator(`.paged-block[data-block="${at}"]:visible`, { hasText: `שורה ${at} ` }).last()          // (a page holds the next one's first paragraphs too, cut off: the last copy is the one shown)
      await row.click({ timeout: 15_000 })
      await page.keyboard.press('End')
      await page.waitForTimeout(1000)
      await page.evaluate((at) => {
        const row = (index) => document.querySelector(`.paged-block[data-block="${index}"]`)
        const caret = () => { const node = document.getSelection()?.anchorNode; return Number((node?.nodeType === 1 ? node : node?.parentElement)?.closest('.paged-block[data-block]')?.dataset.block ?? -1) }
        const pages = () => window.__fastDocViewTest.pagesState().estimatedTotalPages
        window.__heldMeter.caret = () => caret() - at
        /** The heights of the last new paragraphs shown, by their number, and how many pages there are. */
        window.__halves = { most: 0, isOn: true, look: () => { const last = caret(); return { pages: pages(), lines: [6, 5, 4, 3].map((back) => { const box = row(last - back)?.firstElementChild?.getBoundingClientRect(); return box ? Math.round(box.height * 4) / 4 : null }) } } }
        const frame = () => { if (!window.__halves.isOn) return; window.__halves.most = Math.max(window.__halves.most, pages()); requestAnimationFrame(frame) }
        requestAnimationFrame(frame)
      }, at)
      await holdEnter(page)
      const held = await page.evaluate(() => { window.__halves.isOn = false; return { ...window.__halves.look(), most: window.__halves.most } })
      await waitFor('every Enter in the file', async () => { const now = await state(); return now.editorIdle === true && now.unacknowledgedDraws === 0 }, 60_000)
      await page.waitForTimeout(1500)                          // read from the file again
      const after = await page.evaluate(() => window.__halves.look())
      notes.push(`${what}: held ${JSON.stringify(held)}, after ${JSON.stringify(after)}`)
      if (held.most > after.pages + 1) problems.push(`${what}: ${held.most} pages while held, ${after.pages} in the file`)
      if (held.lines.some((height, i) => height === null || !(height > 0) || Math.abs(height - after.lines[i]) > 0.5)) problems.push(`${what}: lines of ${held.lines} px while held, ${after.lines} after`)
    }
    await page.evaluate((one) => window.__khTest.tabStore.closeTab(one, false, true), id)
    const question = page.locator('.dlg-card:visible', { has: page.locator('.confirm-desc', { hasText: 'held-enter-halves' }) })
    const isOpen = () => page.evaluate((one) => window.__khTest.tabStore.tabs.some((tab) => tab.id === one), id)
    await waitFor('the tab closed, or its question', async () => !(await isOpen()) || await question.count() > 0, 15_000)
    if (await isOpen()) await question.locator('.dlg-btn[data-answer="confirm"]').click({ timeout: 15_000 })
    log(`RESULT heldEnter.halves ${notes.join('; ')}`)
    if (problems.length) throw new Error(`${problems.join('; ')} (${notes.join('; ')})`)
    return notes.join('; ')
  }, 300_000)

  for (const { leg, windows, inPages, what } of [
    { leg: '1windows', windows: 1, inPages: false, what: 'one window' },
    { leg: '2windows', windows: 2, inPages: false, what: 'the end in a second window' },
    { leg: 'pages', windows: 1, inPages: true, what: 'the Pages view' },
  ]) {
    const name = `Enter held at the top of ${PARAGRAPHS} paragraphs, ${what}`
    let seen = null, held = null, rowPx = 0
    await check(`${name}: every press in the file ${IN_FILE_WITHIN_MS} ms after the key is let go, a jump right after shown`, async () => {
      const file = path.join(root, `held-enter-${leg}.docx`)
      writeParagraphs(file)
      const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
      /** The last mounted view (`window.__fastDocViewTest`) shown as pages or continuous; `inOther`: it is in the second window. */
      const showView = async (asPages, inOther = false) => {
        await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), asPages)
        await waitFor(asPages ? 'the pages' : 'the continuous view', () => page.evaluate(([on, other]) => {
          const { document: shownIn } = other ? window.__other : window
          const isPages = !!shownIn.querySelector('.paged-block[data-block][data-fast-doc-view-text-root]')
          return isPages === on && !!shownIn.querySelector('[data-fast-doc-view-text-root]')
        }, [asPages, inOther]), 60_000)
      }
      const openTab = () => page.evaluate((p) => {
        const title = p.split(/[\\/]/).pop()
        return window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p, windowKey: '' }).id
      }, file)
      let editorTab = null, failure = null
      try {
        editorTab = await openTab()
        await waitFor('the text', async () => ((await state())?.blockCount ?? 0) > 0, 90_000)
        await waitFor('the index', async () => (await state())?.isIndexComplete, 120_000)
        await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
        await waitFor('the document open for editing', async () => {
          const now = await state()
          return now?.isIndexComplete && now.blockCount > PARAGRAPHS && now.editorIdle === true
        }, 60_000)
        await showView(inPages)
        if (inPages) await waitFor('the pages laid out', () => page.evaluate(() => { const pages = window.__fastDocViewTest.pagesState(); return !!pages && pages.dirtyBlocks === 0 && !pages.hasLayoutWork }), LAID_OUT_WITHIN_MS)
        if (windows === 2) {
          // A second tab of the file, moved to a window of its own, at the end. A tab not shown has no view: this window's view goes when the
          // second tab opens and another one is mounted when its tab is shown again, so each hook is taken once its view is there to stay.
          await page.evaluate(() => { window.__firstHook = window.__fastDocViewTest; window.__windowsBefore = new Set(window.__khTest.allHostWindows()) })
          await openTab()
          await waitFor('the second view', () => page.evaluate(() => !!window.__fastDocViewTest && window.__fastDocViewTest !== window.__firstHook), 60_000)
          await page.evaluate(() => { const { tabStore } = window.__khTest; tabStore.moveTabToWindow(tabStore.tabs.at(-1).id, null) })
          await waitFor('the second window', () => page.evaluate(() => {
            window.__other = window.__khTest.allHostWindows().find((one) => !window.__windowsBefore.has(one))
            return !!window.__other?.document.querySelector('[data-fast-doc-view-text-root]')
          }), 60_000)
          await waitFor('its index', async () => (await state())?.isIndexComplete, 60_000)
          // Pages is the default of a new tab: this leg is about the continuous view (a Pages view beside it lays out the whole document again)
          await showView(false, true)
          await page.evaluate((b) => window.__fastDocViewTest.scrollToBlock(b), PARAGRAPHS - 1)
          await waitFor('the end in the second window', () => page.evaluate((n) => window.__other.document.body.textContent.includes(`שורה ${n} `), PARAGRAPHS - 1), 60_000)
          // the window a tab left shows its first tab, not the one it showed before (tabStore leaveWindowIfEmpty)
          await page.evaluate((id) => { window.__otherHook = window.__fastDocViewTest; window.__khTest.tabStore.activeTabId = id }, editorTab)
          await waitFor('the first tab shown again', () => page.evaluate(() => !!window.__fastDocViewTest && window.__fastDocViewTest !== window.__otherHook), 60_000)
          await waitFor('its text to edit', async () => { const now = await state(); return now?.isIndexComplete && now.blockCount > PARAGRAPHS && now.editorIdle === true }, 60_000)
          await showView(false)
        }
        await page.bringToFront()
        const text = page.locator('[contenteditable="true"] [data-fast-doc-view-text-root]:visible').first()
        await text.waitFor({ timeout: 60_000 })
        const hook = await page.evaluateHandle(() => window.__fastDocViewTest)
        const otherHook = windows === 2 ? await page.evaluateHandle(() => window.__otherHook) : null
        /** No view asks for blocks, for QUIET_MS on end. */
        const asksEnded = async () => {
          let quietSince = null
          await waitFor('the asks to end', async () => {
            const underWay = await page.evaluate((views) => views.reduce((sum, view) => sum + (view?.state().asksUnderWay ?? 0), 0), [hook, otherHook])
            if (underWay > 0) quietSince = null
            else quietSince ??= Date.now()
            return quietSince !== null && Date.now() - quietSince >= QUIET_MS
          }, 60_000)
        }
        const now = () => hook.evaluate((one) => one.state())
        const { blockCount } = await now()
        rowPx = await text.evaluate((row) => (row.closest('[data-index], .paged-block[data-block]') ?? row).getBoundingClientRect().height)
        await text.click()
        await page.keyboard.press('Control+Home')
        await page.keyboard.press('End')
        await page.waitForTimeout(500)
        await asksEnded()
        /** The meter counts from the caret's block now. */
        const countFromHere = () => page.evaluate(() => {
          const block = () => {
            const node = document.getSelection()?.anchorNode
            const row = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('[data-index], .paged-block[data-block]')
            return row ? Number(row.dataset.index ?? row.dataset.block) : -1
          }
          const at = block()
          window.__heldMeter.caret = () => block() - at
        })
        await countFromHere()
        asks = []
        const { released, ...numbers } = await holdEnter(page)
        seen = numbers
        let last = null
        const inFile = async () => { last = await now(); return last.blockCount === blockCount + HELD_PRESSES && last.editorIdle === true && last.unacknowledgedDraws === 0 }
        try { await waitFor('every Enter in the file', inFile, 120_000) }
        catch (error) { throw new Error(`${error.message}: ${JSON.stringify({ blocks: last?.blockCount - blockCount, idle: last?.editorIdle, unacknowledged: last?.unacknowledgedDraws, pending: last?.editorPendingInputs, asks: asks.length, ...numbers })}`) }
        const written = Date.now() - released
        // counted once every ask has ended: those the last edits caused too
        await asksEnded()
        held = [asksOf(false), ...(windows === 2 ? [asksOf(true)] : [])]
        // the second window reads nothing for them: its rows are kept, each under its new number
        const wrongRows = windows === 2 ? await page.evaluate((moved) => {
          const rows = [...window.__other.document.querySelectorAll('[data-index]')].filter((row) => /שורה \d+ /.test(row.textContent))
          const wrong = rows.filter((row) => Number(/שורה (\d+) /.exec(row.textContent)[1]) !== Number(row.dataset.index) - moved)
          return rows.length === 0 ? ['no row is shown'] : wrong.map((row) => `row ${row.dataset.index}: ${row.textContent.slice(0, 30)}`)
        }, HELD_PRESSES) : []
        // right after more presses: the reader jumps before they are all in the file
        for (let press = 0; press < 5; press++) await page.keyboard.press('Enter')
        const jumped = Date.now()
        const middle = PARAGRAPHS / 2
        await hook.evaluate((one, b) => { void one.scrollToBlock(b) }, middle)
        await waitFor('the middle shown', () => page.evaluate(([b, moved]) => [...document.querySelectorAll('[data-index], .paged-block[data-block]')].some((row) => {
          const index = Number(row.dataset.index ?? row.dataset.block)
          return row.getClientRects().length > 0 && Math.abs(index - b) < 40 && row.textContent.includes(`שורה ${index - moved} `)
        }), [middle, HELD_PRESSES + 5]), 30_000)
        const shown = Date.now() - jumped
        // why: once more at the top, each press's times and the CPU profile in the log, their cost in none of the numbers above
        if (inPages) {
          await waitFor('the edits in the file', async () => { const at = await now(); return at.editorIdle === true && at.unacknowledgedDraws === 0 }, 60_000)
          await page.keyboard.press('Control+Home')
          await page.keyboard.press('End')
          await waitFor('the pages laid out', () => page.evaluate(() => { const pages = window.__fastDocViewTest.pagesState(); return !!pages && pages.dirtyBlocks === 0 && !pages.hasLayoutWork }), LAID_OUT_WITHIN_MS)
          await asksEnded()
          await countFromHere()
          const session = await page.context().newCDPSession(page)
          await page.evaluate(installHeldTrace)
          await session.send('Profiler.enable')
          await session.send('Profiler.setSamplingInterval', { interval: 200 })
          await session.send('Profiler.start')
          // the profiler's own start holds the page: not in the first press's frame
          await page.waitForTimeout(1000)
          const drawn = () => page.evaluate(() => window.__fastDocViewTest.pagesState().blocksDrawn), drawnBefore = await drawn()
          const { times, ...traced } = await holdEnter(page, undefined, true)
          const drawnAfter = await drawn()
          log(`TRACE blocks put on the pages for ${HELD_PRESSES} presses: ${drawnAfter.made - drawnBefore.made} drawn, ${drawnAfter.kept - drawnBefore.kept} stayed`)
          const { profile } = await session.send('Profiler.stop')
          const trace = await page.evaluate(() => window.__heldTrace.stop())
          await session.detach()
          log(`TRACE profiled once more: ${JSON.stringify(traced)}`)
          logTrace(times, trace, log)
          logProfile('heldEnter', profile, 40, sourcesOf(path.join(root, 'host', 'KitveiHakodesh')))
          if (process.env.NOTEBOOK_ARTIFACTS) {
            fs.mkdirSync(process.env.NOTEBOOK_ARTIFACTS, { recursive: true })
            fs.writeFileSync(path.join(process.env.NOTEBOOK_ARTIFACTS, 'held-enter-pages.cpuprofile'), JSON.stringify(profile))
          }
        }
        const notes = `every press in the file ${written} ms after the key was let go; asks for blocks, by window: ${JSON.stringify(held)}; the middle shown ${shown} ms after a jump; ${JSON.stringify(numbers)}`
        log(`RESULT heldEnter.${leg} ${notes}`)
        const problems = []
        if (numbers.keys !== HELD_PRESSES || numbers.shown !== HELD_PRESSES) problems.push(`${numbers.shown} of ${HELD_PRESSES} presses drawn, ${numbers.keys} came`)
        if (written > IN_FILE_WITHIN_MS) problems.push(`the last press in the file only after ${written} ms`)
        // and once more at least, after the last one: what is drawn here is the file's
        if (held[0].requests === 0) problems.push('the window typed in read nothing after the edits')
        if (wrongRows.length > 0) problems.push(`the second window shows ${wrongRows.length} rows wrong: ${wrongRows.slice(0, 3).join('; ')}`)
        if (shown > SHOWN_WITHIN_MS) problems.push(`the middle only after ${shown} ms`)
        if (problems.length) throw new Error(`${problems.join('; ')} (${notes})`)
        return notes
      } catch (error) {
        failure = error
        throw error
      } finally {
        // the file's last tab asks what to do with the edits not saved (AutoSave is off for a user's own file): given up
        try {
          const tabs = await page.evaluate((p) => window.__khTest.tabStore.tabs.filter((one) => one.localFilePath === p).map((one) => one.id), file)
          const isOpen = (id) => page.evaluate((one) => window.__khTest.tabStore.tabs.some((tab) => tab.id === one), id)
          for (const id of tabs.sort((first, second) => (first === editorTab) - (second === editorTab))) {
            await page.evaluate((one) => window.__khTest.tabStore.closeTab(one, false, true), id)
            // the question about this file (WindowOverlays.vue names each file in it), no other dialog
            const question = page.locator('.dlg-card:visible', { has: page.locator('.confirm-desc', { hasText: `held-enter-${leg}` }) })
            await waitFor('the tab closed, or its question', async () => !(await isOpen(id)) || await question.count() > 0, 15_000)
            if (await isOpen(id)) await question.locator('.dlg-btn[data-answer="confirm"]').click({ timeout: 15_000 })
            await waitFor('the tab closed', async () => !(await isOpen(id)), 15_000)
          }
        } catch (error) {
          if (!failure) throw error
          log(`the file was not closed after the failure: ${error.message}`)          // the failure itself is what is reported
        }
      }
    }, inPages ? 300_000 + LAID_OUT_WITHIN_MS : 300_000)
    // A check of its own: in the Pages view the asks are the page layout's, not the fetches'. An edit tells which blocks elsewhere read otherwise
    // (FastDocView.Docx.DocxBlocksChange; this file has no list, note or field), and every other one is kept and moved, by the pages' own cache
    // (pagedBlockCache.ts splice) and the view's (useFastDocViewDocument.ts reachBlocks). So an Enter reads its own blocks and what it brings into view:
    // the limit is the continuous view's in both views.
    await check(`${name}: few asks for blocks`, async () => {
      if (!held) throw new Error('not measured')
      const problems = [], most = mostRequests(rowPx)
      held.forEach(({ requests, mostOfOneBlock }, at) => {
        // a block is old again only when an Enter gets into the file, and one ask of a place runs: never asked for more often than the key was pressed
        if (mostOfOneBlock > HELD_PRESSES) problems.push(`a block asked for ${mostOfOneBlock} times by window ${at + 1}`)
        if (requests > most) problems.push(`${requests} requests by window ${at + 1}, at most ${most} meant (rows of ${Math.round(rowPx)} px)`)
      })
      const notes = `by window: ${JSON.stringify(held)}`
      if (problems.length) throw new Error(`${problems.join('; ')} (${notes})`)
      return notes
    }, 10_000)
    await check(`${name}: key to paint as Monaco's`, async () => {
      if (!seen) throw new Error('not measured')
      if (monacoResults === null) return { notChecked: 'no Monaco beside it here' }
      const notes = `median ${seen.median} / ${theirs.median}, p95 ${seen.p95} / ${theirs.p95}, worst ${seen.worst} / ${theirs.worst}, longest frame ${seen.longestFrame} / ${theirs.longestFrame} ms (ours / Monaco's)`
      log(`RESULT heldEnter.${leg}.monaco ${notes}`)
      if (seen.median > theirs.median + FRAME_MS || seen.p95 > theirs.p95 + FRAME_MS) throw new Error(notes)
      return notes
    }, 10_000)
  }
}
