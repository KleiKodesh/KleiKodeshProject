/**
 * `--join-at-key` scenario of the hosted rig: a Backspace or a Delete that joins two paragraphs, and a delete over paragraphs, where the caret was never beside
 * them before: drawn in the key's first frame, while the service has not answered. The page must know the texts by then (useFastDocViewEditor.ts knowTextsAhead).
 * What it drew is held against the service's drawing after the answer.
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'
import { addShownDifferently } from './shown-differently.mjs'

const PARAGRAPHS = 54
const EMPTY = [28, 45, 46, 50]
const textOf = (i) => EMPTY.includes(i) || i < 28 && i % 7 === 5 ? '' : `פסקה ${i} words`

function writeDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/numbering.xml" ContentType="${type}.numbering+xml"/></Types>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>`,
    'word/numbering.xml': `${head}<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${Array.from({ length: PARAGRAPHS }, (_, i) => `<w:p>${LOOKS[i]?.[0] ? `<w:pPr>${LOOKS[i][0]}</w:pPr>` : ''}${textOf(i) && `<w:r>${LOOKS[i]?.[1] ? `<w:rPr>${LOOKS[i][1]}</w:rPr>` : ''}<w:t xml:space="preserve">${textOf(i)}</w:t></w:r>`}</w:p>`).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`,
  })
}

/** What the page draws before the answer looks as the file's: paragraphs of other looks joined and typed over; `block`: the one that is left. */
const LOOKS = {
  1: ['<w:jc w:val="center"/>', '<w:b/>'], 2: ['<w:ind w:left="720"/>', '<w:i/>'], 3: ['<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>', ''], 4: ['<w:jc w:val="right"/>', '<w:u w:val="single"/>'],
  28: ['<w:jc w:val="center"/>', ''], 29: ['<w:ind w:left="720"/>', '<w:b/>'], 30: ['', ''], 31: ['<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>', ''], 33: ['<w:jc w:val="center"/>', '<w:sz w:val="40"/>'], 34: ['<w:ind w:left="720"/>', ''],
  40: ['<w:jc w:val="center"/>', ''], 41: ['<w:ind w:left="720"/>', '<w:b/>'],
  45: ['<w:jc w:val="center"/><w:rPr><w:b/></w:rPr>', ''], 46: ['<w:ind w:left="720"/><w:rPr><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr>', ''],
  49: ['<w:jc w:val="center"/><w:rPr><w:b/></w:rPr>', '<w:i/>'], 50: ['<w:ind w:left="720"/><w:rPr><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr>', ''],
}

/** From the last to the first, so that each stands at paragraphs no key was near: [what, the key, the selection's start and end as [paragraph, offset (null: its end)], how often]. */
const CASES = [
  // nothing left in either: the first one's place, the last one's mark (LibreOffice, docedt.cxx sw_JoinText; Word: FastDocView scripts/word-emptied-runs-probe.ps1)
  ['Delete over all of a paragraph and an empty one with another mark', 'Delete', [49, 0], [50, 0], 1],
  ['Backspace between two empty paragraphs of other marks', 'Backspace', [46, 0], null, 1],
  ['a letter over two paragraphs from the start of the first', 'w', [40, 0], [41, 4], 1],
  ['a letter over two paragraphs of other looks', 'w', [33, 4], [34, 3], 1],
  ['Delete at the end of a paragraph before a list item', 'Delete', [30, null], null, 1],
  ['Backspace after an empty paragraph of another look', 'Backspace', [29, 0], null, 1],
  ['Backspace at a paragraph\'s start', 'Backspace', [27, 0], null, 1],
  ['Delete at a paragraph\'s end', 'Delete', [23, null], null, 1],
  ['Backspace in an empty paragraph', 'Backspace', [19, 0], null, 1],
  ['Backspace over two paragraphs selected in part', 'Backspace', [15, 3], [16, 4], 1],
  ['Delete over four paragraphs selected in part', 'Delete', [9, 2], [13, 3], 1],
  ['two Backspaces, the first through an empty paragraph', 'Backspace', [6, 0], null, 2],
  ['a letter over paragraphs to a list item', 'a', [2, 3], [3, 2], 1],
  ['Backspace over two paragraphs from the start of the first', 'Backspace', [1, 0], [2, 3], 1],
]

export async function runJoinAtKey({ page, check, waitFor, root, log }) {
  const file = path.join(root, 'join-at-key.docx')
  writeDocument(file)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await check('join at the key: a plain document open for editing', async () => {
    await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, file)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('the index', () => page.evaluate(() => window.__fastDocViewTest?.state()?.isIndexComplete === true), 60_000)
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('the rows', () => page.evaluate((count) => document.querySelectorAll('[data-index] [data-fast-doc-view-text-root]').length >= count, PARAGRAPHS), 30_000)
    await page.evaluate(() => {
      window.__rigRow = (block) => document.querySelector(`[data-index="${block}"] [data-fast-doc-view-text-root]`)
      // (a list's label is no text of its paragraph)
      window.__rigText = (html) => { const { body } = new DOMParser().parseFromString(html, 'text/html'); body.querySelectorAll('.list-marker').forEach((one) => one.remove()); return body.textContent }
      window.__rigHtml = () => Object.fromEntries([...document.querySelectorAll('[data-index]')].map((row) => [row.dataset.index, row.querySelector('[data-fast-doc-view-text-root]')?.innerHTML ?? null]))
      window.__rigTexts = () => [...document.querySelectorAll('[data-index]')].map((row) => [Number(row.dataset.index), window.__rigText(row.querySelector('[data-fast-doc-view-text-root]')?.innerHTML ?? '')]).sort((a, b) => a[0] - b[0]).map(([, text]) => text)
    })
    await addShownDifferently(page, [160, 330, 700])
  })
  for (const [what, key, from, to, times] of CASES) {
    await check(`join at the key: ${what}, never there before: drawn in the key's first frame`, async () => {
      await page.evaluate(([from, to]) => {
        const place = ([block, offset]) => {
          const row = window.__rigRow(block), text = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, (node) => node.parentElement.closest('.list-marker') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT).nextNode()
          return text ? [text, offset ?? text.length] : [row.firstElementChild, 0]
        }
        window.__rigRow(from[0]).closest('[contenteditable="true"]').focus({ preventScroll: true })
        for (const type of ['mousedown', 'mouseup']) window.__rigRow(from[0]).dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 }))
        getSelection().setBaseAndExtent(...place(from), ...place(to ?? from))
      }, [from, to])
      await page.waitForTimeout(100)      // as long as a hand takes from the mouse or an arrow to the key
      for (let time = 1; time <= times; time++) {
        const before = await page.evaluate(() => {
          window.__fdvEditGate = new Promise((go) => { window.__rigAnswer = go })
          window.__rigFirstFrame = null
          addEventListener('keydown', () => requestAnimationFrame(() => { window.__rigFirstFrame = window.__rigTexts(); window.__rigFirstHtml = window.__rigHtml() }), { capture: true, once: true })
          return window.__rigTexts()
        })
        await page.keyboard.press(key)
        await page.waitForTimeout(40)
        const [atKey, htmlAtKey] = await page.evaluate(() => [window.__rigFirstFrame, window.__rigFirstHtml])
        await page.evaluate(() => { window.__fdvEditGate = undefined; window.__rigAnswer() })
        await waitFor('the edit taken in', async () => (await page.evaluate(() => window.__fastDocViewTest.state()))?.editorIdle !== false, 30_000, 20)
        await page.waitForTimeout(100)
        const { after, theirs } = await page.evaluate(async () => {
          const after = window.__rigTexts(), theirs = []
          for (let i = 0; i < after.length; i++) theirs.push(window.__rigText(await window.__fastDocViewTest.blockFromService(i)))
          return { after, theirs }
        })
        const [start, end] = to ? [from, to] : key === 'Delete' ? [from, [from[0] + 1, 0]] : [[from[0] - time, null], [from[0] - time + 1, 0]]
        const joined = (before[start[0]] ?? '').slice(0, start[1] ?? undefined) + (key.length === 1 ? key : '') + (before[end[0]] ?? '').slice(end[1])
        const expected = [...before.slice(0, start[0]), joined, ...before.slice(end[0] + 1)]
        const show = (texts) => JSON.stringify(texts?.slice(Math.max(0, start[0] - 1), start[0] + 3))
        if (JSON.stringify(theirs) !== JSON.stringify(expected)) throw new Error(`key ${time}: the file holds ${show(theirs)}, expected ${show(expected)}`)
        if (JSON.stringify(after) !== JSON.stringify(expected)) throw new Error(`key ${time}: after the answer the page shows ${show(after)}, expected ${show(expected)}`)
        if (JSON.stringify(atKey) !== JSON.stringify(expected)) throw new Error(`key ${time}: not drawn in its first frame: ${show(atKey)}, expected ${show(expected)}`)
        const looks = await page.evaluate(async ([block, mine]) => {
          const theirs = await window.__fastDocViewTest.blockFromService(block)
          return { differs: window.__rigShownDifferently(mine, theirs), mine, theirs }
        }, [start[0], htmlAtKey[start[0]]])
        if (looks.differs) throw new Error(`key ${time}: drawn otherwise than the service: ${JSON.stringify(looks)}`)
      }
      log(`${what}: drawn at the key`)
      return `${times === 1 ? 'the key' : `each of ${times} keys`} drawn in its first frame, as the service draws it`
    }, 60_000)
  }
}
