/**
 * `--find-expression` scenario of the hosted rig: Replace All in the real desktop host by an expression with groups, with the case kept, and over a
 * paragraph with a field and one with a note's mark: a match runs over them and takes them, one undo brings all back. An expression only the page's
 * engine reads finds and replaces the same way. Continuous and Pages view; the saved file keeps the field and the note that stayed.
 * Then an expression whose one match never ends: a Replace All is stopped by Escape with nothing changed, a find by a new expression, by an edit for as
 * long as the edit takes, and by closing the bar; a tab closed meanwhile waits for its Replace All, and asks before it stops one without an end.
 */
import path from 'node:path'
import { readDocx, saveAndReadDocx, writeDocxParts } from './docx-files.mjs'

const PARAGRAPHS = 400
/** What the bar and a waiting save tell (src/i18n/locales). */
const REPLACING = /Esc לעצירה|Esc to stop/, SAVE_WAITS = /השמירה ממתינה|The save waits/
/** Two words, one word in three cases, a number between two words, a note between two words. */
const PAIR = 3, CASES = 5, NUMBER = 7, NOTE = 9
const FIND_INPUT = '.fast-doc-view-main [data-test="find-input"]', REPLACE_INPUT = '.fast-doc-view-main [data-test="replace-input"]'

function writeDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', main = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const run = (content) => `<w:r>${content}</w:r>`
  const text = (value) => run(`<w:t xml:space="preserve">${value}</w:t>`)
  const mark = (kind) => run(`<w:fldChar w:fldCharType="${kind}"/>`)
  const content = {
    [PAIR]: text('ראשון שני'),
    [CASES]: text('word Word WORD'),
    [NUMBER]: `${text('איור ')}${mark('begin')}${run('<w:instrText xml:space="preserve"> SEQ Figure \\* ARABIC </w:instrText>')}${mark('separate')}${text('1')}${mark('end')}${text(' סוף')}`,
    [NOTE]: `${text('לפני')}<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="2"/></w:r>${text(' אחרי')}`,
  }
  const body = Array.from({ length: PARAGRAPHS }, (_, i) => `<w:p>${i === CASES ? '' : '<w:pPr><w:bidi/></w:pPr>'}${content[i] ?? text(`שורה ${i}`)}</w:p>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/footnotes.xml" ContentType="${type}.footnotes+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/footnotes" Target="footnotes.xml"/></Relationships>`,
    'word/footnotes.xml': `${head}<w:footnotes ${main}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r>${text(' הערה')}</w:p></w:footnote></w:footnotes>`,
    'word/document.xml': `${head}<w:document ${main}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
}

/** Its one match never ends in the paragraph ENDLESS, and is told by nothing beforehand (a reference, a digit that is no fixed text). */
const ENDLESS_MATCH = '(a+)+\\d\\1'
/** Before that paragraph more matches of "ab" than the page lists (19,999): the find ends before it, a Replace All does not. */
const LISTED = 10, ENDLESS = LISTED + 1, AFTER = ENDLESS + 1

function writeEndlessDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const texts = ['ab first', ...Array.from({ length: LISTED }, () => 'ab '.repeat(2100).trim()), `${'a'.repeat(60)}!`, 'last cd', ...Array.from({ length: 60 }, (_, i) => `line ${i}`)]
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${texts.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
}

export async function runFindExpression({ page, check, waitFor, root, consoleErrors }) {
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const file = path.join(root, 'find-expression.docx')
  writeDocument(file)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())

  /** The paragraph as it is drawn, its number and its note's mark too. */
  const textOf = (block) => page.evaluate((index) => {
    const row = [...document.querySelectorAll(`[data-index="${index}"], .paged-page:not([data-retiring]) .paged-block[data-block="${index}"]`)].find((one) => one.offsetParent !== null)
    if (!row) return null
    const textRoot = row.matches('[data-fast-doc-view-text-root]') ? row : row.querySelector('[data-fast-doc-view-text-root]') ?? row
    return textRoot.textContent.replace(/[\u200b\u200e\u200f]/g, '').replace(/\u00a0/g, ' ')
  }, block)
  async function shows(block, expected) {
    const began = Date.now()
    let last = null
    await waitFor(`"${expected}" in paragraph ${block}`, async () => (last = await textOf(block)) === expected, 10_000, 20).catch((e) => { throw new Error(`${e.message}: drawn "${last}"`) })
    return Date.now() - began
  }
  const idle = () => waitFor('the edits taken in', async () => (await state())?.editorIdle !== false, 30_000)
  const setToggle = async (name, on) => {
    const button = page.locator(`.fast-doc-view-main [data-test="${name}"]`).first()
    if ((await button.getAttribute('aria-pressed') === 'true') !== on) await button.click()
  }
  /** Looks for it and waits for the count. */
  async function find(query, count, { isRegex = true, preserveCase = false } = {}) {
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await page.keyboard.press('Control+h')
    await page.locator(FIND_INPUT).first().waitFor({ timeout: 5_000 })
    await setToggle('find-regex', isRegex)
    await setToggle('replace-preserve-case', preserveCase)
    await page.locator(FIND_INPUT).first().fill(query)
    let last = null
    await waitFor(`${count} matches of ${query}`, async () => { last = (await state()).search; return last.resultsQuery === query && !last.isSearching && last.matchCount === count }, 15_000)
      .catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(last)}`) })
  }
  /** Replaces all of it, sees the paragraph, and takes it back with one Ctrl+Z; the ms until the new text was drawn. */
  async function replacedAndBack(block, by, expected) {
    const before = await textOf(block)
    await page.locator(REPLACE_INPUT).first().fill(by)
    await page.locator('.fast-doc-view-main [data-test="replace-all"]').click()
    const ms = await shows(block, expected)
    await idle()
    await page.keyboard.press('Escape')
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await page.keyboard.press('Control+z')
    await shows(block, before)
    await idle()
    return ms
  }

  await check('find by an expression: a document with a field and a note open for editing', async () => {
    await page.evaluate((p) => {
      const name = p.split(/[\\/]/).pop()
      window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
    }, file)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 90_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
    await waitFor('editing', async () => await page.locator('[contenteditable="true"]:has([data-fast-doc-view-text-root]):visible').count() > 0, 30_000)
    await idle()
    return `${(await state()).blockCount} blocks`
  }, 180_000)

  for (const pages of [false, true]) {
    const view = pages ? 'Pages view' : 'continuous view'
    await check(`find by an expression: ${view}, groups, the case kept, a field and a note's mark inside the match`, async () => {
      await page.evaluate((p) => window.__fastDocViewTest.setPagesView(p), pages)
      await waitFor(`the ${view}`, async () => {
        const shown = await page.evaluate(() => window.__fastDocViewTest.pagesState())
        return pages ? (shown?.mountedPages ?? 0) > 0 : shown === null
      }, 60_000)
      await shows(NUMBER, 'איור 1 סוף')
      const times = []
      await find('(ראשון) (שני)', 1)
      times.push(await replacedAndBack(PAIR, '$2 - $1', 'שני - ראשון'))
      await find('word', 3, { isRegex: false, preserveCase: true })
      times.push(await replacedAndBack(CASES, 'other', 'other Other OTHER'))
      // no match across the number; one over it takes it, and none of it is in the group's text
      await find('איור  סוף', 0)
      await find('איור.*(סוף)', 1)
      times.push(await replacedAndBack(NUMBER, '$1', 'סוף'))
      // beside the number: it stays
      await find('איור ', 1)
      times.push(await replacedAndBack(NUMBER, 'ציור ', 'ציור 1 סוף'))
      await find('לפני.*אחרי', 1)
      times.push(await replacedAndBack(NOTE, '[$&]', '[לפני אחרי]'))
      // a Unicode property: what it stands for is told to the service
      await find('\\p{Script=Hebrew}+ (?=שני)', 1)
      times.push(await replacedAndBack(PAIR, 'x', 'xשני'))
      // what only the page's engine reads: a group inside a repeated part
      await find('(?:(ר)אשון )+', 1)
      times.push(await replacedAndBack(PAIR, 'x', 'xשני'))
      // a line end, found and replaced over paragraphs: joined, and split at one put in; a text over two lines, no expression
      await find('שורה 19\\n+שורה (20)', 1)
      times.push(await replacedAndBack(19, '$1-19', '20-19'))
      await find('(שורה 19)\\n', 1)
      times.push(await replacedAndBack(20, '$1\\nx\\n', 'x'))
      await find('שורה 2[1-4]\\n', 4)
      times.push(await replacedAndBack(21, '', 'שורה 25'))
      return `drawn after ${times.join(', ')} ms`
    }, 180_000)
  }

  await check('find by an expression: the saved file keeps the number and the note beside a replace', async () => {
    await find('(איור|לפני)', 2)
    await page.locator(REPLACE_INPUT).first().fill('<$1>')
    await page.locator('.fast-doc-view-main [data-test="replace-all"]').click()
    await shows(NUMBER, '<איור> 1 סוף')
    await idle()
    await page.keyboard.press('Escape')
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    const saved = await saveAndReadDocx(page, waitFor, file)
    if (!saved.documentXml.includes('&lt;איור')) throw new Error('the new text is not in the file')
    if (saved.documentXml.split('SEQ Figure').length !== 2 || saved.documentXml.split('<w:footnoteReference ').length !== 2 || !saved.footnotesXml.includes('הערה')) throw new Error('the field or the note is not in the file')
    return 'both there'
  }, 60_000)

  // ── a match without an end ──
  const typeFind = (query) => page.locator(FIND_INPUT).first().fill(query)
  const searchState = async () => (await state()).search
  const pause = (ms) => page.waitForTimeout(ms)
  const replaceAllButton = page.locator('.fast-doc-view-main [data-test="replace-all"]').first()
  const isReplacing = async () => await replaceAllButton.getAttribute('aria-disabled') === 'true'
  /** The ms until `done`, `limit` at most: what is stopped goes at once. */
  async function atOnce(what, done, limit = 1000) {
    const began = Date.now()
    await waitFor(what, done, 5_000, 20)
    const ms = Date.now() - began
    if (ms > limit) throw new Error(`${what}: after ${ms} ms`)
    return ms
  }

  /** The endless document opened, and in editing. */
  async function open(file) {
    await page.evaluate((p) => {
      const name = p.split(/[\\/]/).pop()
      window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
    }, file)
    await waitFor('the document', async () => { const s = await state(); return s?.isIndexComplete && s.blockCount === AFTER + 62 }, 90_000)
    // (a file that was being edited when it was closed is opened so)
    const pen = page.locator('[data-test="edit-file-enable"]:visible')
    const isEditing = async () => await page.locator('[contenteditable="true"]:has([data-fast-doc-view-text-root]):visible').count() > 0
    await waitFor('the pen, or editing', async () => await isEditing() || await pen.count() > 0, 15_000)
    if (!await isEditing()) await pen.click({ timeout: 15_000 })
    await waitFor('editing', isEditing, 30_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await shows(0, 'ab first')
  }

  await check('find by an expression without an end: Escape stops a Replace All at work, nothing changed', async () => {
    const endless = path.join(root, 'find-endless.docx')
    writeEndlessDocument(endless)
    await open(endless)
    await idle()
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await page.keyboard.press('Control+h')
    await page.locator(FIND_INPUT).first().waitFor({ timeout: 5_000 })
    // (with the case aside the page's own engine reads a reference: it cannot be stopped)
    await setToggle('find-match-case', true)
    await setToggle('find-regex', true)
    await setToggle('replace-preserve-case', false)
    const query = `${ENDLESS_MATCH}|ab`
    await typeFind(query)
    await waitFor('as many matches as are listed', async () => { const s = await searchState(); return s.resultsQuery === query && !s.isSearching && s.matchCount === 19_999 }, 15_000)
    await page.locator(REPLACE_INPUT).first().fill('x')
    await replaceAllButton.click()
    await pause(3000)      // past the first look of the service's engine (2 s)
    if (!await isReplacing()) throw new Error('the Replace All is over: nothing to stop')
    await page.keyboard.press('Escape')
    const ms = await atOnce('the Replace All stopped', async () => !await isReplacing())
    await page.getByText(/ההחלפה נעצרה|Replace was stopped/).first().waitFor({ timeout: 3_000 })
    if (await page.locator(FIND_INPUT).first().isHidden()) throw new Error('the find bar closed')
    await pause(500)
    await shows(0, 'ab first')
    if ((await searchState()).matchCount !== 19_999) throw new Error(`the matches are gone: ${JSON.stringify(await searchState())}`)
    // the document is as free as before: another one is made, and taken back by one undo
    await find('first', 1)
    await replacedAndBack(0, 'second', 'ab second')
    return `stopped after ${ms} ms`
  }, 180_000)

  await check('find by an expression without an end: a new expression, an edit and closing the bar do not wait for it', async () => {
    const endless = async () => {
      await typeFind(ENDLESS_MATCH)
      await pause(1500)
      if (!(await searchState()).isSearching) throw new Error('the endless search is over')
      const told = await page.locator('.fast-doc-view-main [data-test="find-count"]').first().textContent()
      if (!/\.\.\./.test(told)) throw new Error(`the bar does not tell that it searches: "${told}"`)
    }
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await page.keyboard.press('Control+h')
    await page.locator(FIND_INPUT).first().waitFor({ timeout: 5_000 })
    await endless()
    await typeFind('la(st) cd')
    const next = await atOnce('the next expression found', async () => { const s = await searchState(); return !s.isSearching && s.resultsQuery === 'la(st) cd' && s.matchCount === 1 })
    await shows(AFTER, 'last cd')
    await endless()
    await page.locator(`[data-index="${AFTER}"] [data-fast-doc-view-text-root], [data-index="${AFTER}"][data-fast-doc-view-text-root]`).first().click()
    await page.keyboard.press('End')
    await page.keyboard.type('q')
    await shows(AFTER, 'last cdq')
    const edited = await atOnce('the letter taken in', async () => (await state())?.editorIdle !== false)
    await pause(500)
    if (!(await searchState()).isSearching) throw new Error('not searched on after the edit')
    await page.keyboard.press('Escape')
    const closed = await atOnce('the find over', async () => !(await searchState()).isSearching && await page.locator(FIND_INPUT).first().isHidden())
    await page.keyboard.press('Control+z')
    await shows(AFTER, 'last cd')
    await idle()
    return `the next one found after ${next} ms, the edit in after ${edited} ms, closed after ${closed} ms`
  }, 120_000)

  const tabOf = (file) => page.evaluate((p) => window.__khTest.tabStore.tabs.find((one) => one.localFilePath === p)?.id ?? null, file)
  const answer = (which) => page.locator(`.dlg-btn[data-answer="${which}"]:visible`)
  /** The endless document's Replace All, running. */
  async function replaceForEver() {
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await page.keyboard.press('Control+h')
    await page.locator(FIND_INPUT).first().waitFor({ timeout: 5_000 })
    const query = `${ENDLESS_MATCH}|ab`
    await typeFind(query)
    await waitFor('as many matches as are listed', async () => { const s = await searchState(); return s.resultsQuery === query && !s.isSearching && s.matchCount === 19_999 }, 15_000)
    await page.locator(REPLACE_INPUT).first().fill('x')
    await replaceAllButton.click()
    await waitFor('the Replace All at work', isReplacing, 5_000, 20)
  }

  await check('a Replace All without an end: closing the bar and the tab wait for it, a save says so, and the close asks before it stops it', async () => {
    const file = path.join(root, 'find-endless.docx'), tab = await tabOf(file)
    await replaceForEver()
    await page.locator('.fast-doc-view-main [data-test="find-close"]').first().click()
    await page.keyboard.press('Control+s')
    await page.getByText(REPLACING).first().waitFor({ timeout: 3_000 })
    await page.getByText(SAVE_WAITS).first().waitFor({ timeout: 3_000 })
    await page.evaluate((id) => window.__khTest.tabStore.closeTab(id, false, true), tab)
    await answer('cancel').click({ timeout: 5_000 })
    await pause(500)
    if (await tabOf(file) !== tab || !await isReplacing()) throw new Error('cancelled, but the tab or the Replace All is gone')
    await page.evaluate((id) => window.__khTest.tabStore.closeTab(id, false, true), tab)
    await answer('confirm').click({ timeout: 5_000 })
    const closed = await atOnce('the tab closed', async () => await tabOf(file) === null, 1500)      // (half a second of it is the pause after an answer)
    const began = Date.now()
    await open(file)
    return `closed ${closed} ms after the answer, open for editing again after ${Date.now() - began} ms`
  }, 120_000)

  await check('a Replace All without an end behind a Next that waits for it, its page gone to a new tab: the close still finds it, asks and stops it', async () => {
    const file = path.join(root, 'find-endless.docx'), tab = await tabOf(file)
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await page.keyboard.press('Control+h')
    await page.locator(FIND_INPUT).first().waitFor({ timeout: 5_000 })
    await typeFind(ENDLESS_MATCH)
    await page.keyboard.press('Enter')
    await pause(300)
    await page.evaluate(() => document.querySelector('.fast-doc-view-main [data-test="replace-all"]').click())
    await page.getByText(REPLACING).first().waitFor({ timeout: 3_000 })
    await page.keyboard.press('Escape')      // both stopped
    await atOnce('both stopped', async () => !await page.getByText(REPLACING).first().isVisible())
    await page.keyboard.press('Escape')
    await replaceForEver()
    const other = await page.evaluate(() => window.__khTest.tabStore.openTab({ route: '/settings', title: 'other' }).id)
    await pause(300)
    await page.evaluate((id) => window.__khTest.tabStore.closeTab(id, false, true), tab)
    await answer('confirm').click({ timeout: 5_000 })
    const closed = await atOnce('the tab closed', async () => await tabOf(file) === null, 1500)      // (half a second of it is the pause after an answer)
    if (other !== tab) await page.evaluate((id) => window.__khTest.tabStore.closeTab(id, false, true), other)
    await open(file)
    return `${other === tab ? 'one tab' : 'a new tab'}, closed ${closed} ms after the answer`
  }, 120_000)

  await check('a tab closed right after Replace All is pressed: the Replace All is finished, then the close asks to save it', async () => {
    const file = path.join(root, 'find-endless.docx')
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    await page.keyboard.press('Control+h')
    await page.locator(FIND_INPUT).first().waitFor({ timeout: 5_000 })
    await typeFind('a(b)')
    await waitFor('the matches', async () => { const s = await searchState(); return s.resultsQuery === 'a(b)' && !s.isSearching && s.matchCount > 0 }, 15_000)
    await page.locator(REPLACE_INPUT).first().fill('<$1>')
    await page.evaluate((id) => {
      document.querySelector('.fast-doc-view-main [data-test="replace-all"]').click()
      window.__khTest.tabStore.closeTab(id, false, true)
    }, await tabOf(file))
    await answer('extra').click({ timeout: 10_000 })
    await waitFor('the tab closed', async () => await tabOf(file) === null, 15_000)
    const { paragraphs } = readDocx(file)
    if (paragraphs[0] !== '<b> first' && paragraphs[0] !== '&lt;b&gt; first') throw new Error(`the file has "${paragraphs[0]}"`)
    if (paragraphs.some((text) => /ab/.test(text))) throw new Error('a match is left in the file')
    return `${paragraphs.length} paragraphs, none left`
  }, 60_000)

  await check('find by an expression: no console errors', async () => {
    const errors = consoleErrors.filter((e) => !/ResizeObserver loop completed|no seforim database is configured|no spell checking dictionary/.test(e))
    if (errors.length) throw new Error(errors.join(' | '))
    return 'none'
  })
}
