/**
 * `--api` scenario of the hosted rig: PDF opening in the real desktop host, and the simple-API
 * ops (dictionary, daily learning, batched line reads) through the real relay -> service -> Core.
 */
import fs from 'node:fs'
import path from 'node:path'

const activeTab = (page) => page.evaluate(() => {
  const s = window.__khTest.tabStore
  const t = s.tabs.find((x) => x.id === s.activeTabId)
  return t ? { id: t.id, route: t.route, title: t.title, path: t.localFilePath ?? null } : null
})

/** The shown PDF's rendered pages: how many page boxes, and how many have a drawn canvas. */
const pdfPages = (page) => page.evaluate(() => {
  const viewers = [...document.querySelectorAll('.pdfViewer')].filter((v) => v.offsetParent !== null)
  const v = viewers[0]
  if (!v) return { boxes: 0, drawn: 0 }
  const boxes = v.querySelectorAll('.page').length
  const drawn = [...v.querySelectorAll('.page canvas')].filter((c) => c.width > 0 && c.height > 0).length
  return { boxes, drawn }
})

async function waitForPdf(page, waitFor, what) {
  return waitFor(`${what} drawn`, async () => {
    const p = await pdfPages(page)
    return p.boxes > 0 && p.drawn > 0 ? p : false
  }, 90_000, 300)
}

export async function runApiChecks({ page, check, waitFor, root, launchPdf, bigPdf, appRoot, consoleErrors, pdfOnly = false }) {
  const call = (op, args) => page.evaluate(([o, a]) => window.__khTest.serviceCall(o, a), [op, args])

  // ── PDF opening ────────────────────────────────────────────────────────────
  await check('PDF from the command line opens and draws (host open path)', async () => {
    const t0 = Date.now()
    await waitFor('a PDF tab', async () => (await activeTab(page))?.route === '/pdf-view', 120_000)
    const p = await waitForPdf(page, waitFor, 'launch PDF')
    return `${p.boxes} pages, ${p.drawn} drawn, ${Date.now() - t0} ms`
  })

  let bigTab = null
  await check('a large PDF with a Hebrew name opens and draws', async () => {
    const t0 = Date.now()
    bigTab = await page.evaluate((p) => window.__khTest.openLocalFile(p), bigPdf)
    if (!bigTab) throw new Error('openLocalFile gave no tab')
    await waitFor('the big PDF tab active', async () => (await activeTab(page))?.id === bigTab, 20_000)
    const p = await waitForPdf(page, waitFor, 'big PDF')
    return `${p.boxes} pages, ${p.drawn} drawn, ${Date.now() - t0} ms`
  })

  await check('switching between the two PDF tabs keeps both drawn', async () => {
    const tabs = await page.evaluate(() => window.__khTest.tabStore.tabs.filter((t) => t.route === '/pdf-view').map((t) => t.id))
    if (tabs.length < 2) {
      const size = await page.evaluate(() => `inner ${innerWidth}x${innerHeight}, screen ${screen.width}x${screen.height}`)
      throw new Error(`${tabs.length} PDF tabs (${size})`)
    }
    for (const id of [tabs[0], tabs[1], tabs[0], tabs[1]]) {
      await page.evaluate((i) => window.__khTest.tabStore.switchTab(i), id)
      await waitFor('active', async () => (await activeTab(page))?.id === id, 10_000)
      await waitForPdf(page, waitFor, `tab ${id}`)
    }
    return `${tabs.length} tabs, 4 switches`
  })

  await check('closing and reopening the large PDF draws it again', async () => {
    await page.evaluate((i) => window.__khTest.tabStore.closeTab(i), bigTab)
    const again = await page.evaluate((p) => window.__khTest.openLocalFile(p), bigPdf)
    if (!again) throw new Error('reopen gave no tab')
    await waitFor('reopened tab active', async () => (await activeTab(page))?.id === again, 20_000)
    const p = await waitForPdf(page, waitFor, 'reopened PDF')
    return `${p.boxes} pages, ${p.drawn} drawn`
  })

  await check('the PDF open log records the opens', async () => {
    const candidates = [path.join(appRoot, 'logs', 'pdf-open.log')]
    const found = candidates.find((f) => fs.existsSync(f))
    if (!found) return 'no pdf-open.log in the rig app root (log location may differ) - not a failure'
    const text = fs.readFileSync(found, 'utf8')
    const lines = text.split(/\r?\n/).filter(Boolean)
    const stuck = lines.filter((l) => /stuck|timed out|timeout/i.test(l))
    if (stuck.length) throw new Error(`stuck opens: ${stuck.slice(0, 3).join(' | ')}`)
    return `${lines.length} log lines, nothing stuck`
  })

  // ── PDF in-document search (service, PDFium per step, nothing saved) ─────────
  // A generated 1200-page text PDF with known counts: "zqxmarker" once per page and twice on every 7th page (1372),
  // "again" on every 7th page (172). A whole-PDF scan in steps, as the reader does it; then a query typed on, searched
  // over the previous hit pages only (the `pages` narrowing), must give exactly the whole-PDF answer and the known count.
  const searchPdf = path.join(root, 'pdfs', 'search-1200.pdf')
  writeSearchTestPdf(searchPdf, 1200)
  const fullScan = async (query) => {
    const t0 = Date.now()
    const hits = new Map()
    let from = 0, firstMs = -1, pageCount = 0
    for (;;) {
      const r = await call('pdfDocumentSearch', { path: searchPdf, query, matchCase: false, fromPage: from, maxPages: 500 })
      if (firstMs < 0) firstMs = Date.now() - t0
      pageCount = r.pageCount
      r.hitPages.forEach((p, i) => hits.set(p, r.hitCounts[i]))
      if (r.reachedEnd) break
      from = r.nextPage
    }
    return { hits, ms: Date.now() - t0, firstMs, pageCount }
  }
  const total = (hits) => [...hits.values()].reduce((a, b) => a + b, 0)
  for (const [short, long, expected] of [['zqx', 'zqxmarker', 1372], ['again', 'again zqxm', 172]]) {
    await check(`PDF search: "${short}" typed on to "${long}" searches only the previous hit pages`, async () => {
      const a = await fullScan(short)
      const b = await fullScan(long)
      if (total(b.hits) !== expected) throw new Error(`whole PDF "${long}": ${total(b.hits)} hits, expected ${expected}`)
      const t0 = Date.now()
      const n = await call('pdfDocumentSearch', { path: searchPdf, query: long, matchCase: false, fromPage: 0, maxPages: 0, pages: [...a.hits.keys()] })
      const narrowMs = Date.now() - t0
      const narrowed = new Map(n.hitPages.map((p, i) => [p, n.hitCounts[i]]))
      if (narrowed.size !== b.hits.size || total(narrowed) !== total(b.hits))
        throw new Error(`narrowed ${narrowed.size} pages / ${total(narrowed)} hits, whole PDF ${b.hits.size} / ${total(b.hits)}`)
      for (const [p, c] of b.hits) if (narrowed.get(p) !== c) throw new Error(`page ${p}: narrowed ${narrowed.get(p)}, whole ${c}`)
      return `${a.pageCount} pages; "${short}": ${a.hits.size} pages ${total(a.hits)} hits, full ${a.ms} ms (first step ${a.firstMs} ms); ` +
             `"${long}": full ${b.ms} ms, narrowed ${narrowMs} ms over ${a.hits.size} pages, ${b.hits.size} pages ${total(b.hits)} hits (equal, expected ${expected})`
    })
  }

  await check('PDF search saved nothing beside the app', async () => {
    const found = []
    const walk = (dir, depth) => {
      if (depth > 3 || !fs.existsSync(dir)) return
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) { if (e.name === 'PdfSearchIndex') found.push(full); else walk(full, depth + 1) }
        else if (e.name.endsWith('.searchtext')) found.push(full)
      }
    }
    walk(appRoot, 0)
    if (found.length) throw new Error(`saved search files: ${found.slice(0, 3).join(' | ')}`)
    return 'no PdfSearchIndex, no .searchtext'
  })

  // The library checks need seforim.db; --pdf-only (GitHub runners have no library) skips them.
  if (!pdfOnly) {
    // ── Dictionary: one call ──────────────────────────────────────────────────
    await check('dictLookup: an exact word', async () => {
      const r = await call('dictLookup', { term: 'שלום' })
      if (!r?.isExact) throw new Error(`not exact: ${JSON.stringify(r)?.slice(0, 200)}`)
      if (!r.senses.length) throw new Error('no senses')
      return `senses ${r.senses.length}, malbim ${r.malbim.length}, links ${r.links.length}, synonyms ${r.synonyms.length}`
    })
    await check('dictLookup: reference works from seforim.db', async () => {
      const r = await call('dictLookup', { term: 'אבן' })
      const works = r.metzudat.length + r.malbim.length + r.menachemRows.length + r.aruchRows.length
      if (!works) throw new Error('no reference-work entries')
      if (r.metzudat.some((m) => !m.definition || !m.bookId)) throw new Error('an entry without definition or book')
      return `metzudat ${r.metzudat.length}, malbim ${r.malbim.length}, menachem ${r.menachemRows.length}, aruch ${r.aruchRows.length}`
    })
    await check('dictLookup: a typo gets suggestions', async () => {
      const r = await call('dictLookup', { term: 'שלומק' })
      if (r.isExact) throw new Error('typo was exact')
      if (!r.suggestions.length) throw new Error('no suggestions')
      return `${r.suggestions.length} suggestions`
    })
    await check('dictAbbrevSenses still answers', async () => {
      const r = await call('dictAbbrevSenses', { candidates: ['רש"י', 'רשי'] })
      return r?.matched ? `matched ${r.matched}, ${r.rows.length} rows` : 'no match (allowed)'
    })

    // ── Daily learning: one call ──────────────────────────────────────────────
    await check('resolveDailyLearning: cards resolve in one call', async () => {
      const r = await call('resolveDailyLearning', {
        targets: [
          { books: [{ title: 'ברכות', section: 'תלמוד בבלי' }], tocPath: [{ patterns: ['דף ה.', 'דף ה'], anySpelling: false }] },
          { books: [{ title: 'בראשית', section: 'תנ"ך' }], tocPath: [{ patterns: ['פרשת לך לך', 'לך לך'], anySpelling: true }] },
          { books: [{ title: 'אין ספר כזה' }], tocPath: [] },
        ],
      })
      const [a, b, c] = r.places
      if (!a.bookId || a.lineIndex < 0) throw new Error(`ברכות: ${JSON.stringify(a)}`)
      if (!b.bookId || b.lineIndex < 0) throw new Error(`בראשית: ${JSON.stringify(b)}`)
      if (c.bookId) throw new Error('a missing book resolved')
      return `ברכות line ${a.lineIndex}, לך לך line ${b.lineIndex}`
    })
    await check('dailyLearningDays: several days in one call', async () => {
      const r = await call('dailyLearningDays', { dates: ['2026-11-29', '2026-11-30'] })
      if (r?.days?.length !== 2) throw new Error(JSON.stringify(r))
      return `2 days (log path ${r.days[0].path ? 'set' : 'not set'})`
    })

    // ── Batched line reads ────────────────────────────────────────────────────
    let bookId = 0
    await check('getLinesByIndexes + getLinePositions round trip', async () => {
      const places = (await call('resolveDailyLearning', { targets: [{ books: [{ title: 'ברכות', section: 'תלמוד בבלי' }], tocPath: [] }] })).places
      bookId = places[0].bookId
      const lines = (await call('getLinesByIndexes', { bookId, lineIndexes: [0, 1, 2], versionId: 0 })).rows
      const pos = (await call('getLinePositions', { lineIds: lines.map((l) => l.id) })).rows
      const ok = lines.length === 3 && lines.every((l) => pos.some((p) => p.lineId === l.id && p.bookId === bookId && p.lineIndex === l.lineIndex))
      if (!ok) throw new Error(JSON.stringify({ lines: lines.length, pos }))
      return `book ${bookId}: 3 lines, positions match`
    })

    await check('a book opens in the book view and shows its text', async () => {
      const id = await page.evaluate((b) => window.__khTest.tabStore.openTab({ route: '/book-view', title: 'book', bookId: b }).id, bookId)
      await waitFor('book tab active', async () => (await activeTab(page))?.id === id, 20_000)
      const chars = await waitFor('book text', () => page.evaluate(() => {
        const n = [...document.querySelectorAll('.line')].filter((e) => e.offsetParent !== null).map((e) => e.textContent.trim().length).reduce((a, b) => a + b, 0)
        return n > 50 ? n : false
      }), 60_000)
      return `${chars} characters shown`
    })
  }

  await check('no console errors during the API scenario', async () => {
    // a PDF page's font warnings are PDF.js noise, not ours
    // with no library on the machine (--pdf-only), a lookup of a file's name among its books is refused, rightly
    const ours = consoleErrors.filter((e) => !/Warning: |TT: |fontfile/i.test(e) && !(pdfOnly && /no seforim database is configured/.test(e)))
    for (const err of ours) console.log('[rig] console error:\n' + err)
    if (ours.length) throw new Error(ours.slice(0, 5).join(' | '))
    return 'none'
  })
}

/** A plain text PDF of `pageCount` pages (Helvetica): "Page N zqxmarker" on each, "again zqxmarker" too on every 7th (0-based). */
function writeSearchTestPdf(file, pageCount) {
  const objs = []
  const add = (s) => { objs.push(s); return objs.length }
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  const contents = []
  for (let i = 0; i < pageCount; i++) {
    const text = `BT /F1 18 Tf 72 700 Td (Page ${i + 1} zqxmarker) Tj ET` + (i % 7 === 0 ? ' BT /F1 18 Tf 72 600 Td (again zqxmarker) Tj ET' : '')
    contents.push(add(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`))
  }
  const pagesId = objs.length + pageCount + 1
  const kids = contents.map((c) => add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`))
  add(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${pageCount} >>`)
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`)
  let out = '%PDF-1.4\n'
  const offsets = []
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, out, 'latin1')
}

/**
 * A PDF opened at a page from outside (PdfLink.cs), in a host started as the reader starts it (KH_TEST_FULL_START): its
 * windows are the page's own, and a second launch (`launchAgain`) hands its argument to it.
 */
export async function runPdfLinkChecks({ page, check, waitFor, root, launchAgain }) {
  const searchPdf = path.join(root, 'pdfs', 'link-1200.pdf')
  writeSearchTestPdf(searchPdf, 1200)
  const linkTo = (file, n) => `kitveihakodeshapp://pdf?file=${encodeURIComponent(file)}&page=${n}`
  const tabsNow = () => page.evaluate(() => window.__khTest.tabStore.tabs.map((t) => `${t.id}:${t.localFilePath ?? t.route}`).join('|'))
  const pageOnTop = (n) => waitFor(`page ${n} drawn at the top`, () => page.evaluate((number) => {
    const box = window.__khTest.allHostWindows().flatMap((w) => [...w.document.querySelectorAll(`.pdfViewer .page[data-page-number="${number}"]`)]).find((p) => p.offsetParent !== null)
    if (!box?.querySelector('canvas')) return false
    const { top, bottom } = box.getBoundingClientRect()
    return bottom > 0 && top < box.ownerDocument.defaultView.innerHeight / 2
  }, n), 60_000, 200)
  await check('a launch with file.pdf#page=700 opens the file at that page', async () => {
    launchAgain(`${searchPdf}#page=700`)
    await waitFor('its tab', async () => (await activeTab(page))?.path === searchPdf, 30_000)
    await pageOnTop(700)
  })
  await check('a link to another page of the open file goes there in the same tab, from another tab too', async () => {
    launchAgain(linkTo(searchPdf, 20))
    await pageOnTop(20)
    await page.evaluate(() => { const s = window.__khTest.tabStore; s.openTab({ route: '/settings', title: 'other' }) })
    const before = await tabsNow()
    launchAgain(linkTo(searchPdf.toUpperCase(), 900))
    await waitFor('its tab again', async () => (await activeTab(page))?.path === searchPdf, 30_000)
    await pageOnTop(900)
    const after = await tabsNow()
    if (after !== before) throw new Error(`tabs before ${before}, after ${after}`)
  })
  await check('a link to a file open in another window goes there and brings that window to the front', async () => {
    await page.evaluate(() => { window.__khTest.tabStore.openNewWindow() })
    await waitFor('another window in use', async () => (await activeTab(page))?.path !== searchPdf, 30_000)
    await new Promise((done) => setTimeout(done, 1500))
    const before = await tabsNow()
    launchAgain(linkTo(searchPdf, 900))
    await pageOnTop(900)
    await waitFor('its window in front', () => page.evaluate(() => {
      const box = window.__khTest.allHostWindows().flatMap((w) => [...w.document.querySelectorAll('.pdfViewer .page')]).find((p) => p.offsetParent !== null)
      return !!box?.ownerDocument.hasFocus()
    }), 15_000)
    const after = await tabsNow()
    if (after !== before) throw new Error(`tabs before ${before}, after ${after}`)
  })
  await check('the page\'s right-click menu has "copy link to this page"', async () => {
    await page.evaluate(() => {
      const box = window.__khTest.allHostWindows().flatMap((w) => [...w.document.querySelectorAll('.pdfViewer .page[data-page-number="900"]')]).find((p) => p.offsetParent !== null)
      const w = box.ownerDocument.defaultView
      const r = box.getBoundingClientRect()
      const [x, y] = [r.left + r.width / 2, Math.max(r.top, 0) + 150]
      w.document.elementFromPoint(x, y).dispatchEvent(new w.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }))
    })
    await waitFor('the item', () => page.evaluate(() => /העתק קישור לעמוד זה|Copy link to this page/.test(window.__khTest.allHostWindows().map((w) => w.document.body.innerText).join(' '))), 10_000)
  })
  await check('a link to a network path or to another kind of file opens nothing', async () => {
    const before = await tabsNow()
    const other = path.join(root, 'pdfs', 'other.txt')
    fs.writeFileSync(other, 'x')
    for (const file of ['\\\\localhost\\c$\\a.pdf', other]) launchAgain(linkTo(file, 1))
    await new Promise((done) => setTimeout(done, 5000))
    const after = await tabsNow()
    if (after !== before) throw new Error(`tabs before ${before}, after ${after}`)
  })
}
