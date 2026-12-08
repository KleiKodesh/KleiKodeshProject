// CI benchmark for lossless PDF compression: compress every PDF in <pdfDir> with the CLI,
// verify each result with pdf.js (pixels, text, outline, links, annotations, image samples),
// print a table. Exit 1 if any verification failed or the CLI crashed.
// node bench.mjs <pdfDir> <cliExe> <dllDir> <outDir> <pdfjsDir> <repoRoot>
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [pdfDir, cli, dllDir, outDir, pdfjsDir, repo] = process.argv.slice(2)
const pdfjs = await import(pathToFileURL(path.join(pdfjsDir, 'legacy/build/pdf.mjs')).href)
const { verifyCompressedPdf } = await import(pathToFileURL(path.join(repo, 'KitveiHakodesh/vue-frontend/src/features/pdf-reader/compress/pdfCompressVerify.ts')).href)
const { createCanvas } = await import('@napi-rs/canvas')
const canvasFactory = { create: (w, h) => { const c = createCanvas(w, h); return { canvas: c, context: c.getContext('2d') } } }
const docOpts = (data) => ({
  data, wasmUrl: path.join(pdfjsDir, 'wasm') + path.sep, cMapUrl: path.join(pdfjsDir, 'cmaps') + path.sep, cMapPacked: true,
  standardFontDataUrl: path.join(pdfjsDir, 'standard_fonts') + path.sep, iccUrl: path.join(pdfjsDir, 'iccs') + path.sep,
  isEvalSupported: false, verbosity: 0,
})

fs.mkdirSync(outDir, { recursive: true })
const rows = []
let bad = 0, totIn = 0, totOut = 0
const kb = (n) => (n / 1024).toFixed(0).padStart(8)
for (const name of fs.readdirSync(pdfDir).filter((f) => f.toLowerCase().endsWith('.pdf')).sort()) {
  const src = path.join(pdfDir, name), dst = path.join(outDir, name)
  const t0 = Date.now()
  const p = spawnSync(cli, [dllDir, src, dst], { encoding: 'utf8', maxBuffer: 1 << 26 })
  const tCompress = Date.now() - t0
  let r
  try { r = JSON.parse(p.stdout.trim().split('\n').pop()) } catch { r = { status: 'Crashed', error: `exit ${p.status} ${p.stderr} ${p.stdout}` } }
  let verify = '-', tVerify = 0
  if (r.status === 'Compressed') {
    const t1 = Date.now()
    try {
      const a = await pdfjs.getDocument(docOpts(new Uint8Array(fs.readFileSync(src)))).promise
      const b = await pdfjs.getDocument(docOpts(new Uint8Array(fs.readFileSync(dst)))).promise
      const v = await verifyCompressedPdf(a, b, { canvasFactory, scale: 2 })
      verify = v.ok ? `PASS (${v.pages}p, ${v.images} img)` : `FAIL p${v.page}: ${v.reason}`
      if (!v.ok) bad++
      await a.destroy(); await b.destroy()
    } catch (e) { verify = `ERROR ${e?.stack ?? e}`; bad++ }
    tVerify = Date.now() - t1
  } else if (r.status === 'Failed' || r.status === 'Crashed') bad++
  if (r.status === 'Compressed' && verify.startsWith('PASS') && r.savedPercent >= 5) { totIn += r.originalBytes; totOut += r.resultBytes }
  else { totIn += r.originalBytes ?? 0; totOut += r.originalBytes ?? 0 }
  const small = r.status === 'Compressed' && r.savedPercent < 5 ? ' (<5%: would keep original)' : ''
  rows.push(`${name.slice(0, 44).padEnd(44)} ${kb(r.originalBytes ?? 0)} ${kb(r.resultBytes ?? 0)} ${String(r.savedPercent ?? 0).padStart(6)}% ${String(r.imagesReencoded ?? 0).padStart(4)} ${String(r.duplicatesMerged ?? 0).padStart(4)} ${String(tCompress).padStart(7)} ${String(tVerify).padStart(7)}  ${r.status} ${verify}${small}`)
  if (r.error) console.log(`::group::${name} details\n${r.error}\n::endgroup::`)
  console.log(rows.at(-1))
}
const head = `${'file'.padEnd(44)} ${'KB in'.padStart(8)} ${'KB out'.padStart(8)} ${'saved'.padStart(7)} ${'jb2'.padStart(4)} ${'dup'.padStart(4)} ${'ms cmp'.padStart(7)} ${'ms ver'.padStart(7)}  result`
rows.push(`${'TOTAL (originals kept where <5% or not verified)'.padEnd(44)} ${kb(totIn)} ${kb(totOut)} ${(100 * (totIn - totOut) / (totIn || 1)).toFixed(2).padStart(6)}%`)
const table = [head, ...rows].join('\n')
console.log('\n' + table)
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + table + '\n```\n')
process.exit(bad ? 1 : 0)
