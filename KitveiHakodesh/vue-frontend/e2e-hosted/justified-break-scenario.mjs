/**
 * `--justified-break` scenario of the hosted rig: a justified paragraph with manual line breaks (Shift+Enter). Its lines before the last break are drawn stretched, in a box
 * of their own (FastDocView DocxBlockHtmlRenderer, justified-lines), and the break must stay one character of the text the editor counts: every key at every place around
 * it, a selection over it, a copy and a find behind it, held against the saved file; and the lines' look.
 */
import path from 'node:path'
import { saveAndReadDocx, writeDocxParts } from './docx-files.mjs'

/**
 * '\n': a manual break; '^': a note's mark (no character of the text). [text, properties beside justified; null: left out of the keys], and the same not justified, to compare;
 * then the runs' properties and the paragraph mark's.
 */
const PARAGRAPHS = [['before', null], ['abcd\nefgh', ''], ['ab\ncd\nef', ''], ['אבגד\nהוזח', '<w:bidi/>'], ['ab\ncd^ef', ''], ['abcd\n', ''], ['\nabcd', ''], ['ab\n\ncd', '<w:ind w:firstLine="720"/>'], ['ab\nneedle', ''], ['after', null],
  ...['\nabcd', 'abcd\n', 'ab\n\ncd', '\n', 'ab\nc'].map((text) => [text, 'not justified']),
  ['abcd\n', 'not justified', '<w:sz w:val="40"/>'], ['abcd\n', '', '<w:sz w:val="40"/>'], ['abcd\n', 'not justified', '', '<w:sz w:val="60"/>'], ['ab\nc', 'not justified', '<w:sz w:val="40"/>', '<w:sz w:val="40"/>'], ['end', null]]
const FIND_INPUT = '.fast-doc-view-main [data-test="find-input"]'
const textOf = (index) => PARAGRAPHS[index][0].replace('^', '')

function writeDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', main = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const inside = (text, look = '') => text.split(/([\n^])/).filter(Boolean).map((one) => one === '\n' ? `<w:r><w:rPr>${look}</w:rPr><w:br/></w:r>` : one === '^' ? '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="2"/></w:r>' : `<w:r><w:rPr>${look}</w:rPr><w:t>${one}</w:t></w:r>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/footnotes.xml" ContentType="${type}.footnotes+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/footnotes" Target="footnotes.xml"/></Relationships>`,
    'word/footnotes.xml': `${head}<w:footnotes ${main}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t>note</w:t></w:r></w:p></w:footnote></w:footnotes>`,
    'word/document.xml': `${head}<w:document ${main}><w:body>${PARAGRAPHS.map(([text, more, look, mark]) => `<w:p><w:pPr>${more === null || more === 'not justified' ? '' : `${more}<w:jc w:val="both"/>`}${mark ? `<w:rPr>${mark}</w:rPr>` : ''}</w:pPr>${inside(text, look)}</w:p>`).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`,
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
      const row = window.__rigRow = (block) => document.querySelector(`[data-index="${block}"] [data-fast-doc-view-text-root], .paged-block[data-block="${block}"][data-fast-doc-view-text-root]`)
      /** The text's nodes: letters, and a break as one character; a note's mark is none. */
      const nodesOf = (root) => { const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT), all = []
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeName === 'BR' && !n.classList.contains('last-line') || n.nodeType === 3 && n.length > 0 && !n.parentElement.closest('[data-note-id], .note-ref, sup')) all.push(n)
        return all }
      window.__rigText = (block) => nodesOf(row(block)).map((n) => n.nodeName === 'BR' ? '\n' : n.data).join('').replace(/\u200b/g, '')
      const placeOf = (block, offset) => {
        const nodes = nodesOf(row(block))
        for (const [i, n] of nodes.entries()) {
          if (n.nodeName !== 'BR') { if (offset <= n.length) return [n, offset]; offset -= n.length; continue }
          if (offset === 0) return [n.parentNode, [...n.parentNode.childNodes].indexOf(n)]
          offset--
          const line = offset === 0 && !nodes[i + 1] ? row(block).querySelector('br.last-line') : null
          if (line) return [line.parentNode, [...line.parentNode.childNodes].indexOf(line)]
          if (offset === 0 && !nodes[i + 1]) return [n.parentNode, [...n.parentNode.childNodes].indexOf(n) + 1]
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
    const heights = Object.fromEntries(looks.map((one, i) => [`${JSON.stringify(PARAGRAPHS[i][0])}${PARAGRAPHS[i].slice(1).join('|')}`, one.height]))
    log(`HEIGHTS ${JSON.stringify(heights)}`)
    const of = (text, ...more) => looks[PARAGRAPHS.findIndex((one) => one[0] === text && more.every((part, i) => one[i + 1] === part))].height
    // a break that ends the paragraph has an empty line after it, as high as the paragraph's mark
    for (const [text, more] of [['abcd\n', ''], ['abcd\n', 'not justified'], ['\n', 'not justified']]) if (of(text, more) !== 2 * line) throw new Error(`no empty last line: ${JSON.stringify(heights)}`)
    // its height is the mark's, whatever the break's run is: 20 pt letters over an 11 pt mark, 11 pt letters over a 30 pt one (the view's own line height is only for paragraphs of one size)
    const scale = line / (11 * 1.6), wanted = (letters, mark) => (letters + mark) * 1.15 * scale
    for (const [more, high] of [[['not justified', '<w:sz w:val="40"/>'], wanted(20, 11)], [['', '<w:sz w:val="40"/>'], wanted(20, 11)], [['not justified', '', '<w:sz w:val="60"/>'], wanted(11, 30)]])
      if (Math.abs(of('abcd\n', ...more) - high) > 1.5) throw new Error(`the last line is not as high as the mark, ${high}: ${JSON.stringify(heights)}`)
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
  const finish = (wrong, count) => {
    for (const one of wrong.slice(0, 30)) log(`WRONG ${JSON.stringify(one)}`)
    if (wrong.length) throw new Error(`${wrong.length} faults in ${count}: ${JSON.stringify(wrong.slice(0, 3))}`)
    return `${count} acts`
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
  await check('justified break: the line after the last break is reached by keys and the mouse, in both views, and takes the look of the break', async () => {
    const wrong = []
    let count = 0
    for (const isPages of [false, true]) {
      await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), isPages)
      await waitFor('the view', () => page.evaluate(([on, block]) => !!window.__rigRow(block) && !!window.__rigRow(block).closest('.paged-page') === on, [isPages, BLOCKS.at(-1)]), 30_000)
      await page.waitForTimeout(500)
      for (const block of BLOCKS.filter((one) => textOf(one).endsWith('\n') && textOf(one).length > 1)) for (const way of ['ArrowRight', 'ArrowDown', 'click', 'ArrowLeft from the next']) {
        count++
        const text = textOf(block)
        await page.evaluate(([block, at, next]) => { window.__rigRow(block).scrollIntoView({ block: 'center' }); next ? window.__rigSelect(block + 1, 0, 0) : window.__rigSelect(block, at, at) }, [block, text.length - 1, way.includes('next')])
        await page.waitForTimeout(60)
        if (way === 'click') {
          const box = await page.evaluate((block) => { const { left, right, bottom } = window.__rigRow(block).getBoundingClientRect(); return { x: (left + right) / 2, y: bottom - 5 } }, block)
          await page.mouse.click(box.x, box.y)
        } else await page.keyboard.press(way.split(' ')[0])
        await page.waitForTimeout(60)
        // drawn at the key, before the service has the edit
        await page.evaluate((block) => {
          window.__fdvEditGate = new Promise((go) => { window.__rigAnswer = go })
          window.__rigFirst = null
          addEventListener('keydown', () => requestAnimationFrame(() => { window.__rigFirst = window.__rigText(block) }), { capture: true, once: true })
        }, block)
        await page.keyboard.type('X')
        await page.waitForTimeout(40)
        const first = await page.evaluate(() => { window.__fdvEditGate = undefined; window.__rigAnswer(); return window.__rigFirst })
        await idle()
        await page.waitForTimeout(80)
        const shown = await page.evaluate((block) => {
          const texts = [...window.__rigRow(block).querySelectorAll('*')].flatMap((one) => [...one.childNodes]).filter((one) => one.nodeType === 3 && /[a-zX]/.test(one.data))
          return { text: window.__rigText(block), isStretched: texts.at(-1)?.parentElement.closest('.justified-lines') != null, sizes: [...new Set(texts.map((one) => getComputedStyle(one.parentElement).fontSize))] }
        }, block)
        if (first !== text + 'X' || shown.text !== text + 'X' || shown.isStretched || shown.sizes.length !== 1) wrong.push({ block, isPages, way, first, shown })
        for (let tries = 0; tries < 4 && await page.evaluate((block) => window.__rigText(block), block) !== text; tries++) { await page.keyboard.press('Control+z'); await idle(); await page.waitForTimeout(80) }
        const back = readBody((await saveAndReadDocx(page, waitFor, file)).documentXml)
        if (!back.every((one, i) => i >= PARAGRAPHS.length || one.text === textOf(i))) throw new Error(`not undone: ${JSON.stringify([block, way, back.map((one) => one.text)])}`)
      }
    }
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('the rows', () => page.evaluate((count) => document.querySelectorAll('[data-index] [data-fast-doc-view-text-root]').length >= count, PARAGRAPHS.length), 30_000)
    return finish(wrong, count)
  }, 240_000)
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
