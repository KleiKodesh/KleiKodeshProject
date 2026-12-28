// The edges of a page: every letter on one page and only one, the first line whole, every footnote on its reference's page.
//   node playwright/pageEdgesCheck.mjs [--tree <repository>]        PAGED_VIEW_BROWSER: another browser's path
// Each file once lost or doubled something there (NOTES.md "The edges of a page"). One browser for each file.
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createServer } from 'vite'

const argv = process.argv.slice(2), at = argv.indexOf('--tree')
const tree = path.resolve(at < 0 ? path.join(path.dirname(fileURLToPath(import.meta.url)), '../..') : argv[at + 1])
const devUrl = process.env.FASTDOCVIEW_DEV_URL ?? 'http://127.0.0.1:5188'
/** file: the blocks looked at (all when none is given: a long document's faults are on a few pages) */
import fs from 'node:fs'
const FILES = process.env.REV_DIR ? fs.readdirSync(process.env.REV_DIR).filter(f => f.endsWith('.docx')).sort().map(f => [path.join(process.env.REV_DIR, f), 'made']) : [
  ['word-lists/list-formats-v1-a.docx', 'a list whose paragraphs leave the space between them out: the first line of a page'],
  ['libreoffice/sw/qa/extras/layout/data/abi11870-2.odt', 'a table row in the last line\'s gap over footnotes'],
  ['libreoffice/sw/qa/extras/layout/data/tdf148897.odt', 'a floating picture that does not fit, beside the lines of a paragraph that began its page'],
  ['libreoffice/sw/qa/extras/ww8export/data/tdf132094_transparentPageImage.doc', 'a floating shape that does not fit, a table after it'],
  ['libreoffice/sw/qa/extras/layout/data/tdf138039.odt', 'a page-high floating picture in an empty paragraph'],
  ['libreoffice/sw/qa/core/data/ooxml/pass/fdo78904_fileHang.docx', 'a row cut by the page under repeated header rows'],
  ['apache-poi/parentinvguid.doc', 'headings kept with the next page\'s text'],
  ['paged-real/hon-yosef.doc', 'a raised note mark on a page\'s first line', [545, 600]],
]
/** The letters each page shows, its first line's cut (px) and the footnotes under it. */
const look = ([from, to]) => [...document.querySelectorAll('.paged-page')].filter(page => !page.classList.contains('paged-page-loading') && page.querySelector('.paged-page-body')).map(page => {
  const paper = page.getBoundingClientRect(), element = page.querySelector('.paged-page-body'), body = element.getBoundingClientRect(), top = element.matches('.paged-page-body-open') ? paper.top : body.top
  const seen = [], outside = [], range = document.createRange()
  let cut = 0
  const isWhole = Number(page.dataset.offset) === 0             // (a page that starts inside a paragraph cuts a letter taller than its line: NOTES.md)
  // where the letter itself begins, in a box that is its font's (a raised or accented one has room above it); up to three quarters of a pixel of its soft edge is none
  const pen = document.createElement('canvas').getContext('2d')
  const inkTop = (node, i, box) => { const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(node.parentElement); pen.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`; const size = pen.measureText(node.data[i]); return box.top + size.fontBoundingBoxAscent - size.actualBoundingBoxAscent }
  const isShown = box => { const x = (box.left + box.right) / 2, y = (box.top + box.bottom) / 2; return x > paper.left && x < paper.right && y > top && y < body.bottom }
  for (const block of element.querySelectorAll('.paged-block')) {
    if (block.dataset.block < from || block.dataset.block > to) continue
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    let place = 0
    const rest = block.querySelector(':scope > .paged-cut-rest'), restTop = rest ? rest.getClientRects()[0].top : -Infinity     // (rows cut under repeated header rows: clipped at its top)
    // (what the page adds itself is not counted: a letter has the same place on every page)
    const isAdded = node => node.parentElement.closest('.paged-repeated-header, .paged-mark-line') !== null
    for (let node = walker.nextNode(); node; place += isAdded(node) ? 0 : node.data.length, node = walker.nextNode()) {
      if (isAdded(node) || node.parentElement.closest('style, script, tr[data-header-row]')) continue
      for (let i = 0; i < node.data.length; i++) {
        if (/[\s\p{M}\p{Cf}]/u.test(node.data[i])) continue
        range.setStart(node, i); range.setEnd(node, i + 1)
        const box = range.getBoundingClientRect()
        if (box.width === 0) continue
        if (isShown(box) && (box.top + box.bottom) / 2 > restTop) { seen.push(`${block.dataset.block}:${place + i}`); if (box.top < top && isWhole) cut = Math.max(cut, top - inkTop(node, i, box) - 0.75) } else outside.push(`${block.dataset.block}:${place + i}`)
      }
    }
  }
  const references = [...element.querySelectorAll('.note-reference[data-note-kind="footnote"]')].filter(one => isShown(one.getBoundingClientRect()) && one.closest('.paged-block')?.dataset.block >= from && one.closest('.paged-block')?.dataset.block <= to).map(one => one.textContent)
  return { key: `${page.dataset.block}:${page.dataset.offset}`, seen, outside, cut, references, marks: [...page.querySelectorAll('.paged-note .note-mark')].map(one => one.textContent) }
})

const server = spawn(path.join(tree, 'FastDocView.DevServer/bin/Release/net10.0/FastDocView.DevServer' + (process.platform === 'win32' ? '.exe' : '')), [], { cwd: path.join(tree, 'FastDocView.DevServer'), stdio: 'ignore', env: { ...process.env, ASPNETCORE_URLS: devUrl } })
const vite = await createServer({ configFile: path.join(tree, 'paged-view/demo/vite.config.ts'), logLevel: 'error' })
let failed = 0
try {
  for (let i = 0; i < 150 && !(await fetch(`${devUrl}/api/memory`).then(r => r.ok, () => false)); i++) await new Promise(r => setTimeout(r, 200))
  await vite.listen()
  for (const [file, what, blocks = [0, 1e9]] of FILES) {
    const browser = await chromium.launch({ executablePath: process.env.PAGED_VIEW_BROWSER, args: ['--no-sandbox'] })
    try {
      const page = await browser.newPage({ viewport: { width: 1500, height: 1300 } })
      await page.goto(vite.resolvedUrls.local[0])
      await page.evaluate(name => window.__pagedViewTest.open(name), path.isAbsolute(file) ? file : path.join(tree, 'test-data', file))
      await page.waitForFunction(() => window.__pagedViewTest.state()?.isComplete, null, { timeout: 180000 })
      const starts = await page.evaluate(() => window.__pagedViewTest.pageStarts()), pagesOf = new Map(), dump = process.env.REV_DUMP ? [] : null, all = new Set(), faults = new Set()
      for (const [n, start] of starts.entries()) {
        if (start.block > blocks[1] || (starts[n + 1]?.block ?? 1e9) < blocks[0]) continue
        await page.evaluate(number => window.__pagedViewTest.goToPage(number), n + 1)
        await page.waitForTimeout(80)
        await page.waitForFunction(() => !document.querySelector('.paged-page-loading'), null, { timeout: 30000 })
        for (const drawn of await page.evaluate(look, blocks)) {
          if (dump && !dump.some(d => d.startsWith(drawn.key + ' '))) { const by = {}; for (const l of drawn.seen) { const [b, a] = l.split(':').map(Number); (by[b] ??= [a, a])[1] = Math.max(by[b][1], a); by[b][0] = Math.min(by[b][0], a) }; dump.push(drawn.key + ' ' + Object.entries(by).map(([b, [x, y]]) => `${b}[${x}-${y}]`).join(' ') + ' floats ' + JSON.stringify(await page.evaluate(key => { const pg = [...document.querySelectorAll('.paged-page')].find(p => `${p.dataset.block}:${p.dataset.offset}` === key), b = pg?.querySelector('.paged-page-body'); if (!b) return null; const t = b.getBoundingClientRect(); return [Math.round(t.height), ...[...b.querySelectorAll('[style*="float:"]')].map(f => { const r = f.getBoundingClientRect(); return [f.closest('.paged-block').dataset.block, Math.round(r.top - t.top), Math.round(r.height), Math.round(r.left - t.left)].join('/') })] }, drawn.key))) }
          for (const letter of drawn.seen) pagesOf.set(letter, (pagesOf.get(letter) ?? new Set()).add(drawn.key))
          for (const letter of drawn.outside) all.add(letter)
          if (drawn.cut > 0) faults.add(`page ${drawn.key}: ${drawn.cut.toFixed(1)} px of its first line cut`)
          // (a note no line of which has room goes to the next page whole, as in Word: its carry)
          const next = starts[starts.findIndex(one => `${one.block}:${one.offset}` === drawn.key) + 1], moved = (next?.carry ?? []).filter(one => one.shown === 0).length
          const without = drawn.references.filter(mark => !drawn.marks.includes(mark))
          if (without.length > moved) faults.add(`page ${drawn.key}: no note for ${without}`)
        }
      }
      if (dump) console.log(dump.map(d => '   ' + d).join('\n'))
      const lost = [...all].filter(letter => !pagesOf.has(letter)), twice = [...pagesOf].filter(([, on]) => on.size > 1).map(([letter]) => letter)
      if (pagesOf.size === 0) faults.add('nothing seen')
      if (lost.length) faults.add(`${lost.length} letters on no page: ${lost.slice(0, 4)}`)
      if (twice.length) faults.add(`${twice.length} letters on two pages: ${twice.slice(0, 4)}`)
      console.log(`${faults.size ? 'FAIL' : 'PASS'} ${what} (${file}): ${pagesOf.size} letters${faults.size ? '; ' + [...faults].slice(0, 6).join('; ') : ''}`)
      failed += faults.size ? 1 : 0
    } finally { await browser.close() }
  }
} finally { await vite.close(); server.kill() }
process.exitCode = failed ? 1 : 0
