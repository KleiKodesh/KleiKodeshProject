/**
 * `--cell-selection` scenario of the hosted rig: a table's cells selected by the keys and the mouse, in the continuous view, the Pages view and a window of its own.
 * The keys' cases and what they take are LibreOffice's own answers (FastDocView test-data/cell-selection/libreoffice-cell-keys.txt, asked by scripts/libreoffice-cell-keys.py).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeDocxParts } from './docx-files.mjs'
import { inWindowOfApp } from './windows-of-app.mjs'

const CASES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'FastDocView', 'test-data', 'cell-selection', 'libreoffice-cell-keys.txt')
const KEYS = { right: 'Shift+ArrowRight', left: 'Shift+ArrowLeft', down: 'Shift+ArrowDown', up: 'Shift+ArrowUp', home: 'Shift+Home', end: 'Shift+End', 'word-right': 'Control+Shift+ArrowRight', 'word-left': 'Control+Shift+ArrowLeft', all: 'Control+a' }
const BIG_ROWS = 20_000
/** The page's messages about a paste, in the rig's language (i18n he). */
const TOASTS = { 'too big': 'הודבק הטקסט שלה', 'over cells': 'דבר לא הודבק', 'no columns': 'אין להם עמודות בטבלה', 'without the text': 'בלי הטקסט שאחריה' }
/** What a window is told of letters it typed where another window's undo changed the text meanwhile: that, and that they were not written. */
const TEXT_CHANGED = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'i18n', 'locales', 'he', 'notebooks.json'), 'utf8')).changedMeanwhile
/** LibreOffice loses the end the selection was begun at there (the cell gh itself is not selected any more); ours stay, as LibreOffice's do the other way ("right into it with cells"). */
const OURS = { 'left into it with cells': 'r1c0 r1c0>r0c0 r1c0>r0c1 r1c1 r2c0 r2c1' }

/** `text` at the marks outside the braces. */
function split(text, mark) {
  const parts = ['']
  let depth = 0
  for (const letter of text) {
    if (letter === '{') depth++
    if (letter === '}') depth--
    if (letter === mark && depth === 0) parts.push('')
    else parts[parts.length - 1] += letter
  }
  return parts
}
const paragraphXml = (text) => text.startsWith('{') ? tableXml(text.slice(1, -1)) : `<w:p>${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`
/** A table of the notation of libreoffice-pasted-cells.txt. */
function tableXml(text, look = '') {
  const rows = split(text, '/').map((row) => split(row, '|'))
  const columns = Math.max(...rows.map((row) => row.reduce((sum, cell) => sum + (cell.split('{')[0].includes('[2]') ? 2 : 1), 0)))
  return `<w:tbl><w:tblPr>${look}<w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(columns)}</w:tblGrid>${rows.map((row) => `<w:tr>${row.map((cell) => {
    const marks = /^(\[.\])*/.exec(cell)[0]
    return `<w:tc><w:tcPr><w:tcW w:w="${marks.includes('[2]') ? 4000 : 2000}" w:type="dxa"/>${marks.includes('[2]') ? '<w:gridSpan w:val="2"/>' : ''}${marks.includes('[v]') ? '<w:vMerge w:val="restart"/>' : marks.includes('[^]') ? '<w:vMerge/>' : ''}</w:tcPr>${split(cell.slice(marks.length), ',').map(paragraphXml).join('')}</w:tc>`
  }).join('')}</w:tr>`).join('')}</w:tbl>`
}
/** Each paragraph's text -> its cell's name, as the list has it (r1c0, one in a table in a cell r0c1>r0c0). */
function namesOf(text, before = '', names = {}) {
  split(text, '/').forEach((row, r) => split(row, '|').forEach((cell, c) => {
    for (const one of split(cell.replace(/^(\[.\])*/, ''), ',')) if (one.startsWith('{')) namesOf(one.slice(1, -1), `${before}r${r}c${c}>`, names); else if (one) names[one] = `${before}r${r}c${c}`
  }))
  return names
}
/** The first text of a cell named as in the list's places (B2, >A1 of the inner table), or a paragraph's own. */
function placeIn(names, name) {
  if (name === 'before' || name === 'after') return name
  const wanted = `r${Number(name.at(-1)) - 1}c${name.at(-2).charCodeAt(0) - 65}`
  return Object.keys(names).find((text) => name.startsWith('>') ? names[text].endsWith(`>${wanted}`) : names[text] === wanted)
}

function writeDocument(file, body) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${type}.styles+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'word/styles.xml': `${head}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr></w:style><w:style w:type="paragraph" w:customStyle="1" w:styleId="Mine"><w:name w:val="Mine"/><w:basedOn w:val="Normal"/><w:qFormat/></w:style></w:styles>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
}

/** In the window the text is in: the caret put, what is selected, a place on the screen. */
function installTools() {
  const PARAGRAPHS = 'p, h1, h2, h3, h4, h5, h6', copies = (block) => [...document.querySelectorAll(`[data-index="${block}"] [data-fast-doc-view-text-root], .paged-block[data-block="${block}"][data-fast-doc-view-text-root]`)]
  const isShown = (one) => { const box = one.getBoundingClientRect(), page = one.closest('.paged-page-body')?.getBoundingClientRect(); return box.width > 0 && box.bottom > 0 && box.top < innerHeight && (!page || (box.left < page.right && box.right > page.left && box.top >= page.top - 1 && box.top < page.bottom)) }
  const paragraphOf = (block, text, shownOnly = false) => copies(block).flatMap((root) => [...root.querySelectorAll(PARAGRAPHS)]).filter((one) => one.textContent === text && !one.closest('.paged-repeated-header')).sort((a, b) => isShown(b) - isShown(a)).find((one) => !shownOnly || isShown(one))
  const letters = (paragraph) => { const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT); return walker.nextNode() }
  window.__cells = {
    bringTo: (block, text, always = false) => { if (always || !paragraphOf(block, text, true)) paragraphOf(block, text)?.scrollIntoView({ block: 'center' }) },
    /** Into how many parts the pages cut a cell. */
    partsOf: (block, text) => paragraphOf(block, text).closest('td').getClientRects().length,
    isShown: (block, text) => !!paragraphOf(block, text, true),
    caret(block, text, offset) {
      const paragraph = paragraphOf(block, text), root = paragraph.closest('[contenteditable="true"]')
      root.focus({ preventScroll: true })
      for (const type of ['mousedown', 'mouseup']) paragraph.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 }))
      getSelection().collapse(letters(paragraph) ?? paragraph, offset)
    },
    /** The middle of a cell (`share`: how far across it), on the screen. */
    /** What of a paragraph is selected from its end (start) to the place under (over) letter `offset` of another. */
    part(block, text, [other, from, offset], end) {
      const node = letters(paragraphOf(block, text)), at = (one, i) => { const range = document.createRange(); range.setStart(one, i); range.collapse(true); return range.getBoundingClientRect().left }
      const x = at(letters(paragraphOf(other, from)), offset), places = Array.from({ length: text.length + 1 }, (_, i) => i)
      const nearest = places.reduce((best, i) => Math.abs(at(node, i) - x) < Math.abs(at(node, best) - x) ? i : best, 0)
      return end ? text.slice(nearest) : text.slice(0, nearest)
    },
    middle(block, text, share = 0.5) { const box = paragraphOf(block, text, true).closest('td').getBoundingClientRect(); return { x: box.left + box.width * share, y: (box.top + box.bottom) / 2 } },
    letter(block, text, offset) { const range = document.createRange(), node = letters(paragraphOf(block, text, true)); range.setStart(node, offset); range.setEnd(node, Math.min(node.length, offset + 1)); const box = range.getBoundingClientRect(); return { x: box.left + 0.5, y: (box.top + box.bottom) / 2 } },
    boxes(block) { return copies(block).filter(isShown).slice(0, 1).flatMap((root) => [...root.querySelectorAll('td')].map((cell) => { const { left, right, top } = cell.getBoundingClientRect(); return { text: cell.textContent, left, right, top } })) },
    /** A table's text as the list writes one, bold as <b>, centred as <c>, an item as <li>; and where the caret, or the selection's two ends, stand: cell, paragraph in it, letter. */
    table(block) {
      const selection = getSelection(), drawn = copies(block), root = drawn.find((one) => one.contains(selection.focusNode)) ?? drawn.sort((a, b) => isShown(b) - isShown(a))[0]
      const own = (cell) => [...cell.querySelectorAll(PARAGRAPHS)].filter((one) => one.closest('td') === cell)
      const textOf = (one) => { const copy = one.cloneNode(true); for (const label of copy.querySelectorAll('.list-marker, .te-label')) label.remove(); return copy.textContent }
      const look = (one) => { const node = letters(one), style = getComputedStyle(node?.parentElement ?? one); return `${node && Number(style.fontWeight) > 500 ? '<b>' : ''}${style.textAlign === 'center' ? '<c>' : ''}${one.querySelector('.list-marker') || one.closest('li') ? '<li>' : ''}` }
      const rowsOf = (table) => [...table.querySelectorAll('tr')].filter((row) => row.closest('table') === table).map((row) => [...row.children].map((cell) => [...cell.querySelectorAll(`${PARAGRAPHS}, table`)].filter((one) => one.parentElement.closest('td') === cell)
        .map((one) => one.localName === 'table' ? `{${rowsOf(one)}}` : look(one) + textOf(one)).join()).join('|')).join('/')
      const place = (node, offset) => {
        const cell = (node.nodeType === 1 ? node : node.parentElement).closest('td')
        if (!cell || !root?.contains(cell)) return 'not in the table'
        const paragraph = own(cell).find((one) => one === node || one.contains(node)), range = document.createRange()
        if (!paragraph) return 'not in a paragraph'
        range.selectNodeContents(paragraph)
        range.setEnd(node, offset)
        return `r${[...cell.closest('table').querySelectorAll('tr')].indexOf(cell.parentElement)}c${[...cell.parentElement.children].indexOf(cell)} ${own(cell).indexOf(paragraph)}:${[...range.cloneContents().childNodes].map((one) => one.nodeType === 1 && (one.matches('.list-marker, .te-label') || one.querySelector('.list-marker, .te-label')) ? '' : one.textContent).join('').length}`
      }
      return { text: root ? [...root.querySelectorAll('table')].filter((one) => !one.parentElement.closest('td')).map(rowsOf).join(' ') : 'not drawn', at: !selection.rangeCount ? 'none' : selection.isCollapsed ? place(selection.focusNode, selection.focusOffset) : `${place(selection.anchorNode, selection.anchorOffset)} > ${place(selection.focusNode, selection.focusOffset)}` }
    },
    /** Blocks from `first` on, in the notation of FastDocView's test-data/cell-selection/body-pastes.txt; and where the caret stands: block.letter. */
    body(first, count) {
      const selection = getSelection(), found = []
      let at = 'none'
      for (let block = first; block < first + count; block++) {
        const root = copies(block)[0]
        if (!root) { found.push('?'); continue }
        found.push(root.querySelector('table') ? `{${this.table(block).text}}` : root.textContent || '-')
        const own = copies(block).find((one) => one.contains(selection.focusNode))
        if (own) { const range = document.createRange(); range.selectNodeContents(own); range.setEnd(selection.focusNode, selection.focusOffset); at = `${block - first}.${range.toString().length}` }
      }
      return { text: found.join(' '), at }
    },
    /** How a table is drawn: each cell's width, colour and borders. */
    drawn(block) {
      return [...copies(block)[0].querySelectorAll('td')].map((cell) => { const style = getComputedStyle(cell); return `${Math.round(cell.getBoundingClientRect().width)} ${style.backgroundColor} ${['Top', 'Right', 'Bottom', 'Left'].map((side) => `${style[`border${side}Style`]} ${style[`border${side}Color`]}`).join(', ')}` })
    },
    /** What is selected of the paragraphs before and after a table and of its cells, as the list names it. */
    taken(first, names) {
      const selection = getSelection(), found = new Map(), wrong = []
      if (!selection.rangeCount) return 'no selection'
      const range = selection.getRangeAt(0)
      const cellOf = (node) => (node.nodeType === 1 ? node : node.parentElement).closest('td')
      const [from, to] = [cellOf(selection.anchorNode), cellOf(selection.focusNode)]
      const isCells = copies(first + 1).some((root) => root.querySelector('.fdv-selected-cell')) && !!from && !!to
      for (const [block, name] of [[first, 'before'], [first + 1, null], [first + 2, 'after']]) {
        const drawn = copies(block), root = drawn.find((one) => one.contains(selection.focusNode)) ?? drawn.find((one) => one.contains(selection.anchorNode)) ?? drawn[0]
        for (const other of drawn) if (other.querySelectorAll('.fdv-selected-cell').length !== root.querySelectorAll('.fdv-selected-cell').length) wrong.push(`the copies of block ${block} show other cells`)
        for (const paragraph of root?.querySelectorAll(PARAGRAPHS) ?? []) {
          const text = paragraph.textContent, own = name ?? names[text] ?? `?${text}`, isSelected = !!paragraph.closest('.fdv-selected-cell')
          let part = ''
          if (isCells) part = isSelected ? text : ''
          else if (range.intersectsNode(paragraph)) {
            const inside = document.createRange()
            inside.selectNodeContents(paragraph)
            if (inside.comparePoint(range.startContainer, range.startOffset) >= 0 && paragraph.contains(range.startContainer)) inside.setStart(range.startContainer, range.startOffset)
            if (inside.comparePoint(range.endContainer, range.endOffset) <= 0 && paragraph.contains(range.endContainer)) inside.setEnd(range.endContainer, range.endOffset)
            part = inside.toString()
            if (part && name === null && !from !== !to && !isSelected) wrong.push(`${own} goes and is not drawn as selected`)
          }
          if (part) { const one = found.get(own) ?? { part: '', whole: '' }; one.part += part; found.set(own, one) }
          if (found.has(own)) found.get(own).whole += text
        }
      }
      return [...[...found].map(([own, { part, whole }]) => part === whole ? own : `${own}(${part})`).sort(), ...wrong].join(' ')
    },
  }
}

export async function runCellSelection({ page, check, waitFor, root, log, connectAgain, holdService = null }) {
  const cases = fs.readFileSync(CASES, 'utf8').split('\n').filter((line) => line && !line.startsWith('#')).map((line) => { const [name, table, place, keys, taken] = line.split(';').map((one) => one.trim()); return { name, table, place, keys: keys.split(' '), taken } })
  const tables = [...new Set(cases.map((one) => one.table))], SQUARE = tables[0], MERGED = tables.find((one) => one.includes('[v]')), NESTED = tables.find((one) => one.includes('stuv'))
  const RTL = 'ra|rb|rc/rd|re|rf/rg|rh|ri', FITTED = `fa|fb|fc/f${'w'.repeat(24)}|fe|ff/[2]fg|fi`
  const TALL = Array.from({ length: 60 }, (_, i) => `o${i}`), OVER = `oa|ob/${TALL.join(',')}|od/oe|of`      // its cell r1c0 stands on two pages
  const looks = { [RTL]: '<w:bidiVisual/>' }
  const all = [...tables, RTL, FITTED, OVER], blockOf = (table) => all.indexOf(table) * 3
  const file = path.join(root, 'cell-selection.docx'), big = path.join(root, 'cell-selection-big.docx')
  writeDocument(file, all.map((table) => paragraphXml('before') + tableXml(table, looks[table]) + paragraphXml('after')).join('') + '<w:p/>')
  const bigTable = (name, rows) => tableXml(Array.from({ length: rows }, (_, i) => `${name}${i}a|${name}${i}b|${name}${i}c`).join('/'))
  writeDocument(big, paragraphXml('before') + bigTable('s', 20) + paragraphXml('between') + bigTable('t', BIG_ROWS) + paragraphXml('after'))
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state())
  const open = async (name, first) => {
    await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, name)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('the index', async () => (await state())?.isIndexComplete === true, 120_000)
    await view(false)
    await waitFor('the text', () => page.evaluate((text) => [...document.querySelectorAll('[data-fast-doc-view-text-root]')].some((one) => one.textContent.includes(text)), first), 60_000)
  }
  const view = async (inPages) => {
    await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), inPages)
    await waitFor('the view', () => page.evaluate((on) => on ? !!window.__fastDocViewTest.pagesState() && !window.__fastDocViewTest.pagesState().hasLayoutWork : !window.__fastDocViewTest.pagesState(), inPages), 60_000)
  }
  /** The table `table` on the screen in `where` (the window its text is in). */
  const show = async (where, table) => {
    const first = blockOf(table), text = Object.keys(namesOf(table))[0]
    await page.evaluate((block) => window.__fastDocViewTest.scrollToBlock(block), first)
    const isShown = () => where.evaluate(([block, one]) => window.__cells.isShown(block + 1, one), [first, text])
    // (the Pages view goes to the block's page: further down it, as the wheel does)
    for (let tries = 0; tries < 15 && !(await isShown()); tries++) await page.waitForTimeout(30)
    await where.evaluate((args) => window.__cells.bringTo(...args), [first + 1, text])
    await waitFor(`the table of ${text}`, isShown, 20_000, 30)
    return first
  }
  const inOrder = (names) => names.split(' ').sort().join(' ')
  const takenIs = async (where, table, wanted, what, wrong) => {
    let got = null
    for (let tries = 0; tries < 40; tries++) {
      got = await where.evaluate(([first, names]) => window.__cells.taken(first, names), [blockOf(table), namesOf(table)])
      if (got === inOrder(wanted)) return
      await page.waitForTimeout(25)
    }
    wrong.push({ ...what, wanted, got })
  }
  /**
   * A clipboard with a table in it, pasted into the text (body-pastes.txt has LibreOffice's and Word's answers), the caret after it (a letter typed goes there), and all of it taken back.
   * [name, the copy (from, keys, or another program's), the place (block after `before`, letter), the blocks then, the caret]
   */
  async function runTablePastes(where) {
    const wrong = [], T = `{${SQUARE}}`, first = await show(where, SQUARE)
    const html = '<table border=0 style="border-collapse:collapse"><tr><td width=100 style="background:#00FF00;border:3px solid #FF0000">w1</td><td width=200>w2</td></tr></table>'
    const pastes = [
      ['all its cells, in a paragraph', ['abcd', ['down', 'down', 'right', 'right']], [2, 2], `before ${T} af ${T} ter`, '4.0'],
      ['at a paragraph\'s start', ['abcd', ['down', 'down', 'right', 'right']], [0, 0], `${T} before ${T} after`, '1.0'],
      ['at its end', ['abcd', ['down', 'down', 'right', 'right']], [2, 5], `before ${T} after ${T} before`, '4.0'],
      ['with the text around it', ['before+3', ['down', 'end']], [0, 0], `ore ${T} afterbefore ${T} after`, '2.5'],
      ['another program\'s, text around it', { html: `<p>s</p>${html}<p>e</p>`, text: 's' }, [2, 2], `before ${T} afs {w1|w2} eter`, '4.1'],
    ]
    const read = (count) => where.evaluate((args) => window.__cells.body(...args), [first, count])
    for (const [name, copied, [place, letter], text, at] of pastes) {
      const count = text.replace(/\{[^}]*\}/g, 'T').split(' ').length
      const comes = async (when, wanted) => {
        let got = null
        for (let tries = 0; tries < 80; tries++) {
          got = await read(count)
          if (got.text === wanted.text && (wanted.at === undefined || got.at === wanted.at)) return true
          await page.waitForTimeout(25)
        }
        wrong.push({ tablePaste: name, when, wanted, got })
        return false
      }
      if (Array.isArray(copied)) {
        const [word, from = '1'] = copied[0].split('+')
        await where.evaluate(() => navigator.clipboard.writeText('nothing copied'))
        await where.evaluate((args) => window.__cells.caret(...args), [first + (word === 'before' ? 0 : 1), word, Number(from)])
        await page.waitForTimeout(40)
        for (const key of copied[1]) { await where.keyboard.press(KEYS[key]); await page.waitForTimeout(40) }
        await where.keyboard.press('Control+c')
        await waitFor(`${name}: the copy`, () => where.evaluate(async () => (await navigator.clipboard.readText()) !== 'nothing copied'), 10_000, 30)
      }
      await where.evaluate((args) => window.__cells.caret(...args), [first + place, place ? 'after' : 'before', letter])
      await page.waitForTimeout(60)
      const before = { text: (await read(count)).text, at: `${place}.${letter}` }, own = await where.evaluate((block) => window.__cells.drawn(block), first + 1)
      if (Array.isArray(copied)) await where.keyboard.press('Control+v')
      else await where.evaluate(({ html, text }) => {
        const data = new DataTransfer()
        data.setData('text/html', html)
        data.setData('text/plain', text)
        document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      }, copied)
      await comes('done', { text, at })
      const tables = text.split(/ (?![^{]*\})/).map((one, i) => one.startsWith('{') ? first + i : -1).filter((one) => one >= 0)
      for (const block of tables) {
        const drawn = await where.evaluate((block) => window.__cells.drawn(block), block), [red] = drawn
        if (drawn.length === own.length ? drawn.join() !== own.join() : !/^\d+ rgb\(0, 255, 0\) solid rgb\(255, 0, 0\)/.test(red) || Math.abs(parseInt(drawn[1]) / parseInt(red) - 2) > 0.05) wrong.push({ tablePaste: name, when: 'its look', wanted: drawn.length === own.length ? own : html, got: drawn })
      }
      // the next key goes where the caret is
      await where.keyboard.type('Z')
      const [block, letters] = at.split('.').map(Number), blocks = text.split(/ (?![^{]*\})/)
      await comes('a letter after it', { text: blocks.map((one, i) => i === block ? `${one.slice(0, letters)}Z${one.slice(letters)}` : one).join(' '), at: `${block}.${letters + 1}` })
      await where.keyboard.press('Control+z')
      await comes('the letter taken back', { text })
      await where.keyboard.press('Control+z')
      await comes('taken back', before)
      await where.keyboard.press('Control+y')
      await comes('made again', { text })
      await where.keyboard.press('Control+z')
      // (its caret too: it lands after the text is drawn, and only a real press keeps it from landing over a caret put meanwhile)
      if (!(await comes('taken back again', before))) for (let i = 0; i < 4 && (await read(count)).text !== before.text; i++) { await where.keyboard.press('Control+z'); await page.waitForTimeout(150) }
      await waitFor(`${name}: the caret landed`, () => page.evaluate(() => window.__fastDocViewTest.state().editorIdle), 10_000, 5)
    }
    finish(wrong, pastes.length)
  }
  /**
   * A press while the caret of an undo is on its way: the mouse's place wins, an arrow goes on from the undo's caret (VS Code: the undo is made at the press, so the next key or click comes
   * after it), and the next letter goes there. The answer held back (`holdService`, Linux only), and presses at any moment of a real undo.
   */
  async function runPressesOverUndo(where, waits = [0, 5, 10, 15, 30]) {
    const wrong = [], T = `{${SQUARE}}`, first = await show(where, SQUARE), text = `before ${T} after`
    const read = (count = 3) => where.evaluate((args) => window.__cells.body(...args), [first, count])
    const comes = async (wanted, count) => { let got; for (let tries = 0; tries < 120; tries++) { got = await read(count); if (got.text === wanted.text && (!wanted.at || got.at === wanted.at)) return null; await page.waitForTimeout(25) } return got }
    const press = async () => { const { x, y } = await where.evaluate((args) => window.__cells.letter(...args), [first, 'before', 3]); await where.mouse.click(x, y) }
    const put = async (offset) => { const { x, y } = await where.evaluate((args) => window.__cells.letter(...args), [first + 2, 'after', offset]); await where.mouse.click(x, y); await page.waitForTimeout(40); return (await read()).at }
    await press()
    await page.waitForTimeout(100)
    const pressed = (await read()).at, html = '<table><tr><td>w1</td><td>w2</td></tr></table>'
    const edits = {
      letter: async () => { await where.keyboard.press('Q') },
      table: async () => {
        await where.evaluate((html) => { const data = new DataTransfer(); data.setData('text/html', html); data.setData('text/plain', 'w'); document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })) }, html)
      },
    }
    let count = 0
    for (const edit of Object.keys(edits)) for (const key of ['mouse', 'ArrowRight', 'ArrowLeft']) for (const wait of [...(holdService ? ['held'] : []), ...waits]) {
      const at = await put(2), was = Number(at.split('.')[1]), what = { edit, key, wait }
      if (!at.startsWith('2.')) { wrong.push({ ...what, why: 'the caret was not put', at }); continue }
      await edits[edit]()
      for (let tries = 0; tries < 80 && (await read()).text === text; tries++) await page.waitForTimeout(25)
      await page.waitForTimeout(120)
      count++
      if (wait === 'held') holdService(true)
      try {
        await where.keyboard.press('Control+z')
        await page.waitForTimeout(wait === 'held' ? 150 : wait)
        if (key === 'mouse') await press(); else await where.keyboard.press(key)
        if (wait === 'held') { await page.waitForTimeout(100); if ((await read()).text === text) wrong.push({ ...what, why: 'the undo was made before the answer was let go' }) }
      } finally { if (wait === 'held') holdService(false) }
      const wanted = { text, at: key === 'mouse' ? pressed : `2.${was + (key === 'ArrowRight' ? 1 : -1)}` }
      let got = await comes(wanted)
      await page.waitForTimeout(250)      // (and it stays there)
      const later = await read()
      if (got || later.at !== wanted.at) wrong.push({ ...what, wanted, got: got ?? later })
      await where.keyboard.press('Z')
      const [block, offset] = later.at.split('.').map(Number), one = ['before', T, 'after']
      if (block !== 1 && one[block]) {
        one[block] = `${one[block].slice(0, offset)}Z${one[block].slice(offset)}`
        got = await comes({ text: one.join(' ') })
        if (got) wrong.push({ ...what, why: 'the next letter', wanted: one.join(' '), got })
      }
      for (let i = 0; i < 4 && (await read()).text !== text; i++) { await where.keyboard.press('Control+z'); await page.waitForTimeout(200) }
    }
    finish(wrong, count)
  }
  const finish = (wrong, count) => { for (const one of wrong) log(`WRONG ${JSON.stringify(one)}`); if (wrong.length) throw new Error(`${wrong.length} of ${count}: ${wrong.slice(0, 4).map((one) => JSON.stringify(one)).join(' ')}`); log(`${count} as wanted`) }

  /** Every case of the list by the keys, the keys one after another as a person's. */
  async function runKeys(where, some = cases) {
    const wrong = []
    for (const one of some) {
      const first = await show(where, one.table), [place, letters = '0'] = one.place.split('+'), text = placeIn(namesOf(one.table), place)
      await where.evaluate(([block, text, offset]) => window.__cells.caret(block, text, offset), [first + (place === 'before' ? 0 : place === 'after' ? 2 : 1), text, Number(letters)])
      await page.waitForTimeout(40)
      for (const key of one.keys) { await where.keyboard.press(KEYS[key]); await page.waitForTimeout(25) }
      let wanted = OURS[one.name] ?? one.taken
      // up and down over the table: to the place across, whose letter is the font's
      if (place === 'before' && one.keys[0] === 'down') wanted = wanted.replace(/after\(.*?\)/, `after(${await where.evaluate((args) => window.__cells.part(...args), [first + 2, 'after', [first, 'before', Number(letters)], false])})`)
      if (place === 'after' && one.keys[0] === 'up') wanted = wanted.replace(/before\(.*?\)/, `before(${await where.evaluate((args) => window.__cells.part(...args), [first, 'before', [first + 2, 'after', Number(letters)], true])})`)
      await takenIs(where, one.table, wanted, { case: one.name, keys: one.keys.join(' ') }, wrong)
    }
    finish(wrong, some.length)
  }
  /** From a letter of one text to another's cell, in steps; `then`: more places before the button is up. */
  async function drag(where, table, [text, offset], ...to) {
    const first = await show(where, table), blockOfText = (one) => first + (one === 'before' ? 0 : one === 'after' ? 2 : 1)
    // (a press on what is selected would drag it away)
    await where.evaluate((block) => window.__cells.caret(block, 'after', 5), first + 2)
    await page.waitForTimeout(40)
    const from = await where.evaluate((args) => window.__cells.letter(...args), [blockOfText(text), text, offset])
    let y = from.y, x = from.x
    await where.mouse.move(from.x, from.y)
    await where.mouse.down()
    for (const [one, share] of to) {
      const at = one === 'under' ? { x, y: y + share } : one === 'before' || one === 'after' ? await where.evaluate((args) => window.__cells.letter(...args), [blockOfText(one), one, share]) : await where.evaluate((args) => window.__cells.middle(...args), [blockOfText(one), one, share])
      await where.mouse.move(at.x, at.y, { steps: 6 })
      ;({ x, y } = at)
      await page.waitForTimeout(40)
    }
  }
  async function runDrags(where) {
    const wrong = [], WHOLE = Object.values(namesOf(SQUARE)).join(' ')
    const drags = [
      ['down one column', SQUARE, ['efgh', 1], [['cdef', 0.5]], 'r0c1 r1c1 r2c1'],
      ['up and left', SQUARE, ['ghij', 1], [['qrst', 0.5]], 'r1c1 r1c2 r2c1 r2c2'],
      ['there and back: the first cell whole', SQUARE, ['qrst', 1], [['uvwx', 0.5], ['qrst', 0.9]], 'r1c1'],
      ['inside one cell: its letters', SQUARE, ['qrst', 1], [['qrst', 0.95]], 'r1c1(rst)'],
      ['out of the table: the last cell it was in', SQUARE, ['efgh', 1], [['cdef', 0.5], ['under', 60]], 'r0c1 r1c1 r2c1'],
      ['from the text before: the table whole', SQUARE, ['before', 2], [['qrst', 0.5]], `before(fore) ${WHOLE}`],
      ['from the text after: the table whole', SQUARE, ['after', 2], [['qrst', 0.5]], `${WHOLE} after(af)`],
      ['over a merged cell', MERGED, ['abcd', 1], [['yzab', 0.5], ['efgh', 0.5]], 'r0c0 r0c1 r1c0'],
      ['from a cell into a table in another: the cell before it', NESTED, ['abcd', 1], [['efgh', 0.5], ['wxyz', 0.5]], 'r0c0 r0c1 r0c1>r0c0 r0c1>r0c1 r0c1>r1c0 r0c1>r1c1'],
      ['in a table in a cell', NESTED, ['stuv', 1], [['opqr', 0.5]], 'r0c1>r0c0 r0c1>r0c1 r0c1>r1c0 r0c1>r1c1'],
      ['right to left', RTL, ['ra', 1], [['re', 0.5]], 'r0c0 r0c1 r1c0 r1c1'],
    ]
    for (const [name, table, from, to, wanted] of drags) {
      await drag(where, table, from, ...to)
      await takenIs(where, table, wanted, { drag: name, when: 'the button down' }, wrong)
      await where.mouse.up()
      await page.waitForTimeout(60)
      await takenIs(where, table, wanted, { drag: name, when: 'the button up' }, wrong)
    }
    // a click with Shift, and a triple click, whose end the browser puts into the next cell
    const first = await show(where, SQUARE), at = (text) => where.evaluate((args) => window.__cells.middle(...args), [first + 1, text])
    const click = async (text, options = {}) => { const { x, y } = await at(text); await where.mouse.click(x, y, options) }
    await click('efgh')
    await where.keyboard.down('Shift'); await click('ghij'); await where.keyboard.up('Shift')
    await takenIs(where, SQUARE, 'r0c1 r0c2 r1c1 r1c2 r2c1 r2c2', { mouse: 'Shift and a click' }, wrong)
    const { x, y } = await where.evaluate((args) => window.__cells.letter(...args), [first + 1, 'qrst', 1])
    await where.mouse.click(x, y, { clickCount: 3 })
    await takenIs(where, SQUARE, 'r1c1', { mouse: 'a triple click' }, wrong)
    if (await where.evaluate(() => !!document.querySelector('.fdv-selected-cell'))) wrong.push({ mouse: 'a triple click', why: 'cells drawn as selected' })
    finish(wrong, drags.length * 2 + 2)
  }

  /**
   * Edits over selected cells, each taken back and made again: what is left in the table, and where the caret is (LibreOffice's answers: FastDocView NOTES.md "What each key and command
   * does"). `at`: with the caret, or the selection it leaves.
   */
  async function runEdits(where) {
    const wrong = [], letters = (text) => async () => { for (const one of text) await where.keyboard.press(one) }
    /** An IME's word, a letter more at each step. */
    const compose = (word) => async () => {
      const session = await where.context().newCDPSession(where)
      for (let to = 1; to <= word.length; to++) await session.send('Input.imeSetComposition', { text: word.slice(0, to), selectionStart: to, selectionEnd: to })
      await session.send('Input.insertText', { text: word })
      await session.detach()
    }
    const DOWN_RIGHT = ['r0c0', ['down', 'right']], UP_LEFT = ['r1c1', ['up', 'left']], EMPTY = '||ijkl/||uvwx/yzab|cdef|ghij'
    /** The ribbon's button (the ribbon is in the app's window, or the notebook's own). */
    const press = (button) => () => where.locator(`[data-test="${button}"]:visible`).first().click()
    const edits = [
      ['Delete', SQUARE, DOWN_RIGHT, 'Delete', EMPTY, 'r1c1 0:0'],
      ['Delete, selected backwards', SQUARE, UP_LEFT, 'Delete', EMPTY, 'r0c0 0:0'],
      ['Backspace', SQUARE, DOWN_RIGHT, 'Backspace', EMPTY, 'r1c1 0:0'],
      ['Backspace, selected backwards', SQUARE, UP_LEFT, 'Backspace', EMPTY, 'r0c0 0:0'],
      ['Ctrl+Backspace', SQUARE, UP_LEFT, 'Control+Backspace', EMPTY, 'r0c0 0:0'],
      ['a letter: into the later cell', SQUARE, DOWN_RIGHT, 'x', '||ijkl/|x|uvwx/yzab|cdef|ghij', 'r1c1 0:1'],
      ['a letter, selected backwards: into the later cell too', SQUARE, UP_LEFT, 'x', '||ijkl/|x|uvwx/yzab|cdef|ghij', 'r1c1 0:1'],
      ['letters one on the other', SQUARE, UP_LEFT, letters('xyzw'), '||ijkl/|xyzw|uvwx/yzab|cdef|ghij', 'r1c1 0:4', 2],
      ['Enter', SQUARE, DOWN_RIGHT, 'Enter', '||ijkl/|,|uvwx/yzab|cdef|ghij', 'r1c1 1:0'],
      ['Enter, selected backwards', SQUARE, UP_LEFT, 'Enter', ',||ijkl/||uvwx/yzab|cdef|ghij', 'r0c0 1:0'],
      ['a word composed', SQUARE, UP_LEFT, compose('xyz'), '||ijkl/|xyz|uvwx/yzab|cdef|ghij', 'r1c1 0:3'],
      ['one whole cell', SQUARE, ['r1c1', ['down', 'up']], 'Delete', 'abcd|efgh|ijkl/mnop||uvwx/yzab|cdef|ghij', 'r1c1 0:0'],
      ['a column', SQUARE, ['r0c1', ['down', 'down']], 'Delete', 'abcd||ijkl/mnop||uvwx/yzab||ghij', 'r2c1 0:0'],
      ['bold', SQUARE, DOWN_RIGHT, 'Control+b', '<b>abcd|<b>efgh|ijkl/<b>mnop|<b>qrst|uvwx/yzab|cdef|ghij', null],
      ['bold, selected backwards', SQUARE, UP_LEFT, 'Control+b', '<b>abcd|<b>efgh|ijkl/<b>mnop|<b>qrst|uvwx/yzab|cdef|ghij', null],
      ['bold, one column from the end of its first text', SQUARE, ['r0c1+4', ['down', 'down']], 'Control+b', 'abcd|<b>efgh|ijkl/mnop|<b>qrst|uvwx/yzab|<b>cdef|ghij', null],
      // the cell stays selected as one (edatmisc.cxx SwEditShell::SetAttrItem leaves the table cursor): the second look goes on it too
      ['bold, one whole cell', SQUARE, ['r1c1', ['down', 'up']], 'Control+b', 'abcd|efgh|ijkl/mnop|<b>qrst|uvwx/yzab|cdef|ghij', 'cell'],
      ['bold, then centred, one whole cell from below', SQUARE, ['r1c1', ['up', 'down']], async () => { await where.keyboard.press('Control+b'); await page.waitForTimeout(400); await where.keyboard.press('Control+e') }, 'abcd|efgh|ijkl/mnop|<b><c>qrst|uvwx/yzab|cdef|ghij', 'cell', 2],
      ['a heading', SQUARE, DOWN_RIGHT, 'Control+Alt+1', '<b>abcd|<b>efgh|ijkl/<b>mnop|<b>qrst|uvwx/yzab|cdef|ghij', null],
      ['a list', SQUARE, UP_LEFT, press('ribbon-list'), '<li>abcd|<li>efgh|ijkl/<li>mnop|<li>qrst|uvwx/yzab|cdef|ghij', null],
      ['cut', SQUARE, UP_LEFT, 'Control+x', EMPTY, 'r0c0 0:0'],
      ['cut of every cell: the table goes', SQUARE, ['r2c2', ['up', 'up', 'left', 'left']], 'Control+x', '', 'not in the table'],
      ['cut of a table in a cell', NESTED, ['r0c1>r1c1+4', ['all', 'all']], 'Control+x', NESTED.replace(/\{.*\},/, ''), 'r0c1 1:0'],
      ['Delete with a merged cell', MERGED, ['r0c0+4', ['right']], 'Delete', '||ijkl/|uvwx/yzab|cdef|ghij', 'r0c1 0:0'],
      ['a letter in a table in a cell', NESTED, ['r0c1>r0c0', ['down', 'right']], 'x', 'abcd|efgh,{|/|x},later|ijkl/mnop|qrst|uvwx', 'r1c1 0:1'],
      ['Delete over a cell with a table in it', NESTED, ['r0c0+4', ['right']], 'Delete', '||ijkl/mnop|qrst|uvwx', 'r0c1 0:0'],
      ['Enter, right to left', RTL, ['r0c0', ['down', 'right']], 'Enter', '||rc/|,|rf/rg|rh|ri', 'r1c1 1:0'],
      ['centred', SQUARE, UP_LEFT, 'Control+e', '<c>abcd|<c>efgh|ijkl/<c>mnop|<c>qrst|uvwx/yzab|cdef|ghij', null],
    ]
    for (const [name, table, [place, keys], act, text, caret, steps = 1] of edits) {
      const [from, letter = '1'] = place.split('+')
      const first = await show(where, table), names = namesOf(table), textAt = Object.keys(names).find((one) => names[one] === from)
      const read = () => where.evaluate((block) => window.__cells.table(block), first + 1)
      const comes = async (when, wanted) => {
        let got = null
        for (let tries = 0; tries < 80; tries++) {
          got = await read()
          if (got.text === wanted.text && got.at === wanted.at) return true
          await page.waitForTimeout(25)
        }
        wrong.push({ edit: name, when, wanted, got })
        return false
      }
      // the undo before it is over: a caret put by script is no press of the user's, and the undo's last step would select over it (real presses in that time: runPressesOverUndo)
      await waitFor('the edits before it', async () => (await state())?.editorIdle !== false, 20_000, 10)
      await where.evaluate((args) => window.__cells.caret(...args), [first + 1, textAt, Number(letter)])
      await page.waitForTimeout(40)
      for (const key of keys) { await where.keyboard.press(KEYS[key]); await page.waitForTimeout(40) }
      const isCell = caret === 'cell', before = await read(), after = { text, at: isCell ? before.at : caret ?? before.at }
      if (typeof act === 'string') await where.keyboard.press(act)
      else await act()
      if (!(await comes('done', after))) log(`(${name}: not as wanted)`)
      if (isCell) {
        await page.waitForTimeout(150)
        const drawn = await where.evaluate(() => document.querySelectorAll('.fdv-selected-cell').length)
        if (!drawn) wrong.push({ edit: name, when: 'done', wanted: 'the cell selected as a cell', got: 'its text' })
      }
      for (let i = 0; i < steps; i++) await where.keyboard.press('Control+z')
      const isBack = await comes('taken back', before)
      for (let i = 0; i < steps; i++) await where.keyboard.press('Control+y')
      await comes('made again', after)
      for (let i = 0; i < steps; i++) await where.keyboard.press('Control+z')
      if (!isBack || !(await comes('taken back again', before))) for (let i = 0; i < 6 && (await read()).text !== before.text; i++) { await where.keyboard.press('Control+z'); await page.waitForTimeout(150) }
    }
    finish(wrong, edits.length)
  }

  /**
   * What is selected dragged and dropped on another place. Letters of one paragraph go there (VS Code dragAndDropCommand.ts), taken back by two undos: the delete and the insert are
   * two edits. Cells: the drag does not begin, nothing changes.
   */
  async function runMoves(where) {
    const wrong = [], RIGHT = 'Shift+ArrowRight'
    const moves = [
      ['a word of the text before, into the text after', 'before', 1, [RIGHT, RIGHT], ['after', 2], ['bore', SQUARE, 'afefter']],
      ['letters further on in their own text', 'after', 0, [RIGHT, RIGHT], ['after', 4], ['before', SQUARE, 'teafr']],
      ['letters of a cell, into another', 'abcd', 1, [RIGHT, RIGHT], ['qrst', 2], ['before', 'ad|efgh|ijkl/mnop|qrbcst|uvwx/yzab|cdef|ghij', 'after']],
      ['four cells, into a cell', 'abcd', 1, [KEYS.right, KEYS.down], ['ghij', 2], null],
      ['four cells, into the text after', 'abcd', 1, [KEYS.right, KEYS.down], ['after', 2], null],
      ['one whole cell, into a cell', 'qrst', 1, [KEYS.down, KEYS.up], ['ghij', 2], null],
    ]
    for (const [name, from, letter, keys, [to, at], wanted] of moves) {
      const first = await show(where, SQUARE), blockOfText = (one) => first + (one === 'before' ? 0 : one === 'after' ? 2 : 1)
      const read = () => where.evaluate((first) => { const { text } = window.__cells.body(first, 3); return text }, first)
      const comes = async (text) => { let got; for (let tries = 0; tries < 60; tries++) { got = await read(); if (got === text) return got; await page.waitForTimeout(25) } return got }
      const before = await read(), after = wanted ? `${wanted[0]} {${wanted[1]}} ${wanted[2]}` : before
      await where.evaluate((args) => window.__cells.caret(...args), [blockOfText(from), from, letter])
      await page.waitForTimeout(40)
      for (const key of keys) { await where.keyboard.press(key); await page.waitForTimeout(40) }
      const start = await where.evaluate((args) => window.__cells.letter(...args), [blockOfText(from), from, letter]), end = await where.evaluate((args) => window.__cells.letter(...args), [blockOfText(to), to, at])
      await where.mouse.move(start.x + 3, start.y)
      await where.mouse.down()
      await where.mouse.move(start.x + 12, start.y + 4, { steps: 4 })
      await where.mouse.move(end.x, end.y, { steps: 8 })
      await page.waitForTimeout(60)
      await where.mouse.up()
      if (!wanted) await page.waitForTimeout(400)
      const got = await comes(after)
      if (got !== after) wrong.push({ drag: name, wanted: after, got })
      if (got !== before) {
        await where.keyboard.press('Control+z')
        await page.waitForTimeout(200)
        await where.keyboard.press('Control+z')
        const back = await comes(before)
        if (back !== before) wrong.push({ drag: name, when: 'taken back', wanted: before, got: back })
      }
    }
    finish(wrong, moves.length)
  }
  /** Drags that would lose something: they do not begin, or a refused drop leaves the text where it was. In a document of its own. */
  async function runMovesWithoutLoss() {
    const own = path.join(root, 'cell-selection-moves.docx'), run = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`
    const two = `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${paragraphXml('upper')}${paragraphXml('lower')}</w:tc></w:tr></w:tbl>`
    writeDocument(own, paragraphXml('first text') + paragraphXml('second text')
      + `<w:p><w:bookmarkStart w:id="1" w:name="mark"/>${run('linked ')}<w:bookmarkEnd w:id="1"/><w:hyperlink w:anchor="mark">${run('jump')}</w:hyperlink>${run(' and more')}</w:p>`
      + `<w:p>${run('field ')}<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> REF mark </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('shown')}<w:r><w:fldChar w:fldCharType="end"/></w:r>${run(' behind')}</w:p>`
      + two + `<w:sdt><w:sdtPr><w:id w:val="7"/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${paragraphXml('locked text')}</w:sdtContent></w:sdt>` + paragraphXml('last text') + '<w:p/>')
    await open(own, 'first text')
    const wrong = [], whole = () => page.evaluate(() => [...document.querySelectorAll('[data-fast-doc-view-text-root]')].filter((one) => one.getClientRects().length).map((one) => [...one.querySelectorAll('p')].map((p) => p.textContent).join('+')).join('/'))
    /** The letter `offset` of the paragraph whose text begins with `text`, on the screen; or it selected from there to letter `to` of another. */
    const spot = (text, offset, to) => page.evaluate(([text, offset, to]) => {
      const place = (text, offset) => {
        const paragraph = [...document.querySelectorAll('[data-fast-doc-view-text-root] p')].find((one) => one.getClientRects().length && one.textContent.startsWith(text)), walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; offset -= node.length, node = walker.nextNode()) if (offset < node.length) return [node, offset]
      }
      const at = place(text, offset), range = document.createRange()
      if (to) { at[0].parentElement.closest('[contenteditable="true"]').focus({ preventScroll: true }); getSelection().setBaseAndExtent(...at, ...place(...to)) }
      range.setStart(...at); range.setEnd(at[0], at[1] + 1)
      const box = range.getBoundingClientRect()
      return { x: box.left, y: (box.top + box.bottom) / 2 }
    }, [text, offset, to])
    const before = await whole(), change = (from, to) => before.replace(from, to)
    const moves = [
      ['over two paragraphs', ['first', 2, ['second', 3]], ['last', 2], before],
      ['two paragraphs of a cell', ['upper', 2, ['lower', 3]], ['last', 2], before],
      ['with a link in it', ['linked', 2, ['linked', 14]], ['last', 2], before],
      ['letters of a link', ['linked', 8, ['linked', 10]], ['last', 2], before],
      ['with a field in it', ['field', 2, ['field', 14]], ['last', 2], before],
      ['into a locked paragraph', ['first', 1, ['first', 4]], ['locked', 3], before],
      ['out of a locked paragraph', ['locked', 1, ['locked', 4]], ['last', 2], before],
      ['on itself', ['first', 1, ['first', 9]], ['first', 6], before],
      ['with Ctrl: a copy', ['first', 1, ['first', 4]], ['last', 2], change('last', 'lairsst'), 1, 'Control'],
      ['into the text before', ['last', 0, ['last', 3]], ['first', 5], change('first text', 'firstlas text').replace('last text', 't text'), 2],
    ]
    const act = async (name, [text, offset, to], end, wanted, steps = 0, key = null) => {
      const start = await spot(text, offset, to)
      await page.waitForTimeout(60)
      await page.mouse.move(start.x + 3, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x + 12, start.y + 4, { steps: 4 })
      if (key) await page.keyboard.down(key)
      await page.mouse.move(end.x, end.y, { steps: 8 })
      await page.waitForTimeout(60)
      await page.mouse.up()
      if (key) await page.keyboard.up(key)
      let got
      for (let tries = 0; tries < (steps ? 60 : 16); tries++) { got = await whole(); if (steps && got === wanted) break; await page.waitForTimeout(30) }
      if (got !== wanted) wrong.push({ drag: name, wanted, got })
      for (let i = 0; i < 4 && (await whole()) !== before; i++) { await page.keyboard.press('Control+z'); await page.waitForTimeout(250); if (i >= steps) wrong.push({ drag: name, why: 'more undo steps', got: await whole() }) }
      if ((await whole()) !== before) wrong.push({ drag: name, when: 'taken back', wanted: before, got: await whole() })
    }
    for (const [name, from, to, ...rest] of moves) await act(name, from, await spot(...to), ...rest)
    const banner = page.locator('.service-banner-close:visible').first()
    if (await banner.count()) await banner.click()
    await page.keyboard.press('Control+f')
    const box = page.locator('[data-test="find-input"]:visible').first(), { x, y, width, height } = await box.boundingBox()
    const spotOfBox = { x: x + width / 2, y: y + height / 2 }
    // (what lies over it, a message of the app's on a machine without a library, would take the drop)
    const over = await page.evaluate(({ x, y }) => { const top = document.elementFromPoint(x, y); return top?.matches('[data-test="find-input"]') ? null : top?.closest('[class]')?.outerHTML.slice(0, 300) ?? 'nothing' }, spotOfBox)
    if (over) wrong.push({ drag: 'into the find box', why: 'something lies over the box', over })
    await box.fill('')
    await act('into the find box', ['first', 1, ['first', 4]], spotOfBox, before)
    const received = await box.inputValue()
    if (received !== 'irs') wrong.push({ drag: 'into the find box', why: 'the box did not get the letters', received })
    await act('with Ctrl, after a drag to the find box: that text stays', ['second', 1, ['second', 4]], await spot('last', 2), change('last', 'laecost'), 1, 'Control')
    await page.locator('[data-test="find-close"]').first().click()
    finish(wrong, moves.length + 2)
    await page.evaluate((names) => { window.__firstHook = window.__fastDocViewTest; const { tabStore } = window.__khTest, [first, own] = names.map((name) => tabStore.tabs.find((one) => one.title === name).id); tabStore.activeTabId = first; tabStore.closeTab(own) }, [file, own].map((one) => path.basename(one)))
    await waitFor('the first document again', () => page.evaluate(() => window.__fastDocViewTest !== window.__firstHook && !!document.querySelector('[data-fast-doc-view-text-root]')), 60_000)
    await waitFor('its text to edit', async () => { const now = await state(); return now?.isIndexComplete === true && now.editorIdle === true }, 60_000)
  }

  /** Copies pasted in the same document, and the clipboard of other programs. What goes where: LibreOffice's answers in test-data/cell-selection/libreoffice-pasted-cells.txt. */
  async function runPastes(where) {
    const wrong = [], word = (cells) => `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body lang=EN-US><!--StartFragment--><div align=right><table class=MsoTableGrid dir=rtl border=1>${cells}</table></div><p class=MsoNormal><o:p>&nbsp;</o:p></p><!--EndFragment--></body></html>`
    const p = (text) => `<p class=MsoNormal><span>${text}<o:p></o:p></span></p>`
    const pastes = [
      ['a column', SQUARE, ['r0c1', ['down']], ['r1c2', []], 'abcd|efgh|ijkl/mnop|qrst|efgh/yzab|cdef|qrst', 'r1c2 0:0'],
      ['past the last row: rows are added', SQUARE, ['r0c0', ['down', 'right']], ['r2c1', []], 'abcd|efgh|ijkl/mnop|qrst|uvwx/yzab|abcd|efgh/|mnop|qrst', 'r2c1 0:0'],
      ['past the last column: left out, told', SQUARE, ['r0c0', ['down', 'right']], ['r1c2', []], 'abcd|efgh|ijkl/mnop|qrst|abcd/yzab|cdef|mnop', 'r1c2 0:0', 'no columns'],
      ['one whole cell over selected ones', SQUARE, ['r1c1', ['down', 'up']], ['r0c0', ['down']], 'qrst|efgh|ijkl/qrst|qrst|uvwx/yzab|cdef|ghij', 'r0c0 0:0 > r1c0 0:0'],
      ['a row over two', SQUARE, ['r0c0+4', ['right']], ['r2c1', ['up', 'left']], 'abcd|efgh|ijkl/abcd|efgh|uvwx/abcd|efgh|ghij', 'r2c1 0:0 > r1c0 0:0'],
      ['a cell with a table in it', NESTED, ['r0c0+4', ['right']], ['r1c0', []], NESTED.replace(/\/mnop\|qrst\|/, `/${NESTED.split('|ijkl')[0]}|`), 'r3c0 0:0'],
      ['text of one cell is text', SQUARE, ['r0c0+1', ['right', 'right']], ['r1c1+2', []], 'abcd|efgh|ijkl/mnop|qrbcst|uvwx/yzab|cdef|ghij', 'r1c1 0:4'],
      ['of Word', SQUARE, { html: word(`<tr><td rowspan=2>${p('w1')}${p('w2')}</td><td>${p('w3')}</td></tr><tr><td>${p('w4')}</td></tr>`), text: 'w' }, ['r0c0', []], 'w1,w2|w3|ijkl/|w4|uvwx/yzab|cdef|ghij', 'r0c0 0:0'],
      ['of a spreadsheet, text after it', SQUARE, { html: '<html><body><table><col width=64><tr height=20><td height=20 align=right>1</td><td></td></tr></table><p>note</p></body></html>', text: '1' }, ['r2c0', []], 'abcd|efgh|ijkl/mnop|qrst|uvwx/1||ghij', 'r2c0 0:0', 'without the text'],
      ['two lines of plain text over cells', SQUARE, { text: 'x\ny' }, ['r0c0', ['down', 'right']], 'x,y|x,y|ijkl/x,y|x,y|uvwx/yzab|cdef|ghij', undefined],
      ['then as text alone', SQUARE, ['r0c1', ['down']], ['r1c0', ['down']], 'abcd|efgh|ijkl/efgh,qrst|qrst|uvwx/efgh,qrst|cdef|ghij', undefined, null, 'textOnly'],
      ['plain text over cells', SQUARE, { text: 'xy' }, ['r0c0', ['down', 'right']], 'xy|xy|ijkl/xy|xy|uvwx/yzab|cdef|ghij', undefined],
    ]
    for (const [name, table, copied, [place, keys], text, caret, toast, option] of pastes) {
      const first = await show(where, table), names = namesOf(table)
      const read = () => where.evaluate((block) => window.__cells.table(block), first + 1)
      const comes = async (when, wanted) => {
        let got = null
        for (let tries = 0; tries < 80; tries++) {
          got = await read()
          if (got.text === wanted.text && (wanted.at === undefined || got.at === wanted.at)) return true
          await page.waitForTimeout(25)
        }
        wrong.push({ paste: name, when, wanted, got })
        return false
      }
      const select = async (from, steps) => {
        const [cell, letter = '1'] = from.split('+')
        await where.evaluate((args) => window.__cells.caret(...args), [first + 1, Object.keys(names).find((one) => names[one] === cell), Number(letter)])
        await page.waitForTimeout(40)
        for (const key of steps) { await where.keyboard.press(KEYS[key]); await page.waitForTimeout(40) }
      }
      if (Array.isArray(copied)) {
        await where.evaluate(() => navigator.clipboard.writeText('nothing copied'))
        await select(...copied)
        await where.keyboard.press('Control+c')
        await waitFor(`${name}: the copy`, () => where.evaluate(async () => (await navigator.clipboard.readText()) !== 'nothing copied'), 10_000, 30)
      }
      await select(place, keys)
      const before = await read(), after = { text, at: caret === null ? before.at : caret }
      if (Array.isArray(copied)) await where.keyboard.press('Control+v')
      else await where.evaluate(({ html, text }) => {
        const data = new DataTransfer()
        if (html) data.setData('text/html', html)
        data.setData('text/plain', text)
        document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
      }, copied)
      if (option) {
        await where.locator('[data-test="paste-options"] .paste-options-button').click({ timeout: 10_000 })
        await where.locator(`[data-option="${option}"]`).click({ timeout: 10_000 })
      }
      await comes('done', after)
      if (toast) await waitFor(`${name}: the message`, () => where.evaluate((words) => document.body.innerText.includes(words), TOASTS[toast]), 5_000, 30).catch(() => wrong.push({ paste: name, when: 'its message', wanted: toast }))
      await where.keyboard.press('Control+z')
      await comes('taken back', before)
      await where.keyboard.press('Control+y')
      await comes('made again', { ...after, at: undefined })
      await where.keyboard.press('Control+z')
      if (!(await comes('taken back again', before))) for (let i = 0; i < 4 && (await read()).text !== before.text; i++) { await where.keyboard.press('Control+z'); await page.waitForTimeout(150) }
    }
    finish(wrong, pastes.length)
  }

  /** Formats one after the other over cells, their selection gone on with as it was made; and a cut or a paste over them that is refused: the text stays, what is typed behind it goes behind the later cell's. */
  async function runKept(where) {
    const wrong = [], first = await show(where, SQUARE)
    const read = () => where.evaluate((block) => window.__cells.table(block), first + 1), marked = () => where.evaluate(() => [...document.querySelectorAll('.fdv-selected-cell')].map((one) => one.textContent).join(' '))
    const comes = async (what, from, wanted) => { let got; for (let tries = 0; tries < 80; tries++) { got = await from(); if (got === wanted) return; await page.waitForTimeout(25) } wrong.push({ ...what, wanted, got }) }
    const text = async () => (await read()).text
    const select = async ([cell, keys]) => {
      await where.evaluate((args) => window.__cells.caret(...args), [first + 1, cell, 1])
      await page.waitForTimeout(40)
      for (const key of keys) { await where.keyboard.press(KEYS[key]); await page.waitForTimeout(40) }
    }
    const back = async (wanted) => { for (let i = 0; i < 8 && (await text()) !== wanted; i++) { await where.keyboard.press('Control+z'); await page.waitForTimeout(150) } }
    const plain = await text(), WAYS = { forwards: ['abcd', ['down', 'right']], backwards: ['qrst', ['up', 'left']] }
    let count = 0
    for (const [way, chosen] of Object.entries(WAYS)) for (const wait of [0, 400]) {
      const what = { formats: way, wait }
      count++
      await select(chosen)
      for (const key of ['Control+b', 'Control+e']) { await where.keyboard.press(key); await page.waitForTimeout(wait) }
      await comes({ ...what, when: 'both' }, text, '<b><c>abcd|<b><c>efgh|ijkl/<b><c>mnop|<b><c>qrst|uvwx/yzab|cdef|ghij')
      await comes({ ...what, when: 'both, selected' }, marked, 'abcd efgh mnop qrst')
      await page.waitForTimeout(300)
      await where.keyboard.press('Shift+ArrowDown')
      await comes({ ...what, when: 'a row on' }, marked, way === 'forwards' ? 'abcd efgh mnop qrst yzab cdef' : 'mnop qrst')
      await back(plain)
    }
    // a style of the user's own renamed, then deleted, from its menu: the cells selected still and from the same end, for the format after it and the keys that go on with them
    // (from the whole gallery: in a window 1,000 wide, as the desktop app's, the ribbon's row has no room for its tile)
    const more = where.locator('[data-test="ribbon-style-more"]:visible').first(), tile = where.locator('[data-test="ribbon-style-gallery-menu"] [data-style="Mine"]')
    const told = (edit) => page.waitForEvent('console', { predicate: (message) => message.text().includes(`views redrawn ${edit}:`), timeout: 10_000 })
    const openMenu = async () => { await more.click(); await tile.click({ button: 'right' }) }, item = (at) => where.locator('.context-menu .context-menu-item').nth(at)
    const STYLE = {
      renameStyle: async () => { await openMenu(); await item(1).click(); await where.locator('[data-test="style-name"]').fill('Yours'); return () => where.keyboard.press('Enter') },
      deleteStyle: async () => { await openMenu(); return () => item(2).click() },
    }
    for (const [name, change] of Object.entries(STYLE)) for (const [way, chosen] of Object.entries(WAYS)) {
      const what = { style: name, over: way }
      count++
      await select(chosen)
      const go = await change(), made = told(name)      // (the menu's own time is not the edit's)
      await go()
      await made
      await comes({ ...what, when: 'selected' }, marked, 'abcd efgh mnop qrst')
      await where.keyboard.press('Control+b')
      await comes({ ...what, when: 'formatted' }, text, '<b>abcd|<b>efgh|ijkl/<b>mnop|<b>qrst|uvwx/yzab|cdef|ghij')
      await where.keyboard.press('Shift+ArrowDown')
      await comes({ ...what, when: 'a row on' }, marked, way === 'forwards' ? 'abcd efgh mnop qrst yzab cdef' : 'mnop qrst')
      await back(plain)
      const undone = told('undo')
      await where.keyboard.press('Control+z')
      await undone
      // (as above: the next selection begins with a caret put by script)
      await waitFor('the undo landed', async () => (await state())?.editorIdle !== false, 10_000, 30)
      await page.waitForTimeout(100)
    }
    /** The next `edit` is refused, once the letters behind it are typed (typed after it is told, they go over what is selected still, as any). */
    const refuse = (edit) => page.evaluate((edit) => { const typed = new Promise((go) => { window.__cellsTyped = go }); window.__fdvEditGate = async (action) => { if (action.action !== edit) return; window.__fdvEditGate = undefined; await typed; throw Object.assign(new Error('refused by the test'), { refused: true }) } }, edit)
    const clip = (refused) => where.evaluate((refused) => {
      const { clipboard } = navigator
      const typed = new Promise((go) => { if (refused) window.__cellsTyped = go }), refuse = async () => { await typed; throw new DOMException('refused by the test', 'NotAllowedError') }
      window.__cellsClipboard ??= { write: clipboard.write.bind(clipboard), writeText: clipboard.writeText.bind(clipboard) }
      Object.assign(clipboard, refused ? { write: refuse, writeText: refuse } : window.__cellsClipboard)
    }, refused)
    const paste = (data) => where.evaluate((data) => {
      const transfer = new DataTransfer()
      for (const [type, text] of Object.entries(data)) transfer.setData(type, text)
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
    }, data)
    const refusals = {
      'a cut the clipboard refuses': async () => { await clip(true); await where.keyboard.press('Control+x') },
      'a cut the service refuses': async () => { await refuse('replace'); await where.keyboard.press('Control+x') },
      'text pasted': async () => { await refuse('replace'); await paste({ 'text/plain': 'X' }) },
      'cells pasted': async () => { await refuse('pasteTable'); await paste({ 'text/html': '<table><tr><td>w1</td><td>w2</td></tr></table>', 'text/plain': 'w' }) },
    }
    for (const [name, act] of Object.entries(refusals)) for (const [way, chosen] of Object.entries({ ...WAYS, 'one cell': ['qrst', ['down', 'up']] })) for (const typed of ['xy', '']) {
      const what = { refused: name, over: way, typed }
      count++
      await select(chosen)
      const cells = await marked()
      await act()
      for (const one of typed) await where.keyboard.press(one)
      await page.evaluate(() => window.__cellsTyped?.())
      await page.waitForTimeout(400)
      await comes(what, text, plain.replace('qrst', `qrst${typed}`))
      if (!typed) await comes({ ...what, when: 'selected still' }, marked, cells)
      await clip(false)
      await page.evaluate(() => { window.__fdvEditGate = undefined })
      await back(plain)
    }
    finish(wrong, count)
  }

  /** A small document of its own, all on the screen in either window: a table, one with a merged cell, one with a table in a cell. */
  const TWO = { plain: 'ta1|tb1/ta2|tb2/ta3|tb3', merged: '[v]ma1|mb1/[^]|mb2/ma3|mb3', nested: 'na1|{nb1|nc1/nd1|ne1}/nf1|ng1' }
  const twoBlock = (name) => Object.keys(TWO).indexOf(name) * 3 + 1
  const twoFile = path.join(root, 'cell-selection-two.docx')
  /**
   * What the presses of one window do to a selection: from one table into another, the right button on a cell selected as one, its menu's Copy (LibreOffice: swcrsr.cxx SwCursor::IsSelOvr,
   * edtwin.cxx SwEditWin::SelectMenuPosition).
   */
  async function runPresses(where) {
    const wrong = [], at = (tool, ...args) => where.evaluate(([tool, args]) => window.__cells[tool](...args), [tool, args])
    const marked = () => where.evaluate(() => [...document.querySelectorAll('.fdv-selected-cell')].map((one) => one.textContent).join(' '))
    const is = async (wanted, what) => { let got; for (let tries = 0; tries < 40; tries++) { got = await marked(); if (got === wanted) return; await page.waitForTimeout(25) } wrong.push({ ...what, wanted, got }) }
    for (const [name, text] of [['plain', 'tb1'], ['merged', 'mb1'], ['nested', 'nf1']]) await waitFor(`the table of ${text}`, () => at('isShown', twoBlock(name), text), 20_000, 30)      // (just opened, or in the other view)
    const from = await at('letter', twoBlock('plain'), 'tb1', 1)
    await where.mouse.move(from.x, from.y)
    await where.mouse.down()
    for (const [name, text] of [['plain', 'tb3'], ['merged', 'mb1'], ['nested', 'nf1']]) {
      const to = await at('middle', twoBlock(name), text)
      await where.mouse.move(to.x, to.y, { steps: 6 })
      await page.waitForTimeout(40)
    }
    await is('tb1 tb2 tb3', { press: 'a drag into another table', when: 'the button down' })
    await where.mouse.up()
    await page.waitForTimeout(60)
    await is('tb1 tb2 tb3', { press: 'a drag into another table', when: 'the button up' })
    // one cell as a cell: the right button on its letters and beside them, and Copy
    for (const share of [0.08, 0.5, 0.92]) {
      const what = { press: 'the right button on a selected cell', share }
      await at('caret', twoBlock('plain'), 'ta2', 3)
      await page.waitForTimeout(40)
      for (const key of [KEYS.right, KEYS.left]) { await where.keyboard.press(key); await page.waitForTimeout(40) }
      await is('ta2', { ...what, when: 'before it' })
      const { x, y } = await at('middle', twoBlock('plain'), 'ta2', share)
      await where.evaluate(() => navigator.clipboard.writeText('nothing copied'))
      await where.mouse.click(x, y, { button: 'right' })
      await is('ta2', { ...what, when: 'the menu open' })
      await where.locator('.context-menu .context-menu-item').filter({ hasText: /^\s*העתק/ }).first().click({ timeout: 10_000 })
      // (its text is there at the click, its HTML with the service's answer: startClipboardWriting)
      await waitFor('the copy', () => where.evaluate(async () => (await navigator.clipboard.read())[0].types.includes('text/html')), 10_000, 30)
      const html = await where.evaluate(async () => { const [item] = await navigator.clipboard.read({ unsanitized: ['text/html'] }); return item.types.includes('text/html') ? (await item.getType('text/html')).text() : '' })
      if (!/<table/.test(html)) wrong.push({ ...what, wanted: 'a table in the clipboard', got: html.slice(0, 200) })
      // Word takes the styles from the sheet: the browser must leave it as the service wrote it (scripts/word-copied-sheet-probe.ps1 in FastDocView)
      if (!/<style>[^]*p\.MsoNormal, li\.MsoNormal \{margin-top:[^]*<\/style>[^]*<p class="MsoNormal"/.test(html)) wrong.push({ ...what, wanted: "the copy's style sheet in the clipboard", got: html.slice(0, 400) })
      await page.keyboard.press('Escape')
    }
    finish(wrong, 5)
  }

  /**
   * One window's edit over cells while letters are typed in another (`there`): each letter in its own cell, the caret behind it, both windows the same text. The answer held back while the
   * letters are typed (`holdService`, Linux only), and typed at once after the edit, and after it was seen.
   */
  async function runTwoWindows(here, there) {
    const wrong = [], paste = (data) => () => here.evaluate((data) => {
      const transfer = new DataTransfer()
      for (const [type, text] of Object.entries(data)) transfer.setData(type, text)
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
    }, data)
    const TABLE = paste({ 'text/html': '<table><tr><td>w1</td><td>w2</td></tr><tr><td>w3</td><td>w4</td></tr></table>', 'text/plain': 'w' }), X = paste({ 'text/plain': 'X' })
    const press = (key) => () => here.keyboard.press(key)
    // [the table, selected here, the edit, the letters there (the text, behind which letter of it), the table then, the caret there]
    // (`undone`: made and shown in both windows first, then taken back while the letters are typed. What an undo of another window changed is read when it is made: letters typed before that are
    // not made, and that window is told so, as in a paragraph; none may be in another cell)
    const edits = [
      ['a column deleted', 'plain', ['ta1', ['down']], press('Delete'), ['tb2', 1], '|tb1/|txyzb2/ta3|tb3', 'r1c1 0:4'],
      ['a deleted column taken back', 'plain', ['ta1', ['down']], press('Control+z'), ['tb1', 2], 'ta1|tbxyz1/ta2|tb2/ta3|tb3', 'r0c1 0:5', press('Delete')],
      ['a pasted table with a row more taken back', 'plain', ['ta3', []], press('Control+z'), ['tb2', 1], 'ta1|tb1/ta2|txyzb2/ta3|tb3', 'r1c1 0:4', TABLE],
      ['a column deleted, letters at a cell\'s start', 'plain', ['ta1', ['down']], press('Delete'), ['tb1', 0], '|xyztb1/|tb2/ta3|tb3', 'r0c1 0:3'],
      ['typed over a column', 'plain', ['ta1', ['down']], press('Q'), ['tb2', 3], '|tb1/Q|tb2xyz/ta3|tb3', 'r1c1 0:6'],
      ['pasted over four', 'plain', ['ta1', ['down', 'right']], X, ['tb3', 2], 'X|X/X|X/ta3|tbxyz3', 'r2c1 0:5'],
      ['pasted over the cell typed in', 'plain', ['ta1', ['down', 'right']], X, ['tb2', 3], 'X|X/X|Xxyz/ta3|tb3', 'r1c1 0:4'],
      ['a table pasted, a row added', 'plain', ['ta3', []], TABLE, ['tb3', 3], 'ta1|tb1/ta2|tb2/w1|w2xyz/w3|w4', 'r2c1 0:5'],
      ['cells beside a merged one deleted', 'merged', ['mb1', ['down']], press('Delete'), ['ma3', 1], 'ma1|//mxyza3|mb3', 'r2c0 0:4'],
      ['a merged cell and one beside it deleted', 'merged', ['ma1', ['right']], press('Delete'), ['mb3', 1], '|//ma3|mxyzb3', 'r2c1 0:4'],
      ['cells of a table in a cell deleted', 'nested', ['nb1', ['down']], press('Delete'), ['ne1', 1], 'na1|{|nc1/|nxyze1}/nf1|ng1', null],
      ['cells deleted after a table in a cell', 'nested', ['nf1', ['right']], press('Delete'), ['nc1', 1], 'na1|{nb1|nxyzc1/nd1|ne1}/|', null],
    ]
    let count = 0
    for (const [name, table, [from, keys], act, [there0, letter], text, caret, undone] of edits) for (const when of [...(holdService ? ['held'] : []), 'at once', 'seen']) {
      const block = twoBlock(table), what = { edit: name, when }, read = (where) => where.evaluate((block) => window.__cells.table(block), block)
      count++
      const before = (await read(here)).text
      let from0 = before
      const putThere = async () => { await there.bringToFront(); await there.evaluate((args) => window.__cells.caret(...args), [block, there0, letter]); await page.waitForTimeout(60) }
      await putThere()
      await here.bringToFront()
      await here.evaluate((args) => window.__cells.caret(...args), [block, from, from.length])
      await page.waitForTimeout(60)
      for (const key of keys) { await here.keyboard.press(KEYS[key]); await page.waitForTimeout(40) }
      if (undone) {
        await undone()
        for (let tries = 0; tries < 200 && (await read(there)).text === before; tries++) await page.waitForTimeout(25)
        await page.waitForTimeout(150)
        from0 = (await read(there)).text
        await putThere()
        await here.bringToFront()
      }
      if (when === 'held') holdService(true)
      try {
        await act()
        if (when === 'held') await page.waitForTimeout(100)
        if (when === 'seen') { for (let tries = 0; tries < 200 && (await read(there)).text === from0; tries++) await page.waitForTimeout(25); await page.waitForTimeout(100) }
        await there.bringToFront()
        for (const one of 'xyz') await there.keyboard.press(one)
        if (when === 'held') await page.waitForTimeout(200)
      } finally { if (when === 'held') holdService(false) }
      let got = null
      let told = ''
      const typed = (one) => one.replace(/[xyz]/g, ''), isRight = () => undone && when !== 'seen'
        ? got[0].text === got[1].text && got[0].text.split(/[|/{}]/).every((cell, i) => cell === before.split(/[|/{}]/)[i] || (typed(cell) === there0 && 'xyz'.includes(cell.replace(/[^xyz]/g, ''))))
          && typed(got[0].text) === before && (got[0].text === text || told === TEXT_CHANGED)
        : got[0].text === got[1].text && got[0].text === text && (caret === null || got[1].at === caret)
      for (let tries = 0; tries < 200; tries++) { got = [await read(here), await read(there)]; if (undone) told ||= await there.evaluate(() => document.querySelector('.toast .toast-text')?.textContent.trim() ?? ''); if (isRight()) break; await page.waitForTimeout(25) }
      await page.waitForTimeout(150)      // (and it stays so)
      got = [await read(here), await read(there)]
      if (told) log(`${name}, ${when}: "${got[1].text}", told "${told}"`)
      if (!isRight()) wrong.push({ ...what, wanted: { text, caret }, got: { here: got[0].text, there: got[1].text, caret: got[1].at, told } })
      if (told) await there.evaluate(() => document.querySelector('.toast')?.click())
      for (let i = 0; i < 8 && (await read(there)).text !== before; i++) { await there.keyboard.press('Control+z'); await page.waitForTimeout(200) }
      if ((await read(here)).text !== before) { wrong.push({ ...what, why: 'not taken back', got: (await read(here)).text }); break }
    }
    // a cell selected as a cell here stays one when the other window types in the table: before it, and in it
    for (const [text, letter] of [['ta1', 2], ['tb3', 1], ['ta2', 2]]) {
      const block = twoBlock('plain'), what = { edit: 'a cell selected as a cell, letters typed there', in: text }
      count++
      await here.bringToFront()
      await here.evaluate((args) => window.__cells.caret(...args), [block, 'ta2', 3])
      await page.waitForTimeout(60)
      for (const key of [KEYS.right, KEYS.left]) { await here.keyboard.press(key); await page.waitForTimeout(40) }
      await there.bringToFront()
      await there.evaluate((args) => window.__cells.caret(...args), [block, text, letter])
      await page.waitForTimeout(60)
      await there.keyboard.press('x')
      await waitFor('the letter here', () => here.evaluate(([block, text]) => window.__cells.table(block).text.includes(text), [block, `${text.slice(0, letter)}x${text.slice(letter)}`]), 10_000, 30)
      await page.waitForTimeout(200)
      await here.bringToFront()
      const got = await here.evaluate(() => [...document.querySelectorAll('.fdv-selected-cell')].map((one) => one.textContent).join(' ')), wanted = text === 'ta2' ? 'tax2' : 'ta2'
      if (got !== wanted) wrong.push({ ...what, wanted, got })
      await there.bringToFront()
      for (let i = 0; i < 3 && (await there.evaluate((block) => window.__cells.table(block).text, block)) !== TWO.plain; i++) { await there.keyboard.press('Control+z'); await page.waitForTimeout(200) }
    }
    // a word of the text below bold there, drawn at the key, while cells are emptied here: both, in both windows, the word selected there still
    for (const when of [...(holdService ? ['held'] : []), 'at once']) {
      const block = twoBlock('plain'), what = { edit: 'cells deleted here, a format drawn at the key there', when }
      count++
      const below = (where) => where.evaluate((block) => { const [root] = [...document.querySelectorAll(`[data-index="${block}"] [data-fast-doc-view-text-root]`)]; return [...root.querySelectorAll('span')].filter((one) => Number(getComputedStyle(one).fontWeight) > 500).map((one) => one.textContent).join('') }, block + 1)
      await there.bringToFront()
      await there.evaluate((args) => window.__cells.caret(...args), [block + 1, 'after', 1])
      await page.waitForTimeout(60)
      for (let i = 0; i < 3; i++) await there.keyboard.press('Shift+ArrowRight')
      await here.bringToFront()
      await here.evaluate((args) => window.__cells.caret(...args), [block, 'ta1', 1])
      await page.waitForTimeout(60)
      for (const key of ['down', 'right']) { await here.keyboard.press(KEYS[key]); await page.waitForTimeout(40) }
      if (when === 'held') holdService(true)
      let atKey = null
      try {
        await here.keyboard.press('Delete')
        await there.bringToFront()
        await there.keyboard.press('Control+b')
        if (when === 'held') { await page.waitForTimeout(200); atKey = await below(there) }
      } finally { if (when === 'held') holdService(false) }
      if (when === 'held' && atKey !== 'fte') wrong.push({ ...what, why: 'not drawn at the key', got: atKey })
      let got
      for (let tries = 0; tries < 200; tries++) {
        got = { tables: [await read0(here, block), await read0(there, block)], bold: [await below(here), await below(there)], selected: await there.evaluate(() => getSelection().toString()) }
        if (got.tables.every((one) => one === '|/|/ta3|tb3') && got.bold.every((one) => one === 'fte') && got.selected === 'fte') break
        await page.waitForTimeout(25)
      }
      if (!got.tables.every((one) => one === '|/|/ta3|tb3') || !got.bold.every((one) => one === 'fte') || got.selected !== 'fte') wrong.push({ ...what, got })
      for (let i = 0; i < 4 && ((await read0(there, block)) !== TWO.plain || await below(there)); i++) { await there.keyboard.press('Control+z'); await page.waitForTimeout(200) }
    }
    finish(wrong, count)
  }
  const read0 = async (where, block) => (await where.evaluate((block) => window.__cells.table(block), block)).text

  /** Find and Replace All in the selected cells alone (LibreOffice: FastDocView NOTES.md, "Find in selected cells"), and what is drawn: the cells searched, the cells still selected after it. */
  async function runFind(where) {
    const wrong = [], block = (await show(where, FITTED)) + 1, WIDE = `f${'w'.repeat(24)}`, REST = '/fg|fi', read = async () => (await where.evaluate((block) => window.__cells.table(block), block)).text
    const drawn = (name) => where.evaluate((name) => [...(CSS.highlights.get(name) ?? [])].map((range) => range.toString()).join(' '), name)
    const chosen = () => where.evaluate(() => [...document.querySelectorAll('.fdv-selected-cell')].map((one) => one.textContent).join(' '))
    const cases = [
      ['a column', 'fb', ['down'], 'fb fe', `fa|Qb|fc/${WIDE}|Qe|ff${REST}`, 'Qb Qe'],
      ['up and over', 'fe', ['left', 'up'], `fa fb ${WIDE} fe`, `Qa|Qb|fc/${WIDE.replace('f', 'Q')}|Qe|ff${REST}`, `Qa Qb ${WIDE.replace('f', 'Q')} Qe`],
      ['one cell, as a cell', 'fb', ['right', 'left'], 'fb', `fa|Qb|fc/${WIDE}|fe|ff${REST}`, 'Qb'],
    ]
    for (const [name, from, keys, cells, text, after] of cases) {
      const saw = {}, before = await read()
      await where.bringToFront()
      await where.evaluate((args) => window.__cells.bringTo(...args), [block, from])
      await where.evaluate((args) => window.__cells.caret(...args), [block, from, name.startsWith('one') ? from.length : 1])
      await page.waitForTimeout(60)
      // (from inside a cell the first key goes on in its text, where that is LibreOffice's way: pressed till it is out)
      for (const key of keys) for (let i = 0, was = await chosen(); i < 5 && (await chosen()) === was; i++) { await where.keyboard.press(KEYS[key]); await page.waitForTimeout(60) }
      saw.selected = await chosen()
      await where.keyboard.press('Control+h')
      await where.locator('[data-test="find-input"]').first().waitFor({ timeout: 5_000 })
      saw.held = await drawn('fast-doc-view-inactive-selection')
      if (saw.held !== cells) wrong.push({ name, why: 'not drawn as selected while the box has the focus', wanted: cells, got: saw.held })
      // (another query typed: its first match becomes the selection, and stays it: VS Code's find; none typed: the cells stay selected, as in LibreOffice)
      const isTyped = await where.locator('[data-test="find-input"]').first().inputValue() !== 'f', left = isTyped ? '' : after
      await where.locator('[data-test="find-input"]').first().fill('f')
      const matches = cells.split(' ').length
      await waitFor(`${name}: ${matches} matches`, async () => { saw.count = await where.locator('[data-test="find-count"]').first().textContent(); return new RegExp(`(^|\\D)${matches}\\D*$`).test(saw.count) }, 5_000, 30).catch(() => {})
      await waitFor(`${name}: the cells drawn`, async () => (saw.scope = await drawn('fast-doc-view-find-scope')) === cells, 5_000, 30).catch(() => {})
      // rows and columns that come and go meanwhile, as another window makes them and takes them back: the scope stays on its cells
      if (keys[0] === 'down') for (const command of ['insertRowsAbove', 'insertRowsBelow', 'insertColumnsBefore', 'insertColumnsAfter']) {
        for (const edit of [{ action: 'table', block, offset: 0, endOffset: 0, command }, { action: 'undo' }, { action: 'redo' }, { action: 'undo' }]) {
          const was = await read()
          await where.evaluate((edit) => window.__fastDocViewTest.editAsAnotherView(edit), edit)
          await waitFor(`${command}, ${edit.action}`, async () => (await read()) !== was, 10_000, 30)
          await page.waitForTimeout(400)      // (searched again after a moment)
          const got = [await drawn('fast-doc-view-find-scope').then((text) => text.trim().replace(/ +/g, ' ')), await where.locator('[data-test="find-count"]').first().textContent()]
          if (got[0] !== cells || !new RegExp(`(^|\\D)${matches}\\D*$`).test(got[1])) wrong.push({ name, command, action: edit.action, wanted: [cells, matches], got })
        }
      }
      await where.locator('[data-test="replace-input"]').first().fill('Q')
      await where.locator('[data-test="replace-all"]').first().click()
      await waitFor(`${name}: replaced`, async () => (saw.text = await read()) === text, 10_000, 30).catch(() => {})
      await waitFor(`${name}: the cells drawn after it`, async () => (saw.scopeAfter = await drawn('fast-doc-view-find-scope')) === after, 5_000, 30).catch(() => {})
      await where.locator('[data-test="find-close"]').first().click()
      await waitFor(`${name}: the cells`, async () => (saw.after = await chosen()) === left, 5_000, 30).catch(() => {})
      if (saw.selected !== cells || saw.scope !== cells || saw.text !== text || saw.scopeAfter !== after || saw.after !== left) wrong.push({ name, wanted: { cells, matches, text, after, left }, saw })
      for (let i = 0; i < 4 && (await read()) !== before; i++) { await where.keyboard.press('Control+z'); await page.waitForTimeout(200) }
      if ((await read()) !== before) { wrong.push({ name, why: 'not taken back', got: await read() }); break }
    }
    // every cell the same text, so that no text tells which cell is which: a column put in by another window left of the selected cells, between them and right of them, and taken back; Replace All
    // after each changes those cells and no other
    const before = await read(), other = async (edit) => {
      const was = await read()
      await where.evaluate((edit) => window.__fastDocViewTest.editAsAnotherView(edit), edit)
      await waitFor(`${edit.action} ${edit.command ?? ''} by another window`, async () => (await read()) !== was, 10_000, 30)
      await page.waitForTimeout(400)
    }
    await where.evaluate((args) => window.__cells.caret(...args), [block, 'fe', 1])
    await page.waitForTimeout(60)
    for (const key of ['left', 'up']) for (let i = 0, was = await chosen(); i < 5 && (await chosen()) === was; i++) { await where.keyboard.press(KEYS[key]); await page.waitForTimeout(60) }
    await where.keyboard.press('Control+h')
    await where.locator('[data-test="find-input"]').first().waitFor({ timeout: 5_000 })
    await where.locator('[data-test="find-input"]').first().fill('1')
    const rows = () => read().then((text) => text.split('/').map((row) => row.split('|')))
    for (const texts = before.split(/[|/]/); texts.length > 0;) {
      const text = texts.pop(), offset = texts.reduce((sum, one) => sum + one.length + 1, 0)
      await other({ action: 'text', block, offset, length: text.length, text: '1' })
    }
    const replaceAll = async (what, columns) => {
      await where.locator('[data-test="replace-input"]').first().fill('Q')
      const was = await rows(), wanted = was.map((row, i) => row.map((one, column) => (i < 2 && columns.includes(column) ? 'Q' : one)).join('|')).join('/')
      await where.locator('[data-test="replace-all"]').first().click()
      await waitFor(`${what}: replaced`, async () => (await read()) === wanted, 5_000, 30).catch(async () => { wrong.push({ equal: what, wanted, got: await read(), count: await where.locator('[data-test="find-count"]').first().textContent() }) })
      await page.waitForTimeout(400)
      if ((await read()) !== was.map((row) => row.join('|')).join('/')) await other({ action: 'undo' })
    }
    for (const [what, offset, command, columns] of [['left', 0, 'insertColumnsBefore', [1, 2]], ['between', 0, 'insertColumnsAfter', [0, 2]], ['right', 2, 'insertColumnsAfter', [0, 1]]]) {
      await other({ action: 'table', block, offset, endOffset: offset, command })
      await replaceAll(`a column ${what}`, columns)
      await other({ action: 'undo' })
      await replaceAll(`a column ${what}, taken back`, [0, 1])
    }
    await where.locator('[data-test="find-close"]').first().click()
    for (let i = 0; i < 12 && (await read()) !== before; i++) await other({ action: 'undo' })
    if ((await read()) !== before) wrong.push({ equal: 'not taken back', got: await read() })
    finish(wrong, cases.length + 6)
  }

  /**
   * Find in selected cells, then the text gets the focus back and those cells a format while the find is open, made and refused: no cell comes or goes, so the find stays on them. (An edit elsewhere in the text
   * begins with a press there, which ends the cells' selection and the find's with it.)
   */
  async function runFindOverFormats(where) {
    const wrong = [], block = (await show(where, FITTED)) + 1, cells = 'fb fe'
    const drawn = () => where.evaluate(() => [...(CSS.highlights.get('fast-doc-view-find-scope') ?? [])].map((range) => range.toString()).join(' '))
    const inFile = () => page.evaluate((block) => window.__fastDocViewTest.blockFromService(block), block)
    const counted = () => where.locator('[data-test="find-count"]').first().textContent()
    const isScoped = async () => (await drawn()) === cells && /(^|\D)2\D*$/.test(await counted())
    await where.bringToFront()
    await where.evaluate((args) => window.__cells.caret(...args), [block, 'fb', 1])
    await page.waitForTimeout(60)
    await where.keyboard.press(KEYS.down)
    await page.waitForTimeout(60)
    await where.keyboard.press('Control+f')
    await where.locator('[data-test="find-input"]').first().waitFor({ timeout: 5_000 })
    // (what is in the box already matches: another query typed would select its first match, and that alone would be formatted)
    if (await where.locator('[data-test="find-input"]').first().inputValue() !== 'f') {
      await where.locator('[data-test="find-input"]').first().fill('f')
      await waitFor('the cells searched', isScoped, 5_000, 30)
      await where.locator('[data-test="find-close"]').first().click()
      await where.evaluate((args) => window.__cells.caret(...args), [block, 'fb', 1])
      await page.waitForTimeout(60)
      await where.keyboard.press(KEYS.down)
      await page.waitForTimeout(60)
      await where.keyboard.press('Control+f')
      await where.locator('[data-test="find-input"]').first().waitFor({ timeout: 5_000 })
    }
    await waitFor('the cells searched, no match selected', isScoped, 5_000, 30)
    let count = 0
    for (const key of ['Control+b', 'Control+e']) for (const isRefused of [true, false]) {
      count++
      const before = await inFile(), what = { key, isRefused }
      if (isRefused) await page.evaluate(() => { window.__fdvEditGate = async () => { window.__fdvEditGate = undefined; throw Object.assign(new Error('refused by the test'), { refused: true }) } })
      await where.evaluate(() => [...document.querySelectorAll('td')].find((one) => one.textContent === 'fb' && one.isContentEditable && one.getClientRects().length > 0).closest('[contenteditable="true"]').focus({ preventScroll: true }))
      await page.waitForTimeout(60)
      await where.keyboard.press(key)
      await page.waitForTimeout(700)      // (searched again after a moment)
      if (((await inFile()) !== before) === isRefused) wrong.push({ ...what, why: isRefused ? 'made, though refused' : 'not made' })
      if (!(await isScoped())) wrong.push({ ...what, wanted: cells, got: [await drawn(), await counted()] })
      await page.evaluate(() => { window.__fdvEditGate = undefined })
      if (isRefused) continue
      await where.evaluate(() => window.__fastDocViewTest.editAsAnotherView({ action: 'undo' }))
      await waitFor(`${key}: taken back`, async () => (await inFile()) === before, 10_000, 30)
      await page.waitForTimeout(700)
      if (!(await isScoped())) wrong.push({ ...what, when: 'taken back', wanted: cells, got: [await drawn(), await counted()] })
    }
    await where.locator('[data-test="find-close"]').first().click()
    finish(wrong, count)
  }

  /**
   * Find in selected cells while another window changes the table, every cell the same text, so that nothing but what is told of the change says which cell is which. The selected cells are made bold first: a Q that is not bold
   * stands in a cell that was not selected. `matches`: how many the box counts after the edits, where that is certain (0: which cells they were is not known any more, and nothing is found or replaced until the user selects anew).
   */
  async function runFindOverEdits(where) {
    const wrong = [], blockText = () => where.evaluate(() => [1, 2, 4, 6].map((block) => document.querySelector(`[data-index="${block}"] [data-fast-doc-view-text-root]`)?.textContent ?? '-').join(' / '))
    const letters = () => where.evaluate(() => {
      const found = { inside: 0, outside: 0, left: 0 }, walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement
        if (!parent.closest('[data-fast-doc-view-text-root]')) continue
        const isBold = Number(getComputedStyle(parent).fontWeight) > 500
        for (const letter of node.data) if (letter === 'Q') found[isBold ? 'inside' : 'outside']++; else if (letter === 'f' && isBold) found.left++
      }
      return found
    })
    const other = (edit) => where.evaluate((edit) => window.__fastDocViewTest.editAsAnotherView(edit), edit)
    const table = (block, command, offset, endOffset = offset) => ({ action: 'table', block, offset, endOffset, command }), UNDO = { action: 'undo' }
    const pasted = (block, offset, rows, columns) => ({ action: 'pasteTable', block, offset, endBlock: block, endOffset: offset, table: { rows: Array.from({ length: rows }, () => ({ cells: Array.from({ length: columns }, () => ({ content: [{ paragraph: { runs: [{ text: 'f' }] } }] })) })) } })
    const split = (offset, endOffset, rows, columns) => ({ action: 'splitCell', block: 1, offset, endOffset, rows, columns })
    // [what, block, its cell (td) the selection begins in, keys, the edits, matches after them (null: any, none outside), an expression?]
    const cases = [
      ['the table deleted and taken back', 4, 4, ['down', 'right'], [table(4, 'deleteTable', 0), UNDO], 0],
      ['the table deleted and taken back, any letter\'s place', 4, 4, ['down', 'right'], [table(4, 'deleteTable', 0), UNDO], 0, '^'],
      ['a column of them deleted, any place', 1, 1, ['down'], [table(1, 'deleteColumns', 2)], 0, '^'],
      ['the table deleted, any place', 1, 1, ['down'], [table(1, 'deleteTable', 0)], 0, '^'],
      ['cells split over two rows', 1, 2, ['down'], [split(0, 3, 2, 1)], 0],
      ['cells split over two rows, taken back', 1, 2, ['down'], [split(0, 3, 2, 1), UNDO], 0],
      ['a cell split in columns', 1, 2, ['down'], [split(0, 0, 1, 3)], null],
      ['a cell split in rows', 1, 2, ['down'], [split(0, 0, 3, 1)], null],
      ['the table before it deleted', 2, 1, ['down'], [table(1, 'deleteTable', 0)], null],
      ['a column put in left of them', 1, 1, ['down'], [table(1, 'insertColumnsBefore', 0)], 2],
      ['one cell as a cell, a column put in before it', 1, 1, ['right', 'left'], [table(1, 'insertColumnsBefore', 0)], 1],
      ['cells merged before them', 1, 7, ['right'], [table(1, 'mergeCells', 0, 3)], null],
      ['cells pasted into an empty cell before it and into a new row', 6, 5, ['left', 'right'], [pasted(6, 8, 2, 1)], 0],
      ['cells pasted into an empty cell before it and into a new row, taken back', 6, 5, ['left', 'right'], [pasted(6, 8, 2, 1), UNDO], null],
      ['a cell pasted into an empty one before it', 6, 5, ['left', 'right'], [pasted(6, 8, 1, 1)], 1],
      ['a table put in a cell before them', 1, 4, ['right'], [{ action: 'insertTable', block: 1, offset: 0, rows: 2, columns: 2 }], null],
      ['a row deleted, a text, a column and a row', 4, 4, ['right', 'right'], [table(4, 'deleteRows', 17), { action: 'text', block: 4, offset: 4, length: 0, text: 'xf' }, table(4, 'insertColumnsBefore', 2), table(4, 'insertRowsAbove', 16)], null],
    ]
    const blocks = (await state()).blockCount
    for (const [what, block, cell, keys, edits, matches, expression] of cases) {
      const before = await blockText()
      let steps = 0
      const chosen = () => where.evaluate(() => document.querySelectorAll('.fdv-selected-cell').length)
      await where.bringToFront()
      await where.evaluate(([block, cell]) => {
        const td = document.querySelectorAll(`[data-index="${block}"] td`)[cell], node = document.createTreeWalker(td, NodeFilter.SHOW_TEXT).nextNode()
        td.closest('[contenteditable="true"]').focus({ preventScroll: true })
        getSelection().collapse(node, node.length)
      }, [block, cell])
      await page.waitForTimeout(80)
      for (const key of keys) for (let i = 0, was = await chosen(); i < 5 && (await chosen()) === was; i++) { await where.keyboard.press(KEYS[key]); await page.waitForTimeout(60) }
      const selected = await chosen()
      await where.keyboard.press('Control+b')
      await waitFor(`${what}: bold`, async () => (await letters()).left > 0, 5_000, 30)
      await where.keyboard.press('Control+h')
      await where.locator('[data-test="find-input"]').first().waitFor({ timeout: 5_000 })
      if (expression) await where.locator('[data-test="find-regex"]').first().click()
      await where.locator('[data-test="find-input"]').first().fill(expression ?? 'f')
      await where.locator('[data-test="replace-input"]').first().fill('Q')
      await page.waitForTimeout(400)
      const counted = await where.locator('[data-test="find-count"]').first().textContent()
      for (const edit of edits) { await other(edit); steps += edit === UNDO ? -1 : 1; await page.waitForTimeout(400) }
      const after = await blockText(), now = await where.locator('[data-test="find-count"]').first().textContent()
      const button = where.locator('[data-test="replace-all"]').first()
      if (await button.isEnabled()) await button.click()
      await page.waitForTimeout(500)
      const found = await letters(), text = await blockText()
      if (found.outside > 0 || selected === 0 || (matches === 0 && text !== after) || (matches > 0 && found.inside !== matches)) wrong.push({ what, selected, counted, now, found, after, text })
      // (the expression off again: the box keeps it)
      if (expression) await where.locator('[data-test="find-regex"]').first().click()
      await where.locator('[data-test="find-close"]').first().click()
      if (text !== after) steps++
      for (let i = 0; i < steps + 1; i++) { await other(UNDO); await page.waitForTimeout(150) }
      const isBack = async () => (await blockText()) === before && (await letters()).left === 0 && (await state()).blockCount === blocks
      await waitFor(`${what}: taken back`, isBack, 5_000, 50).catch(() => {})
      if (!(await isBack())) { wrong.push({ what, why: 'not taken back', before, got: await blockText() }); break }
    }
    finish(wrong, cases.length)
  }

  await check('cell selection: the document open for editing', async () => { await open(file, 'abcd'); await page.evaluate(installTools) })
  await check('cell selection: the keys take the cells LibreOffice takes', () => runKeys(page))
  await check('cell selection: the mouse', () => runDrags(page))
  await check('cell selection: what is selected, dragged to another place', () => runMoves(page))
  await check('cell selection: drags that would lose something', () => runMovesWithoutLoss())
  await check('cell selection: edits and formats over cells, taken back and made again', () => runEdits(page))
  await check('cell selection: find and Replace All in the cells', () => runFind(page))
  await check('cell selection: find in the cells, over formats made on them', () => runFindOverFormats(page))
  await check('cell selection: cells copied and pasted, and tables of other programs', async () => { await page.context().grantPermissions(['clipboard-read', 'clipboard-write']); await runPastes(page) })
  await check('cell selection: a selection of cells kept: under formats, and where a cut or a paste is refused', () => runKept(page))
  await check('cell selection: a table pasted into the text', () => runTablePastes(page))
  await check('cell selection: a table too big to draw goes in as text, tables 40 deep with all their text', async () => {
    const before = (await state()).blockCount
    const paste = async (html, place = [0, 'before', 2], keys = []) => {
      const first = await show(page, SQUARE)
      await page.evaluate((args) => window.__cells.caret(...args), [first + place[0], place[1], place[2]])
      await page.waitForTimeout(100)
      for (const key of keys) { await page.keyboard.press(KEYS[key]); await page.waitForTimeout(40) }
      await page.evaluate((html) => { const data = new DataTransfer(); data.setData('text/html', html); data.setData('text/plain', 'w'); document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })) }, html)
    }
    const undone = async () => { await page.keyboard.press('Control+z'); await waitFor('taken back', async () => (await state()).blockCount === before, 20_000, 50) }
    await paste(`<table>${'<tr><td>a</td><td>b</td><td>c</td><td>d</td><td>e</td></tr>'.repeat(20_001)}</table>`)
    await waitFor('its text', async () => (await state()).blockCount === before + 20_000, 60_000, 50)
    await waitFor('the message', () => page.evaluate((words) => document.body.innerText.includes(words), TOASTS['too big']), 5_000, 30)
    await undone()
    // over several cells, each of which would take all of it: nothing, and it is told
    const cells = async () => { const first = await show(page, SQUARE); return page.evaluate((block) => window.__cells.table(block).text, first + 1) }, held = await cells()
    await paste(`<table>${'<tr><td>a</td></tr>'.repeat(100_001)}</table>`, [1, 'abcd', 1], ['down', 'right'])
    await waitFor('the message, over cells', () => page.evaluate((words) => document.body.innerText.includes(words), TOASTS['over cells']), 60_000, 30)
    if (await cells() !== held || (await state()).blockCount !== before) throw new Error(`over cells: ${(await cells()).slice(0, 300)}`)
    const deep = (depth) => depth ? `<table><tr><td>t${depth}.${deep(depth - 1)}</td><td>u${depth}.</td></tr></table>` : ''
    await paste(deep(40))
    const got = await waitFor('the tables', () => page.evaluate(() => {
      const root = [...document.querySelectorAll('[data-fast-doc-view-text-root]')].find((one) => one.textContent.includes('t40.'))
      return root && { tables: root.querySelectorAll('table').length, missing: Array.from({ length: 40 }, (_, i) => [`t${i + 1}.`, `u${i + 1}.`]).flat().filter((text) => !root.textContent.includes(text)) }
    }), 20_000, 50)
    if (got.tables !== 32 || got.missing.length) throw new Error(JSON.stringify(got))
    await undone()
  })
  await check('cell selection: a press while an undo is on its way', () => runPressesOverUndo(page))
  await check('cell selection: keys one on the other, with no wait', async () => {
    const wrong = [], first = await show(page, SQUARE)
    for (const [text, keys, wanted] of [['abcd', ['down', 'down', 'right', 'right', 'left'], 'r0c0 r0c1 r1c0 r1c1 r2c0 r2c1'], ['cdef', ['up', 'up', 'left', 'down'], 'r1c0 r1c1 r2c0 r2c1']]) {
      await page.evaluate(([block, one]) => window.__cells.caret(block, one, 1), [first + 1, text])
      await page.waitForTimeout(40)
      const session = await page.context().newCDPSession(page), CODES = { left: 37, up: 38, right: 39, down: 40 }
      await Promise.all(keys.map((key) => session.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: KEYS[key].slice(6), code: KEYS[key].slice(6), windowsVirtualKeyCode: CODES[key], modifiers: 8 })))
      await session.detach()
      await takenIs(page, SQUARE, wanted, { from: text, keys: keys.join(' ') }, wrong)
    }
    finish(wrong, 2)
  })
  await check('cell selection: a table the browser made wider than its grid: the cell the eye sees below', async () => {
    const wrong = []
    for (const [text, key] of [['fa', 'down'], ['fb', 'down'], ['fc', 'down'], ['fi', 'up'], ['fg', 'up']]) {
      const first = await show(page, FITTED), boxes = await page.evaluate((block) => window.__cells.boxes(block), first + 1)
      const own = boxes.find((one) => one.text === text), middle = (own.left + own.right) / 2, rows = [...new Set(boxes.map((one) => one.top))].sort((a, b) => a - b)
      const beside = rows[rows.indexOf(own.top) + (key === 'down' ? 1 : -1)], seen = boxes.find((one) => one.top === beside && middle >= one.left && middle < one.right)
      await page.evaluate(([block, one]) => window.__cells.caret(block, one, 1), [first + 1, text])
      await page.keyboard.press(KEYS[key])
      await page.waitForTimeout(60)
      const got = await page.evaluate(() => getSelection().focusNode.parentElement.closest('td').textContent)
      if (got !== seen?.text) wrong.push({ from: text, key, wanted: seen?.text, got })
    }
    finish(wrong, 5)
  })
  await check('cell selection: the Pages view, the keys', async () => { await view(true); await runKeys(page) })
  await check('cell selection: the Pages view, edits and formats over cells', async () => { await view(true); await runEdits(page) })
  await check('cell selection: the Pages view, a selection of cells kept', async () => { await view(true); await runKept(page) })
  await check('cell selection: the Pages view, find and Replace All in the cells', async () => { await view(true); await runFind(page) })
  await check('cell selection: the Pages view, find in the cells, over formats made on them', async () => { await view(true); await runFindOverFormats(page) })
  await check('cell selection: the Pages view, cells copied and pasted', async () => { await view(true); await runPastes(page) })
  await check('cell selection: the Pages view, a table pasted into the text', async () => { await view(true); await runTablePastes(page) })
  await check('cell selection: the Pages view, a press while an undo is on its way', async () => { await view(true); await runPressesOverUndo(page) })
  await check('cell selection: a cell over two pages is one step', async () => {
    await view(true)
    const wrong = [], first = blockOf(OVER)
    for (const [text, keys, wanted] of [['oa', ['down'], 'r0c0 r1c0'], ['oa', ['down', 'down'], 'r0c0 r1c0 r2c0'], ['oe', ['up'], 'r1c0 r2c0'], ['oe', ['up', 'up'], 'r0c0 r1c0 r2c0'], ['ob', ['down', 'down'], 'r0c1 r1c1 r2c1']]) {
      await show(page, OVER)
      await page.evaluate(([block, one]) => window.__cells.caret(block, one, 1), [first + 1, text])
      await page.waitForTimeout(150)
      for (const key of keys) { await page.keyboard.press(KEYS[key]); await page.waitForTimeout(150) }
      await takenIs(page, OVER, wanted, { from: text, keys: keys.join(' ') }, wrong)
    }
    // a drag from the tall cell, on the one page, over the page's edge to the row under it on the next (in a window that shows both, wherever the page ends in it)
    const size = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))      // (none in the app on Windows: the window has its own size)
    await page.setViewportSize({ width: size.width, height: 1800 })
    await page.waitForTimeout(200)
    await page.evaluate((block) => window.__cells.caret(block, 'after', 1), first + 2)
    await waitFor('the row on the next page', async () => { await page.evaluate((args) => window.__cells.bringTo(...args), [first + 1, 'oe']); return page.evaluate((args) => window.__cells.isShown(...args), [first + 1, 'oe']) }, 10_000, 50)
    await page.evaluate((args) => window.__cells.bringTo(...args), [first + 1, 'oe', true])      // (near the window's edge a drag scrolls)
    await page.waitForTimeout(200)
    const start = await page.evaluate(([block, texts]) => {
      const pageAt = ({ x, y }) => document.elementFromPoint(x, y)?.closest('.paged-page-body'), other = pageAt(window.__cells.middle(block, 'oe'))
      return texts.filter((one) => window.__cells.isShown(block, one)).map((text) => ({ ...window.__cells.letter(block, text, 1), text })).findLast((at) => pageAt(at) && pageAt(at) !== other)
    }, [first + 1, TALL])
    if (!start) throw new Error('the two pages are not on the screen together')
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    for (const [text, wanted] of [['oe', 'r1c0 r2c0'], ['of', 'r1c0 r1c1 r2c0 r2c1'], ['oe', 'r1c0 r2c0']]) {
      const { x, y } = await page.evaluate((args) => window.__cells.middle(...args), [first + 1, text])
      await page.mouse.move(x, y, { steps: 8 })
      await takenIs(page, OVER, wanted, { drag: `from ${start.text} to ${text}` }, wrong)
    }
    await page.mouse.up()
    if (await page.evaluate((args) => window.__cells.partsOf(...args), [first + 1, TALL[0]]) < 2) throw new Error('the tall cell is on one page')
    await page.setViewportSize(size)
    finish(wrong, 8)
  })
  await check('cell selection: the Pages view, the mouse', () => runDrags(page))
  await check('cell selection: the Pages view, what is selected, dragged to another place', () => runMoves(page))
  await check('cell selection: find and Replace All in cells of equal text while another window changes the table', async () => {
    const equal = path.join(root, 'cell-selection-equal.docx')
    writeDocument(equal, paragraphXml('top') + tableXml('f|f|f/f|f|f/f|f|f') + tableXml('f|f|f/f|f|f/f|f|f') + paragraphXml('mid f') + tableXml('f|{f|f/f|f}|f/[v]f|f|f/[^]|f|f') + paragraphXml('end f') + tableXml('f|f|f/f||f') + '<w:p/>')
    await open(equal, 'mid f')
    await page.evaluate(installTools)
    await runFindOverEdits(page)
  })
  await check('cell selection: a step goes over the rows that change, on 20 rows and on 20,000', async () => {
    await open(big, 's0a')
    await page.evaluate(installTools)
    const costs = {}
    for (const [name, block, rows] of [['s', 1, 20], ['t', 3, BIG_ROWS]]) {
      for (const [where, row] of [['start', 2], ['end', rows - 8]]) {
        await page.evaluate(([block, text]) => window.__cells.caret(block, text, 1), [block, `${name}${row}b`])
        await page.waitForTimeout(100)
        const steps = []
        for (const key of ['down', 'down', 'down', 'up', 'right', 'left']) {
          const before = (await state()).editorCellRowsDrawn
          await page.keyboard.press(KEYS[key])
          await page.waitForTimeout(rows > 1000 ? 700 : 60)
          steps.push(`${key} ${(await state()).editorCellRowsDrawn - before}`)
        }
        // and by the mouse, a cell a step
        const at = (row) => page.evaluate((args) => window.__cells.middle(...args), [block, `${name}${row}b`])
        await page.evaluate(([block, text]) => window.__cells.caret(block, text, 1), [block, `${name}${row}a`])      // (a press on what is selected would drag it away)
        await page.waitForTimeout(100)
        const from = await at(row)
        await page.mouse.move(from.x, from.y)
        await page.mouse.down()
        for (const to of [row + 1, row + 2, row + 3, row + 2]) {
          const before = (await state()).editorCellRowsDrawn, { x, y } = await at(to)
          await page.mouse.move(x, y)
          await page.waitForTimeout(rows > 1000 ? 700 : 60)
          steps.push(`dragged to ${to - row} ${(await state()).editorCellRowsDrawn - before}`)
        }
        await page.mouse.up()
        await page.waitForTimeout(rows > 1000 ? 700 : 60)
        costs[`${rows} rows, ${where}`] = steps.join(', ')
        const count = await page.evaluate(() => document.querySelectorAll('.fdv-selected-cell').length)
        if (count !== 3) throw new Error(`${name}: ${count} cells selected, not 3`)
      }
    }
    log(`ROWS GONE OVER ${JSON.stringify(costs)}`)
    if (new Set(Object.values(costs)).size !== 1) throw new Error(`the rows gone over grow with the table: ${JSON.stringify(costs)}`)
  })
  let isTwoOpen = false
  const openTwo = async () => {
    if (isTwoOpen) return
    writeDocument(twoFile, Object.values(TWO).map((table) => paragraphXml('before') + tableXml(table) + paragraphXml('after')).join('') + '<w:p/>')
    await open(twoFile, 'ta1')
    await page.evaluate(installTools)
    isTwoOpen = true
  }
  await check('cell selection: presses, from one table into another and on a selected cell', async () => {
    await openTwo()
    await runPresses(page)
    await view(true)
    await runPresses(page)
    await view(false)
  })
  await check('cell selection: edits over cells while a second window types in the table', async () => {
    await openTwo()
    const first = await page.evaluate((p) => {
      const { tabStore } = window.__khTest, title = p.split(/[\\/]/).pop(), first = tabStore.activeTabId
      window.__firstHook = window.__fastDocViewTest
      tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p, windowKey: '' })
      return first
    }, twoFile)
    await waitFor('the second view', () => page.evaluate(() => !!window.__fastDocViewTest && window.__fastDocViewTest !== window.__firstHook), 60_000)
    const second = await page.evaluate(() => { const { tabStore } = window.__khTest, { id } = tabStore.tabs.at(-1); window.__firstHook = window.__fastDocViewTest; tabStore.moveTabToWindow(id, null); return id })
    await waitFor('its window', () => page.evaluate(() => window.__fastDocViewTest !== window.__firstHook && window.__khTest.allHostWindows().some((one) => one !== window && one.document.querySelector('[data-fast-doc-view-text-root]'))), 60_000)
    await waitFor('its index', async () => (await state())?.isIndexComplete === true, 60_000)
    await view(false)
    await page.evaluate((id) => { window.__firstHook = window.__fastDocViewTest; window.__khTest.tabStore.activeTabId = id }, first)
    await waitFor('the first view again', () => page.evaluate(() => window.__fastDocViewTest !== window.__firstHook && !!document.querySelector('[data-fast-doc-view-text-root]')), 60_000)
    await waitFor('its text to edit', async () => { const now = await state(); return now?.isIndexComplete === true && now.editorIdle === true }, 60_000)
    await view(false)
    await inWindowOfApp({ connectAgain, waitFor }, 'the second window', () => !!document.querySelector('[data-fast-doc-view-text-root]'), async (other) => {
      await other.addLocatorHandler(other.locator('.service-banner'), () => other.locator('.service-banner .service-banner-close').click())
      await waitFor('its text', () => other.evaluate(() => document.body.textContent.includes('ta1') && document.body.textContent.includes('ng1')), 60_000)
      await other.evaluate(installTools)
      await runTwoWindows(page, other)
    })
    await page.evaluate(([second, name]) => { const { tabStore } = window.__khTest; tabStore.closeTab(second); tabStore.activeTabId = tabStore.tabs.find((one) => one.title === name).id }, [second, path.basename(file)])
    await waitFor('one window again', () => page.evaluate(() => window.__khTest.allHostWindows().length === 1), 30_000)
  })
  await check('cell selection: a table without lines, clicks and letters in its empty cells', async () => {
    const wrong = [], own = path.join(root, 'cell-selection-empty.docx'), CELLS = [[0, 1], [1, 0], [1, 1], [1, 2], [2, 2]]
    writeDocument(own, paragraphXml('before') + tableXml('va||vc/||/vg|vh|') + paragraphXml('after'))
    await open(own, 'va')
    const cellBox = (row, column) => page.evaluate(([row, column]) => {
      const root = [...document.querySelectorAll('[data-index="1"] [data-fast-doc-view-text-root], .paged-block[data-block="1"][data-fast-doc-view-text-root]')].find((one) => one.getBoundingClientRect().width > 0)
      const cell = root?.querySelectorAll('tr')[row].children[column], box = cell?.getBoundingClientRect()
      return box && { left: box.left, top: box.top, width: box.width, height: box.height, text: cell.textContent, line: getComputedStyle(cell).borderTopWidth }
    }, [row, column])
    const place = () => page.evaluate(() => {
      const node = getSelection().focusNode, cell = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('td')
      return cell ? `${[...cell.closest('table').rows].indexOf(cell.parentElement)},${cell.cellIndex}` : 'in no cell'
    })
    for (const inPages of [false, true]) {
      await view(inPages)
      await waitFor('the table', async () => (await cellBox(0, 0))?.text === 'va', 20_000)
      for (const [row, column] of CELLS) for (const [where, x] of [['its middle', 0.5], ['its left edge', 0.02], ['its right edge', 0.98]]) {
        const box = await cellBox(row, column), what = { inPages, cell: `${row},${column}`, where }
        if (box.line !== '0px' || box.height < 10) wrong.push({ ...what, box })
        await page.mouse.click(box.left + box.width * x, box.top + box.height / 2)
        await page.waitForTimeout(60)
        const at = await place()
        if (at !== what.cell) { wrong.push({ ...what, caret: at }); continue }
        await page.keyboard.type('q')
        let text = ''
        for (let tries = 0; tries < 60 && text !== 'q'; tries++) { text = (await cellBox(row, column)).text; await page.waitForTimeout(25) }
        if (text !== 'q') wrong.push({ ...what, typed: text })
        await page.keyboard.press('Control+z')
        for (let tries = 0; tries < 60 && text !== ''; tries++) { text = (await cellBox(row, column)).text; await page.waitForTimeout(25) }
        if (text !== '') wrong.push({ ...what, afterUndo: text })
      }
      // over three empty cells, by the mouse
      const from = await cellBox(1, 0), to = await cellBox(1, 2)
      await page.mouse.move(from.left + from.width / 2, from.top + from.height / 2)
      await page.mouse.down()
      await page.mouse.move(to.left + to.width / 2, to.top + to.height / 2, { steps: 8 })
      await page.mouse.up()
      await page.waitForTimeout(80)
      let taken = 0
      for (let tries = 0; tries < 40 && taken !== 3; tries++) { taken = await page.evaluate(() => document.querySelectorAll('.fdv-selected-cell').length); await page.waitForTimeout(25) }
      if (taken !== 3) wrong.push({ inPages, drag: 'over three empty cells', taken })
    }
    await view(false)
    finish(wrong, 2 * CELLS.length * 3 + 2)
  })
  await check('cell selection: a window of its own', async () => {
    await page.evaluate((name) => { const { tabStore } = window.__khTest; const tab = tabStore.tabs.find((one) => one.title === name); tabStore.moveTabToWindow(tab.id, null) }, path.basename(file))
    await waitFor('the window', () => page.evaluate(() => window.__khTest.allHostWindows().some((one) => one !== window && one.document.querySelector('[data-fast-doc-view-text-root]'))), 60_000)
    await inWindowOfApp({ connectAgain, waitFor }, 'the notebook\'s window', () => !!document.querySelector('[data-fast-doc-view-text-root]'), async (other) => {
      await other.addLocatorHandler(other.locator('.service-banner'), () => other.locator('.service-banner .service-banner-close').click())
      await waitFor('its index', async () => (await state())?.isIndexComplete === true && (await state()).blockCount > 10, 60_000)
      await view(false)
      await other.evaluate(installTools)
      await other.bringToFront()
      await runKeys(other, cases.filter((_, i) => i % 5 === 0))
      await runDrags(other)
      await runEdits(other)
      await runPastes(other)
      await runTablePastes(other)
      await runPressesOverUndo(other, [0])
    })
  })
}
