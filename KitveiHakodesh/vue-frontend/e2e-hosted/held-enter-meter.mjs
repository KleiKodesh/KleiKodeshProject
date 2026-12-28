/**
 * Enter held down, and letters typed (header-footer-scenario.mjs), measured the same way in our page (held-enter-scenario.mjs) and in Monaco's (monaco-held-enter.mjs):
 * key to paint of every press, and the longest frame until the caret stands where the last press puts it.
 */
export const HELD_PRESSES = 60
/** A held key repeats about 30 times a second (Windows' fastest). */
export const REPEAT_MS = 33

/** In the page. `meter.caret()`: how many of the presses the drawn text and caret show (set by the caller; for Enter, the lines the caret went down). */
export function installHeldMeter() {
  const meter = window.__heldMeter = { caret: () => 0, keys: null, shown: [], gaps: [], longest: 0, longestAt: 0, last: 0, from: 0 }
  window.addEventListener('keydown', (event) => { if (meter.keys && event.isTrusted && (event.key === 'Enter' || event.key.length === 1)) meter.keys.push(event.timeStamp) }, { capture: true })
  // a message posted from a frame's animation callback runs right after that frame was drawn
  const channel = new MessageChannel()
  channel.port1.onmessage = () => {
    if (!meter.keys) return
    const now = performance.now()
    if (now - meter.last > 50) meter.gaps.push([Math.round(meter.last - meter.from), Math.round(now - meter.last)])
    if (now - meter.last > meter.longest) { meter.longest = now - meter.last; meter.longestAt = meter.last - meter.from }
    meter.last = now
    const reached = Math.min(meter.caret(), meter.keys.length)
    while (meter.shown.length < reached) meter.shown.push(now - meter.keys[meter.shown.length])
  }
  // what the page itself did in a long frame; a wait for a frame with none of them in it is the browser's, not the page's
  const long = []
  if (PerformanceObserver.supportedEntryTypes.includes('long-animation-frame')) new PerformanceObserver((list) => long.push(...list.getEntries())).observe({ type: 'long-animation-frame' })
  const tick = () => { if (meter.keys) channel.port2.postMessage(0); requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  meter.start = () => { meter.keys = []; meter.shown = []; meter.gaps = []; long.length = 0; meter.longest = 0; meter.from = meter.last = performance.now() }
  meter.stop = (withTimes = false) => {
    const sorted = [...meter.shown].sort((a, b) => a - b), at = (part) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))] ?? -1)
    const told = { keys: meter.keys.length, shown: sorted.length, median: at(0.5), p95: at(0.95), worst: at(1), longestFrame: Math.round(meter.longest), longestAt: Math.round(meter.longestAt) }
    // the slowest presses [press, ms after the start, ms to the screen], waits for a frame of over 50 ms and the page's own long frames [ms after the start, ms, what ran]
    told.slowest = meter.shown.map((ms, i) => [i + 1, Math.round(meter.keys[i] - meter.from), Math.round(ms)]).sort((a, b) => b[2] - a[2]).slice(0, 5)
    told.waits = meter.gaps
    told.longFrames = long.filter((one) => one.startTime + one.duration > meter.from).map((one) => [Math.round(one.startTime - meter.from), Math.round(one.duration), ...one.scripts.map((script) => `${script.invoker} ${Math.round(script.duration)}`)])
    if (withTimes) told.times = { keys: meter.keys, shown: meter.shown, from: meter.from }
    meter.keys = null
    return told
  }
}

/** Enter held for HELD_PRESSES presses; returns the meter's numbers once every press is drawn. `during` runs after each press; `withTimes`: each press's times too. */
export async function holdEnter(page, during, withTimes = false) {
  await page.evaluate(() => window.__heldMeter.start())
  const began = Date.now()
  for (let press = 0; press < HELD_PRESSES; press++) {
    await page.keyboard.down('Enter')          // down again without an up: the browser marks it a repeat, as a held key
    await during?.(press)
    const wait = began + (press + 1) * REPEAT_MS - Date.now()
    if (wait > 0) await page.waitForTimeout(wait)
  }
  await page.keyboard.up('Enter')
  const released = Date.now()
  await page.waitForFunction((n) => window.__heldMeter.shown.length >= n, HELD_PRESSES, { timeout: 120_000, polling: 50 }).catch(() => {})
  return { ...await page.evaluate((withTimes) => window.__heldMeter.stop(withTimes), withTimes), released }
}

<<<<<<< a0f6ba4c3
/** What is timed as it is typed. Latin: Playwright has a key press for these letters only, others it puts in without one. */
export const TYPED_TEXT = 'new words typed here'

/** `text` typed a letter at a time; returns the meter's numbers once every letter is drawn. */
export async function typeKeys(page, text) {
  await page.evaluate(() => window.__heldMeter.start())
  await page.keyboard.type(text, { delay: 60 })
  await page.waitForFunction((n) => window.__heldMeter.shown.length >= n, text.length, { timeout: 30_000, polling: 50 }).catch(() => {})
  return page.evaluate(() => window.__heldMeter.stop())
}

=======
>>>>>>> origin/master
/** In the page: what runs while the key is held, from now to `__heldTrace.stop()`: each edit drawn, each page layout, each frame, and the browser's own account of long frames. */
export function installHeldTrace() {
  const trace = { edits: [], laidOut: [], frames: [], long: [] }, { debug } = console, from = performance.now()
  window.__pagedViewTimings = true          // each pass leaves a measure (pagedLayout.ts measurePass)
  console.debug = (...told) => {
    if (String(told[0]).startsWith('[edit-trail] drawn locally')) trace.edits.push(performance.now())
    if (String(told[0]).startsWith('[edit-trail] pages laid out')) trace.laidOut.push(performance.now())
    debug.apply(console, told)
  }
  let isOn = true
  const frame = (at) => { if (isOn) { trace.frames.push(at); requestAnimationFrame(frame) } }
  requestAnimationFrame(frame)
  const watch = new PerformanceObserver((list) => trace.long.push(...list.getEntries().map((entry) => {
    const { startTime, duration, renderStart, styleAndLayoutStart, scripts } = entry
    return { startTime, duration, renderStart, styleAndLayoutStart, scripts: scripts.map((script) => ({ invoker: script.invoker, name: script.sourceFunctionName, at: script.sourceCharPosition,
      duration: script.duration, forced: script.forcedStyleAndLayoutDuration })) }
  })))
  const isLongTold = PerformanceObserver.supportedEntryTypes.includes('long-animation-frame')
  if (isLongTold) watch.observe({ type: 'long-animation-frame' })
  window.__heldTrace = { stop: () => {
    isOn = false
    console.debug = debug
    delete window.__pagedViewTimings
    watch.disconnect()
    const passes = performance.getEntriesByType('measure').filter((one) => one.name.startsWith('paged pass') && one.startTime >= from).map(({ name, startTime, duration }) => ({ name, startTime, duration }))
    return { ...trace, passes, isLongTold }
  } }
}
