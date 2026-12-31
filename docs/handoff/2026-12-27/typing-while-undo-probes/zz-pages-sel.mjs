import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'
export async function runPagesSel({ page, check, waitFor, root }) {
  const file = path.join(root, 'zz.docx'), head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${Array.from({ length: 60 }, (_, i) => `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>שורה ${i}</w:t></w:r></w:p>`).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`,
  })
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const idle = () => waitFor('idle', async () => { const now = await state(); return now?.editorIdle !== false }, 30_000)
  const frame = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  const sel = () => page.evaluate(() => { const s = getSelection(); return `${s.anchorNode?.data ?? s.anchorNode?.nodeName}@${s.anchorOffset}..${s.focusNode?.data ?? s.focusNode?.nodeName}@${s.focusOffset}` })
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, file)
  await waitFor('the index', async () => (await state())?.isIndexComplete, 90_000)
  await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
  await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
  for (const pages of [true, false]) await check(`sel ${pages ? 'pages' : 'flow'}`, async () => {
    await page.evaluate((p) => window.__fastDocViewTest.setPagesView(p), pages)
    await page.waitForTimeout(1500)
    const counts = {}
    await page.evaluate(() => {
      window.__t = []
      const at = (n, o) => `${n?.data ?? n?.nodeName}@${o}`, add = (t) => window.__t.push(`${performance.now().toFixed(1)} ${t}`)
      for (const name of ['collapse', 'setBaseAndExtent', 'addRange', 'extend', 'removeAllRanges', 'modify']) { const was = Selection.prototype[name]; Selection.prototype[name] = function (...a) { const r = was.apply(this, a); add(`${name}(${a.map((x) => x?.nodeName ? at(x, '') : typeof x === 'object' ? 'range' : x).join(',')}) => ${at(this.anchorNode, this.anchorOffset)}..${at(this.focusNode, this.focusOffset)}  ${new Error().stack.split('\n').slice(2, 9).map((l) => l.trim().replace(/^at /, '').replace(/\(?http.*\//, '(')).join(' < ')}`); return r } }
      document.addEventListener('selectionchange', () => { const s = getSelection(); add(`selectionchange ${at(s.anchorNode, s.anchorOffset)}..${at(s.focusNode, s.focusOffset)}`) }, true)
      addEventListener('keydown', (e) => add(`KEY ${e.key}`), true)
      addEventListener('keydown', (e) => setTimeout(() => { const s = getSelection(); add(`after ${e.key} ${at(s.anchorNode, s.anchorOffset)}..${at(s.focusNode, s.focusOffset)}`) }, 0))
      new MutationObserver((all) => { for (const m of all) for (const n of m.removedNodes) if (n.textContent?.includes('שורה 21')) add(`removed ${n.nodeName}.${n.className ?? ''} from ${m.target.nodeName}.${m.target.className}`) }).observe(document.body, { childList: true, subtree: true })
    })
    for (const key of ['Control+e', 'Control+b', 'Control+Shift+m', 'Control+Shift+Period']) for (let i = 0; i < 25; i++) {
      const box = await page.evaluate(() => { const row = [...document.querySelectorAll('[data-index="21"], .paged-page:not([data-retiring]) .paged-block[data-block="21"]')].find((one) => one.offsetParent !== null); row.scrollIntoView({ block: 'center' }); const range = document.createRange(); range.selectNodeContents(row); const b = range.getBoundingClientRect(); return { x: b.left + 5, y: b.top + b.height / 2 } })
      await page.mouse.click(box.x, box.y)
      await page.keyboard.press('Home'); await frame()
      await page.keyboard.press('ArrowLeft'); await frame()
      const trail = []
      await page.evaluate(() => { window.__t = [] })
      for (let j = 0; j < 3; j++) { await page.keyboard.press('Shift+ArrowLeft'); await frame() }
      trail.push(await sel())
      await page.keyboard.press(key)
      if (!process.env.AT_ONCE) await idle()
      trail.push(await sel())
      if (process.env.AT_ONCE) { await page.keyboard.press('ArrowLeft'); await frame(); await idle(); trail.push(await sel()); await page.keyboard.press('Control+z'); await idle(); await frame(); const bad = !trail[2].endsWith('@4..שורה 21@4') && !trail[2].endsWith('ורה@3..ורה@3'); if (bad && !counts.shown) { counts.shown = 1; console.log('BAD\n' + (await page.evaluate(() => window.__t)).join('\n')) } const k = `${key}: ${trail.join('  ->  ')}`; counts[k] = (counts[k] ?? 0) + 1; continue }
      if (!trail[1].endsWith('@4') && !counts.shown) { counts.shown = 1; console.log('BAD\n' + (await page.evaluate(() => window.__t)).join('\n')) } else if (i === 1) console.log('GOOD?' + trail[1] + '\n' + (await page.evaluate(() => window.__t)).join('\n'))
      await page.keyboard.press('ArrowLeft'); await frame(); trail.push(await sel())
      await idle(); await page.keyboard.press('Control+z'); await idle(); await frame(); trail.push(await sel())
      const k = `${key}: ${trail.join('  ->  ')}`; counts[k] = (counts[k] ?? 0) + 1
    }
    console.log(Object.entries(counts).map(([k, n]) => `${n} x ${k}`).join('\n'))
  }, 200_000)
}
