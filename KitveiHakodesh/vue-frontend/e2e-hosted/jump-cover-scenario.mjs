/**
 * `jump-cover` scenario of the Linux rig: a press on the scrollbar's track (a jump) with a wheel or a drag of the bar in the same moment, in the
 * continuous view of a document being edited and in the book reader. Every frame is read: px of the view with no row over them, and rows on
 * the screen that show nothing. A jump mounts only what the screen shows (vue-windowed-scroller), so what comes right after it is where a gap would be.
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { writeDocxParts } from './docx-files.mjs'

const ROWS = 20_000
/** Rows of one line to about ten, unevenly. */
const TEXTS = Array.from({ length: ROWS }, (_, i) => `שורה ${i}${' מילים רגילות לבדיקה'.repeat(i % 11 === 0 ? 45 : (i * 7) % 13)}`)

/** A library of one book, where the service looks for Otzaria's (SeforimDbPathResolver); made before the service starts. */
export function writeLibrary(configFolder) {
  const folder = path.join(configFolder, 'otzaria', 'books')
  fs.mkdirSync(folder, { recursive: true })
  const library = new DatabaseSync(path.join(folder, 'seforim.db'))
  library.exec(`
    CREATE TABLE category (id INTEGER PRIMARY KEY, parentId INTEGER, title TEXT, level INTEGER, orderIndex INTEGER);
    CREATE TABLE category_closure (ancestorId INTEGER, descendantId INTEGER, depth INTEGER);
    CREATE TABLE book (id INTEGER PRIMARY KEY, categoryId INTEGER, title TEXT, orderIndex INTEGER, isBaseBook INTEGER, totalLines INTEGER);
    CREATE TABLE author (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE book_author (bookId INTEGER, authorId INTEGER);
    CREATE TABLE line (id INTEGER PRIMARY KEY, bookId INTEGER, lineIndex INTEGER, content TEXT);
    CREATE INDEX idx_line_book_index ON line(bookId, lineIndex);
    CREATE TABLE tocText (id INTEGER PRIMARY KEY, text TEXT);
    CREATE TABLE tocEntry (id INTEGER PRIMARY KEY, bookId INTEGER, parentId INTEGER, textId INTEGER, level INTEGER, lineId INTEGER, isLastChild INTEGER, hasChildren INTEGER);
    CREATE TABLE connection_type (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE link (id INTEGER PRIMARY KEY, sourceBookId INTEGER, targetBookId INTEGER, sourceLineId INTEGER, targetLineId INTEGER, connectionTypeId INTEGER);
    INSERT INTO category VALUES (1, NULL, 'בדיקה', 0, 0);
    INSERT INTO category_closure VALUES (1, 1, 0);
    INSERT INTO book VALUES (1, 1, 'ספר לבדיקה', 1, 0, ${ROWS});
    BEGIN`)
  const insert = library.prepare('INSERT INTO line VALUES (?, 1, ?, ?)')
  TEXTS.forEach((text, i) => insert.run(i + 1, i, text))
  library.exec('COMMIT')
  library.close()
}

function writeDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const body = TEXTS.map((text) => `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`,
  })
}

const PLACES = [0.1, 0.25, 0.4, 0.55, 0.7, 0.85]

export async function runJumpCover({ page, check, waitFor, root }) {
  const file = path.join(root, 'jump-cover.docx')
  writeDocument(file)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  const open = (tab) => page.evaluate((one) => { window.__khTest.tabStore.openTab(one) }, tab)

  /** One jump and what follows it at once; every frame read until the view has stood for 20 frames. */
  async function round(way, place) {
    const at = await page.evaluate(() => {
      const bar = [...document.querySelectorAll('.windowed-scroller-thumb')].find((one) => one.offsetParent !== null)
      const thumb = bar.getBoundingClientRect(), track = bar.parentElement.getBoundingClientRect()
      return { x: thumb.left + thumb.width / 2, top: track.top, height: track.height }
    })
    const y = at.top + at.height * place
    await page.evaluate(() => {
      const thumb = [...document.querySelectorAll('.windowed-scroller-thumb')].find((one) => one.offsetParent !== null)
      let root = thumb
      while (!root.querySelector('.windowed-scroller-row')) root = root.parentElement
      const told = window.__cover = { frames: 0, worstPx: 0, gapFrames: 0, emptyFrames: 0, first: null, last: null, isOver: false }
      const read = () => {
        const rows = [...root.querySelectorAll('.windowed-scroller-row')].filter((row) => !row.closest('.pinned-out-of-window'))
        let view = rows[0]?.parentElement
        while (view && !/auto|scroll/.test(getComputedStyle(view).overflowY)) view = view.parentElement
        if (view) {
          const box = view.getBoundingClientRect(), shown = rows.filter((row) => { const at = row.getBoundingClientRect(); return at.bottom > box.top && at.top < box.bottom })
          const gap = shown.length ? Math.max(0, box.bottom - rows.at(-1).getBoundingClientRect().bottom, rows[0].getBoundingClientRect().top - box.top) : box.height
          told.frames++
          told.worstPx = Math.max(told.worstPx, Math.round(gap))
          if (gap >= 1) told.gapFrames++
          if (shown.some((row) => !row.textContent.trim())) told.emptyFrames++
          const name = Number(shown[0]?.textContent.match(/\d+/)?.[0] ?? NaN)
          if (!Number.isNaN(name)) { told.first ??= name; told.last = name }
        }
        if (!told.isOver) requestAnimationFrame(read)
      }
      requestAnimationFrame(read)
    })
    await page.mouse.move(at.x, y)
    await page.mouse.down()
    await page.mouse.up()
    if (way === 'wheel') {
      await page.mouse.move(at.x > 640 ? at.x - 300 : at.x + 300, at.top + at.height / 2)
      for (let i = 0; i < 25; i++) await page.mouse.wheel(0, 900)
    } else {
      // a press on the track only jumps: the thumb is taken the moment it stands under the pointer
      await page.waitForFunction(([x, top]) => document.elementFromPoint(x, top)?.closest('.windowed-scroller-thumb'), [at.x, y], { polling: 'raf', timeout: 5_000 })
      await page.mouse.down()
      for (let i = 1; i <= 25; i++) await page.mouse.move(at.x, y + i * 2)
      await page.mouse.up()
    }
    await page.waitForTimeout(400)
    return { place, ...await page.evaluate(() => { window.__cover.isOver = true; return window.__cover }) }
  }

  const VIEWS = [
    ['a document being edited, continuous view', async () => {
      const name = path.basename(file)
      await open({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: file })
      const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
      await waitFor('the index', async () => (await state())?.isIndexComplete, 120_000)
      await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    }],
    ['the book reader', () => open({ route: '/book-view', title: 'ספר לבדיקה', bookId: 1 })],
  ]
  for (const [view, show] of VIEWS) {
    await check(`jump cover: ${view}: opens`, async () => {
      await show()
      await waitFor('rows with text', () => page.evaluate(() => [...document.querySelectorAll('.windowed-scroller-row')].filter((row) => row.offsetParent !== null && /שורה \d/.test(row.textContent)).length > 5), 60_000)
      await page.waitForTimeout(500)
      return 'rows shown'
    })
    for (const way of ['wheel', 'drag of the bar']) await check(`jump cover: ${view}: a ${way} right behind a jump leaves no blank`, async () => {
      const rounds = []
      for (const place of PLACES) rounds.push(await round(way, place))
      const sum = (key) => rounds.reduce((total, one) => total + one[key], 0)
      const told = `${rounds.length} jumps, ${sum('frames')} frames: at most ${Math.max(...rounds.map((one) => one.worstPx))} px uncovered, in ${sum('gapFrames')} frames; ${sum('emptyFrames')} frames with an empty row; rows ${rounds.map((one) => `${one.first}..${one.last}`).join(', ')}`
      // (the jumps land a little before their share of the rows: the drag's 50 px are hundreds of rows, the wheel's 22,500 px too)
      if (rounds.some((one) => one.last < ROWS * one.place + (way === 'wheel' ? 0 : 500))) throw new Error(`the view did not go on from the jump: ${told}`)
      if (sum('gapFrames') || sum('emptyFrames')) throw new Error(told)
      return told
    }, 120_000)
  }
}
