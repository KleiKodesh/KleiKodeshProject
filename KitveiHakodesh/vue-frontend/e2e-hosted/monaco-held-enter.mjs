/**
 * Monaco beside `--held-enter`: Enter held at the top of 50,000 lines, the same meter (held-enter-meter.mjs); its numbers go into the results file.
 * With `typed`: TYPED_TEXT typed at the end of the first of 400 lines instead, beside a header typed in (header-footer-scenario.mjs).
 *   node e2e-hosted/monaco-held-enter.mjs <monaco-editor folder> <results.json> [typed]
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { chromium } from 'playwright'
import { holdEnter, installHeldMeter, typeKeys, TYPED_TEXT } from './held-enter-meter.mjs'

const vs = path.join(process.argv[2], 'min', 'vs')
const server = http.createServer((request, response) => {
  const url = decodeURIComponent(request.url.split('?')[0])
  if (url === '/') {
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end(`<!doctype html><html><body style="margin:0"><div id="e" style="width:1200px;height:700px"></div>
<script src="/vs/loader.js"></script><script>require.config({ paths: { vs: '/vs' } }); require(['vs/editor/editor.main'], () => { window.monacoReady = true })</script></body></html>`)
    return
  }
  const file = path.join(vs, url.replace(/^\/vs\//, ''))
  if (!file.startsWith(vs) || !fs.existsSync(file)) { response.writeHead(404); response.end(); return }
  response.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'application/octet-stream' })
  fs.createReadStream(file).pipe(response)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge', headless: false } : {})
const rounds = [], isTyped = process.argv[4] === 'typed'
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 700 } })
  await page.addInitScript(installHeldMeter)
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.waitForFunction(() => window.monacoReady, null, { timeout: 120_000 })
  await page.evaluate((value) => {
    const editor = window.editor = monaco.editor.create(document.getElementById('e'), { value, language: 'plaintext', minimap: { enabled: false } })
    editor.setPosition({ lineNumber: 1, column: editor.getModel().getLineMaxColumn(1) })
    editor.focus()
    window.__heldMeter.caret = () => editor.getPosition().lineNumber - 1
  }, Array.from({ length: isTyped ? 400 : 50_000 }, (_, i) => `סעיף ברשימה, שורה ${i} של טקסט רגיל לבדיקה`).join('\n'))
  await page.waitForTimeout(1000)
  for (let round = 1; round <= 3; round++) {
    await page.evaluate((isText) => {
      const lineNow = () => window.editor.getPosition().lineNumber
      const letters = () => [...document.querySelectorAll('.view-line')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0].textContent.length      // (as drawn)
      const now = isText ? letters : lineNow, at = now()
      window.__heldMeter.caret = () => now() - at
    }, isTyped)
    const { released: _, ...numbers } = await (isTyped ? typeKeys(page, TYPED_TEXT) : holdEnter(page))
    rounds.push(numbers)
    console.log(`MONACO RESULT ${isTyped ? 'typed' : 'heldEnter'} round ${round} ${JSON.stringify(numbers)}`)
    await page.waitForTimeout(500)
  }
  fs.writeFileSync(process.argv[3], JSON.stringify(rounds))
} finally {
  await browser.close()
  server.close()
}
process.exit(rounds.length === 3 && rounds.every((one) => one.shown === one.keys) ? 0 : 1)
