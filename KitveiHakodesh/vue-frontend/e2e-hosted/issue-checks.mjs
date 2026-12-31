/**
 * `--issue-checks` of the hosted rig: live checks for closed GitHub issues, in the real desktop host.
 *   #388 Ctrl+W on the last tab leaves the app open with a home tab.
 *   #389 the home page's search box holds the focus (caret ready to type).
 *   #467 the taskbar menu holds the workspaces beside all ten recent items (jump-list-check.ps1).
 *        A workspace picked there while the app is closed opens at once, with its own tabs and windows.
 *   #503 dark mode "as Windows": the app follows a switch of Windows' app theme, also after a reload, and saves nothing (windows-theme.ps1).
 *   #462 each workspace keeps its own windows: how many, where, how big, maximized or snapped (window-place.ps1).
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Ctrl+W as the reader presses it: a real keydown in the window the active tab is drawn in (every window is drawn by the page). */
const pressCtrlW = (page) => page.evaluate(() => {
  const wins = window.__khTest.allHostWindows?.() ?? [window]
  // the page host (wins[0]) is hidden and never the reader's window: as activeHostWindow(), a focused drawn window, else the first
  const drawn = wins.filter((x) => x !== window)
  const w = drawn.find((x) => x.document.hasFocus()) ?? drawn[0] ?? window
  const target = w.document.activeElement ?? w.document.body
  target.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true, bubbles: true, cancelable: true }))
})

const tabsNow = (page) => page.evaluate(() => {
  const s = window.__khTest.tabStore
  return { count: s.tabs.length, active: s.tabs.find((t) => t.id === s.activeTabId)?.route ?? null }
})

/** The home search box of whichever window draws it, and whether it is its document's focused element. */
const homeSearchFocus = (page) => page.evaluate(() => {
  const docs = [document, ...[...document.querySelectorAll('iframe')].map((f) => { try { return f.contentDocument } catch { return null } })]
  for (const w of window.__khTest.allHostWindows?.() ?? []) docs.push(w.document)
  for (const d of docs) {
    const input = d?.querySelector?.('.home-search-bar__field')
    if (input && input.offsetParent !== null) return { found: true, focused: d.activeElement === input }
  }
  return { found: false, focused: false }
})

/** The app's windows on screen, [{ handle, title, maximized, left, top, width, height, seen }] (the free place, and where it is seen); `set` ({ handle, place, maximized }) first places one. */
function appWindows(hostPid, set = null) {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'window-place.ps1')
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-HostPid', String(hostPid)]
  if (set) args.push('-Handle', String(set.handle), '-Place', set.place, ...(set.maximized ? ['-Maximized'] : []))
  const r = spawnSync('powershell.exe', args, { encoding: 'utf8', timeout: 60_000 })
  if (r.status !== 0) throw new Error(`${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}`.trim())
  return JSON.parse(r.stdout)
}

const placeText = (w) => w.maximized ? `maximized (free ${w.left},${w.top} ${w.width}x${w.height})` : w.seen
const layoutText = (windows) => windows.map(placeText).sort().join(' + ')

export async function runIssueChecks({ page, check, waitFor, hostAlive, hostDir }) {
  await check('#388 Ctrl+W on every tab leaves the app open with a home tab', async () => {
    let presses = 0
    for (let { count } = await tabsNow(page); count > 0 && presses < 20; presses++) {
      const before = await tabsNow(page)
      if (before.count === 1 && before.active === '/') break
      await pressCtrlW(page)
      await waitFor('a tab closed or home shown', async () => {
        const now = await tabsNow(page)
        return now.count < before.count || (now.count === 1 && now.active === '/')
      }, 10_000)
      count = (await tabsNow(page)).count
    }
    if (presses >= 20) throw new Error('20 presses did not close down to one home tab')
    // one more Ctrl+W on the lone home tab: the app must still be there
    await pressCtrlW(page)
    await new Promise((r) => setTimeout(r, 1500))
    if (!hostAlive()) throw new Error('the host process exited')
    const now = await tabsNow(page)
    if (now.count !== 1 || now.active !== '/') throw new Error(`tabs ${now.count}, active ${now.active}`)
    return `${presses} presses, host alive, 1 home tab`
  })

  await check('#389 the home search box has the focus', async () => {
    const f = await waitFor('home search box focused', async () => {
      const s = await homeSearchFocus(page)
      return s.found && s.focused ? s : false
    }, 15_000)
    return f ? 'focused' : ''
  })

  await check('#467 the taskbar menu holds the workspaces beside ten recent items', async () => {
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'jump-list-check.ps1')
    const r = spawnSync('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', script, '-HostDir', hostDir],
      { encoding: 'utf8', timeout: 60_000 })
    if (r.status !== 0) throw new Error(`${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}`.trim())
    return r.stdout.trim()
  })

  await check('#503 set to match Windows, the app follows its light and dark', async () => {
    const windowsTheme = (theme) => {
      const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'windows-theme.ps1')
      const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Theme', theme], { encoding: 'utf8', timeout: 60_000 })
      if (r.status !== 0) throw new Error(`${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}`.trim())
      return r.stdout.trim()
    }
    const shows = (side) => waitFor(`the app ${side}`, () => page.evaluate((s) =>
      window.__khTest?.themeStore.themePreset.endsWith(`-${s}`) && document.documentElement.classList.contains('dark') === (s === 'dark'), side), 15_000)
    const stored = () => page.evaluate(() => JSON.stringify(Object.entries(localStorage).filter(([k]) => k.includes('app.theme'))))
    const before = windowsTheme('light')
    try {
      await page.evaluate(() => window.__khTest.themeStore.setDarkMode('host'))
      await shows('light')
      const saved = await stored()
      windowsTheme('dark')
      const t0 = Date.now()
      await shows('dark')
      const ms = Date.now() - t0
      if (await stored() !== saved) throw new Error(`Windows' switch was saved as the user's choice: ${saved} -> ${await stored()}`)
      await page.reload()   // the injected fact is still "light"
      await shows('dark')
      windowsTheme('light')
      await shows('light')
      await page.evaluate(() => window.__khTest.themeStore.setDarkMode('light'))
      windowsTheme('dark')
      await new Promise((r) => setTimeout(r, 1500))
      await shows('light')
      return `dark ${ms} ms after Windows; a chosen mode stays`
    } finally { windowsTheme(before === 'dark' ? 'dark' : 'light') }
  })
}

/**
 * The checks of the windows the reader sees: `hostPid` is a host started as the reader starts it (KH_TEST_FULL_START), whose
 * windows the page opens; `snapLeft` snaps its n-th window to the screen's left half (Program.SnapDebug).
 */
export async function runIssueWindowChecks({ page, check, waitFor, hostPid, appRoot, snapLeft }) {
  await check('#462 each workspace keeps its own windows and their layout', async () => {
    const text = placeText, layout = layoutText
    const logFile = path.join(appRoot, 'logs', 'pdf-open.log')
    const story = () => fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter((l) => /page window|popup|contentReady|appReady/.test(l)).slice(-30).join(' | ') : ''
    const drawn = (count) => waitFor(`${count} window(s) drawn`, async () =>
      await page.evaluate(() => window.__khTest?.allHostWindows().length) === count + 1 && appWindows(hostPid).length === count, 30_000)
    /** Switches the workspace as the menu does; the windows on screen once the page has reloaded and they have settled. */
    const switchTo = async (id, count) => {
      const origin = await page.evaluate(() => performance.timeOrigin)
      await page.evaluate((wanted) => { setTimeout(() => void window.__khTest.switchWorkspaceAndReload(wanted), 0) }, id)
      await waitFor(`the page reloaded into workspace ${id}`, () => page.evaluate(([wanted, old]) =>
        performance.timeOrigin !== old && window.__khTest?.workspaceStore.activeId === wanted, [id, origin]), 20_000)
      await drawn(count).catch((e) => { throw new Error(`${e.message}; on screen ${JSON.stringify(appWindows(hostPid))}; ${story()}`) })
      await new Promise((r) => setTimeout(r, 1500)) // a snap settles in its own time
      return appWindows(hostPid)
    }
    const same = (what, now, wanted) => { if (layout(now) !== wanted) throw new Error(`${what}: left as ${wanted}, came back ${layout(now)}; ${story()}`) }

    await drawn(1)
    const { first, second } = await page.evaluate(async () => {
      const store = window.__khTest.workspaceStore
      return { first: store.activeId, second: (await store.createWorkspace('issue 462')).id }
    })
    // the first workspace: three windows - one free, one snapped, one maximized (places inside the runner's 1024x768 screen)
    const handles = [appWindows(hostPid)[0].handle]
    for (const count of [2, 3]) {
      await page.evaluate(() => { window.__khTest.tabStore.openNewWindow() })
      await drawn(count)
      handles.push(appWindows(hostPid).find((w) => !handles.includes(w.handle)).handle)
    }
    appWindows(hostPid, { handle: handles[0], place: '60,40,860,610' })
    appWindows(hostPid, { handle: handles[1], place: '120,90,700,500' })
    appWindows(hostPid, { handle: handles[2], place: '90,70,760,540', maximized: true })
    snapLeft(2)
    const snapped = await waitFor('the second window snapped', () => {
      const w = appWindows(hostPid).find((one) => one.handle === handles[1])
      return w.seen !== '120,90 700x500' && w
    }, 15_000)
    await new Promise((r) => setTimeout(r, 1000))
    // a window with only an unsaved page (the catalog) is one of the workspace's windows too
    await page.evaluate(() => { const s = window.__khTest.tabStore; s.updateTab(s.activeIdIn(s.extraWindowKeys[1]), { route: '/books', title: 'books' }) })
    await new Promise((r) => setTimeout(r, 1500)) // saved
    const a = layout(appWindows(hostPid))

    // a new workspace has no layout yet: one window, where one of these was
    const fresh = await switchTo(second, 1)
    if (!a.split(' + ').includes(text(fresh[0]))) throw new Error(`the new workspace's window at ${text(fresh[0])}, none of ${a}; ${story()}`)
    const b = layout(appWindows(hostPid, { handle: fresh[0].handle, place: '200,120,720,520' }))
    same('the first workspace', await switchTo(first, 3), a)
    same('the second workspace', await switchTo(second, 1), b)
    same('the first workspace again', await switchTo(first, 3), a)
    return `first: ${a} (snapped: ${snapped.seen}); second: ${b}`
  }, 300_000)
}

/**
 * The taskbar menu's workspaces with the app closed (#467), after runIssueWindowChecks: `page` shows its first workspace (three
 * windows). `restart(argument, run)` closes the app as the reader does, starts it with the argument and runs `run(page, hostPid)`.
 */
export async function runWorkspaceLaunchChecks({ page, hostPid, check, waitFor, restart }) {
  const state = (p) => p.evaluate(() => {
    const t = window.__khTest
    return t && { workspace: t.workspaceStore.activeId, tabs: t.tabStore.tabs.map((tab) => tab.route).sort().join(), windows: t.allHostWindows().length - 1, load: performance.getEntriesByType('navigation')[0].type }
  })
  const settled = async (p, pid, workspace, count) => {
    let last
    await waitFor(`workspace ${workspace} in ${count} window(s)`, async () => {
      last = { ...await state(p), screen: appWindows(pid).length }
      return last.workspace === workspace && last.windows === count && last.screen === count
    }, 40_000).catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(last)}`) })
    await new Promise((r) => setTimeout(r, 2500)) // a snap settles, and a second load would show
    return { ...await state(p), layout: layoutText(appWindows(pid)) }
  }
  const want = (what, now, wanted) => {
    for (const key of Object.keys(wanted)) if (now[key] !== wanted[key]) throw new Error(`${what}: ${key} is ${now[key]}, expected ${wanted[key]}; ${JSON.stringify(now)}`)
  }
  const link = (id) => 'kitveihakodeshapp://workspace/' + encodeURIComponent(id)
  let first, second, layoutOfFirst, one, two

  await check('#467 a tab opened as the workspace changes stays in its own workspace', async () => {
    ;[first, second] = await page.evaluate(() => { const s = window.__khTest.workspaceStore; return [s.activeId, s.workspaces.find((w) => w.id !== s.activeId).id] })
    layoutOfFirst = layoutText(appWindows(hostPid))
    await page.evaluate((id) => { setTimeout(() => {
      void window.__khTest.workspaceStore.switchWorkspace(id)
      window.__khTest.tabStore.openTab({ route: '/settings', title: 'settings' })
      location.reload()
    }, 0) }, second)
    two = await settled(page, hostPid, second, 1)
    if (two.tabs.includes('/settings')) throw new Error(`the first workspace's tabs are in the second: ${two.tabs}`)
    const [window1] = appWindows(hostPid)
    two.layout = layoutText(appWindows(hostPid, { handle: window1.handle, place: '180,110,740,530', maximized: true }))
    return `second: ${two.tabs}, ${two.layout}`
  }, 90_000)
  if (!two?.layout) return

  await restart(link(first), (p, pid) => check('#467 closed in the second workspace, started into the first: one load, its own tabs and windows', async () => {
    one = await settled(p, pid, first, 3)
    want('the first workspace', one, { load: 'navigate', layout: layoutOfFirst })
    if (!one.tabs.includes('/settings')) throw new Error(`its settings tab is gone: ${one.tabs}`)
    return `${one.tabs}, ${one.layout}`
  }, 90_000))
  await restart(link(second), (p, pid) => check('#467 closed in the first workspace, started into the second: one load, its own tabs and window', async () => {
    const now = await settled(p, pid, second, 1)
    want('the second workspace', now, { load: 'navigate', tabs: two.tabs, layout: two.layout })
    return `${now.tabs}, ${now.layout}`
  }, 90_000))
  await restart(null, (p, pid) => check('#467 the next plain start opens the workspace the app was closed in', async () => {
    const now = await settled(p, pid, second, 1)
    want('the second workspace', now, { load: 'navigate', tabs: two.tabs, layout: two.layout })
    return `${now.tabs}, ${now.layout}`
  }, 90_000))
}
