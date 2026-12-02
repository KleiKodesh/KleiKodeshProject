/**
 * `--book-open` scenario of the hosted rig: opens real books in the real desktop host and prints the
 * book view's timing marks (src/utils/bookViewPerf.ts) for each open - page-side, through the real
 * relay -> service -> Core path. Needs the library (seforim.db) the service resolves.
 *
 * Two arms, alternated per book (base, defer, base, defer, ...): `defer` holds the open's side calls
 * (getAllTocEntries, getLineCharCounts, getBookVersions) until the first text is painted
 * (window.__khDeferOpenCalls, see seforimApi.ts). Output: `PERF ...` mark lines, `ARM ...` per open.
 */

const activeTab = (page) => page.evaluate(() => {
  const s = window.__khTest.tabStore
  const t = s.tabs.find((x) => x.id === s.activeTabId)
  return t ? { id: t.id, route: t.route } : null
})

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] }

export async function runBookOpenChecks({ page, check, waitFor, bookIds, pairs = 5 }) {
  if (!bookIds.length) throw new Error('--books gave no book ids')
  await new Promise((r) => setTimeout(r, 8000)) // the launch PDF's own open settles first
  for (const bookId of bookIds) {
    await check(`book ${bookId}: base vs deferred side calls (${pairs} pairs)`, async () => {
      const painted = { base: [], defer: [] }
      for (let i = 0; i < pairs * 2; i++) {
        const arm = i % 2 === 0 ? 'base' : 'defer'
        const tabId = await page.evaluate(({ a, b }) => {
          window.__khDeferOpenCalls = a === 'defer'
          return window.__khTest.tabStore.openTab({ route: '/book-view', title: 'book', bookId: b }).id
        }, { a: arm, b: bookId })
        await waitFor('first text painted', () => page.evaluate(() => window.__khTest.bookViewPerf.entries().some((e) => e.label === 'view:firstTextPainted')), 60_000, 20)
        await waitFor('book tab active', async () => (await activeTab(page))?.id === tabId, 20_000)
        await new Promise((r) => setTimeout(r, 2500)) // the trailing requests land
        const entries = await page.evaluate(() => window.__khTest.bookViewPerf.entries())
        for (const e of entries)
          console.log(`PERF book ${bookId} ${arm} #${i} | ${e.label.padEnd(34)} | t ${e.sinceOrigin.toFixed(1).padStart(8)} ms | took ${e.duration == null ? '       -' : e.duration.toFixed(1).padStart(8)} ms`)
        const p = entries.find((e) => e.label === 'view:firstTextPainted').sinceOrigin
        const w = entries.find((e) => e.label === 'rpc:getBookLineWindow')?.duration ?? NaN
        painted[arm].push(p)
        console.log(`ARM book ${bookId} ${arm} #${i} | first text painted ${p.toFixed(1)} ms | getBookLineWindow ${w.toFixed(1)} ms`)
        await page.evaluate((id) => { window.__khDeferOpenCalls = false; window.__khTest.tabStore.closeTab(id) }, tabId)
        await new Promise((r) => setTimeout(r, 1000))
      }
      const fmt = (a) => a.map((v) => v.toFixed(0)).join(',')
      console.log(`ARM-SUMMARY book ${bookId} | base median ${median(painted.base).toFixed(0)} ms [${fmt(painted.base)}] | defer median ${median(painted.defer).toFixed(0)} ms [${fmt(painted.defer)}]`)
      return `base median ${median(painted.base).toFixed(0)} ms, defer median ${median(painted.defer).toFixed(0)} ms`
    })
  }
}
