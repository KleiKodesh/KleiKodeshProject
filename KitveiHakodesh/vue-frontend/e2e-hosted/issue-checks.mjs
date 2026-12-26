/**
 * `--issue-checks` of the hosted rig: live checks for closed GitHub issues, in the real desktop host.
 *   #388 Ctrl+W on the last tab leaves the app open with a home tab.
 *   #389 the home page's search box holds the focus (caret ready to type).
 *   #467 the taskbar menu holds the workspaces beside all ten recent items (jump-list-check.ps1).
 */
import { spawnSync } from 'node:child_process'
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
