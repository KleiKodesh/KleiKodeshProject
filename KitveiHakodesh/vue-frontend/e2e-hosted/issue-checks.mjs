/**
 * `--issue-checks` of the hosted rig: live checks for closed GitHub issues, in the real desktop host.
 *   #388 Ctrl+W on the last tab leaves the app open with a home tab.
 *   #389 the home page's search box holds the focus (caret ready to type).
 *   #467 the taskbar menu holds the workspaces beside all ten recent items (jump-list-check.ps1).
 *   #462 a workspace switch leaves the window at its place, size and maximized state (window-place.ps1).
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

/** The app's windows on screen, [{ handle, title, maximized, left, top, width, height }] (the free place of a maximized one); `set` first places the only one. */
function appWindows(hostPid, set = '') {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'window-place.ps1')
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-HostPid', String(hostPid), ...(set ? ['-Set', set] : [])],
    { encoding: 'utf8', timeout: 60_000 })
  if (r.status !== 0) throw new Error(`${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}`.trim())
  return JSON.parse(r.stdout)
}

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
}

/** The checks of the windows the reader sees: `hostPid` is a host started as the reader starts it (KH_TEST_FULL_START), whose windows the page opens. */
export async function runIssueWindowChecks({ page, check, waitFor, hostPid, appRoot }) {
  await check('#462 a workspace switch keeps the window at its place, size and maximized', async () => {
    const placeText = (w) => `${w.maximized ? 'maximized, free place ' : ''}${w.left},${w.top} ${w.width}x${w.height}`
    const logFile = path.join(appRoot, 'logs', 'pdf-open.log')
    const logLines = () => fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split(/\r?\n/) : []
    const windowStory = (from) => logLines().slice(from).filter((l) => /page window|popup|contentReady|appReady|---- start/.test(l)).join(' | ')
    /** Switches the workspace as the menu does; the one window on screen once the page has reloaded, and what the app logged of its windows. */
    const switchTo = async (id) => {
      const before = appWindows(hostPid).map((w) => w.handle)
      const logged = logLines().length
      const origin = await page.evaluate(() => performance.timeOrigin)
      await page.evaluate((wanted) => { setTimeout(() => void window.__khTest.switchWorkspaceAndReload(wanted), 0) }, id)
      await waitFor(`the page reloaded into workspace ${id}`, () => page.evaluate(([wanted, old]) =>
        performance.timeOrigin !== old && window.__khTest?.workspaceStore.activeId === wanted && window.__khTest.allHostWindows().length > 1, [id, origin]), 20_000).catch(async (e) => {
          const state = await page.evaluate((old) => ({ reloaded: performance.timeOrigin !== old, active: window.__khTest?.workspaceStore.activeId, windows: window.__khTest?.allHostWindows().length,
            keys: window.__khTest?.tabStore.extraWindowKeys, tabs: window.__khTest?.tabStore.tabs.map((t) => `${t.id}:${t.windowKey ?? ''}:${t.route}`) }), origin)
          throw new Error(`${e.message}; page ${JSON.stringify(state)}; on screen ${JSON.stringify(appWindows(hostPid))}; since the start: ${windowStory(0)}`)
        })
      await new Promise((r) => setTimeout(r, 1500)) // the old window may still be closing
      const now = appWindows(hostPid)
      const story = windowStory(logged)
      if (now.length !== 1) throw new Error(`${now.length} windows on screen: ${JSON.stringify(now)}; ${story}`)
      return { ...now[0], story: `${before.includes(now[0].handle) ? 'the same window' : 'opened again'}; ${story}` }
    }
    // the window of the page, no longer the startup picture's
    await waitFor('the first window drawn', () => page.evaluate(() => window.__khTest.allHostWindows().length === 2), 30_000)
    await waitFor('one window on screen', () => appWindows(hostPid).length === 1, 30_000)
    const { first, second } = await page.evaluate(async () => {
      const store = window.__khTest.workspaceStore
      return { first: store.activeId, second: (await store.createWorkspace('issue 462')).id }
    })
    const told = []
    // not the default 1000x750, and inside the runner's 1024x768 screen
    for (const [set, to] of [['normal', second], ['maximized', first]]) {
      const [left] = appWindows(hostPid, set)
      const back = await switchTo(to)
      if (placeText(back) !== placeText(left)) throw new Error(`${set}: was ${placeText(left)}, came back ${placeText(back)}; ${back.story}`)
      if (back.maximized !== (set === 'maximized')) throw new Error(`${set}: the window was not set (${placeText(back)})`)
      told.push(`${placeText(back)} (${back.story})`)
    }
    return told.join('; ')
  })
}
