// node verify-one.mjs <orig.pdf> <compressed.pdf> <pdfjsDir> <repoRoot>  -> prints one JSON line
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
const [a, b, pdfjsDir, repo] = process.argv.slice(2)
process.on('unhandledRejection', (e) => { console.log(JSON.stringify({ ok: false, reason: 'unhandled: ' + (e?.stack ?? e) })); process.exit(3) })
console.error('verify: loading pdf.js')
const pdfjs = await import(pathToFileURL(path.join(pdfjsDir, 'legacy/build/pdf.mjs')).href)
const { verifyCompressedPdf } = await import(pathToFileURL(path.join(repo, 'KitveiHakodesh/vue-frontend/src/features/pdf-reader/compress/pdfCompressVerify.ts')).href)
// The canvas copy pdf.js itself loads (else its Path2D is foreign to our contexts).
const { createCanvas } = createRequire(path.join(pdfjsDir, 'legacy/build/pdf.mjs'))('@napi-rs/canvas')
const canvasFactory = { create: (w, h) => { const c = createCanvas(w, h); return { canvas: c, context: c.getContext('2d') } } }
const u = (sub) => path.join(pdfjsDir, sub).replaceAll('\\', '/') + '/'
const opts = (file) => ({
  data: new Uint8Array(fs.readFileSync(file)), wasmUrl: u('wasm'), cMapUrl: u('cmaps'), cMapPacked: true,
  standardFontDataUrl: u('standard_fonts'), iccUrl: u('iccs'), isEvalSupported: false, verbosity: 0,
})
try {
  const da = await pdfjs.getDocument(opts(a)).promise
  const db = await pdfjs.getDocument(opts(b)).promise
  const v = await verifyCompressedPdf(da, db, { canvasFactory, scale: 2, onPage: (n, t) => console.error(`verify: page ${n}/${t}`) })
  console.log(JSON.stringify(v))
} catch (e) {
  console.log(JSON.stringify({ ok: false, reason: 'error: ' + (e?.stack ?? e) }))
}
