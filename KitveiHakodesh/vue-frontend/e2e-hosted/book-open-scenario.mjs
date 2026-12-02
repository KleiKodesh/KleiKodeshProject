/**
 * `--book-open` scenario of the hosted rig: opens real books in the real desktop host and prints the
 * book view's timing marks (src/utils/bookViewPerf.ts), page-side, through the real relay -> service -> Core path.
 *
 * Experiment design (per book): one discarded warm-up open, then ROUNDS rounds. Each round opens the book
 * once per arm, the arm order rotating (Latin square) so every arm takes every position equally:
 *   base   - the app as it is
 *   base2  - the same again (a CONTROL: base vs base2 is the noise floor of this setup)
 *   defer  - getAllTocEntries / getLineCharCounts / getBookVersions held until the first text is painted
 *            (window.__khDeferOpenCalls, see seforimApi.ts)
 * Output: `PERF ...` mark lines, `ARM ...` per open, `RESULT ...` per book (median, quartiles, every sample).
 */

const activeTab = (page) => page.evaluate(() => {
  const s = window.__khTest.tabStore
  const t = s.tabs.find((x) => x.id === s.activeTabId)
  return t ? { id: t.id, route: t.route } : null
})

const sorted = (a) => [...a].sort((x, y) => x - y)
const q = (a, p) => { const s = sorted(a); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
const stat = (a) => `median ${q(a, 0.5).toFixed(0)} (q1 ${q(a, 0.25).toFixed(0)}, q3 ${q(a, 0.75).toFixed(0)}, min ${q(a, 0).toFixed(0)}, max ${q(a, 1).toFixed(0)}) n=${a.length}`

const ARMS = ['base', 'base2', 'defer']
const SIDE_CALLS = ['rpc:getAllTocEntries', 'rpc:getLineCharCounts', 'rpc:getBookVersions']

export async function runBookOpenChecks({ page, check, waitFor, bookIds, rounds = 12 }) {
  if (!bookIds.length) throw new Error('--books gave no book ids')
  await new Promise((r) => setTimeout(r, 8000)) // the launch PDF's own open settles first

  async function openOnce(bookId, arm, label) {
    const tabId = await page.evaluate(({ a, b }) => {
      window.__khDeferOpenCalls = a === 'defer'
      return window.__khTest.tabStore.openTab({ route: '/book-view', title: 'book', bookId: b }).id
    }, { a: arm, b: bookId })
    await waitFor('first text painted', () => page.evaluate(() => window.__khTest.bookViewPerf.entries().some((e) => e.label === 'view:firstTextPainted')), 60_000, 20)
    await waitFor('book tab active', async () => (await activeTab(page))?.id === tabId, 20_000)
    await new Promise((r) => setTimeout(r, 2500)) // the trailing requests land
    const entries = await page.evaluate(() => window.__khTest.bookViewPerf.entries())
    await page.evaluate((id) => { window.__khDeferOpenCalls = false; window.__khTest.tabStore.closeTab(id) }, tabId)
    await new Promise((r) => setTimeout(r, 800))
    const at = (l) => entries.find((e) => e.label === l)?.sinceOrigin ?? NaN
    const win = entries.find((e) => e.label === 'rpc:getBookLineWindow')?.duration ?? NaN
    const row = { painted: at('view:firstTextPainted'), win, side: Object.fromEntries(SIDE_CALLS.map((c) => [c, at(c)])) }
    console.log(`ARM book ${bookId} ${label} ${arm} | painted ${row.painted.toFixed(1)} | window rpc ${win.toFixed(1)} | toc ${row.side['rpc:getAllTocEntries'].toFixed(0)} charcounts ${row.side['rpc:getLineCharCounts'].toFixed(0)} versions ${row.side['rpc:getBookVersions'].toFixed(0)} (done at, ms)`)
    return { row, entries }
  }

  for (const bookId of bookIds) {
    await check(`book ${bookId}: base vs base2 (control) vs deferred side calls (${rounds} rounds)`, async () => {
      await openOnce(bookId, 'base', 'warm-up (discarded)')
      const got = Object.fromEntries(ARMS.map((a) => [a, []]))
      for (let r = 0; r < rounds; r++) {
        const order = ARMS.map((_, i) => ARMS[(i + r) % ARMS.length]) // Latin square rotation
        for (const arm of order) {
          const { row, entries } = await openOnce(bookId, arm, `round ${r} pos ${order.indexOf(arm)}`)
          got[arm].push(row)
          if (r === 0) for (const e of entries)
            console.log(`PERF book ${bookId} ${arm} | ${e.label.padEnd(34)} | t ${e.sinceOrigin.toFixed(1).padStart(8)} ms | took ${e.duration == null ? '       -' : e.duration.toFixed(1).padStart(8)} ms`)
        }
      }
      for (const arm of ARMS) {
        console.log(`RESULT book ${bookId} ${arm.padEnd(5)} | painted ${stat(got[arm].map((x) => x.painted))}`)
        console.log(`RESULT book ${bookId} ${arm.padEnd(5)} | samples ${got[arm].map((x) => x.painted.toFixed(0)).join(',')}`)
        console.log(`RESULT book ${bookId} ${arm.padEnd(5)} | window rpc ${stat(got[arm].map((x) => x.win))}`)
        for (const c of SIDE_CALLS) console.log(`RESULT book ${bookId} ${arm.padEnd(5)} | ${c} done at ${stat(got[arm].map((x) => x.side[c]).filter((v) => !Number.isNaN(v)))}`)
      }
      return ARMS.map((a) => `${a} ${q(got[a].map((x) => x.painted), 0.5).toFixed(0)}`).join(' / ')
    })
  }
}
