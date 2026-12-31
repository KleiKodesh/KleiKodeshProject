/**
 * What both sides of the command speed test share, so that they are measured the same way: the 50,000 paragraphs, the in-page meter and
 * the rounds. Ours: command-speed-scenario.mjs; Monaco's: monaco-command-speed.mjs.
 */
export const PARAGRAPHS = 50_000
/** Enough for a limit of three frames (command-speed-scenario.mjs CLOSE_ENOUGH_MS): nine were for a limit of 1 to 2 ms, and made a part 72 to 95 minutes (run 52939255144). */
export const ROUNDS = 3
/** A command over the limit is measured again with these before it is told: one slow round of three is not a slow command. */
export const ROUNDS_TO_BE_SURE = 9
/** Between the selection and the press: the ribbon has read the selection's look (useWhenInputRests.ts, 200 ms after it), so its read is not in the command's time. Shorter by the environment: what a reader who presses sooner waits. */
const REST_MS = Number(process.env.COMMAND_SPEED_REST ?? 300)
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
 * for the next trusted event of `type`; from the page's first change after its time stamp every frame is looked at right after it was drawn (a message posted from the
 * frame's animation callback runs after its paint): `signature()` equal to `want` = shown (`want` null: the first frame drawn).
 */
export function installMeter() {
  const meter = window.__speedMeter = { armed: null, signature: null, idle: () => true }
  const channel = new MessageChannel()
  const loafs = []
  try { new PerformanceObserver((list) => loafs.push(...list.getEntries())).observe({ type: 'long-animation-frame', buffered: false }) } catch { /* not in this browser */ }
  // the service calls of the page: which one is under way while a command waits
  const calls = []
  try {
    new PerformanceObserver((list) => { for (const one of list.getEntries()) if (one.name.includes('/rpc')) calls.push(one); calls.splice(0, calls.length - 200) }).observe({ type: 'resource' })
  } catch { /* not in this browser */ }
  const isModifier = (event) => event.type === 'keydown' && ['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)
  for (const type of ['keydown', 'click', 'mouseup', 'pointerdown']) window.addEventListener(type, (event) => {
    const run = meter.armed
    if (!run || run.t0 || !event.isTrusted || run.type !== type || isModifier(event)) return
    run.t0 = event.timeStamp
    if (run.want === null) look()      // (timed to the first frame drawn, whatever it shows)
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
  // Frames are looked at from the page's own first change after the event on, never asked for before it: a frame pending as the event's task ends makes Chromium hold
  // back every answer of the service till that frame is drawn (main_thread_scheduler_impl.cc MainThreadSchedulerImpl::Policy::IsQueueEnabled, kDeferRendererTasksAfterInput;
  // widget_scheduler_impl.cc DidHandleInputEventOnMainThread `frame_requested`), so a meter that asks for one each time makes the second frame it then tells of.
  let isTicking = false, isInFrame = false
  const nextFrame = window.requestAnimationFrame.bind(window), afterPaint = new MessageChannel()
  afterPaint.port1.onmessage = () => { isInFrame = false }
  const enterFrame = () => { if (!isInFrame) { isInFrame = true; afterPaint.port2.postMessage(0) } }
  // (what a page draws in its own animation callback, as Monaco does, is on the screen with that frame: looked at after its paint, not a frame later)
  window.requestAnimationFrame = (callback) => nextFrame((time) => { enterFrame(); callback(time) })
  const tick = () => { isTicking = !!meter.armed; if (!isTicking) return; channel.port2.postMessage(0); nextFrame(tick) }
  const look = () => {
    if (isTicking || !meter.armed?.t0) return
    isTicking = true
    if (isInFrame) channel.port2.postMessage(0)
    nextFrame(tick)
  }
  new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
  meter.arm = (type, want) => {
    performance.clearMeasures()
    loafs.length = 0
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
      calls: near, ms: run.shown, first: run.first, frames: run.frames, longest: run.longest, settled, meterCost: run.meterCost, stages,
      long: long && { at: long.startTime - run.t0, ms: long.duration, layout: long.styleAndLayoutStart ? long.startTime + long.duration - long.styleAndLayoutStart : 0,
        scripts: (long.scripts ?? []).slice(0, 4).map((s) => `${s.invoker}|${s.sourceFunctionName} ${Math.round(s.duration)}ms (layout ${Math.round(s.forcedStyleAndLayoutDuration)})`) },
    }
  }
}

/**
 * The timed event is sent as a frame begins, on both sides alike: what is shown in the next frame waits for it, so the same work reads up to a
 * whole frame more or less by where in the frame the event falls, and a click and a key press fall in other places (their own events before
 * the timed one each go to the page and back). A click's time begins at the button's release: the pointer coming over it, the press and the focus it
 * moves are before it, for Monaco and for us.
 */
const frameBegins = (page) => () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
/** A key press whose modifiers are down before the frame, and only the key itself timed. */
export const keyPress = (page, key) => async (frame) => {
  const names = key.split('+'), last = names.pop()
  for (const name of names) await page.keyboard.down(name)
  await frame?.()
  await page.keyboard.press(last)
  for (const name of names.reverse()) await page.keyboard.up(name)
}
/** A press of the button where the pointer stands. `type`: the event that is timed. */
export const mousePress = (page, type) => async (frame) => {
  if (type === 'pointerdown') await frame?.()
  await page.mouse.down()
  if (type !== 'pointerdown') await frame?.()
  await page.mouse.up()
}

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1]
export const rounded = (value) => value === null || value === undefined ? null : Math.round(value * 10) / 10

/** The rounds' numbers of one timed action: medians, and the worst. */
export function summary(rounds) {
  const names = [...new Set(rounds.flatMap((r) => Object.keys(r.stages)))]
  const middle = (pick) => rounded(median(rounds.map(pick))), most = (pick) => rounded(Math.max(...rounds.map(pick)))
  return {
    n: rounds.length, ms: middle((r) => r.ms), halves: [0, 1].map((half) => rounds.filter((_, i) => i % 2 === half)).filter((some) => some.length).map((some) => rounded(median(some.map((r) => r.ms)))), worst: most((r) => r.ms), first: middle((r) => r.first), frames: middle((r) => r.frames),
    longest: middle((r) => r.longest), longestWorst: most((r) => r.longest), settled: middle((r) => r.settled), meterCost: most((r) => r.meterCost),
    stages: Object.fromEntries(names.map((name) => [name, middle((r) => r.stages[name] ?? 0)])),
  }
}

/**
 * How far apart one side's own numbers are for the same work: each action's rounds in two halves (every other round), the distance between their medians, and of those
 * the middle one over all actions. A difference between the two sides no larger than this tells nothing.
 */
export function spread(results) {
  const apart = Object.values(results).filter(({ halves }) => halves?.length === 2).map(({ halves: [one, other] }) => Math.abs(one - other))
  return apart.length ? rounded(median(apart)) : 0
}

/** A command's rounds end after this long: fewer are told (3 at least), or the command failed; the next one is timed. */
const ROUNDS_END_MS = 60_000, LEAST_ROUNDS = 3

/**
 * One command: a calibration round that learns what the result looks like, then `rounds` of command, undo, redo and an undo that is not
 * timed. `select` puts the selection; `prepare` does what comes before the timed press (a menu opened) and returns the press (keyPress,
 * mousePress); `type`: the event the press makes; `firstFrame`: nothing to look for in the text, timed to the first frame drawn; `cleanup`: after each round, told
 * whether the command is undone already (`undoesLast` false: the last undo of a round is left to it).
 */
export async function timeCommand({ page, select, prepare, type, firstFrame = false, undoable = true, undoesLast = true, beforeUndo, cleanup, rounds = ROUNDS }) {
  const settled = (quiet) => page.evaluate((ms) => window.__speedMeter.settled(ms), quiet)
  const timed = async (kind, wanted, press) => {
    await page.evaluate(([t, w]) => window.__speedMeter.arm(t, w), [kind, wanted])
    await press(frameBegins(page))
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
  const end = Date.now() + ROUNDS_END_MS
  for (let round = 0; round < rounds; round++) {
    if (Date.now() > end) {
      if (round >= LEAST_ROUNDS) break
      throw new Error(`${round} rounds took ${ROUNDS_END_MS / 1000} s`)
    }
    await select()
    await page.waitForTimeout(REST_MS)
    const press = await prepare()
    out.do.push(await timed(type, firstFrame ? null : after, press))
    if (undoable) {
      await settled()
      await beforeUndo?.()
      out.undo.push(await timed('keydown', before, keyPress(page, 'Control+z')))
      await settled()
      out.redo.push(await timed('keydown', after, keyPress(page, 'Control+y')))
      await settled()
      if (undoesLast) await undo()
    }
    await settled()
    await cleanup?.(undoable && undoesLast)
  }
  return out
}
