#!/usr/bin/env node
/**
 * Speed of two SHIPPED releases, side by side on one machine (issue #403: "still not like the 8").
 *
 *   node e2e-hosted/release-speed-compare.mjs --side old=<app folder>=<books folder> --side new=<app folder>=<books folder>
 *        [--rounds 5] [--phases startup,cold,onecore,search] [--work <folder>]
 *
 * An <app folder> is an unpacked KitveiHakodeshPortable zip, exactly as users get it: no test build and no test
 * switch, because old releases have none (speed-audit.mjs compares commits, with stage marks). DevTools is opened by
 * WebView2's own policy AdditionalBrowserArguments in HKLM (its environment variable did nothing on the CI runner, whose
 * processes are elevated). A <books folder> holds that side's seforim.db; before each
 * launch %APPDATA%\otzaria\books (where every release looks) is pointed at it.
 *
 * What is timed is only what the user sees, by the page's own elements, with the same steps on every side:
 *   start -> home search box on screen -> type a book name -> first result -> click it -> its lines on screen
 *   -> open the commentary panel, click a line -> its commentaries on screen; and full-text searches: Enter -> first result.
 * startup = files already in Windows' cache; cold = the cache emptied first (like after a reboot, cold-disk.ps1);
 * onecore = the app held to one processor core (a weak computer); trial = no wait for the indexes, only to see that the steps work;
 * openparts = what the time of opening a book is made of: the service calls and files read, then (separate starts, slower) a processor profile. Each launch starts from the same saved profile.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const argv = process.argv.slice(2)
const options = (name) => argv.flatMap((a, i) => (a === name ? [argv[i + 1]] : []))
const option = (name, fallback) => options(name)[0] ?? fallback
const sides = options('--side').map((s) => { const [name, dir, books] = s.split('='); return { name, dir: path.resolve(dir), books: path.resolve(books) } })
const rounds = Number(option('--rounds', '5'))
const phases = new Set(option('--phases', 'startup,cold,onecore,search').split(','))
const work = path.resolve(option('--work', 'D:\\speed\\work'))
const BOOKS_LINK = path.join(process.env.APPDATA, 'otzaria', 'books')

const HOME_BOX = '.home-search-bar__field'
const HOME_ROW = '.home-search-dropdown__item, .global-search-dropdown__list .global-search-dropdown__item'
const HOME_ROW_TITLE = '.home-search-dropdown__item-title, .global-search-dropdown__item-title'
const BOOK_LINE = '.lines-content .line'
const COMMENTARY_LINE = '.commentary-view .line'
const SEARCH_BOX = '.search-input'
const RESULT = '.result-item'
const BOOKS = ['ברכות', 'בראשית', 'שבת']
const FTS_QUERIES = ['אמר רבי יוחנן', 'קידוש השם', 'בית המקדש', 'אהבת ישראל', 'תשובה', 'משה']

const log = (msg) => console.log(`[${new Date().toISOString().slice(11, 23)}] ${msg}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const samples = {}
const record = (metric, side, value) => {
  ;((samples[metric] ??= {})[side.name] ??= []).push(value)
  log(`  ${metric} | ${side.name} | ${Math.round(value)} ms`)
}
const powershell = (script) => spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' })

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
  })
}

/** Ends every process running from a side's folder, and the browser processes they started. */
function killAll() {
  for (const side of sides) powershell(`Get-Process | Where-Object { $_.Path -like '${side.dir}\\*' } | Stop-Process -Force`)
  spawnSync('taskkill', ['/F', '/IM', 'msedgewebview2.exe'], { stdio: 'ignore' })
}
const cpuSeconds = (side) => Number(powershell(`(Get-Process | Where-Object { $_.Path -like '${side.dir}\\*' } | Measure-Object -Property CPU -Sum).Sum`).stdout.trim().replace(',', '.')) || 0

const hostExe = (side) => path.join(side.dir, fs.readdirSync(side.dir).find((n) => n.endsWith('.exe') && !/Service/.test(n)))
const profileOf = (side) => path.join(side.dir, 'KitveiHakodesh')
const savedProfileOf = (side) => path.join(work, side.name, 'profile')
function mirror(from, to) {
  const r = spawnSync('robocopy', [from, to, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:5', '/W:1'], { encoding: 'utf8' })
  if (r.status >= 8) throw new Error(`robocopy ${from}: ${r.stdout}`)
}
function pointBooksAt(side) {
  // The current release keeps the full-text index of Otzaria's library in Otzaria's own index folder, beside the books:
  // one per side, or two sides with different libraries rebuild it over each other at every start.
  const index = path.join(work, side.name, 'otzaria-index')
  fs.mkdirSync(index, { recursive: true })
  for (const [link, target] of [[BOOKS_LINK, side.books], [path.join(path.dirname(BOOKS_LINK), 'index'), index]]) {
    if (fs.lstatSync(link, { throwIfNoEntry: false })) fs.rmdirSync(link)
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.symlinkSync(target, link, 'junction')
  }
}
function coldDisk() {
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'cold-disk.ps1')], { encoding: 'utf8' })
  log(`  ${(r.stdout || r.stderr).trim()}`)
}

/** The whole screen and the running processes: what a start that never came up was waiting on. */
function desktopPicture(name) {
  const r = powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $b = [System.Windows.Forms.SystemInformation]::VirtualScreen; $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
    [System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $i.Save('${path.join(work, 'shots', name + '.png')}')
    Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like 'D:\\speed\\*' -or $_.Name -like 'msedgewebview2*' } | ForEach-Object { "$($_.Name) $($_.CommandLine)".Substring(0, [Math]::Min(2500, "$($_.Name) $($_.CommandLine)".Length)) }`)
  log(`  screen ${name}: ${r.stdout}${r.stderr}`)
}

/**
 * One window of the app over DevTools. Not Playwright: attached this early, it never lists the windows the current
 * release opens after that (popups whose document the page writes itself), and those are the ones the user sees.
 */
class Page {
  constructor(target) {
    this.url = target.url
    this.calls = new Map()
    this.isGone = false
    this.socket = new WebSocket(target.webSocketDebuggerUrl)
    this.opened = new Promise((done, failed) => { this.socket.onopen = done; this.socket.onerror = () => failed(new Error('no socket')) })
    this.opened.catch(() => { this.isGone = true })
    this.socket.onmessage = (m) => {
      const { id, result, error } = JSON.parse(m.data)
      const call = this.calls.get(id)
      if (!call) return
      this.calls.delete(id)
      if (error) call.failed(new Error(error.message)); else call.done(result)
    }
    this.socket.onclose = () => { this.isGone = true; for (const c of this.calls.values()) c.failed(new Error('window closed')); this.calls.clear() }
  }
  async send(method, params = {}) {
    await this.opened
    if (this.isGone) throw new Error('window closed')
    const id = (this.lastId = (this.lastId ?? 0) + 1)
    return new Promise((done, failed) => { this.calls.set(id, { done, failed }); this.socket.send(JSON.stringify({ id, method, params })) })
  }
  async evaluate(fn, arg) {
    const r = await this.send('Runtime.evaluate', { expression: `(${fn})(${JSON.stringify(arg) ?? ''})`, awaitPromise: true, returnByValue: true, userGesture: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
  async click(x, y) {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
      await this.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 })
  }
  async screenshot(file) {
    const r = await Promise.race([this.send('Page.captureScreenshot', { format: 'png' }), sleep(5000)])
    if (r) fs.writeFileSync(file, Buffer.from(r.data, 'base64'))
  }
}
/** The app's windows now (each attached once). */
async function pagesOf(run) {
  const targets = await fetch(`http://127.0.0.1:${run.port}/json/list`).then((x) => x.json()).catch(() => [])
  for (const t of targets) if (t.type === 'page' && !run.pages.has(t.id)) run.pages.set(t.id, new Page(t))
  return [...run.pages.values()].filter((p) => !p.isGone)
}

/** Starts the app as a user does, nothing of it running before; t0 = the moment of the start. */
async function launch(side, mode = 'startup', fromSaved = true, limitMs = 120_000) {
  killAll()
  await sleep(1500)
  pointBooksAt(side)
  if (fromSaved) mirror(savedProfileOf(side), profileOf(side))
  if (mode === 'cold') coldDisk()
  const port = await freePort()
  for (const root of ['HKLM', 'HKCU'])
    spawnSync('reg', ['add', `${root}\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments`, '/v', '*', '/t', 'REG_SZ', '/d', `--remote-debugging-port=${port}`, '/f'])
  const env = process.env
  // One core: the app and everything it starts inherit cmd's /affinity mask.
  const t0 = Date.now()
  const child = mode === 'onecore'
    ? spawn('cmd', ['/d', '/c', 'start', '""', '/affinity', '1', hostExe(side)], { cwd: side.dir, env, stdio: 'ignore' })
    : spawn(hostExe(side), [], { cwd: side.dir, env, stdio: 'ignore' })
  child.on('error', (e) => log(`  spawn error ${e.message}`))
  const end = Date.now() + limitMs
  for (;;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break } catch { /* not up yet */ }
    if (Date.now() > end) { desktopPicture(`${side.name}-no-page`); throw new Error(`no DevTools endpoint in ${limitMs / 1000} s`) }
    await sleep(20)
  }
  return { side, port, pages: new Map(), t0 }
}
const detach = (run) => { for (const p of run.pages.values()) p.socket.close() }
function close(run) { detach(run); killAll() }

/** The first non-null answer of `fn(arg)` over the app's windows (the current release draws in several). */
async function anyPage(run, fn, arg) {
  for (const page of await pagesOf(run)) {
    const value = await page.evaluate(fn, arg).catch(() => null)
    if (value != null) return { page, value }
  }
  return null
}

/**
 * Resolves when an element of `selector` that is on screen (and has text, unless `empty`) appears in any window and its
 * text is not `not` (and is exactly `is`, when given): { at: Date.now() in the page (checked every 5 ms), first: it was there at the first look, page }.
 */
async function waitShown(run, selector, { empty = false, not = null, is = null, timeoutMs = 60_000 } = {}) {
  const end = Date.now() + timeoutMs
  const watched = new Set()
  let found = null
  while (!found) {
    if (Date.now() > end) throw new Error(`${selector} not on screen in ${timeoutMs} ms`)
    for (const page of await pagesOf(run)) {
      if (watched.has(page)) continue
      watched.add(page)
      page.evaluate(([sel, allowEmpty, notText, isText, limit]) => new Promise((resolve) => {
        const start = Date.now()
        let first = true
        const check = () => {
          for (const e of document.querySelectorAll(sel)) {
            const text = (e.textContent ?? '').trim()
            const r = e.getBoundingClientRect()
            if (e.offsetParent && r.width > 0 && r.bottom > 0 && r.top < innerHeight && (allowEmpty || text) && text !== notText && (isText == null || text === isText)) return resolve({ at: Date.now(), first, text })
            if (notText != null) break // the first one decides whether the list is a new one
          }
          first = false
          if (Date.now() - start > limit) resolve(null)
          else setTimeout(check, 5)
        }
        check()
      }), [selector, empty, not, is, timeoutMs]).then((r) => { if (r && !found) found = { ...r, page } }, () => watched.delete(page)) // navigated: watch again
    }
    await sleep(10)
  }
  return found
}

/** Types into the box as a person does (90 ms between keys); the moments of the first and last key. */
const typeInto = (page, selector, text) => page.evaluate(async ([sel, value]) => {
  const input = [...document.querySelectorAll(sel)].find((e) => e.offsetParent)
  input.focus()
  let firstKey = null, lastKey = null
  for (let i = 1; i <= value.length; i++) {
    input.value = value.slice(0, i)
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value[i - 1] }))
    lastKey = Date.now()
    firstKey ??= lastKey
    if (i < value.length) await new Promise((r) => setTimeout(r, 90))
  }
  return { firstKey, lastKey }
}, [selector, text])
const pressEnter = (page, selector) => page.evaluate((sel) => {
  const input = [...document.querySelectorAll(sel)].find((e) => e.offsetParent)
  const at = Date.now()
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
  return at
}, selector)

const shotsTaken = new Set()
/** One picture of each step on each side, to see that both did the same thing. */
async function shot(run, step) {
  const name = `${run.side.name}-${step}`
  if (shotsTaken.has(name)) return
  shotsTaken.add(name)
  let i = 0
  for (const page of await pagesOf(run))
    await page.screenshot(path.join(work, 'shots', `${name}-${i++}.png`)).catch(() => {})
}

/** Notes every service call, file read and long task of the page from here on. */
const notePageWork = () => {
  if (window.__work) return
  const work = (window.__work = { calls: [], tasks: [] })
  new PerformanceObserver((l) => { for (const e of l.getEntries()) work.tasks.push([performance.timeOrigin + e.startTime, e.duration]) }).observe({ entryTypes: ['longtask'] })
  const real = window.fetch
  window.fetch = async function (url, init) {
    let bytes = init?.body
    if (ArrayBuffer.isView(bytes)) bytes = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    const text = typeof bytes === 'string' ? bytes : bytes instanceof ArrayBuffer ? new TextDecoder('latin1').decode(bytes.slice(0, 200)) : ''
    const call = { name: (text.match(/[a-z][A-Za-z]{4,}/g) ?? []).slice(0, 2).join(' ') || String(url?.url ?? url).slice(0, 60), from: Date.now(), to: null, size: null }
    work.calls.push(call)
    if (text.includes('getBookOpen')) work.openBody = [...new Uint8Array(bytes)]
    const res = await real.apply(this, arguments)
    call.to = Date.now()
    void res.clone().arrayBuffer().then((b) => { call.size = b.byteLength; call.read = Date.now() }, () => {})
    return res
  }
}
/** Prints what the pages did between the click and the text (and a second after). */
async function printOpenParts(run, clickedAt, shownAt) {
  for (const page of await pagesOf(run)) {
    const work = await page.evaluate((from) => ({
      ...window.__work,
      files: performance.getEntriesByType('resource').map((e) => [e.name.split('/').pop().slice(0, 50), performance.timeOrigin + e.startTime, e.duration, e.decodedBodySize]).filter((e) => e[1] >= from && /[.](js|css|woff2?|ttf)/.test(e[0])),
    }), clickedAt).catch(() => null)
    if (!work?.calls) continue
    const at = (t) => (t == null ? '-' : Math.round(t - clickedAt))
    for (const c of work.calls) if (c.from >= clickedAt) log(`  PART ${run.side.name} | call ${c.name} | ${at(c.from)} -> ${at(c.read ?? c.to)} ms | ${c.size} bytes${c.from > shownAt ? ' | after the text' : ''}`)
    for (const f of work.files) log(`  PART ${run.side.name} | file ${f[0]} | ${at(f[1])} -> ${at(f[1] + f[2])} ms | ${f[3]} bytes`)
    for (const [start, ms] of work.tasks) if (start + ms >= clickedAt) log(`  PART ${run.side.name} | long task | ${at(start)} -> ${at(start + ms)} ms`)
  }
}
/**
 * What each part of the current release's one-call book open costs in the service: the text alone, then with each extra,
 * asked from the page as the page asks. Each kind on the opened book again and again, and on books not read yet.
 */
const askPartsAlone = async () => {
  const bytesOf = window.__work?.openBody
  if (!bytesOf) return null
  const text = new TextEncoder()
  const encode = (v) => {
    if (typeof v === 'boolean') return [v ? 0xc3 : 0xc2]
    if (typeof v === 'number') return [0xd2, (v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]
    if (typeof v === 'string') { const b = text.encode(v); return [0xd9, b.length, ...b] }
    if (v instanceof Uint8Array) return [0xc5, v.length >> 8, v.length & 255, ...v]
    const entries = Object.entries(v)
    return [0x80 | entries.length, ...entries.flatMap(([k, x]) => [...encode(k), ...encode(x)])]
  }
  const ask = async (op, args) => {
    const body = new Uint8Array(encode({ Op: op, Args: new Uint8Array(encode(args)) })).buffer
    const start = performance.now()
    const res = await fetch(`http://kitvei-service/rpc?op=${op}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body })
    const reply = new Uint8Array(await res.arrayBuffer())
    const ms = performance.now() - start
    if (!res.ok || !String.fromCharCode(...reply.slice(0, 300)).includes('Ok\u00c3')) throw new Error(`${op}: ${res.status} ${new TextDecoder().decode(reply.slice(0, 200))}`)
    return { ms, bytes: reply.length }
  }
  // The opened book's id: the number after "BookId" in the page's own call.
  const at = String.fromCharCode(...bytesOf).indexOf('BookId') + 6
  const size = { 0xcc: 1, 0xcd: 2, 0xce: 4, 0xd1: 2, 0xd2: 4 }[bytesOf[at]]
  const opened = size ? bytesOf.slice(at + 1, at + 1 + size).reduce((n, b) => n * 256 + b, 0) : bytesOf[at]
  const lines = (op, deco) => (id) => ask(op, { BookId: id, Limit: 200, Offset: 0, VersionId: 0, WithDecorations: deco })
  const open = (deco) => (id) => ask('getBookOpen', { BookId: id, FromLineIndex: 0, Limit: 200, VersionId: 0, WithDecorations: deco })
  const kinds = {
    '1 text alone': lines('getLinesPaged', false),
    '2 text + user notes': lines('getBookLineWindow', false),
    '3 text + user notes + word links and inline notes': lines('getBookLineWindow', true),
    '4 whole open without word links and inline notes': open(false),
    '5 whole open': open(true),
    '6 whole open while the link colours are read': (id) => { void ask('getWordLinkAnchorTargetsForBook', { BookId: id }).catch(() => {}); return open(true)(id) },
    '7 the link colours alone': (id) => ask('getWordLinkAnchorTargetsForBook', { BookId: id }),
  }
  const names = Object.keys(kinds)
  const out = { opened, again: {}, fresh: {} }
  const put = (into, name, value) => (into[name] ??= []).push(value)
  let next = opened
  for (let i = 0; i < 12; i++) for (let k = 0; k < names.length; k++) {
    const name = names[(k + i) % names.length]
    put(out.fresh, name, await kinds[name](++next))
    await new Promise((r) => setTimeout(r, 60))
  }
  for (let i = 0; i < 12; i++) for (let k = 0; k < names.length; k++) {
    const name = names[(k + i) % names.length]
    put(out.again, name, await kinds[name](opened))
    await new Promise((r) => setTimeout(r, 60))
  }
  return out
}
async function printPartsAlone(run) {
  let answer = null
  for (const page of await pagesOf(run)) {
    const value = await page.evaluate(askPartsAlone).catch((e) => { log(`  parts alone: ${e.message}`); return null })
    if (value) { answer = { value }; break }
  }
  if (!answer) return log(`  ALONE ${run.side.name} | no answer`)
  for (const [which, label] of [['fresh', 'books not read yet'], ['again', `book ${answer.value.opened} again`]])
    for (const [name, a] of Object.entries(answer.value[which]).sort()) {
      const ms = a.map((x) => x.ms)
      log(`  ALONE ${run.side.name} | ${label} | ${name} | median ${quantile(ms, 0.5).toFixed(1)} ms (min ${Math.min(...ms).toFixed(1)}, max ${Math.max(...ms).toFixed(1)}) | ${Math.round(quantile(a.map((x) => x.bytes), 0.5))} bytes`)
    }
}
/** Prints the functions that kept the processor busy between the click and the text. */
function printProfile(run, profile, untilMs) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, { ...n, self: 0 }]))
  const parent = new Map(profile.nodes.flatMap((n) => (n.children ?? []).map((c) => [c, n.id])))
  const name = (n) => `${n.callFrame.functionName || '(anonymous)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber + 1}:${n.callFrame.columnNumber + 1}`
  const self = new Map(), total = new Map()
  let t = profile.startTime
  profile.samples.forEach((id, i) => {
    t += profile.timeDeltas[i]
    const ms = (profile.timeDeltas[i + 1] ?? 0) / 1000
    if ((t - profile.startTime) / 1000 > untilMs) return
    self.set(name(nodes.get(id)), (self.get(name(nodes.get(id))) ?? 0) + ms)
    const seen = new Set()
    for (let n = id; n != null; n = parent.get(n)) seen.add(name(nodes.get(n)))
    for (const k of seen) total.set(k, (total.get(k) ?? 0) + ms)
  })
  for (const [what, map, count] of [['self', self, 20], ['with its calls', total, 45]])
    for (const [k, ms] of [...map].sort((a, b) => b[1] - a[1]).slice(0, count)) log(`  PROFILE ${run.side.name} | ${what} | ${ms.toFixed(1)} ms | ${k}`)
}

/** One whole visit: start, find a book, open it, its commentaries. */
async function visit(side, mode, title, isProfiled = false) {
  const run = await launch(side, mode)
  const label = { startup: '', cold: 'cold disk: ', onecore: 'one core: ', openparts: isProfiled ? 'profiled: ' : 'open parts: ' }[mode]
  try {
    const box = await waitShown(run, HOME_BOX, { empty: true, timeoutMs: 120_000 })
    // The current release keeps a splash or picture of the last session over the window until its page says kh:contentReady.
    const contentReady = async () => (await anyPage(run, () => { const m = performance.getEntriesByName('kh:contentReady')[0]; return m ? performance.timeOrigin + m.startTime : null }))?.value
    const usesReadyMark = await anyPage(run, () => (performance.getEntriesByName('kh:main').length ? true : null))
    let ready = box.at
    if (usesReadyMark) {
      let mark
      for (const end = Date.now() + 60_000; !(mark = await contentReady());) { if (Date.now() > end) throw new Error('no kh:contentReady'); await sleep(10) }
      ready = Math.max(ready, mark)
    }
    record(label + 'start -> home page usable', side, ready - run.t0)
    if (box.first) log('  (the box was there at the first look: this time is an upper bound)')

    const keys = await typeInto(box.page, HOME_BOX, title)
    const row = await waitShown(run, HOME_ROW)
    record(label + 'home search right after start: first key -> first result', side, row.at - keys.firstKey)
    record(label + 'start -> first result of a book search', side, row.at - run.t0)
    await sleep(2500) // the list is final
    await shot(run, 'home-search')
    // Release 8 looks in its catalog only while keys are typed: typed before the catalog was loaded, the book never appears.
    const bookShown = await anyPage(run, ([sel, wanted]) => ([...document.querySelectorAll(sel)].some((e) => e.offsetParent && e.textContent.trim() === wanted) ? true : null), [HOME_ROW_TITLE, title])
    record(label + 'searched right after start: the book is missing from the results (1 = missing)', side, bookShown ? 0 : 1)
    await box.page.evaluate((sel) => {
      const input = [...document.querySelectorAll(sel)].find((e) => e.offsetParent)
      input.value = ''
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }))
    }, HOME_BOX)
    await sleep(3000)
    const again = await typeInto(box.page, HOME_BOX, title)
    const bookRow = await waitShown(run, HOME_ROW_TITLE, { is: title, timeoutMs: 30_000 })
    record(label + 'home search a few seconds later: first key -> the book in the results', side, bookRow.at - again.firstKey)
    await sleep(2500)

    if (mode === 'openparts') {
      for (const page of await pagesOf(run)) {
        await page.evaluate(notePageWork).catch(() => {})
        if (isProfiled) { await page.send('Profiler.enable'); await page.send('Profiler.setSamplingInterval', { interval: 500 }); await page.send('Profiler.start'); page.profiledFrom = Date.now() }
      }
    }
    const clicked = await anyPage(run, ([rowSel, titleSel, wanted]) => {
      const rows = [...document.querySelectorAll(rowSel)].filter((e) => e.offsetParent)
      const row = rows.find((r) => r.querySelector(titleSel)?.textContent.trim() === wanted)
      if (!row) return null
      const at = Date.now()
      row.click()
      return at
    }, [HOME_ROW, HOME_ROW_TITLE, title])
    if (!clicked) throw new Error(`no result titled ${title}`)
    const lines = await waitShown(run, BOOK_LINE)
    record(label + 'open a book -> its text on screen', side, lines.at - clicked.value)
    if (mode === 'openparts') {
      if (isProfiled) {
        for (const page of await pagesOf(run)) if (page.profiledFrom) printProfile(run, (await page.send('Profiler.stop')).profile, lines.at - page.profiledFrom)
      } else { await sleep(1000); await printOpenParts(run, clicked.value, lines.at); if (side.name !== 'old') { await sleep(4000); await printPartsAlone(run) } }
      return
    }
    await sleep(1500)
    await shot(run, 'book')

    const panelShown = () => anyPage(run, () => ([...document.querySelectorAll('.commentary-view')].some((e) => e.offsetParent) ? true : null))
    if (!(await panelShown())) {
      await lines.page.evaluate(() => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', ctrlKey: true, bubbles: true, cancelable: true })))
      for (const end = Date.now() + 15_000; !(await panelShown());) { if (Date.now() > end) throw new Error('no commentary panel'); await sleep(50) }
      await sleep(1500)
    }
    // Two lines whose commentaries differ from what is shown; a line without any, or with the same first one, is passed over.
    let timed = 0
    for (const n of [3, 4, 2, 5, 1]) {
      if (timed === 2) break
      const before = (await anyPage(run, (sel) => { const e = [...document.querySelectorAll(sel)].find((x) => x.offsetParent && x.textContent.trim()); return e ? e.textContent.trim() : null }, COMMENTARY_LINE))?.value ?? null
      const point = await lines.page.evaluate(([sel, i]) => {
        // The middle of the line's first letters: the current release ignores a click beside the text.
        const points = [...document.querySelectorAll(sel)].flatMap((e) => {
          if (!e.offsetParent) return []
          const texts = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
          while (texts.nextNode()) {
            if (texts.currentNode.data.trim().length < 2) continue
            const range = document.createRange()
            range.selectNodeContents(texts.currentNode)
            const r = range.getClientRects()[0]
            if (!r) continue
            const x = r.left + r.width / 2, y = r.top + r.height / 2
            return document.elementFromPoint(x, y)?.closest('.line') === e ? [{ x, y }] : []
          }
          return []
        })
        if (!points.length) throw new Error('no line to click')
        window.__clickedAt = new Promise((done) => addEventListener('mousedown', () => done(Date.now()), { once: true, capture: true }))
        return points[i] ?? null
      }, [BOOK_LINE, n])
      if (!point) continue
      await lines.page.click(point.x, point.y)
      const at = await lines.page.evaluate(() => window.__clickedAt)
      const shown = await waitShown(run, COMMENTARY_LINE, { not: before, timeoutMs: 15_000 }).catch(() => null)
      if (!shown) { log(`  line ${n}: no other commentary in 15 s, passed over`); continue }
      timed++
      record(label + 'click a line -> its commentaries on screen', side, shown.at - at)
      await sleep(1500)
    }
    if (!timed) throw new Error('no commentary on screen after any click')
    await shot(run, 'commentary')
  } catch (e) {
    await shot(run, `failed-${mode}-${Date.now()}`)
    throw e
  } finally { close(run) }
}

/** Full-text searches one after another: the first from the home box, the rest from the search page's box. */
async function searches(side) {
  const run = await launch(side)
  try {
    const box = await waitShown(run, HOME_BOX, { empty: true, timeoutMs: 120_000 })
    await sleep(20_000)
    let before = null
    for (const [i, query] of FTS_QUERIES.entries()) {
      const selector = i === 0 ? HOME_BOX : SEARCH_BOX
      const page = i === 0 ? box.page : (await waitShown(run, SEARCH_BOX, { empty: true })).page
      await typeInto(page, selector, query)
      await sleep(1500)
      const at = await pressEnter(page, selector)
      const first = await waitShown(run, RESULT, { not: before, timeoutMs: 120_000 })
      record(i === 0 ? 'full-text search, the first after a start: Enter -> first result' : 'full-text search, the next ones: Enter -> first result', side, first.at - at)
      await sleep(6000)
      before = (await anyPage(run, (sel) => document.querySelector(sel)?.textContent.trim() || null, RESULT))?.value ?? null
      await shot(run, `search-${i}`)
    }
  } catch (e) {
    await shot(run, `failed-search-${Date.now()}`)
    throw e
  } finally { close(run) }
}

/** The first run of a side: first-run questions answered, indexes built, its profile saved. */
async function prepare(side) {
  log(`  ${path.basename(hostExe(side))}, library ${side.books}`)
  const t = Date.now()
  let run = await launch(side, 'startup', false, 90_000)
  log(`  first start: page after ${((Date.now() - t) / 1000).toFixed(0)} s`)
  await sleep(8000)
  for (const page of await pagesOf(run)) {
    log(`  page ${page.url}`)
    await page.evaluate(() => { for (const k of ['setupDone', 'app.setupDone', 'app.termsAccepted']) localStorage.setItem('kitvei-hakodesh.' + k, 'true') }).catch(() => {})
  }
  await shot(run, 'first-run')
  if (!phases.has('trial')) { // a trial of the steps: its numbers are taken while the indexes are built
    // Both releases build their indexes by themselves; done = the app's processes stay idle for 90 s.
    const started = Date.now()
    let idle = 0, last = cpuSeconds(side)
    while (idle < 9) {
      if (Date.now() - started > 80 * 60_000) throw new Error('indexes not finished in 80 min')
      await sleep(10_000)
      const now = cpuSeconds(side)
      idle = now - last < 1 && Date.now() - started > 120_000 ? idle + 1 : 0
      if (Math.round((Date.now() - started) / 10_000) % 12 === 0) log(`  ${side.name}: ${Math.round((Date.now() - started) / 60_000)} min, processor time ${Math.round(now)} s`)
      last = now
    }
    await shot(run, 'index-built')
    log(`  ${side.name}: indexes built, idle after ${((Date.now() - started - 90_000) / 60_000).toFixed(1)} min`)
  }
  // Closed as a user closes it, so that the settings are written; then one more start to fill the browser's code cache.
  for (let i = 0; i < 2; i++) {
    detach(run)
    spawnSync('taskkill', ['/IM', path.basename(hostExe(side))], { stdio: 'ignore' })
    await sleep(8000)
    killAll()
    await sleep(1500)
    if (i === 0) { run = await launch(side, 'startup', false); await waitShown(run, HOME_BOX, { empty: true, timeoutMs: 120_000 }); await sleep(20_000); await shot(run, 'home') }
  }
  mirror(profileOf(side), savedProfileOf(side))
  if (phases.has('trial')) return
  // A search in a new start answers: the index is whole, and no later start builds it in the background.
  run = await launch(side)
  try {
    const box = await waitShown(run, HOME_BOX, { empty: true, timeoutMs: 120_000 })
    await sleep(5000)
    await typeInto(box.page, HOME_BOX, FTS_QUERIES[0])
    await sleep(1500)
    await pressEnter(box.page, HOME_BOX)
    await waitShown(run, RESULT, { timeoutMs: 60_000 })
    await sleep(3000)
  } finally { await shot(run, 'index-check'); close(run) }
}

const sorted = (a) => [...a].sort((x, y) => x - y)
const quantile = (a, p) => { const s = sorted(a); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
let failures = 0
async function attempt(what, fn) {
  log(what)
  try { await fn(); return true } catch (e) { failures++; log(`  FAILED ${what}: ${String(e.message ?? e).split('\n')[0]}`); return false }
}

fs.mkdirSync(path.join(work, 'shots'), { recursive: true })
try {
  // A side that cannot be prepared is left out; the others are still timed.
  for (const side of [...sides]) if (!(await attempt(`prepare ${side.name}`, () => prepare(side)))) { killAll(); sides.splice(sides.indexOf(side), 1) }
  // The order turns every round, so that no side always goes first.
  const turn = (r) => sides.map((_, i) => sides[(i + r) % sides.length])
  for (const mode of ['startup', 'cold', 'onecore']) {
    if (!phases.has(mode)) continue
    for (let r = 0; r < rounds; r++) for (const side of turn(r)) await attempt(`${mode} round ${r} ${side.name}`, () => visit(side, mode, BOOKS[r % BOOKS.length]))
  }
  if (phases.has('openparts')) for (let r = 0; r < rounds; r++) for (const side of turn(r)) {
    await attempt(`openparts round ${r} ${side.name}`, () => visit(side, 'openparts', BOOKS[r % BOOKS.length]))
    await attempt(`openparts profiled round ${r} ${side.name}`, () => visit(side, 'openparts', BOOKS[r % BOOKS.length], true))
  }
  if (phases.has('search')) for (let r = 0; r < Math.min(rounds, 3); r++) for (const side of turn(r)) await attempt(`search round ${r} ${side.name}`, () => searches(side))
} catch (e) {
  failures++
  log(`ERROR ${e.stack ?? e}`)
} finally {
  killAll()
  for (const [metric, bySide] of Object.entries(samples)) for (const [name, a] of Object.entries(bySide))
    console.log(`RESULT ${metric} | ${name} | median ${Math.round(quantile(a, 0.5))} (min ${Math.round(Math.min(...a))}, max ${Math.round(Math.max(...a))}) n=${a.length} | ${a.map(Math.round).join(',')}`)
  console.log(`\n=== TABLE (median ms) ===\n| what the user sees | ${sides.map((s) => s.name).join(' | ')} |\n|---|${sides.map(() => '---:').join('|')}|`)
  for (const [metric, bySide] of Object.entries(samples))
    console.log(`| ${metric} | ${sides.map((s) => (bySide[s.name] ? Math.round(quantile(bySide[s.name], 0.5)) : '-')).join(' | ')} |`)
  console.log(`failed steps: ${failures}`)
}
process.exit(failures ? 1 : 0)
