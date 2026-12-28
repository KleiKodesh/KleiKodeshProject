/**
 * `--userspace` and `--service-banner` scenarios of the hosted rig (no-admin-check.yml, job ui-live).
 *
 * --userspace: a FAT32 VHD as a removable drive. Its folder is added to the user-space catalog through the page's
 * "add a folder from this computer" button, then the drive is detached (greyed "not connected" root, files hidden),
 * attached again (files back), given another letter (paths follow) and detached again (remove works). The same folder
 * is then added in the user-space FTS (index management tab), which also puts it back in the catalog: searchable while connected, "not connected" in
 * the panel when detached. Plus the Settings row "open setup" (a console copy serves; Release host only).
 *
 * --service-banner: the host with no service at all (nothing on its pipe, no exe to start): the banner, "Open setup"
 * (setup started with --manage, second click = "already open"), setup missing (clear error), "Try again", and the
 * errors in the page console. Both in Hebrew and English.
 *
 * The native folder picker cannot be driven: the page's bridge call `pickFolder` is answered by the rig (test seam on
 * window.__webviewAction, re-installed after every reload); everything else goes the real way. The checks change the
 * machine (VHDs, %LOCALAPPDATA%\KleiKodesh): they run only on GitHub Actions.
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const frontendDir = path.resolve(here, '..')
const projectRoot = path.resolve(frontendDir, '..', '..')
const vhdScript = path.join(projectRoot, '.github', 'scripts', 'no-admin-vhd.ps1')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const onCi = process.env.GITHUB_ACTIONS === 'true'

const NOTE_FILE = 'kk-rig-note.txt'
const NOTE_WORD = 'zebrafoxtrotquokka'
const FOLDER = 'kkrigdocs'

/** The page lists files without their extension. */
const NOTE_SHOWN = 'kk-rig-note'

function locales() {
  const read = (lang, area) => JSON.parse(fs.readFileSync(path.join(frontendDir, 'src', 'i18n', 'locales', lang, `${area}.json`), 'utf8'))
  const out = {}
  for (const lang of ['he', 'en']) out[lang] = { us: read(lang, 'userSpace'), comp: read(lang, 'components'), fts: read(lang, 'fullTextSearch'), set: read(lang, 'settings') }
  return out
}

function ps(script, what) {
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `$ErrorActionPreference = 'Stop'; ${script}`], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`${what} failed: ${(r.stderr || r.stdout).trim()}`)
  return (r.stdout || '').trim()
}
const vhd = (script, what) => ps(`. '${vhdScript}'; ${script}`, what)

/** Answers the page's native folder picker with window.__rigPickFolder (the page's own window; again after each reload). */
async function installPickerSeam(page) {
  await page.evaluate(() => {
    const w = window
    if (w.__rigSeam) return
    const real = w.__webviewAction
    // every other host action goes the real way; its name and reply are kept for the checks (w.__rigActions)
    w.__rigActions = []
    w.__webviewAction = (name, args) => {
      if (name === 'pickFolder' && w.__rigPickFolder) return Promise.resolve({ folderPath: w.__rigPickFolder })
      const entry = { name, reply: undefined, done: false }
      w.__rigActions.push(entry)
      return real(name, args).then((r) => { entry.reply = r; entry.done = true; return r }, (e) => { entry.reply = String(e); entry.done = true; throw e })
    }
    w.__rigSeam = true
  })
}

async function reloadInLanguage(page, waitFor, lang) {
  await page.evaluate((l) => localStorage.setItem('uiLanguage', l), lang)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitFor('test hooks after reload', () => page.evaluate(() => !!window.__khTest && typeof window.__webviewAction === 'function'), 60_000)
  await installPickerSeam(page)
}

async function openRoute(page, route, title) {
  return page.evaluate(({ route, title }) => {
    const store = window.__khTest.tabStore
    for (const t of [...store.tabs]) if (t.route === route) store.closeTab(t.id)
    return store.openTab({ route, title }).id
  }, { route, title })
}

/** A DOM click: works for a button drawn outside the viewport or shown on hover only. */
const domClick = (locator) => locator.first().evaluate((e) => e.click())
const textOf = (page, selector) => page.evaluate((s) => [...document.querySelectorAll(s)].map((e) => e.textContent).join('\n'), selector)
/** Host actions the page made since the last reload (name, reply), from the seam. */
const rigActions = (page) => page.evaluate(() => (window.__rigActions ?? []).map((a) => ({ name: a.name, done: a.done, reply: a.reply })))
const oneLine = (s, n = 300) => String(s ?? '').replace(/\s+/g, ' ').slice(0, n)

// ── --userspace ─────────────────────────────────────────────────────────────
export async function runUserSpaceChecks(args) {
  const vhdPath = path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'kk-ui-fat.vhdx')
  try {
    await userSpaceChecks({ ...args, vhdPath })
  } finally {
    // whatever failed: no VHD left attached, no stand-in setup left running or on disk
    if (onCi && fs.existsSync(vhdPath)) { try { vhd(`Dismount-Vhd '${vhdPath}'`, 'detach (cleanup)') } catch { /* not attached */ } }
    cleanupSetupStub()
  }
}

/** Expected page console errors: the open-setup failures the checks cause, and the runner having no seforim library. */
const EXPECTED_CONSOLE = /SetupAlreadyOpen|SetupMissing|no seforim database is configured/

async function userSpaceChecks({ page, check, waitFor, consoleErrors, hostRelease, vhdPath }) {
  const L = locales()
  let lang = 'he'
  if (!onCi) {
    await check('user space removable drive (VHD)', async () => ({ notChecked: 'changes the machine (VHD): GitHub Actions only' }))
    return
  }
  await installPickerSeam(page)
  const listed = []
  page.on('console', (m) => { const t = m.text(); if (t.includes('-> listLocalFolder')) listed.push(t) })
  let volume = null
  /** What the service itself says now about the folder's drive (evidence for a page that did not follow). */
  const serviceSays = async () => {
    if (!volume) return 'no volume ref'
    try { return JSON.stringify(await page.evaluate((v) => window.__khTest.serviceCall('resolveUserSpaceVolumeFolders', { folders: [v] }), volume)) } catch (e) { return `error ${e.message}` }
  }

  await check('FAT32 VHD attached at R: with a note file', async () => {
    vhd(`New-Vhd '${vhdPath}' fat32 R KKUI; New-Item -ItemType Directory -Force R:\\${FOLDER} | Out-Null; Set-Content R:\\${FOLDER}\\${NOTE_FILE} 'a note ${NOTE_WORD} for the rig'`, 'VHD create')
    return oneLine(ps(`(Get-Volume -DriveLetter R | Format-List DriveLetter,FileSystem,FileSystemLabel,DriveType | Out-String)`, 'Get-Volume'))
  })

  const content = () => textOf(page, '.user-space-content')
  const rootRow = () => page.locator('.user-space-content [data-nav-item]').filter({ hasText: FOLDER })
  const offlineRow = () => page.locator('.user-space-content .is-offline').filter({ hasText: FOLDER })
  async function freshUserSpace() {
    await openRoute(page, '/user-space', 'user space')
    await waitFor('user space page', () => page.evaluate(() => !!document.querySelector('.user-space-page')), 30_000)
    await waitFor('user space roots drawn', () => userSpaceDrawn(), 30_000)
  }
  /** Loaded: the roots are drawn (rows, or the empty text) and no root waits for its drive to be asked. */
  const userSpaceDrawn = () => page.evaluate(() => {
    const c = document.querySelector('.user-space-content')
    return !!c && !c.querySelector('.loading-animation, .is-loading') && (!!c.querySelector('[data-nav-item]') || !!c.querySelector('.empty'))
  })
  /** The roots as the page stored them (IndexedDB app-user-space / data / roots). */
  const storedRoots = () => page.evaluate(() => new Promise((resolve) => {
    const req = indexedDB.open('app-user-space')
    req.onerror = () => resolve(null)
    req.onsuccess = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('data')) { db.close(); resolve([]); return }
      const get = db.transaction('data').objectStore('data').get('roots')
      get.onsuccess = () => { db.close(); resolve(get.result ?? []) }
      get.onerror = () => { db.close(); resolve(null) }
    }
  }))
  /** The root's files: listed already (tree view keeps it open) or after a click on the root row. */
  async function filesShown(timeout = 30_000) {
    if ((await content()).includes(NOTE_SHOWN) && (await offlineRow().count()) === 0) return true
    await waitFor('connected root row', async () => (await rootRow().count()) > 0 && (await offlineRow().count()) === 0, timeout)
    if (!(await content()).includes(NOTE_SHOWN)) await domClick(rootRow())
    return waitFor(`${NOTE_SHOWN} listed`, async () => (await content()).includes(NOTE_SHOWN), timeout)
  }
  const fileTip = () => page.locator('.user-space-content [title]').filter({ hasText: NOTE_SHOWN }).first().getAttribute('title', { timeout: 3000 }).catch(() => null)

  /** state 'offline' | 'online': first live (no reload), then - if the live view did not follow - after reopening the page. */
  async function expectState(state, what, extra = async () => '') {
    const ok = async () => state === 'offline'
      ? (await offlineRow().count()) > 0 && (await content()).includes(`· ${L[lang].us.notConnected}`) && !(await content()).includes(NOTE_SHOWN)
      // online: the root row, or - when the page stays inside the open root (it does after a letter change) - its files
      : ((await rootRow().count()) > 0 || (await content()).includes(NOTE_SHOWN)) && (await offlineRow().count()) === 0
    let live = true
    await check(`catalog: ${what} - the open page follows live (${lang})`, async () => {
      await waitFor(`${state} root, live`, ok, 45_000).catch(async (e) => {
        live = false
        throw new Error(`${e.message}; page shows: "${oneLine(await content(), 200)}"; service resolves the drive to ${await serviceSays()}`)
      })
      return `${state}: "${oneLine(await content(), 120)}"`
    })
    await check(`catalog: ${what} - after reopening the page (${lang})`, async () => {
      if (live) return 'followed live already'
      await reloadInLanguage(page, waitFor, lang)
      await freshUserSpace()
      await waitFor(`${state} root after reopening`, ok, 45_000).catch(async (e) => {
        throw new Error(`${e.message}; page shows: "${oneLine(await content(), 200)}"; service resolves the drive to ${await serviceSays()}`)
      })
      return `${state}: "${oneLine(await content(), 120)}"`
    })
    if (state === 'online') await check(`catalog: ${what} - files listed (${lang})`, async () => { await filesShown(); return `${NOTE_SHOWN} shown${await extra()}` })
    else await check(`catalog: ${what} - greyed, files hidden (${lang})`, async () => {
      // the drawn offline row is the positive signal; the files must be absent in that same drawing
      await waitFor('offline row drawn', async () => (await offlineRow().count()) > 0, 30_000)
      if ((await content()).includes(NOTE_SHOWN)) throw new Error(`${NOTE_SHOWN} shown while not connected`)
      const opacity = await offlineRow().first().evaluate((e) => getComputedStyle(e).opacity)
      return `row "${oneLine(await offlineRow().first().textContent(), 80)}", opacity ${opacity}`
    })
  }

  let added = false
  await check('catalog: add the VHD folder through "add a folder from this computer"', async () => {
    await freshUserSpace()
    await page.evaluate((f) => { window.__rigPickFolder = f }, `R:\\${FOLDER}`)
    const titles = [L.he.us.addComputerFolder, L.en.us.addComputerFolder]
    await domClick(page.locator(titles.map((t) => `.user-space-page button[title="${t}"]`).join(', ')))
    await waitFor('root row', async () => (await rootRow().count()) > 0, 20_000)
      .catch(async (e) => { throw new Error(`${e.message}; page: ${oneLine(await textOf(page, '.user-space-page'), 400)}`) })
    added = true
    volume = (await page.evaluate((f) => window.__khTest.serviceCall('checkUserSpaceFolder', { value: f }), `R:\\${FOLDER}`))?.volume ?? null
    await filesShown()
    return `root listed, ${NOTE_SHOWN} shown (file tooltip ${JSON.stringify(oneLine(await fileTip(), 80))}); volume ${JSON.stringify(volume)}`
  })
  if (!added) {
    await check('user space: the remaining catalog / FTS / Settings checks', async () => { throw new Error('NOT-RUN: adding the folder failed, nothing after it can run') })
    return
  }

  vhd(`Dismount-Vhd '${vhdPath}'`, 'detach')
  await expectState('offline', 'drive detached')
  await reloadInLanguage(page, waitFor, 'en'); lang = 'en'
  await freshUserSpace()
  await check('catalog: detached, English UI - "not connected" mark', async () => {
    await waitFor('en mark', async () => (await content()).includes(`· ${L.en.us.notConnected}`), 30_000)
      .catch(async (e) => { throw new Error(`${e.message}; page shows "${oneLine(await content(), 200)}"`) })
    return oneLine(await offlineRow().first().textContent(), 80)
  })

  vhd(`Mount-Vhd '${vhdPath}' R`, 'attach')
  await expectState('online', 'drive attached again')

  listed.length = 0 // only listings after the letter change count
  ps(`Get-Partition -DriveLetter R | Set-Partition -NewDriveLetter S`, 'letter change')
  await expectState('online', 'drive letter R -> S', async () => {
    // the folder the page lists is the path it asks the service for (page console: "-> listLocalFolder {value: ...}")
    const asked = await waitFor('listLocalFolder on S:', async () => listed.find((l) => /listLocalFolder .*S:\\{1,2}kkrigdocs/i.test(l)) ?? false, 20_000)
      .catch(() => { throw new Error(`the page never listed S:\\${FOLDER}; folders it listed: ${listed.slice(-5).join(' | ') || 'none'}`) })
    const resolved = await serviceSays()
    if (!/S:\\{1,2}kkrigdocs/i.test(resolved)) throw new Error(`the service resolves the drive to ${resolved}`)
    return `, page listed "${oneLine(asked, 80)}", service resolves ${resolved}`
  })

  vhd(`Dismount-Vhd '${vhdPath}'`, 'detach')
  await freshUserSpace()
  await check('catalog: remove the root while its drive is detached', async () => {
    await waitFor('offline row', async () => (await offlineRow().count()) > 0, 60_000).catch(async () => {
      await reloadInLanguage(page, waitFor, lang); await freshUserSpace()
      await waitFor('offline row after reopening', async () => (await offlineRow().count()) > 0, 30_000)
    })
    const titles = [L.he.us.removeRoot, L.en.us.removeRoot]
    await domClick(offlineRow().first().locator(titles.map((t) => `[title="${t}"]`).join(', ')))
    await waitFor('confirm dialog', async () => (await page.locator('.dlg-actions .dlg-btn').count()) > 0, 10_000)
    await domClick(page.locator('.dlg-actions .dlg-btn.danger, .dlg-actions .dlg-btn.primary').last())
    await waitFor('row gone', async () => !(await content()).includes(FOLDER), 15_000)
    await waitFor('removal stored', async () => { const r = await storedRoots(); return Array.isArray(r) && !JSON.stringify(r).includes(FOLDER) }, 15_000)
    await reloadInLanguage(page, waitFor, lang)
    await freshUserSpace()
    if ((await content()).includes(FOLDER)) throw new Error('the root came back after reopening the page')
    return 'removed, stays removed after a reload'
  })

  // ── added in user-space FTS: joins the catalog ──
  const panelText = () => textOf(page, '.folder-index-panel')
  async function openIndexPanel() {
    // the first time (no folder index yet) the panel asks where indexes are kept: answered as a user would, the
    // first row (beside the app, the default); then the panel shows its folders and the add buttons. The question
    // shows only once the indexes were read (data-loaded); a failed first read (the service still starting) is read
    // again when the page opens, so the page is opened again.
    let shown = false
    for (let attempt = 1; !shown; attempt++) {
      await openRoute(page, '/user-space-search', 'user space search')
      await waitFor('search page', () => page.evaluate(() => !!document.querySelector('.us-search-page')), 30_000)
      const labels = [L.he.us.folderIndex.tabIndexes, L.en.us.folderIndex.tabIndexes]
      const tab = page.locator('.tab-btn').filter({ hasText: new RegExp(labels.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')) })
      if (!(await tab.count())) await domClick(page.locator([L.he.fts.bar.searchOptions, L.en.fts.bar.searchOptions].map((t) => `.us-search-page button[title="${t}"]`).join(', ')))
      await waitFor('index tab', async () => (await tab.count()) > 0, 10_000)
      await domClick(tab)
      await waitFor('index panel', () => page.evaluate(() => !!document.querySelector('.folder-index-panel')), 15_000)
      try {
        shown = await waitFor('index panel loaded', () => page.evaluate(() =>
          !document.querySelector('.folder-index-panel[data-loaded]') ? false
            : document.querySelector('.folder-index-panel .fi-location-choice') ? 'ask'
              : document.querySelector('.folder-index-panel .fi-browse') ? 'panel' : false), 15_000)
      } catch (e) {
        if (attempt >= 3) throw new Error(`${e.message}; panel: ${await panelText()}`)
      }
    }
    if (shown === 'ask') {
      await domClick(page.locator('.folder-index-panel .fi-location-choice button.option').first())
      await waitFor('location saved: the panel shows its folders', () => page.evaluate(() =>
        !document.querySelector('.folder-index-panel .fi-location-choice') && !!document.querySelector('.folder-index-panel .fi-browse')), 15_000)
    }
  }

  await check('index management: add the VHD folder in "index management" (it joins the catalog)', async () => {
    vhd(`Mount-Vhd '${vhdPath}' R`, 'attach')
    await waitFor('R: mounted', async () => fs.existsSync(`R:\\${FOLDER}\\${NOTE_FILE}`), 30_000)
    await openIndexPanel()
    await page.evaluate((f) => { window.__rigPickFolder = f }, `R:\\${FOLDER}`)
    await domClick(page.locator('.folder-index-panel .fi-browse'))
    const filesText = L[lang].us.folderIndex.filesCount.replace('{n}', '1')
    const status = await waitFor('indexed, 1 file', async () => {
      const t = await panelText()
      return t.includes(FOLDER) && t.includes(filesText) ? t : false
    }, 120_000).catch(async (e) => { throw new Error(`${e.message}; panel: ${oneLine(await panelText(), 500)}`) })
    await freshUserSpace() // waits for the roots to be drawn
    await waitFor('the indexed folder in the catalog', async () => (await content()).includes(FOLDER) && JSON.stringify(await storedRoots()).includes(FOLDER), 15_000)
    return `panel: ${oneLine(status, 200)}`
  })

  await check('index management: the folder is searchable while connected', async () => {
    await openRoute(page, '/user-space-search', 'user space search')
    await waitFor('search page', () => page.evaluate(() => !!document.querySelector('.us-search-page')), 30_000)
    // the folder button asks for a folder (pickFolder): the seam answers with the VHD folder
    await page.evaluate((f) => { window.__rigPickFolder = f }, `R:\\${FOLDER}`)
    await page.locator('.us-search-page input.search-input').first().fill(NOTE_WORD)
    await domClick(page.locator([L.he.fts.bar.folderSearch, L.en.fts.bar.folderSearch].map((t) => `.us-search-page button[title="${t}"]`).join(', ')))
    const hit = await waitFor('a result in the note file', async () => {
      const t = await textOf(page, '.folder-search')
      return t.includes(NOTE_SHOWN) && t.includes(NOTE_WORD) ? t : false
    }, 60_000).catch(async (e) => { throw new Error(`${e.message}; results: ${oneLine(await textOf(page, '.folder-search'), 400)}`) })
    return `results: ${oneLine(hit, 160)}`
  })

  async function expectPanelNotConnected(l) {
    await openIndexPanel()
    const mark = L[l].us.folderIndex.notConnected
    const t = await waitFor(`"${mark}" in the panel`, async () => { const s = await panelText(); return s.includes(FOLDER) && s.includes(mark) ? s : false }, 60_000)
      .catch(async (e) => { throw new Error(`${e.message}; panel: ${oneLine(await panelText(), 500)}`) })
    return oneLine(t, 200)
  }
  await check(`index management: detached -> "not connected" in the panel (${lang})`, async () => {
    vhd(`Dismount-Vhd '${vhdPath}'`, 'detach')
    return expectPanelNotConnected(lang)
  })
  lang = lang === 'en' ? 'he' : 'en'
  await check(`index management: same, other UI language (${lang})`, async () => {
    await reloadInLanguage(page, waitFor, lang)
    return expectPanelNotConnected(lang)
  })

  // ── Settings row: "open setup" while a console copy serves ──
  await runSettingsRowCheck({ page, check, waitFor, L, consoleErrors, hostRelease })

  await check('user space run: no unexpected page console errors', async () => {
    const unexpected = consoleErrors.filter((e) => !EXPECTED_CONSOLE.test(e))
    if (unexpected.length) throw new Error(`${unexpected.length}: ${unexpected.map((e) => oneLine(e, 300)).join(' | ')}`)
    return `none (${consoleErrors.length} expected ones: open-setup failures the checks cause, no seforim library on the runner)`
  })
}

// ── setup stub + checks shared by both scenarios ────────────────────────────
const setupDir = path.join(process.env.LOCALAPPDATA || '', 'KleiKodesh')
const setupPath = path.join(setupDir, 'KleiKodeshSetup.exe')
let stubBuilt = null

/** A stand-in KleiKodeshSetup.exe: stays open 10 minutes (so a second click finds it open). */
function placeSetupStub() {
  if (!stubBuilt) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kk-setup-stub-'))
    stubBuilt = path.join(dir, 'KleiKodeshSetup.exe')
    const src = 'public static class P { public static void Main(string[] a) { System.Threading.Thread.Sleep(600000); } }'
    ps(`Add-Type -TypeDefinition '${src}' -OutputAssembly '${stubBuilt}' -OutputType WindowsApplication`, 'compile setup stub')
  }
  fs.mkdirSync(setupDir, { recursive: true })
  fs.copyFileSync(stubBuilt, setupPath)
}
/** Ends the stand-in setups only: the processes running the stub's own path, and only on CI (never a real setup on a dev PC). */
export function killSetupStubs() {
  if (!onCi) return
  for (const line of setupProcesses()) {
    const [pid, exe] = line.split('|')
    if (exe && exe.toLowerCase() === setupPath.toLowerCase()) spawnSync('taskkill', ['/PID', pid, '/F'], { stdio: 'ignore' })
  }
}
/** Stub processes gone, its copy in %LOCALAPPDATA%\KleiKodesh and its build folder deleted. */
export function cleanupSetupStub() {
  if (!onCi) return
  killSetupStubs()
  try { fs.rmSync(setupPath, { force: true }) } catch { /* still closing */ }
  if (stubBuilt) { try { fs.rmSync(path.dirname(stubBuilt), { recursive: true, force: true }) } catch { /* best effort */ } stubBuilt = null }
}
function setupProcesses() {
  const out = ps(`@(Get-CimInstance Win32_Process -Filter "Name='KleiKodeshSetup.exe'" | ForEach-Object { "$($_.ProcessId)|$($_.ExecutablePath)|$($_.CommandLine)" }) -join "\`n"`, 'list setup processes')
  return out ? out.split(/\r?\n/).filter(Boolean) : []
}

/** Clicks "open setup" twice (started with --manage, then "already open"). Returns a summary. */
async function openSetupTwice({ page, waitFor, button, errorSelector, L, lang, consoleErrors, prefix }) {
  killSetupStubs()
  placeSetupStub()
  const before = consoleErrors.length
  await domClick(button())
  const procs = await waitFor('setup process', async () => { const p = setupProcesses(); return p.length ? p : false }, 20_000)
  if (procs.length !== 1) throw new Error(`expected one setup process, got ${procs.length}: ${procs.join(' ; ')}`)
  if (!/--manage\s*$/.test(procs[0])) throw new Error(`setup started without --manage: ${procs[0]}`)
  await domClick(button())
  const already = L[lang].comp.service.setupAlreadyOpen
  await waitFor(`"${already}" shown`, async () => (await textOf(page, errorSelector)).includes(already), 15_000)
  if (setupProcesses().length !== 1) throw new Error('a second setup was started')
  const logged = consoleErrors.slice(before).find((e) => e.includes(prefix) && e.includes('SetupAlreadyOpen'))
  if (!logged) throw new Error(`no "${prefix} ... SetupAlreadyOpen" in the page console: ${consoleErrors.slice(before).join(' | ') || 'nothing'}`)
  return `started "${procs[0].split('|')[2]}"; second click: "${already}"; console: ${logged.slice(0, 160)}`
}

async function runSettingsRowCheck({ page, check, waitFor, L, consoleErrors, hostRelease }) {
  if (!hostRelease) {
    await check('Settings row "open setup" (console copy serving)', async () => ({ notChecked: 'shown by a Release host only (CanInstallService is false in Debug)' }))
    return
  }
  const lang = await page.evaluate(() => (localStorage.getItem('uiLanguage') === 'en' ? 'en' : 'he'))
  const label = L[lang].set.advanced.install
  const row = () => page.locator('[data-section="section-localfiles"]')
  const button = () => row().locator('button.settings-btn').filter({ hasText: label }).first()
  await check(`Settings row: "${label}" shown while a console copy serves (${lang})`, async () => {
    await openRoute(page, '/settings', 'settings')
    await waitFor('settings row', async () => (await button().count()) > 0, 30_000)
      .catch(async (e) => { throw new Error(`${e.message}; section: ${(await textOf(page, '[data-section="section-localfiles"]')).slice(0, 300)}`) })
    return 'shown'
  })
  await check('Settings row: click opens setup --manage, second click "already open"', async () =>
    openSetupTwice({ page, waitFor, button, errorSelector: '[data-section="section-localfiles"]', L, lang, consoleErrors, prefix: '[settings] open setup failed' }))
  await check('Settings row: setup missing -> clear error + console', async () => {
    killSetupStubs()
    await waitFor('stub setup ended', async () => setupProcesses().length === 0, 15_000)
    fs.rmSync(setupPath, { force: true })
    const before = consoleErrors.length
    await domClick(button())
    const missing = L[lang].comp.service.setupMissing
    await waitFor(`"${missing}"`, async () => (await textOf(page, '[data-section="section-localfiles"]')).includes(missing), 15_000)
    const logged = consoleErrors.slice(before).find((e) => e.includes('SetupMissing'))
    if (!logged) throw new Error('SetupMissing not in the page console')
    return `"${missing}"; console: ${logged.slice(0, 200)}`
  })
  killSetupStubs()
}

// ── --service-banner ────────────────────────────────────────────────────────
export async function runServiceBannerChecks({ page, check, waitFor, consoleErrors, lang }) {
  const L = locales()
  if (!onCi) {
    await check('service banner', async () => ({ notChecked: 'changes %LOCALAPPDATA%\\KleiKodesh: GitHub Actions only' }))
    return
  }
  const T = L[lang].comp.service
  const banner = () => page.locator('.service-banner')
  const button = (text) => () => banner().locator('button.service-banner-retry').filter({ hasText: text }).first()

  await check(`banner: service not installed, "${T.openSetup}" + "${T.retry}" (${lang})`, async () => {
    placeSetupStub()
    await reloadInLanguage(page, waitFor, lang)
    // a data call must fail first: the home page makes some; open the catalog for good measure
    await openRoute(page, '/user-space', 'user space').catch(() => {})
    const text = await waitFor('banner', async () => (await banner().count()) ? textOf(page, '.service-banner') : false, 90_000)
    await waitFor(`"${T.openSetup}"`, async () => (await button(T.openSetup)().count()) > 0, 20_000)
      .catch(() => { throw new Error(`no open-setup button; banner: ${text}`) })
    if (!(await button(T.retry)().count())) throw new Error(`no "${T.retry}"; banner: ${text}`)
    return text.replace(/\s+/g, ' ').slice(0, 200)
  })

  await check(`banner: "${T.openSetup}" starts setup --manage; second click "already open" (${lang})`, async () =>
    openSetupTwice({ page, waitFor, button: button(T.openSetup), errorSelector: '.service-banner-error', L, lang, consoleErrors, prefix: '[service] open setup failed' }))

  await check(`banner: setup missing -> clear error + console (${lang})`, async () => {
    killSetupStubs()
    await waitFor('stub setup ended', async () => setupProcesses().length === 0, 15_000)
    fs.rmSync(setupPath, { force: true })
    const before = consoleErrors.length
    // the button shows only while setup exists (checked when the reason changes): it is still there from before
    if (!(await button(T.openSetup)().count())) throw new Error('the open-setup button went away')
    await domClick(button(T.openSetup)())
    await waitFor(`"${T.setupMissing}"`, async () => (await textOf(page, '.service-banner-error')).includes(T.setupMissing), 15_000)
    const logged = consoleErrors.slice(before).find((e) => e.includes('[service] open setup failed') && e.includes('SetupMissing'))
    if (!logged) throw new Error(`SetupMissing not in the page console: ${consoleErrors.slice(before).join(' | ') || 'nothing'}`)
    return `"${T.setupMissing}"; console: ${logged.slice(0, 200)}`
  })

  await check(`banner: "${T.retry}" runs and the banner stays (no service) (${lang})`, async () => {
    const before = (await rigActions(page)).filter((a) => a.name === 'retryService').length
    await domClick(button(T.retry)())
    // a new attempt: the host was asked again and answered (not ok - there is no service to start)
    const attempt = await waitFor('retryService answered', async () => {
      const tries = (await rigActions(page)).filter((a) => a.name === 'retryService')
      return tries.length > before && tries[tries.length - 1].done ? tries[tries.length - 1] : false
    }, 120_000)
    if (attempt.reply?.ok) throw new Error(`retry reported ok with no service: ${JSON.stringify(attempt.reply)}`)
    await waitFor('banner after retry', async () => (await banner().count()) > 0 && (await button(T.retry)().count()) > 0, 30_000)
    return `host answered ${JSON.stringify(attempt.reply)}; banner still shown: ${oneLine(await textOf(page, '.service-banner'), 100)}`
  })

  await check(`banner: setup missing -> no "${T.openSetup}" after a reload (${lang})`, async () => {
    await reloadInLanguage(page, waitFor, lang)
    await openRoute(page, '/user-space', 'user space').catch(() => {})
    await waitFor('banner', async () => (await banner().count()) > 0, 90_000)
    // positive signal: the page asked the host whether setup exists and got the answer
    // (the page may have asked before the seam was back after the reload: then the rig asks the host the same question)
    const status = await waitFor('getServiceStatus answered', async () => (await rigActions(page)).find((a) => a.name === 'getServiceStatus' && a.done) ?? false, 15_000)
      .catch(async () => ({ reply: await page.evaluate(() => window.__webviewAction('getServiceStatus')) }))
    if (status.reply?.setupAvailable) throw new Error(`host says setup is available: ${JSON.stringify(status.reply)}`)
    if (await button(T.openSetup)().count()) throw new Error('open setup offered with no setup on disk')
    return `host: ${JSON.stringify(status.reply)}; only "try again" offered`
  })
  killSetupStubs()
}
