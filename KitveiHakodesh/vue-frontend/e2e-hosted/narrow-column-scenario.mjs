/**
 * `--narrow-column` scenario of the rigs: words beside an object in the continuous view. In a column of 160 pt or more (the document's points) they stay whole,
 * below the object where they do not fit beside it; in a narrower one they break and never run over it. The column is made narrow by all that can:
 * the window, the zoom, a split tab, the margins ignored with a narrow reading width.
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'

/** 9 letters of 12 pt: sure to fit 160 pt, and wider than the column of a narrow window at 400 %. */
const WORD = 'mmhhnnaau'
function writeDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const object = '<w:r><w:pict><v:rect style="position:absolute;margin-left:0;margin-top:0;width:30pt;height:40pt"><w10:wrap type="square"/></v:rect></w:pict></w:r>'
  const body = Array.from({ length: 40 }, (_, i) => `<w:p>${i % 2 ? '' : object}<w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>${Array(12).fill(WORD).join(' ')}</w:t></w:r></w:p>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w10="urn:schemas-microsoft-com:office:word"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
}

export async function runNarrowColumn({ page, check, waitFor, root }) {
  const file = path.join(root, 'narrow-column.docx')
  writeDocument(file)
  const size = page.viewportSize() ?? { width: 1280, height: 800 }
  const settings = (values) => page.evaluate((values) => { Object.assign(window.__khTest.settingsStore, values) }, values)
  /** The rows with an object: their column in the document's points, and what became of the words. */
  const rows = () => page.evaluate((word) => [...document.querySelectorAll('.fast-doc-view-scroller .fast-doc-view-block-text')].filter((row) => row.querySelector('[data-whole-words="small"]')).map((row) => {
    const zoom = Number(row.style.zoom), paragraph = row.querySelector('[data-whole-words]'), column = row.getBoundingClientRect(), range = document.createRange()
    let cut = 0, over = 0
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) for (let at = node.data.indexOf(word); at >= 0; at = node.data.indexOf(word, at + 1)) {
      range.setStart(node, at)
      range.setEnd(node, at + word.length)
      const parts = [...range.getClientRects()].filter((part) => part.width > 0)
      if (new Set(parts.map((part) => Math.round(part.top))).size > 1) cut++
      if (parts.some((part) => part.right > column.right + 1 || part.left < column.left - 1)) over++
    }
    return { points: column.width / zoom * 0.75, breaks: getComputedStyle(paragraph).overflowWrap === 'anywhere', cut, over }
  }), WORD)

  await check('narrow column: a document with objects open', async () => {
    await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, file)
    await waitFor('the text', () => page.evaluate(() => (window.__fastDocViewTest?.state()?.blockCount ?? 0) > 0), 60_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('rows with an object', async () => (await rows()).length > 2, 90_000)
  })

  const seen = { whole: 0, broken: 0 }
  /** Every row beside an object, at each zoom. */
  async function look(what) {
    const told = []
    for (const zoom of [100, 200, 400]) {
      await page.evaluate((z) => window.__fastDocViewTest.setZoom(z), zoom)
      await page.waitForTimeout(300)
      const all = await waitFor(`rows at ${zoom} %`, async () => { const found = await rows(); return found.length > 0 && found }, 30_000)
      for (const row of all) {
        const isNarrow = row.points < 160, how = `${what}, ${zoom} %, column ${row.points.toFixed(1)} pt`
        if (row.breaks !== isNarrow) throw new Error(`${how}: the words ${row.breaks ? 'break' : 'are kept whole'}`)
        if (row.over) throw new Error(`${how}: ${row.over} words run over the column`)
        if (!isNarrow && row.cut) throw new Error(`${how}: ${row.cut} words cut`)
        seen[isNarrow ? 'broken' : 'whole']++
      }
      told.push(`${zoom} %: ${all[0].points.toFixed(0)} pt ${all[0].breaks ? 'broken' : 'whole'}`)
    }
    return told.join(', ')
  }

  for (const width of [1280, 700, 320]) await check(`narrow column: a window of ${width} px`, async () => {
    await page.setViewportSize({ width, height: size.height })
    return look(`window ${width}`)
  })
  await page.setViewportSize(size)
  await check('narrow column: margins ignored, a narrow reading width in a wide window', async () => {
    const before = await page.evaluate(() => { const { fastDocViewIgnoreMargins, linesContentMaxWidth } = window.__khTest.settingsStore; return { fastDocViewIgnoreMargins, linesContentMaxWidth } })
    await settings({ fastDocViewIgnoreMargins: true, linesContentMaxWidth: 300 })
    try { return await look('reading width 300') } finally { await settings(before) }
  })
  await check('narrow column: a split tab', async () => {
    await page.evaluate(() => { const { tabStore } = window.__khTest; tabStore.splitTab(tabStore.activeTabId) })
    await waitFor('the second pane', () => page.evaluate(() => window.__khTest.tabStore.tabs.some((tab) => tab.splitOf)), 10_000)
    return look('split')
  })
  await check('narrow column: columns of both kinds were seen', () => {
    if (!seen.whole || !seen.broken) throw new Error(JSON.stringify(seen))
    return `${seen.whole} rows whole, ${seen.broken} broken`
  })
}
