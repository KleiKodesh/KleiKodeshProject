// PDF speed rig (.github/workflows/pdf-perf.yml): the app's built page (vite preview, test hooks on) in Chromium with
// GPU flags like WebView2, its PDF reader on a dense text PDF. Measures: open to first page, page-by-page jumps
// (render time), a smooth scroll (frames, long tasks), a jump back after the idle cleanup, zoom in / out, thumbnails;
// plus a CPU profile of the page jumps (top self-time functions). Prints `RESULT <tag> ...` lines. Never prints PDF text.
// Usage: node pdf-perf.mjs TAG BASE_URL PDF_PATH_ON_SERVER [PAGES]
// PDF_PERF_TRACE=<file.json>: instead, only the page jumps under a Chrome trace (V8 CPU samples of EVERY thread: page,
// pdf.js worker), written as self time per thread and function to <file.json> (trace-diff.mjs compares builds).
import fs from 'node:fs'
import { chromium } from 'playwright'
const TRACE = process.env.PDF_PERF_TRACE

const [tag, base, pdfPath, pagesArg] = process.argv.slice(2)
const PAGES = Number(pagesArg ?? 20)
const out = (s) => console.log(`RESULT ${tag} ${s}`)

const browser = await chromium.launch({
  args: ['--use-angle=d3d11', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
})
const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1 })
await context.addInitScript(() => {
  const w = window
  w.__longTasks = []
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__longTasks.push([e.startTime, e.duration]) })
      .observe({ type: 'longtask', buffered: true })
  } catch {}
  w.__frames = null
  const tick = (t) => { if (w.__frames) w.__frames.push(t); requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
})
const page = await context.newPage()
page.on('console', (m) => { if (m.type() === 'error') console.log(`[${tag} console error] ${m.text().slice(0, 300)}`) })
page.on('pageerror', (e) => console.log(`[${tag} exception] ${e.message.slice(0, 300)}`))
await page.goto(base)
await page.waitForFunction(() => !!window.__khTest, null, { timeout: 60_000 })
await page.addStyleTag({ content: '.wizard-root { display: none !important; }' })

const longTasksSince = (t0) => page.evaluate((t0) => {
  const l = window.__longTasks.filter(([s]) => s >= t0)
  return { count: l.length, total: Math.round(l.reduce((a, [, d]) => a + d, 0)), max: Math.round(Math.max(0, ...l.map(([, d]) => d))) }
}, t0)
const now = () => page.evaluate(() => performance.now())
// Every page view the viewer shows is drawn (and its detail view, when it has one).
// `target`: that page must be among the visible ones first (a jump or zoom updates the visible list later).
const waitIdle = (target = 0, timeout = 60_000) => page.waitForFunction((target) => {
  const v = window.__khPdfViewer
  if (!v) return false
  if (target && !v.visiblePageNumbers?.has(target)) return false
  for (const n of v.visiblePageNumbers ?? []) {
    const pv = v.getPageView(n - 1)
    if (!pv || pv.renderingState !== 3) return false
    if (pv.detailView && ![0, 2, 3].includes(pv.detailView.renderingState)) return false
  }
  return !document.querySelector('.page .loadingIcon:not(.notVisible)')
}, target, { timeout, polling: 'raf' })

// --- open ---
const t0 = await now()
await page.evaluate(({ url }) => {
  const { tabStore } = window.__khTest
  const tab = tabStore.openTab({ route: '/pdf-view', title: 'dense.pdf' })
  tabStore.updateTab(tab.id, { localFileName: 'dense.pdf', localFileVirtualUrl: url })
}, { url: `${base}${pdfPath}` })
await page.waitForFunction(() => {
  const p = document.querySelector('.page[data-page-number="1"][data-loaded="true"]')
  return p?.querySelector('canvas') && !p.querySelector('.loadingIcon:not(.notVisible)')
}, null, { timeout: 120_000, polling: 'raf' })
const tOpen = await now()
out(`open to first page drawn: ${Math.round(tOpen - t0)} ms`)
await waitIdle()
// A fixed zoom, the same for every build.
await page.evaluate(() => { window.__khPdfViewer.currentScale = 1.5 })
await waitIdle()
await page.waitForTimeout(500)

// --- page jumps, with a CPU profile ---
let cdp
if (TRACE) {
  await browser.startTracing(page, { categories: ['disabled-by-default-v8.cpu_profiler', 'v8.execute', '__metadata', 'devtools.timeline'] })
} else {
  cdp = await context.newCDPSession(page)
  await cdp.send('Profiler.enable')
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
  await cdp.send('Profiler.start')
}
const jumps = []
const tJ = await now()
// Never the next page (pdf.js may have drawn it ahead): every jump goes to a page not drawn yet.
const order = []
for (let k = 0; k < PAGES - 1; k++) order.push(2 + ((k * 7) % (PAGES - 1)))
for (const n of order) {
  const a = await now()
  await page.evaluate((n) => { window.__khPdfViewer.currentPageNumber = n }, n)
  await waitIdle(n)
  jumps.push((await now()) - a)
}
if (TRACE) {
  const trace = JSON.parse((await browser.stopTracing()).toString('utf8'))
  const events = trace.traceEvents ?? trace
  const threadName = new Map()
  for (const e of events) if (e.ph === 'M' && e.name === 'thread_name') threadName.set(`${e.pid}:${e.tid}`, e.args.name)
  // The sampled thread is the one of the `Profile` event (chunks may be written by the profiler thread).
  const profileThread = new Map()
  for (const e of events) if (e.name === 'Profile') profileThread.set(`${e.pid}:${e.id}`, `${e.pid}:${e.tid}`)
  // Profile chunks per profile id: nodes arrive over several chunks.
  const profiles = new Map()
  for (const e of events) {
    if (e.name !== 'ProfileChunk') continue
    const key = `${e.pid}:${e.id}`
    let pr = profiles.get(key)
    if (!pr) profiles.set(key, (pr = { thread: profileThread.get(key) ?? `${e.pid}:${e.tid}`, nodes: new Map(), samples: [], deltas: [] }))
    const cp = e.args?.data?.cpuProfile ?? {}
    for (const nd of cp.nodes ?? []) pr.nodes.set(nd.id, nd)
    pr.samples.push(...(cp.samples ?? []))
    pr.deltas.push(...(e.args?.data?.timeDeltas ?? []))
  }
  const result = {}
  for (const pr of profiles.values()) {
    const tn = threadName.get(pr.thread)
    const name = tn ? tn.replace(/\d+/g, '#') : `unnamed ${pr.thread}`
    const self = (result[name] ??= {})
    for (let i = 0; i < pr.samples.length; i++) {
      const cf = pr.nodes.get(pr.samples[i])?.callFrame
      if (!cf) continue
      // No build hash or line number: the same function compares across builds.
      const file = (cf.url ?? '').split('/').pop().split('?')[0].replace(/-[\w-]{8}\.js$/, '.js')
      const key = `${cf.functionName || '(anon)'} ${file}`
      self[key] = (self[key] ?? 0) + (pr.deltas[i] ?? 0) / 1000
    }
  }
  fs.writeFileSync(TRACE, JSON.stringify(result))
  for (const [t, self] of Object.entries(result)) {
    const total = Object.entries(self).filter(([k]) => !k.startsWith('(idle)')).reduce((a, [, v]) => a + v, 0)
    if (total > 20) out(`trace thread ${t}: ${Math.round(total)} ms busy`)
  }
  const sortedT = [...jumps].sort((x, y) => x - y)
  out(`traced page jumps: total ${Math.round(jumps.reduce((x, y) => x + y, 0))} ms, median ${Math.round(sortedT[sortedT.length >> 1])} ms`)
  await browser.close()
  process.exit(0)
}
const { profile } = await cdp.send('Profiler.stop')
const lt = await longTasksSince(tJ)
const sorted = [...jumps].sort((x, y) => x - y)
out(`page jumps (${order.length}, to pages 2..${PAGES}): total ${Math.round(jumps.reduce((x, y) => x + y, 0))} ms, median ${Math.round(sorted[sorted.length >> 1])} ms, ` +
  `max ${Math.round(sorted.at(-1))} ms; long tasks ${lt.count} (total ${lt.total} ms, max ${lt.max} ms)`)
// Self time per function (name + file + line), top 25.
{
  const byId = new Map(profile.nodes.map((nd) => [nd.id, nd]))
  const self = new Map()
  const dts = profile.timeDeltas
  for (let i = 0; i < profile.samples.length; i++) {
    const nd = byId.get(profile.samples[i])
    const cf = nd.callFrame
    const key = `${cf.functionName || '(anon)'} ${cf.url.split('/').pop().split('?')[0]}:${cf.lineNumber + 1}`
    self.set(key, (self.get(key) ?? 0) + (dts[i] ?? 0) / 1000)
  }
  const total = [...self.values()].reduce((a, b) => a + b, 0)
  out(`profile (page jumps): ${Math.round(total)} ms sampled; top self time:`)
  for (const [k, ms] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25)) out(`  ${ms.toFixed(1).padStart(8)} ms  ${k}`)
}

// --- smooth scroll back to the top: 30 px per frame, like a wheel ---
await page.evaluate(() => { window.__khPdfViewer.currentPageNumber = 1 })
await waitIdle()
await page.waitForTimeout(500)
{
  const a = await now()
  const r = await page.evaluate(async (pages) => {
    const v = window.__khPdfViewer
    const box = v.container
    const end = v.getPageView(pages - 1).div.offsetTop
    window.__frames = []
    let frames = 0
    await new Promise((done) => {
      const step = () => {
        box.scrollTop += 30
        if (box.scrollTop >= end || box.scrollTop + box.clientHeight >= box.scrollHeight || ++frames > 5000) done()
        else requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    })
    const f = window.__frames
    window.__frames = null
    let over50 = 0, maxGap = 0
    for (let i = 1; i < f.length; i++) { const g = f[i] - f[i - 1]; if (g > 50) over50++; if (g > maxGap) maxGap = g }
    return { frames: f.length, ms: f.at(-1) - f[0], over50, maxGap }
  }, PAGES)
  await waitIdle()
  const settled = (await now()) - a
  const l = await longTasksSince(a)
  out(`smooth scroll to page ${PAGES}: ${r.frames} frames in ${Math.round(r.ms)} ms (${(r.frames / (r.ms / 1000)).toFixed(1)} fps), ` +
    `gaps > 50 ms ${r.over50}, longest gap ${Math.round(r.maxGap)} ms, all drawn after ${Math.round(settled)} ms; ` +
    `long tasks ${l.count} (total ${l.total} ms, max ${l.max} ms)`)
}

// --- back to page 3 after the idle cleanup (5 s): fonts and pages dropped ---
await page.waitForTimeout(7000)
{
  const a = await now()
  await page.evaluate(() => { window.__khPdfViewer.currentPageNumber = 3 })
  await waitIdle(3)
  const l = await longTasksSince(a)
  out(`jump to page 3 after idle cleanup: ${Math.round((await now()) - a)} ms; long tasks ${l.count} (total ${l.total} ms, max ${l.max} ms)`)
}

// --- zoom ---
for (const s of [3, 1.5, 4, 1.5]) {
  await page.waitForTimeout(300)
  // Every viewer event of this zoom step, with its time from the scale change (printed below).
  await page.evaluate(() => {
    const v = window.__khPdfViewer
    const log = (window.__zoomLog = [])
    const t = () => Math.round(performance.now() - (window.__zoomT0 ?? performance.now()))
    if (!window.__zoomHooked) {
      window.__zoomHooked = true
      const on = (name, f) => v.eventBus.on(name, (e) => window.__zoomLog?.push(`${t()} ms ${name} ${f(e)}`))
      on('scalechanging', (e) => `scale ${e.scale}`)
      on('pagerender', (e) => `page ${e.pageNumber} state ${e.source?.renderingState}`)
      on('pagerendered', (e) => `page ${e.pageNumber}${e.isDetailView ? ' detail' : ''}${e.error ? ` error ${e.error.name}: ${e.error.message}` : ''}`)
    }
    log.push(`current page ${v.currentPageNumber}, state ${v.getPageView(v.currentPageNumber - 1).renderingState}`)
  })
  const a = await now()
  // The current page redraws at the new scale: wait for its (non-detail) `pagerendered` event, then until all are drawn.
  // An event, not a poll of `renderingState`: a poll can miss the short time the page is not drawn.
  await page.evaluate((s) => {
    const v = window.__khPdfViewer
    const n = v.currentPageNumber
    window.__zoomDrawn = new Promise((done) => {
      const f = (e) => { if (e.pageNumber === n && !e.isDetailView) { v.eventBus.off('pagerendered', f); done() } }
      v.eventBus.on('pagerendered', f)
    })
    window.__zoomT0 = performance.now()
    v.currentScale = s
  }, s)
  await page.evaluate(() => Promise.race([window.__zoomDrawn, new Promise((_, no) => setTimeout(() => no(new Error('zoom: the current page was not redrawn within 30 s')), 30_000))]))
    .catch(async (e) => {
      for (const l of await page.evaluate(() => window.__zoomLog)) out(`  zoom ${s} event: ${l}`)
      throw e
    })
  await waitIdle()
  const l = await longTasksSince(a)
  for (const e of await page.evaluate(() => window.__zoomLog.splice(0))) out(`  zoom ${s} event: ${e}`)
  out(`zoom to ${s}: visible pages drawn in ${Math.round((await now()) - a)} ms; long tasks ${l.count} (total ${l.total} ms, max ${l.max} ms)`)
}

// --- thumbnails ---
{
  await page.locator('.pdf-reader-scroller, .page').first().focus().catch(() => {})
  const a = await now()
  await page.keyboard.press('Control+K')
  const tab = page.locator('.side-mode').nth(3)
  await tab.waitFor({ timeout: 10_000 }).catch(() => {})
  await tab.dispatchEvent('click').catch(() => {})
  const n = await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('.thumb-pic img')].filter((i) => i.complete && i.naturalWidth > 0)
    return imgs.length >= 6 ? imgs.length : null
  }, null, { timeout: 60_000, polling: 'raf' }).then((h) => h.jsonValue()).catch(() => 0)
  const l = await longTasksSince(a)
  if (!n) { console.log(`FAIL ${tag} thumbnails: none drawn`); process.exitCode = 1 }
  out(`thumbnails: ${n} drawn in ${Math.round((await now()) - a)} ms; long tasks ${l.count} (total ${l.total} ms, max ${l.max} ms)`)
}
await browser.close()
