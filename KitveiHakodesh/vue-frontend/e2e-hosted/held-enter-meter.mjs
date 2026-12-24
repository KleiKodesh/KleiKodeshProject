/**
 * Enter held down, measured the same way in our page (list-numbers-scenario.mjs) and in Monaco's (monaco-held-enter.mjs):
 * key to paint of every press, and the longest frame until the caret stands where the last press puts it.
 */
export const HELD_PRESSES = 60
/** A held key repeats about 30 times a second (Windows' fastest). */
export const REPEAT_MS = 33

/** In the page. `meter.caret()`: how many of the presses the drawn text and caret show (set by the caller; for Enter, the lines the caret went down). */
export function installHeldMeter() {
  const meter = window.__heldMeter = { caret: () => 0, keys: null, shown: [], longest: 0, longestAt: 0, last: 0, from: 0 }
  window.addEventListener('keydown', (event) => { if (meter.keys && event.isTrusted && (event.key === 'Enter' || event.key.length === 1)) meter.keys.push(event.timeStamp) }, { capture: true })
  // a message posted from a frame's animation callback runs right after that frame was drawn
  const channel = new MessageChannel()
  channel.port1.onmessage = () => {
    if (!meter.keys) return
    const now = performance.now()
    if (now - meter.last > meter.longest) { meter.longest = now - meter.last; meter.longestAt = meter.last - meter.from }
    meter.last = now
    const reached = Math.min(meter.caret(), meter.keys.length)
    while (meter.shown.length < reached) meter.shown.push(now - meter.keys[meter.shown.length])
  }
  const tick = () => { if (meter.keys) channel.port2.postMessage(0); requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  meter.start = () => { meter.keys = []; meter.shown = []; meter.longest = 0; meter.from = meter.last = performance.now() }
  meter.stop = () => {
    const sorted = [...meter.shown].sort((a, b) => a - b), at = (part) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))] ?? -1)
    const told = { keys: meter.keys.length, shown: sorted.length, median: at(0.5), p95: at(0.95), worst: at(1), longestFrame: Math.round(meter.longest), longestAt: Math.round(meter.longestAt) }
    meter.keys = null
    return told
  }
}

/** Enter held for HELD_PRESSES presses; returns the meter's numbers once every press is drawn. `during` runs after each press. */
export async function holdEnter(page, during) {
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
  return { ...await page.evaluate(() => window.__heldMeter.stop()), released }
}

/**
 * The first key after a pause in the middle of the background work an Enter left: Enter, 200 ms, then `key`; key to paint of that key,
 * eight times. `arm`: sets the meter's `caret` for the next press.
 */
export async function keyAfterPause(page, key, arm) {
  const taken = []
  for (let round = 0; round < 8; round++) {
    await page.keyboard.press('Enter')
    await page.waitForTimeout(200)
    await arm()
    await page.evaluate(() => window.__heldMeter.start())
    await page.keyboard.press(key)
    await page.waitForFunction(() => window.__heldMeter.shown.length >= 1, null, { timeout: 30_000, polling: 20 })
    taken.push(await page.evaluate(() => window.__heldMeter.stop()))
    await page.waitForTimeout(1500)
  }
  const times = taken.map((one) => one.worst).sort((a, b) => a - b)
  return { median: times[times.length >> 1], worst: times.at(-1), longestFrame: Math.max(...taken.map((one) => one.longestFrame)), all: taken.map((one) => one.worst) }
}
