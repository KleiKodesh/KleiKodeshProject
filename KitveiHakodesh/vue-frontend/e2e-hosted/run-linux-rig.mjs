#!/usr/bin/env node
/**
 * The editor's live scenarios on Linux, for the time a fault is being worked on: the real page (production build with the test hooks) and the
 * service's real code (CSharpBackend/KitveiHakodeshService.LinuxDevHost), in headless Chromium. The scenario files are run-hosted-rig.mjs's.
 *
 *   node e2e-hosted/run-linux-rig.mjs <scenario> [--only <regular expression>] [--built] [--keep]
 *     scenario: notebook, notebook-text, -format, -notes, -breaks, file-editing, view-switch, undo-redraw, field-typing, caret-places, field-counters, pdf-unsaved, find-expression, justified-break, narrow-column, file-watch, header-footer, cell-selection, keys-in-turn[-1|-2], file-changed, select-all, beside-picture, long-table, service-dies (here alone), page-edge;
 *               held-enter, replace-speed, command-speed-<flow|pages>-<start|middle|end>: that they do what they should; their times are not judged
 *               (REPLACE_CASES: replace-speed's, by name, or all)
 *     --only:   only the checks whose name matches (a notebook is opened first in any case; another scenario's check may stand on the ones before it)
 *     --built:  nothing is built: for scenarios side by side, after one that built (two builds at once would be in each other's way)
 *     --keep:   the run's folder (its documents, the service's data, the browser's profile) stays
 *   It builds first what changed. Needs: the .NET 10 SDK (Ubuntu: apt-get install dotnet-sdk-10.0), npm ci, and the submodules FastDocView
 *   (--recursive), vue-windowed-scroller, kleikodesh-zmanim.js and CSharpBackend/SeforimLibrarySearchEngine.
 *
 * A GREEN RUN HERE IS NO PROOF BEFORE A LANDING: that is notebook-live.yml, on Windows. What a run here cannot show:
 *   - AOT: the service runs on JIT here, so what only the native build cannot do passes ("a typed service error round-trips the pipe" too).
 *   - The pipe and the app's relay in WebView2 (ServiceRpcRelay.cs), and the memory it shares with the page (ServiceReplyBuffer.cs; here a worker writes it): here the calls go by the service's HTTP door. Streamed calls (/rpc-stream:
 *     search results, progress, changes told between processes) get no answer; the editor's scenarios make none they wait for.
 *   - File locks: Linux lets a file be replaced, deleted or written while it is open. A document held by Word, the "file busy" answers
 *     (told by Windows' error codes) and the ways File.Replace fails on Windows are not met here.
 *   - Fonts: this machine's stand in for David, Segoe UI and the rest, so lines break and pages end elsewhere; no font is looked up in Windows
 *     (DirectWrite), so "its first draw searches no font files" passes without having looked.
 *   - The app's own window: closing it, its dialogs, its keys (Ctrl+R by the system), the title bar. The host's actions get an empty answer.
 *   - Word and Windows' spell checker: not here ("no dictionary", as on a Windows without Hebrew).
 *   - Speed: the numbers of this machine say nothing beside Monaco's or Windows'.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { fileEditingScenario } from './file-editing-scenario.mjs'
import { PARTS } from './notebook-parts.mjs'
import { buildFrontend } from './rig-builds.mjs'
import { EDITOR_SCENARIOS, makeRigTools } from './rig-tools.mjs'
import { runHeldEnter } from './held-enter-scenario.mjs'
import { runReplaceSpeed } from './replace-speed-scenario.mjs'
import { runCommandSpeed } from './command-speed-scenario.mjs'
import { replaceCases } from './replace-speed-cases.mjs'
import { runJumpCover, writeLibrary } from './jump-cover-scenario.mjs'

if (process.platform !== 'linux') throw new Error('this rig is for Linux; on Windows run the app itself: run-hosted-rig.mjs')

const frontendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const kitveiDir = path.resolve(frontendDir, '..')
const hostProject = path.join(kitveiDir, 'CSharpBackend', 'KitveiHakodeshService.LinuxDevHost')
// everything written is in the dev host's git-ignored bin
const bin = path.join(hostProject, 'bin')
const builtHost = path.join(bin, 'host'), builtPage = path.join(bin, 'page')

/** In place of the host's part when the reader closes a popup of the page (AppViewerPopup.cs, FormClosing): the page is asked, and the window goes when it has nothing to ask. */
const closeByX = (page, title) => page.evaluate((wanted) => {
  const popup = window.__khTest.allHostWindows().find((one) => one !== window && one.document.title.includes(wanted))
  if (popup.__khsAskBeforeClose?.() !== 'asked') popup.close()
}, title)

/** The host's opening and writing of a local file (AppViewer's openLocalFile, writePdfFile), for the one scenario that needs them (pdf-unsaved). */
async function localFileHost(page, file) {
  const LOCAL = 'http://kitvei-localfile-open/rig/'
  await page.route(`${LOCAL}**`, (route) => route.fulfill({ body: fs.readFileSync(file), contentType: 'application/pdf', headers: { 'Access-Control-Allow-Origin': '*' } }))
  await page.exposeFunction('__rigWritePdf', (to, base64) => { if (to !== file) throw new Error(`not the file: ${to}`); fs.writeFileSync(file, Buffer.from(base64, 'base64')) })
  await page.evaluate((local) => {
    const real = window.__webviewAction
    let opened = 0
    window.__webviewAction = async (name, args) => {
      if (name === 'openLocalFile') return { url: `${local}${++opened}.pdf`, kind: 'pdf', fileName: args.filePath.split(/[\\/]/).pop() }
      if (name === 'writePdfFile') return window.__rigWritePdf(args.filePath, args.bytes).then(() => ({ ok: true }), (error) => ({ error: String(error) }))
      return real(name, args)
    }
  }, LOCAL)
}

/** Scenarios that time the app beside Monaco: here for what they check besides. */
const TIMED = {
  'jump-cover': runJumpCover,
  'held-enter': (tools) => runHeldEnter({ ...tools, monacoResults: null }),
  'replace-speed': (tools) => runReplaceSpeed({ ...tools, doc: path.join(kitveiDir, 'FastDocView', 'samples', 'dor-hamelaktim-shabbat.docx'), cases: replaceCases(process.env.REPLACE_CASES || 'plain'), profileTo: null }),
  ...Object.fromEntries(['flow', 'pages'].flatMap((view) => ['start', 'middle', 'end'].map((place) => `${view}-${place}`))
    .map((part) => [`command-speed-${part}`, (tools) => runCommandSpeed({ ...tools, frontendDir, part, monacoResults: null })])),
}

// ── arguments ───────────────────────────────────────────────────────────────
const [asked, ...rest] = process.argv.slice(2)
const [, notebookPart = null] = /^notebook-(.+)$/.exec(asked ?? '') ?? []
const scenario = notebookPart ? 'notebook' : asked
const names = ['notebook', ...Object.keys(PARTS).map((part) => `notebook-${part}`), 'file-editing', ...Object.keys(EDITOR_SCENARIOS).filter((name) => name !== 'notebook'), 'page-edge', ...Object.keys(TIMED)]
if (!names.includes(asked)) { console.log(`run-linux-rig.mjs <scenario> [--only <regular expression>] [--built] [--keep]\nscenarios: ${names.join(' ')}`); process.exit(2) }
const keep = rest.includes('--keep')
const built = rest.includes('--built')
if (rest.includes('--only')) process.env.NB_ONLY = rest[rest.indexOf('--only') + 1]      // the notebook's own

// ── what is told, and where ─────────────────────────────────────────────────
fs.mkdirSync(path.join(bin, 'logs'), { recursive: true })
const logFile = path.join(bin, 'logs', `${asked}.log`)
fs.writeFileSync(logFile, '')
const toFile = (line) => fs.appendFileSync(logFile, line)
// the page's console and the service's lines go to the log file; what the scenarios tell of themselves (RESULT) and the rig's lines here too
const print = console.log.bind(console)
console.log = (...args) => {
  const line = args.join(' ')
  toFile(line + '\n')
  if (!line.startsWith('[page ')) print(line)
}

const startedAt = Date.now()
const log = (message) => console.log(`[rig ${((Date.now() - startedAt) / 1000).toFixed(1)}] ${message}`)
const { check: checkNamed, waitFor, refuseGivenUp, connector, readyPage, runAgainAfterHang, results } = makeRigTools(log)
const only = rest.includes('--only') ? new RegExp(rest[rest.indexOf('--only') + 1]) : null
/** notebook-scenario.mjs chooses by itself (NB_ONLY). */
const check = async (name, ...how) => { if (!only || scenario === 'notebook' || only.test(name)) await checkNamed(name, ...how) }

// ── builds: only what changed ───────────────────────────────────────────────
/** The newest change under `places`: files, and folders too (a file taken away or renamed). */
function newestChange(places) {
  let newest = 0
  const look = (place) => {
    const stat = fs.statSync(place, { throwIfNoEntry: false })
    if (!stat) throw new Error(`missing ${place}: git submodule update --init --recursive ${path.relative(process.cwd(), place)}`)
    newest = Math.max(newest, stat.mtimeMs)
    if (stat.isDirectory()) for (const name of fs.readdirSync(place)) if (name !== 'node_modules') look(path.join(place, name))
  }
  places.forEach(look)
  return newest
}

function build() {
  const dotnet = spawnSync('dotnet', ['build', path.join(hostProject, 'KitveiHakodeshService.LinuxDevHost.csproj'), '-c', 'Release', '-o', builtHost,
    '-nologo', '-v', 'q', '-clp:ErrorsOnly',
    // for the projects it is made of too: Windows' libraries built here, no AOT, and no analyzers (four times the build; the Windows builds run them)
    '-p:EnableWindowsTargeting=true', '-p:PublishAot=false', '-p:IsAotCompatible=false', '-p:RunAnalyzers=false'], { stdio: 'inherit' })
  if (dotnet.error) throw new Error(`no .NET SDK here (Ubuntu: apt-get install dotnet-sdk-10.0): ${dotnet.error.message}`)
  if (dotnet.status !== 0) throw new Error('the service did not build')
  log('service built')

  const stamp = path.join(bin, 'page.stamp')
  const from = newestChange([
    ...['src', 'public', 'index.html', 'vite.config.ts', 'vite.shared.ts', 'package-lock.json', 'tsconfig.json', 'tsconfig.app.json'].map((name) => path.join(frontendDir, name)),
    ...['vue-windowed-scroller/src', 'FastDocView/paged-view/src', 'kleikodesh-zmanim.js/src', 'kleikodesh-zmanim.js/assets'].map((name) => path.join(kitveiDir, name)),
  ])
  if (fs.existsSync(stamp) && Number(fs.readFileSync(stamp, 'utf8')) === from) { log('page: nothing changed'); return }
  fs.rmSync(stamp, { force: true })
  process.env.VITE_KH_EDIT_TRAIL = '1'
  const told = fs.openSync(logFile, 'a')
  try { buildFrontend({ to: builtPage, log, stdio: ['ignore', told, told] }) } finally { fs.closeSync(told) }
  fs.writeFileSync(stamp, String(from))
  log('page built')
}

// ── processes ───────────────────────────────────────────────────────────────
const started = []
function startProcess(name, command, args, env = {}) {
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  const one = { name, child, output: '', errors: '' }
  child.stdout.on('data', (data) => { one.output += data; toFile(`[${name}] ${data}`) })
  child.stderr.on('data', (data) => { one.errors += data; toFile(`[${name}] ${data}`) })
  child.on('error', (error) => { one.errors += error; toFile(`[${name}] ${error}\n`) })
  started.push(one)
  return one
}
const isRunning = ({ child }) => child.exitCode === null && child.signalCode === null
/** Ended as a crash ends it, and gone. */
async function stopProcess(name) {
  for (const one of started) if (one.name === name && isRunning(one)) { one.child.kill('SIGKILL'); await waitFor(`${name} gone`, () => !isRunning(one), 10_000, 20) }
}

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer().on('error', reject)
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)) })
})

/** The service of now: its port and its token. */
let service = null
async function startService(root) {
  service = null
  const one = startProcess('service', 'dotnet', [path.join(builtHost, 'KitveiHakodeshService.LinuxDevHost.dll')],
    { KHS_DATA_DIR: path.join(root, 'data'), KHS_APP_ROOT: path.join(root, 'app-root'), KHS_OWNER_PID: String(process.pid), KH_EDIT_TIMINGS: '1', ...(scenario === 'jump-cover' && { XDG_CONFIG_HOME: path.join(root, 'config') }) })
  service = await waitFor('the service', () => {
    if (!isRunning(one)) return { ended: one.errors || 'it ended without a word' }
    const [, port, token] = /^LINUX-DEV-HOST (\d+) (\w+)$/m.exec(one.output) ?? []
    return port ? { port, token } : null
  }, 30_000, 50)
  if (service.ended) throw new Error(`the service did not start: ${service.ended}`)
}

// ── the app's two hosts, as WebView2 has them: its files, and the service's calls ───────────────────────────────────
const APP = 'kitveihakodesh-app', SERVICE = 'kitvei-service'
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.png': 'image/png' }
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-KHS-Token', 'Access-Control-Expose-Headers': 'X-KHS-Unavailable' }

function answerApp(request, response) {
  const file = path.join(builtPage, path.normalize(decodeURIComponent(new URL(request.url, `http://${APP}`).pathname)))
  fs.readFile(file, (error, bytes) => {
    response.writeHead(error ? 404 : 200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' })
    response.end(error ? undefined : bytes)
  })
}

/** To the page's worker that stands for ServiceReplyBuffer.cs (bridgeScript): each reply asked for with a number, written before the ordinary answer. */
let replies = null
function writeReply(number, reply) {
  if (!replies || !number || reply.length > 256 * 1024 - 8) return
  const head = Buffer.alloc(8)
  head.writeInt32LE(number, 0)
  head.writeInt32LE(reply.length, 4)
  replies.write(Buffer.concat([head, reply]))
}

/**
 * As ServiceRpcRelay.cs: the body goes to the service untouched, its answer comes back untouched. A service that is not there, or goes in the middle of it: another one is waited for, up to 20 s, and the call sent
 * once more (KitveiHakodeshServiceSelfStartingChannel.cs CallAsync -> KitveiHakodeshServiceLauncher.EnsureRunningAsync, StartupTimeout); then the page is told that the start failed, and for 10 s each call at once
 * (StartFailureMemory).
 */
let startFailedAt = -Infinity
function answerService(request, response) {
  const { pathname, searchParams } = new URL(request.url, `http://${SERVICE}`)
  if (request.method === 'OPTIONS') { response.writeHead(204, CORS); response.end(); return }
  if (pathname === '/replies') { response.writeHead(200, CORS); response.flushHeaders(); replies = response; return }
  if (pathname !== '/rpc') { request.resume(); response.writeHead(202, CORS); response.end(); return }      // a stream: no answer here (above)
  const unavailable = (why, reason = 'NotRunning') => { response.writeHead(503, { ...CORS, 'X-KHS-Unavailable': reason }); response.end(String(why)) }
  const parts = []
  request.on('data', (part) => parts.push(part)).on('end', () => {
    const body = Buffer.concat(parts)
    let isAgain = false
    const gone = async (asked, why) => {
      if (isAgain) { unavailable(why); return }
      isAgain = true
      if (Date.now() - startFailedAt < 10_000) { unavailable(why, 'StartFailed'); return }
      for (const end = Date.now() + 20_000; (!service || service === asked) && Date.now() < end;) await new Promise((go) => setTimeout(go, 20))
      if (!service || service === asked) { startFailedAt = Date.now(); unavailable(why, 'StartFailed') }
      else send()
    }
    const send = () => {
      const asked = service
      if (!asked) { void gone(null, 'the service is not running'); return }
      const call = http.request({ host: '127.0.0.1', port: asked.port, path: '/rpc', method: 'POST', agent: false,
        headers: { 'X-KHS-Token': asked.token, 'Content-Type': 'application/octet-stream', 'Content-Length': body.length } }, (answer) => {
        const bytes = []
        answer.on('data', (part) => bytes.push(part)).on('error', (why) => void gone(asked, why)).on('end', () => {
          const whole = Buffer.concat(bytes)
          if (answer.statusCode === 200) writeReply(Number(searchParams.get('reply')), whole)
          response.writeHead(answer.statusCode, { ...CORS, 'Content-Type': 'application/octet-stream', 'Content-Length': whole.length })
          response.end(whole)
        })
      })
      call.on('error', (why) => void gone(asked, why))
      call.end(body)
    }
    send()
  })
}
const hosts = http.createServer((request, response) => (request.headers.host.startsWith(SERVICE) ? answerService : answerApp)(request, response))

/** The bridge the app puts in its page (JsBridge.cs, its own text), and in place of the host behind it one that answers every action with nothing. */
function bridgeScript() {
  const source = fs.readFileSync(path.join(kitveiDir, 'CSharpBackend', 'KitveiHakodeshLib', 'Bridge', 'JsBridge.cs'), 'utf8')
  const script = /public const string Script = @"((?:[^"]|"")*)"/.exec(source)?.[1].replaceAll('""', '"')
  if (!script?.includes('__webviewAction')) throw new Error('JsBridge.cs holds its script another way now: bridgeScript must follow')
  const host = () => {
    const listeners = new EventTarget()
    const errors = { convertFileToDocx: 'there is no Word here' }
    // The memory the host shares with the page: here a worker's, which no click holds back, written as ServiceReplyBuffer.Write does.
    const writer = async () => {
      const memory = new SharedArrayBuffer(256 * 1024), head = new Int32Array(memory, 0, 2), bytes = new Uint8Array(memory, 8)
      const reader = (await fetch('http://kitvei-service/replies')).body.getReader()
      postMessage(memory)
      let held = new Uint8Array(0)
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return
        const joined = new Uint8Array(held.length + value.length)
        joined.set(held); joined.set(value, held.length); held = joined
        while (held.length >= 8) {
          const [number, length] = new Int32Array(held.slice(0, 8).buffer)
          if (held.length < 8 + length) break
          bytes.set(held.subarray(8, 8 + length))
          head[1] = length
          Atomics.store(head, 0, number)
          held = held.slice(8 + length)
        }
      }
    }
    const realFetch = window.fetch.bind(window)
    window.fetch = (url, how) => { if (url === 'http://kitvei-service/reply-buffer') shareMemory(); return realFetch(url, how) }
    const shareMemory = () => {
      new Worker(URL.createObjectURL(new Blob([`(${writer})()`]))).onmessage = ({ data }) =>
        listeners.dispatchEvent(Object.assign(new Event('sharedbufferreceived'), { additionalData: { event: 'serviceReplyBuffer' }, getBuffer: () => data }))
    }
    ;(window.chrome ??= {}).webview = {
      addEventListener: (...args) => listeners.addEventListener(...args),
      removeEventListener: (...args) => listeners.removeEventListener(...args),
      releaseBuffer() {},
      postMessage({ id, action }) { setTimeout(() => listeners.dispatchEvent(new MessageEvent('message', { data: errors[action] ? { id, error: errors[action] } : { id } })), 0) },
    }
  }
  return `if (window === window.top) {\n(${host})();\n${script}\nwindow.__webviewIsVsto = false; window.__webviewHostIsDark = false;\n}`
}

/** Playwright's own browser, or the one this machine came with; CHROMIUM names another. */
const browserFile = () => process.env.CHROMIUM ?? [chromium.executablePath(), '/opt/pw-browsers/chromium'].find((file) => fs.existsSync(file)) ?? 'chromium'

/** The app started: a browser on the run's own profile, at the app's page, ready for the checks. */
async function startApp(root, run) {
  const port = await freePort(), { port: hostsPort } = hosts.address()
  startProcess('browser', browserFile(), [
    '--headless=new', '--no-sandbox', '--no-first-run', '--no-default-browser-check', '--no-proxy-server', '--window-size=1280,900',
    `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(root, 'profile')}`,
    `--host-resolver-rules=MAP ${APP}:80 127.0.0.1:${hostsPort}, MAP ${SERVICE}:80 127.0.0.1:${hostsPort}`,
    // the app's own (AppViewer.cs)
    `--unsafely-treat-insecure-origin-as-secure=http://${APP}`, '--js-flags=--max_old_space_size=512 --max_semi_space_size=4',
    '--disable-background-networking', '--disable-extensions', '--disable-sync', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-features=IntensiveWakeUpThrottling', '--enable-features=SharedArrayBuffer', 'about:blank'])
  await waitFor('the browser', async () => (await fetch(`http://127.0.0.1:${port}/json/version`)).ok, 30_000, 50)
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  refuseGivenUp(browser)
  try {
    const [context] = browser.contexts()
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await context.addInitScript(bridgeScript())
    const page = context.pages()[0] ?? await context.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    const [consoleErrors] = await Promise.all([readyPage(page, { printsConsole: true }), page.goto(`http://${APP}/index.html`)])
    log('the page is up')
    await run(page, consoleErrors, connector(chromium, port))
  } finally { await browser.close().catch(() => {}) }
}

// ── main ────────────────────────────────────────────────────────────────────
let root = null
async function main() {
  if (scenario === 'page-edge') {
    // a check of its own, without the app: its process says how it went
    await check('page-edge/edge.mjs', () => {
      const edge = spawnSync(process.execPath, ['e2e-hosted/page-edge/edge.mjs'], { cwd: frontendDir, stdio: 'inherit', env: { ...process.env, PAGED_CHROMIUM: browserFile() } })
      if (edge.status !== 0) throw new Error(`it ended with ${edge.status ?? edge.signal ?? edge.error}`)
    })
    return
  }
  if (!built) build()
  root = fs.mkdtempSync(path.join(bin, 'run-'))
  process.env.NOTEBOOK_ARTIFACTS ??= path.join(bin, 'logs', `${asked}-artifacts`)
  await new Promise((resolve) => hosts.listen(0, '127.0.0.1', resolve))
  if (scenario === 'jump-cover') writeLibrary(path.join(root, 'config'))
  await startService(root)
  if (scenario === 'file-editing') {
    const ownFiles = fileEditingScenario({ check, waitFor, root, frontendDir, dataDir: path.join(root, 'data') })
    await startApp(root, (page, consoleErrors) => ownFiles.beforeCrash(page, consoleErrors))
    // the app killed with the service, as a power cut does, then alone; each time started again on the same profile
    await stopProcess('browser')
    await stopProcess('service')
    await startService(root)
    await startApp(root, (page) => ownFiles.afterCrash(page))
    await stopProcess('browser')
    await startApp(root, (page, consoleErrors) => ownFiles.afterSecondCrash(page, consoleErrors, { closeApp: null }))      // no window of the app here
    return
  }
  const runScenario = () => startApp(root, (page, consoleErrors, connectAgain) => (TIMED[scenario] ?? EDITOR_SCENARIOS[scenario])({ page, check, waitFor, root, log, consoleErrors, connectAgain, closeByX: (title) => closeByX(page, title), part: notebookPart, localFileHost,
    // the service as one that does not answer: it stands still, its connections open
    holdService: (isHeld) => { for (const one of started) if (one.name === 'service' && isRunning(one)) one.child.kill(isHeld ? 'SIGSTOP' : 'SIGCONT') },
    /** The service ended as a crash ends it, and `before` later another one in its place, as the app starts one. */
    serviceDies: async (before = async () => {}) => { await stopProcess('service'); await before(); await startService(root) },
    serviceErrors: () => started.filter((one) => one.name === 'service').map((one) => one.errors).join('') }))
  if (scenario === 'pdf-unsaved') await runAgainAfterHang(runScenario, () => stopProcess('browser'))
  else await runScenario()
}

let isOver = false
function teardown() {
  if (isOver) return
  isOver = true
  for (const one of started) if (isRunning(one)) one.child.kill('SIGKILL')
  if (root && keep) log(`kept ${root}`)
  else if (root) {
    // (a process of the browser may still be writing its profile: the results are told all the same)
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) } catch (error) { log(`left behind, not deleted: ${root} (${error.code})`) }
  }
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { teardown(); process.exit(1) })

let exitCode = 1
try {
  await main()
  exitCode = results.length && results.every((one) => one.ok) ? 0 : 1
} catch (error) { log(`ERROR ${error.stack ?? error}`) }
teardown()
const count = (is) => results.filter(is).length
log(`${asked}: ${count((one) => one.ok && !one.notChecked)} passed, ${count((one) => !one.ok)} failed, ${count((one) => one.notChecked)} not checked. The whole log: ${logFile}`)
for (const one of results) if (!one.ok) console.log(`FAIL  ${one.name}  (${one.detail})`)
if (exitCode === 0) console.log('Green on Linux is no proof before a landing: that is notebook-live.yml on Windows.')
process.exit(exitCode)
