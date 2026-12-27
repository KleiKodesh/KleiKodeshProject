/**
 * `--page-layout` scenario of the hosted rig: Word's Layout tab (Page Setup: Margins, Orientation, Size) on a 50,000-paragraph .docx in
 * the Pages view of the real desktop host. Each choice is timed INSIDE the page from the menu item's click to the frame that shows the
 * shown page with the new setup, then until every page is laid out again (idle steps), with the longest frame; undo and redo timed the
 * same way; Columns > Two (w:cols) the same, shown when the first shown page's text flows in two columns; the saved .docx's w:sectPr checked, and Word opening it without repair (when Word is on the runner). No Divine Name here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { readDocx, writeDocxParts } from './notebook-scenario.mjs'
import { logProfile } from './replace-speed-scenario.mjs'

const PARAGRAPHS = 50_000
const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
/** A4 portrait, 1 in margins: the document the choices start from. */
const SECT_PR = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>'

export async function runPageLayoutChecks({ page, check, waitFor, root, log, frontendDir }) {
  /** The longest frame any page-layout step may have (its own work and its idle layout), checked after all steps. */
  const LONGEST_FRAME_MAX = 100
  const frameOverruns = []
  /** Steps in which a row was hidden in some frame (never allowed: no blank frame on visible pages). */
  const hiddenLeft = []
  /** Steps in which a page was drawn during a background relayout's read phase (the scroller updating: never allowed). */
  const readPhaseDraws = []
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const pages = () => page.evaluate(() => window.__fastDocViewTest?.pagesState() ?? null)
  const result = (name, value) => log(`RESULT ${name} ${typeof value === 'string' ? value : JSON.stringify(value)}`)
  const scratch = path.join(root, 'page-layout-scratch')
  fs.mkdirSync(scratch, { recursive: true })
  const file = path.join(root, 'page-layout-50k.docx')
  const body = Array.from({ length: PARAGRAPHS }, (_, i) => `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>שורה ${i} של טקסט רגיל לבדיקת פריסת העמוד</w:t></w:r></w:p>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relationships}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}${SECT_PR}</w:body></w:document>`,
  }, scratch)
  const locales = ['he', 'en'].map((lang) => JSON.parse(fs.readFileSync(path.join(frontendDir, 'src', 'i18n', 'locales', lang, 'fastDocView.json'), 'utf8')).pageSetupGroup)
  const labels = (pick) => locales.map(pick)

  await page.evaluate(() => {
    window.__rigFrames = []
    window.__pagedViewTimings = true
    window.__windowedScrollerTimings = true
    // the most pages in the DOM in any frame of a step (reset when the step starts)
    window.__rigDomMax = 0
    // rows hidden while a background relayout draws them (PagedView deferRowDrawing): the most in a frame, per step
    window.__rigHiddenMax = 0
    const hiddenRows = () => [...document.querySelectorAll('.paged-view-layer')].filter((layer) => layer.style.visibility === 'hidden').length
    window.__rigHiddenRows = hiddenRows
    const sample = () => { window.__rigDomMax = Math.max(window.__rigDomMax, document.querySelectorAll('.paged-page').length); window.__rigHiddenMax = Math.max(window.__rigHiddenMax, hiddenRows()); requestAnimationFrame(sample) }
    requestAnimationFrame(sample)
    try { new PerformanceObserver((list) => { window.__rigFrames.push(...list.getEntries()) }).observe({ type: 'long-animation-frame', buffered: false }) }
    catch (error) { console.error('[rig] no long-animation-frame entries', error) }
  })
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  // a CPU profile of the first PROFILE_MS after each choice: where the layout's time goes (PROFILE lines in the log)
  const session = await page.context().newCDPSession(page)
  const PROFILE_MS = 20_000

  /**
   * Runs `act` in the page (a menu item's click, or a key) and times until the first shown page has `want` (its paper's width / height and
   * its text's left edge as fractions of the paper width), seen in a frame; then until no block is left to lay out again, with the
   * longest frame since `act` (Chromium's long-animation-frame entries).
   */
  async function timed(name, act, want) {
    await page.evaluate(() => { window.__rigFrames = [] })
    await session.send('Profiler.enable')
    await session.send('Profiler.setSamplingInterval', { interval: 500 })
    await session.send('Profiler.start')
    let profiling = true
    const stopProfile = async () => {
      if (!profiling) return
      profiling = false
      const { profile } = await session.send('Profiler.stop')
      logProfile(`pageLayout.${name}`, profile, 25)
    }
    const started = await page.evaluate(([kind, label, wanted]) => {
      const geometry = () => {
        for (const element of document.querySelectorAll('.paged-page')) {
          const box = element.getBoundingClientRect()
          if (box.bottom < 0 || box.top > innerHeight || box.width === 0) continue
          const body = element.querySelector(':scope > .paged-page-body')
          const text = body?.getBoundingClientRect()
          if (!text) continue
          const columns = Number(body.querySelector('.paged-columns')?.style.columnCount || 1)
          return { aspect: box.width / box.height, left: (text.left - box.left) / box.width, right: (box.right - text.right) / box.width, columns }
        }
        return null
      }
      const matches = (g) => g && Math.abs(g.aspect - wanted.aspect) < 0.01 && Math.abs(g.left - wanted.left) < 0.006 && Math.abs(g.right - wanted.right) < 0.006
        && (wanted.columns === undefined || g.columns === wanted.columns)
      let item = null
      if (kind === 'menu') {
        item = [...document.querySelectorAll('.context-menu *')].filter((one) => one.children.length === 0 || one.matches('button, [role^="menuitem"]'))
          .find((one) => label.some((l) => one.textContent.trim().startsWith(l)))
        if (!item) return { failed: `no menu item ${label.join(' / ')}`, menu: document.querySelector('.context-menu')?.textContent ?? null }
      }
      const t0 = performance.now()
      window.__rigT0 = t0
      window.__rigDomMax = 0
      window.__rigHiddenMax = 0
      window.__pagedReadPhases = 0
      window.__pagedReadPhaseDraws = 0
      window.__rigShown = (async () => {
        for (;;) {
          await new Promise((resolve) => requestAnimationFrame(resolve))
          const g = geometry()
          if (matches(g)) return { shownMs: Math.round(performance.now() - t0), geometry: g }
          if (performance.now() - t0 > 30_000) return { failed: 'not shown within 30 s', geometry: g, wanted }
        }
      })()
      if (item) item.click()
      return { started: true }
    }, [act.kind, act.label, want])
    if (started.failed) { await stopProfile(); throw new Error(`${name}: ${JSON.stringify(started)}`) }
    // a key: pressed right after the clock started (Playwright's own delay of a few ms is counted in)
    if (act.kind === 'key') await page.keyboard.press(act.label)
    const shown = await page.evaluate(() => window.__rigShown)
    if (shown.failed) { await stopProfile(); throw new Error(`${name}: ${JSON.stringify(shown)}`) }
    const shownFrames = await page.evaluate(() => (window.__rigFrames ?? []).filter((f) => f.startTime >= window.__rigT0 - 5).map((f) => Math.round(f.duration)))
    result(`pageLayout.${name}.shown`, { shownMs: shown.shownMs, longestFrameMs: shownFrames.reduce((a, b) => Math.max(a, b), 0) })
    const began = Date.now()
    try {
      await waitFor(`${name}: every page laid out again`, async () => {
        if (Date.now() - began > PROFILE_MS) await stopProfile()
        const s = await pages(); return s && s.dirtyBlocks === 0 && !s.hasLayoutWork
      }, 180_000)
    } finally { await stopProfile() }
    const allMs = Date.now() - began + shown.shownMs
    const frames = await page.evaluate(() => (window.__rigFrames ?? []).filter((f) => f.startTime >= window.__rigT0 - 5).map((f) => Math.round(f.duration)))
    // the longest frame's scripts, and every frame's over 90 ms (long-animation-frame attribution): what ran in them
    const longFrames = await page.evaluate(() => (window.__rigFrames ?? []).filter((f) => f.startTime >= window.__rigT0 - 5)
      .sort((a, b) => b.duration - a.duration).filter((f, i) => i === 0 || f.duration > 90).slice(0, 5).map((f) => ({ measures: performance.getEntriesByType('measure').filter((m) => m.startTime < f.startTime + f.duration && m.startTime + m.duration > f.startTime).map((m) => `${m.name} ${Math.round(m.duration)}`).slice(0, 16), at: Math.round(f.startTime - window.__rigT0), ms: Math.round(f.duration),
        layoutMs: Math.round(f.styleAndLayoutStart ? f.startTime + f.duration - f.styleAndLayoutStart : 0),
        scripts: (f.scripts ?? []).slice(0, 8).map((x) => ({ ms: Math.round(x.duration), forcedLayoutMs: Math.round(x.forcedStyleAndLayoutDuration ?? 0), fn: x.sourceFunctionName, invoker: x.invoker, at: `${(x.sourceURL || '').split('/').pop()}:${x.sourceCharPosition}` })) })))
    for (const frame of longFrames) log(`LONGFRAME pageLayout.${name} ${JSON.stringify(frame)}`)
    // the Pages view's own timings (performance.measure, __pagedViewTimings): passes and idle steps over 100 ms
    const longMeasures = await page.evaluate(() => performance.getEntriesByType('measure').filter((m) => m.startTime >= window.__rigT0 - 5 && (m.duration > 40 || m.name.startsWith("scroller")) && !m.name.startsWith("paged idle"))
      .sort((a, b) => b.duration - a.duration).slice(0, 16).map((m) => `${m.name} ${Math.round(m.duration)}ms`))
    for (const one of longMeasures) log(`LONGMEASURE pageLayout.${name} ${one}`)
    const longest = frames.reduce((a, b) => Math.max(a, b), 0)
    const out = { shownMs: shown.shownMs, allPagesMs: allMs, longestFrameMs: longest, framesOver50: frames.filter((f) => f > 50).length, pages: (await pages())?.estimatedTotalPages, mountedPages: (await pages())?.mountedPages, domPagesMax: await page.evaluate(() => window.__rigDomMax), pageElements: await page.evaluate(() => document.querySelectorAll(".paged-page").length), rows: await page.evaluate(() => { const r = [...document.querySelectorAll(".paged-row")]; const h = r.map((e) => Math.round(e.getBoundingClientRect().height)); return { count: r.length, minH: Math.min(...h), maxH: Math.max(...h), pagesPerRowMax: Math.max(...r.map((e) => e.querySelectorAll(".paged-page").length)), retiring: document.querySelectorAll(".paged-page[data-retiring]").length } }) }
    result(`pageLayout.${name}`, out)
    // every step: no frame over 100 ms, the step's own nor its idle layout's (SwLayIdle stops at input; a frame is the unit felt)
    if (out.longestFrameMs > LONGEST_FRAME_MAX) frameOverruns.push(`${name} ${out.longestFrameMs} ms`)
    // a row hidden for its redraw is shown again once the layout settled (none left hidden)
    const hiddenAfter = await page.evaluate(() => window.__rigHiddenRows())
    const hiddenSeen = await page.evaluate(() => window.__rigHiddenMax)
    log(`HIDDENROWS pageLayout.${name} seen ${hiddenSeen} after ${hiddenAfter}`)
    // the read phase (PagedView: the scroller told the new rows, awaited until it updated and held its anchor) draws no page
    const phases = await page.evaluate(() => ({ phases: window.__pagedReadPhases ?? 0, draws: window.__pagedReadPhaseDraws ?? 0 }))
    log(`READPHASE pageLayout.${name} phases ${phases.phases} draws ${phases.draws}`)
    if (phases.draws > 0) readPhaseDraws.push(`${name} ${phases.draws} in ${phases.phases} phases`)
    // no row is ever hidden: a background relayout keeps a row's old drawing until its redraw (no blank frame on visible pages)
    if (hiddenAfter > 0 || hiddenSeen > 0) hiddenLeft.push(`${name} seen ${hiddenSeen} after ${hiddenAfter}`)
    // windowed: the DOM holds the visible pages and the scroller's edges only, after every step
    if (out.pageElements > 15) throw new Error(`page layout ${name}: ${out.pageElements} pages in the DOM after the layout settled (at most 15: visible + overscan)`)
    return out
  }
  const openMenu = async (button) => { await page.locator(`[data-test="ribbon-${button}"]:visible`).click(); await page.locator('.context-menu').first().waitFor({ timeout: 10_000 }) }
  const editorFocus = () => page.evaluate(() => document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')?.focus())
  // fractions of the paper width: A4 portrait 11906 x 16838, Letter / landscape as set below
  const geometry = (width, height, left, right) => ({ aspect: width / height, left: left / width, right: right / width })

  await check('page layout: the 50k document open for editing in the Pages view', async () => {
    await page.evaluate((p) => {
      const name = p.split(/[\\/]/).pop()
      window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
    }, file)
    await waitFor('the text', async () => ((await state())?.blockCount ?? 0) > 0, 90_000)
    await waitFor('the index', async () => (await state()).isIndexComplete, 120_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
    await waitFor('pages drawn', async () => ((await pages())?.mountedPages ?? 0) > 0, 60_000)
    await page.evaluate(() => window.__fastDocViewTest.scrollToBlock(25_000))
    await waitFor('pages shown at the middle', async () => ((await pages())?.mountedPages ?? 0) > 0, 60_000)
    await page.locator('.paged-block[data-block][data-fast-doc-view-text-root]:visible').first().click()
    await page.locator('[data-test="ribbon-tab-layout"]').click()
    // windowed from the start: the DOM pages after opening and the jump, at once and once the first layout settled
    const domPages = () => page.evaluate(() => document.querySelectorAll('.paged-page').length)
    log(`DOMPAGES after the jump ${await domPages()}`)
    await page.waitForTimeout(3000)
    const settled = await domPages()
    log(`DOMPAGES before step 1 ${settled}`)
    if (settled > 15) throw new Error(`page layout: ${settled} pages in the DOM after opening (at most 15: visible + overscan)`)
    return `${(await state()).blockCount} blocks, ${(await pages()).estimatedTotalPages} pages`
  }, 300_000)

  // the shown pages are laid out before the step's promise ends, again while the pages it shows still cover dirty blocks
  // (PagedView.cleanShown, SwLayAction::IsShortCut): a step that makes pages hold more (narrower margins) or a redo shows at once,
  // not when the idle steps reach the shown pages (run 50649713292: Columns redo shown after 1592 ms)
  const SHOWN_MS_MAX = 1000
  const shownBound = (step, name) => { if (step.shownMs > SHOWN_MS_MAX) throw new Error(`${name}: shown after ${step.shownMs} ms (at most ${SHOWN_MS_MAX})`) }
  const steps = []
  await check('page layout: Margins > Narrow, shown page first, the rest when idle', async () => {
    await openMenu('margins')
    steps.push(await timed('margins.narrow', { kind: 'menu', label: labels((l) => l.margins.narrow.split(' (')[0]) }, geometry(11906, 16838, 720, 720)))
    shownBound(steps.at(-1), 'margins.narrow')
    return JSON.stringify(steps.at(-1))
  }, 300_000)
  await check('page layout: Orientation > Landscape', async () => {
    await openMenu('orientation')
    steps.push(await timed('orientation.landscape', { kind: 'menu', label: labels((l) => l.landscape) }, geometry(16838, 11906, 720, 720)))
    return JSON.stringify(steps.at(-1))
  }, 300_000)
  await check('page layout: undo and redo of the orientation (one step each)', async () => {
    await editorFocus()
    steps.push(await timed('orientation.undo', { kind: 'key', label: 'Control+z' }, geometry(11906, 16838, 720, 720)))
    steps.push(await timed('orientation.redo', { kind: 'key', label: 'Control+y' }, geometry(16838, 11906, 720, 720)))
    await editorFocus()
    steps.push(await timed('orientation.undo2', { kind: 'key', label: 'Control+z' }, geometry(11906, 16838, 720, 720)))
    return steps.slice(-3).map((s) => `${s.shownMs}/${s.allPagesMs}/${s.longestFrameMs}`).join(', ')
  }, 600_000)
  await check('page layout: Size > Letter', async () => {
    await openMenu('size')
    steps.push(await timed('size.letter', { kind: 'menu', label: labels((l) => l.sizes.letter.split(' ')[0]) }, geometry(12240, 15840, 720, 720)))
    return JSON.stringify(steps.at(-1))
  }, 300_000)

  // Columns > Two, then its undo and redo: the longest frame under 100 ms and at most 15 pages in the DOM in any frame of each step
  const columnsLabels = ['he', 'en'].map((lang) => JSON.parse(fs.readFileSync(path.join(frontendDir, 'src', 'i18n', 'locales', lang, 'fastDocView.json'), 'utf8')).columnsGroup)
  const columnSteps = []
  const columnsBound = (step, name) => {
    if (step.domPagesMax > 15) throw new Error(`${name}: ${step.domPagesMax} pages in the DOM in one frame (at most 15)`)
  }
  await check('page layout: Columns > Two, undo and redo (one step each)', async () => {
    await openMenu('columns')
    columnSteps.push(await timed('columns.two', { kind: 'menu', label: columnsLabels.map((l) => l.two) }, { ...geometry(12240, 15840, 720, 720), columns: 2 }))
    await editorFocus()
    columnSteps.push(await timed('columns.undo', { kind: 'key', label: 'Control+z' }, { ...geometry(12240, 15840, 720, 720), columns: 1 }))
    columnSteps.push(await timed('columns.redo', { kind: 'key', label: 'Control+y' }, { ...geometry(12240, 15840, 720, 720), columns: 2 }))
    columnSteps.forEach((step, i) => columnsBound(step, ['columns.two', 'columns.undo', 'columns.redo'][i]))
    columnSteps.forEach((step, i) => shownBound(step, ['columns.two', 'columns.undo', 'columns.redo'][i]))
    return columnSteps.map((s) => `${s.shownMs}/${s.allPagesMs}/${s.longestFrameMs}/${s.domPagesMax}`).join(', ')
  }, 600_000)

  // a hidden window renders no frames: a relayout must settle without them (PagedView.afterNextFrame falls back to tasks) - the page is
  // made to report itself hidden, Columns > undo is shown, then the window visible again and the step redone
  await check('page layout: Columns undo shown while the window is hidden', async () => {
    await editorFocus()
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    const before = Date.now()
    await page.keyboard.press('Control+z')
    try {
      await waitFor('one column while hidden', () => page.evaluate(() => {
        const body = document.querySelector('.paged-page-body')
        return body !== null && Number(body.querySelector('.paged-columns')?.style.columnCount || 1) === 1
      }), 5_000)
      await waitFor('settled while hidden', async () => { const s = await pages(); return s && s.dirtyBlocks === 0 && !s.hasLayoutWork }, 60_000)
    } finally {
      await page.evaluate(() => { delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')) })
    }
    const took = Date.now() - before
    await editorFocus()
    await page.keyboard.press('Control+y')
    await waitFor('two columns again', () => page.evaluate(() => document.querySelector('.paged-page-body .paged-columns')?.style.columnCount === '2'), 30_000)
    await waitFor('settled again', async () => { const s = await pages(); return s && s.dirtyBlocks === 0 && !s.hasLayoutWork }, 120_000)
    return `settled hidden in ${took} ms`
  }, 300_000)
  // a jump (scrollToBlock) while the pages are laid out again: the rows it brings into view hold their pages in the first frame painted
  // after it, and it lands on its block. Twice, in the frames that once left rows empty: 'settling', the two after a relayout's redraw, in
  // which rows the scroller adds out of view wait for their own task (PagedView.settleRows), and 'holding', from a relayout's new pages to
  // their redraw, while no page may be drawn (PagedView.deferRowDrawing). The same jumps with no layout going on come first, to compare
  await check('page layout: a jump right after a margin change shows its pages at once', async () => {
    await page.evaluate(() => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(() => { const channel = new MessageChannel(); channel.port1.onmessage = resolve; channel.port2.postMessage(0) }))
      /** The box the pages are seen in: the scroller's, not the window's (a row under the ribbon or the status bar is not in view). */
      const seenIn = (row) => {
        for (let at = row.parentElement; at; at = at.parentElement) if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at.getBoundingClientRect()
        throw new Error('no scroller around the pages')
      }
      const shownPx = (element) => { const box = element.getBoundingClientRect(), view = seenIn(element); return box.width === 0 ? 0 : Math.round(Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top)) }
      /** Each row in view that holds no page (one still being read stands there as its own element): how much of it shows and what it waits for (PagedView.tellWaiting). */
      const blank = () => [...document.querySelectorAll('.paged-row')].filter((row) => !row.querySelector('.paged-page')).map((row) => ({ px: shownPx(row), why: row.dataset.pagedWaits ?? 'not known' })).filter(({ px }) => px > 0)
      window.__rigJump = async (i) => {
        const block = 5000 + (i * 7919) % 40_000, began = performance.now(), blanks = []
        window.__fastDocViewTest.scrollToBlock(block)
        for (let k = 0; k < 6; k++) {                                                    // after each frame is painted
          await frame()
          for (const { px, why } of blank()) blanks.push(`frame ${k}, ${Math.round(performance.now() - began)} ms: ${why}, ${px} px`)
        }
        const isShown = () => [...document.querySelectorAll(`.paged-page:not(.paged-page-loading) [data-block="${block}"]`)].some((one) => shownPx(one.closest('.paged-page')) > 0)
        while (!isShown() && performance.now() - began < 3000) await frame()
        if (!isShown()) blanks.push(`block ${block} not in view after ${Math.round(performance.now() - began)} ms`)
        return blanks
      }
    })
    const quiet = await page.evaluate(async () => { const all = []; for (let i = 0; i < 12; i++) all.push(await window.__rigJump(i)); return all })
    log(`JUMPS quiet ${JSON.stringify(quiet)}`)
    const during = {}
    for (const [state, name] of [['settling', 'normal'], ['holding', 'narrow']]) {
      await openMenu('margins')
      during[state] = await page.evaluate(async ({ state, label }) => {
        const item = [...document.querySelectorAll('.context-menu *')].filter((one) => one.children.length === 0 || one.matches('button, [role^="menuitem"]'))
          .find((one) => label.some((l) => one.textContent.trim().startsWith(l)))
        if (!item) throw new Error(`no menu item ${label.join(' / ')}`)
        window.__pagedDrawingState = ''
        item.click()
        const jumps = []
        for (let i = 0; i < 24; i++) {
          const began = performance.now()
          while (window.__pagedDrawingState !== state && performance.now() - began < 3000) await new Promise((resolve) => setTimeout(resolve))
          if (window.__pagedDrawingState !== state) break
          jumps.push(await window.__rigJump(i))
        }
        return jumps
      }, { state, label: labels((l) => l.margins[name].split(' (')[0]) })
      log(`JUMPS ${state} ${JSON.stringify(during[state])}`)
      await waitFor('settled after the jumps', async () => { const s = await pages(); return s && s.dirtyBlocks === 0 && !s.hasLayoutWork }, 180_000)
    }
    for (const [state, jumps] of Object.entries({ quiet, ...during })) {
      if (jumps.length < 6) throw new Error(`only ${jumps.length} jumps while ${state}`)
      const failed = jumps.filter((blanks) => blanks.length > 0)
      if (failed.length > 0) throw new Error(`${state}: ${failed.length} of ${jumps.length} jumps: ${JSON.stringify({ quiet, ...during })}`)
    }
    return `jumps: quiet ${quiet.length}, settling ${during.settling.length}, holding ${during.holding.length}`
  }, 300_000)
  const settled = (name) => waitFor(name, async () => { const s = await pages(); return s && s.dirtyBlocks === 0 && !s.hasLayoutWork }, 180_000)
  const clickMenu = (label) => page.evaluate((label) => {
    const item = [...document.querySelectorAll('.context-menu *')].filter((one) => one.children.length === 0 || one.matches('button, [role^="menuitem"]')).find((one) => label.some((l) => one.textContent.trim().startsWith(l)))
    if (!item) throw new Error(`no menu item ${label.join(' / ')}`)
    item.click()
  }, label)
  // the reader's place: the paper turned and the turn undone, five times over; what they see first stays where it is through all of it
  // (PagedView.stableView; VS Code's ViewportStart, held until a scroll). Down: the first paragraph that begins in view, at its place.
  // Sideways: the page that holds it, at its place along the row. The caret stands in that paragraph, so that undo has none to bring in
  await check("page layout: the reader's place kept over five turns and undos, down, two pages beside each other, and sideways", async () => {
    const places = () => page.evaluate(() => {
      let view = document.querySelector('.paged-row')
      while (view && !/auto|scroll/.test(getComputedStyle(view).overflowY + getComputedStyle(view).overflowX)) view = view.parentElement
      const box = view.getBoundingClientRect(), isSideways = view.scrollWidth > view.clientWidth * 3, isRightToLeft = getComputedStyle(view).direction === 'rtl', found = []
      for (const sheet of document.querySelectorAll('.paged-page')) {
        const body = sheet.querySelector('.paged-page-body').getBoundingClientRect(), at = sheet.getBoundingClientRect()
        const along = isRightToLeft ? box.right - at.right : at.left - box.left
        if (isSideways && (along < -2 || along >= box.width)) continue
        for (const element of sheet.querySelectorAll('.paged-page-body .paged-block[data-block]')) {
          if (sheet.dataset.block === element.dataset.block && Number(sheet.dataset.offset) > 0) continue
          const rect = [...element.getClientRects()].find((one) => one.height > 0 && one.left + one.width / 2 > body.left && one.left + one.width / 2 < body.right && one.top < body.bottom - 1 && one.bottom > body.top)
          if (rect && (isSideways || (rect.top >= box.top && rect.top < box.bottom))) found.push({ block: Number(element.dataset.block), at: Math.round(isSideways ? along : rect.top - box.top) })
        }
      }
      return found.sort((a, b) => a.block - b.block)
    })
    const out = [], wrong = []
    for (const [mode, spread] of [['vertical', 'none'], ['vertical', 'pair-first'], ['horizontal-rtl', 'none']]) {
      await page.evaluate(([mode, spread]) => window.__fastDocViewTest.arrangePages(mode, spread), [mode, spread])
      await settled(`${mode} ${spread} laid out`)
      await page.evaluate(() => window.__fastDocViewTest.scrollToBlock(31_000))
      await page.waitForTimeout(1500)
      const kept = (await places())[0], moves = []
      await page.locator(`.paged-block[data-block="${kept.block}"][data-fast-doc-view-text-root]:visible`).first().click()
      const before = (await places()).find((one) => one.block === kept.block) ?? kept
      for (let i = 0; i < 5; i++) for (const isUndo of [false, true]) {
        if (isUndo) { await editorFocus(); await page.keyboard.press('Control+z') }
        else { await openMenu('orientation'); await clickMenu(labels((l) => l.landscape)) }
        await waitFor('the paper turned', () => page.evaluate((isUndo) => { const box = document.querySelector('.paged-page').getBoundingClientRect(); return (box.width > box.height) === !isUndo }, isUndo), 30_000)
        await settled('laid out after the turn')
        const now = await places(), at = now.find((one) => one.block === before.block)
        moves.push(at ? at.at - before.at : `gone, ${now[0]?.block - before.block} blocks on`)
      }
      out.push(`${mode} ${spread}: block ${before.block} at ${before.at}, px moved ${moves.join(' ')}`)
      if (moves.some((one) => typeof one !== 'number' || Math.abs(one) > 3)) wrong.push(out.at(-1))
    }
    await page.evaluate(() => window.__fastDocViewTest.arrangePages('vertical', 'none'))
    await settled('one page beside none again')
    if (wrong.length > 0) throw new Error(wrong.join('; '))
    return out.join('; ')
  }, 1_800_000)
  // an edit while the pages are still laid out for a new setup, then both undone: every page is of its section's paper, and as many as before
  await check('page layout: Enter right after a turn, both undone', async () => {
    const count = async () => (await pages()).estimatedTotalPages, before = await count()
    const papers = () => page.evaluate(() => [...document.querySelectorAll('.paged-page')].map((one) => { const box = one.getBoundingClientRect(); return box.width > box.height ? 'landscape' : 'portrait' }))
    const seen = async (want) => {
      for (const block of [40, 25_000, 49_000]) {
        await page.evaluate((block) => window.__fastDocViewTest.scrollToBlock(block), block)
        await page.waitForTimeout(700)
        const all = await papers()
        if (all.length === 0 || all.some((one) => one !== want)) throw new Error(`at block ${block}: ${all.join(' ')}, all ${want} wanted`)
      }
    }
    await page.evaluate(() => window.__fastDocViewTest.scrollToBlock(20_000))
    await page.waitForTimeout(700)
    await page.locator('.paged-block[data-block][data-fast-doc-view-text-root]:visible').first().click()
    const blocks = (await state()).blockCount
    await openMenu('orientation')
    await clickMenu(labels((l) => l.landscape))
    await editorFocus()
    await page.keyboard.press('Enter')
    await waitFor('the new paragraph', async () => (await state()).blockCount === blocks + 1, 30_000)
    await settled('laid out after Enter')
    await seen('landscape')
    await editorFocus()
    await page.keyboard.press('Control+z')
    await page.keyboard.press('Control+z')
    await waitFor('both undone', async () => (await state()).blockCount === blocks, 30_000)
    await settled('laid out after the undo')
    await seen('portrait')
    const after = await count()
    if (after !== before) throw new Error(`${after} pages, ${before} before`)
    return `${before} pages`
  }, 600_000)
  // the dialog by keys alone: it takes the focus with its count selected, Enter applies, and the caret is back in the text
  await check('page layout: More Columns by keys, the caret back in the text', async () => {
    const inText = () => page.evaluate(() => document.activeElement?.isContentEditable === true && !!getSelection()?.anchorNode?.parentElement?.closest('[data-fast-doc-view-text-root]'))
    await page.evaluate(() => window.__fastDocViewTest.scrollToBlock(20_000))
    await page.waitForTimeout(700)
    await page.locator('.paged-block[data-block][data-fast-doc-view-text-root]:visible').first().click()
    await openMenu('columns')
    await clickMenu(columnsLabels.map((l) => l.more.split('.')[0]))
    await page.locator('[data-test="columns-count"]').waitFor({ timeout: 10_000 })
    await page.keyboard.type('3')
    await page.keyboard.press('Enter')
    await waitFor('three columns', () => page.evaluate(() => document.querySelector('.paged-page-body .paged-columns')?.style.columnCount === '3'), 30_000)
    await waitFor('the caret in the text', inText, 5_000)
    await page.keyboard.press('Control+z')
    await waitFor('two columns again', () => page.evaluate(() => document.querySelector('.paged-page-body .paged-columns')?.style.columnCount === '2'), 30_000)
    await settled('laid out after the undo')
    return 'three columns and back'
  }, 300_000)
  await check('page layout: no row hidden in any frame of any step', async () => {
    if (hiddenLeft.length > 0) throw new Error(`rows hidden: ${hiddenLeft.join(', ')}`)
    return 'none'
  })
  await check('page layout: no page drawn while the scroller updates (read phase)', async () => {
    if (readPhaseDraws.length > 0) throw new Error(`drawn in the read phase: ${readPhaseDraws.join(', ')}`)
    return 'none'
  })
  await check(`page layout: every step's longest frame at most ${LONGEST_FRAME_MAX} ms`, async () => {
    if (frameOverruns.length > 0) throw new Error(`over ${LONGEST_FRAME_MAX} ms: ${frameOverruns.join(', ')}`)
    return 'all steps'
  })
  await check('page layout: saved, the body w:sectPr holds Letter portrait with narrow margins', async () => {
    await editorFocus()
    await page.keyboard.press('Control+s')
    await waitFor('saved', () => /w:pgSz w:w="12240" w:h="15840"\/>/.test(readDocx(file, scratch).documentXml), 60_000)
    const sectPr = readDocx(file, scratch).documentXml.match(/<w:sectPr>.*<\/w:sectPr>/)?.[0] ?? ''
    if (!sectPr.includes('<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="708" w:footer="708" w:gutter="0"/>') || sectPr.includes('orient'))
      throw new Error(`saved w:sectPr: ${sectPr}`)
    if (!sectPr.includes('<w:cols w:num="2" w:space="720"/>')) throw new Error(`saved w:sectPr has no two columns: ${sectPr}`)
    return sectPr
  }, 120_000)

  await check('page layout: Word opens the saved docx without repair', async () => {
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', "if (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Winword.exe' -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }"], { encoding: 'utf8' })
    if (!r.stdout?.includes('yes')) { log('NOT-CHECKED page-layout word-repair: Word is not installed on this runner'); return { notChecked: 'Word is not installed on this runner' } }
    const ps = `$w = New-Object -ComObject Word.Application; $w.Visible = $false; $w.DisplayAlerts = 0
try { $d = $w.Documents.Open('${file}', $false, $true, $false); $s = $d.Sections(1).PageSetup; "ok $($s.PageWidth) $($s.LeftMargin) columns $($s.TextColumns.Count)"; $d.Close($false) } finally { $w.Quit() }`
    const o = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 180_000 })
    if (!o.stdout.includes('ok 612 36 columns 2')) throw new Error(`Word: ${o.stdout} ${o.stderr}`)
    return o.stdout.trim()
  }, 240_000)

  // a kept table taller than a page (every row's first paragraph w:keepNext), after a title that keeps with it: in compatibility mode 15
  // the title stands alone on the next page and the table starts the page after; without a mode (older Word) the title moves on with the
  // table, which splits. LibreOffice has one way for every mode, the title with the table, and so have we: where the list gives our own
  // pages beside Word's (FastDocView NOTES.md, keep-with-next), those are asked for. FastDocView's fixtures (test-data/paged-tables,
  // make-table-keep-fixtures.py) and Word's own pages of their texts (word-pages.txt, read from Word). Case One is LibreOffice's
  // tdf91083_tableKeep2 layout (ww8export tesTdf91083_tableKeep2: text, a keeping paragraph, the table), case Two 22 lines of text, then the table
  for (const [fixture, mode] of [['table-keep-no-mode-v2.docx', 'without a compatibility mode'], ['table-keep-v2.docx', 'in compatibility mode 15']]) await check(`page layout: a kept table taller than a page and its title on their pages, ${mode}`, async () => {
    const fixtures = path.join(frontendDir, '..', 'FastDocView', 'test-data', 'paged-tables')
    const keepFile = path.join(root, `page-layout-${fixture}`)
    fs.copyFileSync(path.join(fixtures, fixture), keepFile)
    // case -> [text, page counted from the case's first text]
    const wanted = Object.fromEntries(fs.readFileSync(path.join(fixtures, 'word-pages.txt'), 'utf8').split(/\r?\n/).map((line) => line.split('\t'))
      .filter(([file]) => file === fixture).map(([, name, word, ours]) => [name, (ours?.replace(/^ours /, '') ?? word).split(' ').map((text) => {
        const [, kind, n, pageOffset] = /^([a-z]+)(\d+):(\d+)$/.exec(text)
        return [kind === 'row' ? `${name} row ${n} line 0` : kind === 'text' ? `${name} text ${n}` : `${name} ${kind}`, Number(pageOffset)]
      })]))
    if (!wanted.One || !wanted.Two) throw new Error(`word-pages.txt has no cases One and Two of ${fixture}`)
    const documentBefore = (await state())?.documentId
    await page.evaluate((f) => {
      const name = f.split(/[\\/]/).pop()
      window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: f })
    }, keepFile)
    await waitFor('the table document', async () => { const s = await state(); return s?.documentId && s.documentId !== documentBefore && s.isIndexComplete && s.blockCount < 100 }, 90_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
    await waitFor('laid out', async () => { const s = await pages(); return s && s.mountedPages > 0 && s.dirtyBlocks === 0 && !s.hasLayoutWork }, 60_000)
    // text -> the numbers of the pages showing it. Only the pages near the window are in the DOM, so they are read at each place
    // scrolled to. A page's body holds the next pages' text too, in columns beside it that the page clips: a text is shown where
    // its box lies inside the body across as well as down
    const shownOn = new Map()
    const readPages = async () => {
      const shown = await page.evaluate(() => [...document.querySelectorAll('.paged-page')].flatMap((pageElement) => {
        const body = pageElement.querySelector(':scope > .paged-page-body')
        // data-number: the page's number, then whether it is exact (every page before it laid out)
        const number = /^(\d+)true$/.exec(pageElement.dataset.number ?? '')
        if (!body || !number) return []
        const box = body.getBoundingClientRect(), range = document.createRange()
        return [...body.querySelectorAll('p')].filter((paragraph) => {
          range.selectNodeContents(paragraph)
          const r = range.getBoundingClientRect()
          return r.height > 0 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1 && r.left >= box.left - 1 && r.right <= box.right + 1
        }).map((paragraph) => [paragraph.textContent.trim(), Number(number[1])])
      }))
      for (const [text, number] of shown) shownOn.set(text, (shownOn.get(text) ?? new Set()).add(number))
    }
    const blockCount = (await state()).blockCount
    // the texts, both tables and the lines after them: blocks 0 and 1, title 2, table 3, after 4, then case Two
    for (const block of [0, 3, 4, 5, blockCount - 3, blockCount - 2, blockCount - 1]) {
      await page.evaluate((b) => window.__fastDocViewTest.scrollToBlock(b), block)
      await page.waitForTimeout(700)
      await waitFor(`laid out at block ${block}`, async () => { const s = await pages(); return s && s.dirtyBlocks === 0 && !s.hasLayoutWork }, 60_000)
      await readPages()
    }
    const failures = [], summary = []
    for (const [name, texts] of Object.entries(wanted)) {
      const ours = texts.map(([text]) => [...(shownOn.get(text) ?? [])])
      log(`TABLEKEEP ${fixture} case ${name}: ${texts.map(([text, offset], i) => `${text} page ${ours[i].join('+') || 'none'} (expected +${offset})`).join(', ')}`)
      const first = ours[0][0]
      texts.forEach(([text, offset], i) => {
        if (ours[i].length !== 1 || ours[i][0] - first !== offset) failures.push(`${text}: on page ${ours[i].join(' and ') || 'none'}, expected ${offset} after page ${first}`)
      })
      summary.push(`${name} ${ours.map((numbers) => numbers.join('+')).join('/')}`)
    }
    // Word's pages for the same document, logged beside ours (when Word is on the runner)
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', "if (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Winword.exe' -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }"], { encoding: 'utf8' })
    if (r.stdout?.includes('yes')) {
      const ps = `$w = New-Object -ComObject Word.Application; $w.Visible = $false; $w.DisplayAlerts = 0
try { $d = $w.Documents.Open('${keepFile}', $false, $true, $false); $d.Repaginate()
foreach ($i in 1,2) { $t = $d.Tables($i); "WORDTABLE $i before $($t.Range.Previous(4,1).Information(3)) first $($t.Rows(1).Range.Information(3)) last $($t.Rows($t.Rows.Count).Range.Information(3))" }
$d.Close($false) } finally { $w.Quit() }`
      const o = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 180_000 })
      log(`TABLEKEEP ${fixture} word ${o.stdout.trim().replace(/\r?\n/g, ' | ')} ${o.stderr.trim()}`)
    } else log('NOT-CHECKED page-layout table-keep word: Word is not installed on this runner')
    if (failures.length > 0) throw new Error(failures.join('; '))
    return summary.join(', ')
  }, 300_000)
}

