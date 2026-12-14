// PDF speed rig (.github/workflows/pdf-perf.yml): the app's built page (vite preview, test hooks on) in Chromium with
// GPU flags like WebView2, its PDF reader on a dense text PDF. Measures: open to first page, page-by-page jumps
// (render time), a smooth scroll (frames, long tasks), a jump back after the idle cleanup, zoom in / out, thumbnails;
// plus a CPU profile of the page jumps (top self-time functions). Prints `RESULT <tag> ...` lines. Never prints PDF text.
// Usage: node pdf-perf.mjs TAG BASE_URL PDF_PATH_ON_SERVER [PAGES]
import { chromium } from 'playwright'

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
const cdp = await context.newCDPSession(page)
await cdp.send('Profiler.enable')
await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
await cdp.send('Profiler.start')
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
  const a = await now()
  await page.evaluate((s) => { window.__khPdfViewer.currentScale = s }, s)
  // The current page redraws at the new scale: wait until its draw has started, then until all are drawn.
  await page.waitForFunction(() => { const v = window.__khPdfViewer; return v.getPageView(v.currentPageNumber - 1).renderingState !== 3 }, null, { timeout: 5_000, polling: 'raf' }).catch(() => {})
  await waitIdle()
  const l = await longTasksSince(a)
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
