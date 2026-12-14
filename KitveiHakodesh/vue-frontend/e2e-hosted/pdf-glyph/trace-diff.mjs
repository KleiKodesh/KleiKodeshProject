// Compares two pdf-perf.mjs traces (PDF_PERF_TRACE JSON): busy time per thread, then the functions whose self time
// differs most (B - A), per thread. A and B may each be several files (comma separated rounds): averaged.
// Usage: node trace-diff.mjs A.json[,A2.json...] B.json[,...] [TOP]
import fs from 'node:fs'
const [fa, fb, topArg] = process.argv.slice(2)
const load = (list) => {
  const files = list.split(',')
  const sum = {}
  for (const f of files) for (const [t, self] of Object.entries(JSON.parse(fs.readFileSync(f, 'utf8'))))
    for (const [k, v] of Object.entries(self)) (sum[t] ??= {})[k] = (sum[t][k] ?? 0) + v / files.length
  return sum
}
const A = load(fa), B = load(fb)
const TOP = Number(topArg ?? 25)
const busy = (s) => Object.entries(s ?? {}).filter(([k]) => !k.startsWith('(idle)')).reduce((a, [, v]) => a + v, 0)
for (const t of new Set([...Object.keys(A), ...Object.keys(B)])) {
  const a = A[t] ?? {}, b = B[t] ?? {}
  const ba = busy(a), bb = busy(b)
  if (ba < 20 && bb < 20) continue
  console.log(`RESULT diff thread ${t}: busy ${Math.round(ba)} -> ${Math.round(bb)} ms (${bb - ba >= 0 ? '+' : ''}${Math.round(bb - ba)})`)
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  const d = [...keys].filter((k) => !k.startsWith('(idle)')).map((k) => [k, (b[k] ?? 0) - (a[k] ?? 0), a[k] ?? 0, b[k] ?? 0])
  d.sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]))
  for (const [k, dv, va, vb] of d.slice(0, TOP))
    console.log(`RESULT diff   ${(dv >= 0 ? '+' : '') + dv.toFixed(1)} ms  (${va.toFixed(1)} -> ${vb.toFixed(1)})  ${k}`)
}
