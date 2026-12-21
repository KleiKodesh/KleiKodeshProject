/**
 * `--semantic` scenario of the hosted rig (semantic-search-journeys.yml, job ui): search by meaning as a new user
 * meets it, on the real app. The runner has Zayit's library laid out where Zayit keeps it (the workflow does that) and
 * no pack. The full-text search page, its options, the "search by meaning" tab: the download offer with its size,
 * the download with its progress (percent, MB), Cancel ("cancelled", offered again), the download again to the end
 * ("installed", Remove offered), then a search by meaning with result rows on screen. Texts checked in Hebrew, from
 * the app's own locale. Changes the machine (%AppData%): GitHub Actions only.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const frontendDir = path.resolve(here, '..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const oneLine = (s, n = 400) => String(s ?? '').replace(/\s+/g, ' ').slice(0, n)

const fts = JSON.parse(fs.readFileSync(path.join(frontendDir, 'src', 'i18n', 'locales', 'he', 'fullTextSearch.json'), 'utf8'))
const S = fts.semantic
/** The text before the " ({size})" part (the button shows the size of the download in it). */
const head = (s) => s.split('{')[0].replace(/\(\s*$/, '').trim()

/** The semantic tab's text, in every window the page draws. */
const tabText = (page) => page.evaluate(() => window.__khTest.allHostWindows()
  .flatMap((w) => [...w.document.querySelectorAll('.semantic-tab')]).map((e) => e.innerText).join('\n'))

/** The texts of the semantic tab's visible buttons. */
const buttonTexts = (page) => page.evaluate(() => window.__khTest.allHostWindows()
  .flatMap((w) => [...w.document.querySelectorAll('.semantic-tab button')]).filter((b) => b.offsetParent).map((b) => b.textContent.trim()))
/** A size as the tab writes it (SemanticSearchTab.vue mb()). */
const SIZE = String.raw`\d+(?:\.\d+)? (?:MB|GB)`

/** Clicks the first visible button whose text starts with `text` (inside `scope`, if given). */
const clickButton = (page, text, scope = '') => page.evaluate(({ text, scope }) => {
  for (const w of window.__khTest.allHostWindows())
    for (const b of w.document.querySelectorAll(`${scope} button`))
      if (b.offsetParent && b.textContent.trim().startsWith(text)) { b.click(); return true }
  throw new Error(`no button "${text}"`)
}, { text, scope })

export async function runSemanticChecks({ page, check, waitFor, log, query }) {
  if (process.env.GITHUB_ACTIONS !== 'true') {
    await check('search by meaning, new user', async () => ({ notChecked: 'changes %AppData%: GitHub Actions only' }))
    return
  }
  let text = ''
  let buttons = []
  const has = (label) => buttons.some((b) => b.startsWith(head(label)))
  const until = async (what, pred, ms) => {
    try { await waitFor(what, async () => { text = await tabText(page); buttons = await buttonTexts(page); return pred(text) }, ms, 500) }
    catch (e) {
      // The service's own status (library path and kind, pack, why unsupported): what the tab was drawn from.
      const status = await page.evaluate(() => window.__khTest.serviceCall('semanticStatus', {})).catch((err) => `(status: ${err})`)
      throw new Error(`${e.message}; the tab shows: ${oneLine(text)}; buttons: ${buttons.join(' | ')}; service status: ${oneLine(JSON.stringify(status), 1500)}`)
    }
    return `${oneLine(text)} [buttons: ${buttons.join(' | ')}]`
  }

  await check('the search page and its "search by meaning" tab', async () => {
    await page.evaluate(() => window.__khTest.tabStore.openTab({ route: '/search', title: '/search' }))
    await waitFor('search box', () => page.evaluate(() => window.__khTest.allHostWindows()
      .some((w) => [...w.document.querySelectorAll('.search-input')].some((e) => e.offsetParent))), 30_000)
    // A fresh search page shows the options as a card; after a search they open from the bar's options button.
    await page.evaluate((title) => {
      for (const w of window.__khTest.allHostWindows())
        for (const b of w.document.querySelectorAll(`[title="${title}"]`)) if (b.offsetParent) { b.click(); return }
    }, fts.bar.searchOptions)
    await waitFor('options tabs', () => page.evaluate((label) => window.__khTest.allHostWindows()
      .some((w) => [...w.document.querySelectorAll('.tab-btn')].some((b) => b.offsetParent && b.textContent.trim() === label)), S.tab), 15_000)
    await clickButton(page, S.tab, '')
    return await until('semantic tab', (t) => t.length > 0, 15_000)
  })

  await check('nothing installed: the download is offered with its size', async () =>
    until('download offer', () => buttons.some((b) => new RegExp(`^${head(S.download)} \\(${SIZE}\\)$`).test(b)), 180_000), 200_000)

  await check('download: progress with percent and MB, then cancel: cancelled and offered again', async () => {
    await clickButton(page, head(S.download), '.semantic-tab')
    const seen = await until('progress', (t) => new RegExp(`[1-9]\\d*% · ${SIZE} / ${SIZE}`).test(t) && has(S.cancel), 300_000)
    await clickButton(page, S.cancel, '.semantic-tab') // at once: a fast runner downloads the whole pack in a minute
    return `${seen} -> ${await until('cancelled', (t) => t.includes(S.phase.cancelled) && has(S.download), 60_000)}`
  }, 380_000)

  await check('download again to the end: installed, Remove offered', async () => {
    await clickButton(page, head(S.download), '.semantic-tab')
    return until('installed', (t) => t.includes(S.phase.installed) && has(S.remove) && !has(S.download) && !has(S.cancel), 45 * 60_000)
  }, 46 * 60_000)

  await check('a search by meaning shows result rows', async () => {
    // the "search by meaning" tab switched the page to searching by meaning
    if (!(await page.evaluate(() => window.__khTest.settingsStore.searchSemantic))) throw new Error('the page is not in search-by-meaning mode')
    await page.evaluate((q) => {
      for (const w of window.__khTest.allHostWindows())
        for (const i of w.document.querySelectorAll('.search-input')) if (i.offsetParent) {
          i.focus(); i.value = q; i.dispatchEvent(new w.Event('input', { bubbles: true }))
          i.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return
        }
      throw new Error('no search box')
    }, query)
    let rows = ''
    await waitFor('result rows', async () => {
      rows = await page.evaluate(() => window.__khTest.allHostWindows().flatMap((w) => [...w.document.querySelectorAll('.results-wrap')])
        // rows of a search by meaning carry its grade buttons
        .filter((e) => e.offsetParent && !e.querySelector('.empty-state') && e.querySelector('.grades')).map((e) => e.innerText).join('\n'))
      return rows.trim().length > 50
    }, 120_000, 500).catch((e) => { throw new Error(`${e.message}; page: ${oneLine(rows)}`) })
    log(`results: ${oneLine(rows, 300)}`)
    return oneLine(rows, 120)
  }, 150_000)
  await sleep(0)
}
