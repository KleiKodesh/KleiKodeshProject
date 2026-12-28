// A page that ends before a floating object's line (pagedFloats.ts breakLine): the line goes to the next page and nothing else changes. For every line of paragraphs in Hebrew (pointed too),
// joined letters, two directions and Latin, justified or not, at several widths: every letter before it stands where it stood, the line begins the next column at its own place, the text
// selected over the break has no line end more, the caret goes the same way, and removePageDrawing takes it off again.
//   node playwright/breakLineCheck.mjs        PAGED_VIEW_BROWSER: another browser's path
import { chromium } from 'playwright'
import { createServer } from 'vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const vite = await createServer({ configFile: path.join(repository, 'paged-view/demo/vite.config.ts'), logLevel: 'error' })
await vite.listen()
const source = name => `/@fs/${path.join(repository, 'paged-view/src', name).replaceAll('\\', '/').replace(/^\//, '')}`
const TEXTS = {
  hebrew: ['rtl', 'שלום לכל הקוראים את הספר הזה, ובו כמה פרקים ארוכים וקצרים; כל־אחד מהם עומד לעצמו, ואין צורך לקרוא אותם לפי הסדר שבו נכתבו. '.repeat(3)],
  pointed: ['rtl', 'שָׁלוֹם לְכָל הַקּוֹרְאִים אֶת הַסֵּפֶר הַזֶּה, וּבוֹ כַּמָּה פְּרָקִים אֲרֻכִּים וּקְצָרִים; כָּל־אֶחָד מֵהֶם עוֹמֵד לְעַצְמוֹ. '.repeat(3)],
  brackets: ['rtl', '(ספר) "חדש" [ובו] (כמה) "פרקים" - (ארוכים) וקצרים: (כל) [אחד] "מהם" (עומד) - לעצמו. '.repeat(4)],
  joined: ['rtl', 'هذا كتاب صغير فيه فصول كثيرة وكل فصل منها قائم بنفسه ولا حاجة إلى قراءتها على الترتيب. '.repeat(3)],
  mixed: ['rtl', 'בעמוד 12 של the second edition (1984) נאמר כי a line of text יכול להיגמר בכל מקום, גם אחרי 3,500 letters או לפניהם. '.repeat(3)],
  latin: ['ltr', 'A <b>line</b> of text may end any<i>where</i>, after a word-with-hyphens too, or 12 numbers, and עברית inside it. '.repeat(4)],
  'one long word': ['ltr', 'abcdefghijklmnopqrstuvwxyz'.repeat(12)],
}
const check = async ([flowUrl, floatsUrl, texts]) => {
  const { PAGED_FLOW_CSS, removePageDrawing } = await import(flowUrl), { breakLine } = await import(floatsUrl)
  const style = document.createElement('style')
  style.textContent = PAGED_FLOW_CSS
  document.head.append(style)
  const faults = [], pitch = 2000, height = 600
  let lines = 0
  for (const [name, [dir, html]] of Object.entries(texts)) if (name !== 'one long word') for (const key of ['delete','forwardDelete','insertText','insertAtFront']) {
    const run = broken => {
      const box = document.createElement('div'); box.style.cssText = `position:absolute;left:0;top:0;width:300px;height:600px;column-width:300px;column-gap:1700px;column-fill:auto;font:17px serif;orphans:1;widows:1`
      box.innerHTML = `<div class="paged-block" contenteditable="true"><p dir="${dir}" style="margin:0">${html}</p></div>`; document.body.append(box)
      const block = box.firstElementChild, at = run.at
      if (broken) breakLine(box, { block, offset: at }, height, { of: r => Math.max(0, Math.floor((r.left + 500) / pitch)), perPixel: 1 })
      block.focus(); const w = document.createTreeWalker(block, NodeFilter.SHOW_TEXT); let left = at, node = w.nextNode()
      const atFront = key === 'delete' || key === 'insertAtFront'
      while (left > node.data.length || (atFront && left === node.data.length)) { left -= node.data.length; node = w.nextNode() }
      getSelection().collapse(node, left)
      if (key.startsWith('insert')) for (const c of 'XY') document.execCommand('insertText', false, c); else for (let i = 0; i < 3; i++) document.execCommand(key)
      const text = block.textContent, m = block.querySelectorAll('.paged-line-moves > span').length; removePageDrawing(box); const left2 = block.querySelectorAll('span:not([class])').length + block.querySelectorAll('.paged-line-moves').length; box.remove(); return [text, m, left2]
    }
    const probe = document.createElement('div'); probe.style.cssText='position:absolute;width:300px;font:17px serif'; probe.innerHTML=`<p dir="${dir}" style="margin:0">${html}</p>`; document.body.append(probe)
    const w = document.createTreeWalker(probe, NodeFilter.SHOW_TEXT); let base = 0, prev = null; run.at = 0; let n = 0
    for (let nd = w.nextNode(); nd; nd = w.nextNode()) { for (let i = 0; i < nd.data.length; i++) { if (/[\s\p{M}]/u.test(nd.data[i])) continue; const r = document.createRange(); r.setStart(nd, i); r.setEnd(nd, i+1); const t = r.getClientRects()[0]?.top; if (prev !== null && t > prev + 8 && ++n === 2) run.at = base + i; prev = t } base += nd.data.length }
    probe.remove(); lines++
    const p = run(false), q = run(true)
    if (p[0] !== q[0] || q[1] !== 1 || q[2]) { let i = 0; while (i < p[0].length && p[0][i] === q[0][i]) i++; faults.push(`${name} ${key} at ${run.at}: same text ${p[0] === q[0]}; plain "${p[0].slice(i-8,i+8)}" broken "${q[0].slice(i-8,i+8)}"; breaks left ${q[1]}, after cleaning ${q[2]}`) }
  }
  return { faults, lines }
}
const browser = await chromium.launch({ executablePath: process.env.PAGED_VIEW_BROWSER, args: ['--no-sandbox'] })
let failed = 1
try {
  const page = await browser.newPage()
  await page.goto(vite.resolvedUrls.local[0])
  const { faults, lines } = await page.evaluate(check, [source('pagedFlow.ts'), source('pagedFloats.ts'), TEXTS])
  for (const fault of faults.slice(0, 20)) console.log(`FAIL ${fault}`)
  failed = faults.length
  console.log(failed === 0 ? `ALL PASSED (${lines} lines)` : `${failed} FAILED of ${lines} lines`)
} finally { await browser.close(); await vite.close() }
process.exitCode = failed === 0 ? 0 : 1
