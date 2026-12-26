#!/usr/bin/env node
/**
 * Hosted end-to-end rig: drives the REAL desktop host (KitveiHakodeshDesktopApp, WebView2) through
 * the real relay -> service -> Core path with Playwright over CDP. See README.md beside this file.
 *
 *   node e2e-hosted/run-hosted-rig.mjs [--aot] [--host-dir <folder>] [--keep] [--doc <file.docx>] [--pictures <file.docx>]
 *   node e2e-hosted/run-hosted-rig.mjs --api [--pdf-only] [--pdf <file.pdf>] [--big-pdf <file.pdf>]   PDF opening + the simple-API ops (api-scenario.mjs)
 *
 *   --aot: publish and test the native AOT service (what the app ships) instead of the JIT build.
 *
 * Isolation (never touches the user's app, service, data or port 5173):
 *   - everything lives in a fresh temp folder (host build, frontend build, service shadow copy,
 *     WebView2 user data, host profile files) that is deleted at the end;
 *   - the host runs in test mode (KH_TEST_CDP_PORT, KH_TEST_PROFILE_DIR - see
 *     KitveiHakodeshLib/HostTestMode.cs): no single-instance handoff, DevTools on a free port;
 *   - the service is OUR console copy on a private pipe (KHS_PIPE_NAME=KitveiHakodesh.rig-<pid>),
 *     which the launcher never elevates or replaces and the installed service leaves alone;
 *   - only the pids this script started are killed (with their child trees).
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { makeFixtures } from './torat-emet-fixtures.mjs'
import { runToratEmetChecks, toratEmetEnv } from './torat-emet-scenario.mjs'
import { runApiChecks } from './api-scenario.mjs'
import { runIssueChecks } from './issue-checks.mjs'
import { runTwoHostsChecks } from './two-hosts-scenario.mjs'
import { runNotebookChecks } from './notebook-scenario.mjs'
import { fileEditingScenario } from './file-editing-scenario.mjs'
import { runReplaceSpeed } from './replace-speed-scenario.mjs'
import { runCommandSpeed } from './command-speed-scenario.mjs'
import { replaceCases } from './replace-speed-cases.mjs'
import { runViewSwitch } from './view-switch-scenario.mjs'
import { runUndoRedraw } from './undo-redraw-scenario.mjs'
import { runHeldEnter } from './held-enter-scenario.mjs'
import { runFieldTyping } from './field-typing-scenario.mjs'
import { runFieldCounters } from './field-counters-scenario.mjs'
import { runFindExpression } from './find-expression-scenario.mjs'
import { runUserSpaceChecks, runServiceBannerChecks, cleanupSetupStub } from './userspace-scenario.mjs'
import { runSemanticChecks } from './semantic-scenario.mjs'
import { runPdfGlyphDesktopChecks } from './pdf-glyph/pdf-glyph-desktop.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const frontendDir = path.resolve(here, '..')
const backendDir = path.resolve(frontendDir, '..', 'CSharpBackend')
const projectRoot = path.resolve(frontendDir, '..', '..')

// ── arguments ───────────────────────────────────────────────────────────────
const argv = process.argv.slice(2)
const flag = (name) => argv.includes(name)
const option = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback }
const textDoc = path.resolve(option('--doc', path.join(projectRoot, 'KitveiHakodesh', 'FastDocView', 'samples', 'dor-hamelaktim-shabbat.docx')))
// the missing-picture check deletes the PNGs of the default picture document (it mixes PNG and JPEG), whatever --pictures names
const defaultPictureDoc = path.join(projectRoot, 'KitveiHakodesh', 'FastDocView', 'test-data', 'apache-poi', 'VariousPictures.docx')
const pictureDoc = path.resolve(option('--pictures', defaultPictureDoc))
const keep = flag('--keep')
// --aot: publish the service as native AOT (what the app ships) into the rig folder and test that.
// The JIT build passes things AOT cannot do (e.g. reflection-made MessagePack formatters).
const aot = flag('--aot')
// --api: launch with a PDF and run api-scenario.mjs (PDF opening, dictionary, daily learning, line reads)
const api = flag('--api')
// --pdf-only (with --api): only the PDF opening checks - for a machine without the library (GitHub Actions)
const pdfOnly = flag('--pdf-only')
// --issue-checks: after the other checks, live checks for closed GitHub issues (issue-checks.mjs)
const issueChecks = flag('--issue-checks')
// --two-hosts: after the other checks, a second host process as the Word pane on the same profile (two-hosts-scenario.mjs)
const twoHosts = flag('--two-hosts')
// --notebook: a notebook in editing mode driven with real keys (notebook-scenario.mjs); the host starts with no file
const notebook = flag('--notebook')
// --file-editing: the user's own .docx edited, saved, recovered after a crash (file-editing-scenario.mjs); alone, or after --notebook
const fileEditing = flag('--file-editing')
// --userspace: user space with a removable drive (FAT32 VHD) + the Settings "open setup" row (userspace-scenario.mjs)
const userspace = flag('--userspace')
// --service-banner: afterwards, the host again with NO service (banner, open setup, try again), in he and en
const serviceBanner = flag('--service-banner')
// --host-config Release: build the host in Release (what ships; the Settings "open setup" row needs it)
const hostConfig = option('--host-config', 'Debug')
// --pdf-glyph <dir>: the PDF reader's PDFium glyph checks on the test PDFs in <dir> (pdf-glyph/pdf-glyph-desktop.mjs)
const pdfGlyphOpt = option('--pdf-glyph', null)
const pdfGlyphDir = pdfGlyphOpt && path.resolve(pdfGlyphOpt)
// --replace-speed <file.docx> [--cases <names>] [--profile <file.cpuprofile>]: Replace All, undo, redo timed (replace-speed-scenario.mjs)
const replaceSpeed = option('--replace-speed', null)
if (flag('--replace-speed') && !replaceSpeed) throw new Error('--replace-speed needs a .docx')
// --view-switch: Pages to continuous while the pages are laid out, no blank rows (view-switch-scenario.mjs)
const viewSwitch = flag('--view-switch')
// --undo-redraw: a letter or a Backspace undone, or undone and redone, at once: what is drawn is the file's (undo-redraw-scenario.mjs)
const undoRedraw = flag('--undo-redraw')
// --held-enter --monaco <results.json>: Enter held at the top of 50,000 paragraphs, beside Monaco's (held-enter-scenario.mjs)
const heldEnter = flag('--held-enter')
// --field-typing: letters, keys and the mouse at the fields of a paragraph, both views (field-typing-scenario.mjs)
const fieldTyping = flag('--field-typing')
// --field-counters: SEQ captions show their new number at once after an edit above them, both views (field-counters-scenario.mjs)
const fieldCounters = flag('--field-counters')
// --find-expression: Replace All by expressions, over a field and a note's mark, both views (find-expression-scenario.mjs)
const findExpression = flag('--find-expression')
// --semantic [--query <text>]: search by meaning as a new user meets it (semantic-scenario.mjs; the workflow lays out the library)
const semantic = flag('--semantic')
// --command-speed <flow|pages>-<start|middle|end> --monaco <results.json>: every small command timed beside Monaco's (command-speed-scenario.mjs)
const commandSpeed = option('--command-speed', null)
const noFileLaunch = !!commandSpeed || semantic || viewSwitch || undoRedraw || findExpression || fieldCounters || fieldTyping || heldEnter || !!replaceSpeed || notebook || fileEditing || userspace || !!pdfGlyphDir
// --require-all: a check that could not run here (NOT-CHECKED) fails the run (CI: every check must run)
const requireAll = flag('--require-all')
const apiPdf = path.resolve(option('--pdf', path.join(projectRoot, 'KitveiHakodesh', 'FastDocView', 'test-data', 'word-picture-effects', 'effects-light-two-v1.pdf')))
const apiBigPdf = option('--big-pdf', null)

// the long path: a runner's temp folder is named in the short form (RUNNER~1), which the service refuses for a file to open
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'kh-hosted-rig-')))
const serviceBuildDir = aot
  ? path.join(root, 'aot-service')
  : path.resolve(option('--service-dir', path.join(backendDir, 'KitveiHakodeshService', 'bin', 'Release', 'net10.0-windows')))
const hostDir = path.join(root, 'host')
const log = (msg) => console.log(`[rig ${new Date().toISOString().slice(11, 19)}] ${msg}`)
const started = [] // { name, child }
const results = []
let toratFixtures = null // the Torat Emet scenario's fake Documents tree (made in main, before the service starts)

function idle(child) {
  try { os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW) } catch { /* best effort */ }
}

function runStep(name, cmd, args, opts = {}) {
  log(`${name}: ${cmd} ${args.join(' ')}`)
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: false, ...opts })
  if (r.status !== 0) throw new Error(`${name} failed (exit ${r.status})`)
}

// ── 1. builds (all into the rig folder) ─────────────────────────────────────
function findMsBuild() {
  const vswhere = 'C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer\\vswhere.exe'
  const r = spawnSync(vswhere, ['-latest', '-requires', 'Microsoft.Component.MSBuild', '-find', 'MSBuild\\**\\Bin\\MSBuild.exe'], { encoding: 'utf8' })
  const found = r.stdout?.split(/\r?\n/).find((l) => l.trim())
  if (!found) throw new Error('MSBuild not found (vswhere)')
  return found.trim()
}

function buildHost() {
  // VueBuildStamp points at a fresh file newer than every source, so the csproj's BuildVue
  // target skips npm run build (the rig builds its own frontend below); SyncVue still copies.
  const stamp = path.join(root, 'vue.stamp')
  fs.writeFileSync(stamp, '')
  const future = new Date(Date.now() + 10 * 365 * 86_400_000) // newer than any in-progress edit
  fs.utimesSync(stamp, future, future)
  // Same trick for the library's AOT service publish: the rig runs its own service copy, and the
  // existing payload (bin/LibPayload) is only copied, never republished into the shared folder.
  const khsStamp = path.join(root, 'khs.stamp')
  fs.writeFileSync(khsStamp, '')
  fs.utimesSync(khsStamp, future, future)
  runStep('host build', findMsBuild(), [
    path.join(backendDir, 'KitveiHakodeshDesktopApp', 'KitveiHakodeshDesktopApp.csproj'),
    `/p:Configuration=${hostConfig}`, `/p:OutDir=${hostDir}\\`, `/p:VueBuildStamp=${stamp}`, `/p:KhsPublishedExe=${khsStamp}`,
    '/v:m', '/nr:false', '/m:1', '/restore',
  ])
}

function buildFrontend() {
  // The production build plus the test hooks (VITE_KH_TEST_HOOKS=1), into the rig's host copy.
  runStep('frontend build', process.execPath, [
    path.join(frontendDir, 'node_modules', 'vite', 'bin', 'vite.js'), 'build',
    '--outDir', path.join(hostDir, 'KitveiHakodesh'), '--emptyOutDir',
    // a profiled run keeps the function names, so the profile tells which ran
    ...(process.argv.includes('--profile') ? ['--minify', 'false'] : []),
  ], { cwd: frontendDir, env: { ...process.env, VITE_KH_TEST_HOOKS: '1' } })
}

function publishAotService() {
  // The ILCompiler's link step runs vswhere by name, so its folder must be on PATH.
  const vsInstaller = 'C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer'
  runStep('service AOT publish', 'dotnet', [
    'publish', path.join(backendDir, 'KitveiHakodeshService', 'KitveiHakodeshService.csproj'),
    '-c', 'Release', '-r', 'win-x64', '-o', serviceBuildDir, '-nologo', '-v', 'q',
  ], { env: { ...process.env, PATH: `${process.env.PATH};${vsInstaller}` } })
}

function shadowService() {
  // Same shadow as the Vite dev plugin: program files only; data stays in the build (KHS_DATA_DIR).
  const dir = path.join(root, 'service')
  fs.mkdirSync(dir, { recursive: true })
  for (const e of fs.readdirSync(serviceBuildDir, { withFileTypes: true })) {
    const s = path.join(serviceBuildDir, e.name)
    if (e.isFile()) fs.copyFileSync(s, path.join(dir, e.name))
    else if (e.isDirectory() && e.name === 'runtimes') fs.cpSync(s, path.join(dir, e.name), { recursive: true })
  }
  return path.join(dir, 'KitveiHakodeshService.exe')
}

// ── 2. processes ────────────────────────────────────────────────────────────
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.unref()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
  })
}

const pipeName = `KitveiHakodesh.rig-${process.pid}`
const pipeListed = () => { try { return fs.readdirSync('\\\\.\\pipe\\').some((n) => n.toLowerCase() === pipeName.toLowerCase()) } catch { return false } }

let lastWait = null
/** What runs under a check or a try of a wait: `isOver` once it was given up on. It may still be running, and must not touch the page while others do. */
const work = new AsyncLocalStorage()
const isGivenUp = (one) => !!one && (one.isOver || isGivenUp(one.within))
const under = (one, fn) => work.run(Object.assign(one, { isOver: false, within: work.getStore() }), fn)
/** Every page call of `browser` (they all go to it through one place) is refused to work given up on. */
function refuseGivenUp(browser) {
  const connection = browser._connection, send = connection?.sendMessageToServer
  if (typeof send !== 'function') throw new Error('Playwright sends its calls another way now: refuseGivenUp must follow')
  connection.sendMessageToServer = function (...call) {
    if (isGivenUp(work.getStore())) return Promise.reject(new Error('this step was given up on'))
    return send.apply(this, call)
  }
}
/** A try that never answers (a page call waiting for the user) ends with the time too: the wait fails by its name, the check does not hang. */
async function waitFor(what, fn, timeoutMs = 60_000, stepMs = 200) {
  const end = Date.now() + timeoutMs
  lastWait = { what, isOver: false }
  const wait = lastWait
  let last
  while (Date.now() < end) {
    let timer
    const attempt = {}
    const noAnswer = new Promise((_, reject) => { timer = setTimeout(() => { attempt.isOver = true; reject(new Error('a try gave no answer')) }, end - Date.now()) })
    try { last = await Promise.race([under(attempt, async () => fn()), noAnswer]); if (last) { wait.isOver = true; return last } } catch (e) { last = e } finally { clearTimeout(timer) }
    await new Promise((r) => setTimeout(r, stepMs))
  }
  wait.isOver = true
  throw new Error(`timed out waiting for ${what}${last instanceof Error ? ': ' + last.message : ''}`)
}

function startProcess(name, exe, args, env) {
  log(`start ${name}: ${exe}`)
  const child = spawn(exe, args, { cwd: path.dirname(exe), env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false })
  if (!commandSpeed) idle(child)       // Monaco, beside it, runs at the normal priority too
  child.stdout.on('data', (d) => process.stdout.write(`[${name}] ${d}`))
  const told = { name, child, errors: '' }
  child.stderr.on('data', (d) => {
    process.stderr.write(`[${name}] ${d}`)
    if (told.errors.length < 1_000_000) told.errors += d      // what the checks read of it is at its start
  })
  started.push(told)
  return child
}

function teardown() {
  for (const { name, child } of started.reverse()) {
    if (child.exitCode != null) continue
    log(`kill ${name} (pid ${child.pid}, tree)`)
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  }
  // the Torat Emet scenario's test index lives beside the service data (outside the rig folder in JIT mode)
  for (let i = 0; i < 10; i++) { try { fs.rmSync(path.join(serviceBuildDir, 'filesystemindex-rig-test'), { recursive: true, force: true }); break } catch { spawnSync('cmd', ['/c', 'timeout', '/t', '1', '/nobreak'], { stdio: 'ignore' }) } }
  if (keep) { log(`kept ${root}`); return }
  for (let i = 0; i < 20; i++) {
    try { fs.rmSync(root, { recursive: true, force: true }); return } catch { spawnSync('cmd', ['/c', 'timeout', '/t', '1', '/nobreak'], { stdio: 'ignore' }) }
  }
  log(`could not delete ${root}`)
}

// ── 3. checks ───────────────────────────────────────────────────────────────
// one check that never settles (a page call left waiting, e.g. a clipboard permission) fails itself after timeoutMs
// instead of holding the whole run until the job timeout. A hung check is not cancelled and may still drive the page,
// so every later check is reported as skipped rather than run beside it.
let hungCheck = null
async function check(name, fn, timeoutMs = 180_000) {
  const t0 = Date.now()
  if (hungCheck) {
    results.push({ name, ok: false, detail: `skipped: "${hungCheck}" hung` })
    log(`FAIL ${name} - skipped: "${hungCheck}" hung`)
    return
  }
  let timer
  lastWait = null
  const whole = {}
  const step = () => !lastWait ? 'before its first wait' : `${lastWait.isOver ? 'after' : 'at'} "${lastWait.what}"`
  try {
    const detail = await Promise.race([under(whole, async () => fn()), new Promise((_, reject) => { timer = setTimeout(() => { hungCheck = name; whole.isOver = true; reject(new Error(`no result within ${timeoutMs / 1000} s (check hung ${step()})`)) }, timeoutMs) })])
    // a check that could not run here (no Word, no dictionary on the runner): not a pass, not a failure
    if (detail && typeof detail === 'object' && 'notChecked' in detail) {
      results.push({ name, ok: true, notChecked: true, detail: detail.notChecked })
      log(`NOT-CHECKED ${name} - ${detail.notChecked}`)
      return
    }
    results.push({ name, ok: true, detail })
    log(`PASS ${name}${detail ? ' - ' + detail : ''} (${Date.now() - t0} ms)`)
  } catch (e) {
    results.push({ name, ok: false, detail: e.message })
    log(`FAIL ${name} - ${e.message}`)
  } finally {
    clearTimeout(timer)
  }
}

const fdvState = (page) => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)

/** A copy of the picture docx whose PNG part is gone: the reference stays, the bytes do not. */
function makeMissingPictureDoc() {
  const target = path.join(root, 'missing-picture.docx')
  const ps = `Add-Type -AssemblyName System.IO.Compression.FileSystem
Copy-Item -LiteralPath '${defaultPictureDoc}' -Destination '${target}'
$z = [System.IO.Compression.ZipFile]::Open('${target}', 'Update')
$z.Entries | Where-Object { $_.FullName -like 'word/media/*.png' } | ForEach-Object { $_.Delete() }
$z.Dispose()`
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error('could not make the missing-picture docx: ' + r.stderr)
  return target
}

async function openFastDocTab(page, filePath) {
  const id = await page.evaluate((p) => {
    const name = p.split(/[\\/]/).pop()
    const tab = window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
    return tab.id
  }, filePath)
  await waitFor(`text of ${path.basename(filePath)}`, async () => {
    const s = await fdvState(page)
    if (!s || s.blockCount === 0) return false
    return page.evaluate(() => [...document.querySelectorAll('.fast-doc-view-block-text')].some((b) => b.textContent.trim().length > 0))
  }, 90_000)
  return id
}

/** Every picture image's state in the shown document (the src kind, decode result, box size). */
const pictureReport = (page) => page.evaluate(async () => {
  const out = []
  for (const img of document.querySelectorAll('.fast-doc-view-block-text img[data-word-picture]')) {
    const r = img.getBoundingClientRect()
    let type = null
    if (img.src) {
      // a lazy picture outside the viewport would never load: ask for it now (the product's lazy loading is not under test here)
      if (!img.complete) { img.loading = 'eager'; await new Promise((res) => { img.onload = img.onerror = res }) }
      try { type = (await (await fetch(img.src)).blob()).type } catch { type = 'fetch-failed' }
    }
    out.push({ id: img.getAttribute('data-word-picture'), src: img.getAttribute('src') ?? '', type, naturalWidth: img.naturalWidth, w: r.width, h: r.height })
  }
  return out
})

async function runChecks(page, consoleErrors) {
  const locale = JSON.parse(fs.readFileSync(path.join(frontendDir, 'src', 'i18n', 'locales', 'he', 'fastDocView.json'), 'utf8'))
  const localeEn = JSON.parse(fs.readFileSync(path.join(frontendDir, 'src', 'i18n', 'locales', 'en', 'fastDocView.json'), 'utf8'))

  // The host was launched with the text document as argv[1]: the real open-file path.
  await check('open .docx from the command line (host open path)', async () => {
    await waitFor('the launch file text', async () => {
      const s = await fdvState(page)
      return s && s.blockCount > 0 && page.evaluate(() => [...document.querySelectorAll('.fast-doc-view-block-text')].some((b) => b.textContent.trim().length > 20))
    }, 120_000)
    const s = await fdvState(page)
    return `${s.blockCount} blocks, ${s.footnoteCount} footnotes, index complete=${s.isIndexComplete}`
  })

  await check('scroll moves the first visible block', async () => {
    const before = (await fdvState(page)).firstVisible?.index ?? 0
    await page.locator('.fast-doc-view-scroller').first().hover()
    for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 600)
    const after = await waitFor('scroll', async () => { const s = await fdvState(page); return s.firstVisible && s.firstVisible.index > before ? s.firstVisible.index : false }, 10_000)
    return `first visible ${before} -> ${after}`
  })

  await check('jump to a block lands on it, with text', async () => {
    await waitFor('index complete', async () => (await fdvState(page)).isIndexComplete, 120_000)
    const target = Math.floor((await fdvState(page)).blockCount / 2)
    await page.evaluate((i) => window.__fastDocViewTest.scrollToBlock(i), target)
    const landed = await waitFor('jump', async () => { const s = await fdvState(page); return s.firstVisible && Math.abs(s.firstVisible.index - target) <= 1 ? s.firstVisible.index : false }, 10_000)
    await waitFor('text at the jump', () => page.evaluate(() => [...document.querySelectorAll('.fast-doc-view-block-text')].some((b) => b.textContent.trim().length > 0)), 10_000)
    return `target ${target}, first visible ${landed}`
  })

  await check('notes pane opens with notes', async () => {
    const s = await fdvState(page)
    if (s.footnoteCount + s.endnoteCount === 0) throw new Error('the sample has no notes')
    await page.locator('.fast-doc-view-notes-place button').first().click()
    await waitFor('notes pane', async () => (await fdvState(page)).notesPaneOpen, 10_000)
    const text = await waitFor('note text', () => page.evaluate(() => document.querySelector('.fast-doc-view-notes-pane')?.textContent.trim().length || 0), 15_000)
    return `pane open, ${text} chars of notes`
  })

  await check('search in the document finds matches', async () => {
    const word = await page.evaluate(() => {
      const text = [...document.querySelectorAll('.fast-doc-view-block-text')].map((b) => b.textContent).join(' ')
      return text.split(/[\s.,:;()\[\]"'!?-]+/).find((w) => w.length >= 4) ?? null
    })
    if (!word) throw new Error('no word to search for')
    const titles = [locale.search, localeEn.search]
    await page.locator(titles.map((t) => `.fast-doc-view-frame-toolbar button[title="${t}"]`).join(', ')).first().click()
    await waitFor('search bar', async () => (await fdvState(page)).search.visible, 5_000)
    const input = page.locator('.fast-doc-view-main input').first()
    await input.fill(word)
    const s = await waitFor('matches', async () => { const st = (await fdvState(page)).search; return !st.isSearching && st.matchCount > 0 ? st : false }, 30_000)
    await page.keyboard.press('Enter')
    return `${s.matchCount} matches for a ${word.length}-letter word`
  })

  // Object URLs: count what the page creates and revokes from here on.
  await page.evaluate(() => {
    const created = new Set(), revoked = new Set()
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL)
    URL.createObjectURL = (o) => { const u = create(o); created.add(u); return u }
    URL.revokeObjectURL = (u) => { revoked.add(u); revoke(u) }
    window.__rigBlobs = { created, revoked }
  })

  let pictureTabId = null
  await check('pictures load through the hosted picture path', async () => {
    pictureTabId = await openFastDocTab(page, pictureDoc)
    const errorsBefore = consoleErrors.length
    let lastReport = []
    const pics = await waitFor('picture sources', async () => {
      const r = lastReport = await pictureReport(page)
      return r.length > 0 && r.some((p) => p.src) && r.every((p) => p.src || p.w > 0) ? r : false
    }, 30_000).catch((error) => { throw new Error(`${error.message}: ${JSON.stringify(lastReport)}`) })
    const shown = pics.filter((p) => p.src)
    const notBlob = shown.filter((p) => !p.src.startsWith('blob:'))
    if (notBlob.length) throw new Error(`not an object URL: ${notBlob.map((p) => p.src).join(', ')}`)
    const browserTypes = /^image\/(png|jpeg|gif|bmp|webp|svg\+xml)$/
    const broken = shown.filter((p) => browserTypes.test(p.type) && !(p.naturalWidth > 0))
    if (broken.length) throw new Error(`did not decode: ${JSON.stringify(broken)}`)
    if (!shown.some((p) => p.naturalWidth > 0)) throw new Error(`no picture decoded: ${JSON.stringify(pics)}`)
    const unsized = pics.filter((p) => !(p.w > 0 && p.h > 0))
    if (unsized.length) throw new Error(`unsized: ${JSON.stringify(unsized)}`)
    if (consoleErrors.length > errorsBefore) throw new Error(`console errors: ${consoleErrors.slice(errorsBefore).join(' | ')}`)
    return pics.map((p) => `${p.type ?? 'no source'} ${p.naturalWidth}px box ${Math.round(p.w)}x${Math.round(p.h)}`).join('; ')
  })

  let missingTabId = null
  await check('a missing picture leaves a sized empty box', async () => {
    const doc = makeMissingPictureDoc()
    missingTabId = await openFastDocTab(page, doc)
    // the full document's pictures must be settled: each one either has a source or failed
    const pics = await waitFor('picture states', async () => {
      const r = await pictureReport(page)
      const loaded = r.filter((p) => p.src).length
      return r.length > 0 && loaded > 0 ? r : false
    }, 30_000)
    await new Promise((r) => setTimeout(r, 1500)) // let the failed request settle
    const after = await pictureReport(page)
    const empty = after.filter((p) => !p.src)
    if (empty.length === 0) throw new Error(`no empty box: ${JSON.stringify(pics)}`)
    const unsized = empty.filter((p) => !(p.w > 0 && p.h > 0))
    if (unsized.length) throw new Error(`empty box without size: ${JSON.stringify(unsized)}`)
    return `${empty.length} empty sized box(es): ${empty.map((p) => `${Math.round(p.w)}x${Math.round(p.h)}`).join(', ')}`
  })

  await check('closing the tabs revokes every object URL', async () => {
    for (const id of [missingTabId, pictureTabId].filter(Boolean)) await page.evaluate((i) => window.__khTest.tabStore.closeTab(i), id)
    const r = await waitFor('revokes', () => page.evaluate(() => {
      const { created, revoked } = window.__rigBlobs
      const left = [...created].filter((u) => !revoked.has(u))
      return created.size > 0 && left.length === 0 ? { created: created.size } : false
    }), 10_000).catch(async () => page.evaluate(() => {
      const { created, revoked } = window.__rigBlobs
      throw new Error(`created ${created.size}, still live ${[...created].filter((u) => !revoked.has(u)).length}`)
    }))
    return `${r.created} created, all revoked`
  })

  if (toratFixtures) await runToratEmetChecks({ page, check, fx: toratFixtures, backendDir, waitFor })

  await check('no console errors during the run', async () => {
    if (consoleErrors.length) throw new Error(consoleErrors.join(' | '))
    return 'none'
  })
}

// ── main ────────────────────────────────────────────────────────────────────
async function main() {
  if (aot) publishAotService()
  for (const f of [...(replaceSpeed ? [path.resolve(replaceSpeed)] : []), ...(noFileLaunch ? [] : api ? [apiPdf] : [textDoc, pictureDoc]), path.join(serviceBuildDir, 'KitveiHakodeshService.exe')])
    if (!fs.existsSync(f)) throw new Error(`missing ${f}`)
  log(`rig folder ${root}`)
  // --host-dir <folder>: reuse a host build this rig made (the "host" folder of a --keep run)
  const reuseHost = option('--host-dir')
  if (reuseHost) fs.cpSync(reuseHost, hostDir, { recursive: true })
  else buildHost()
  buildFrontend()
  const hostExe = fs.readdirSync(hostDir).filter((n) => n.endsWith('.exe') && !n.includes('vshost')).map((n) => path.join(hostDir, n))[0]
  if (!hostExe) throw new Error('host exe not found')

  toratFixtures = makeFixtures(path.join(root, 'torat-emet'))
  const serviceExe = shadowService()
  // One app root for both processes (AppRootFolder): the rig's own folder, never the user's.
  const appRoot = path.join(root, 'app-root')
  const startService = async () => {
    startProcess('service', serviceExe, [], { ...toratEmetEnv(toratFixtures), KHS_PIPE_NAME: pipeName, KHS_DATA_DIR: serviceBuildDir, KHS_APP_ROOT: appRoot, KHS_OWNER_PID: String(process.pid) })
    await waitFor(`service pipe ${pipeName}`, async () => pipeListed(), 120_000)
    log(`service up on ${pipeName}`)
  }
  await startService()

  const port = await freePort()
  const profile = path.join(root, 'profile')
  // the API scenario's PDFs are copies in the rig folder: the user's files are never opened for writing
  let launchPdf = null, bigPdf = null
  if (api) {
    fs.mkdirSync(path.join(root, 'pdfs'), { recursive: true })
    launchPdf = path.join(root, 'pdfs', path.basename(apiPdf))
    fs.copyFileSync(apiPdf, launchPdf)
    bigPdf = path.join(root, 'pdfs', apiBigPdf ? path.basename(apiBigPdf) : 'עותק גדול.pdf')
    fs.copyFileSync(apiBigPdf ? path.resolve(apiBigPdf) : apiPdf, bigPdf)
  }
  const hostEnv = {
    KH_TEST_CDP_PORT: String(port), KH_TEST_PROFILE_DIR: profile, KHS_PIPE_NAME: pipeName, KHS_APP_ROOT: appRoot,
  }
  startProcess('host', hostExe, noFileLaunch ? [] : [api ? launchPdf : textDoc], hostEnv)
  const ownFiles = fileEditing ? fileEditingScenario({ check, waitFor, root, frontendDir, dataDir: serviceBuildDir }) : null
  await attachAndRun(port, async (page, consoleErrors) => {
    if (replaceSpeed) await runReplaceSpeed({ page, check, waitFor, root, log, doc: path.resolve(replaceSpeed), cases: replaceCases(option('--cases', 'plain')), profileTo: option('--profile', null) })
    else if (viewSwitch) await runViewSwitch({ page, check, waitFor, root, log })
    else if (undoRedraw) await runUndoRedraw({ page, check, waitFor, root })
    else if (heldEnter) await runHeldEnter({ page, check, waitFor, root, log, monacoResults: path.resolve(option('--monaco', 'monaco-held-enter.json')) })
    else if (fieldTyping) await runFieldTyping({ page, check, waitFor, root, consoleErrors })
    else if (fieldCounters) await runFieldCounters({ page, check, waitFor, root, consoleErrors })
    else if (findExpression) await runFindExpression({ page, check, waitFor, root, consoleErrors })
    else if (semantic) await runSemanticChecks({ page, check, waitFor, log, query: option('--query', 'כבוד אב ואם') })
    else if (commandSpeed) await runCommandSpeed({ page, check, waitFor, root, log, frontendDir, part: commandSpeed, monacoResults: path.resolve(option('--monaco', 'monaco-command-speed.json')) })
    else if (notebook) await runNotebookChecks({ page, check, waitFor, root, consoleErrors, log, serviceErrors: () => started.find((one) => one.name === 'service')?.errors ?? '' })
    else if (pdfGlyphDir) await runPdfGlyphDesktopChecks({ page, check, waitFor, log, testDir: pdfGlyphDir, hostDir })
    else if (userspace) await runUserSpaceChecks({ page, check, waitFor, log, consoleErrors, hostRelease: hostConfig === 'Release' })
    else if (api) await runApiChecks({ page, check, waitFor, root, launchPdf, bigPdf, appRoot, consoleErrors, pdfOnly })
    else if (!fileEditing) await runChecks(page, consoleErrors)
    if (ownFiles) {
      consoleErrors.length = 0                           // the notebook's were judged by its own check
      await ownFiles.beforeCrash(page, consoleErrors)
    }
    if (issueChecks) await runIssueChecks({ page, check, waitFor, hostAlive: () => started.some((s) => s.name === 'host' && s.child.exitCode == null) })
    if (twoHosts) await runTwoHostsChecks({ page, check, waitFor, root, log, startWordPane: () => startProcess('word-pane', hostExe, [], { ...hostEnv, KH_TEST_WORD_PANE: '1' }) })
  })

  if (ownFiles) {
    /** The app killed, as a crash does (with the service: as a power cut), and started again on the same profile. */
    const restart = async (withService, run) => {
      stopProcess('host')
      if (withService) {
        stopProcess('service')
        await waitFor('the service gone', async () => !pipeListed(), 30_000)
        await startService()
      }
      const nextPort = await freePort()
      const host = startProcess('host', hostExe, [], { ...hostEnv, KH_TEST_CDP_PORT: String(nextPort) })
      await attachAndRun(nextPort, (page, consoleErrors) => run(page, consoleErrors, host))
    }
    await restart(true, (page) => ownFiles.afterCrash(page))
    await restart(false, (page, consoleErrors, host) => ownFiles.afterSecondCrash(page, consoleErrors, {
      closeApp: () => closeWindowsOf(host.pid),
      appGone: () => host.exitCode != null,
    }))
  }

  if (serviceBanner) {
    // The host again, with nothing on its pipe and no service exe to start: the service is "not installed".
    stopProcess('host')
    cleanupSetupStub()
    const hidden = []
    for (const p of [path.join(hostDir, 'KitveiHakodeshService.exe'), path.join(hostDir, 'KitveiHakodeshService')])
      if (fs.existsSync(p)) { fs.renameSync(p, p + '.rig-hidden'); hidden.push(p); log(`hid ${p} (no service exe to start)`) }
    try {
      const port2 = await freePort()
      startProcess('host', hostExe, [], { ...hostEnv, KH_TEST_CDP_PORT: String(port2), KHS_PIPE_NAME: `KitveiHakodesh.rig-nosvc-${process.pid}` })
      await attachAndRun(port2, async (page, consoleErrors) => {
        for (const lang of ['he', 'en']) await runServiceBannerChecks({ page, check, waitFor, consoleErrors, lang })
      })
    } finally {
      stopProcess('host')
      cleanupSetupStub()
      for (const p of hidden) { try { fs.renameSync(p + '.rig-hidden', p) } catch (e) { log(`could not restore ${p}: ${e.message}`) } }
    }
  }
}

/** Asks every visible window of process `pid` to close as its X does (WM_SYSCOMMAND / SC_CLOSE; a bare WM_CLOSE is Task Manager's to WinForms, and is never held). */
function closeWindowsOf(pid) {
  const ps = `Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class RigWindows {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
  public static int Close(uint wanted) {
    int asked = 0;
    EnumWindows((window, data) => {
      uint pid; GetWindowThreadProcessId(window, out pid);
      if (pid == wanted && IsWindowVisible(window) && GetWindow(window, 4) == IntPtr.Zero) { PostMessage(window, 0x112, (IntPtr)0xF060, IntPtr.Zero); asked++; }
      return true;
    }, IntPtr.Zero);
    return asked;
  }
}
'@
[RigWindows]::Close(${pid})`
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { encoding: 'utf8' })
  if (!(Number(r.stdout.trim()) > 0)) throw new Error(`no window of the app to close: ${r.stdout}${r.stderr}`)
  log(`asked ${r.stdout.trim()} window(s) of the app to close`)
}

function stopProcess(name) {
  for (const s of started) {
    if (s.name !== name || s.child.exitCode != null) continue
    log(`stop ${name} (pid ${s.child.pid}, tree)`)
    spawnSync('taskkill', ['/PID', String(s.child.pid), '/T', '/F'], { stdio: 'ignore' })
  }
}

async function attachAndRun(port, run) {
  await waitFor('DevTools endpoint', async () => (await fetch(`http://127.0.0.1:${port}/json/version`)).ok, 90_000, 500)
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  refuseGivenUp(browser)
  try {
    const page = await waitFor('app page', async () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('kitveihakodesh-app')), 60_000)
    const consoleErrors = []
    // Errors keep where they came from: a console error its source line, an uncaught one its stack.
    page.on('console', (m) => { if (m.type() === 'error') { const at = m.location(); consoleErrors.push(m.text() + (at?.url ? `  @ ${at.url}:${at.lineNumber}` : '')) } })
    page.on('pageerror', (e) => consoleErrors.push(e.stack || String(e)))
    // the notebook run prints the whole page console into the log
    if (replaceSpeed || viewSwitch || undoRedraw || findExpression || fieldCounters || fieldTyping || heldEnter || commandSpeed || semantic || notebook || fileEditing || userspace || serviceBanner || pdfGlyphDir) page.on('console', (m) => console.log(`[page ${m.type()}] ${m.text()}`))
    await waitFor('test hooks', () => page.evaluate(() => !!window.__khTest), 60_000)
    // a fresh profile shows the first-run wizard over everything: seed the two settings it checks
    // (settingsStore app.setupDone / app.termsAccepted under the persistence prefix) and reload once
    const seeded = await page.evaluate(() => {
      const keys = ['kitvei-hakodesh.app.setupDone', 'kitvei-hakodesh.app.termsAccepted']
      const missing = keys.filter((k) => localStorage.getItem(k) !== 'true')
      for (const k of missing) localStorage.setItem(k, 'true')
      return missing.length
    })
    if (seeded) {
      await page.reload({ waitUntil: 'domcontentloaded' })
      await waitFor('test hooks after seeding', () => page.evaluate(() => !!window.__khTest), 60_000)
      // The reload tore the first page down mid-start (a launch PDF still loading): its errors are
      // the rig's own doing, not the app's - shown, not counted.
      for (const err of consoleErrors.splice(0)) log(`before the seeding reload (not counted): ${err}`)
    }
    log(`attached to ${page.url()}`)
    await run(page, consoleErrors)
  } finally {
    await browser.close().catch(() => {})
  }
}

let exitCode = 1
try {
  await main()
  exitCode = results.length && results.every((r) => r.ok && !(requireAll && r.notChecked)) ? 0 : 1
} catch (e) {
  log(`ERROR ${e.stack ?? e}`)
} finally {
  teardown()
  console.log('\n=== hosted rig results ===')
  for (const r of results) console.log(`${r.notChecked ? 'NOT-CHECKED' : r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  (' + r.detail + ')' : ''}`)
  process.exit(exitCode)
}
