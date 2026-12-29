// A selection over a page's edge, in real Chromium: pages built by the real buildFlow, the real useFastDocViewEditor and useFastDocViewCopy, over a
// service made here (stub.js: the app's own toast, i18n and window). Each edit must be one of exactly the text selected, and no copy may hold what a page draws.
//   node e2e-hosted/page-edge/edge.mjs        (the FastDocView and vue-windowed-scroller submodules checked out; PAGED_CHROMIUM: another browser;
//   SAVE_COPIES=<folder>: the copies' HTML, for FastDocView's scripts/word-copied-html-probe.ps1)
import fs from 'node:fs'
import path from 'node:path'
import { serve, load, app } from './vite.mjs'
const { chromium } = await load('playwright-core/index.mjs')
const { server, url } = await serve()
const browser = await chromium.launch(process.env.PAGED_CHROMIUM ? { executablePath: process.env.PAGED_CHROMIUM } : {})
const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'], viewport: { width: 700, height: 900 } }), page = await context.newPage()
page.on('pageerror', (e) => console.log('PAGE ERROR', e.message))
const cdp = await context.newCDPSession(page)
let wrong = 0
const check = (name, isRight, detail = '') => { if (!isRight) wrong++; console.log(isRight ? 'PASS' : 'FAIL', name, isRight ? '' : detail) }
/** Pages of `html` blocks; `mode` 'edit': the editor over a fake service, 'read': the read-only copy. */
async function setUp(html, pages, mode) {
  await page.goto(`${url}/page.html`)
  await page.evaluate(async ([html, pages, mode, app]) => {
    const at = (file) => import(/* @vite-ignore */ `/@fs/${app.replace(/^\//, '')}/${file}`), F = 'vue-frontend/src/features/'
    const flow = await at('FastDocView/paged-view/src/pagedFlow.ts'), dom = await at(F + 'notebooks/notebookDomText.ts'), parts = await at(F + 'fast-doc-view/fastDocViewEditableParts.ts')
    const { ref, effectScope } = await at('vue-frontend/node_modules/vue/dist/vue.runtime.esm-browser.js')
    const view = document.getElementById('v')
    view.innerHTML = `<style>${flow.PAGED_FLOW_CSS}</style><div id=host style="outline:none"></div>`
    const host = document.getElementById('host')
    if (mode === 'edit') host.contentEditable = 'true'
    for (const one of pages) {
      const sheet = document.createElement('div'), body = document.createElement('div'), foot = document.createElement('div')
      sheet.className = 'paged-page'; body.className = 'paged-page-body'; body.style.height = `${one.h}px`; foot.textContent = 'FOOT'; if (mode === 'edit') foot.contentEditable = 'false'
      sheet.append(body, foot); host.append(sheet)
      flow.buildFlow(body, one.items.map((index) => ({ index, html: html[index] })), [{ firstBlockIndex: 0, columnCount: 1 }], one.start, one.items[0] > 0 ? html[one.items[0] - 1] : undefined)
      for (const block of body.querySelectorAll('.paged-block')) { block.setAttribute('data-fast-doc-view-text-root', ''); parts.lockDrawnPartsIfEditable(block, parts.FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR) }
    }
    const texts = window.texts = html.map((one) => { const div = document.createElement('div'); div.innerHTML = one; return dom.domText(div) })
    const copies = (block) => [...host.querySelectorAll(`.paged-block[data-block="${block}"]`)]
    const edits = window.edits = []
    window.select = (from, to) => {
      const place = ([sheet, block, offset]) => { const at = dom.domPosition(host.querySelectorAll('.paged-page')[sheet].querySelector(`[data-block="${block}"]`), offset); return [at.node, at.offset] }
      host.focus(); getSelection().setBaseAndExtent(...place(from), ...place(to ?? from))
    }
    window.where = () => { const s = getSelection(), root = s.focusNode.parentElement.closest('.paged-block') ?? s.focusNode.closest?.('.paged-block'); return [Number(root.dataset.block), dom.domOffset(root, s.focusNode, s.focusOffset)] }
    // (both ways, as FastDocViewPage.vue)
    const { useFastDocViewCopy } = await at(F + 'fast-doc-view/useFastDocViewCopy.ts')
    effectScope().run(() => useFastDocViewCopy({ viewport: () => view, isSelectAll: ref(false), blockCount: () => html.length, isRightToLeft: () => false, readBlocks: async (first, count) => html.slice(first, first + count) }))
    if (mode === 'read') return
    const { useFastDocViewEditor } = await at(F + 'fast-doc-view/useFastDocViewEditor.ts')
    const edit = async (one) => {
      edits.push(JSON.parse(JSON.stringify(one)))
      if (one.action === 'text') { texts[one.block] = texts[one.block].slice(0, one.offset) + one.text + texts[one.block].slice(one.offset + one.length); for (const copy of copies(one.block)) copy.querySelector('p').textContent = texts[one.block] }
      return { blockCount: html.length, caretBlock: 0, hasEdits: true, canUndo: true, canRedo: false, recovered: false, droppedEdits: false, unformattedRuns: 0, skippedTables: 0 }
    }
    const nothing = () => {}
    const session = { filePath: 'x.docx', edit, drawLocally: nothing, paragraphText: async (block) => texts[block], knownText: (block) => texts[block], save: nothing, reloadAll: async () => {}, selectionCopy: async (block, offset, endBlock, endOffset) => { const text = texts.slice(block, endBlock + 1).map((text, i) => text.slice(i === 0 ? offset : 0, block + i === endBlock ? endOffset : undefined)).join('\n'); return { text, html: `<p>${text}</p>` } }, noteText: nothing, settled: async () => {}, recoverCopy: nothing, attachEditor: nothing }
    const fastDocument = { blockAt: (block) => block < html.length ? { kind: 'paragraph', html: html[block] } : undefined, isBlockFresh: () => true, blockCount: ref(html.length), drawLocally: nothing, redrawFromFile: nothing, refetchBlocks: nothing, refetchRange: nothing, onSpliced: () => nothing, onWholeChange: () => nothing, readBlocks: nothing, origin: {}, summary: ref(null) }
    const shows = (copy, offset) => { const at = dom.domPosition(copy, offset); if (!at) return false; const range = document.createRange(); range.setStart(at.node, at.offset); const box = range.getClientRects()[0], area = copy.closest('.paged-page-body').getBoundingClientRect(); return !!box && box.left >= area.left - 2 && box.left <= area.right + 2 && box.top >= area.top - 2 && box.bottom <= area.bottom + 2 }
    effectScope().run(() => useFastDocViewEditor({ session, fastDocument, host: ref(host), blockElement: (block) => copies(block).find((copy) => copy.contains(getSelection().anchorNode)) ?? copies(block)[0] ?? null, copyShowing: (block, offset) => copies(block).find((copy) => shows(copy, offset)) ?? copies(block)[0] ?? null, revealIndex: nothing, scrollToIndex: nothing }))
  }, [html, pages, mode, app])
}
const feet = () => page.evaluate(() => (document.getElementById('host').textContent.match(/FOOT/g) ?? []).length)
const WORDS = Array.from({ length: 60 }, (_, i) => `w${i}`).join(' '), from = WORDS.indexOf('w20'), to = WORDS.indexOf('w40')
const two = [{ h: 60, items: [0], start: { block: 0, offset: 0, y0: 0 } }, { h: 60, items: [0], start: { block: 0, offset: 0, y0: 60 } }]

// (the keys, the cut, the IME and Left / Right below were right before the copy was taken from the drawing too: they guard what is, the copies and drags what changed)
// edits of a selection over the edge: one edit of exactly the text selected, the pages' feet still there
const press = (key) => () => page.keyboard.press(key), ime = (text) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
const acts = { 'a letter': [press('Q'), 'Q'], Space: [press('Space'), ' '], 'Shift+Enter': [press('Shift+Enter'), '\n'], Tab: [press('Tab'), '\t'], Backspace: [press('Backspace'), ''], 'Ctrl+Backspace': [press('Control+Backspace'), ''], cut: [press('Control+x'), ''],
  'an IME': [async () => { await ime('x'); await ime('xy'); await cdp.send('Input.insertText', { text: 'xy' }) }, 'xy'], 'an IME given up': [async () => { await ime('x'); await ime('') }, ''] }
for (const [name, [act, text]] of Object.entries(acts)) for (const back of [false, true]) {
  await setUp([`<p>${WORDS}</p>`], two, 'edit')
  await page.evaluate(([a, b, back]) => (back ? window.select([1, 0, b], [0, 0, a]) : window.select([0, 0, a], [1, 0, b])), [from, to, back])
  await act(); await page.waitForTimeout(400)
  const edits = (await page.evaluate(() => window.edits)).filter((one) => one.action)
  check(`${name}${back ? ', selected backwards' : ''}`, edits.length === 1 && edits[0].offset === from && edits[0].length === to - from && edits[0].text === text && await feet() === 2, JSON.stringify(edits))
}
// dragged elsewhere: what is put in is what was taken out, put in first; with Ctrl nothing is taken out
const drag = async (grabbed, point) => {
  await page.mouse.move(...grabbed); await page.mouse.down(); await page.mouse.move(grabbed[0] - 20, grabbed[1] - 5, { steps: 4 }); await page.mouse.move(...point, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(1500)
}
const points = () => page.evaluate(() => {
  const box = getSelection().getRangeAt(0).getClientRects()[0], [first, second] = [...document.querySelectorAll('.paged-page-body')].map((body) => body.getBoundingClientRect())
  return { grabbed: [box.left + 5, box.top + 5], before: [first.left + 30, first.top + 8], after: [second.left + 100, second.bottom - 8] }
})
const moved = WORDS.slice(from, to)
// over a page's edge no drag begins while editing: Chromium's own would take the footer and the hidden lines along; nor does it leave anything for a later drop
await setUp([`<p>${WORDS}</p>`], two, 'edit')
await page.evaluate(([a, b]) => { document.body.insertAdjacentHTML('beforeend', '<input id=field style="position:fixed;top:600px;left:20px;width:400px;height:30px">'); window.addEventListener('dragstart', (event) => { window.began = !event.defaultPrevented }); window.select([0, 0, a], [1, 0, b]) }, [from, to])
/** Whether the drag just made began (null: the mouse did not take hold of the text). */
const began = () => page.evaluate(() => { const one = window.began ?? null; window.began = null; return one })
for (const [name, point] of [['up', (await points()).before], ['to a text field', [60, 612]]]) {
  await page.evaluate(([a, b]) => window.select([0, 0, a], [1, 0, b]), [from, to])
  await drag((await points()).grabbed, point)
  const [edits, field] = await page.evaluate(() => [window.edits.filter((one) => one.action), document.getElementById('field').value])
  check(`dragged ${name} while editing: nothing`, await began() === false && edits.length === 0 && field === '' && await feet() === 2, JSON.stringify([edits, field]).slice(0, 400))
}
// the same with nodes another document made, as in a window of its own
await page.evaluate(([a, b]) => {
  const other = document.body.appendChild(document.createElement('iframe')).contentDocument
  for (const block of document.querySelectorAll('.paged-page .paged-block')) { const made = other.createElement('div'); made.innerHTML = block.innerHTML; block.replaceChildren(...made.childNodes) }
  window.select([0, 0, a], [1, 0, b])
}, [from, to])
await drag((await points()).grabbed, [60, 612])
{ const field = await page.evaluate(() => document.getElementById('field').value); check("dragged while editing, another window's nodes: nothing", await began() === false && field === '', field.slice(0, 200)) }
// inside one row the browser's own drag goes on
await page.evaluate(() => window.select([0, 0, 0], [0, 0, 8]))
{ const at = await points(); await drag(at.grabbed, [60, 612]) }
check('dragged inside one row: begins', await began() === true && await feet() === 2)
// a drag that would lose something does not begin: a picture dragged while text beside it is selected (Chromium deletes that text), and text
// with a picture or a note's mark in it (the browser moves text only)
const PICTURE = '<img width=40 height=16 src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==">', NOTE = '<sup class="note-reference" data-note-kind="footnote">1</sup>'
for (const [name, html, a, b, picture, begins] of [
  ['a picture beside the selected text', `<p>first words ${PICTURE} last</p>`, 0, 5, true, false], ['a picture, nothing selected', `<p>first words ${PICTURE} last</p>`, 0, 0, true, true],
  ['text with a picture in it', `<p>first ${PICTURE} words last</p>`, 0, 12, false, false], ["text with a note's mark in it", `<p>first${NOTE} words last</p>`, 0, 12, false, false], ['text alone', `<p>first words${NOTE} last</p>`, 0, 5, false, true],
]) {
  await setUp([html], [{ h: 200, items: [0], start: { block: 0, offset: 0, y0: 0 } }], 'edit')
  const at = await page.evaluate(([a, b, picture]) => {
    window.began = null; window.addEventListener('dragstart', (event) => { window.began = !event.defaultPrevented; event.preventDefault() })
    window.select([0, 0, a], [0, 0, b])
    const box = picture ? document.querySelector('img').getBoundingClientRect() : getSelection().getRangeAt(0).getClientRects()[0]
    return [box.left + 5, box.top + 5]
  }, [a, b, picture])
  await drag(at, [300, 180])
  const isBegun = await began()
  check(`dragged: ${name}: ${begins ? 'begins' : 'does not begin'}`, isBegun === begins, String(isBegun))
}
// dragged out of the read-only view: the data of a copy
await setUp([`<p>${WORDS}</p>`], two, 'read')
await page.evaluate(([a, b]) => { document.addEventListener('dragstart', (event) => { window.data = ['text/plain', 'text/html'].map((type) => event.dataTransfer.getData(type)) }); window.select([0, 0, a], [1, 0, b]) }, [from, to])
const out = await points()
await drag(out.grabbed, out.before)
const data = await page.evaluate(() => window.data)
check('dragged out of the read-only view', data?.[0] === moved && data[1].includes(moved.trim()) && !/FOOT|paged-/.test(data[1]), JSON.stringify(data)?.slice(0, 300))

// Left / Right over hidden breaks: [block, offset] after each press
const B = '<span class="page-break" data-break-waits=""></span>', R = 'ArrowRight', L = 'ArrowLeft'
for (const [name, html, start, keys, want] of [
  ['three breaks', [`<p>ab${B}${B}${B}cd</p>`], [0, 0, 1], [R, R, R, L, L, L], [[0, 2], [0, 5], [0, 6], [0, 5], [0, 2], [0, 1]]],
  ['two at the start', ['<p>gh</p>', `<p>${B}${B}cd</p>`, '<p>ij</p>'], [0, 0, 1], [R, R, R, L, L, L], [[0, 2], [1, 0], [1, 2], [1, 0], [0, 2], [0, 1]]],
  ['two at the end', [`<p>ab${B}${B}</p>`, '<p>cd</p>'], [0, 0, 1], [R, R, R, L, L], [[0, 2], [0, 4], [1, 0], [0, 4], [0, 2]]],
  ['right to left', [`<p dir=rtl>אב${B}${B}גד</p>`], [0, 0, 1], [L, L, L, R, R], [[0, 2], [0, 4], [0, 5], [0, 4], [0, 2]]],
]) {
  await setUp(html, [{ h: 200, items: html.map((_, i) => i), start: { block: 0, offset: 0, y0: 0 } }], 'edit')
  await page.evaluate((at) => window.select(at), start)
  const got = []
  for (const key of keys) { await page.keyboard.press(key); await page.waitForTimeout(120); got.push(await page.evaluate(() => window.where())) }
  check(`Left / Right, ${name}`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got))
}

// the read-only copy
const copied = async (name, html, pages, a, b) => {
  await setUp(html, pages, 'read')
  await page.evaluate(([a, b]) => window.select(a, b), [a, b])
  await page.keyboard.press('Control+c'); await page.waitForTimeout(400)
  const on = await page.evaluate(async () => { const item = (await navigator.clipboard.read())[0]; return { text: await (await item.getType('text/plain')).text(), html: await (await item.getType('text/html')).text() } })
  if (process.env.SAVE_COPIES) fs.writeFileSync(path.join(process.env.SAVE_COPIES, `${name}.html`), on.html)
  return on
}
const pageParts = (html) => /paged-|FOOT|\u200b|margin-top:\s*-/.test(html)
const bold = `<p style="text-align:center"><b><span style="color:red">${WORDS}</span></b></p>`
let got = await copied('one-run', [bold], two, [0, 0, from], [1, 0, to])
check('copy in one run: the text', got.text === WORDS.slice(from, to), got.text)
check('copy in one run: its look', /red/.test(got.html) && /<(b|strong)|font-weight/.test(got.html), got.html.slice(0, 200))
const table = `<table><tbody><tr data-header-row=""><td><p>HEAD</p></td></tr>${Array.from({ length: 8 }, (_, i) => `<tr><td><p>row${i}</p></td></tr>`).join('')}</tbody></table>`
got = await copied('table', [table], [{ h: 100, items: [0], start: { block: 0, offset: 0, y0: 0 } }, { h: 100, items: [0], start: { block: 0, offset: 0, y0: 90, repeatsHeader: true } }], [0, 0, 5], [1, 0, 35])
check('copy in a table: still a table', /<table/.test(got.html) && !pageParts(got.html), got.html.slice(0, 300))
got = await copied('two-paragraphs', [bold, '<p>next</p>'], [{ h: 60, items: [0], start: { block: 0, offset: 0, y0: 60 } }, { h: 60, items: [0, 1], start: { block: 0, offset: 0, y0: 100 } }], [0, 0, from], [1, 1, 4])
check('copy over two blocks: nothing of the page', !pageParts(got.html), got.html.slice(0, 200))
// blanks, a tab, the paragraph's own underline and shading: as Chromium's own copy writes them
got = await copied('blanks', ['<p style="text-decoration:underline;background-color:rgb(255, 255, 0)">one  two\tthree  four</p>'], [{ h: 200, items: [0], start: { block: 0, offset: 0, y0: 0 } }], [0, 0, 3], [0, 0, 16])
check('copy of blanks: kept', got.text === '  two\tthree  ' && got.html.replace(/<[^>]*>/g, '') === '&nbsp; two\tthree&nbsp; ' && got.html.match(/mso-spacerun:yes/g)?.length === 2 && got.html.includes('mso-tab-count:1') && /white-space:\s*pre-wrap/.test(got.html), JSON.stringify(got))
check('copy of blanks: underlined and shaded', /text-decoration[^;]*underline/.test(got.html) && /background-color:\s*rgb\(255, 255, 0\)/.test(got.html), got.html)
got = await copied('edge-blanks', ['<p>one two\t\tthree four</p>'], [{ h: 200, items: [0], start: { block: 0, offset: 0, y0: 0 } }], [0, 0, 3], [0, 0, 15])
check('copy of single blanks at its ends', got.text === ' two\t\tthree ' && />&nbsp;<\/span>two</.test(got.html) && got.html.endsWith('three </span>'), JSON.stringify(got))
got = await copied('line-blanks', ['<p> one </p>', '<p> two \t three </p>'], [{ h: 200, items: [0, 1], start: { block: 0, offset: 0, y0: 0 } }], [0, 0, 0], [0, 1, 13])
check("copy of single blanks at the paragraphs' ends", got.text === ' one \n two \t three ', JSON.stringify(got))
got = await copied('two-blanks', ['<p>one  two</p>', '<p>three  four\tfive</p>'], [{ h: 200, items: [0, 1], start: { block: 0, offset: 0, y0: 0 } }], [0, 0, 0], [0, 1, 16])
check('copy of two paragraphs with blanks: kept', got.text === 'one  two\nthree  four\tfive' && got.html.match(/<p[^>]*white-space:\s*pre-wrap/g)?.length === 2 && got.html.match(/mso-spacerun:yes/g)?.length === 2, JSON.stringify(got))
got = await copied('cell', [table], [{ h: 300, items: [0], start: { block: 0, offset: 0, y0: 0 } }], [0, 0, 6], [0, 0, 8])
check("copy of a cell's letters: a run", got.text === 'ow' && !/<(table|td|p|div)/.test(got.html), JSON.stringify(got))
got = await copied('list-item', ['<ul><li>item one</li></ul>', '<p>after  it</p>'], [{ h: 200, items: [0, 1], start: { block: 0, offset: 0, y0: 0 } }], [0, 0, 0], [0, 1, 9])
check('copy of a list item: one line end after it, the next paragraph\'s blanks kept', /<p[^>]*white-space:\s*pre-wrap/.test(got.html) && got.text === 'item one\nafter  it', JSON.stringify(got))
got = await copied('one-page', ['<p>ab<span class="page-break"></span></p>', '<p>cd</p>'], [{ h: 200, items: [0, 1], start: { block: 0, offset: 2, y0: 5 } }], [0, 0, 0], [0, 1, 2])
check('copy on one page: nothing of the page', !pageParts(got.html), got.html.slice(0, 200))
await browser.close(); await server.close()
console.log(wrong ? `${wrong} FAILED` : 'ALL PASSED')
process.exitCode = wrong ? 1 : 0
