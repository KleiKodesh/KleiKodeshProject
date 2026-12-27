// The app's built page (vite preview, test hooks on) in the OLDEST browser version the app supports: Chromium of the
// same version as the minimum WebView2 (WebView2Requirement.cs, Build/installer-rs prereqs.rs). Run before each
// release (.github/workflows/release.yml, job oldest-webview2), so a newer browser feature cannot slip in unseen.
// Checks: the page starts, a PDF draws (page, text layer, the organizer's and compress openers), and an HTML tab and a
// website tab sit exactly over their place (CSS anchors). Not covered: books (the runner has no library) and the
// Windows host itself.
// Usage: node oldest-webview2.mjs BASE_URL CHROME_EXE PDF_FILE
import fs from 'node:fs'
import { chromium } from 'playwright'

const [base, executablePath, pdfFile] = process.argv.slice(2)
const failures = []
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what) }

const browser = await chromium.launch({ executablePath })
console.log(`RESULT browser version: ${browser.version()}`)
const number = (file, pattern) => pattern.exec(fs.readFileSync(new URL(file, import.meta.url), 'utf8'))?.[1]
const minimum = number('../../CSharpBackend/KitveiHakodeshLib/WebView2Requirement.cs', /MinimumMajor = (\d+)/)
const installerMinimum = number('../../../Build/installer-rs/src/install/prereqs.rs', /WEBVIEW2_MINIMUM: u32 = (\d+)/)
check(!!minimum && browser.version().split('.')[0] === minimum, `the browser is the oldest version the app accepts (${minimum})`)
check(installerMinimum === minimum, `the installer asks for the same version (${installerMinimum})`)
const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } })
// A missing browser feature shows up as one of these, in the page or in the PDF worker.
const MISSING = /is not a function|is not defined|is not a constructor|is not iterable|SyntaxError/
const missing = []
const page = await context.newPage()
page.on('console', (m) => { if (m.type() === 'error' && MISSING.test(m.text())) missing.push(m.text().slice(0, 300)) })
page.on('pageerror', (e) => { if (MISSING.test(`${e.name}: ${e.message}`)) missing.push(`${e.name}: ${e.message}`.slice(0, 300)) })

// Test files come from here, and no request leaves the machine.
const plainPage = '<!doctype html><title>test</title><body>test page</body>'
await context.route((url) => url.origin !== new URL(base).origin, (r) => r.fulfill({ contentType: 'text/html', body: plainPage }))
await context.route('**/__oldest/test.pdf', (r) => r.fulfill({ contentType: 'application/pdf', body: fs.readFileSync(pdfFile) }))
await context.route('**/__oldest/page.html', (r) => r.fulfill({ contentType: 'text/html', body: plainPage }))

await page.goto(base)
const started = await page.waitForFunction(() => !!window.__khTest, null, { timeout: 30_000 }).then(() => true, () => false)
check(started, 'the page starts')

if (started) {
  await page.addStyleTag({ content: '.wizard-root { display: none !important; }' })
  const open = (tab, patch) => page.evaluate(({ tab, patch }) => {
    const { tabStore } = window.__khTest
    tabStore.updateTab(tabStore.openTab(tab).id, patch)
  }, { tab, patch })

  await open({ route: '/pdf-view', title: 'test.pdf' }, { localFileName: 'test.pdf', localFileVirtualUrl: `${base}/__oldest/test.pdf` })
  const drawn = await page.locator('.page[data-page-number="1"][data-loaded="true"] canvas').first().waitFor({ timeout: 30_000 }).then(() => true, () => false)
  check(drawn, 'PDF: page 1 is drawn')
  const text = await page.locator('.page[data-page-number="1"] .textLayer span').first().waitFor({ state: 'attached', timeout: 10_000 }).then(() => true, () => false)
  check(text, 'PDF: the text layer is there')
  for (const via of ['organizer', 'compress']) {
    const result = await page.evaluate(({ via, url }) => Promise.race([
      window.__khTest.renderPdfVia(via, url, 0, 1).then((r) => `${r.pages} pages`, (e) => `error: ${e.message}`),
      new Promise((done) => setTimeout(() => done('error: no answer in 20 s'), 20_000)),
    ]), { via, url: `${base}/__oldest/test.pdf` })
    check(!result.startsWith('error'), `PDF: opened by the ${via} (${result})`)
  }

  // The iframe is drawn in a layer of its own and must cover its placeholder.
  const covers = (frame, place) => page.waitForFunction(([frame, place]) => {
    const f = document.querySelector(frame)?.getBoundingClientRect()
    const p = document.querySelector(place)?.getBoundingClientRect()
    return !!f && !!p && p.width > 200 && p.height > 200 && ['x', 'y', 'width', 'height'].every((k) => Math.abs(f[k] - p[k]) <= 1)
  }, [frame, place], { timeout: 15_000 }).then(() => true, () => false)
  await open({ route: '/html-view', title: 'page.html' }, { localFileName: 'page.html', localFileVirtualUrl: `${base}/__oldest/page.html` })
  check(await covers('iframe.html-frame', '.html-frame-anchor'), 'HTML tab: the page covers its place')
  await open({ route: '/web-view', title: 'site' }, { webUrl: 'https://hebrewbooks.org/' })
  check(await covers('iframe[data-tab-id]', '.web-view-anchor'), 'website tab: the site covers its place')
}

check(missing.length === 0, 'no error about a missing browser feature')
for (const m of [...new Set(missing)].slice(0, 20)) console.log(`     ${m}`)
await browser.close()
console.log(failures.length ? `RESULT ${failures.length} failed` : 'RESULT all passed')
process.exit(failures.length ? 1 : 0)
