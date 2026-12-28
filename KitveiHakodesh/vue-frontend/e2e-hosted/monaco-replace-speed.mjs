/**
 * Monaco's side of the Replace All speed test (notebook-live.yml, scenario replace-speed): the same sample's paragraphs as lines in
 * Monaco (monaco-editor from npm, in Playwright's Chromium on the same runner), the same cases (replace-speed-cases.mjs) replaced with
 * Replace All (its find widget's action, the _largeReplaceAll path past 1,000 matches), then undo and redo - each timed from the
 * command to the frame that shows the changed text, with the longest frame. Prints MONACO RESULT lines.
 *   node e2e-hosted/monaco-replace-speed.mjs <file.docx> <monaco-editor folder> [cases]
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import zlib from 'node:zlib'
import { chromium } from 'playwright'
import { replaceCases } from './replace-speed-cases.mjs'

const [docx, monacoDir, caseNames = 'plain'] = process.argv.slice(2)
const cases = replaceCases(caseNames)

/** word/document.xml of the docx (its zip entry inflated), then each paragraph's text runs joined: one line per paragraph. */
function paragraphsOf(file) {
  const zip = fs.readFileSync(file)
  let end = zip.length - 22
  while (zip.readUInt32LE(end) !== 0x06054b50) end--
  let at = zip.readUInt32LE(end + 16)
  for (let i = 0, n = zip.readUInt16LE(end + 10); i < n; i++) {
    const nameLength = zip.readUInt16LE(at + 28), extra = zip.readUInt16LE(at + 30), comment = zip.readUInt16LE(at + 32)
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength)
    if (name === 'word/document.xml') {
      const local = zip.readUInt32LE(at + 42), size = zip.readUInt32LE(at + 20), method = zip.readUInt16LE(at + 10)
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
      const data = zip.subarray(start, start + size)
      const xml = (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8')
      return [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((p) => [...p[0].matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((t) => t[1]).join(''))
        .map((line) => line.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'))
    }
    at += 46 + nameLength + extra + comment
  }
  throw new Error('no word/document.xml')
}

const lines = paragraphsOf(docx)
const text = lines.join('\n')
console.log(`MONACO text: ${lines.length} lines`)

const vs = path.join(monacoDir, 'min', 'vs')
const server = http.createServer((request, response) => {
  const url = decodeURIComponent(request.url.split('?')[0])
  if (url === '/') {
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end(`<!doctype html><html><body style="margin:0"><div id="e" style="width:1200px;height:800px"></div>
<script src="/vs/loader.js"></script><script>require.config({ paths: { vs: '/vs' } }); require(['vs/editor/editor.main'], () => { window.monacoReady = true })</script></body></html>`)
    return
  }
  const file = path.join(vs, url.replace(/^\/vs\//, ''))
  if (!file.startsWith(vs) || !fs.existsSync(file)) { response.writeHead(404); response.end(); return }
  const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'application/octet-stream'
  response.writeHead(200, { 'content-type': type })
  fs.createReadStream(file).pipe(response)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.waitForFunction(() => window.monacoReady, null, { timeout: 120_000 })
  await page.evaluate((value) => {
    window.editor = monaco.editor.create(document.getElementById('e'), { value, automaticLayout: false, minimap: { enabled: false } })
  }, text)
  /** `run` (in the page) timed from its call to the first frame drawn after it, then frames watched for 1.5 s for the longest. */
  const timed = (name, run) => page.evaluate(async ([name, run]) => {
    const t0 = performance.now()
    let longest = 0, last = t0
    const shown = await new Promise((resolve) => {
      // eslint-disable-next-line no-new-func
      new Function('editor', run)(window.editor)
      requestAnimationFrame(() => setTimeout(() => resolve(performance.now() - t0)))
    })
    await new Promise((resolve) => {
      const look = () => {
        const now = performance.now()
        longest = Math.max(longest, now - last)
        last = now
        if (now - t0 < shown + 1500) requestAnimationFrame(look); else resolve()
      }
      requestAnimationFrame(look)
    })
    return { name, shown: Math.round(shown), longestFrame: Math.round(longest), matches: window.editor.getContribution('editor.contrib.findController').getState().matchesCount }
  }, [name, run])
  for (const { name, find, replace, isRegex = false, preserveCase = false } of cases) {
    await page.evaluate(([searchString, replaceString, isRegex, preserveCase]) => {
      const find = window.editor.getContribution('editor.contrib.findController')
      find.start({ forceRevealReplace: true, seedSearchStringFromSelection: 'never', shouldFocus: 0, shouldAnimate: false, updateSearchScope: false, loop: true })
      find.getState().change({ searchString, replaceString, isRegex, preserveCase, isReplaceRevealed: true }, false)
    }, [find, replace, isRegex, preserveCase])
    await page.waitForTimeout(2000)
    for (let round = 1; round <= 3; round++) {
      const all = await timed('replaceAll', "editor.getContribution('editor.contrib.findController').replaceAll()")
      await page.waitForTimeout(1000)
      const undo = await timed('undo', "editor.trigger('rig', 'undo', null)")
      await page.waitForTimeout(1000)
      const redo = await timed('redo', "editor.trigger('rig', 'redo', null)")
      await page.waitForTimeout(1000)
      await timed('undo', "editor.trigger('rig', 'undo', null)")
      await page.waitForTimeout(1000)
      console.log(`MONACO RESULT ${name}.replaceAll.${round} ${JSON.stringify(all)}`)
      console.log(`MONACO RESULT ${name}.undo.${round} ${JSON.stringify(undo)}`)
      console.log(`MONACO RESULT ${name}.redo.${round} ${JSON.stringify(redo)}`)
    }
  }
} finally {
  await browser.close()
  server.close()
}
