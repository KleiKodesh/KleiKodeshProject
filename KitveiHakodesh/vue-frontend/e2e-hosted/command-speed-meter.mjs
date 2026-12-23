/**
 * What both sides of the command speed test share, so that they are measured the same way: the 50,000 paragraphs, the in-page meter and
 * the rounds. Ours: command-speed-scenario.mjs; Monaco's: monaco-command-speed.mjs.
 */
export const PARAGRAPHS = 50_000
export const ROUNDS = 5
export const PLACES = { start: 2, middle: 25_000, end: PARAGRAPHS - 14 }
/** Headings to jump to from the side bar, far from every place. */
export const HEADINGS = [12_500, 37_500]
/** The five paragraphs commands work on stand at base..base+4, a 3 x 3 table at base+6, list items at base+7..base+9. */
export const TABLE_AT = 6, LIST_AT = 7, LINES = 5, WORD = 'sample'
export const textOf = (i) => `שורה ${i} של טקסט רגיל ${WORD} text לבדיקת המהירות` + (i % 3 ? '' : ' ועוד מילים אחדות שממשיכות את הפסקה אל שורה שנייה כדי שלא כל הפסקאות יהיו קצרות כל כך')
export const TABLE_ROWS = [0, 1, 2].map((r) => [0, 1, 2].map((c) => `cell ${r}${c}`))
/** What stands at paragraph i. */
export function kindOf(i) {
  if (HEADINGS.includes(i)) return 'heading'
  for (const base of Object.values(PLACES)) {
    const at = i - base
    if (at >= 0 && at < LINES) return 'target'
    if (at === TABLE_AT) return 'table'
    if (at >= LIST_AT && at < LIST_AT + 3) return 'list'
  }
  return 'plain'
}

/**
 * The meter, the same code in our page and in Monaco's (installed before the page's own scripts, so its listeners come first). `arm` waits
 * for the next trusted event of `type`; from its time stamp every frame is looked at right after it was drawn (a message posted from the
 * frame's animation callback runs after its paint): `signature()` equal to `want` = shown (`want` null: the first frame drawn).
 */
export function installMeter() {
  const meter = window.__speedMeter = { armed: null, signature: null, idle: () => true }
  const channel = new MessageChannel()
  const loafs = []
  const asks = window.__blockAsks = []
  try { new PerformanceObserver((list) => loafs.push(...list.getEntries())).observe({ type: 'long-animation-frame', buffered: false }) } catch { /* not in this browser */ }
  // the service calls of the page: which one is under way while a command waits
  const calls = []
  try {
    new PerformanceObserver((list) => { for (const one of list.getEntries()) if (one.name.includes('/rpc')) calls.push(one); calls.splice(0, calls.length - 200) }).observe({ type: 'resource' })
  } catch { /* not in this browser */ }
  const isModifier = (event) => event.type === 'keydown' && ['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)
  for (const type of ['keydown', 'click', 'pointerdown']) window.addEventListener(type, (event) => {
    const run = meter.armed
    if (run && !run.t0 && event.isTrusted && run.type === type && !isModifier(event)) run.t0 = event.timeStamp
  }, { capture: true })
  channel.port1.onmessage = () => {
    const run = meter.armed
    if (!run || !run.t0) return
    const now = performance.now()
    run.longest = Math.max(run.longest, now - (run.last ?? run.t0))
    run.last = now
    if (run.shown !== null) return
    run.frames++
    const seen = run.want === null ? null : meter.signature()
    if (run.first === null && (run.want === null || seen !== run.base)) run.first = now - run.t0
    if (seen === run.want) run.shown = now - run.t0
    run.meterCost = Math.max(run.meterCost, performance.now() - now)
  }
  const tick = () => { if (meter.armed) channel.port2.postMessage(0); requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  meter.arm = (type, want) => {
    performance.clearMeasures()
    loafs.length = 0
    const pages = [...document.querySelectorAll('.paged-page')]
    meter.before = { mounted: pages.length, blocks: pages.length ? [pages[0].dataset.block, pages.at(-1).dataset.block] : [], state: window.__fastDocViewTest?.pagesState?.() ?? null }
    meter.armed = { type, want, base: want === null ? null : meter.signature(), t0: 0, first: null, shown: null, frames: 0, longest: 0, last: null, meterCost: 0 }
  }
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  /** Idle, and the look unchanged for `quiet` ms: what the command's result looks like. */
  meter.settled = async (quiet = 300, timeout = 60_000) => {
    const end = performance.now() + timeout
    let last = meter.signature(), since = performance.now()
    while (performance.now() < end) {
      await pause(40)
      const now = meter.signature()
      if (now !== last || !meter.idle()) { last = now; since = performance.now() }
      else if (performance.now() - since >= quiet) return last
    }
    throw new Error(`not idle within ${timeout} ms`)
  }
  meter.result = async (timeout = 40_000) => {
    const run = meter.armed
    if (run.want !== null && run.base === run.want) { meter.armed = null; return { failed: 'the result was on the screen before the command', want: run.want, seen: run.base } }
    const end = performance.now() + timeout
    while (run.shown === null && performance.now() < end) await pause(5)
    if (run.shown === null) {
      meter.armed = null
      return { failed: run.t0 ? 'the result was not shown as in the calibration round' : 'the event did not reach the page', want: run.want, seen: meter.signature() }
    }
    const shownAt = run.t0 + run.shown
    performance.mark('CS key', { startTime: run.t0 }); performance.mark('CS shown', { startTime: shownAt })
    // idle for 120 ms: what the command still does after its result is shown is in the longest frame too
    let since = performance.now()
    while (performance.now() - since < 120 && performance.now() < end) { await pause(20); if (!meter.idle()) since = performance.now() }
    const settled = performance.now() - run.t0 - 120
    meter.armed = null
    const stages = {}
    for (const one of performance.getEntriesByType('measure')) {
      if (one.startTime + one.duration < run.t0 || one.startTime > shownAt) continue
      const name = one.name.replace(/^edit-timing /, '').replace(/-?\d+/g, '#')
      stages[name] = (stages[name] ?? 0) + one.duration
    }
    const long = loafs.filter((f) => f.startTime + f.duration > run.t0).sort((a, b) => b.duration - a.duration)[0]
    const near = calls.filter((c) => c.startTime < shownAt && c.responseEnd > run.t0 - 50)
      .map((c) => `${/op=(\w+)/.exec(c.name)?.[1] ?? c.name.replace(/^.*?\/rpc/, 'rpc')} ${Math.round(c.startTime - run.t0)}+${Math.round(c.responseEnd - c.startTime)} (${Math.round(c.requestStart - c.startTime)} before sent, ${Math.round(c.responseStart - c.requestStart)} wait)`)
    return {
      told: { before: meter.before, mountedAfter: document.querySelectorAll('.paged-page').length, stateAfter: window.__fastDocViewTest?.pagesState?.() ?? null, shown: Math.round(run.shown), asks: asks.filter(([at]) => at > run.t0 - 1500).map(([at, first, count]) => `${Math.round(at - run.t0)}:${first}+${count}`) },
      calls: near, ms: run.shown, first: run.first, frames: run.frames, longest: run.longest, settled, meterCost: run.meterCost, stages,
      long: long && { at: long.startTime - run.t0, ms: long.duration, layout: long.styleAndLayoutStart ? long.startTime + long.duration - long.styleAndLayoutStart : 0,
        scripts: (long.scripts ?? []).slice(0, 4).map((s) => `${s.invoker}|${s.sourceFunctionName} ${Math.round(s.duration)}ms (layout ${Math.round(s.forcedStyleAndLayoutDuration)})`) },
    }
  }
}

/** One Chromium trace (timeline, scripts by function, user timings) over `work`, written to `file`: where a command's time goes, stage by stage. */
export async function traced(page, file, work) {
  const { default: fs } = await import('node:fs')
  let session = await page.context().newCDPSession(page)
  const start = () => session.send('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { recordMode: 'recordUntilFull', traceBufferSizeInKb: 800_000, includedCategories: [
    'devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink.user_timing', 'loading', 'v8.execute', 'disabled-by-default-v8.cpu_profiler'] } })
  try { await start() } catch (error) { console.log(`trace on the page: ${error.message}; on the browser`); session = await page.context().browser().newBrowserCDPSession(); await start() }
  try { await work() } finally {
    const done = new Promise((resolve) => session.once('Tracing.tracingComplete', resolve))
    await session.send('Tracing.end')
    const { stream } = await done
    const out = fs.openSync(file, 'w')
    for (;;) {
      const part = await session.send('IO.read', { handle: stream })
      fs.writeSync(out, part.base64Encoded ? Buffer.from(part.data, 'base64') : part.data)
      if (part.eof) break
    }
    fs.closeSync(out)
    await session.send('IO.close', { handle: stream })
  }
}

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1]
export const rounded = (value) => value === null || value === undefined ? null : Math.round(value * 10) / 10

/** The rounds' numbers of one timed action: medians, and the worst. */
export function summary(rounds) {
  const names = [...new Set(rounds.flatMap((r) => Object.keys(r.stages)))]
  const middle = (pick) => rounded(median(rounds.map(pick))), most = (pick) => rounded(Math.max(...rounds.map(pick)))
  return {
    n: rounds.length, ms: middle((r) => r.ms), worst: most((r) => r.ms), first: middle((r) => r.first), frames: middle((r) => r.frames),
    longest: middle((r) => r.longest), longestWorst: most((r) => r.longest), settled: middle((r) => r.settled), meterCost: most((r) => r.meterCost),
    stages: Object.fromEntries(names.map((name) => [name, middle((r) => r.stages[name] ?? 0)])),
  }
}

/**
 * One command: a calibration round that learns what the result looks like, then `rounds` of command, undo, redo and an undo that is not
 * timed. `select` puts the selection; `prepare` does what comes before the timed press (a menu opened) and returns the press; `type`: the
 * event the press makes; `firstFrame`: nothing to look for in the text, timed to the first frame drawn; `cleanup`: after each round, told
 * whether the command is undone already (`undoesLast` false: the last undo of a round is left to it).
 */
export async function timeCommand({ page, select, prepare, type, firstFrame = false, undoable = true, undoesLast = true, beforeUndo, cleanup, rounds = ROUNDS }) {
  const settled = (quiet) => page.evaluate((ms) => window.__speedMeter.settled(ms), quiet)
  const timed = async (kind, wanted, press) => {
    await page.evaluate(([t, w]) => window.__speedMeter.arm(t, w), [kind, wanted])
    await press()
    const told = await page.evaluate(() => window.__speedMeter.result())
    if (told.failed) throw Object.assign(new Error(told.failed), { told })
    return told
  }
  const undo = async () => { await beforeUndo?.(); await page.keyboard.press('Control+z') }
  await select()
  const calibrated = await prepare()
  const start = await settled()
  await calibrated()
  const after = await settled(800)
  if (!firstFrame && after === start) throw new Error('the command changed nothing that is drawn')
  let before = null
  if (undoable) { await undo(); before = await settled(800) }
  await cleanup?.(undoable)
  const out = { do: [], undo: [], redo: [] }
  for (let round = 0; round < rounds; round++) {
    await select()
    await page.waitForTimeout(150)       // the ribbon has read the selection's look (its 60-80 ms timers): not the command's time
    const press = await prepare()
    out.do.push(await timed(type, firstFrame ? null : after, press))
    if (undoable) {
      await settled()
      await beforeUndo?.()
      out.undo.push(await timed('keydown', before, () => page.keyboard.press('Control+z')))
      await settled()
      out.redo.push(await timed('keydown', after, () => page.keyboard.press('Control+y')))
      await settled()
      if (undoesLast) await undo()
    }
    await settled()
    await cleanup?.(undoable && undoesLast)
  }
  return out
}
