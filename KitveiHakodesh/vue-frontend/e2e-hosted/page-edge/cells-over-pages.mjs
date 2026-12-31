// Tab / Shift+Tab over a page's edge inside a table, and the caret an undo leaves in a paragraph cut over pages, in real Chromium: the real Pages view (PagedViewHost, its scroller, the paginator), the real
// useFastDocViewPagedEditing and useFastDocViewEditor, over a document made here. The cell selected is always one a page shows, inside the window.
//   node e2e-hosted/page-edge/cells-over-pages.mjs        (as edge.mjs)
import { serve, load, app } from './vite.mjs'
const { chromium } = await load('playwright-core/index.mjs')
const { server, url } = await serve()
const browser = await chromium.launch(process.env.PAGED_CHROMIUM ? { executablePath: process.env.PAGED_CHROMIUM } : {})
let wrong = 0
const check = (name, isRight, detail = '') => { if (!isRight) wrong++; console.log(isRight ? 'PASS' : 'FAIL', name, isRight ? '' : detail) }
const ROWS = 40

/** The Pages view on `before` paragraphs and the table `tableHtml`. */
async function open(before, tableHtml) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 516 } })
  page.on('pageerror', (e) => console.log('PAGE ERROR', e.message))
  if (process.env.SHOW_CONSOLE) page.on('console', (m) => console.log(m.text()))
  await page.goto(`${url}/page.html`)
  await page.evaluate(async ([before, tableHtml, app]) => {
    const at = (file) => import(/* @vite-ignore */ `/@fs/${app.replace(/^\//, '')}/${file}`), F = 'vue-frontend/src/features/'
    const { ref, computed, h, createApp, defineComponent } = await import(/* @vite-ignore */ '/vue.js')      // the one Vue the components import
    const dom = await at(F + 'notebooks/notebookDomText.ts'), { DEFAULT_SECTION } = await at('FastDocView/paged-view/src/index.ts')
    const PagedViewHost = (await at('vue-frontend/src/components/pagedView/PagedViewHost.vue')).default
    const { useFastDocViewPagedEditing } = await at(F + 'fast-doc-view/useFastDocViewPagedEditing.ts'), { useFastDocViewEditor } = await at(F + 'fast-doc-view/useFastDocViewEditor.ts')
    const html = [...Array.from({ length: before }, (_, i) => `<p>${i}</p>`), tableHtml, '<p>after</p>'], table = before
    const texts = html.map((one) => { const div = document.createElement('div'); div.innerHTML = one; return dom.domText(div) })
    const kindOf = (block) => block === table ? 'table' : 'paragraph', nothing = () => {}
    const source = { knownBlockCount: () => html.length, isIndexComplete: () => true, scan: async () => html.length, stylesheet: '', isRightToLeft: false, sections: [{ ...DEFAULT_SECTION }],
      weights: Int32Array.from(html, () => 1), renderBlocks: async (first, count) => html.slice(first, first + count).map((one, i) => ({ index: first + i, html: one })) }
    const session = { filePath: 'x.docx', edit: async (request) => { if (request.action === 'undo') return window.undone; (window.edits ??= []).push(request); return { blockCount: html.length, caretBlock: 0 } }, drawLocally: nothing, paragraphText: async (block) => texts[block], knownText: (block) => texts[block], save: nothing, reloadAll: async () => {},
      selectionCopy: async () => ({ text: '', html: '' }), noteText: nothing, settled: async () => {}, recoverCopy: nothing, attachEditor: nothing }
    const fastDocument = { blockAt: (block) => block < html.length ? { kind: kindOf(block), html: html[block] } : undefined, isBlockFresh: () => true, blockCount: ref(html.length), drawLocally: nothing, redrawFromFile: nothing, refetchBlocks: nothing,
      refetchRange: nothing, onSpliced: () => nothing, onWholeChange: () => nothing, readBlocks: nothing, origin: {}, summary: ref(null) }
    // (wired as FastDocViewPage.vue)
    const App = defineComponent({ setup() {
      const pages = ref(null), host = computed(() => pages.value?.hostElement() ?? null)
      let editor = null
      const paged = useFastDocViewPagedEditing({ host, editor: () => editor, pages: () => pages.value, onBlocksChanged: () => nothing, isFileBehind: () => false, blockHtml: (block) => html[block] })
      editor = useFastDocViewEditor({ session, fastDocument, host, blockElement: paged.blockElement, copyShowing: paged.copyShowing, renumbered: paged.renumbered, isShownAt: paged.isShownAt,
        revealIndex: (block, offset) => { return pages.value?.revealBlock(block, offset && paged.pageOffset(block, offset), offset === undefined ? undefined : (page) => paged.sideOf(page, block, offset)) }, scrollToIndex: (block) => { void pages.value?.jumpToBlock(block) } })
      window.pages = () => pages.value
      window.undo = (undone) => { window.undone = undone; editor.undo() }
      window.pageOffset = paged.pageOffset
      /** Block `block` is drawn from the file again, in bold (its pages alone, as their blocks come in). */
      window.drawBold = (block) => { html[block] = `<p><b>${texts[block]}</b></p>`; return pages.value.blocksChanged(block, block, block) }
      return () => h('div', { style: 'position:fixed;inset:0;display:flex;flex-direction:column' }, [h(PagedViewHost, { ref: pages, openSource: async () => source, zoom: 100, initialBlock: 0, editable: true, pageFilled: paged.pageFilled })])
    } })
    window.select = (block, offset) => {
      for (const copy of document.querySelectorAll(`.paged-page .paged-block[data-block="${block}"]`)) {
        const place = dom.domPosition(copy, offset), range = document.createRange()
        range.setStart(place.node, place.offset)
        const box = range.getClientRects()[0], body = copy.closest('.paged-page-body').getBoundingClientRect()
        if (!box || box.left < body.left - 2 || box.left > body.right || box.top < body.top - 1 || box.bottom > body.bottom + 1) continue
        copy.closest('[contenteditable=true]').focus({ preventScroll: true })
        getSelection().collapse(place.node, place.offset)
        return true
      }
      return false
    }
    window.where = () => {
      const node = getSelection().focusNode, cell = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('td')
      const body = cell?.closest('.paged-page-body')?.getBoundingClientRect(), r = cell?.querySelector('p')?.getBoundingClientRect(), view = document.querySelector('.windowed-scroller-viewport').getBoundingClientRect()
      return cell ? { row: cell.parentElement.rowIndex, cell: cell.cellIndex, selected: getSelection().toString().trim(), onPage: r.top >= body.top - 2 && r.bottom <= body.bottom + 2 && r.left >= body.left - 2 && r.left <= body.right + 400,
        inView: r.bottom > view.top && r.top < view.bottom, page: cell.closest('.paged-page').dataset.offset, scroll: document.querySelector('.windowed-scroller-viewport').scrollTop,
        pages: [...document.querySelectorAll('.paged-page')].map((one) => `${one.dataset.block}:${one.dataset.offset}`).join(' ') } : null
    }
    /** The ends of the selection: their place, and whether the page they are on shows it, in the window. */
    window.ends = () => {
      const selection = getSelection(), view = document.querySelector('.windowed-scroller-viewport').getBoundingClientRect()
      return [[selection.anchorNode, selection.anchorOffset], [selection.focusNode, selection.focusOffset]].map(([node, offset]) => {
        const block = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('.paged-block')
        if (!block) return null
        const range = document.createRange()
        range.setStart(node, offset)
        const box = range.getClientRects()[0], body = block.closest('.paged-page-body').getBoundingClientRect()
        return { block: Number(block.dataset.block), offset: dom.domOffset(block, node, offset), page: block.closest('.paged-page').dataset.offset,
          onPage: !!box && box.top >= body.top - 2 && box.bottom <= body.bottom + 2 && box.left >= body.left - 2 && box.left <= body.right + 2, inView: !!box && box.top >= view.top - 1 && box.bottom <= view.bottom + 1 }
      })
    }
    const vueApp = createApp(App)
    vueApp.config.globalProperties.$t = (key) => key
    vueApp.mount(document.getElementById('v'))
  }, [before, tableHtml, app])
  await page.waitForFunction(() => window.pages()?.state()?.isComplete, null, { timeout: 20_000 })
  return page
}

// (letters that stand higher than their line: the first line of a page begins above its text area)
for (const [before, style, name] of [[53, '', 'lines as high as their letters'], [110, 'line-height:.8', 'lines lower than their letters']]) {
  const page = await open(before, `<table>${`<tr><td><p style="${style}">a</p></td></tr>`.repeat(ROWS)}</table>`)
  await page.evaluate((block) => window.pages().revealBlock(block, 0), before)
  await page.waitForFunction((block) => window.select(block, 0), before, { timeout: 10_000 })
  let row = 0, failed = null
  for (const [key, step] of [['Tab', 1], ['Shift+Tab', -1]]) {
    failed = null
    for (let i = 1; i < ROWS && !failed; i++) {
      await page.keyboard.press(key)
      row += step
      await page.waitForFunction((row) => { const at = window.where(); return at && at.row === row && at.onPage && at.inView && at.selected === 'a' }, row, { timeout: 3000 }).catch(async () => { failed = await page.evaluate(() => window.where()) })
      if (process.env.SHOW_CONSOLE) console.log(key, row, JSON.stringify(await page.evaluate(() => window.where())))
    }
    check(`${key} through ${ROWS} rows over a page's edge, ${name}`, !failed, `row ${row}: ${JSON.stringify(failed)}`)
    if (failed) break
  }
  // where the pages look for a cell: the letters before it, a caret after its last one with that one
  const places = await page.evaluate((block) => [[0, 0], [60, 30], [61, 30], [78, 39], [79, 39]].filter(([place, letters]) => window.pageOffset(block, place) !== letters).map(([place]) => [place, window.pageOffset(block, place)]), before)
  check(`the pages' place of a cell, ${name}`, places.length === 0, JSON.stringify(places))
  await page.close()
}

/** Presses `key` until `want` cells ([row, cell]) were each selected on a page that shows them, inside the window; the first that was not. */
async function steps(page, key, want) {
  for (const [row, cell] of want) {
    await page.keyboard.press(key)
    const isThere = await page.waitForFunction(([row, cell]) => { const at = window.where(); return at && at.row === row && at.cell === cell && at.onPage && at.inView }, [row, cell], { timeout: 3000 }).catch(() => null)
    if (!isThere) return `${key} to row ${row}, cell ${cell}: ${JSON.stringify(await page.evaluate(() => window.where()))}`
  }
  return null
}
// a row cut over four pages, its second cell on the first of them alone (the pages are named by where the first cell goes on)
{
  const lines = (name, count) => Array.from({ length: count }, (_, i) => `<p>${name}${i}</p>`).join('')
  const page = await open(30, `<table><tr><td>${lines('a', 150)}</td><td><p>b</p></td></tr><tr><td><p>c</p></td><td><p>d</p></td></tr></table>`)
  const text = [...Array.from({ length: 150 }, (_, i) => `a${i}`), 'b', 'c', 'd'].join('.'), place = text.indexOf('c')
  await page.evaluate(([block, offset]) => window.pages().revealBlock(block, offset), [30, 1_000_000])
  await page.waitForFunction(([block, offset]) => window.select(block, offset), [30, place], { timeout: 10_000 })
  const failed = await steps(page, 'Shift+Tab', [[0, 1]]) ?? await steps(page, 'Tab', [[1, 0], [1, 1]])
  check('Shift+Tab into a short cell beside one that goes on over four pages, and back', !failed, failed)
  await page.close()
}
// a table wider than the text area: its outer cells are on the page too
{
  const page = await open(20, `<table style="width:1000px"><colgroup><col style="width:700px"><col style="width:300px"></colgroup>${'<tr><td style="width:700px"><p>a</p></td><td style="width:300px"><p>b</p></td></tr>'.repeat(30)}</table>`)
  await page.evaluate((block) => window.pages().revealBlock(block, 0), 20)
  await page.waitForFunction((block) => window.select(block, 0), 20, { timeout: 10_000 })
  const began = Date.now(), failed = await steps(page, 'Tab', Array.from({ length: 40 }, (_, i) => [(i + 1) >> 1, (i + 1) % 2])), took = Date.now() - began
  check('Tab through a table wider than the text area: each cell in the window, none waited for', !failed && took < 6000, failed ?? `${took} ms for 40 cells`)
  await page.close()
}
// an undo's caret, and its selection, in a paragraph and in a table row cut over pages: on the page that shows the place, brought into the window
/** The document `html` after 30 paragraphs, the caret at its start; undo(name, start, end): what an undo leaves there, checked. */
async function undoing(html) {
  const block = 30, page = await open(block, html)
  const undo = async (name, start, end) => {
    await page.evaluate(([block, start, end]) => window.undo({ blockCount: 0, caretBlock: block, caretOffset: end, ...(start === end ? {} : { selectionStartBlock: block, selectionStartOffset: start }) }), [block, start, end])
    const isThere = await page.waitForFunction(([block, start, end]) => {
      const ends = window.ends()
      return ends[0]?.block === block && ends[0].offset === start && ends[1].block === block && ends[1].offset === end && ends[1].onPage && ends[1].inView
    }, [block, start, end], { timeout: 5000 }).catch(() => null)
    check(`an undo's ${name}`, !!isThere, JSON.stringify([start, end, await page.evaluate(() => window.ends())]))
  }
  await page.evaluate(() => window.pages().revealBlock(0, 0))
  await page.waitForFunction(() => window.select(0, 0), null, { timeout: 10_000 })
  return { page, undo }
}
{
  const text = Array.from({ length: 4000 }, (_, i) => `w${i}`).join(' '), at = (word) => text.indexOf(`w${word} `)
  const { page, undo } = await undoing(`<p>${text}</p>`)
  await undo('caret three pages down', at(3700), at(3700))
  await undo('caret back up on the paragraph\'s first page', at(5), at(5))
  await undo('caret a page on', at(1500), at(1500))
  await undo('selection on another page', at(3000), at(3010))
  await undo('selection over a page\'s edge', at(100), at(1500))
  await page.close()
}
{
  // (as notebookDomText counts: one character between two paragraphs and between two cells)
  const lines = Array.from({ length: 150 }, (_, i) => `a${i}`), text = [...lines, 'b', 'c', 'd'].join('.'), at = (part) => text.indexOf(`${part}.`)
  const { page, undo } = await undoing(`<table><tr><td>${lines.map((line) => `<p>${line}</p>`).join('')}</td><td><p>b</p></td></tr><tr><td><p>c</p></td><td><p>d</p></td></tr></table>`)
  await undo('caret in a cell that goes on, its last page', at('a149'), at('a149'))
  await undo('caret in the short cell beside it, on the first page', at('b'), at('b'))
  await undo('caret in the long cell, two pages on', at('a100'), at('a100'))
  await undo('caret in the next row', at('c'), at('c'))
  await undo('selection in the long cell on another page', at('a60'), at('a62'))
  await undo('selection in the long cell over a page\'s edge', at('a10'), at('a90'))
  await page.close()
}
// a selection from inside a line to the document's end stands when its pages are drawn again, the last first, then the first (as a format's blocks came in, live run 51776920836)
for (const isAway of [false, true]) {
  const page = await open(120, '<p>last</p>')
  await page.waitForFunction(() => window.select(12, 1), null, { timeout: 10_000 })
  await page.keyboard.press('Control+Shift+End')
  if (isAway) await page.evaluate(() => window.pages().revealBlock(121, 0))
  for (const block of [120, 12, 13, 12]) {
    await page.evaluate((block) => window.drawBold(block), block)
    await page.waitForTimeout(150)
  }
  const shown = await page.evaluate(() => { const range = getSelection().getRangeAt(0); return [range.startContainer.textContent.slice(0, 5), range.startOffset, range.collapsed] })
  await page.keyboard.press('Delete')
  await page.waitForFunction(() => window.edits?.length, null, { timeout: 3000 }).catch(() => null)
  const edits = await page.evaluate(() => window.edits ?? [])
  check(`a selection to the document's end, its pages drawn again${isAway ? ', scrolled to that end' : ''}`, edits.length === 1 && edits[0].action === 'replace' && edits[0].block === 12 && edits[0].offset === 1 && edits[0].endBlock === 121 && shown[1] === 1 && !shown[2],
    JSON.stringify([shown, edits]))
  await page.close()
}
await browser.close(); await server.close()
console.log(wrong ? `${wrong} FAILED` : 'ALL PASSED')
process.exitCode = wrong ? 1 : 0
