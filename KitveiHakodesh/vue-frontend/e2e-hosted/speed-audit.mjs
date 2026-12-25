#!/usr/bin/env node
/**
 * Speed rig (issue #403): the REAL desktop app, built at several commits, started and searched in turns
 * on one machine, so every number has a before and an after from the same run.
 *
 *   node e2e-hosted/speed-audit.mjs --side base=<app folder> --side head=<app folder>
 *        [--rounds 7] [--docs <folder of user files>] [--work <folder>]
 *
 * An <app folder> is a Release build output of KitveiHakodeshDesktopApp built with VITE_KH_TEST_HOOKS=1
 * (the page's __khTest hook) and its own KitveiHakodeshService beside it. The library is wherever the
 * service finds it (the workflow puts Otzaria's seforim.db in Otzaria's own folder).
 *
 * Each side gets its own app root (KHS_APP_ROOT: indexes, logs) and browser profile under --work. The
 * host runs the real startup path (KH_TEST_FULL_START=1) with DevTools on a free port; the host starts
 * its service itself, as for a user.
 *
 * Startup (per launch, nothing running before it; host, service and browser are ended after it):
 *   spawn -> host main -> service pipe -> browser environment -> webview -> navigate -> page loaded
 *   -> bundle ran (kh:main) -> mounted -> appReady -> contentReady (the snapshot goes: first usable UI).
 *   Host stages come from logs/pdf-open.log ("startup ... at N ms" since process start), the service pipe
 *   from polling \\.\pipe\, page stages from performance marks. DevTools attaches only after contentReady.
 * Searches (one launch per side and turn, after startup settles):
 *   - home quick search, TYPED into the home box (input events 90 ms apart): final rows painted after the
 *     last keystroke; and the same op (globalSearch) called directly, with the service's per-source times;
 *   - book catalog page search (catalogSearch), catalog TOC search (catalogTocSearch);
 *   - library full-text search: typed into the search page + Enter, first result row painted; and the
 *     stream (ftsSearchStream): first frame with hits, last frame;
 *   - full-text search with expansion (word+ inflections, word= synonyms);
 *   - user space quick search (userSpaceSearch) and indexed folder text search (userSpaceFolderIndexSearchStream);
 *   - dictionary lookup (dictLookup);
 *   - after 150 s idle: home quick search and full-text search again.
 * Book view (what the reader sees; times from the action to the text drawn in its window):
 *   - open a book (the openTab a result or catalog click makes) -> its lines on screen;
 *   - click a line (a real mouse click) -> its commentaries on screen;
 *   - the full-text search page opened -> its search box on screen;
 *   - a start with the last session's book restored (desktop and Word pane): spawn -> lines, -> commentaries.
 * Book view scrolling (phase bookscroll, no times): the wheel, a selection scrolled away from and back to, the zoom and a change of every line's
 *   height leave no blank window and keep the reader's line. SCROLL lines; a check that fails on the last side fails the run unless it fails on the first too.
 * Output: RESULT lines (median, quartiles, samples) and one TABLE at the end.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { chromium } from 'playwright'
import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping'

const argv = process.argv.slice(2)
const options = (name) => argv.flatMap((a, i) => (a === name ? [argv[i + 1]] : []))
const option = (name, fallback) => options(name)[0] ?? fallback
const sides = options('--side').map((s) => { const [name, dir] = s.split('='); return { name, dir: path.resolve(dir) } })
if (sides.length === 0) throw new Error('--side name=<app folder> is required')
const rounds = Number(option('--rounds', '7'))
/** Which parts to run (default startup,wordpane,book,search; also bookscroll). */
const phases = new Set(option('--phases', 'startup,wordpane,book,search').split(','))
const work = path.resolve(option('--work', 'C:\\speed-rig'))
const docs = option('--docs', null)
const idleSeconds = Number(option('--idle', '150'))

const log = (msg) => console.log(`[speed ${new Date().toISOString().slice(11, 23)}] ${msg}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const samples = {} // metric -> side -> number[]
const record = (metric, side, value) => {
  if (value == null || Number.isNaN(value)) return
  ;((samples[metric] ??= {})[side] ??= []).push(value)
  log(`  ${metric} | ${side} | ${value.toFixed(0)} ms`)
}

async function waitFor(what, fn, timeoutMs = 60_000, stepMs = 200) {
  const end = Date.now() + timeoutMs
  let last
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last } catch (e) { last = e }
    await sleep(stepMs)
  }
  throw new Error(`timed out waiting for ${what}${last instanceof Error ? ': ' + last.message : ''}`)
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.unref(); s.on('error', reject)
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
  })
}

const PIPE = 'kitveihakodesh'
const pipeUp = () => { try { return fs.readdirSync('\\\\.\\pipe\\').some((n) => n.toLowerCase() === PIPE) } catch { return false } }

function killAll() {
  for (const image of ['KitveiHakodeshService.exe', 'msedgewebview2.exe'])
    spawnSync('taskkill', ['/F', '/T', '/IM', image], { stdio: 'ignore' })
  for (const s of sides) {
    const exe = hostExe(s)
    spawnSync('taskkill', ['/F', '/T', '/IM', path.basename(exe)], { stdio: 'ignore' })
  }
}

function hostExe(side) {
  const exe = fs.readdirSync(side.dir).find((n) => n.endsWith('.exe') && !n.includes('vshost') && !n.startsWith('KitveiHakodeshService'))
  if (!exe) throw new Error(`no host exe in ${side.dir}`)
  return path.join(side.dir, exe)
}

const appRootOf = (side) => path.join(work, side.name, 'app-root')
const startupLogOf = (side) => path.join(appRootOf(side), 'logs', 'pdf-open.log')

/** Starts the host as a user does (nothing running before), returns the spawn time and the DevTools port. */
async function launch(side, wordPane = false, extraEnv = {}) {
  killAll()
  await waitFor('no service pipe before a launch', async () => !pipeUp(), 20_000, 100)
  const port = await freePort()
  const env = {
    ...process.env,
    KH_TEST_CDP_PORT: String(port),
    KH_TEST_PROFILE_DIR: path.join(work, side.name, 'profile'),
    KH_TEST_FULL_START: '1',
    KHS_APP_ROOT: appRootOf(side),
    // The Word pane's start: the viewer brings up the browser and the service itself.
    ...(wordPane ? { KH_TEST_WORD_PANE: '1' } : {}),
    ...extraEnv,
  }
  const exe = hostExe(side)
  const logBefore = fs.existsSync(startupLogOf(side)) ? fs.statSync(startupLogOf(side)).size : 0
  const t0 = Date.now()
  const child = spawn(exe, [], { cwd: side.dir, env, stdio: 'ignore', detached: false })
  return { side, child, port, t0, logBefore }
}

/** The host's "startup <stage> at N ms" lines written since this launch. */
function hostStages(run) {
  const file = startupLogOf(run.side)
  if (!fs.existsSync(file)) return {}
  const fd = fs.openSync(file, 'r')
  const size = fs.fstatSync(fd).size
  const buf = Buffer.alloc(Math.max(0, size - run.logBefore))
  fs.readSync(fd, buf, 0, buf.length, run.logBefore)
  fs.closeSync(fd)
  const out = {}
  for (const m of buf.toString('utf8').matchAll(/\[startup\] (.+?) at (-?\d+) ms/g)) if (!(m[1] in out)) out[m[1]] = Number(m[2])
  return out
}

async function attach(run) {
  await waitFor('DevTools endpoint', async () => (await fetch(`http://127.0.0.1:${run.port}/json/version`)).ok, 90_000, 200)
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${run.port}`)
  // The app's windows are about:blank popups rewritten by document.open(), which gives them the page's own URL:
  // the page itself is the one with no opener (and the only one holding the test hooks).
  const page = await waitFor('app page with test hooks', async () => {
    for (const p of browser.contexts().flatMap((c) => c.pages()).filter((p) => p.url().includes('kitveihakodesh-app')))
      if (await p.evaluate(() => !window.opener && !!window.__khTest).catch(() => false)) return p
    return null
  }, 60_000)
  return { browser, page }
}

/** One launch timed stage by stage, everything relative to the spawn. */
async function timeStartup(side, wordPane = false, extraEnv = {}, label = null) {
  const run = await launch(side, wordPane, extraEnv)
  const stage = label ?? (wordPane ? 'word pane: ' : 'startup: ')
  let pipeAt = null
  const pipePoll = (async () => { while (pipeAt == null && Date.now() - run.t0 < 60_000) { if (pipeUp()) pipeAt = Date.now() - run.t0; else await sleep(10) } })()
  await waitFor('contentReady in the host log', async () => 'page contentReady' in hostStages(run), 120_000, 25)
  await pipePoll
  const host = hostStages(run)
  const { browser, page } = await attach(run)
  try {
    const p = await page.evaluate(() => {
      const mark = (n) => performance.getEntriesByName(n)[0]?.startTime ?? null
      const rpc = performance.getEntriesByType('resource').filter((e) => e.name.includes('kitvei-service'))
      return {
        timeOrigin: performance.timeOrigin,
        main: mark('kh:main'), mounted: mark('kh:mounted'), contentReady: mark('kh:contentReady'),
        firstReply: rpc.length ? Math.min(...rpc.map((e) => e.responseEnd)) : null,
        startupCalls: rpc.filter((e) => e.startTime < (mark('kh:contentReady') ?? Infinity)).length,
        calls: window.__khStartupCalls ?? [],
      }
    })
    const page0 = p.timeOrigin - run.t0 // the page's navigation start, from the spawn
    const at = (v) => (v == null ? null : page0 + v)
    record(stage + 'host main', side.name, host['main'])
    record(stage + 'service pipe listening', side.name, pipeAt)
    record(stage + 'browser environment ready', side.name, host['browser environment ready'])
    record(stage + 'webview ready', side.name, host['webview ready'])
    record(stage + 'navigate', side.name, host['navigate'])
    record(stage + 'page loaded (html)', side.name, host['page loaded'])
    record(stage + 'bundle ran (kh:main)', side.name, at(p.main))
    record(stage + 'mounted', side.name, at(p.mounted))
    record(stage + 'first service reply', side.name, at(p.firstReply))
    record(stage + 'first usable UI (contentReady)', side.name, at(p.contentReady))
    record(stage + 'service calls before contentReady (count)', side.name, p.startupCalls)
    // Each call the startup made before contentReady (ms from navigation, duration), and per op its time.
    console.log(`CALLS ${stage}${side.name} (page timeOrigin ${Math.round(p.timeOrigin)} Unix ms): ` + p.calls.map((c) => `${c.op}@${c.at}+${c.ms}`).join(' '))
    for (const c of p.calls) record(stage + 'call ' + c.op + ' (ms)', side.name, c.ms)
  } finally {
    await browser.close().catch(() => {})
    killAll()
  }
}

/**
 * One launch with a Chromium trace from the moment DevTools answers until contentReady: per service call
 * (kitvei-service) when the page sent it, when the response started and ended (ms from the app page's navigation
 * start); and what the page's main thread did between navigation and contentReady (busy ms per 100 ms, the
 * heaviest event kinds by own time). Printed as TRACE lines.
 */
async function traceStartup(side) {
  const run = await launch(side)
  await waitFor('DevTools endpoint', async () => (await fetch(`http://127.0.0.1:${run.port}/json/version`)).ok, 90_000, 20)
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${run.port}`)
  const cdp = await browser.newBrowserCDPSession()
  const events = []
  cdp.on('Tracing.dataCollected', (e) => { for (const ev of e.value) events.push(ev) })
  const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r))
  await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: [
    'devtools.timeline', 'disabled-by-default-devtools.timeline', 'loading', 'blink.user_timing', 'toplevel', 'v8', 'netlog', 'disabled-by-default-netlog',
    'disabled-by-default-v8.compile', 'v8.execute', 'blink', 'blink.resource', 'renderer.scheduler', 'disabled-by-default-renderer.scheduler',
    'disabled-by-default-loading', 'navigation', 'benchmark', 'disabled-by-default-toplevel.flow', 'ipc', 'mojom',
    'disabled-by-default-v8.cpu_profiler'] } })
  const startedAt = Date.now() - run.t0
  try {
    await waitFor('contentReady in the host log', async () => 'page contentReady' in hostStages(run), 120_000, 25)
    await sleep(300)
    await cdp.send('Tracing.end')
    await Promise.race([done, sleep(30_000).then(() => log(`TRACE ${side.name}: trace did not complete in 30 s; analysing what arrived`))])
  } finally {
    await browser.close().catch(() => {})
    killAll()
  }
  // The app page's renderer: the process whose main thread loaded index.html from kitveihakodesh-app.
  const sends = events.filter((e) => e.name === 'ResourceSendRequest')
  const doc = sends.find((e) => /kitveihakodesh-app\/index\.html/.test(e.args?.data?.url ?? ''))
  if (!doc) { log(`TRACE ${side.name}: no index.html request in the trace (tracing began ${startedAt} ms after spawn)`); return }
  const pid = doc.pid, tid = doc.tid, t0 = doc.ts
  const ms = (ts) => Math.round((ts - t0) / 1000)
  const ready = events.find((e) => e.pid === pid && e.name === 'kh:contentReady')
  const end = ready ? ready.ts : events.reduce((m, e) => (e.pid === pid && e.ts > m ? e.ts : m), t0)
  log(`TRACE ${side.name}: tracing began ${startedAt} ms after spawn; contentReady ${ready ? ms(ready.ts) : '?'} ms after index.html was requested`)
  // Service calls: send -> response -> finish, by requestId.
  const byId = new Map()
  for (const e of events) {
    const d = e.args?.data
    if (!d?.requestId) continue
    if (e.name === 'ResourceSendRequest' && /kitvei-service/.test(d.url ?? '')) byId.set(d.requestId, { url: d.url.replace(/^.*kitvei-service/, ''), send: e.ts })
    const r = byId.get(d.requestId)
    if (!r) continue
    if (e.name === 'ResourceReceiveResponse') r.resp = e.ts
    if (e.name === 'ResourceFinish') r.fin = e.ts
  }
  const calls = [...byId.values()].filter((r) => r.send <= end).sort((a, b) => a.send - b.send)
  log(`TRACE ${side.name}: service calls (sent -> response -> finished, ms from index.html request):`)
  for (const r of calls) log(`TRACE   ${r.url.slice(0, 50)} sent ${ms(r.send)} response ${r.resp ? ms(r.resp) : '?'} finished ${r.fin ? ms(r.fin) : '?'}`)
  // Main thread: busy time per 100 ms (top-level tasks) and the heaviest event kinds by own time.
  const main = events.filter((e) => e.pid === pid && e.tid === tid && e.ph === 'X' && e.ts >= t0 && e.ts <= end)
  // One task kind only: RunTask (devtools.timeline) nests inside ThreadControllerImpl::RunTask (toplevel).
  const top = main.filter((e) => e.name === 'ThreadControllerImpl::RunTask')
  const tasks = top.length ? top : main.filter((e) => e.name === 'RunTask')
  const buckets = new Map()
  for (const e of tasks) { const b = Math.floor(ms(e.ts) / 100) * 100; buckets.set(b, (buckets.get(b) ?? 0) + (e.dur ?? 0) / 1000) }
  log(`TRACE ${side.name}: main thread busy ms per 100 ms: ` + [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([b, v]) => `${b}:${Math.round(v)}`).join(' '))
  // V8 code cache: per script compile, whether a cached compile was consumed (second runs should) and ms spent.
  const compiles = events.filter((e) => e.pid === pid && /^v8\.(compile|compileModule|produceCache|produceModuleCache)$/.test(e.name) && e.ts <= end)
  for (const e of compiles) {
    const d = e.args?.data ?? e.args ?? {}
    log(`CACHE ${side.name}: ${e.name} ${Math.round((e.dur ?? 0) / 100) / 10} ms ${String(d.url ?? d.fileName ?? '').replace(/^.*\//, '').slice(0, 40)}`
      + ` consume=${d.cacheConsumeOptions ?? d.consumeCacheOption ?? '-'} consumed=${d.consumedCacheSize ?? '-'} rejected=${d.cacheRejected ?? '-'} produced=${d.producedCacheSize ?? '-'} notCached=${d.notCachedReason ?? '-'}`)
  }
  const lazyMs = main.filter((e) => e.name === 'V8.CompileCode' || e.name === 'V8.CompileLazy').reduce((s, e) => s + (e.dur ?? 0) / 1000, 0)
  log(`CACHE ${side.name}: ${compiles.length} script compiles; lazy function compile ${Math.round(lazyMs)} ms on the main thread`)
  const own = new Map()
  const sorted = main.slice().sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0))
  const stack = []
  for (const e of sorted) {
    while (stack.length && stack.at(-1).ts + (stack.at(-1).dur ?? 0) <= e.ts) stack.pop()
    if (stack.length) own.set(stack.at(-1).name, (own.get(stack.at(-1).name) ?? 0) - (e.dur ?? 0))
    own.set(e.name, (own.get(e.name) ?? 0) + (e.dur ?? 0))
    stack.push(e)
  }
  // The long tasks (over 50 ms): where they were posted from, and their heaviest work inside.
  for (const t of tasks.filter((e) => (e.dur ?? 0) > 50_000)) {
    const inner = new Map()
    for (const e of main) if (e !== t && e.ts >= t.ts && e.ts + (e.dur ?? 0) <= t.ts + t.dur) inner.set(e.name, (inner.get(e.name) ?? 0) + (e.dur ?? 0))
    const a = t.args ?? {}
    const from = a.src_func ? `${a.src_file ?? ''}:${a.src_func}` : JSON.stringify(a).slice(0, 160)
    log(`TRACE ${side.name}: long task at ${ms(t.ts)} ms, ${Math.round(t.dur / 1000)} ms, from ${from}; inside: ` +
      [...inner.entries()].sort((x, y) => y[1] - x[1]).slice(0, 10).map(([n, v]) => `${n} ${Math.round(v / 1000)}`).join(', '))
  }
  log(`TRACE ${side.name}: heaviest main-thread work (own ms): ` + [...own.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([n, v]) => `${n} ${Math.round(v / 1000)}`).join(', '))
  profileStartup(side, events, pid, t0, end, ms)
}

/**
 * The page's JS by self time between index.html and contentReady, from V8's sampling profiler in the trace
 * (Profile / ProfileChunk events), mapped to source files and functions through the build's hidden source maps
 * (the rig's build writes them, vite.config.ts). Printed as PROFILE lines.
 */
function profileStartup(side, events, pid, t0, end, ms) {
  const profiles = new Map()   // profile id -> { nodes: Map(id -> node), samples: [[nodeId, ts]] }
  for (const e of events) {
    if (e.pid !== pid || (e.name !== 'Profile' && e.name !== 'ProfileChunk')) continue
    let p = profiles.get(e.id)
    if (!p) profiles.set(e.id, p = { nodes: new Map(), samples: [], time: 0 })
    const d = e.args?.data ?? {}
    if (e.name === 'Profile') { p.time = d.startTime ?? e.ts; continue }
    for (const n of d.cpuProfile?.nodes ?? []) p.nodes.set(n.id, n)
    const ids = d.cpuProfile?.samples ?? [], deltas = d.timeDeltas ?? []
    for (let i = 0; i < ids.length; i++) { p.time += deltas[i] ?? 0; p.samples.push([ids[i], p.time]) }
  }
  const maps = new Map()
  const sourceOf = (url, line, column) => {
    const m = /\/(assets\/[^/?#]+\.js)/.exec(url ?? '')
    if (!m) return null
    if (!maps.has(m[1])) {
      let tm = null
      try { tm = new TraceMap(fs.readFileSync(path.join(side.dir, 'KitveiHakodesh', m[1] + '.map'), 'utf8')) } catch { /* no map */ }
      maps.set(m[1], tm)
    }
    const tm = maps.get(m[1])
    if (!tm) return { file: m[1], name: null }
    const o = originalPositionFor(tm, { line: line + 1, column })
    return o.source ? { file: o.source.replace(/^.*?(src\/|node_modules\/)/, '$1'), name: o.name } : { file: m[1], name: null }
  }
  const byFile = new Map(), byFunction = new Map()
  let total = 0
  for (const p of profiles.values()) {
    p.samples.sort((a, b) => a[1] - b[1])
    for (let i = 0; i + 1 < p.samples.length; i++) {
      const [id, ts] = p.samples[i]
      if (ts < t0 || ts > end) continue
      const dt = p.samples[i + 1][1] - ts
      const n = p.nodes.get(id)
      const cf = n?.callFrame ?? {}
      const src = cf.url ? sourceOf(cf.url, cf.lineNumber ?? 0, cf.columnNumber ?? 0) : null
      const file = src?.file ?? (cf.functionName || '(native)')
      const fn = `${src?.name || cf.functionName || '(anonymous)'} @ ${file}`
      byFile.set(file, (byFile.get(file) ?? 0) + dt)
      byFunction.set(fn, (byFunction.get(fn) ?? 0) + dt)
      total += dt
    }
  }
  if (!total) { log(`PROFILE ${side.name}: no CPU samples in the trace`); return }
  const top = (m, k) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map(([n, v]) => `${Math.round(v / 1000)} ${n}`)
  log(`PROFILE ${side.name}: ${Math.round(total / 1000)} ms sampled up to contentReady (${ms(end)} ms)`)
  for (const l of top(byFile, 25)) log(`PROFILE ${side.name} file: ${l}`)
  for (const l of top(byFunction, 30)) log(`PROFILE ${side.name} fn: ${l}`)
}

/**
 * Round trip of the two page -> host channels, both answered by the host with no work (test-mode echoes):
 * WebView2 request interception (POST http://kitvei-service/khs-ping, what service calls use today) and
 * postMessage (window.__webviewAction('khPing')); with a service 'ping' over the relay for reference.
 * 50 one after another, then 20 at once, after startup has settled.
 */
async function channelRoundTrips(side) {
  const run = await launch(side)
  try {
    await waitFor('contentReady in the host log', async () => 'page contentReady' in hostStages(run), 120_000, 25)
    const { browser, page } = await attach(run)
    try {
      await sleep(3_000)
      const r = await page.evaluate(async () => {
        const ways = {
          'interception echo (fetch /khs-ping)': () => fetch('http://kitvei-service/khs-ping', { method: 'POST' }).then((x) => x.text()),
          'postMessage echo (khPing)': () => window.__webviewAction('khPing', {}),
          'service ping over the relay': () => window.__khTest.serviceCall('ping', {}),
        }
        const out = {}
        for (const [name, f] of Object.entries(ways)) {
          for (let i = 0; i < 5; i++) await f() // warm up
          const seq = []
          for (let i = 0; i < 50; i++) { const t = performance.now(); await f(); seq.push(performance.now() - t) }
          const t = performance.now()
          await Promise.all(Array.from({ length: 20 }, () => f()))
          out[name] = { seq, burst: performance.now() - t }
        }
        return out
      })
      for (const [name, v] of Object.entries(r)) {
        for (const x of v.seq) record(`channel: ${name}, one call (ms)`, side.name, x)
        record(`channel: ${name}, 20 at once, all answered (ms)`, side.name, v.burst)
      }
    } finally { await browser.close().catch(() => {}) }
  } finally { killAll() }
}

// ── page-side helpers (run inside the page) ─────────────────────────────────
const call = (page, op, args) => page.evaluate(async ([o, a]) => {
  const t = performance.now()
  const r = await window.__khTest.serviceCall(o, a)
  return { ms: performance.now() - t, r }
}, [op, args])

async function stream(page, op, args) {
  return page.evaluate(async ([o, a]) => {
    const t = performance.now()
    let first = null, frames = 0, hits = 0
    for await (const f of window.__khTest.serviceStream(o, a)) {
      frames++
      const n = f.results?.length ?? (f.chunks ?? []).reduce((s, c) => s + c.count, 0)
      if (n > 0 && first == null) first = performance.now() - t
      hits += n
      if (f.error) throw new Error(f.error)
      if (f.done) break
    }
    return { first, all: performance.now() - t, frames, hits }
  }, [op, args])
}

/** Opens a tab on `route`, waits until its `inputSelector` shows in one of the app's windows. */
async function openRoute(page, route, inputSelector) {
  await page.evaluate((r) => window.__khTest.tabStore.openTab({ route: r, title: r }), route)
  await waitFor(`${route} input`, () => page.evaluate((sel) => window.__khTest.allHostWindows().some((w) => [...w.document.querySelectorAll(sel)].some((e) => e.offsetParent)), inputSelector), 30_000)
}

/**
 * Types `text` into the visible `inputSelector` (input events `gapMs` apart, as a person types), then waits
 * until the rows under `listSelector` stop changing for `quietMs`. Returns ms from the last keystroke to the
 * last change of the rows (0 = the rows were final already), and ms from the first keystroke to the first row.
 */
const typeAndWatch = (page, a) => page.evaluate(async ({ inputSelector, listSelector, rowSelector, text, gapMs, quietMs, enter }) => {
  const sleepIn = (ms) => new Promise((r) => setTimeout(r, ms))
  let input = null, doc = null
  for (const w of window.__khTest.allHostWindows()) {
    const el = [...w.document.querySelectorAll(inputSelector)].find((e) => e.offsetParent)
    if (el) { input = el; doc = w.document; break }
  }
  if (!input) throw new Error('no visible ' + inputSelector)
  const view = doc.defaultView
  const setValue = (v) => {
    input.value = v
    input.dispatchEvent(new view.InputEvent('input', { bubbles: true, inputType: 'insertText', data: v.slice(-1) }))
  }
  input.focus()
  setValue('')
  await sleepIn(800)
  let lastChange = 0, firstRow = null
  const inList = (n) => { const el = n.nodeType === 1 ? n : n.parentElement; return !!el?.closest?.(listSelector) }
  const obs = new view.MutationObserver((muts) => {
    if (!muts.some((m) => inList(m.target))) return
    const now = performance.now()
    lastChange = now
    if (firstRow == null && doc.querySelector(rowSelector)) firstRow = now
  })
  obs.observe(doc.body, { subtree: true, childList: true, characterData: true, attributes: true })
  // the page's service calls ("[service] -> op") with their start time, to see what runs before the first row
  const sent = []
  const debug = console.debug
  console.debug = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('[service] ')) sent.push([performance.now(), args[0].slice(10)]); return debug.apply(console, args) }
  const t0 = performance.now()
  let lastKey = t0
  if (gapMs > 0) for (let i = 1; i <= text.length; i++) { setValue(text.slice(0, i)); lastKey = performance.now(); if (i < text.length) await sleepIn(gapMs) }
  else { setValue(text); lastKey = performance.now() }
  if (enter) input.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }))
  const end = performance.now() + 60_000
  while (performance.now() < end && (performance.now() - Math.max(lastChange, lastKey) < quietMs || !doc.querySelector(rowSelector))) await sleepIn(25)
  obs.disconnect()
  console.debug = debug
  const rows = doc.querySelectorAll(rowSelector).length
  if (!rows) throw new Error('no rows for ' + text)
  const from = enter ? lastKey : t0
  const calls = sent.filter(([t]) => t >= from && (firstRow == null || t <= firstRow)).map(([t, what]) => `${Math.round(t - from)} ${what}`)
  return { final: Math.max(0, lastChange - lastKey), firstRow: firstRow == null ? null : firstRow - from, rows, calls }
}, a)

// Queries: book names, addresses, words. Distinct per repetition, the same list on every side.
const HOME_QUERIES = ['ברכות', 'שולחן ערוך', 'משנה ברורה', 'רמבם הלכות', 'בראשית', 'חפץ חיים', 'מסילת ישרים']
const FTS_QUERIES = ['אמר רבי יוחנן', 'שבת', 'משה', 'תשובה', 'קידוש השם', 'בית המקדש', 'אהבת ישראל']
const FTS_EXPANSION = ['ברכה+', 'שמחה=', 'הלך+', 'אמונה=']
const USER_QUERIES = ['תורה', 'שבת', 'table', 'picture', 'document', 'chapter', 'footnote']
const DICT_WORDS = ['אב', 'בית', 'שלום', 'נפש', 'דרך', 'חסד', 'אמת']

/** One measurement; a failure is logged and the run goes on (the metric just has no sample). */
async function attempt(what, fn, limitMs = 300_000) {
  let timer
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no end in ${limitMs} ms`)), limitMs) })
  try { await Promise.race([fn(), limit]) } catch (e) { log(`  FAILED ${what}: ${String(e.message ?? e).split('\n')[0]}`) } finally { clearTimeout(timer) }
}

const HOME_BOX = { inputSelector: '.home-search-bar__field', listSelector: '.global-search-dropdown__list', rowSelector: '.global-search-dropdown__list .global-search-dropdown__item', gapMs: 90, quietMs: 1500 }
const FTS_ARGS = (query) => ({ query, maxWordDistance: 10, requireOrdered: false, contextWords: 12, resumeAfterLineId: 0 })
const GLOBAL_ARGS = (q) => ({ query: q, fileQuery: q, localFolder: '', segmentOrder: [0, 1, 2, 3], segmentMask: 0 })

// ── book view: what the reader sees ─────────────────────────────────────────
const BOOK_LINE = '.lines-content .line'
const COMMENTARY_LINE = '.commentary-view .scroller-host .line'
const BOOKS = ['ברכות', 'בראשית', 'משנה ברורה', 'רמבם הלכות']

/**
 * In the page: resolves with performance.now() when an element matching `selector` with text shows in one of the
 * app's windows and its text is not `notText` (5 ms checks; the page's timers run unthrottled). `atStart` = it was
 * there at the first check (then the time is only an upper bound).
 */
const waitDrawn = (page, selector, notText = null, timeoutMs = 60_000) => page.evaluate(([sel, not, limit]) => new Promise((resolve, reject) => {
  const t0 = performance.now()
  let first = true
  const check = () => {
    for (const w of window.__khTest.allHostWindows()) {
      for (const e of w.document.querySelectorAll(sel)) {
        const text = (e.textContent ?? '').trim()
        if (text && e.offsetParent && text !== not) { resolve({ at: performance.now(), atStart: first, text }); return }
      }
    }
    first = false
    if (performance.now() - t0 > limit) reject(new Error(`${sel} not drawn in ${limit} ms`))
    else setTimeout(check, 5)
  }
  check()
}), [selector, notText, timeoutMs])

const firstText = (page, selector) => page.evaluate((sel) => {
  for (const w of window.__khTest.allHostWindows()) for (const e of w.document.querySelectorAll(sel)) { const t = (e.textContent ?? '').trim(); if (t && e.offsetParent) return t }
  return null
}, selector)

async function bookIdOf(page, title) {
  const r = await call(page, 'catalogSearch', { query: title, categoryIds: [], firstRows: 1 })
  const id = r.r.firstRows?.[0]?.bookId
  if (!id) throw new Error(`no book for ${title}: ${JSON.stringify(r.r.catalog ?? r.r).slice(0, 300)}`)
  return id
}

/** The app window (Playwright page) that draws `selector`, and the screen point on the text of its `n`th match. */
async function textPoint(browser, page, selector, n) {
  // the windows the app draws in (allHostWindows), marked so their Playwright pages can be told apart
  await page.evaluate(() => { for (const w of window.__khTest.allHostWindows()) w.__khRigWindow = true })
  for (const pg of browser.contexts().flatMap((c) => c.pages())) {
    const pt = await pg.evaluate(([sel, i]) => {
      if (!window.__khRigWindow) return null
      // lines with text inside the window's visible area (a click outside it reaches nothing)
      const lines = [...document.querySelectorAll(sel)].filter((e) => {
        if (!(e.textContent ?? '').trim() || !e.offsetParent) return false
        const r = e.getBoundingClientRect()
        return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth
      })
      const line = lines[Math.min(i, lines.length - 1)]
      if (!line) return null
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        if (!t.textContent.trim()) continue
        const range = document.createRange(); range.setStart(t, 0); range.setEnd(t, Math.min(2, t.textContent.length))
        const r = range.getBoundingClientRect()
        if (r.width > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      }
      return null
    }, [selector, n]).catch(() => null)
    if (pt) return { pg, pt }
  }
  throw new Error(`no text of ${selector} on screen`)
}

/** Clicks the `n`th book line (a real mouse click in its window); ms from the click to new commentary text drawn. */
async function clickLineForCommentary(browser, page, n) {
  const before = await firstText(page, COMMENTARY_LINE)
  const { pg, pt } = await textPoint(browser, page, BOOK_LINE, n)
  const clicked = page.evaluate(() => new Promise((resolve) => {
    for (const w of window.__khTest.allHostWindows()) w.addEventListener('mousedown', () => resolve(performance.now()), { once: true, capture: true })
  }))
  await pg.mouse.click(pt.x, pt.y)
  const t0 = await Promise.race([clicked, new Promise((_, reject) => setTimeout(() => reject(new Error('the click reached no app window')), 10_000))])
  const drawn = await waitDrawn(page, COMMENTARY_LINE, before, 30_000)
  return drawn.at - t0
}

/**
 * Book view as a reader uses it: open a book (the same openTab a search result or catalog click makes) until its
 * lines are on screen, then click lines until their commentaries are on screen; the full-text search page opened
 * until its box shows. Leaves ברכות open with a line chosen and the commentary panel shown, for the restored start.
 */
async function bookSession(side) {
  coldDisk()
  const run = await launch(side)
  await waitFor('contentReady', async () => 'page contentReady' in hostStages(run), 120_000, 50)
  const { browser, page } = await attach(run)
  // the page's own "[service] <- op N ms" lines, printed after each timed step: which calls the wait was made of
  // Each as "op start-end ms" from the step's start (end = when the page logged it, start = end - its time).
  let calls = []
  let stepStart = Date.now()
  page.on('console', (m) => {
    const t = m.text()
    const hit = /^\[service\] <- (\S+) (\d+) ms/.exec(t)
    if (hit) { const end = Date.now() - stepStart; calls.push(`${hit[1]} ${end - Number(hit[2])}-${end}`) }
  })
  const showCalls = (step) => { log(`  BOOKCALL ${side.name} ${step}: ${calls.join(' | ') || '(none)'}`); calls = []; stepStart = Date.now() }
  try {
    await openRoute(page, '/', HOME_BOX.inputSelector)
    const ids = {}
    for (const title of BOOKS) await attempt(`book id ${title}`, async () => { ids[title] = await bookIdOf(page, title) })
    for (const round of [0, 1]) {
      for (const title of [...BOOKS].reverse()) {
        if (!ids[title]) continue
        await attempt(`open ${title}`, async () => {
          await page.evaluate(() => { const s = window.__khTest.tabStore; for (const t of [...s.tabs]) if (t.route === '/book-view') s.closeTab(t.id) })
          await waitFor('no book lines', async () => (await firstText(page, BOOK_LINE)) == null, 10_000, 20)
          calls = []; stepStart = Date.now()
          const t0 = await page.evaluate(([id, title]) => { const t = performance.now(); window.__khTest.tabStore.openTab({ route: '/book-view', title, bookId: id }); return t }, [ids[title], title])
          const drawn = await waitDrawn(page, BOOK_LINE)
          record(`book view: open a book -> lines on screen${round === 0 ? ' (first open, cold disk)' : ''}`, side.name, drawn.at - t0)
          showCalls(`open ${title} ${(drawn.at - t0).toFixed(0)} ms`)
          if (!(await page.evaluate(() => window.__khTest.allHostWindows().some((w) => w.document.querySelector('.commentary-view'))))) {
            await page.evaluate(() => window.__khTest.bookViewStore.toggleCommentaryPanel('bottom'))
            await waitFor('commentary panel', () => page.evaluate(() => window.__khTest.allHostWindows().some((w) => w.document.querySelector('.commentary-view'))), 10_000, 20)
          }
          for (const n of [2, 5]) {
            calls = []; stepStart = Date.now()
            const ms = await clickLineForCommentary(browser, page, n)
            record('book view: click a line -> commentaries on screen', side.name, ms)
            showCalls(`click line ${n} of ${title} ${ms.toFixed(0)} ms`)
          }
        })
      }
    }
    await attempt('full-text search page', async () => {
      const t0 = await page.evaluate(() => { const t = performance.now(); window.__khTest.tabStore.openTab({ route: '/search', title: '/search' }); return t })
      const shown = await page.evaluate(() => new Promise((resolve) => {
        const check = () => window.__khTest.allHostWindows().some((w) => [...w.document.querySelectorAll('.search-input')].some((e) => e.offsetParent)) ? resolve(performance.now()) : setTimeout(check, 5)
        check()
      }))
      record('full-text search page: open -> search box on screen', side.name, shown - t0)
    })
    // the restored start opens ברכות with a line chosen
    await attempt('leave ברכות open', async () => {
      await page.evaluate(() => { const s = window.__khTest.tabStore; for (const t of [...s.tabs]) if (t.route !== '/') s.closeTab(t.id) })
      await page.evaluate(([id]) => window.__khTest.tabStore.openTab({ route: '/book-view', title: 'ברכות', bookId: id }), [ids['ברכות']])
      await waitDrawn(page, BOOK_LINE)
      await clickLineForCommentary(browser, page, 3)
    })
  } finally {
    await browser.close().catch(() => {})
    await closeGracefully(side)
  }
}

/** In the page: every step of the lines' scroller until stop(): scrollTop writes and events, rows mounted and let go, content sizes. */
const watchScroller = () => {
  const viewport = document.querySelector('.lines-content .windowed-scroller-viewport'), content = viewport.querySelector('.windowed-scroller-content')
  const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop'), began = performance.now(), steps = []
  const rows = () => [...content.querySelectorAll('.windowed-scroller-row')].filter((row) => !row.closest('.pinned-out-of-window'))
  const say = (what) => {
    const at = rows(), top = viewport.getBoundingClientRect().top, first = at.find((row) => row.getBoundingClientRect().bottom > top + 2)
    steps.push(`${Math.round(performance.now() - began)} ms ${what}: scrollTop ${scrollTop.get.call(viewport).toFixed(1)} of ${viewport.scrollHeight} - ${viewport.clientHeight}, rows ${at[0]?.dataset.index}-${at.at(-1)?.dataset.index}, top row ${first?.dataset.index} at ${first ? (first.getBoundingClientRect().top - top).toFixed(1) : '-'}, ${first?.offsetHeight} high`)
  }
  Object.defineProperty(viewport, 'scrollTop', { configurable: true, get() { return scrollTop.get.call(this) }, set(to) { say(`write ${to}, before`); scrollTop.set.call(this, to); say(`write ${to}, after`) } })
  const onScroll = () => say('scroll event'), changes = new MutationObserver(() => say('rows changed')), sizes = new ResizeObserver(() => say('content resized'))
  viewport.addEventListener('scroll', onScroll, true); changes.observe(content, { childList: true }); sizes.observe(content)
  window.__rigScroller = { stop() { delete viewport.scrollTop; viewport.removeEventListener('scroll', onScroll, true); changes.disconnect(); sizes.disconnect(); return steps } }
}

/** The book's scroller as drawn: is the window filled from edge to edge with mounted lines, its position, the line at the top and where. */
const bookWindow = (pg) => pg.evaluate(() => {
  const viewport = document.querySelector('.lines-content .windowed-scroller-viewport')
  const box = viewport.getBoundingClientRect()
  const lines = [...viewport.querySelectorAll('.line')].map((e) => ({ text: (e.textContent ?? '').trim().slice(0, 60), box: e.getBoundingClientRect() })).filter((l) => l.box.height > 0)
  const top = lines.find((l) => l.box.bottom > box.top + 2)
  const last = lines[lines.length - 1]
  // (between lines: a paragraph's space; past it a blank)
  let gap = 0
  for (let i = 1; i < lines.length; i++) if (lines[i].box.top < box.bottom && lines[i].box.bottom > box.top) gap = Math.max(gap, lines[i].box.top - lines[i - 1].box.bottom)
  return { at: Math.round(viewport.scrollTop), isFilled: !!top && (viewport.scrollTop < 2 || lines[0].box.top <= box.top + 2) && last.box.bottom >= box.bottom - 2 && gap < 150,
    top: top?.text ?? null, topPx: top ? top.box.top - box.top : 0, mounted: lines.length, selected: getSelection().toString() }
})

/** Scrolling a book as a reader does; every step tells what is wrong, or nothing. Returns the names of the checks that failed. */
async function bookScrollSession(side) {
  const run = await launch(side)
  await waitFor('contentReady', async () => 'page contentReady' in hostStages(run), 120_000, 50)
  const { browser, page } = await attach(run)
  const failures = []
  const check = async (name, body) => {
    let problem
    try { problem = await body() } catch (e) { problem = String(e.message ?? e).slice(0, 300) }
    if (problem) failures.push(name)
    log(`  SCROLL ${side.name} ${problem ? 'FAIL' : 'PASS'} ${name}${problem ? `: ${problem}` : ''}`)
  }
  try {
    await openRoute(page, '/', HOME_BOX.inputSelector)
    // (a first start builds the catalog's index: no book is found before it is there)
    const id = await waitFor('the catalog index', () => bookIdOf(page, BOOKS[0]), 600_000, 1000)
    await page.evaluate(([bookId, title]) => window.__khTest.tabStore.openTab({ route: '/book-view', title, bookId }), [id, BOOKS[0]])
    await waitDrawn(page, BOOK_LINE)
    await sleep(1500)
    const { pg, pt } = await textPoint(browser, page, BOOK_LINE, 3)
    const wheel = async (px, times) => { for (let i = 0; i < times; i++) { await pg.mouse.wheel(0, px); await sleep(30) } await sleep(1000) }
    const show = (w) => JSON.stringify({ ...w, selected: w.selected.length })
    await pg.mouse.move(pt.x, pt.y)
    const start = await bookWindow(pg)
    await check('the wheel, 60 turns down', async () => {
      await wheel(240, 60)
      const now = await bookWindow(pg)
      return now.isFilled && now.at > 0 && now.top !== start.top ? '' : show(now)
    })
    await check('the wheel back up to the first line', async () => {
      await wheel(-600, 60)
      const now = await bookWindow(pg)
      return now.isFilled && now.at < 2 && now.top === start.top ? '' : `${show(now)}, first ${show(start)}`
    })
    await check('a selection stays when it is scrolled away from and back to', async () => {
      const from = (await textPoint(browser, page, BOOK_LINE, 1)).pt, to = (await textPoint(browser, page, BOOK_LINE, 4)).pt
      await pg.mouse.move(from.x, from.y); await pg.mouse.down(); await pg.mouse.move(to.x, to.y, { steps: 12 }); await pg.mouse.up()
      const before = await bookWindow(pg)
      if (before.selected.length < 10) return `selected ${JSON.stringify(before.selected)}`
      await wheel(400, 30)
      const away = await bookWindow(pg)
      await wheel(-600, 40)
      const back = await bookWindow(pg)
      return away.isFilled && back.isFilled && back.selected === before.selected ? '' : `before ${show(before)}, away ${show(away)}, back ${show(back)}`
    })
    await wheel(240, 30)
    // the reader's line keeps its place whether the scroller is told of a resize (the zoom) or not (every line's height)
    const keeps = async (change) => {
      const before = await bookWindow(pg)
      await pg.evaluate(watchScroller)
      await change()
      await sleep(1000)
      const now = await bookWindow(pg), steps = await pg.evaluate(() => window.__rigScroller.stop())
      // every side's, also when it passes: a side that fails is read beside one that does not
      for (const step of steps) log(`    STEP ${side.name} ${step}`)
      return now.isFilled && now.top === before.top && (Math.abs(now.topPx - before.topPx) <= 40) ? '' : `before ${show(before)}, now ${show(now)}`
    }
    const zoom = async (px) => { await pg.keyboard.down('Control'); for (let i = 0; i < 3; i++) { await pg.mouse.wheel(0, px); await sleep(120) } await pg.keyboard.up('Control') }
    await check('zoom in by Ctrl+wheel keeps the line', () => keeps(() => zoom(-120)))
    await check('zoom out by Ctrl+wheel keeps the line', () => keeps(() => zoom(120)))
    await check('higher lines keep the line', () => keeps(() => pg.evaluate(() => { const style = document.createElement('style'); style.id = 'rig-lines'; style.textContent = '.lines-content .line { line-height: 3 !important }'; document.head.append(style) })))
    await check('and the lines as they were', () => keeps(() => pg.evaluate(() => document.getElementById('rig-lines').remove())))
    await check('the wheel after it', async () => { const before = await bookWindow(pg); await wheel(240, 20); const now = await bookWindow(pg); return now.isFilled && now.at > before.at ? '' : show(now) })
  } finally {
    await browser.close().catch(() => {})
    killAll()
  }
  return failures
}

/** Empties Windows' file cache (cold-disk.ps1): each side's first opens read the disk like after a reboot. */
function coldDisk() {
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'cold-disk.ps1')], { encoding: 'utf8' })
  log(`  ${(r.stdout || r.stderr || '').trim()}`)
}

/** Closes the app the way a user does (the window's close, so the session is saved), then makes sure all is gone. */
async function closeGracefully(side) {
  spawnSync('taskkill', ['/T', '/IM', path.basename(hostExe(side))], { stdio: 'ignore' })
  const t0 = Date.now()
  let closed = false
  while (!closed && Date.now() < t0 + 20_000) {
    const r = spawnSync('tasklist', ['/FI', `IMAGENAME eq ${path.basename(hostExe(side))}`], { encoding: 'utf8' })
    closed = !r.stdout.includes(path.basename(hostExe(side)))
    if (!closed) await sleep(250)
  }
  log(`  ${side.name}: ${closed ? `closed itself in ${Date.now() - t0} ms` : 'did not close in 20 s (killed; its session may not be saved)'}`)
  killAll()
}

/** A start with the last session's book restored: ms from the spawn until its lines, then its commentaries, are on screen. */
async function timeBookStartup(side, wordPane = false) {
  const stage = wordPane ? 'word pane, book restored: ' : 'startup, book restored: '
  const run = await launch(side, wordPane)
  // attach as early as the browser allows, so the page is watched while it draws
  const { browser, page } = await attach(run)
  try {
    if (!(await page.evaluate(() => window.__khTest.tabStore.tabs.some((t) => t.route === '/book-view')))) throw new Error('no book tab restored')
    const timeOrigin = await page.evaluate(() => performance.timeOrigin)
    const page0 = timeOrigin - run.t0
    const lines = await waitDrawn(page, BOOK_LINE, null, 120_000)
    const commentary = await waitDrawn(page, COMMENTARY_LINE, null, 60_000).catch(() => null)
    if (lines.atStart) log(`  ${side.name}: lines were drawn before the rig could watch (time is an upper bound)`)
    record(stage + 'lines on screen', side.name, page0 + lines.at)
    if (commentary) record(stage + 'commentaries on screen', side.name, page0 + commentary.at)
    await waitFor('contentReady', async () => 'page contentReady' in hostStages(run), 60_000, 25)
    record(stage + 'snapshot hidden (contentReady)', side.name, hostStages(run)['page contentReady'])
  } finally {
    await browser.close().catch(() => {})
    killAll()
  }
}

async function searchSession(side, docsFolder) {
  const run = await launch(side)
  await waitFor('contentReady', async () => 'page contentReady' in hostStages(run), 120_000, 50)
  const { browser, page } = await attach(run)
  try {
    // the first search right after startup: what a user does first
    await attempt('first home search', async () => {
      await openRoute(page, '/', HOME_BOX.inputSelector)
      const r = await typeAndWatch(page, { ...HOME_BOX, text: 'רשי' })
      record('search: first home search right after startup, final rows after last key (typed)', side.name, r.final)
    })
    await sleep(45_000) // startup's background work (the file index warm-up waits 30 s)
    for (const [i, q] of HOME_QUERIES.entries()) {
      await attempt(`home "${q}"`, async () => {
        const r = await typeAndWatch(page, { ...HOME_BOX, text: q })
        record('search: home quick search, final rows after last key (typed)', side.name, r.final)
        record('search: home quick search, first row after first key (typed)', side.name, r.firstRow)
      })
      await attempt(`globalSearch "${q}"`, async () => {
        const api = await call(page, 'globalSearch', GLOBAL_ARGS(q))
        record('search: globalSearch call', side.name, api.ms)
        record('search: globalSearch service catalog part', side.name, api.r.sourceMs?.[0])
        record('search: globalSearch service HebrewBooks part', side.name, api.r.sourceMs?.[1])
        record('search: globalSearch service files part', side.name, api.r.sourceMs?.[2])
        if (i === 0) log(`  ${side.name} home "${q}": counts ${JSON.stringify(api.r.counts)}`)
      })
      await attempt(`catalogSearch "${q}"`, async () => record('search: catalogSearch call (catalog page)', side.name, (await call(page, 'catalogSearch', { query: q, categoryIds: [], firstRows: 0 })).ms))
      await attempt(`catalogTocSearch "${q}"`, async () => record('search: catalogTocSearch call', side.name, (await call(page, 'catalogTocSearch', { query: q })).ms))
    }
    for (const q of FTS_QUERIES) {
      await attempt(`full-text UI "${q}"`, async () => {
        // a fresh search tab each time: no rows of the last search on screen
        await openRoute(page, '/search', '.search-input')
        const ui = await typeAndWatch(page, { inputSelector: '.search-input', listSelector: 'body', rowSelector: '.result-item .book-title', text: q, gapMs: 0, quietMs: 400, enter: true })
        record('search: full-text, first result row painted after Enter (UI)', side.name, ui.firstRow)
        log(`  FTSUI ${side.name} "${q}": first row ${Math.round(ui.firstRow)} ms; calls before it: ${ui.calls.join(' | ') || '(none)'}`)
      })
      await attempt(`full-text stream "${q}"`, async () => {
        const s = await stream(page, 'ftsSearchStream', FTS_ARGS(q))
        record('search: full-text stream, first hits', side.name, s.first)
        record('search: full-text stream, all hits', side.name, s.all)
        log(`  ${side.name} fts "${q}": ${s.hits} hits, ${s.frames} frames`)
      })
    }
    for (const q of FTS_EXPANSION) {
      await attempt(`full-text expansion "${q}"`, async () => {
        const s = await stream(page, 'ftsSearchStream', FTS_ARGS(q))
        record('search: full-text with expansion, first hits', side.name, s.first)
        record('search: full-text with expansion, all hits', side.name, s.all)
        log(`  ${side.name} fts "${q}": ${s.hits} hits`)
      })
    }
    if (docsFolder) {
      for (const q of USER_QUERIES) {
        await attempt(`userSpaceSearch "${q}"`, async () => record('search: user space quick search (userSpaceSearch)', side.name, (await call(page, 'userSpaceSearch', { query: q, roots: [{ folder: docsFolder }] })).ms))
        await attempt(`folder index search "${q}"`, async () => {
          const s = await stream(page, 'userSpaceFolderIndexSearchStream', { options: { query: q, maxWordDistance: 10, requireOrdered: false, contextWords: 12 }, folders: [docsFolder] })
          record('search: user space folder text search, first hits', side.name, s.first)
          record('search: user space folder text search, all hits', side.name, s.all)
          log(`  ${side.name} folder "${q}": ${s.hits} hits`)
        })
      }
    }
    for (const w of DICT_WORDS) await attempt(`dictLookup "${w}"`, async () => record('search: dictionary lookup (dictLookup)', side.name, (await call(page, 'dictLookup', { term: w })).ms))
    // after an idle pause (the service's idle trim releases its indexes after 120 s without calls)
    log(`  ${side.name}: idle ${idleSeconds} s`)
    await sleep(idleSeconds * 1000)
    await attempt('globalSearch after idle', async () => record('search: globalSearch call after idle', side.name, (await call(page, 'globalSearch', GLOBAL_ARGS('גמרא'))).ms))
    log(`  ${side.name}: idle ${idleSeconds} s`)
    await sleep(idleSeconds * 1000)
    await attempt('full-text after idle', async () => record('search: full-text stream after idle, first hits', side.name, (await stream(page, 'ftsSearchStream', FTS_ARGS('גמרא'))).first))
  } finally {
    await browser.close().catch(() => {})
    killAll()
  }
}

/**
 * Which service calls the page makes before it is usable: a reload with DevTools attached, the page's own
 * "[service] <- op N ms" console lines, until kh:contentReady. A list, not a timing claim (a reload is not a cold start).
 */
async function bootCalls(side) {
  const run = await launch(side)
  await waitFor('contentReady', async () => 'page contentReady' in hostStages(run), 120_000, 50)
  const { browser, page } = await attach(run)
  try {
    const seen = []
    const t0 = Date.now()
    page.on('console', (m) => { const t = m.text(); if (t.startsWith('[service] <-')) seen.push(`${String(Date.now() - t0).padStart(5)} ms  ${t}`) })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitFor('contentReady after reload', () => page.evaluate(() => performance.getEntriesByName('kh:contentReady').length > 0), 60_000, 25)
    const at = Date.now() - t0
    log(`${side.name}: service calls answered during a reload, contentReady at ${at} ms:`)
    for (const line of seen) log(`  BOOTCALL ${side.name} ${line}`)
  } finally {
    await browser.close().catch(() => {})
    killAll()
  }
}

/** First launch of a side: first-run settings, every index built, the user folder indexed. A side after
 *  the first starts from a copy of the first side's app root (its indexes), so the library is indexed once. */
async function prepare(side, docsFolder, from) {
  if (from) {
    fs.rmSync(appRootOf(side), { recursive: true, force: true })
    fs.cpSync(appRootOf(from), appRootOf(side), { recursive: true, filter: (src) => !src.includes(`${path.sep}logs`) })
    // the indexes kept beside the service (AppFileLocator.DataRoot): every folder the build did not make
    const svcFrom = path.join(from.dir, 'KitveiHakodeshService'), svcTo = path.join(side.dir, 'KitveiHakodeshService')
    for (const e of fs.readdirSync(svcFrom, { withFileTypes: true }))
      if (e.isDirectory() && !fs.existsSync(path.join(svcTo, e.name))) fs.cpSync(path.join(svcFrom, e.name), path.join(svcTo, e.name), { recursive: true })
    log(`${side.name}: app root and service data copied from ${from.name}`)
  }
  const run = await launch(side)
  const { browser, page } = await attach(run)
  try {
    const seeded = await page.evaluate(() => {
      const keys = ['kitvei-hakodesh.app.setupDone', 'kitvei-hakodesh.app.termsAccepted']
      const missing = keys.filter((k) => localStorage.getItem(k) !== 'true')
      for (const k of missing) localStorage.setItem(k, 'true')
      return missing.length
    })
    log(`${side.name}: seeded ${seeded} first-run settings`)
    // The indexes serve the search phase only; without it they are not waited for (the service may still be
    // building them in the background while the other phases run).
    if (!phases.has('search')) { log(`${side.name}: no search phase, indexes not waited for`); await sleep(5_000); return }
    const t = Date.now()
    await waitFor('full-text index ready', () => page.evaluate(async () => {
      for await (const f of window.__khTest.serviceStream('ftsIndexProgressStream', {})) if (f.isReady && !f.isIndexing) return true; else if (f.failed || f.dbMissing) throw new Error(JSON.stringify(f))
      return false
    }), 40 * 60_000, 5_000)
    log(`${side.name}: full-text index ready after ${((Date.now() - t) / 1000).toFixed(0)} s`)
    await waitFor('catalog index ready', async () => { const s = (await call(page, 'catalogTocStatus', {})).r; return s.ready && !s.indexing }, 20 * 60_000, 3_000)
    await sleep(35_000) // the file index starts 30 s after the service
    await waitFor('file index built', async () => !(await call(page, 'localFileIndexStatus', {})).r.isBuilding, 20 * 60_000, 3_000)
    if (docsFolder) {
      await call(page, 'userSpaceFolderIndexAdd', { folder: docsFolder })
      await waitFor('user folder index built', async () => {
        const s = (await call(page, 'userSpaceFolderIndexStatus', {})).r
        return (s.indexes ?? []).length > 0 && s.indexes.every((x) => !/build|queue|check|wait/i.test(x.phase ?? ''))
      }, 30 * 60_000, 5_000)
      log(`${side.name}: folder index status ${JSON.stringify((await call(page, 'userSpaceFolderIndexStatus', {})).r).slice(0, 400)}`)
    }
    log(`${side.name}: prepared in ${((Date.now() - t) / 1000).toFixed(0)} s`)
    await sleep(5_000) // the tabs session is saved
  } finally {
    await browser.close().catch(() => {})
    killAll()
  }
}

// ── report ──────────────────────────────────────────────────────────────────
const sorted = (a) => [...a].sort((x, y) => x - y)
const q = (a, p) => { const s = sorted(a); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
function report() {
  console.log('\n=== speed rig results ===')
  for (const [metric, bySide] of Object.entries(samples))
    for (const [side, a] of Object.entries(bySide))
      console.log(`RESULT ${metric} | ${side} | median ${q(a, 0.5).toFixed(0)} (q1 ${q(a, 0.25).toFixed(0)}, q3 ${q(a, 0.75).toFixed(0)}) n=${a.length} | ${a.map((v) => v.toFixed(0)).join(',')}`)
  console.log('\n=== TABLE (median ms) ===')
  console.log(`| stage | ${sides.map((s) => s.name).join(' | ')} |`)
  console.log(`|---|${sides.map(() => '---:').join('|')}|`)
  for (const [metric, bySide] of Object.entries(samples))
    console.log(`| ${metric} | ${sides.map((s) => (bySide[s.name]?.length ? q(bySide[s.name], 0.5).toFixed(0) : '-')).join(' | ')} |`)
}

let failed = false
try {
  fs.mkdirSync(work, { recursive: true })
  for (const [i, side] of sides.entries()) await prepare(side, docs, i > 0 ? sides[0] : null)
  if (phases.has('startup')) for (const side of sides) await attempt(`boot calls ${side.name}`, () => bootCalls(side))
  // startup: rotate the order each round, so no side always goes first
  for (let r = 0; r < rounds && phases.has('startup'); r++) {
    for (let i = 0; i < sides.length; i++) {
      const side = sides[(i + r) % sides.length]
      log(`startup round ${r} ${side.name}`)
      await timeStartup(side)
    }
  }
  // splash: the same build started with the splash animating and with it still, alternately.
  for (let r = 0; r < rounds && phases.has('splash'); r++) {
    for (const side of sides) {
      const still = r % 2 === 0
      for (const s of still ? [true, false] : [false, true]) {
        log(`splash round ${r} ${side.name} ${s ? 'still' : 'animated'}`)
        await attempt(`splash ${side.name}`, () => timeStartup(side, false, s ? { KH_TEST_SPLASH_STILL: '1' } : {}, s ? 'startup (splash still): ' : 'startup (splash animated): '))
      }
    }
  }
  if (phases.has('channel')) for (const side of sides) await attempt(`channel ${side.name}`, () => channelRoundTrips(side))
  if (phases.has('trace')) for (const side of sides) for (let i = 0; i < 2; i++) await attempt(`trace ${side.name}`, () => traceStartup(side))
  for (let r = 0; r < rounds && phases.has('wordpane'); r++) {
    for (let i = 0; i < sides.length; i++) {
      const side = sides[(i + r) % sides.length]
      log(`word pane round ${r} ${side.name}`)
      await attempt(`word pane ${side.name}`, () => timeStartup(side, true))
    }
  }
  // book view: open, commentaries, the full-text page; then starts with that book restored
  if (phases.has('book')) for (const side of sides) { log(`book session ${side.name}`); await attempt(`book session ${side.name}`, () => bookSession(side), 900_000) }
  if (phases.has('bookscroll')) {
    const failures = []
    for (const side of sides) { log(`book scrolling ${side.name}`); failures.push(await bookScrollSession(side)) }
    const own = failures.at(-1).filter((name) => sides.length < 2 || !failures[0].includes(name))
    if (own.length) { failed = true; log(`ERROR book scrolling: ${own.join('; ')}`) }
  }
  for (let r = 0; r < rounds && phases.has('book'); r++) {
    for (let i = 0; i < sides.length; i++) {
      const side = sides[(i + r) % sides.length]
      log(`book startup round ${r} ${side.name}`)
      await attempt(`book startup ${side.name}`, () => timeBookStartup(side))
      await attempt(`word pane book startup ${side.name}`, () => timeBookStartup(side, true))
    }
  }
  // searches: one session per side, twice, in the order A B B A
  const order = [...sides, ...[...sides].reverse()]
  if (phases.has('search')) for (const side of order) { log(`search session ${side.name}`); await searchSession(side, docs) }
} catch (e) {
  failed = true
  log(`ERROR ${e.stack ?? e}`)
} finally {
  killAll()
  report()
}
process.exit(failed ? 1 : 0)
