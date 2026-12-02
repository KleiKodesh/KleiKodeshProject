/**
 * `--book-open` scenario of the hosted rig: opens real books in the real desktop host and prints the
 * book view's timing marks (src/utils/bookViewPerf.ts) for each open - page-side, through the real
 * relay -> service -> Core path. Needs the library (seforim.db) the service resolves.
 *
 * Output lines: `PERF book <id> <pass> | <label> | t <ms> | took <ms>` and `PERF book <id> <pass> | TOTAL ...`.
 * Pass 1 is the book's first open in this app run, pass 2 and 3 close it and open it again.
 */

const activeTab = (page) => page.evaluate(() => {
  const s = window.__khTest.tabStore
  const t = s.tabs.find((x) => x.id === s.activeTabId)
  return t ? { id: t.id, route: t.route } : null
})

export async function runBookOpenChecks({ page, check, waitFor, bookIds, passes = 3 }) {
  if (!bookIds.length) throw new Error('--books gave no book ids')
  await new Promise((r) => setTimeout(r, 8000)) // the launch PDF's own open settles first
  for (const bookId of bookIds) {
    await check(`book ${bookId}: opens and paints its text (${passes} passes)`, async () => {
      const summary = []
      for (let pass = 1; pass <= passes; pass++) {
        // The tab is made and, in the page, polled every frame until the first text is painted.
        const run = await page.evaluate(async (b) => {
          const t0 = performance.now()
          const tab = window.__khTest.tabStore.openTab({ route: '/book-view', title: 'book', bookId: b })
          const painted = await new Promise((resolve) => {
            const tick = () => {
              if (window.__khTest.bookViewPerf.entries().some((e) => e.label === 'view:firstTextPainted')) return resolve(performance.now() - t0)
              if (performance.now() - t0 > 90_000) return resolve(null)
              requestAnimationFrame(tick)
            }
            tick()
          })
          return { tabId: tab.id, totalMs: painted }
        }, bookId)
        if (run.totalMs == null) throw new Error(`pass ${pass}: the first text was not painted in 90 s`)
        await waitFor('book tab active', async () => (await activeTab(page))?.id === run.tabId, 20_000)
        // let the trailing requests (versions, editions, treatments, char counts) land
        await new Promise((r) => setTimeout(r, 2500))
        const entries = await page.evaluate(() => window.__khTest.bookViewPerf.entries())
        for (const e of entries)
          console.log(`PERF book ${bookId} pass ${pass} | ${e.label.padEnd(34)} | t ${e.sinceOrigin.toFixed(1).padStart(8)} ms | took ${e.duration == null ? '       -' : e.duration.toFixed(1).padStart(8)} ms`)
        console.log(`PERF book ${bookId} pass ${pass} | TOTAL tab created -> first text painted: ${run.totalMs.toFixed(1)} ms`)
        summary.push(`${run.totalMs.toFixed(0)} ms`)
        await page.evaluate((i) => window.__khTest.tabStore.closeTab(i), run.tabId)
        await new Promise((r) => setTimeout(r, 1000))
      }
      return summary.join(' / ')
    })
  }
}
