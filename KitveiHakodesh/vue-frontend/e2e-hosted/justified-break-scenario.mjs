/**
 * `--justified-break` scenario of the hosted rig: a justified paragraph with manual line breaks (Shift+Enter). Its lines before the last break are drawn stretched, in a box
 * of their own (FastDocView DocxBlockHtmlRenderer, justified-lines), and the break must stay one character of the text the editor counts: every key at every place around
 * it, a selection over it, a copy and a find behind it, held against the saved file; and the lines' look.
 */
import path from 'node:path'
import { saveAndReadDocx, writeDocxParts } from './docx-files.mjs'

/** '\n': a manual break; '^': a note's mark (no character of the text). [text, properties beside justified; null: left out of the keys], and the same not justified, to compare. */
const PARAGRAPHS = [['before', null], ['abcd\nefgh', ''], ['ab\ncd\nef', ''], ['אבגד\nהוזח', '<w:bidi/>'], ['ab\ncd^ef', ''], ['abcd\n', ''], ['\nabcd', ''], ['ab\n\ncd', '<w:ind w:firstLine="720"/>'], ['ab\nneedle', ''], ['after', null],
  ...['\nabcd', 'abcd\n', 'ab\n\ncd'].map((text) => [text, 'not justified']), ['end', null]]
const FIND_INPUT = '.fast-doc-view-main [data-test="find-input"]'
const textOf = (index) => PARAGRAPHS[index][0].replace('^', '')

function writeDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', main = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const inside = (text) => text.split(/([\n^])/).filter(Boolean).map((one) => one === '\n' ? '<w:r><w:br/></w:r>' : one === '^' ? '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="2"/></w:r>' : `<w:r><w:t>${one}</w:t></w:r>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/footnotes.xml" ContentType="${type}.footnotes+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/footnotes" Target="footnotes.xml"/></Relationships>`,
    'word/footnotes.xml': `${head}<w:footnotes ${main}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t>note</w:t></w:r></w:p></w:footnote></w:footnotes>`,
    'word/document.xml': `${head}<w:document ${main}><w:body>${PARAGRAPHS.map(([text, more]) => `<w:p>${more === null || more === 'not justified' ? '' : `<w:pPr>${more}<w:jc w:val="both"/></w:pPr>`}${inside(text)}</w:p>`).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`,
  })
}

/** The saved paragraphs' text with their breaks, and the letters that are bold. */
function readBody(documentXml) {
  return documentXml.split(/<w:body>/)[1].split('</w:p>').slice(0, -1).map((paragraph) => {
    let text = '', bold = ''
    for (const [, run] of paragraph.matchAll(/<w:r(?:\s[^>]*)?>(.*?)<\/w:r>/gs)) {
      const own = [...run.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(?:br|cr)\s*\/>/g)].map((one) => one[1] ?? '\n').join('')
      text += own
      if (/<w:b\s*\/>/.test(run)) bold += own
    }
    return { text, bold }
  })
}

export async function runJustifiedBreak({ page, check, waitFor, root, log }) {
  const file = path.join(root, 'justified-break.docx')
  writeDocument(file)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const idle = () => waitFor('the edit taken in', async () => (await page.evaluate(() => window.__fastDocViewTest.state()))?.editorIdle !== false, 30_000, 20)
  await check('justified break: the document open for editing', async () => {
    await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, file)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('the index', () => page.evaluate(() => window.__fastDocViewTest?.state()?.isIndexComplete === true), 60_000)
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('the rows', () => page.evaluate((count) => document.querySelectorAll('[data-index] [data-fast-doc-view-text-root]').length >= count, PARAGRAPHS.length), 30_000)
    await page.evaluate(() => {
      const row = (block) => document.querySelector(`[data-index="${block}"] [data-fast-doc-view-text-root]`)
      /** The text's nodes: letters, and a break as one character; a note's mark is none. */
      const nodesOf = (root) => { const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT), all = []
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeName === 'BR' || n.nodeType === 3 && n.length > 0 && !n.parentElement.closest('[data-note-id], .note-ref, sup')) all.push(n)
        return all }
      window.__rigText = (block) => nodesOf(row(block)).map((n) => n.nodeName === 'BR' ? '\n' : n.data).join('').replace(/\u200b/g, '')
      const placeOf = (block, offset) => {
        const nodes = nodesOf(row(block))
        for (const [i, n] of nodes.entries()) {
          if (n.nodeName !== 'BR') { if (offset <= n.length) return [n, offset]; offset -= n.length; continue }
          if (offset === 0) return [n.parentNode, [...n.parentNode.childNodes].indexOf(n)]
          offset--
          if (offset === 0 && !nodes[i + 1]) { const box = row(block).querySelector('.after-justified-lines'); return box ? [box, 0] : [n.parentNode, [...n.parentNode.childNodes].indexOf(n) + 1] }
        }
        return [row(block).firstElementChild ?? row(block), 0]
      }
      window.__rigSelect = (block, from, to) => {
        const root = row(block)
        root.closest('[contenteditable="true"]').focus({ preventScroll: true })
        for (const type of ['mousedown', 'mouseup']) root.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 }))
        getSelection().setBaseAndExtent(...placeOf(block, from), ...placeOf(block, to))
      }
    })
  })
  await check('justified break: the page holds the break, and the lines keep their look', async () => {
    const looks = await page.evaluate((count) => Array.from({ length: count }, (_, block) => {
      const root = document.querySelector(`[data-index="${block}"] [data-fast-doc-view-text-root]`), range = document.createRange()
      const lines = [...root.querySelectorAll('.justified-lines, .after-justified-lines')].map((box) => { range.selectNodeContents(box); return { width: Math.round(range.getBoundingClientRect().width), height: Math.round(box.getBoundingClientRect().height), of: Math.round(box.getBoundingClientRect().width) } })
      return { text: window.__rigText(block), height: Math.round(root.getBoundingClientRect().height), lines }
    }), PARAGRAPHS.length)
    log(`LOOKS ${JSON.stringify(looks)}`)
    const wrong = looks.filter((one, i) => one.text !== textOf(i))
    if (wrong.length) throw new Error(`the page's text: ${JSON.stringify(wrong)}`)
    const line = looks[1].lines[1].height
    if (looks[1].lines[0].height !== line) throw new Error(`a line more or less before the break: ${JSON.stringify(looks[1])}`)
    if (looks[6].lines[0].height !== line) throw new Error(`an empty line before the break has no height: ${JSON.stringify(looks[6])}`)
  })

  /** One act in paragraph `block` with [from, to) selected: the page and the file show `expected`; then Ctrl+Z, and all is as it was. */
  async function tryAct(block, from, to, act, expected, wrong, bold = null) {
    const what = { block, text: textOf(block), from, to, act }
    await page.evaluate(([block, from, to]) => window.__rigSelect(block, from, to), [block, from, to])
    await page.waitForTimeout(30)
    if (act.length === 1) await page.keyboard.type(act)
    else for (const key of act.split(' ')) await page.keyboard.press(key)
    await idle()
    const read = async () => readBody((await saveAndReadDocx(page, waitFor, file)).documentXml)
    const saved = await read()
    await page.waitForTimeout(60)
    const first = expected.length < 1 ? block : block + (expected.before ? -1 : 0)
    const wanted = expected.texts
    const inFile = saved.slice(first, first + wanted.length).map((one) => one.text)
    const shown = await page.evaluate(([first, count]) => Array.from({ length: count }, (_, i) => window.__rigText(first + i)), [first, wanted.length])
    if (JSON.stringify(inFile) !== JSON.stringify(wanted)) wrong.push({ ...what, why: 'the file', wanted, got: inFile })
    if (JSON.stringify(shown) !== JSON.stringify(wanted)) wrong.push({ ...what, why: 'the page', wanted, got: shown })
    if (bold !== null && saved[block].bold !== bold) wrong.push({ ...what, why: 'the bold letters', wanted: bold, got: saved[block].bold })
    const undone = async () => (await read()).every((one, i) => i < PARAGRAPHS.length && one.text === textOf(i) && one.bold === '')
    if (!saved.every((one, i) => i < PARAGRAPHS.length && one.text === textOf(i) && one.bold === '')) {
      await page.keyboard.press('Control+z')
      await idle()
      if (await undone()) return
      if (act.includes(' ')) { await page.keyboard.press('Control+z'); await idle(); if (await undone()) return }     // two keys may be two steps
      wrong.push({ ...what, why: 'not undone', got: (await read()).map((one) => one.text) })
      // the next act starts from the document as it was
      for (let tries = 0; tries < 4 && !await undone(); tries++) { await page.keyboard.press('Control+z'); await idle() }
      if (!await undone()) throw new Error(`not undone: ${JSON.stringify(wrong.slice(-3))}`)
    }
  }
  /**
   * A known fault of every paragraph that ends with a break, justified or not: the page draws no line after it, so the browser takes that place as the one before the
   * break, or as the next paragraph's. Counted apart: as many for the justified paragraph (and a Backspace after it) as for the same one not justified.
   */
  const isAtEndingBreak = ({ block, from, to, act }) => (textOf(block).endsWith('\n') && (to === textOf(block).length || act === 'Delete' && to === textOf(block).length - 1))
    || act === 'Backspace' && from === 0 && to === 0 && textOf(block - 1).endsWith('\n')
  const finish = (all, count) => {
    const known = all.filter(isAtEndingBreak), wrong = all.filter((one) => !isAtEndingBreak(one))
    const inJustified = known.filter((one) => PARAGRAPHS[one.block][1] !== 'not justified').length
    for (const one of [...wrong, ...known].slice(0, 30)) log(`WRONG ${JSON.stringify(one)}`)
    if (inJustified * 2 !== known.length) throw new Error(`at a break that ends the paragraph: ${inJustified} faults justified, ${known.length - inJustified} not`)
    if (wrong.length) throw new Error(`${wrong.length} faults in ${count}: ${JSON.stringify(wrong.slice(0, 3))}`)
    return `${count} acts${known.length ? `; ${known.length} faults at a break that ends a paragraph, justified or not, a known one` : ''}`
  }
  const BLOCKS = PARAGRAPHS.map((_, i) => i).filter((i) => PARAGRAPHS[i][1] !== null)
  await check('justified break: a letter typed at every place', async () => {
    const wrong = []
    let count = 0
    for (const block of BLOCKS) for (let at = 0, text = textOf(block); at <= text.length; at++, count++) await tryAct(block, at, at, 'X', { texts: [text.slice(0, at) + 'X' + text.slice(at)] }, wrong)
    return finish(wrong, count)
  }, 240_000)
  await check('justified break: Enter, Backspace and Delete at every place', async () => {
    const wrong = []
    let count = 0
    for (const block of BLOCKS) for (let at = 0, text = textOf(block); at <= text.length; at++, count += 3) {
      const isBeforeNote = PARAGRAPHS[block][0].indexOf('^') === at      // Delete takes the mark away: no letter goes
      await tryAct(block, at, at, 'Enter', { texts: [text.slice(0, at), text.slice(at)] }, wrong)
      await tryAct(block, at, at, 'Backspace', at === 0 ? { before: true, texts: [textOf(block - 1) + text] } : { texts: [text.slice(0, at - 1) + text.slice(at)] }, wrong)
      await tryAct(block, at, at, 'Delete', { texts: [at === text.length ? text + textOf(block + 1) : isBeforeNote ? text : text.slice(0, at) + text.slice(at + 1)] }, wrong)
    }
    return finish(wrong, count)
  }, 400_000)
  await check('justified break: a selection over the break made bold, typed over and deleted', async () => {
    const wrong = []
    let count = 0
    for (const block of BLOCKS) for (let from = 0, text = textOf(block); from < text.length; from++) for (let to = from + 1; to <= text.length; to += 2, count += 3) {
      const without = text.slice(0, from) + text.slice(to)
      await tryAct(block, from, to, 'Control+b', { texts: [text] }, wrong, text.slice(from, to))
      await tryAct(block, from, to, 'X', { texts: [text.slice(0, from) + 'X' + text.slice(to)] }, wrong)
      await tryAct(block, from, to, 'Delete', { texts: [without] }, wrong)
    }
    return finish(wrong, count)
  }, 600_000)
  await check('justified break: Shift+Enter at every place, and a letter after it', async () => {
    const wrong = []
    let count = 0
    for (const block of BLOCKS) for (let at = 0, text = textOf(block); at <= text.length; at++, count++) await tryAct(block, at, at, 'Shift+Enter X', { texts: [text.slice(0, at) + '\nX' + text.slice(at)] }, wrong)
    return finish(wrong, count)
  }, 240_000)
  await check('justified break: a copy over the break, and a find behind it', async () => {
    await page.evaluate(() => window.__rigSelect(1, 2, 7))
    await page.waitForTimeout(50)
    await page.keyboard.press('Control+c')
    let copied = null
    await waitFor('the copy', async () => (copied = await page.evaluate(() => navigator.clipboard.readText()))?.replace(/\r/g, '') === 'cd\nef', 5_000).catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(copied)}`) })
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await page.keyboard.press('Control+f')
    await page.locator(FIND_INPUT).first().fill('needle')
    await waitFor('one match', async () => (await page.evaluate(() => window.__fastDocViewTest.state())).search.matchCount === 1, 15_000)
    await page.waitForTimeout(400)
    await page.keyboard.press('Escape')
    const chosen = await page.evaluate(() => getSelection().toString())
    if (chosen !== 'needle') throw new Error(`the match closed on selects "${chosen}"`)
  })
}
