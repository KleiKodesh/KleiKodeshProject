// PDF glyph checks in the REAL desktop host (WebView2), run by run-hosted-rig.mjs --pdf-glyph TEST_DIR
// (.github/workflows/pdf-glyph-live.yml, job desktop). The page is served by the host's folder mapping
// (AppViewer.cs: kitveihakodesh-app -> the app folder), the PDFs through the host's openLocalFile path.
// Checks: the resource files (pdfium_glyph.wasm, .bcmap.br, *_nowasm_fallback.js.br) arrive byte for byte as on
// disk (no Content-Encoding: the browser must not unpack them before pdf.js does), no "PDFium glyphs:" /
// WasmLoader console problems, page 1 of each PDF drawn (canvas captured for app_compare.py), text layer
// selectable, thumbnails drawn. Writes TEST_DIR/captures.json. Never prints PDF text.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const PDFS = [
  { pdf: 'render_cases.pdf', boxes: 'cases_boxes.json' },
  // subst_fonts.pdf holds a Type0 font without a program on the predefined CMap UniJIS-UCS2-H (Adobe-Japan1):
  // pdf.js must fetch and unpack cmaps/UniJIS-UCS2-H.bcmap.br itself.
  { pdf: 'subst_fonts.pdf', boxes: 'boxes.json' },
  { pdf: 'hebrew.pdf', boxes: 'hebrew_boxes.json' },
]
const RESOURCES = ['wasm/pdfium_glyph.wasm', 'cmaps/UniJIS-UCS2-H.bcmap.br', 'wasm/jbig2_nowasm_fallback.js.br']

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

export async function runPdfGlyphDesktopChecks({ page, check, waitFor, log, testDir, hostDir }) {
  const glyphProblems = []
  const responses = []
  const watch = (src, tag) => src.on('console', (m) => {
    const text = m.text()
    if ((m.type() === 'error' || m.type() === 'warning') && (text.includes('PDFium') || text.includes('WasmLoader') || text.includes('CMap')))
      glyphProblems.push(`${tag}: ${text.slice(0, 300)}`)
  })
  watch(page, 'page')
  page.on('worker', (w) => { log(`worker ${w.url().slice(0, 120)}`); if (typeof w.on === 'function') watch(w, 'worker') })
  page.on('response', (r) => {
    const u = r.url()
    if (u.includes('pdfjs-dist-res/')) responses.push({ url: u.split('pdfjs-dist-res/')[1], status: r.status(), headers: r.headers() })
  })

  // 1. The resource files as the host serves them, fetched from the page itself.
  const resDir = path.join(hostDir, 'KitveiHakodesh', 'pdfjs-dist-res')
  for (const rel of RESOURCES) {
    await check(`desktop serves ${rel} byte for byte`, async () => {
      const disk = fs.readFileSync(path.join(resDir, rel))
      const got = await page.evaluate(async (rel) => {
        // as pdfResources.ts resolves it: the page is http://kitveihakodesh-app/index.html
        const base = new URL('pdfjs-dist-res/', document.baseURI).href
        const r = await fetch(base + rel, { cache: 'no-store' })
        const bytes = new Uint8Array(await r.arrayBuffer())
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('')
        return { url: r.url, status: r.status, type: r.headers.get('content-type'), encoding: r.headers.get('content-encoding'), length: bytes.length, hash }
      }, rel)
      console.log(`RESULT desktop ${rel}: ${got.status} type=${got.type} content-encoding=${got.encoding ?? 'none'} ${got.length} bytes (disk ${disk.length}) url=${got.url}`)
      if (got.status !== 200) throw new Error(`status ${got.status}`)
      if (got.encoding) throw new Error(`Content-Encoding ${got.encoding}`)
      if (got.length !== disk.length || got.hash !== sha(disk)) throw new Error(`bytes differ from the file on disk (${got.length} vs ${disk.length})`)
      if (rel.endsWith('.wasm') && !String(got.type).includes('application/wasm')) throw new Error(`content-type ${got.type}`)
      return `${got.length} bytes, ${got.type}, no Content-Encoding`
    })
  }

  // 2. Each PDF in the reader, through the host's real open-file path.
  const captures = []
  let prevTab = null
  for (const { pdf, boxes } of PDFS) {
    const file = path.join(testDir, pdf)
    await check(`desktop reader draws ${pdf}`, async () => {
      const started = Date.now()
      const tab = await page.evaluate((p) => window.__khTest.openLocalFile(p), file)
      if (!tab) throw new Error('openLocalFile gave no tab')
      if (prevTab && prevTab !== tab) await page.evaluate((id) => window.__khTest.tabStore.closeTab(id), prevTab)
      prevTab = tab
      await waitFor(`${pdf}: one reader`, () => page.evaluate(() => document.querySelectorAll('.pdf-reader-scroller').length === 1), 20_000)
      const pageView = page.locator('.page[data-page-number="1"][data-loaded="true"]').first()
      await pageView.locator('canvas').first().waitFor({ timeout: 60_000 })
      await page.waitForFunction(() => {
        const p = document.querySelector('.page[data-page-number="1"]')
        return p?.querySelector('.textLayer span') && !p.querySelector('.loadingIcon:not(.notVisible)')
      }, null, { timeout: 30_000 }).catch(() => {})
      await page.waitForTimeout(1500)
      const drawnMs = Date.now() - started
      const dataUrl = await pageView.locator('canvas').first().evaluate((c) => c.toDataURL('image/png'))
      const { scale, dpr, canvas, width, cssWidth } = await pageView.evaluate((p) => {
        const c = p.querySelector('canvas')
        return { scale: Number(getComputedStyle(p).getPropertyValue('--scale-factor')), dpr: p.ownerDocument.defaultView.devicePixelRatio, canvas: `${c.width}x${c.height}`, width: c.width, cssWidth: c.getBoundingClientRect().width }
      })
      if (!(scale > 0)) throw new Error('reader page has no --scale-factor')
      // the canvas must be drawn at full output scale (not capped), or the capture scale below is wrong
      if (Math.abs(width - cssWidth * dpr) > 2) throw new Error(`canvas ${width} px wide, expected ${Math.round(cssWidth * dpr)} (capped output scale)`)
      const png = `desktop-${pdf}.png`
      fs.writeFileSync(path.join(testDir, png), Buffer.from(dataUrl.split(',')[1], 'base64'))
      // canvas pixels per PDF point = viewport scale x device pixel ratio
      captures.push({ name: `desktop-${pdf}`, png, pdf, page: 0, boxes, scale: scale * dpr })
      const layer = await page.evaluate(() => {
        const p = document.querySelector('.page[data-page-number="1"]')
        const layerEl = p.querySelector('.textLayer')
        const spans = [...p.querySelectorAll('.textLayer span')].filter((s) => s.textContent.trim())
        let selected = 0
        if (layerEl) {
          const sel = p.ownerDocument.defaultView.getSelection()
          const range = p.ownerDocument.createRange()
          range.selectNodeContents(layerEl)
          sel.removeAllRanges(); sel.addRange(range)
          selected = sel.toString().trim().length
          sel.removeAllRanges()
        }
        return { spans: spans.length, selected, userSelect: getComputedStyle(spans[0] ?? layerEl ?? p).userSelect }
      })
      console.log(`RESULT desktop reader ${pdf}: drawn in ${drawnMs} ms, scale ${scale}, dpr ${dpr}, canvas ${canvas}, text spans ${layer.spans}, selected chars ${layer.selected}, user-select ${layer.userSelect}`)
      if (!(layer.spans > 0)) throw new Error('no text layer spans')
      if (!(layer.selected > 0) || layer.userSelect === 'none') throw new Error('text layer not selectable')
      return `${drawnMs} ms, ${layer.spans} spans`
    })

    if (pdf === PDFS[0].pdf) {
      await check('desktop thumbnails draw', async () => {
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
          c.width = img.naturalWidth; c.height = img.naturalHeight
          const ctx = c.getContext('2d')
          ctx.drawImage(img, 0, 0)
          const d = ctx.getImageData(0, 0, c.width, c.height).data
          let ink = 0
          for (let i = 0; i < d.length; i += 4) ink += 255 - (d[i] + d[i + 1] + d[i + 2]) / 3
          return { count: imgs.length, size: `${c.width}x${c.height}`, ink: ink / (c.width * c.height) }
        }, null, { timeout: 30_000 }).then((h) => h.jsonValue())
        console.log(`RESULT desktop thumbnails: ${thumbs.count} drawn, first ${thumbs.size}, mean ink ${thumbs.ink.toFixed(2)} per pixel`)
        if (!(thumbs.ink > 0.5)) throw new Error('first thumbnail is blank')
        return `${thumbs.count} drawn`
      })
    }
  }

  // 3. What pdf.js itself fetched (worker fetches included where CDP reports them).
  await check('desktop pdf.js resource responses', async () => {
    for (const r of responses) console.log(`RESULT desktop fetched ${r.status} ${r.headers['content-type'] ?? ''} enc=${r.headers['content-encoding'] ?? 'none'} ${r.url}`)
    const bad = responses.filter((r) => r.headers['content-encoding'] || (r.status !== 200 && r.status !== 304))
    if (bad.length) throw new Error(`${bad.length} bad: ${bad.map((r) => r.url).join(', ')}`)
    const wasm = responses.some((r) => r.url.endsWith('pdfium_glyph.wasm'))
    const cmap = responses.some((r) => r.url.endsWith('UniJIS-UCS2-H.bcmap.br'))
    if (!wasm || !cmap) throw new Error(`pdf.js fetches not seen: pdfium_glyph.wasm ${wasm}, UniJIS-UCS2-H.bcmap.br ${cmap}`)
    return `${responses.length} responses; pdfium_glyph.wasm seen ${wasm}, UniJIS-UCS2-H.bcmap.br seen ${cmap}`
  })
  await check('desktop: no PDFium / WasmLoader / CMap console problems', async () => {
    console.log(`RESULT desktop PDFium / WasmLoader / CMap console problems: ${glyphProblems.length}`)
    if (glyphProblems.length) throw new Error(glyphProblems.join(' | '))
    return 'none'
  })
  fs.writeFileSync(path.join(testDir, 'captures.json'), JSON.stringify(captures, null, 1))
  console.log(`RESULT desktop captures: ${captures.length}`)
}
