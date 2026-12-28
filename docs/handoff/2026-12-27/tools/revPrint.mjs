import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { createServer } from 'vite'
import fs from 'node:fs'; import path from 'node:path'
const tree = '/home/user/work/rev-golden', url = process.env.FASTDOCVIEW_DEV_URL
const server = spawn(tree + '/FastDocView.DevServer/bin/Release/net10.0/FastDocView.DevServer', [], { cwd: tree + '/FastDocView.DevServer', stdio: 'ignore', env: { ...process.env, ASPNETCORE_URLS: url } })
const vite = await createServer({ configFile: tree + '/paged-view/demo/vite.config.ts', logLevel: 'error' })
try {
  for (let i = 0; i < 150 && !(await fetch(url + '/api/memory').then(r => r.ok, () => false)); i++) await new Promise(r => setTimeout(r, 200))
  await vite.listen()
  const browser = await chromium.launch({ executablePath: process.env.PAGED_VIEW_BROWSER, args: ['--no-sandbox'] })
  for (const dir of process.env.REV_DIRS.split(',')) { const sum = { hidden: [0, 0, 0], shown: [0, 0, 0] }, names = []
    for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.docx')).sort().slice(0, Number(process.env.REV_MAX ?? 48))) {
      const page = await browser.newPage({ viewport: { width: 1500, height: 1300 } })
      await page.goto(vite.resolvedUrls.local[0]); await page.evaluate(f => window.__pagedViewTest.open(f), path.join(dir, file))
      await page.waitForFunction(() => window.__pagedViewTest.state()?.isComplete, null, { timeout: 180000 })
      for (const mode of ['hidden', 'shown']) {
        const r = await page.evaluate(async mode => {
          const view = window.__pagedViewTest.theView(), total = view.pageInfo().total, root = document.createElement('div')
          root.style.cssText = 'position:absolute;left:0;top:0;z-index:99;background:#fff;display:' + (mode === 'hidden' ? 'none' : 'block'); document.body.append(root)
          for (let p = 1; p <= total; p++) { const sheet = document.createElement('div'); sheet.style.cssText = 'width:794px;overflow:hidden;position:relative'; root.append(sheet); await view.drawThumbnail(p, sheet, 794) }
          root.style.display = 'block'
          const on = new Map(), all = new Set(), range = document.createRange()
          let movers = 0
          for (const [n, sheet] of [...root.children].entries()) { const body = sheet.querySelector('.paged-page-body'); if (!body) continue
            const b = body.getBoundingClientRect(); movers += body.querySelectorAll('.paged-line-moves').length
            for (const block of body.querySelectorAll('.paged-block')) { const w = document.createTreeWalker(block, NodeFilter.SHOW_TEXT); let at = 0
              const rest = block.querySelector(':scope > .paged-cut-rest'), restTop = rest ? rest.getClientRects()[0].top : -1e9
              for (let node = w.nextNode(); node; node = w.nextNode()) { if (node.parentElement.closest('style,script,.paged-repeated-header,.paged-mark-line')) continue
                for (let i = 0; i < node.data.length; i++) { if (/[\s\p{M}\p{Cf}]/u.test(node.data[i]) || node.parentElement.closest('tr[data-header-row]')) continue
                  range.setStart(node, i); range.setEnd(node, i + 1); const x = range.getBoundingClientRect(), y = (x.top + x.bottom) / 2, key = block.dataset.block + ':' + (at + i); if (!x.width) continue
                  all.add(key); if (y > Math.max(restTop, b.top) && y < b.bottom && (x.left + x.right) / 2 > b.left - 60 && (x.left + x.right) / 2 < b.right + 60) on.set(key, (on.get(key) ?? 0) + 1) }
                at += node.data.length } } }
          root.remove(); return { twice: [...on].filter(([, c]) => c > 1).length, lost: [...all].filter(k => !on.has(k)).length, movers }
        }, mode)
        const s = sum[mode]; s[3] = (s[3] ?? 0) + r.movers; if (process.env.REV_ALL) names.push(file + ' ' + mode + ' ' + JSON.stringify(r)); s[0] += r.twice > 0 || r.lost > 0 ? 1 : 0; s[1] += r.twice; s[2] += r.lost
        if ((r.twice || r.lost) && names.length < 16) names.push(`${file} ${mode}: twice ${r.twice} lost ${r.lost} breaks ${r.movers}`)
      }
      await page.close()
    }
    console.log(dir.split('/').pop(), '[documents wrong, letters twice, letters lost]', JSON.stringify(sum)); for (const n of names) console.log('   ', n) }
  await browser.close()
} finally { await vite.close(); server.kill() }
