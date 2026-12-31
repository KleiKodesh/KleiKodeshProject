/**
 * `file-changed` scenario of both rigs: a file open for editing is written by another program while the caret stands in it; then letters are typed, slowly and at once. They all go in the
 * paragraph the caret was in, wherever that is now, or none does and the user is told that they were not written; never in another one. With unsaved edits the user is asked at Ctrl+S and takes
 * the other program's version (VS Code: a file read again comes as edits between the lines that are
 * the same at its start and its end, modelService.ts updateModel, _computeEdits, and the cursor is tracked through them).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readDocx, writeDocxParts } from './docx-files.mjs'
import { inWindowOfApp } from './windows-of-app.mjs'

const NOT_WRITTEN = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'i18n', 'locales', 'he', 'notebooks.json'), 'utf8')).changedMeanwhile
const WAS = ['alfa', 'beta', 'gama one', 'delta two', 'same', 'same', 'zeta'], AT = 3
/** `at`: the caret's paragraph and letters before it; `now`: the file after the other program; `right`: the file after Q and R; null: they are in no paragraph, and told. */
/** What was done before, and the letters' time apart. `unsaved`: a letter typed in the first paragraph, not saved: asked at Ctrl+S, the file's version taken. */
const WAYS = [{ name: '', gap: 700 }, { name: ', a letter typed and saved before', isTyped: true, gap: 700 }, { name: ', letters fast', gap: 120 }, { name: ', letters at once', gap: 0 }, { name: ', an edit not saved', isUnsaved: true, gap: 700 },
  // (with nothing unsaved the page reads the file again by itself, some 300 ms after the change: useFastDocViewFileWatch.ts)
  { name: ', read again before the letters', isReadFirst: true, gap: 700 }, { name: ', letters as it is read again', isAsRead: true, gap: 0 },
  { name: ', a letter taken back, read again before the letters', isTakenBack: true, isReadFirst: true, gap: 700 }, { name: ', a letter taken back, letters fast', isTakenBack: true, gap: 120 }]
const CASES = [
  { name: 'a paragraph above', now: ['new', ...WAS], right: ['new', 'alfa', 'beta', 'gama one', 'delQRta two', 'same', 'same', 'zeta'] },
  { name: 'a paragraph above and one below', now: ['new', ...WAS, 'last'], right: null },
  { name: 'a paragraph gone above', now: WAS.slice(1), right: ['beta', 'gama one', 'delQRta two', 'same', 'same', 'zeta'] },
  { name: 'a paragraph below', now: [...WAS, 'last'], right: ['alfa', 'beta', 'gama one', 'delQRta two', 'same', 'same', 'zeta', 'last'] },
  { name: 'its own words changed, before the caret', now: WAS.map((one) => one === 'delta two' ? 'my delta two' : one), right: WAS.map((one) => one === 'delta two' ? 'my delQRta two' : one) },
  { name: 'its paragraph gone', now: WAS.filter((one) => one !== 'delta two'), right: null },
  { name: 'one of two alike, a paragraph above', at: 4, now: ['new', ...WAS], right: ['new', 'alfa', 'beta', 'gama one', 'delta two', 'samQRe', 'same', 'zeta'] },
  { name: 'nothing changed in it, saved again', now: WAS, right: WAS.map((one) => one === 'delta two' ? 'delQRta two' : one) },
]

export async function runFileChanged({ page, check, waitFor, root, log, connectAgain }) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const write = (file, texts) => writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${texts.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
  })
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  /** Before the view is set: the page takes up its tab's own view as it comes (FastDocViewPage.vue, openingLook), after its editor says it is idle, and a view set sooner is gone again. */
  const isDrawn = () => waitFor('its text drawn', () => page.evaluate(() => [...document.querySelectorAll('[contenteditable="true"] [data-fast-doc-view-text-root]')].some((one) => one.offsetParent !== null)), 30_000)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  for (const [index, { name, at = AT, now, right }] of CASES.entries()) for (const [way, { name: how, isTyped, isUnsaved, isReadFirst, isAsRead, isTakenBack, gap }] of WAYS.entries()) await check(`file changed: ${name}${how}`, async () => {
    const file = path.join(root, `file-changed-${index}-${way}.docx`)
    write(file, WAS)
    await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
    await isDrawn()
    await waitFor('the messages of the check before gone', () => page.evaluate(() => { document.querySelector('.toast-text')?.click(); return !document.querySelector('.toast-text') }), 15_000)
    await page.evaluate(() => {
      window.__fastDocViewTest.setPagesView(false)
      window.__told = []
      // (a message put in place of another one: its text alone changes)
      window.__toldBy ??= new MutationObserver((records) => { for (const { type, target, addedNodes } of records) for (const node of type === 'characterData' ? [target] : addedNodes) {
        const text = ((node.nodeType === Node.TEXT_NODE ? node.parentElement?.closest('.toast-text') : node.querySelector?.('.toast-text') ?? node.closest?.('.toast-text')))?.textContent
        if (text) window.__told.push(text.trim())
      } })
      window.__toldBy.observe(document.body, { childList: true, subtree: true, characterData: true })
    })
    const roots = page.locator('[data-index]:visible [data-fast-doc-view-text-root]')
    await waitFor('the rows', async () => (await roots.count()) >= WAS.length, 30_000)
    if (isUnsaved) {
      await page.locator('[data-index="0"]:visible [data-fast-doc-view-text-root]').first().click({ position: { x: 3, y: 5 } })
      await page.keyboard.press('Home')
      await page.keyboard.press('x')
      await waitFor('the letter in the edits', async () => (await state())?.editorIdle === true && !(await state()).unacknowledgedDraws, 20_000)
    }
    await page.locator(`[data-index="${at}"]:visible [data-fast-doc-view-text-root]`).first().click({ position: { x: 3, y: 5 } })
    await page.keyboard.press('Home')
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
    if (isTakenBack) {      // (a letter and its undo: nothing to save, the steps are there)
      await page.keyboard.press('x')
      await page.keyboard.press('Control+z')
      await waitFor('it is taken back', async () => (await state())?.editorIdle === true && !(await state()).unacknowledgedDraws, 20_000)
    }
    if (isTyped) {      // (a letter typed and taken out again: the text as it was, the caret where typing left it)
      await page.keyboard.press('x')
      await page.keyboard.press('Backspace')
      await page.keyboard.press('Control+s')
      await waitFor('the save', async () => (await state())?.isSaved === true, 20_000)
    }
    await page.waitForTimeout(400)
    write(file, now)
    await page.waitForTimeout(isAsRead ? 300 + 15 * index : 400)
    if (isReadFirst && now !== WAS) await waitFor('the new text by itself', async () => JSON.stringify(await roots.allTextContents()) === JSON.stringify(now) && (await state())?.editorIdle === true, 20_000)
    if (isUnsaved) {
      const asked = page.waitForEvent('dialog', { timeout: 20_000 })
      const pressed = page.keyboard.press('Control+s')      // (not awaited first: the question may be up before the key's end, and holds the page)
      await (await asked).dismiss()      // (the file's version is taken)
      await pressed
      await waitFor('that version shown', async () => { const shown = await roots.allTextContents(); return JSON.stringify(shown) === JSON.stringify(now) && (await state())?.editorIdle === true }, 20_000)
    }
    const keys = right ? ['Q', 'R'] : ['Q', 'R', 'S']
    for (const key of keys) { await page.keyboard.press(key); if (gap) await page.waitForTimeout(gap) }
    await waitFor('the edits made', async () => { const one = await state(); return one?.editorIdle === true && !one.editorPendingInputs && !one.unacknowledgedDraws }, 60_000)
    await page.keyboard.press('Control+s')
    await waitFor('the save', async () => (await state())?.isSaved === true, 20_000).catch(() => {})
    await page.waitForTimeout(500)
    const inFile = readDocx(file).paragraphs, shown = await roots.allTextContents(), told = await page.evaluate(() => window.__told)
    log(`${name}: file ${JSON.stringify(inFile)}, told ${JSON.stringify(told)}`)
    const wanted = right ?? now
    if (JSON.stringify(inFile) !== JSON.stringify(wanted) || JSON.stringify(shown) !== JSON.stringify(wanted)) throw new Error(`wanted ${JSON.stringify(wanted)}, the file ${JSON.stringify(inFile)}, the page ${JSON.stringify(shown)}, told ${JSON.stringify(told)}`)
    if (told.includes(NOT_WRITTEN) !== !right) throw new Error(`the letters are ${right ? 'in the text' : 'in no paragraph'}, told ${JSON.stringify(told)}`)
    return right ? inFile.find((text) => text.includes('R')) : 'none, told'
  }, 120_000)

  // the paragraph's text comes slowly: what is typed before it is there waits, and Ctrl+S behind it
  const BEHIND = [
    { name: 'a letter', keys: ['Q'], right: ['Qdelta two'] }, { name: 'two letters', keys: ['Q', 'R'], right: ['QRdelta two'] }, { name: 'a letter, an arrow, a letter', keys: ['Q', 'ArrowRight', 'R'], right: ['QdRelta two'] },
    { name: 'Enter and a letter', keys: ['Enter', 'Q'], right: ['', 'Qdelta two'] }, { name: 'a letter selected, bold', keys: ['Shift+ArrowRight', 'Control+b'], right: ['delta two'], isBold: true },
  ]
  await check('file changed: Ctrl+S behind keys that wait for the paragraph\'s text', async () => {
    await page.evaluate(() => {
      const real = window.fetch, asks = (body) => { try { return new TextDecoder('latin1').decode(body).includes('fastDocViewParagraphText') } catch { return false } }
      window.fetch = async (input, init) => { if (window.__slowText && asks(init?.body)) { window.__asked++; await new Promise((go) => setTimeout(go, window.__slowText)) } return real(input, init) }
    })
    const wrong = []
    for (const pages of [false, true]) for (const [index, { name, keys, right, isBold }] of BEHIND.entries()) {
      const file = path.join(root, `file-saved-${pages ? 'pages' : 'flow'}-${index}.docx`)
      write(file, WAS)
      await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
      await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
      await isDrawn()
      await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), pages)
      const row = page.locator('[data-fast-doc-view-text-root]:visible').filter({ hasText: 'delta two' }).first()
      await row.waitFor()
      await waitFor('the view still', async () => (await state())?.editorIdle === true, 20_000)
      await page.waitForTimeout(400)
      await page.evaluate(() => { window.__slowText = 600; window.__asked = 0 })
      await row.click({ position: { x: 1, y: 6 } })
      for (const key of keys) await page.keyboard.press(key)
      await page.keyboard.press('Control+s')
      let saved
      await waitFor('the save', async () => { try { saved = readDocx(file) } catch { return false } return (await state())?.isSaved === true }, 15_000).catch(() => {})
      const asked = await page.evaluate(() => { window.__slowText = 0; return window.__asked })
      const wanted = WAS.flatMap((one) => one === 'delta two' ? right : one), what = `${pages ? 'Pages' : 'continuous'}, ${name}`
      if (JSON.stringify(saved?.paragraphs) !== JSON.stringify(wanted)) wrong.push(`${what}: ${JSON.stringify(saved?.paragraphs)}`)
      if (isBold && !/<w:b\/>/.test(saved?.documentXml ?? '')) wrong.push(`${what}: not bold`)
      if (asked === 0) wrong.push(`${what}: no text was asked for, nothing waited`)
    }
    if (wrong.length) throw new Error(wrong.join('; '))
    return `${2 * BEHIND.length} of them`
  }, 170_000)

  for (const isTakenBack of [false, true]) await check(`file changed: read in a window of its own, edited in a tab${isTakenBack ? ', a letter taken back before' : ''}: both follow, and our own save is no such change`, async () => {
    const file = path.join(root, `file-changed-two-${isTakenBack}.docx`)
    write(file, WAS)
    const open = () => page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); return window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p, windowKey: '' }).id }, file)
    const rowsOf = (where) => where.evaluate(() => [...document.querySelectorAll('[data-index] .fast-doc-view-block-text, .paged-page:not([data-retiring]) .paged-block[data-block]')].filter((one) => one.offsetParent !== null).map((one) => one.textContent.replace(/\u200b/g, '').trim()))
    const reads = await open()
    await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
    await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), false)      // (read in the Pages view it does not follow letters till they are saved: NOTES.md, open)
    await page.waitForTimeout(700)
    await page.evaluate((id) => { window.__khTest.tabStore.moveTabToWindow(id, null) }, reads)
    await inWindowOfApp({ connectAgain, waitFor }, 'the reader\'s window', `() => document.title.includes('two-${isTakenBack}') && !!document.querySelector('.fast-doc-view-block-text, .paged-block')`, async (other) => {
      await open()
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => (await state())?.isIndexComplete && (await state()).editorIdle === true, 60_000)
      await isDrawn()
      await page.evaluate(() => {
        window.__fastDocViewTest.setPagesView(false)
        window.__told = []
      })
      const isEditedThere = await other.evaluate(() => !!document.querySelector('[contenteditable="true"] [data-fast-doc-view-text-root]'))
      // (a window behind another draws nothing)
      const both = async (texts, what) => { await other.bringToFront(); await inBoth(texts, what); await page.bringToFront() }
      const inBoth = (texts, what) => waitFor(what, async () => JSON.stringify(await rowsOf(page)) === JSON.stringify(texts) && JSON.stringify(await rowsOf(other)) === JSON.stringify(texts), 20_000)
        .catch(async (error) => { throw new Error(`${error.message}: edited ${JSON.stringify(await rowsOf(page))}, read ${JSON.stringify(await rowsOf(other))}`) })
      await both(WAS, 'the text in both')
      await page.locator(`[data-index="${AT}"]:visible [data-fast-doc-view-text-root]`).first().click({ position: { x: 3, y: 5 } })
      await page.keyboard.press('Home')
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
      const withLetters = (letters) => ['new', ...WAS].map((one) => one === 'delta two' ? `del${letters}ta two` : one)
      if (isTakenBack) {      // (nothing unsaved, the steps are there)
        await page.keyboard.press('x')
        await page.keyboard.press('Control+z')
        await waitFor('it is taken back', async () => (await state())?.editorIdle === true && !(await state()).unacknowledgedDraws, 20_000)
      }
      write(file, ['new', ...WAS])
      await both(withLetters(''), 'the other program\'s text in both')
      await page.keyboard.press('Q')
      await page.keyboard.press('R')
      await both(withLetters('QR'), 'the letters in both')
      await page.keyboard.press('Control+s')
      await waitFor('the save', async () => { try { return JSON.stringify(readDocx(file).paragraphs) === JSON.stringify(withLetters('QR')) && (await state())?.isSaved === true } catch { return false } }, 20_000)
      await page.waitForTimeout(3_000)      // (the watch settles in some 300 ms)
      const told = await page.evaluate(() => window.__told)
      if (told.length) throw new Error(`told of our own save: ${JSON.stringify(told)}`)
      await page.keyboard.press('S')
      await both(withLetters('QRS'), 'a letter after the save, where the caret was')
      for (const letters of ['QR', '']) { await page.keyboard.press('Control+z'); await both(withLetters(letters), `undone to "${letters}", over the save`) }
      return isEditedThere ? 'both edited' : 'one read, one edited'
    })
  }, 170_000)
  // REPRO (reviewer): letters typed before a picture that is alone in its paragraph, continuous view, 1.1 s apart: "ghi" comes out "hig"
  for (const mark of [48, 11]) for (const isCaretByKeys of [true]) await check(`repro letters before a picture, mark ${mark}, caret by ${isCaretByKeys ? 'End, ArrowRight' : 'a click'}`, async () => {
    const { writeDocxParts } = await import('./docx-files.mjs'), zlib = await import('node:zlib')
    const crc = (data) => { let c = ~0; for (const b of data) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1 } return ~c >>> 0 }
    const chunk = (kind, data) => { const body = Buffer.concat([Buffer.from(kind), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4); size.writeUInt32BE(data.length); sum.writeUInt32BE(crc(body)); return Buffer.concat([size, body, sum]) }
    const sizes = Buffer.alloc(13); sizes.writeUInt32BE(96, 0); sizes.writeUInt32BE(96, 4); sizes.set([8, 2, 0, 0, 0], 8)
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', sizes), chunk('IDAT', zlib.deflateSync(Buffer.alloc(96 * 289))), chunk('IEND', Buffer.alloc(0))])
    const look = (size) => `<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/></w:rPr>`, rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    const paragraph = (content, size) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>${look(size)}</w:pPr>${content}</w:p>`, text = (letters) => paragraph(`<w:r>${look(11)}<w:t>${letters}</w:t></w:r>`, 11)
    const picture = `<w:r>${look(11)}<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="1270000" cy="762000"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="p"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="762000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
    const file = path.join(root, `repro-${mark}-${isCaretByKeys}.docx`)
    writeDocxParts(file, {
      '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
      '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
      'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/image" Target="media/p.png"/></Relationships>`, 'word/media/p.png': png,
      'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${rel}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${text('alfa')}${paragraph(picture, mark)}${text('beta')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>` })
    await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000); await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false)); await page.waitForTimeout(1500)
    const caret = () => page.evaluate(() => { const s = getSelection(), n = s.anchorNode; return `${n?.nodeName}:${(n?.textContent ?? '').slice(0, 9)}@${s.anchorOffset}` }), seen = []
    if (isCaretByKeys) { await page.locator('p:visible', { hasText: 'alfa' }).first().click({ position: { x: 4, y: 6 } }); await page.keyboard.press('End'); await page.keyboard.press('ArrowRight') }
    else await page.locator('.word-picture:visible').first().click({ position: { x: 2, y: 40 } })
    await page.waitForTimeout(300); seen.push(await caret())
    for (const key of ['g', 'h', 'i']) { await page.keyboard.press(key); await page.waitForTimeout(50); const at = await caret(); await page.waitForTimeout(1100); seen.push(`${key} ${at} then ${await caret()}`) }
    const now = await page.evaluate(() => [...document.querySelectorAll('.word-picture')].filter((one) => one.getClientRects().length).map((one) => one.closest('p').textContent.replace(/[\u200b\ufeff]/g, '')).join('/'))
    console.log(`REPRO mark ${mark} keys ${isCaretByKeys}: "${now}" | ${seen.join(' | ')}`)
    if (now !== 'ghi') throw new Error(`"${now}", wanted "ghi": ${seen.join(' | ')}`)
    return now
  }, 60_000)

}
