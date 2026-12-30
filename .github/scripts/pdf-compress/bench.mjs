// CI benchmark for lossless PDF compression: compress every PDF in <pdfDir> with the CLI,
// which also checks each result with PDFium as the app does (PdfCompressVerifier),
// print a table. Exit 1 if any verification failed or the CLI crashed.
// node bench.mjs <pdfDir> <cliExe> <dllDir> <outDir>
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const [pdfDir, cli, dllDir, outDir] = process.argv.slice(2)

fs.mkdirSync(outDir, { recursive: true })
const rows = []
let bad = 0, totIn = 0, totOut = 0
const kb = (n) => (n / 1024).toFixed(0).padStart(8)
for (const name of fs.readdirSync(pdfDir).filter((f) => f.toLowerCase().endsWith('.pdf')).sort()) {
  const src = path.join(pdfDir, name), dst = path.join(outDir, name)
  const p = spawnSync(cli, [dllDir, src, dst], { encoding: 'utf8', maxBuffer: 1 << 26 })
  let r
  try { r = JSON.parse(p.stdout.trim().split('\n').pop()) } catch { r = { status: 'Crashed', error: `exit ${p.status} ${p.stderr} ${p.stdout}` } }
  const tCompress = r.elapsedMs ?? 0
  let verify = '-'
  const tVerify = r.checkMs ?? 0
  if (r.status === 'Compressed') {
    verify = r.difference ? `FAIL ${r.difference}` : 'PASS'
    if (r.difference) bad++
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
