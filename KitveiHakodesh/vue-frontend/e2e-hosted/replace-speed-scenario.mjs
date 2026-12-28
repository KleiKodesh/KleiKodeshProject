/**
 * `--replace-speed <file.docx>` scenario of the hosted rig: Replace All, its undo and its redo over a big document in the real
 * desktop host, timed INSIDE the page from the key press to the frame that shows the changed text. Prints RESULT lines.
 *   --cases <names>: what is replaced (replace-speed-cases.mjs), one after the other on the same open document; "plain" when not given
 */
import fs from 'node:fs'
import path from 'node:path'

const FIND_INPUT = '.fast-doc-view-main [data-test="find-input"]'
const REPLACE_INPUT = '.fast-doc-view-main [data-test="replace-input"]'
const ROUNDS = 3

export async function runReplaceSpeed({ page, check, waitFor, root, log, doc, cases, profileTo }) {
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const result = (name, ms) => log(`RESULT ${name} ${ms}`)
  const file = path.join(root, 'replace-speed.docx')
  fs.copyFileSync(doc, file)

  await page.evaluate(() => {
    window.__rigFrames = []
    window.__pagedViewTimings = true
    try { new PerformanceObserver((list) => { window.__rigFrames.push(...list.getEntries()) }).observe({ type: 'long-animation-frame', buffered: false }) }
    catch (error) { console.error('[rig] no long-animation-frame entries', error) }
  })
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  const session = profileTo ? await page.context().newCDPSession(page) : null

  /**
   * Presses `keys`; the ms from just before the key is sent until no drawn row holds `gone` (and one holds `come`; either may be left out), seen in a frame,
   * and until the find has counted again. (The app's key handler stops the event, so it is not timed from the event itself.)
   */
  async function timed(keys, gone, come) {
    await page.evaluate(([from, to]) => {
      const rig = window.__rigTimed = { t0: 0, frames: 0, result: null }
      let shown = 0, counted = 0, longest = 0, last = 0
      const look = () => {
        const now = performance.now()
        if (rig.t0) {
          rig.frames++
          if (last) longest = Math.max(longest, now - last)
          last = now
          if (!shown) {
            const text = [...document.querySelectorAll('[data-fast-doc-view-text-root]')].filter((row) => row.offsetParent).map((row) => row.textContent).join('\n')
            if ((!to || text.includes(to)) && (!from || !text.includes(from))) shown = now - rig.t0
          }
          const { isSearching, matchCount } = window.__fastDocViewTest.state().search
          if (isSearching || !shown) counted = now - rig.t0
          else if (now - rig.t0 > counted + 400) {
            rig.result = { shown: Math.round(shown), counted: Math.round(counted), longestFrame: Math.round(longest), matches: matchCount }
            return
          }
          if (now - rig.t0 > 180_000) { rig.result = { failed: 'not shown within 180 s' }; return }
        }
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    }, [gone, come])
    await page.evaluate(() => { window.__rigTimed.t0 = performance.now() })
    await page.keyboard.press(keys)
    const told = await waitFor(`${keys} timed`, () => page.evaluate(() => window.__rigTimed.result), 70_000)
      .catch(async (e) => ({ failed: e.message, rig: await page.evaluate(() => window.__rigTimed) }))
    if (told.failed) throw new Error(`${keys}: ${JSON.stringify(told)} ${JSON.stringify((await state()).search)}`)
    await waitFor('the editor idle', async () => (await state()).editorIdle !== false, 60_000)
    await logLongFrames(keys)
    return told
  }

  /**
   * Every frame over 50 ms since the key press (long animation frames, Chromium's LoAF) with what ran in it: its scripts
   * (function, source, ms) and the page's own stage measures (editTiming, the Pages view's idle steps) that overlap it.
   */
  async function logLongFrames(keys) {
    const frames = await page.evaluate(() => {
      const t0 = window.__rigTimed.t0
      const measures = performance.getEntriesByType('measure').filter((m) => m.startTime + m.duration >= t0)
      const frames = (window.__rigFrames ?? []).filter((f) => f.startTime >= t0 - 5)
      return frames.map((f) => ({
        at: Math.round(f.startTime - t0), ms: Math.round(f.duration), blocking: Math.round(f.blockingDuration ?? 0),
        render: Math.round(f.renderStart ? f.startTime + f.duration - f.renderStart : 0), style: Math.round(f.styleAndLayoutStart ? f.startTime + f.duration - f.styleAndLayoutStart : 0),
        scripts: (f.scripts ?? []).filter((s) => s.duration >= 5).map((s) => `${s.invoker || s.invokerType}|${s.sourceFunctionName || '?'}@${(s.sourceURL || '').split('/').pop()}:${s.sourceCharPosition} ${Math.round(s.duration)}ms (layout ${Math.round(s.forcedStyleAndLayoutDuration ?? 0)})`),
        measures: measures.filter((m) => m.startTime < f.startTime + f.duration && m.startTime + m.duration > f.startTime).map((m) => `${m.name} ${Math.round(m.duration)}ms`),
      }))
    })
    for (const f of frames) log(`LONGFRAME ${keys} ${JSON.stringify(f)}`)
  }

  await check('replace speed: the document open for editing', async () => {
    await page.evaluate((p) => {
      const name = p.split(/[\\/]/).pop()
      window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
    }, file)
    await waitFor('the text', async () => ((await state())?.blockCount ?? 0) > 0, 90_000)
    await waitFor('the index', async () => (await state()).isIndexComplete, 120_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    return `${(await state()).blockCount} blocks`
  }, 300_000)

  const setToggle = async (name, on) => {
    const button = page.locator(`.fast-doc-view-main [data-test="${name}"]`).first()
    if ((await button.getAttribute('aria-pressed') === 'true') !== on) await button.click()
  }
  for (const { name: caseName, find, replace, gone, come, isRegex = false, preserveCase = false } of cases) await check(`replace speed (${caseName}): Replace All, undo, redo`, async () => {
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await page.keyboard.press('Control+h')
    await setToggle('find-regex', isRegex)
    await setToggle('replace-preserve-case', preserveCase)
    await page.locator(FIND_INPUT).first().fill(find)
    await page.locator(REPLACE_INPUT).first().fill(replace)
    await waitFor('the matches', async () => { const s = (await state()).search; return s.resultsQuery === find && !s.isSearching && s.matchCount > 0 }, 120_000)
    await page.waitForTimeout(1500)
    const out = []
    for (let round = 1; round <= ROUNDS; round++) {
      const profiled = async (name, run) => {
        if (!session || round !== ROUNDS) return run()
        await session.send('Profiler.enable')
        await session.send('Profiler.setSamplingInterval', { interval: 200 })
        await session.send('Profiler.start')
        try { return await run() }
        finally {
          const { profile } = await session.send('Profiler.stop')
          fs.writeFileSync(profileTo.replace(/(\.cpuprofile)?$/, `-${caseName}-${name}.cpuprofile`), JSON.stringify(profile))
          logProfile(`${caseName}.${name}`, profile)
        }
      }
      await page.locator(REPLACE_INPUT).first().focus()
      const all = await profiled('replaceAll', () => timed('Control+Alt+Enter', gone, come))
      result(`${caseName}.replaceAll.${round}`, JSON.stringify(all))
      await page.waitForTimeout(1000)
      await page.evaluate(() => document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])').focus())
      const undo = await profiled('undo', () => timed('Control+z', come, gone)).catch((e) => { throw new Error(`undo: ${e.message}`) })
      await page.waitForTimeout(1000)
      const redo = await profiled('redo', () => timed('Control+y', gone, come)).catch((e) => { throw new Error(`redo: ${e.message}`) })
      await page.waitForTimeout(1000)
      await timed('Control+z', come, gone)
      await page.waitForTimeout(1000)
      result(`${caseName}.undo.${round}`, JSON.stringify(undo)); result(`${caseName}.redo.${round}`, JSON.stringify(redo))
      out.push(`${all.shown}/${undo.shown}/${redo.shown}`)
    }
    return `shown after (Replace All/undo/redo): ${out.join(', ')} ms`
  }, 900_000)
}

/** The profile's heaviest functions (self and with what they call), as PROFILE lines in the log; `sourceOf`: where a place of the built page (its url path, line and column from 0) is in the source. */
export function logProfile(name, profile, top = 30, sourceOf = () => null) {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]))
  const parent = new Map()
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id)
  const label = (node) => {
    const f = node.callFrame
    return `${f.functionName || '(anonymous)'} ${sourceOf(f) ?? ''} ${(f.url || '').split('/').pop()}:${f.lineNumber + 1}:${f.columnNumber + 1}`
  }
  const self = new Map(), total = new Map()
  for (let i = 0; i < profile.samples.length; i++) {
    const ms = (profile.timeDeltas[i + 1] ?? 0) / 1000
    let node = byId.get(profile.samples[i])
    if (!node) continue
    self.set(label(node), (self.get(label(node)) ?? 0) + ms)
    const seen = new Set()
    for (let id = node.id; id !== undefined; id = parent.get(id)) {
      const one = label(byId.get(id))
      if (seen.has(one)) continue
      seen.add(one)
      total.set(one, (total.get(one) ?? 0) + ms)
    }
  }
  const list = (map) => [...map].filter(([key]) => !/^\((root|idle|program|garbage collector)\)/.test(key)).sort((a, b) => b[1] - a[1]).slice(0, top)
  for (const [key, ms] of list(self)) console.log(`PROFILE ${name} self ${ms.toFixed(1)}ms ${key}`)
  for (const [key, ms] of list(total)) console.log(`PROFILE ${name} total ${ms.toFixed(1)}ms ${key}`)
  for (const key of ['(garbage collector)', '(program)', '(idle)']) console.log(`PROFILE ${name} self ${(self.get(key + '  :0:0') ?? 0).toFixed(1)}ms ${key}`)
}
