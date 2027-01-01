/**
 * `--nested-end` scenario of the hosted rig: the empty paragraph a cell ends with right after a table in it takes no room (the library's stylesheet, WordDocumentHtmlStylesheet.cs). The caret in it
 * changes nothing; a letter typed there gives it its line, at the key and after the service's answer; Backspace and undo take it again. Word 16: scripts/word-high-rows-probe.ps1 of the library ("caret").
 * In the continuous view and in the Pages view.
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'

const p = (text) => `<w:p>${text && `<w:r><w:t>${text}</w:t></w:r>`}</w:p>`
const table = (rows, width) => `<w:tbl><w:tblPr><w:tblW w:w="${2 * width}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/><w:gridCol w:w="${width}"/></w:tblGrid>${
  rows.map((cells) => `<w:tr>${cells.map((cell) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${cell}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`

export async function runNestedEnd({ page, check, waitFor, root }) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  for (const isPaged of [false, true]) {
    const view = isPaged ? 'Pages view' : 'continuous view', file = path.join(root, `nested-end-${isPaged ? 'pages' : 'flow'}.docx`)
    writeDocxParts(file, {
      '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
      '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
      'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('before')}${table([[p('k'), p('plain')], [table([[p('n'), p('m')]], 900) + p(''), p('nested')], [p('k'), p('last')]], 3000)}${p('end')}</w:body></w:document>`,
    })
    /** The height of each outer row, what the caret stands in, and the text of the paragraph after the inner table. */
    const shown = () => page.evaluate(() => {
      const outer = [...document.querySelectorAll('[data-fast-doc-view-text-root] table, .paged-block table')].find((one) => one.getClientRects().length > 0 && !one.closest('.paged-measure, .paged-measure-probe') && !one.parentElement.closest('table') && one.querySelector('td table'))
      const last = outer.querySelector('td table').parentElement.lastElementChild, { anchorNode } = getSelection()
      return { rows: [...outer.rows].map((row) => Math.round(row.getBoundingClientRect().height * 10) / 10), text: last.textContent, isCaretThere: last.contains(anchorNode), caret: anchorNode?.parentElement?.closest('td')?.textContent }
    })
    await check(`nested end, ${view}: open for editing`, async () => {
      await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, file)
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('the index', () => page.evaluate(() => window.__fastDocViewTest?.state()?.isIndexComplete === true), 60_000)
      await page.evaluate((isPaged) => window.__fastDocViewTest.setPagesView(isPaged), isPaged)
      await waitFor('the table', () => page.evaluate(() => [...document.querySelectorAll('td table')].some((one) => one.getClientRects().length > 0)), 30_000)
      await page.waitForTimeout(500)
    })
    await check(`nested end, ${view}: the caret, a letter, Backspace, undo`, async () => {
      const wrong = [], settled = async () => { await waitFor('the edit taken in', async () => (await page.evaluate(() => window.__fastDocViewTest.state()))?.editorIdle !== false, 30_000, 20); await page.waitForTimeout(400) }
      const opened = await shown(), line = opened.rows[0], told = []
      const see = async (what, text, height) => { const now = await shown(); told.push(`${what} ${now.rows.join(' ')}`); if (now.text !== text || Math.abs(now.rows[1] - height) > 2.5 || !now.isCaretThere) wrong.push(`${what}: ${JSON.stringify(now)}, wanted "${text}" and ${height}`) }
      if (Math.abs(opened.rows[1] - line) > 2.5) wrong.push(`opened: ${opened.rows}`)
      // (not by the arrow keys: from the inner table's end they stop beside the paragraph, and the letter typed there was drawn in a line of its own until the answer; so before this rule too)
      await page.evaluate(() => {
        const last = [...document.querySelectorAll('td table')].find((one) => one.getClientRects().length > 0 && !one.closest('.paged-measure, .paged-measure-probe')).parentElement.lastElementChild, row = last.closest('[data-fast-doc-view-text-root], .paged-block')
        last.closest('[contenteditable="true"]')?.focus({ preventScroll: true })
        for (const type of ['mousedown', 'mouseup']) row.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 }))
        getSelection().setBaseAndExtent(last, 0, last, 0)
      })
      await page.waitForTimeout(200)
      await see('caret in', '', line)
      await page.keyboard.press('x')
      await page.waitForTimeout(60)
      await see('x at the key', 'x', 2 * line)
      await settled()
      await see('x answered', 'x', 2 * line)
      await page.keyboard.press('Backspace')
      await settled()
      await see('x deleted', '', line)
      await page.keyboard.press('y')
      await settled()
      await page.keyboard.press('Control+z')
      await settled()
      await see('y undone', '', line)
      if (wrong.length) throw new Error(wrong.join('\n      '))
      return told.join('; ')
    }, 60_000)
  }
}
