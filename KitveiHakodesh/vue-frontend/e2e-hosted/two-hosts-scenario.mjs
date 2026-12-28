// The desktop app and the Word pane open together (issue 430): two host PROCESSES on one browser profile, the second in
// Word-pane mode (KH_TEST_WORD_PANE), both registered with the real service. A change in one must show in the other with no
// reload and no focus. Word itself is not involved.
import fs from 'node:fs'
import path from 'node:path'

const FLAG = '__pendingDbSwitch'
const LOCK = 'kitvei-hakodesh.dbSwitch'
const must = (cond, msg) => { if (!cond) throw new Error(msg) }
const ready = (page) => page.evaluate(() => !!window.__khTest)
const folders = (page) => page.evaluate(() => window.__khTest.userSpaceStore.roots.map((r) => r.path))
const visibility = (page) => page.evaluate(() => document.visibilityState)

export async function runTwoHostsChecks({ page: app, check, waitFor, root, log, startWordPane }) {
  let word = null
  await check('two hosts: the Word pane process opens on the same profile', async () => {
    startWordPane()
    const browser = app.context().browser()
    word = await waitFor('the second page', async () => {
      for (const p of browser.contexts().flatMap((c) => c.pages()))
        if (p !== app && p.url().includes('kitveihakodesh-app') && await ready(p)) return p
      return false
    }, 90_000)
    word.on('console', (m) => { if (m.type() === 'error') log(`[word-pane error] ${m.text().slice(0, 300)}`) })
    for (const p of [app, word]) await p.evaluate(() => window.__khTest.userSpaceStore.ensureLoaded())
    return `visibility: app ${await visibility(app)}, pane ${await visibility(word)}`
  })
  if (!word) return

  const pairs = [['app', app, 'pane', () => word], ['pane', word, 'app', () => app]]
  for (const [from, source, to, target] of pairs) {
    await check(`two hosts: a folder added in the ${from} shows in the ${to}`, async () => {
      const dir = path.join(root, `folder-from-${from}`)
      fs.mkdirSync(dir, { recursive: true })
      const t0 = Date.now()
      await source.evaluate((d) => { window.__khTest.userSpaceStore.addComputerFolder(d) }, dir)
      await waitFor('the folder', async () => (await folders(target())).includes(dir), 10_000, 50)
      return `${Date.now() - t0} ms`
    })
    await check(`two hosts: a setting and the theme changed in the ${from} show in the ${to}`, async () => {
      const [spacing, theme, size] = from === 'app' ? [1.9, 'default-dark', 133] : [1.4, 'default-light', 121]
      const t0 = Date.now()
      await source.evaluate(([l, t, s]) => {
        const { settingsStore, themeStore } = window.__khTest
        settingsStore.fontSize = s
        settingsStore.linePadding = l
        themeStore.themePreset = t
      }, [spacing, theme, size])
      await waitFor('the values', () => target().evaluate(([l, t]) => window.__khTest.settingsStore.linePadding === l && window.__khTest.themeStore.themePreset === t, [spacing, theme]), 10_000, 50)
      const ms = Date.now() - t0
      // The Word pane keeps a text size of its own (settingsStore SETTINGS_FONT_SIZE); saved before the line spacing, it would be here by now.
      must(await target().evaluate((s) => window.__khTest.settingsStore.fontSize !== s, size), `the text size of the ${from} reached the ${to}`)
      return `${ms} ms, each its own text size`
    })
  }

  await check('two hosts: folders added in both at the same moment are all kept', async () => {
    const dirs = ['a', 'b'].map((n) => path.join(root, `same-moment-${n}`))
    dirs.forEach((d) => fs.mkdirSync(d, { recursive: true }))
    await Promise.all([app, word].map((p, i) => p.evaluate((d) => { window.__khTest.userSpaceStore.addComputerFolder(d) }, dirs[i])))
    for (const p of [app, word]) await waitFor('both folders', async () => { const f = await folders(p); return dirs.every((d) => f.includes(d)) }, 10_000)
    return 'both, in both'
  })

  await check('two hosts: one change is not answered back and forth', async () => {
    const seen = await app.evaluate(async () => {
      const names = []
      void (async () => { for await (const c of window.__khTest.serviceStream('sharedDataChangesStream')) if (c.name) names.push(c.name) })()
      await new Promise((r) => setTimeout(r, 500))
      window.__khTest.settingsStore.fontSize = 127
      await new Promise((r) => setTimeout(r, 2500))
      return names
    })
    must(seen.length >= 1, 'the change was not announced')
    must(seen.length <= 2, `announced ${seen.length} times: ${seen.join(', ')}`)
    return `announced ${seen.length} time(s)`
  })

  await check('two hosts: storage events and locks reach the other process', async () => {
    await word.evaluate(() => {
      window.__storageSeen = false
      window.addEventListener('storage', (e) => { if (e.key === 'rig.probe') window.__storageSeen = true })
    })
    await app.evaluate(() => { localStorage.setItem('rig.probe', '1'); localStorage.removeItem('rig.probe') })
    await waitFor('the storage event', () => word.evaluate(() => window.__storageSeen), 10_000)
    await app.evaluate(() => new Promise((held) => { void navigator.locks.request('rig.lock', () => new Promise((free) => { window.__free = free; held() })) }))
    const free = () => word.evaluate(() => navigator.locks.request('rig.lock', { ifAvailable: true }, (l) => l !== null))
    must(!(await free()), 'the pane got a lock the app holds')
    await app.evaluate(() => window.__free())
    await waitFor('the lock', free, 5_000)
    return 'both'
  })

  const marked = () => word.evaluate(() => window.__rigMark === 1).catch(() => true)
  const mark = () => word.evaluate(() => { window.__rigMark = 1 })
  await check('two hosts: a pane opened during a library switch waits for it, then starts clean', async () => {
    await app.evaluate(([flag, lock]) => new Promise((held) => {
      void navigator.locks.request(lock, () => new Promise((free) => { window.__free = free; localStorage.setItem(flag, String(Date.now())); held() }))
    }), [FLAG, LOCK])
    await word.reload({ waitUntil: 'domcontentloaded' })
    await waitFor('the pane', () => ready(word), 60_000)
    must(await word.evaluate((f) => localStorage.getItem(f) !== null, FLAG), 'the starting pane took the flag down')
    await mark()
    await app.evaluate((f) => { localStorage.removeItem(f); window.__free() }, FLAG)
    await waitFor('the reload', async () => !(await marked()) && await ready(word), 30_000)
    return 'flag kept, then reloaded'
  })

  await check('two hosts: a switch whose page died does not hold the pane up', async () => {
    // Every start of each page is counted: recoveries must not set each other off.
    for (const p of [app, word]) await p.addInitScript(() => { if (window === top) sessionStorage.setItem('rig.starts', String(Number(sessionStorage.getItem('rig.starts') ?? 0) + 1)) })
    await app.evaluate(() => { window.__rigMark = 1 })
    await app.evaluate((f) => localStorage.setItem(f, String(Date.now())), FLAG)   // a fresh flag, and nobody holds the lock
    await waitFor('the flag taken down by the pane\'s new start', () => app.evaluate((f) => localStorage.getItem(f) === null, FLAG), 30_000)
    // The flag going down reloads the app's page as well, like every other page of the profile.
    await waitFor('the app reloaded', () => app.evaluate(() => window.__rigMark !== 1 && !!window.__khTest), 60_000)
    await waitFor('the pane', () => ready(word), 60_000)
    await new Promise((r) => setTimeout(r, 6000))
    const starts = []
    for (const p of [app, word]) starts.push(await p.evaluate(() => Number(sessionStorage.getItem('rig.starts'))))
    must(starts.every((n) => n >= 1 && n <= 2), `starts: app ${starts[0]}, pane ${starts[1]}`)
    must(await app.evaluate((f) => localStorage.getItem(f) === null, FLAG), 'the flag is up again')
    return `starts: app ${starts[0]}, pane ${starts[1]}`
  })

  await check('two hosts: every folder is still there after a restart of the pane', async () => {
    for (const p of [app, word]) await p.evaluate(() => window.__khTest.userSpaceStore.ensureLoaded())
    const [a, w] = [await folders(app), await folders(word)]
    must(a.length >= 4 && JSON.stringify(a) === JSON.stringify(w), `app ${a.length}, pane ${w.length}`)
    return `${a.length} folders in both`
  })
}
