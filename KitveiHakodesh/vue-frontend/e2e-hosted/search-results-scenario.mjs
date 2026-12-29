/**
 * speed-audit.mjs --phases results: the same searches in every side's app, and whether they answer the same.
 * Every row of a search counts, in its order: the catalog page (whole library, one shelf, books only), the home box
 * (all its sources, and the rows painted after typing), user space (shelf and folder), full text, and a search that
 * replaces others still running, as while typing.
 *
 * Fails: a row lost or added, another first row, or a book that went below a heading it stood above.
 * Another order alone is printed (ORDER lines) for a person to judge.
 */
import fs from 'node:fs'

const queries = fs.readFileSync(new URL('./search-results-queries.txt', import.meta.url), 'utf8').split(/\r?\n/).filter(Boolean)
const CATALOG = 1 // the catalog's bit in a quick search's segment mask
const PAGE_ROWS = 5000
const SHELVES = [1, 2, 3, 4, 5, 6]

/** Every row of a catalog search as [is a book, text], read in windows as the page reads them. */
const catalogRows = (page, args) => page.evaluate(async ([a, mask, step]) => {
  const { serviceCall } = window.__khTest
  const t = performance.now()
  const found = await serviceCall('catalogSearch', { categoryIds: [], ...a, firstRows: 40 })
  const ms = performance.now() - t
  if (!found.catalog.ready || found.catalog.error || found.catalog.superseded) throw new Error(JSON.stringify(found.catalog).slice(0, 300))
  const count = found.counts[0]
  const rows = []
  while (rows.length < count) {
    const read = await serviceCall('globalSearchRows', { searchId: found.searchId, mask, from: rows.length, to: rows.length + step })
    if (!read.found || !read.rows.length) throw new Error(`rows from ${rows.length} of ${count} not read`)
    for (const r of read.rows) rows.push([r.level === 0, `${r.bookId}|${r.lineIndex}|${r.tocPath}|${r.exact}`])
  }
  return { ms, rows }
}, [args, CATALOG, PAGE_ROWS])

/** Every answer of one side: { name: rows }, a row being [is a book, text]. */
export async function collectSearchResults(page, side, { record, docsFolder, attempt, typeAndWatch, openRoute, homeBox, ftsArgs, globalArgs, ftsQueries, call }) {
  const answers = {}
  const keep = async (name, read) => attempt(name, async () => { answers[name] = await read() })

  for (const query of queries) {
    await keep(`catalog "${query}"`, async () => {
      const r = await catalogRows(page, { query })
      record('results: catalog search, first 40 rows in the page', side.name, r.ms)
      return r.rows
    })
    await keep(`books only "${query}"`, async () => (await catalogRows(page, { query, booksOnly: true })).rows)
    await keep(`home call "${query}"`, async () => {
      const r = await call(page, 'globalSearch', globalArgs(query))
      return [[false, JSON.stringify(r.r.counts)], ...r.r.firstRows.map((x) => [x.kind === 0 && x.level === 0, JSON.stringify([x.kind, x.bookId, x.lineIndex, x.tocPath, x.exact, x.hebrewBook?.id ?? x.hebrewBook?.title, x.file?.path])])]
    })
  }
  for (const query of queries.filter((_, i) => i % 6 === 0)) {
    for (const id of SHELVES) await keep(`shelf ${id} "${query}"`, async () => (await catalogRows(page, { query, categoryIds: [id] })).rows)
    for (const [what, roots] of [['shelf', [{ categoryId: 1 }]], ['shelf and folder', [{ categoryId: 2 }, { folder: docsFolder }]]])
      await keep(`user space, ${what} "${query}"`, async () => {
        const r = (await call(page, 'userSpaceSearch', { query, roots })).r
        if (!r.ready || r.error) throw new Error(JSON.stringify(r).slice(0, 300))
        return r.hits.map((h) => [false, `${h.bookId}|${h.lineIndex}|${h.tocPath}|${h.filePath}`])
      })
  }
  for (const query of ['table', 'docx', 'picture', 'pdf header', 'שבת'])
    await keep(`files "${query}"`, async () => (await call(page, 'userSpaceSearch', { query, roots: [{ folder: docsFolder }] })).r.hits.map((h) => [false, h.filePath]))

  // each search replaces the one before it, still running: the last one answers whole, the others do not hold it up
  for (const query of ['סימן', 'פסוק', 'משנה תורה', 'שבת דף כא'])
    await keep(`replaced while typing "${query}"`, async () => {
      const r = await page.evaluate(async (q) => {
        const { serviceCall } = window.__khTest
        const early = []
        for (let i = 1; i < q.length; i++) {
          early.push(serviceCall('catalogSearch', { query: q.slice(0, i), categoryIds: [], firstRows: 40 }).then((x) => x.catalog.superseded, () => true))
          await new Promise((next) => setTimeout(next, 15))
        }
        const t = performance.now()
        const last = await serviceCall('catalogSearch', { query: q, categoryIds: [], firstRows: 40 })
        const ms = performance.now() - t
        return { ms, replaced: (await Promise.all(early)).filter(Boolean).length, superseded: last.catalog.superseded, count: last.counts[0], rows: last.firstRows.map((x) => `${x.bookId}|${x.lineIndex}|${x.tocPath}`) }
      }, query)
      if (r.superseded) throw new Error('the last search was itself replaced')
      record('results: a search that replaces those still running', side.name, r.ms)
      console.log(`  REPLACED ${side.name} "${query}": ${r.replaced} of ${query.length - 1} stopped, last ${Math.round(r.ms)} ms`)
      return [[false, String(r.count)], ...r.rows.map((x) => [false, x])]
    })

  await openRoute(page, '/', homeBox.inputSelector)
  for (const query of queries.filter((_, i) => i % 8 === 0).filter((q) => !/[[\]]/.test(q)))
    await keep(`home box typed "${query}"`, async () => {
      const r = await typeAndWatch(page, { ...homeBox, text: query })
      record('results: home box, final rows after the last key (typed)', side.name, r.final)
      return page.evaluate((sel) => {
        for (const w of window.__khTest.allHostWindows()) {
          const rows = [...w.document.querySelectorAll(sel)].filter((e) => e.offsetParent)
          if (rows.length) return rows.map((e) => [false, e.textContent.trim().replace(/\s+/g, ' ')])
        }
        return []
      }, homeBox.rowSelector)
    })

  for (const query of ftsQueries)
    await keep(`full text "${query}"`, () => page.evaluate(async (args) => {
      const hits = []
      for await (const f of window.__khTest.serviceStream('ftsSearchStream', args)) {
        if (f.error || !f.ready) throw new Error(f.error ?? 'the full-text index is not ready')
        for (const hit of f.results) {
          if (hit.lineId == null) throw new Error('a hit without lineId')
          hits.push([false, `${hit.bookId}|${hit.lineId}`])
        }
        if (f.done) break
      }
      return hits
    }, ftsArgs(query)))
  return answers
}

/** Compares every side with the first; true when nothing got worse. */
export function compareSearchResults(sides, answers) {
  const [base, ...others] = sides.map((s) => s.name)
  let good = true
  for (const other of others) {
    const names = new Set([...Object.keys(answers[base]), ...Object.keys(answers[other])])
    const total = { compared: 0, same: 0, empty: 0, order: 0, bad: 0 }
    for (const name of names) {
      const a = answers[base][name], b = answers[other][name]
      if (!a || !b) { good = false; total.bad++; console.log(`BAD ${name}: no answer on ${a ? other : base}`); continue }
      total.compared++
      if (!a.length && !b.length) total.empty++
      const textsA = a.map((r) => r[1]), textsB = b.map((r) => r[1])
      if (textsA.join('\n') === textsB.join('\n')) { total.same++; continue }
      const inA = new Set(textsA), inB = new Set(textsB)
      const lost = textsA.filter((t) => !inB.has(t)), added = textsB.filter((t) => !inA.has(t))
      // for each book: how many headings that stood below it stand above it now
      const place = new Map(textsA.map((t, i) => [t, i]))
      let lowestHeading = -1, below = 0
      for (const [isBook, text] of b) {
        const was = place.get(text)
        if (was == null) continue
        if (!isBook) lowestHeading = Math.max(lowestHeading, was)
        else if (lowestHeading > was) below++
      }
      const windowed = !name.startsWith('catalog ') && !name.startsWith('books only') && !name.startsWith('shelf')
      const bad = textsA[0] !== textsB[0] || (!windowed && (lost.length || added.length || below))
      if (bad) { good = false; total.bad++ } else total.order++
      const at = textsB.findIndex((t, i) => t !== textsA[i])
      console.log(`${bad ? 'BAD' : 'ORDER'} ${name}: rows ${a.length} -> ${b.length}, lost ${lost.length}, added ${added.length}, books below a heading ${windowed ? 'n/a' : below}, first difference at ${at + 1}: "${textsA[at]}" -> "${textsB[at]}"`)
    }
    console.log(`RESULTS ${other} against ${base}: ${JSON.stringify(total)}`)
    if (total.compared < 300) { good = false; console.log('BAD too few searches were compared') }
  }
  return good
}
