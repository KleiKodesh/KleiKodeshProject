// Tab / Shift+Tab over a page's edge inside a table, in real Chromium: the real Pages view (PagedViewHost, its scroller, the paginator), the real
// useFastDocViewPagedEditing and useFastDocViewEditor, over a document made here. The cell selected is always one a page shows, inside the window.
//   node e2e-hosted/page-edge/cells-over-pages.mjs        (as edge.mjs)
import { serve, load, app } from './vite.mjs'
const { chromium } = await load('playwright-core/index.mjs')
const { server, url } = await serve()
const browser = await chromium.launch(process.env.PAGED_CHROMIUM ? { executablePath: process.env.PAGED_CHROMIUM } : {})
let wrong = 0
const check = (name, isRight, detail = '') => { if (!isRight) wrong++; console.log(isRight ? 'PASS' : 'FAIL', name, isRight ? '' : detail) }
const ROWS = 40

async function open(before, style) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 516 } })
  page.on('pageerror', (e) => console.log('PAGE ERROR', e.message))
  if (process.env.SHOW_CONSOLE) page.on('console', (m) => console.log(m.text()))
  await page.goto(`${url}/page.html`)
  await page.evaluate(async ([before, rows, app, style]) => {
    const at = (file) => import(/* @vite-ignore */ `/@fs/${app.replace(/^\//, '')}/${file}`), F = 'vue-frontend/src/features/'
    const { ref, computed, h, createApp, defineComponent } = await import(/* @vite-ignore */ '/vue.js')      // the one Vue the components import
    const dom = await at(F + 'notebooks/notebookDomText.ts'), { DEFAULT_SECTION } = await at('FastDocView/paged-view/src/index.ts')
    const PagedViewHost = (await at('vue-frontend/src/components/pagedView/PagedViewHost.vue')).default
    const { useFastDocViewPagedEditing } = await at(F + 'fast-doc-view/useFastDocViewPagedEditing.ts'), { useFastDocViewEditor } = await at(F + 'fast-doc-view/useFastDocViewEditor.ts')
    const html = [...Array.from({ length: before }, (_, i) => `<p>${i}</p>`), `<table>${`<tr><td><p style="${style}">a</p></td></tr>`.repeat(rows)}</table>`, '<p>after</p>'], table = before
    const texts = html.map((one) => { const div = document.createElement('div'); div.innerHTML = one; return dom.domText(div) })
    const kindOf = (block) => block === table ? 'table' : 'paragraph', nothing = () => {}
    const source = { knownBlockCount: () => html.length, isIndexComplete: () => true, scan: async () => html.length, stylesheet: '', isRightToLeft: false, sections: [{ ...DEFAULT_SECTION }],
      weights: Int32Array.from(html, () => 1), renderBlocks: async (first, count) => html.slice(first, first + count).map((one, i) => ({ index: first + i, html: one })) }
    const session = { filePath: 'x.docx', edit: async () => { throw new Error('no edit is made here') }, drawLocally: nothing, paragraphText: async (block) => texts[block], knownText: (block) => texts[block], save: nothing, reloadAll: async () => {},
      selectionText: async () => '', noteText: nothing, settled: async () => {}, recoverCopy: nothing, attachEditor: nothing }
    const fastDocument = { blockAt: (block) => block < html.length ? { kind: kindOf(block), html: html[block] } : undefined, isBlockFresh: () => true, blockCount: ref(html.length), drawLocally: nothing, redrawFromFile: nothing, refetchBlocks: nothing,
      refetchRange: nothing, onSpliced: () => nothing, onWholeChange: () => nothing, readBlocks: nothing, origin: {}, summary: ref(null) }
    // (wired as FastDocViewPage.vue)
    const App = defineComponent({ setup() {
      const pages = ref(null), host = computed(() => pages.value?.hostElement() ?? null)
      let editor = null
      const paged = useFastDocViewPagedEditing({ host, editor: () => editor, pages: () => pages.value, onBlocksChanged: () => nothing, isFileBehind: () => false, blockHtml: (block) => html[block] })
      editor = useFastDocViewEditor({ session, fastDocument, host, blockElement: paged.blockElement, copyShowing: paged.copyShowing, renumbered: paged.renumbered, isShownAt: paged.isShownAt,
        revealIndex: (block, offset) => { void pages.value?.revealBlock(block, offset && paged.pageOffset(block, offset)) }, scrollToIndex: (block) => { void pages.value?.jumpToBlock(block) } })
      window.pages = () => pages.value
      window.pageOffset = paged.pageOffset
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
      return cell ? { row: cell.parentElement.rowIndex, selected: getSelection().toString().trim(), onPage: r.top >= body.top - 2 && r.bottom <= body.bottom + 2 && r.left >= body.left - 2 && r.right <= body.right + 2,
        inView: r.bottom > view.top && r.top < view.bottom, page: cell.closest('.paged-page').dataset.offset, scroll: document.querySelector('.windowed-scroller-viewport').scrollTop,
        pages: [...document.querySelectorAll('.paged-page')].map((one) => `${one.dataset.block}:${one.dataset.offset}`).join(' ') } : null
    }
    const vueApp = createApp(App)
    vueApp.config.globalProperties.$t = (key) => key
    vueApp.mount(document.getElementById('v'))
  }, [before, ROWS, app, style])
  await page.waitForFunction(() => window.pages()?.state()?.isComplete, null, { timeout: 20_000 })
  return page
}

// (letters that stand higher than their line: the first line of a page begins above its text area)
for (const [before, style, name] of [[53, '', 'lines as high as their letters'], [110, 'line-height:.8', 'lines lower than their letters']]) {
  const page = await open(before, style)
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
await browser.close(); await server.close()
console.log(wrong ? `${wrong} FAILED` : 'ALL PASSED')
process.exitCode = wrong ? 1 : 0
