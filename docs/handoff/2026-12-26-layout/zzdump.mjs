import { chromium } from 'playwright'
import { createServer } from 'vite'
import fs from 'node:fs'
const [file, passes = '1', word = 'zzz'] = process.argv.slice(2)
const vite = await createServer({ configFile: 'demo/vite.config.ts', logLevel: 'error', server: { hmr: false } }); await vite.listen()
const b = await chromium.launch({ executablePath: process.env.PAGED_VIEW_BROWSER, args: ['--no-sandbox'] }), page = await b.newPage({ viewport: { width: 1000, height: 700 } })
await page.goto(vite.resolvedUrls.local[0] + 'blocks.html'); await page.waitForFunction(() => window.__randomPages)
const out = await page.evaluate(async ([doc, passes, word]) => { const view = window.__randomPages.show(doc, passes); for (let i = 0; i < 400 && !view.state().isComplete; i++) await new Promise(r => setTimeout(r, 20)); await new Promise(r => setTimeout(r, 600))
  const lines = [], starts = view.layout.regions.flatMap(({ run }) => run ? Array.from({ length: run.pages.length }, (_, i) => JSON.stringify(run.pages.startAt(i))) : [])
  for (const p of [...document.querySelectorAll('.paged-page')]) { const body = p.querySelector('.paged-page-body'); if (!body) continue; const box = body.getBoundingClientRect(), words = [], r = document.createRange(), rest = body.querySelector('.paged-cut-rest'), top = rest ? [...rest.getClientRects()][0].top : box.top
    const w = document.createTreeWalker(body, 4); for (let t; t = w.nextNode();) for (const m of t.data.matchAll(/w\d+/g)) { r.setStart(t, m.index); r.setEnd(t, m.index + m[0].length); const q = r.getClientRects()[0]; if (q && q.height && q.left < box.right + 100 && q.bottom > top + 1 && q.top < box.bottom - 1) words.push(m[0] + '@' + Math.round(q.top - box.top)) }
    lines.push(`page ${p.dataset.page ?? ''} ${p.dataset.block}:${p.dataset.offset} words ${words.length > 14 ? words.slice(0, 6).join(' ') + ' ... ' + words.slice(-7).join(' ') : words.join(' ')}`)
    for (const tr of body.querySelectorAll('tr')) { const c = tr.getClientRects()[0]; const depth = (() => { let d = 0; for (let e = tr.parentElement; e; e = e.parentElement) if (e.tagName === 'TR') d++; return d })(); if (depth < 3) lines.push('   ' + ' '.repeat(depth * 2) + 'tr ' + (tr.className || '-') + ' ' + [...tr.getClientRects()].map(c => `${Math.round(c.left - box.left)},${Math.round(c.top - box.top)}+${Math.round(c.height)}`).join(' ') + ' cells ' + [...tr.cells].map(d => `[${d.className}${d.rowSpan > 1 ? ' rs' + d.rowSpan : ''}${d.style.getPropertyValue('--paged-cut-up') ? ' up' + Math.round(parseFloat(d.style.getPropertyValue('--paged-cut-up'))) : ''} ${Math.round(d.getBoundingClientRect().top - box.top)}+${Math.round(d.getBoundingClientRect().height)} ${(d.textContent.match(/w\d+/g) ?? []).filter((_, i, a) => i === 0 || i === a.length - 1).join('-')}]`).join('')) } }
  return [...starts.slice(0, 12), ...lines] }, [JSON.parse(fs.readFileSync(file)), Number(passes), word])
console.log(out.join('\n')); await b.close(); await vite.close(); process.exit(0)
