import { chromium } from 'playwright'
import { createServer } from 'vite'
import fs from 'node:fs'
const [file, pattern, out, seconds = '300'] = process.argv.slice(2), want = new RegExp(pattern)
const vite = await createServer({ configFile: 'demo/vite.config.ts', logLevel: 'error', server: { hmr: false } }); await vite.listen()
const b = await chromium.launch({ executablePath: process.env.PAGED_VIEW_BROWSER, args: ['--no-sandbox'] }), url = vite.resolvedUrls.local[0] + 'blocks.html'
let page
const open = async () => { await page?.close().catch(() => {}); page = await b.newPage({ viewport: { width: 1000, height: 700 } }); await page.goto(url); await page.waitForFunction(() => window.__randomPages) }
await open()
let runs = 0
const problems = async doc => { runs++; let t; const r = await Promise.race([page.evaluate(d => window.__randomPages.checkDocument('tables', 1, d), doc), new Promise(f => { t = setTimeout(() => f(null), 25000) })]).catch(e => ({ problems: [String(e)] })); clearTimeout(t); if (!r) { await open(); return [] } if (r.problems.length) await open(); return r.problems }
const doc = JSON.parse(fs.readFileSync(file)), first = await problems(doc); console.log('start', first.slice(0, 3))
const until = Date.now() + 1000 * seconds
let html = doc.blocks.map(x => x.html)
const fails = async list => (await problems({ ...doc, blocks: list.map(h => ({ html: h })) })).some(p => want.test(p))
if (!(await fails(html))) { console.log('no such problem', first); process.exit(1) }
for (let i = html.length - 1; i >= 0 && html.length > 1; i--) { const l = html.filter((_, k) => k !== i); if (await fails(l)) html = l }
for (let round = 0, changed = true; changed && Date.now() < until; round++) { changed = false
  for (let k = 0; k < html.length; k++) for (const kind of ['tr', 'table', 'p', 'td>div', 'span', 'attr', 'words']) {
    let n = await page.evaluate(([h, kind]) => { const t = document.createElement('template'); t.innerHTML = h; return kind === 'attr' ? [...t.content.querySelectorAll('*')].reduce((s, e) => s + e.attributes.length, 0) : kind === 'words' ? t.content.querySelectorAll('p').length : t.content.querySelectorAll(kind).length }, [html[k], kind])
    for (let size = kind === 'words' || kind === 'attr' ? 1 : Math.max(1, n >> 1); size >= 1; size >>= 1) for (let at = n - size; at >= 0 && Date.now() < until; at -= size) {
      const less = await page.evaluate(([h, kind, at, size]) => { const t = document.createElement('template'); t.innerHTML = h
        if (kind === 'attr') { let i = 0; for (const e of t.content.querySelectorAll('*')) for (const a of [...e.attributes]) if (i++ === at) e.removeAttribute(a.name); return t.innerHTML }
        if (kind === 'words') { const p = t.content.querySelectorAll('p')[at]; if (!p || !p.textContent.includes(' ')) return h; p.textContent = p.textContent.trim().split(' ')[0]; return t.innerHTML }
        const list = [...t.content.querySelectorAll(kind)].slice(at, at + size); for (const e of list) if (kind === 'tr' && e.parentElement?.children.length === 1) e.closest('table').remove(); else e.remove(); return t.innerHTML }, [html[k], kind, at, size])
      if (less === html[k] || !less) continue
      const l = html.map((x, i) => i === k ? less : x); if (await fails(l)) { html = l; changed = true }
    } } }
const end = { ...doc, blocks: html.map(h => ({ html: h })) }; fs.writeFileSync(out, JSON.stringify(end)); console.log(runs, 'runs', html.join('').length); console.log(html.join('\n')); console.log((await problems(end)).slice(0, 4)); process.exit(0)
