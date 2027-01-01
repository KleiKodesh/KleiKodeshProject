/**
 * What the two rigs share: run-hosted-rig.mjs (the real desktop app, Windows) and run-linux-rig.mjs (the same page and service code in Chromium
 * on Linux): the checks and their waits, a page made ready for them, and the editor's scenarios by name.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { runNotebookChecks } from './notebook-scenario.mjs'
import { runViewSwitch } from './view-switch-scenario.mjs'
import { runUndoRedraw } from './undo-redraw-scenario.mjs'
import { runCaretPlaces } from './caret-places-scenario.mjs'
import { runFieldTyping } from './field-typing-scenario.mjs'
import { runFieldCounters } from './field-counters-scenario.mjs'
import { runPdfUnsaved } from './pdf-unsaved-scenario.mjs'
import { runFormatDrawing } from './format-drawing-scenario.mjs'
import { runFormatTwoWindows } from './format-two-windows-scenario.mjs'
import { runTableCellFormat } from './table-cell-format-scenario.mjs'
import { runJoinAtKey } from './join-at-key-scenario.mjs'
import { runEmptyRuns } from './empty-runs-scenario.mjs'
import { runHiddenParagraphs } from './hidden-paragraphs-scenario.mjs'
import { runNestedEnd } from './nested-end-scenario.mjs'
import { runFindExpression } from './find-expression-scenario.mjs'
import { runJustifiedBreak } from './justified-break-scenario.mjs'
import { runLargeReply } from './large-reply-scenario.mjs'
import { runServiceDies } from './service-dies-scenario.mjs'
import { runCellSelection } from './cell-selection-scenario.mjs'
import { runHeaderFooter } from './header-footer-scenario.mjs'
import { runFileWatch } from './file-watch-scenario.mjs'
import { runNarrowColumn } from './narrow-column-scenario.mjs'
import { runFileChanged } from './file-changed-scenario.mjs'
import { runPagesReread } from './pages-reread-scenario.mjs'
import { runSelectAll } from './select-all-scenario.mjs'
import { runBesidePicture } from './beside-picture-scenario.mjs'
import { runKeysInTurn } from './keys-in-turn-scenario.mjs'
import { runLongTable } from './long-table-scenario.mjs'

/** Each takes { page, check, waitFor, root, log, consoleErrors, serviceErrors, part }: `part` is the notebook's (notebook-parts.mjs), `connectAgain` for a window of its own (`connector` below, windows-of-app.mjs); on Linux also `localFileHost` (run-linux-rig.mjs). */
export const EDITOR_SCENARIOS = {
  notebook: runNotebookChecks,
  'view-switch': runViewSwitch,
  'undo-redraw': runUndoRedraw,
  'field-typing': runFieldTyping,
  'caret-places': runCaretPlaces,
  'field-counters': runFieldCounters,
  'pdf-unsaved': runPdfUnsaved,
  'format-drawing': runFormatDrawing,
  'format-two-windows': runFormatTwoWindows,
  'table-cell-format': runTableCellFormat,
  'join-at-key': runJoinAtKey,
  'empty-runs': runEmptyRuns,
  'hidden-paragraphs': runHiddenParagraphs,
  'nested-end': runNestedEnd,
  'find-expression': runFindExpression,
  'justified-break': runJustifiedBreak,
  'large-reply': runLargeReply,
  'service-dies': runServiceDies,
  'narrow-column': runNarrowColumn,
  'file-watch': runFileWatch,
  'header-footer': runHeaderFooter,
  'cell-selection': runCellSelection,
  'keys-in-turn': runKeysInTurn,
  'long-table': runLongTable,
  'keys-in-turn-1': (tools) => runKeysInTurn({ ...tools, half: 0 }),
  'keys-in-turn-2': (tools) => runKeysInTurn({ ...tools, half: 1 }),
  'file-changed': runFileChanged,
  'pages-reread': runPagesReread,
  'file-changed-pages': (tools) => runFileChanged({ ...tools, isPaged: true }),
  'select-all': runSelectAll,
  'beside-picture': runBesidePicture,
}

/** The checks of one run: `results` fills as they end, `log` is told of each. */
export function makeRigTools(log) {
  const results = []
  let lastWait = null
  /** What runs under a check or a try of a wait: `isOver` once it was given up on. It may still be running, and must not touch the page while others do. */
  const work = new AsyncLocalStorage()
  const isGivenUp = (one) => !!one && (one.isOver || isGivenUp(one.within))
  const under = (one, fn) => work.run(Object.assign(one, { isOver: false, within: work.getStore() }), fn)
  /** Every page call of `browser` (they all go to it through one place) is refused to work given up on. */
  function refuseGivenUp(browser) {
    const connection = browser._connection, send = connection?.sendMessageToServer
    if (typeof send !== 'function') throw new Error('Playwright sends its calls another way now: refuseGivenUp must follow')
    connection.sendMessageToServer = function (...call) {
      if (isGivenUp(work.getStore())) return Promise.reject(new Error('this step was given up on'))
      return send.apply(this, call)
    }
  }
  /** A try that never answers (a page call waiting for the user) ends with the time too: the wait fails by its name, the check does not hang. */
  async function waitFor(what, fn, timeoutMs = 60_000, stepMs = 200) {
    const end = Date.now() + timeoutMs
    lastWait = { what, isOver: false }
    const wait = lastWait
    let last
    while (Date.now() < end) {
      let timer
      const attempt = {}
      const noAnswer = new Promise((_, reject) => { timer = setTimeout(() => { attempt.isOver = true; reject(new Error('a try gave no answer')) }, end - Date.now()) })
      try { last = await Promise.race([under(attempt, async () => fn()), noAnswer]); if (last) { wait.isOver = true; return last } } catch (e) { last = e } finally { clearTimeout(timer) }
      await new Promise((r) => setTimeout(r, stepMs))
    }
    wait.isOver = true
    throw new Error(`timed out waiting for ${what}${last instanceof Error ? ': ' + last.message : ''}`)
  }

  // one check that never settles (a page call left waiting, e.g. a clipboard permission) fails itself after timeoutMs
  // instead of holding the whole run until the job timeout. A hung check is not cancelled and may still drive the page,
  // so every later check is reported as skipped rather than run beside it - or run in the app started again (`runAgainAfterHang`).
  let hungCheck = null
  /** The checks of a run that begins again: those that have a result already. */
  let done = new Set()
  let toldOfHang = () => {}
  /**
   * `run`, a scenario whose checks do not need one another: after a hang the app is stopped (`stop`) and started again, and the checks not run yet run
   * there; twice at most. What stands still with the page (a call of the scenario's own between its checks, the connection's end) is not waited for.
   */
  async function runAgainAfterHang(run, stop) {
    const untilHang = async () => {
      const hang = new Promise((over) => { toldOfHang = () => setTimeout(over, 5_000) })
      const whole = run()
      whole.catch(() => {})
      await Promise.race([whole, hang])
    }
    await untilHang()
    for (let tries = 0; hungCheck && tries < 2; tries++) {
      const skipped = results.filter((one) => one.isSkipped)
      if (!skipped.length) return
      log(`"${hungCheck}" hung: the app is started again for the ${skipped.length} left`)
      for (const one of skipped) results.splice(results.indexOf(one), 1)
      done = new Set(results.map((one) => one.name))
      hungCheck = null
      await stop()
      await untilHang()
    }
  }
  async function check(name, fn, timeoutMs = 180_000) {
    const t0 = Date.now()
    if (done.has(name)) return
    if (hungCheck) {
      results.push({ name, ok: false, isSkipped: true, detail: `skipped: "${hungCheck}" hung` })
      log(`FAIL ${name} - skipped: "${hungCheck}" hung`)
      return
    }
    let timer
    lastWait = null
    const whole = {}
    const step = () => !lastWait ? 'before its first wait' : `${lastWait.isOver ? 'after' : 'at'} "${lastWait.what}"`
    try {
      const detail = await Promise.race([under(whole, async () => fn()), new Promise((_, reject) => { timer = setTimeout(() => { hungCheck = name; toldOfHang(); whole.isOver = true; reject(new Error(`no result within ${timeoutMs / 1000} s (check hung ${step()})`)) }, timeoutMs) })])
      // a check that could not run here (no Word, no dictionary on the runner): not a pass, not a failure
      if (detail && typeof detail === 'object' && 'notChecked' in detail) {
        results.push({ name, ok: true, notChecked: true, detail: detail.notChecked })
        log(`NOT-CHECKED ${name} - ${detail.notChecked}`)
        return
      }
      results.push({ name, ok: true, detail })
      log(`PASS ${name}${detail ? ' - ' + detail : ''} (${Date.now() - t0} ms)`)
    } catch (e) {
      results.push({ name, ok: false, detail: e.message })
      log(`FAIL ${name} - ${e.message}`)
    } finally {
      clearTimeout(timer)
    }
  }

  /** The app's page with its test hooks and without the first-run wizard: its console errors, as they come. */
  async function readyPage(page, { printsConsole }) {
    const consoleErrors = []
    // Errors keep where they came from: a console error its source line, an uncaught one its stack.
    page.on('console', (m) => { if (m.type() === 'error') { const at = m.location(); consoleErrors.push(m.text() + (at?.url ? `  @ ${at.url}:${at.lineNumber}` : '')) } })
    page.on('pageerror', (e) => consoleErrors.push(e.stack || String(e)))
    if (printsConsole) page.on('console', (m) => console.log(`[page ${m.type()}] ${m.text()}`))
    await waitFor('test hooks', () => page.evaluate(() => !!window.__khTest), 60_000)
    // a fresh profile shows the first-run wizard over everything: seed the two settings it checks
    // (settingsStore app.setupDone / app.termsAccepted under the persistence prefix) and reload once
    const seeded = await page.evaluate(() => {
      const keys = ['kitvei-hakodesh.app.setupDone', 'kitvei-hakodesh.app.termsAccepted']
      const missing = keys.filter((k) => localStorage.getItem(k) !== 'true')
      for (const k of missing) localStorage.setItem(k, 'true')
      return missing.length
    })
    if (seeded) {
      await page.reload({ waitUntil: 'domcontentloaded' })
      await waitFor('test hooks after seeding', () => page.evaluate(() => !!window.__khTest), 60_000)
      // The reload tore the first page down mid-start (a launch PDF still loading): its errors are
      // the rig's own doing, not the app's - shown, not counted.
      for (const err of consoleErrors.splice(0)) log(`before the seeding reload (not counted): ${err}`)
    }
    // a message over the page's corner (ToastBanner.vue) takes the presses that fall on it: told in the log, with its time
    await page.evaluate(() => {
      let told = null
      const look = () => { const text = document.querySelector('.toast .toast-text')?.textContent ?? null; if (text !== told) { told = text; console.info(text === null ? '[toast] gone' : `[toast] ${text}`) } }
      new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true })
      look()
    })
    return consoleErrors
  }

  /** What makes another connection to the browser on `port`, told of every window open by then; `targets`: what the browser itself says it has. */
  function connector(chromium, port) {
    const connectAgain = async () => { const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); refuseGivenUp(browser); return browser }
    connectAgain.targets = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).map(({ type, url, title }) => ({ type, url, title }))
    return connectAgain
  }

  return { check, waitFor, refuseGivenUp, connector, readyPage, runAgainAfterHang, results }
}
