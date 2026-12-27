/**
 * `--enter-space` scenario of the hosted rig: an Enter and a join in paragraphs with contextual spacing (data-enter-space), as the page draws them while the
 * service has not answered, held against what the service draws after the same edit; and every row around them once it has answered.
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'

const STYLE = (id, more = '') => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${id}"/><w:basedOn w:val="Normal"/>${more}<w:pPr><w:spacing w:before="200" w:after="160"/><w:contextualSpacing/></w:pPr></w:style>`
const close = '<w:pStyle w:val="Close"/>'
/** As FastDocView.Tests/DocxPagedViewDataTest.cs SpaceAfterEnter: alone, the first, one between and the last of its style, one space only, the setting off, a style with a next one, a box. */
const PARAGRAPHS = ['', close, close, close, '', `${close}<w:spacing w:before="0"/>`, '', `${close}<w:spacing w:after="0"/>`, '', `${close}<w:contextualSpacing w:val="0"/>`, close, '',
  '<w:pStyle w:val="Ending"/>', '', `${close}<w:pBdr><w:top w:val="single" w:sz="4" w:space="1" w:color="auto"/></w:pBdr>`, '']
const TEXT = 'abcd'

function writeDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', main = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${type}.styles+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    'word/styles.xml': `${head}<w:styles xmlns:w="${main}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${STYLE('Close')}${STYLE('Ending', '<w:next w:val="Normal"/>')}</w:styles>`,
    'word/document.xml': `${head}<w:document xmlns:w="${main}"><w:body>${PARAGRAPHS.map((properties) => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${TEXT}</w:t></w:r></w:p>`).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`,
  })
}

/** Per case: [where the caret goes first (row after the block, offset; null: where it is), the key, how many rows hold the paragraph's text after it]. */
const CASES = {
  'an Enter, another in the second half, joined from the end': [[[0, 2], 'Enter', 2], [[1, 1], 'Enter', 3], [[2, 0], 'Backspace', 2], [[1, 0], 'Backspace', 1]],
  'an Enter, another in the first half, joined from the start': [[[0, 2], 'Enter', 2], [[0, 1], 'Enter', 3], [[1, 0], 'Backspace', 2], [[1, 0], 'Backspace', 1]],
  'an Enter at the end and back': [[[0, TEXT.length], 'Enter', 2], [null, 'Backspace', 1]],
  'an Enter at the start and back': [[[0, 0], 'Enter', 2], [[1, 0], 'Backspace', 1]],
  'joined with the paragraph before, and apart again': [[[0, 0], 'Backspace', 0], [null, 'Enter', 1]],
}

export async function runEnterSpace({ page, check, waitFor, root, log }) {
  const file = path.join(root, 'enter-space.docx')
  writeDocument(file)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await check('enter space: a document with contextual spacing open for editing', async () => {
    await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, file)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('the index', () => page.evaluate(() => window.__fastDocViewTest?.state()?.isIndexComplete === true), 60_000)
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('the rows', () => page.evaluate((count) => document.querySelectorAll('[data-index] [data-fast-doc-view-text-root]').length >= count, PARAGRAPHS.length), 30_000)
    await page.evaluate(() => {
      window.__rigRow = (block) => document.querySelector(`[data-index="${block}"] [data-fast-doc-view-text-root]`)
      window.__rigRows = (first, end) => Array.from({ length: end - first }, (_, i) => window.__rigRow(first + i)?.innerHTML ?? null)
    })
  })
  const idle = () => waitFor('the edit taken in', async () => (await page.evaluate(() => window.__fastDocViewTest.state()))?.editorIdle !== false, 30_000, 20)
  for (const [name, steps] of Object.entries(CASES)) {
    await check(`enter space: ${name} - drawn as the service draws it`, async () => {
      const wrong = []
      const left = {}
      let drawn = 0, undrawn = 0
      for (let block = 1; block < PARAGRAPHS.length - 1; block++) {
        for (const [at, key, rows] of steps) {
          if (at) await page.evaluate(({ block, offset }) => {
            const root = window.__rigRow(block), text = document.createTreeWalker(root, NodeFilter.SHOW_TEXT).nextNode()
            root.closest('[contenteditable="true"]').focus({ preventScroll: true })
            for (const type of ['mousedown', 'mouseup']) root.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 }))
            getSelection().collapse(text ?? root.firstElementChild, text ? offset : 0)
          }, { block: block + at[0], offset: at[1] })
          await page.waitForTimeout(30)
          // the rows the key makes: the paragraph's own, and the one before when it is joined with that
          const first = rows === 0 ? block - 1 : steps.some(([, , count]) => count === 0) ? block - 1 : block, end = block + rows
          const before = await page.evaluate(() => window.__rigRows(0, 40).join('\n'))
          await page.evaluate(() => { window.__fdvEditGate = new Promise((go) => { window.__rigAnswer = go }) })
          await page.keyboard.press(key)
          await page.waitForTimeout(40)
          const mine = await page.evaluate(([from, to]) => window.__rigRows(from, to), [first, end])
          const isDrawn = await page.evaluate((was) => window.__rigRows(0, 40).join('\n') !== was, before)
          await page.evaluate(() => { window.__fdvEditGate = undefined; window.__rigAnswer() })
          await idle()
          await page.waitForTimeout(80)
          const told = await page.evaluate(async ({ mine, first, last, isDrawn }) => {
            const hook = window.__fastDocViewTest, theirs = [], differs = []
            for (let i = 0; i < last; i++) theirs.push(await hook.blockFromService(i))
            const now = window.__rigRows(0, last)
            const isLeft = mine.some((html) => html?.includes('data-enter-read="always"'))
            const looks = (html) => { const tag = html && new DOMParser().parseFromString(html, 'text/html').body.firstElementChild; return tag ? [tag.textContent, tag.style.marginTop, tag.style.marginBottom].join(' | ') : 'none' }
            if (isDrawn && !isLeft) mine.forEach((html, i) => { if (looks(html) !== looks(theirs[first + i])) differs.push({ why: 'at the key', row: first + i, mine: html, theirs: theirs[first + i] }) })
            now.forEach((html, i) => { if (looks(html) !== looks(theirs[i])) differs.push({ why: 'after the answer', row: i, mine: html, theirs: theirs[i] }) })
            return { isLeft, differs }
          }, { mine, first, isDrawn, last: PARAGRAPHS.length + Math.max(rows, 0) - 1 })
          if (!isDrawn) { undrawn++; log(`not drawn at the key: ${key} in ${block}`) }
          else if (told.isLeft) left[block] = `${left[block] ?? ''}${key[0]}`
          else drawn++
          wrong.push(...told.differs.map((one) => ({ block, key, rows, ...one })))
        }
      }
      for (const one of wrong.slice(0, 6)) log(`WRONG ${JSON.stringify(one, null, 1)}`)
      if (wrong.length) throw new Error(`${wrong.length} rows otherwise than the service: ${JSON.stringify(wrong.reduce((sum, { why, block, key }) => { const at = `${why}, ${key} in ${block}`; return { ...sum, [at]: (sum[at] ?? 0) + 1 } }, {}))}`)
      return `${drawn} drawn at the key as the service draws them, left to it, by paragraph: ${JSON.stringify(left)}${undrawn ? `; ${undrawn} not drawn at the key` : ''}`
    }, 240_000)
  }
}
