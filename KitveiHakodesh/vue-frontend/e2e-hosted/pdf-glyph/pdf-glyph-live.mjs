// PDF glyph live test (.github/workflows/pdf-glyph-live.yml): the app's built page (vite preview, test hooks on)
// in Chromium with GPU flags like WebView2. Opens each test PDF in the app's PDF reader (a /pdf-view tab, as
// devTestHook.openLocalFile does) and captures page 1's canvas, checks the text layer and the thumbnails, draws
// page 1 through the organizer and compress openers, and renders with other pdf.js options (relative wasmUrl,
// useWorkerFetch:false, worker rendering on/off) in harness.html. Writes TEST_DIR/captures.json for
// app_compare.py; prints RESULT / FAIL lines and the page console. Never prints PDF text.
// Usage: node pdf-glyph-live.mjs BASE_URL TEST_DIR
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'

const [base, testDir] = process.argv.slice(2)
const PDFS = [
  { pdf: 'render_cases.pdf', boxes: 'cases_boxes.json' },
  { pdf: 'subst_fonts.pdf', boxes: 'boxes.json' },
  { pdf: 'hebrew.pdf', boxes: 'hebrew_boxes.json' },
]
const failures = []
const fail = (msg) => { failures.push(msg); console.log(`FAIL ${msg}`) }
const captures = []

const browser = await chromium.launch({
  args: ['--use-angle=d3d11', '--enable-gpu-rasterization', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
})
const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1 })
const glyphErrors = []
const wasmResponses = []
context.on('response', (res) => {
  if (res.url().includes('pdfium_glyph')) {
    wasmResponses.push({ url: res.url(), status: res.status(), type: res.headers()['content-type'] ?? '' })
  }
})
context.on('requestfailed', (req) => {
  if (req.url().includes('pdfium_glyph')) fail(`request failed: ${req.url()} ${req.failure()?.errorText}`)
})
function watchConsole(page, tag) {
  page.on('console', (msg) => {
    // Only the message head: a console line never carries document text here, but keep lines short.
    const text = msg.text()
    console.log(`[${tag} ${msg.type()}] ${text.slice(0, 400)}`)
    // Every PDFium glyph or wasm load problem fails the run (no silent fallback), in the app and the harness;
    // in the harness (a plain pdf.js page) every console error does.
    const problem = msg.type() === 'error' || msg.type() === 'warning'
    if ((problem && (text.includes('PDFium') || text.includes('WasmLoader'))) || (tag === 'harness' && msg.type() === 'error'))
      glyphErrors.push(`${tag}: ${text.slice(0, 300)}`)
  })
  page.on('pageerror', (err) => {
    console.log(`[${tag} exception] ${err.message.slice(0, 400)}`)
    if (tag === 'harness') glyphErrors.push(`${tag} exception: ${err.message.slice(0, 300)}`)
  })
  page.on('worker', (w) => console.log(`[${tag} worker] ${w.url().slice(0, 120)}`))
}

const page = await context.newPage()
watchConsole(page, 'app')
await page.goto(base)
await page.waitForFunction(() => !!window.__khTest, null, { timeout: 60_000 })
console.log('GPU renderer:', await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl')
  const ext = gl?.getExtension('WEBGL_debug_renderer_info')
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'no WebGL'
}))
// The first-run wizard covers the page (and would land in the captures).
await page.addStyleTag({ content: '.wizard-root { display: none !important; }' })

for (const { pdf, boxes } of PDFS) {
  const url = `${base}/glyph-test/${pdf}`
  const started = Date.now()
  // One reader at a time: the previous PDF's tab is closed first, so page selectors cannot reach its pages.
  await page.evaluate(({ url, pdf }) => {
    const { tabStore } = window.__khTest
    const old = window.__glyphTab
    const tab = tabStore.openTab({ route: '/pdf-view', title: pdf })
    tabStore.updateTab(tab.id, { localFileName: pdf, localFileVirtualUrl: url })
    // Without native Chrome tabs (a plain browser) openTab reuses the active tab: never close the new one.
    if (old && old !== tab.id) tabStore.closeTab(old)
    window.__glyphTab = tab.id
  }, { url, pdf })
  await page.waitForFunction(() => document.querySelectorAll('.pdf-reader-scroller').length <= 1, null, { timeout: 10_000 }).catch(() => {})
  const readers = await page.evaluate(() => document.querySelectorAll('.pdf-reader-scroller').length)
  if (readers > 1) fail(`${pdf}: ${readers} PDF readers in the page`)
  const pageView = page.locator('.page[data-page-number="1"][data-loaded="true"]').first()
  try {
    await pageView.locator('canvas').first().waitFor({ timeout: 60_000 })
  } catch {
    fail(`${pdf}: page 1 never drew in the reader`)
    continue
  }
  await page.waitForFunction(() => {
    const p = document.querySelector('.page[data-page-number="1"]')
    return p?.querySelector('.textLayer span') && !p.querySelector('.loadingIcon:not(.notVisible)')
  }, null, { timeout: 30_000 }).catch(() => {})
  await page.waitForTimeout(1500)
  const drawnMs = Date.now() - started
  const png = `app-${pdf}.png`
  // The canvas pixels pdf.js drew, not a screenshot (an overlay on the page would land in a screenshot).
  const dataUrl = await pageView.locator('canvas').first().evaluate((c) => c.toDataURL('image/png'))
  // The scale pdf.js drew at (PDFPageView's --scale-factor = viewport.scale; device scale factor 1): the canvas size
  // is rounded, so canvas width / page width is not the drawing scale.
  const scale = Number(await pageView.evaluate((p) => getComputedStyle(p).getPropertyValue('--scale-factor')))
  if (!(scale > 0)) fail(`${pdf}: reader page has no --scale-factor`)
  fs.writeFileSync(path.join(testDir, png), Buffer.from(dataUrl.split(',')[1], 'base64'))
  if (scale > 0) captures.push({ name: `reader-${pdf}`, png, pdf, page: 0, boxes, scale })
  const layer = await page.evaluate(() => {
    const p = document.querySelector('.page[data-page-number="1"]')
    const c = p.querySelector('canvas')
    const spans = [...p.querySelectorAll('.textLayer span')].filter((s) => s.textContent.trim())
    const layerEl = p.querySelector('.textLayer')
    let selected = 0
    if (layerEl) {
      const range = document.createRange()
      range.selectNodeContents(layerEl)
      const sel = getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      selected = sel.toString().trim().length
      sel.removeAllRanges()
    }
    return {
      spans: spans.length,
      selected,
      userSelect: layerEl ? getComputedStyle(spans[0] ?? layerEl).userSelect : 'none',
      canvas: `${c.width}x${c.height}`,
      css: `${Math.round(c.getBoundingClientRect().width)}x${Math.round(c.getBoundingClientRect().height)}`,
    }
  })
  console.log(`RESULT reader ${pdf}: drawn in ${drawnMs} ms, scale ${scale}, canvas ${layer.canvas} (css ${layer.css}), text spans ${layer.spans}, ` +
    `selected chars ${layer.selected}, user-select ${layer.userSelect}`)
  if (!(layer.spans > 0)) fail(`${pdf}: no text layer spans`)
  if (!(layer.selected > 0) || layer.userSelect === 'none') fail(`${pdf}: text layer not selectable`)

  // Thumbnails: the side panel (Ctrl+K) on its thumbnails tab.
  if (pdf === PDFS[0].pdf) {
    await page.locator('.pdf-reader-scroller, .page').first().focus().catch(() => {})
    await page.keyboard.press('Control+K')
    const tab = page.locator('.side-mode').nth(3)
    await tab.waitFor({ timeout: 10_000 }).catch(() => {})
    await tab.dispatchEvent('click').catch(() => {})
    const thumbs = await page.waitForFunction(() => {
      const imgs = [...document.querySelectorAll('.thumb-pic img')].filter((i) => i.complete && i.naturalWidth > 0)
      if (!imgs.length) return null
      const img = imgs[0]
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const d = ctx.getImageData(0, 0, c.width, c.height).data
      let ink = 0
      for (let i = 0; i < d.length; i += 4) ink += 255 - (d[i] + d[i + 1] + d[i + 2]) / 3
      return { count: imgs.length, size: `${c.width}x${c.height}`, inkPerPixel: ink / (c.width * c.height) }
    }, null, { timeout: 30_000 }).then((h) => h.jsonValue()).catch(() => null)
    if (!thumbs) fail('thumbnails: none rendered')
    else {
      console.log(`RESULT thumbnails: ${thumbs.count} drawn, first ${thumbs.size}, mean ink ${thumbs.inkPerPixel.toFixed(2)} per pixel`)
      if (!(thumbs.inkPerPixel > 0.5)) fail('thumbnails: first thumbnail is blank')
    }
  }

  // Organizer and compress openers, page 1 at scale 2.
  for (const via of ['organizer', 'compress']) {
    try {
      const r = await page.evaluate(({ via, url }) => window.__khTest.renderPdfVia(via, url, 0, 2), { via, url })
      const out = `${via}-${pdf}.png`
      if (r.png) fs.writeFileSync(path.join(testDir, out), Buffer.from(r.png.split(',')[1], 'base64'))
      else {
        await harness.waitForTimeout(300) // the worker's frame reaches the page canvas
        await harness.locator('canvas').screenshot({ path: path.join(testDir, out) })
      }
      captures.push({ name: `${via}-${pdf}`, png: out, pdf, page: 0, boxes, scale: 2 })
      console.log(`RESULT ${via} ${pdf}: opened, ${r.pages} page(s), page 1 drawn`)
    } catch (e) {
      fail(`${via} ${pdf}: ${String(e).slice(0, 300)}`)
    }
  }
}

// Other pdf.js options, in a plain page with the same pdfjs-dist build and resource files.
const harness = await context.newPage()
watchConsole(harness, 'harness')
await harness.goto(`${base}/glyph-test/harness.html`)
await harness.waitForFunction(() => window.harnessReady === true, null, { timeout: 30_000 })
const MODES = [
  { name: 'relative-wasmUrl', options: {}, worker: true },
  { name: 'relative-wasmUrl-no-worker-rendering', options: { disableWorkerRendering: true }, worker: false },
  { name: 'relative-wasmUrl-useWorkerFetch-false', options: { useWorkerFetch: false } },
  { name: 'absolute-wasmUrl-useWorkerFetch-false', options: { useWorkerFetch: false, wasmUrl: `${base}/pdfjs-dist-res/wasm/` } },
]
for (const mode of MODES) {
  for (const { pdf, boxes } of PDFS.slice(0, 2)) {
    const before = glyphErrors.length
    try {
      const r = await harness.evaluate(({ url, options }) => window.renderMode(url, options, 2), { url: `${base}/glyph-test/${pdf}`, options: mode.options })
      const out = `mode-${mode.name}-${pdf}.png`
      if (r.png) fs.writeFileSync(path.join(testDir, out), Buffer.from(r.png.split(',')[1], 'base64'))
      else {
        await harness.waitForTimeout(300) // the worker's frame reaches the page canvas
        await harness.locator('canvas').screenshot({ path: path.join(testDir, out) })
      }
      captures.push({ name: `mode-${mode.name}-${pdf}`, png: out, pdf, page: 0, boxes, scale: 2 })
      console.log(`RESULT mode ${mode.name} ${pdf}: renderer worker ${r.rendererWorker}, canvas ${r.width}x${r.height}, ` +
        `glyph errors ${glyphErrors.length - before}`)
      if (mode.worker !== undefined && r.rendererWorker !== mode.worker) fail(`mode ${mode.name} ${pdf}: renderer worker ${r.rendererWorker}, expected ${mode.worker}`)
    } catch (e) {
      fail(`mode ${mode.name} ${pdf}: ${String(e).slice(0, 300)}`)
    }
  }
}

console.log(`RESULT pdfium_glyph.wasm responses: ${wasmResponses.length}`)
for (const r of wasmResponses) console.log(`RESULT   ${r.status} ${r.type} ${r.url}`)
if (!wasmResponses.some((r) => r.status === 200 && r.type.includes('application/wasm'))) fail('pdfium_glyph.wasm never fetched with 200 + application/wasm')
for (const r of wasmResponses) {
  if (r.status !== 200 && r.status !== 304) fail(`pdfium_glyph.wasm answered ${r.status}: ${r.url}`)
  else if (r.status === 200 && !r.type.includes('application/wasm')) fail(`pdfium_glyph.wasm answered ${r.type}: ${r.url}`)
}
console.log(`RESULT PDFium / wasm console errors (app + harness): ${glyphErrors.length}`)
for (const e of glyphErrors) fail(e)
fs.writeFileSync(path.join(testDir, 'captures.json'), JSON.stringify(captures, null, 1))
await browser.close()
console.log(failures.length ? `RESULT live checks: ${failures.length} failure(s)` : 'RESULT live checks: all passed')
process.exit(failures.length ? 1 : 0)
