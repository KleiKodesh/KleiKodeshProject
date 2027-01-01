/**
 * `long-table` scenario of both rigs: a table of 300 rows in the Pages view, whose drawn pages lay out only their own rows (FastDocView pagedOwnRows.ts): the selection by the mouse and the keys over a page's edge,
 * copy, cut, Ctrl+A, the arrows over the edge, Find with marks in rows of other pages, a drag, letters and Enter at the edge; no page ever shown without its rows.
 */
import path from 'node:path'
import { decode, encode } from '@msgpack/msgpack'
import { writeDocxParts } from './docx-files.mjs'

const ROWS = 300
export async function runLongTable({ page, check, waitFor, root, log }) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const p = (text) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`, cell = (text) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`
  const texts = (i) => [`a${i} one`, `b${i} two words`, i % 50 === 7 ? `needle c${i}` : `c${i}`]
  const table = `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`).join('')}</w:tblBorders></w:tblPr><w:tblGrid>${'<w:gridCol w:w="3000"/>'.repeat(3)}</w:tblGrid>${Array.from({ length: ROWS }, (_, i) => `<w:tr>${texts(i).map(cell).join('')}</w:tr>`).join('')}</w:tbl>`
  const file = path.join(root, 'long-table.docx')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('before the table')}${table}${p('after the table')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const settled = () => waitFor('the edits made', async () => { const now = await state(); return now?.editorIdle === true && !now.editorPendingInputs && !now.unacknowledgedDraws }, 30_000, 10)
  const told = (name, value) => console.log(`RESULT long-table ${name}: ${JSON.stringify(value)}`)
  const wanted = (name, got, right) => { told(name, got); if (JSON.stringify(got) !== JSON.stringify(right)) throw new Error(`${JSON.stringify(got)}, wanted ${JSON.stringify(right)}`) }

  // WebView2 asks the user before the clipboard is read, and waits for the answer: allowed, as the user would
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  // no spelling dictionary on Linux, nor a Hebrew one on GitHub's Windows: here the word "two" is wrong everywhere (answered in the page's own fetch: WebView2's host takes a request before page.route sees it)
  const asked = []
  await page.exposeFunction('__spellingAnswer', (request) => {
    const { Texts: texts } = decode(decode(Buffer.from(request, 'base64')).Args)
    asked.push(texts.length)
    return Buffer.from(encode({ Ok: true, Result: encode({ Paragraphs: texts.map((text) => ({ Errors: [...text.matchAll(/two/g)].map((match) => ({ Start: match.index, Length: 3 })) })) }) })).toString('base64')
  })
  await page.evaluate(() => {
    const real = window.fetch
    window.fetch = async function (url, init) {
      if (!/\/rpc\?op=spellCheck/.test(String(url))) return real.apply(this, arguments)
      const bytes = new Uint8Array(init.body)
      let request = ''
      for (const byte of bytes) request += String.fromCharCode(byte)
      const answer = atob(await window.__spellingAnswer(btoa(request)))
      return new Response(Uint8Array.from(answer, (one) => one.charCodeAt(0)))
    }
  })
  await check('long table: opened in the Pages view', async () => {
    await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
    await waitFor('the pages', async () => ((await page.evaluate(() => window.__fastDocViewTest.pagesState()))?.mountedPages ?? 0) > 0, 30_000, 20)
    await page.evaluate(() => {
      const isIn = (box, page) => box.width > 0 && box.height > 0 && box.left < page.right && box.right > page.left && box.top >= page.top - 1 && box.bottom <= page.bottom + 1
      window.__long = {
        /** The cell paragraph with this first word, where a page shows it. */
        find(word) {
          for (const one of document.querySelectorAll('.paged-page:not(.paged-page-loading) .paged-block td p')) if (one.textContent.split(' ').includes(word) && isIn(one.getBoundingClientRect(), one.closest('.paged-page-body').getBoundingClientRect())) return one
          return null
        },
        place(word, share = 0.5) { const one = this.find(word); if (!one) return null; const range = document.createRange(); range.selectNodeContents(one); const box = range.getBoundingClientRect(); return { x: box.left + box.width * share, y: (box.top + box.bottom) / 2 } },
        /** For each page drawn: the first and the last row it shows. */
        pages: () => [...document.querySelectorAll('.paged-page:not(.paged-page-loading)')].map((page) => { const area = page.querySelector('.paged-page-body').getBoundingClientRect(), rows = [...page.querySelectorAll('.paged-block td:first-child p')].filter((one) => isIn(one.getBoundingClientRect(), area)).map((one) => Number(/^a(\d+)/.exec(one.textContent)?.[1])); return [rows[0], rows.at(-1), rows.length] }).sort((a, b) => a[0] - b[0]),
        caret(word, offset) { const one = this.find(word), walker = document.createTreeWalker(one, NodeFilter.SHOW_TEXT); one.closest('[contenteditable="true"]').focus({ preventScroll: true }); getSelection().collapse(walker.nextNode(), offset) },
        where() { const { focusNode: node, focusOffset: offset } = getSelection(), one = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('p'); if (!one) return 'nowhere'; const range = document.createRange(); range.selectNodeContents(one); range.setEnd(node, offset); const box = one.getBoundingClientRect(), page = one.closest('.paged-page-body')?.getBoundingClientRect(); return `${one.textContent}@${range.toString().length}${page && isIn(box, page) ? '' : ' (not shown)'}` },
        selected: () => [...new Set([...document.querySelectorAll('.fdv-selected-cell')].map((one) => one.textContent))].sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1)) || (a < b ? -1 : 1)),
      }
    })
  }, 120_000)

  let last = 0
  /** The edge between the pages of row `near` in the middle of the window: the last row of the page before it is told. */
  const toEdge = async () => {
    for (let tries = 0; tries < 120; tries++) {
      const [y, below, shown] = await page.evaluate((last) => [window.__long.place(`a${last}`)?.y ?? null, window.__long.place(`a${last + 1}`)?.y ?? null, [...document.querySelectorAll('.paged-page:not(.paged-page-loading) .paged-block td:first-child p')].filter((one) => { const box = one.getBoundingClientRect(), area = one.closest('.paged-page-body').getBoundingClientRect(); return box.height > 0 && box.top > 0 && box.bottom < innerHeight && box.left < area.right && box.right > area.left && box.top > area.top - 1 && box.bottom < area.bottom + 1 }).map((one) => Number(/^a(\d+)/.exec(one.textContent)?.[1]))], last)
      if (y !== null && below !== null && y > 180 && below < 700) { await page.waitForTimeout(120); return }
      await page.mouse.move(640, 450)
      await page.mouse.wheel(0, y !== null ? (y > 330 ? 120 : y < 200 ? -120 : 60) : (shown[0] ?? 0) > last ? -400 : 400)
      await page.waitForTimeout(70)
    }
    throw new Error('the edge does not come into the window')
  }
  await check('long table: a page\'s edge in the window', async () => {
    await page.evaluate((block) => window.__fastDocViewTest.scrollToBlock(block), 1)
    await page.mouse.move(640, 450)
    for (let i = 0; i < 24; i++) { await page.mouse.wheel(0, 300); await page.waitForTimeout(60) }
    await page.waitForTimeout(700)
    const pages = await page.evaluate(() => window.__long.pages())
    told('pages', pages)
    told('rows not laid out (only with own rows)', await page.evaluate(() => document.querySelectorAll('.paged-row-elsewhere').length))
    last = pages.find(([, , count]) => count > 20)[1]
    await toEdge()
  }, 60_000)

  await check('long table: the caret after one letter, in the rows of a page one after another', async () => {
    const seen = []
    for (const [row, column] of [[last - 20, 'b'], [last - 10, 'a'], [last - 2, 'c'], [last + 1, 'b'], [last + 15, 'a']]) {
      for (let tries = 0; tries < 80 && !(await page.evaluate((word) => { const at = window.__long.place(word); return at && at.y > 200 && at.y < 650 }, `${column}${row}`)); tries++) {
        const y = await page.evaluate((word) => window.__long.place(word)?.y ?? null, `${column}${row}`)
        await page.mouse.move(640, 450); await page.mouse.wheel(0, y === null ? (row < last ? -300 : 300) : y < 200 ? -100 : 100); await page.waitForTimeout(60)
      }
      const at = await page.evaluate((word) => window.__long.place(word, 0.5), `${column}${row}`)
      if (!at) { seen.push([row, 'not reached']); continue }
      await page.mouse.click(at.x, at.y); await page.waitForTimeout(150)
      const state = () => page.evaluate(() => { const { focusNode: node, focusOffset: offset } = getSelection(), one = (node?.nodeType === 1 ? node : node?.parentElement); const range = document.createRange(); range.setStart(node, offset); const box = range.getClientRects()[0] ?? one.getClientRects()[0], body = one.closest('.paged-page-body')?.getBoundingClientRect()
        return `${one.closest('td')?.textContent ?? one.className}@${offset}${!box ? ' NO RECTANGLE' : body && (box.top < body.top - 1 || box.bottom > body.bottom + 1) ? ' NOT ON ITS PAGE' : ''}${one.closest('.paged-row-elsewhere') ? ' ROW ELSEWHERE' : ''}` })
      const told = [await state()]
      await page.keyboard.type('q'); await page.waitForTimeout(40); told.push(await state())
      await settled(); await page.waitForTimeout(500); told.push(await state())
      await page.keyboard.type('r'); await settled(); await page.waitForTimeout(300); told.push(await state())
      await page.keyboard.press('ArrowDown'); await page.waitForTimeout(150); told.push(await state())
      seen.push([row, ...told])
      for (let i = 0; i < 2; i++) { await page.keyboard.press('Control+z'); await settled(); await page.waitForTimeout(200) }
    }
    for (const one of seen) told('caret', one)
    if (/NO RECT|ELSEWHERE|NOT ON|not reached/.test(JSON.stringify(seen))) throw new Error('the caret is not on its page')
  }, 90_000)

  const copyOf = async () => {
    await page.evaluate(() => navigator.clipboard.writeText('nothing copied'))
    await page.keyboard.press('Control+c')
    await waitFor('the copy', () => page.evaluate(async () => (await navigator.clipboard.readText()) !== 'nothing copied'), 15_000, 30)
    // (what the browser gives at once, then the file's: the last is what stays)
    let text = null
    for (let same = 0; same < 6;) { const now = await page.evaluate(() => navigator.clipboard.readText()); same = now === text ? same + 1 : 0; text = now; await page.waitForTimeout(80) }
    return page.evaluate(async () => { const [item] = await navigator.clipboard.read(), html = item.types.includes('text/html') ? await (await item.getType('text/html')).text() : ''; const box = document.createElement('div'); box.innerHTML = html; return { text: await navigator.clipboard.readText(), rows: box.querySelectorAll('tr').length, cells: [...box.querySelectorAll('td')].map((one) => one.textContent.trim()), leftOver: /paged-|display: ?none/.test(html) } })
  }
  const cellsOf = (from, to, columns = [0, 1, 2]) => Array.from({ length: to - from + 1 }, (_, i) => columns.map((column) => texts(from + i)[column])).flat()

  await check('long table: cells selected by the mouse over the edge, copied', async () => {
    await toEdge()
    const from = await page.evaluate((word) => window.__long.place(word), `a${last - 1}`), to = await page.evaluate((word) => window.__long.place(word), `b${last + 2}`)
    await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 15 }); await page.waitForTimeout(100); await page.mouse.up()
    await page.waitForTimeout(200)
    const right = cellsOf(last - 1, last + 2, [0, 1])
    wanted('mouse, selected', await page.evaluate(() => window.__long.selected()), right)
    const copy = await copyOf()
    told('mouse, copied', copy)
  }, 60_000)

  await check('long table: cells selected by the keys over the edge, both ways, copied', async () => {
    for (const [name, start, key, right] of [['down', last - 1, 'Shift+ArrowDown', [last - 1, last + 2]], ['up', last + 2, 'Shift+ArrowUp', [last - 1, last + 2]]]) {
      await toEdge()
      await page.evaluate(([word]) => window.__long.caret(word, 1), [`a${start}`])
      for (let i = 0; i < 4; i++) { await page.keyboard.press(key); await page.waitForTimeout(70) }
      told(`keys ${name}, selected`, await page.evaluate(() => window.__long.selected()))
      const copy = await copyOf()
      told(`keys ${name}, copied`, { rows: copy.rows, cells: copy.cells, text: copy.text })
    }
  }, 60_000)

  await check('long table: the arrows over the edge', async () => {
    const walks = {}
    for (const [key, word, offset] of [['ArrowDown', `b${last - 1}`, 3], ['ArrowUp', `b${last + 2}`, 3], ['ArrowRight', `c${last}`, 2], ['ArrowLeft', `a${last + 1}`, 1], ['Tab', `b${last}`, 2], ['Shift+Tab', `b${last + 1}`, 2]]) {
      await toEdge()
      await page.evaluate(([word, offset]) => window.__long.caret(word, offset), [word, offset])
      await page.waitForTimeout(80)
      const walk = walks[key] = [await page.evaluate(() => window.__long.where())]
      for (let i = 0; i < 4; i++) { await page.keyboard.press(key); await page.waitForTimeout(120); walk.push(await page.evaluate(() => window.__long.where())) }
    }
    for (const [key, walk] of Object.entries(walks)) told(key, walk)
    if (Object.values(walks).some((walk) => walk.some((one) => one.includes('not shown') || one === 'nowhere'))) throw new Error(JSON.stringify(walks))
  }, 60_000)

  await check('long table: Ctrl+A, copied whole', async () => {
    await toEdge()
    await page.evaluate((word) => window.__long.caret(word, 1), `a${last}`)
    for (let press = 1; press <= 3; press++) {
      await page.keyboard.press('Control+a'); await page.waitForTimeout(250)
      const copy = await copyOf()
      told(`Ctrl+A ${press}`, { rows: copy.rows, cells: copy.cells.length, first: copy.cells[0], last: copy.cells.at(-1), text: copy.text.length, leftOver: copy.leftOver })
      if (copy.leftOver) throw new Error('the page\'s own marks are in the copy')
    }
  }, 90_000)

  await check('long table: Find, its marks in rows of other pages', async () => {
    await toEdge()
    // (nothing selected: selected cells would be what it searches in)
    const at = await page.evaluate((word) => window.__long.place(word), `a${last}`)
    await page.mouse.click(at.x, at.y); await settled()
    await page.keyboard.press('Control+f')
    await page.locator('[data-test="find-input"]:visible').first().fill('needle')
    await waitFor('the count', async () => /6/.test(await page.locator('[data-test="find-count"]').first().textContent()), 20_000, 50)
      .catch(async (error) => { throw new Error(`${error.message}: "${await page.locator('[data-test="find-count"]').first().textContent()}"`) })
    const seen = []
    for (let i = 0; i < 7; i++) {
      await page.keyboard.press('Enter'); await page.waitForTimeout(600)
      seen.push(await page.evaluate(() => {
        const marked = [...CSS.highlights.entries()].filter(([name]) => /find|match/i.test(name)).flatMap(([name, marks]) => [...marks].map((range) => { const box = range.getBoundingClientRect(), area = range.startContainer.parentElement?.closest('.paged-page-body')?.getBoundingClientRect(); return area && box.width > 0 && box.top > 0 && box.bottom < innerHeight && box.left < area.right && box.right > area.left && box.top > area.top - 2 && box.bottom < area.bottom + 2 ? `${name}:${range.startContainer.data?.slice(0, 14) ?? ''}` : null }).filter(Boolean))
        return { count: document.querySelector('[data-test="find-count"]').textContent, shown: [...new Set(marked)].sort() }
      }))
    }
    told('find', seen)
    await page.keyboard.press('Escape')
  }, 60_000)

  const underlines = () => page.evaluate(() => {
    const marks = [...CSS.highlights.get('fast-doc-view-spelling') ?? []], shown = [], wrong = []
    for (const one of document.querySelectorAll('.paged-page:not(.paged-page-loading) .paged-block td p')) if (/two/.test(one.textContent) && one.getClientRects().length > 0) {
      const mine = marks.filter((range) => one.contains(range.startContainer) && range.toString() === 'two' && range.getBoundingClientRect().width > 0)
      shown.push(one.textContent); if (mine.length !== 1) wrong.push([one.textContent, mine.length])
    }
    return { shown: shown.length, wrong: wrong.slice(0, 5) }
  })
  await check('long table: spelling, the words of every row laid out, also those that come', async () => {
    await toEdge(); await page.waitForTimeout(1200)
    const seen = [await underlines()]
    for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, 300); await page.waitForTimeout(60) }
    await page.waitForTimeout(1500); seen.push(await underlines())
    told('spelling', [asked.length, seen])
    if (seen.some(({ shown, wrong }) => shown === 0 || wrong.length > 0)) throw new Error(JSON.stringify(seen))
  }, 60_000)

  /** Every row shown, once, in order, and where a page is without rows: looked at in each frame while `act` runs. */
  const watched = async (act) => {
    await page.evaluate(() => { window.__blank = []; window.__frames = 0; const look = () => { if (!window.__blank) return; window.__frames++; for (const page of document.querySelectorAll('.paged-page:not([data-retiring])')) { const body = page.querySelector('.paged-page-body')?.getBoundingClientRect(); if (!body || body.bottom < 0 || body.top > innerHeight) continue; const y = Math.min(innerHeight - 60, Math.max(document.querySelector('.fast-doc-view-scroller, .paged-viewport, [data-test="paged-view"]')?.getBoundingClientRect().top ?? 160, 160, (Math.max(0, body.top) + Math.min(innerHeight, body.bottom)) / 2)); if (y < body.top + 2 || y > body.bottom - 2) continue; const at = document.elementsFromPoint(body.left + 40, y); if (!at.some((one) => one.closest('.paged-block'))) window.__blank.push(`${at[0]?.className ?? at[0]?.tagName}`.slice(0, 60)) } requestAnimationFrame(look) }; requestAnimationFrame(look) })
    await act()
    await settled(); await page.waitForTimeout(400)
    return page.evaluate(() => { const blank = window.__blank; window.__blank = null; return { blank: blank.length, first: blank[0] ?? null } })
  }
  const around = () => page.evaluate((last) => { const rows = []; for (let i = last - 3; i <= last + 3; i++) { const one = window.__long.find(`a${i}`); rows.push(one ? `${i}@${[...document.querySelectorAll('.paged-page')].filter((page) => page.contains(one)).length}` : `${i} none`) } return rows }, last)

  await check('long table: letters, Enter and undo at the edge', async () => {
    await toEdge()
    await page.evaluate((word) => window.__long.caret(word, 1), `a${last}`)
    const typed = await watched(async () => { await page.keyboard.type('xyz', { delay: 40 }) })
    told('letters', [typed, await page.evaluate(() => window.__long.where())])
    const entered = await watched(async () => { for (let i = 0; i < 3; i++) { await page.keyboard.press('Enter'); await page.waitForTimeout(150) } })
    told('Enter', [entered, await page.evaluate(() => window.__long.where())])
    told('rows after Enter', await around())
    const taken = await watched(async () => { for (let i = 0; i < 6; i++) { await page.keyboard.press('Control+z'); await page.waitForTimeout(200) } })
    told('undone', [taken, await around(), await page.evaluate(() => window.__long.pages())])
    if (typed.blank + entered.blank + taken.blank > 0) throw new Error('a page was shown without its rows')
  }, 90_000)

  await check('long table: a cut over the edge, taken back; a drag over it', async () => {
    await toEdge()
    const from = await page.evaluate((word) => window.__long.place(word), `a${last}`), to = await page.evaluate((word) => window.__long.place(word), `c${last + 1}`)
    await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 12 }); await page.mouse.up(); await page.waitForTimeout(150)
    told('to cut', await page.evaluate(() => window.__long.selected()))
    await page.keyboard.press('Control+x'); await settled(); await page.waitForTimeout(300)
    told('cut', [await page.evaluate(async () => navigator.clipboard.readText()), await around()])
    await page.keyboard.press('Control+z'); await settled(); await page.waitForTimeout(400)
    told('taken back', await around())
    await toEdge()
    const word = await page.evaluate((one) => window.__long.place(one, 0.75), `b${last}`), drop = await page.evaluate((one) => window.__long.place(one, 0.98), `a${last + 1}`)
    await page.mouse.dblclick(word.x, word.y); await page.waitForTimeout(150)
    told('to drag', await page.evaluate(() => getSelection().toString()))
    await page.mouse.move(word.x, word.y); await page.mouse.down(); await page.mouse.move(word.x + 6, word.y + 3, { steps: 3 }); await page.mouse.move(drop.x, drop.y, { steps: 10 }); await page.waitForTimeout(100); await page.mouse.up()
    await settled(); await page.waitForTimeout(400)
    told('dragged', await page.evaluate((last) => [last, last + 1].map((i) => [...window.__long.find(`a${i}`)?.closest('tr').querySelectorAll('td') ?? []].map((one) => one.textContent)), last))
    await page.keyboard.press('Control+z'); await settled()
  }, 90_000)

  await check('long table: the continuous view has every row, none of a page\'s marks', async () => {
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false)); await page.waitForTimeout(1500)
    const now = await page.evaluate(() => { const table = [...document.querySelectorAll('table')].find((one) => one.rows.length === 300 && one.getClientRects().length > 0)
      return table && { rows: [...table.rows].filter((row) => row.getClientRects().length > 0).length, marks: table.querySelectorAll('[class*="paged-row"], .paged-held-columns, [data-paged-held-style]').length, held: table.hasAttribute('data-paged-held-style') } })
    told('continuous', now)
    if (now?.rows !== 300 || now.marks > 0 || now.held) throw new Error(JSON.stringify(now))
  }, 60_000)

  // the reviewer's walk: letters and moves far over the pages, in a plain table and under merged cells; where each letter went, and whether the caret stands where a page shows it
  for (const merged of [0, 7]) await check(`long table: letters after moves over pages${merged ? ', cells merged over 7 rows' : ''}`, async () => {
    const own = path.join(root, `long-table-walk-${merged}.docx`), cellOf = (inner, more = '') => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${more}</w:tcPr>${inner}</w:tc>`
    const walk = `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="000000"/>`).join('')}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="3000"/>'.repeat(3)}</w:tblGrid>${Array.from({ length: 300 }, (_, i) => `<w:tr>${cellOf(merged && i % merged ? '<w:p/>' : p(`r${i}a words of row`), merged ? `<w:vMerge${i % merged ? '' : ' w:val="restart"'}/>` : '')}${cellOf(p(`r${i}b ${'some more words '.repeat(i % 5)}`.trim()) + (i % 11 ? '' : p(`second${i}`)))}${cellOf(p(`r${i}c end`))}</w:tr>`).join('')}</w:tbl>`
    writeDocxParts(own, {
      '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
      '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
      'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('before0 text')}${p('before1 text')}${walk}${p('after0 text')}${p('after1 text')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    })
    await page.evaluate((file) => { const title = file.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: file }) }, own)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(true))
    await waitFor('the pages', async () => ((await page.evaluate(() => window.__fastDocViewTest.pagesState()))?.mountedPages ?? 0) > 0, 30_000, 20)
    const seen = []
    const placeOf = (word) => page.evaluate((word) => {
      for (const one of document.querySelectorAll('.paged-page:not(.paged-page-loading) .paged-block p')) if (one.checkVisibility() && one.textContent.split(' ')[0].startsWith(word)) {
        const range = document.createRange(), box = (range.selectNodeContents(one), range.getClientRects()[0]), body = one.closest('.paged-page-body').getBoundingClientRect()
        if (box && box.top >= body.top - 2 && box.bottom <= body.bottom + 2 && box.top > 170 && box.bottom < innerHeight - 60 && one.contains(document.elementFromPoint(box.left + 2, (box.top + box.bottom) / 2))) return { x: box.left + 2, y: (box.top + box.bottom) / 2 }
      }
      return null
    }, word)
    const toRow = async (word) => {
      for (let step = 0; step < 90; step++) {
        const at = await placeOf(word)
        if (at) return at
        await page.mouse.move(640, 450); await page.mouse.wheel(0, 300); await page.waitForTimeout(90)
      }
      const shown = await page.evaluate(() => [document.querySelector('.paged-page')?.closest('[class*="scroller"]')?.scrollTop, [...document.querySelectorAll('.paged-page')].map((one) => { const box = one.getBoundingClientRect(); return `${Math.round(box.top)}+${Math.round(box.height)} ${[...one.querySelectorAll('tr')].filter((row) => row.checkVisibility()).map((row) => row.cells[row.cells.length - 1].textContent).filter((_, i, all) => i === 0 || i === all.length - 1).join('..')}` })])
      throw new Error(`${word} does not come into the window: ${JSON.stringify(shown)}; before it ${JSON.stringify(seen)}`)
    }
    /** Row `word` in the window, whichever way it is. */
    const toRowEither = async (word) => {
      const wanted = Number(word.match(/\d+/)[0])
      let by = -300      // (past the table's end no row is there to go by)
      for (let tries = 0; tries < 160; tries++) {
        const at = await placeOf(word)
        if (at) return at
        const first = await page.evaluate(() => { for (const row of document.querySelectorAll('.paged-page:not(.paged-page-loading) .paged-block tr')) { const box = row.getClientRects()[0], body = row.closest('.paged-page-body').getBoundingClientRect(), number = row.cells[row.cells.length - 1].textContent.match(/r(\d+)c/)?.[1]; if (number && box && box.left < body.right && box.right > body.left && box.top >= body.top - 2 && box.bottom <= body.bottom + 2 && box.top > 150 && box.top < innerHeight) return Number(number) } return null })
        // (near it smaller steps, other up than down: by the same ones it was over the window's top and under it in turns)
        const step = first !== null && Math.abs(first - wanted) < 15 ? 110 : 300
        if (first !== null) by = first > wanted ? -step : step === 110 ? 70 : step
        await page.mouse.move(640, 450); await page.mouse.wheel(0, by); await page.waitForTimeout(90)
      }
      const shown = await page.evaluate((word) => [document.querySelector('.paged-page')?.closest('[class*="scroller"]')?.scrollTop, innerHeight, [...document.querySelectorAll('.paged-page')].map((one) => { const box = one.getBoundingClientRect(), body = one.querySelector('.paged-page-body')?.getBoundingClientRect(), rows = [...one.querySelectorAll('.paged-block tr')].filter((row) => { const at = row.getClientRects()[0]; return at && at.top >= body.top - 2 && at.bottom <= body.bottom + 2 }); return `${Math.round(box.top)}+${Math.round(box.height)} ${one.className.includes('loading') ? 'loading' : ''} ${rows[0]?.textContent.slice(0, 8)}..${rows.at(-1)?.textContent.slice(0, 8)}` }), [...document.querySelectorAll('.paged-block td p')].filter((one) => one.textContent.includes(word)).map((one) => { const at = one.getClientRects()[0]; return `${one.textContent.slice(0, 20)}@${at ? Math.round(at.top) : 'none'}` })], word)
      throw new Error(`${word} does not come into the window: ${JSON.stringify(shown)}; before it ${JSON.stringify(seen)}`)
    }
    const rest = async () => { await settled(); await page.waitForTimeout(450) }
    const where = async (name) => {
      const now = await page.evaluate(() => {
        const { focusNode: node, focusOffset: offset } = getSelection(), one = node?.nodeType === 1 ? node : node?.parentElement, range = document.createRange()
        if (!one) return 'no caret'
        range.setStart(node, offset)
        const box = range.getClientRects()[0] ?? one.closest('p')?.getClientRects()[0], body = one.closest('.paged-page-body')?.getBoundingClientRect(), row = one.closest('tr')
        return `${row ? `row ${[...row.parentElement.children].indexOf(row)}` : one.closest('p')?.textContent.slice(0, 12)}${!box ? ' NO RECTANGLE' : !body || box.top < body.top - 2 || box.bottom > body.bottom + 2 ? ' NOT ON ITS PAGE' : ''}`
      })
      seen.push(`${name} ${now}`)
    }
    const wheel = async (by, times) => { await page.mouse.move(640, 450); for (let i = 0; i < times; i++) { await page.mouse.wheel(0, by); await page.waitForTimeout(40) } await page.waitForTimeout(500) }
    // (these first, and all they type taken back: the letters after them go where the caret comes to, by the fonts in one of the rows looked for)
    // Find from a page far from the caret's row and from the match: what is typed next goes to the match
    for (const word of ['r250b', 'r60b', 'r180b']) {
      const there = await toRowEither('r160c'); await page.mouse.click(there.x, there.y); await page.keyboard.type('abcdefghijklmnopqrstuvwxyzabcdefghijk'); await rest()
      await wheel(-420, 24); await page.waitForTimeout(900)
      await page.keyboard.press('Control+f'); await page.waitForTimeout(300)
      await page.locator('[data-test="find-input"]:visible').first().fill(word); await page.waitForTimeout(900)
      await page.keyboard.press('Enter'); await page.waitForTimeout(900); await page.keyboard.press('Escape'); await page.keyboard.press('ArrowRight'); await page.keyboard.type('V'); await rest(); await where(`find ${word}`)
      const text = await page.evaluate(() => getSelection().focusNode?.parentElement?.closest('p')?.textContent.slice(0, 20) ?? '')
      if (!text.startsWith(`${word}V`) && !text.includes(`${word}V`)) seen.push(`find ${word}: NOT ON the match but in "${text}"`)
      for (let i = 0; i < 2; i++) { await page.keyboard.press('Control+z'); await rest() }
    }
    // a key from a row whose page is gone, while another page has a copy of the table: made from that row
    const textAt = () => page.evaluate(() => getSelection().focusNode?.parentElement?.closest('p')?.textContent ?? '')
    const moves = [['ArrowRight', /^rZ110b$/], ['ArrowLeft', /^(r110a words of rowZ|r109c endZ)$/], ['Control+ArrowRight', /^r110bZ$/], ['Shift+ArrowRight', /^Z110b$/], ['ArrowDown', /^Zsecond110$/], ['End', /^r110bZ$/]]
    for (const [key, wanted] of moves) {
      const there = await toRowEither('r110b'); await page.mouse.click(there.x - 3, there.y); await rest()
      await wheel(-420, 10); await page.waitForTimeout(900)
      await page.keyboard.press(key); await page.keyboard.type('Z'); await rest(); await where(`${key} from away`)
      const text = await textAt()
      if (!wanted.test(text)) seen.push(`${key} from away: NOT where the key leads but "${text}"`)
      await page.keyboard.press('Control+z'); await rest()
    }
    for (const [key, wanted] of [['Z', /^Z$/], ['Delete', /^$/], ['ArrowRight', /^r110bQ$/]]) {
      const there = await toRowEither('r110b'); await page.mouse.dblclick(there.x + 3, there.y); await rest()
      await wheel(-420, 10); await page.waitForTimeout(900)
      await page.keyboard.press(key); await rest()
      if (key === 'ArrowRight') { await page.keyboard.type('Q'); await rest() }
      await where(`${key} over a word selected and away`)
      const text = await textAt()
      if (!wanted.test(text)) seen.push(`${key} over a word selected and away: NOT its row's text but "${text}"`)
      await page.keyboard.press('Control+z'); await rest()
    }
    await page.keyboard.press('Control+Home'); await page.waitForTimeout(300)
    const at = await toRow('r150b')
    await page.mouse.click(at.x, at.y); await page.keyboard.press('Home'); await rest()
    const press = async (key, times, pause) => { for (let i = 0; i < times; i++) { await page.keyboard.press(key); await page.waitForTimeout(pause) } }
    for (const [letter, moves] of [['Q', []], ['W', [['ArrowDown', 30, 25]]], ['E', [['ArrowUp', 55, 25]]], ['R', [['PageDown', 2, 300]]], ['T', [['PageUp', 3, 300]]], ['Y', [['Control+End', 1, 300], ['ArrowUp', 4, 25]]]]) {
      for (const [key, times, pause] of moves) await press(key, times, pause)
      await rest(); await page.keyboard.type(letter); await rest(); await where(letter)
    }
    await page.keyboard.press('Control+f')
    await page.locator('[data-test="find-input"]:visible').first().fill('r250b')
    await page.keyboard.press('Enter'); await page.waitForTimeout(700); await page.keyboard.press('Escape'); await page.keyboard.press('ArrowRight'); await page.keyboard.type('V'); await rest(); await where('V')
    // rows gone to one after another, both ways
    await page.keyboard.press('Control+Home'); await page.waitForTimeout(300)
    for (const row of [30, 90, 120, 200, 270]) { const there = await toRow(`r${row}b`); await page.mouse.click(there.x, there.y); await page.keyboard.type('z'); await rest(); await where(`z${row}`) }
    // the reader scrolled away from the caret's row: the next letter, and an undo, bring it back
    for (const [name, act] of [['m', () => page.keyboard.type('m')], ['undo', () => page.keyboard.press('Control+z')]]) {
      await wheel(-400, 30)
      const away = await placeOf('zr270b') ?? await placeOf('mzr270b') ?? await placeOf('zmr270b')
      await act(); await rest(); await page.waitForTimeout(600); await where(`${name} from away`)
      const inView = await page.evaluate(() => { const row = getSelection().focusNode?.parentElement?.closest('tr')?.getClientRects()[0]; return !!row && row.top > 100 && row.bottom < innerHeight })
      if (away || !inView) seen.push(`${name}: ${away ? 'the row was in view before' : 'NOT BROUGHT INTO VIEW'}`)
    }
    told(`walk ${merged}`, seen)
    if (seen.some((one) => /NO RECT|NOT ON|NOT BROUGHT|no caret/.test(one))) throw new Error('the caret is not where a page shows it')
  }, 420_000)
}
