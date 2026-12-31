/**
 * `--caret-places` scenario of the hosted rig: typing beside what stands in the text without a letter: a picture, a symbol, a note's mark, a content control. In the
 * continuous and the Pages view, in the body, a table's cell and a note, at every place among them: the arrows stop once at each, a letter is put on the caret's
 * side, undo and redo put the caret back on it, Enter splits there, Backspace and Delete take the one thing beside the caret (LibreOffice: each is a character of the
 * text, ndtxt.cxx SwTextNode::InsertText; delete.cxx SwWrtShell::DelLeft / DelRight). A content control's text is not edited: nothing takes it by one key. The saved
 * file has the letters where they were typed, a bookmark's end among them kept.
 */
import path from 'node:path'
import { saveAndReadDocx, writeDocxParts } from './docx-files.mjs'

/** The paragraphs, a letter for each thing: P picture, S symbol, N note mark, C content control ("קב" in it), b a bookmark's end (no place, not shown). */
const BODY = { 2: 'אבPSNCbגד', 3: 'PSאב', 4: 'אבCP', 5: 'אPPב', 6: 'latPSCin', 7: 'אבBגד', 9: 'BVאבB', 20: 'NאבN' }
/** For another window's edits beside the caret, and for what draws nothing (E, an empty control): the page shows no letter for it. L: the paragraph is a list item. */
const BESIDE = { 10: 'אבPגד', 11: 'אבPSגד', 12: 'אבP', 13: 'גד', 14: 'אבEגד', 15: 'אבEPגד', 16: 'אבE', 17: 'הו', 18: 'LPאב', 19: 'אב PP גד' }
const CELL_BLOCK = 8, CELL = 'גPSדP', NOTE = 'הPCס', HEADER = 'וPSט', TAB_BLOCK = 22, TAB_CELL = 'בגP'
/** The second cell of each table. */
const CELLS = { [CELL_BLOCK]: CELL, [TAB_BLOCK]: TAB_CELL }
/** Two rows of two cells, for selected cells. */
const GRID_BLOCK = 24, GRID = ['P', 'כPP', 'ל', 'מN']
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function writeDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const names = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"'
  let id = 10
  // (a box with a line around it and an empty paragraph in it; a line)
  const shape = (preset, box) => `<w:r><w:drawing><wp:inline><wp:extent cx="381000" cy="190500"/><wp:docPr id="${++id}" name="b${id}"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="381000" cy="190500"/></a:xfrm><a:prstGeom prst="${preset}"><a:avLst/></a:prstGeom><a:ln w="9525"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></wps:spPr>${box}<wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
  const things = {
    P: () => `<w:r><w:drawing><wp:inline><wp:extent cx="190500" cy="190500"/><wp:docPr id="${++id}" name="p${id}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="p"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdPixel"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="190500" cy="190500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`,
    B: () => shape('rect', '<wps:txbx><w:txbxContent><w:p/></w:txbxContent></wps:txbx>'),
    V: () => shape('line', ''),
    S: () => '<w:r><w:sym w:font="Wingdings" w:char="F04A"/></w:r>',
    N: () => '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>',
    C: () => `<w:sdt><w:sdtPr><w:id w:val="${++id}"/></w:sdtPr><w:sdtContent><w:r><w:t>קב</w:t></w:r></w:sdtContent></w:sdt>`,
    E: () => '<w:sdt><w:sdtPr/><w:sdtContent/></w:sdt>',
    L: () => '',
    b: () => '<w:bookmarkEnd w:id="3"/>',
  }
  // (what is drawn of a line and of a box reads alike: B)
  const paragraph = (atoms, first = '') => `<w:p>${/[א-ת]/.test(atoms) ? `<w:pPr>${atoms.includes('L') ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : ''}<w:bidi/></w:pPr>` : ''}${first}${atoms.includes('b') ? '<w:bookmarkStart w:id="3" w:name="mark"/>' : ''}${[...atoms].map((one) => things[one]?.() ?? `<w:r><w:t xml:space="preserve">${one}</w:t></w:r>`).join('')}</w:p>`
  const cells = (all) => all.map((atoms) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${paragraph(atoms)}</w:tc>`).join('')
  const blocks = Array.from({ length: 60 }, (_, i) => i === GRID_BLOCK
    ? `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${cells(GRID.slice(0, 2))}</w:tr><w:tr>${cells(GRID.slice(2))}</w:tr></w:tbl>`
    : CELLS[i]
    ? `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${paragraph('תא')}</w:tc><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${paragraph(CELLS[i])}</w:tc></w:tr></w:tbl>`
    : paragraph(BODY[i] ?? BESIDE[i] ?? `שורה ${i}`))
  const relations = (types) => `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${types.map(([key, type, target]) => `<Relationship Id="${key}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join('')}</Relationships>`
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>`,
    '_rels/.rels': relations([['rId1', 'officeDocument', 'word/document.xml']]),
    'word/_rels/document.xml.rels': relations([['rIdPixel', 'image', 'media/pixel.png'], ['rIdNotes', 'footnotes', 'footnotes.xml'], ['rIdNumbers', 'numbering', 'numbering.xml'], ['rIdHeader', 'header', 'header1.xml']]),
    'word/_rels/header1.xml.rels': relations([['rIdPixel', 'image', 'media/pixel.png']]),
    'word/numbering.xml': `${head}<w:numbering ${names}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>${[0, 1, 2].map((level) => `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="${level === 1 ? 'lowerLetter' : 'decimal'}"/><w:lvlText w:val="%${level + 1}."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (level + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    'word/header1.xml': `${head}<w:hdr ${names}>${paragraph(HEADER)}</w:hdr>`,
    'word/_rels/footnotes.xml.rels': relations([['rIdPixel', 'image', 'media/pixel.png']]),
    'word/media/pixel.png': Buffer.from(PIXEL, 'base64'),
    'word/footnotes.xml': `${head}<w:footnotes ${names}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1">${paragraph(NOTE, '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r>')}</w:footnote></w:footnotes>`,
    'word/document.xml': `${head}<w:document ${names}><w:body>${blocks.join('')}<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
}

/** A paragraph of a saved part as the same letters. */
const savedAtoms = (xml) => xml.replace(/<w:pPr>.*?<\/w:pPr>/g, '').replace(/<w:drawing>.*?<\/w:drawing>/g, 'P').replace(/<w:sym [^>]*>/g, 'S').replace(/<w:footnoteReference [^>]*>/g, 'N').replace(/<w:sdt>.*?<\/w:sdt>/g, 'C').replace(/<w:bookmarkEnd [^>]*>/g, 'b').replace(/<[^>]*>/g, '')

export async function runCaretPlaces({ page, check, waitFor, root, consoleErrors }) {
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const file = path.join(root, 'caret-places.docx')
  writeDocument(file)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  const idle = () => waitFor('the edits taken in', async () => { const now = await state(); return now?.editorIdle !== false && now?.noteEditorSettled !== false }, 30_000)
  const frame = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  const press = async (key, times = 1) => { for (let i = 0; i < times; i++) { await page.keyboard.press(key); await frame() } }

  /** What is shown of `where` ({ block, paragraph? } or { note: true, paragraph? }): its paragraph's letters and things. */
  const shown = (where) => page.evaluate(({ block, paragraph = 0, note }) => {
    const row = note ? document.querySelector('.inline-note-text')
      : [...document.querySelectorAll(`[data-index="${block}"], .paged-page:not([data-retiring]) .paged-block[data-block="${block}"]`)].find((one) => one.offsetParent !== null)
    if (!row) return null
    const element = note ? row.querySelectorAll('p')[paragraph] ?? row : row.matches('p') ? row : row.querySelectorAll('p')[paragraph]
    if (!element) return null
    const BOX = ['.text-box', '.word-shape', 'svg']
    const copy = element.cloneNode(true)
    for (const mark of copy.querySelectorAll('.note-mark, .te-label, .list-marker')) mark.remove()
    for (const one of copy.querySelectorAll('.field-object')) one.replaceWith('F')
    for (const one of [...copy.querySelectorAll('[data-place], fdv-place')]) if (copy.contains(one)) one.replaceWith(one.matches('.note-reference') || one.querySelector('.note-reference') ? 'N' : one.matches('img') || one.querySelector('img') ? 'P' : one.textContent === 'קב' ? 'C' : one.textContent.trim() ? 'S' : BOX.some((box) => one.matches(box) || one.querySelector(box)) ? 'B' : '')
    return copy.textContent.replace(/[\u200b\u200e\u200f]/g, '')
  }, where)
  async function shows(where, expected, when) {
    let last = null
    await waitFor(`${when}: "${expected}"`, async () => (last = await shown(where)) === expected, 6_000, 20).catch(async (e) => { throw new Error(`${e.message}: shown "${last}"${await told()}`) })
  }
  /** What the page told the user, and the caret as it stands. */
  const told = () => page.evaluate(() => {
    const { anchorNode, anchorOffset } = getSelection(), toasts = [...document.querySelectorAll('.toast')].map((one) => one.innerText)
    return `; the caret in ${anchorNode?.nodeName} "${anchorNode?.textContent.slice(0, 20)}" ${anchorOffset}${toasts.length ? `; told: ${toasts.join(', ')}` : ''}`
  })
  const home = async (where) => {
    await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 10_000 }).catch(() => { throw new Error('a notice stays over the text') })
    const box = await page.evaluate(({ block, paragraph = 0, note }) => {
      const row = note ? document.querySelector('.inline-note-text') : [...document.querySelectorAll(`[data-index="${block}"], .paged-page:not([data-retiring]) .paged-block[data-block="${block}"]`)].find((one) => one.offsetParent !== null)
      const element = note ? row.querySelectorAll('p')[paragraph] ?? row : row.matches('p') ? row : row.querySelectorAll('p')[paragraph]
      // on a letter: a press on a picture is not a press in the text
      const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), range = document.createRange()
      let node
      while ((node = walk.nextNode()) && (!node.data.trim() || node.parentElement.closest('[data-place], fdv-place, .note-mark, .te-label'))) { /* on */ }
      if (node) range.selectNodeContents(node)
      // (under the ribbon the press would be a button's, under the notes' pane a note's)
      const { top, bottom } = element.getBoundingClientRect(), view = element.closest('.windowed-scroller-viewport, .paged-view-scroll')?.getBoundingClientRect()
      if (bottom > Math.min(innerHeight - 40, view?.bottom ?? innerHeight) || top < (view?.top ?? 0)) element.scrollIntoView({ block: 'center' })
      const box = (node ? range : element).getBoundingClientRect()
      return { x: box.left + Math.min(3, box.width / 2), y: box.top + box.height / 2, isRtl: getComputedStyle(element).direction === 'rtl' }
    }, where)
    await page.mouse.click(box.x, box.y)
    await page.keyboard.press('Home')
    await frame()
    return box.isRtl ? 'ArrowLeft' : 'ArrowRight'
  }
  const undo = async () => { await idle(); await page.keyboard.press('Control+z'); await idle(); await frame() }
  const redo = async () => { await idle(); await page.keyboard.press('Control+y'); await idle(); await frame() }

  const go = async (where, at) => { const forward = await home(where); await press(forward, at) }
  const typedIn = async () => {
    await page.waitForFunction(() => document.activeElement?.matches('.inline-note-text'), null, { timeout: 10_000 })
    await page.waitForFunction(() => { const box = document.querySelector('.inline-note-text')?.getBoundingClientRect(); return box && box.top > 0 && box.bottom < innerHeight }, null, { timeout: 10_000 })
  }
  const leaveNote = async () => { await page.keyboard.press('Escape'); await page.locator('.inline-note-text').waitFor({ state: 'detached', timeout: 10_000 }) }

  /** Every place of `where`, whose text is `held`; `next`: the paragraph an Enter makes. */
  async function everyPlace(where, held, next) {
    const wrong = []
    for (let at = 0; at <= held.length; at++) {
      const expect = async (atoms, when, of = where) => shows(of, atoms, `place ${at} of "${held}", ${when}`)
      const steps = {
        'a letter, undone, typed again, undone, made again, a second letter': async () => {
          const put = (text) => held.slice(0, at) + text + held.slice(at)
          await go(where, at)
          await page.keyboard.type('x')
          await expect(put('x'), 'a letter')
          await undo()
          await expect(held, 'undone')
          await page.keyboard.type('y')
          await expect(put('y'), 'typed after the undo')
          await undo()
          await expect(held, 'undone again')
          await redo()
          await expect(put('y'), 'made again')
          await page.keyboard.type('z')
          await expect(put('yz'), 'typed after the redo')
          await undo()
          if (await shown(where) !== held) await undo()
          await expect(held, 'both undone')
        },
        Backspace: async () => {
          if (at === 0) return
          await go(where, at)
          await press('Backspace')
          await idle()
          const isTaken = held[at - 1] !== 'C'
          await expect(isTaken ? held.slice(0, at - 1) + held.slice(at) : held, 'Backspace')
          if (isTaken) await undo()
          await expect(held, 'Backspace undone')
        },
        Delete: async () => {
          if (at === held.length) return
          await go(where, at)
          await press('Delete')
          await idle()
          const isTaken = held[at] !== 'C'
          await expect(isTaken ? held.slice(0, at) + held.slice(at + 1) : held, 'Delete')
          if (isTaken) await undo()
          await expect(held, 'Delete undone')
        },
        Enter: async () => {
          await go(where, at)
          await press('Enter')
          await expect(held.slice(0, at), 'Enter')
          await expect(held.slice(at), 'Enter, the new paragraph', next)
          await undo()
          await expect(held, 'Enter undone')
        },
      }
      for (const [name, step] of Object.entries(steps)) {
        try { await step() } catch (e) {
          wrong.push(`${name}: ${e.message}`)
          for (let i = 0; i < 6 && await shown(where) !== held; i++) await undo()
        }
      }
    }
    if (wrong.length) throw new Error(wrong.join('\n      '))
    return `${held.length + 1} places`
  }

  await check('caret places: a document with pictures, symbols, note marks and content controls open for editing', async () => {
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
    await check(`caret places: ${view}`, async () => {
      await page.evaluate((p) => window.__fastDocViewTest.setPagesView(p), pages)
      await waitFor(`the ${view}`, async () => {
        const now = await page.evaluate(() => window.__fastDocViewTest.pagesState())
        return pages ? (now?.mountedPages ?? 0) > 0 : now === null
      }, 60_000)
      return 'shown'
    }, 90_000)
    for (const [block, atoms] of Object.entries(BODY)) await check(`caret places: ${view}, "${atoms}"`, () => everyPlace({ block: +block }, atoms.replace('b', '').replace('V', 'B'), { block: +block + 1 }), 300_000)
    await check(`caret places: ${view}, a cell, "${CELL}"`, () => everyPlace({ block: CELL_BLOCK, paragraph: 1 }, CELL, { block: CELL_BLOCK, paragraph: 2 }), 300_000)
    const other = (edit) => page.evaluate((edit) => window.__fastDocViewTest.editAsAnotherView(edit), edit)
    // [what the other window does, the paragraph, the caret here, the edit, what is shown after a letter here, `waits`: behind one typed just before, which the page has not sent yet]
    const letter = { action: 'deleteBeside', offset: 3, backward: true, placesBefore: 0 }, before = { action: 'deleteBeside', offset: 2, backward: true, placesBefore: 0 }, note = { action: 'insertNote', offset: 2, placesBefore: 0 }
    for (const [name, block, at, edit, expected, waits] of [
      ['a Backspace over the letter behind the picture', 10, 3, letter, 'אבPxד'],
      ['a Delete of that letter', 10, 3, { action: 'deleteBeside', offset: 2, backward: false, placesBefore: 1 }, 'אבPxד'],
      ['a Backspace over the letter before the picture', 10, 3, before, 'אPxגד'],
      ['the picture before the caret taken, a symbol behind it', 11, 3, { action: 'deleteBeside', offset: 2, backward: true, placesBefore: 1 }, 'אבxSגד'],
      ['the symbol behind the caret taken', 11, 3, { action: 'deleteBeside', offset: 2, backward: false, placesBefore: 1 }, 'אבPxגד'],
      ['a note put in before the picture', 10, 3, note, 'אבNPxגד'],
      ["a note put in behind the symbol behind the caret", 11, 3, { action: 'insertNote', offset: 2, placesBefore: 2 }, 'אבPxSNגד'],
      ["a join, the caret at the second paragraph's start", 13, 0, { action: 'join', block: 12 }, 'אבPxגד'],
      ['a join, the caret behind the picture', 12, 3, { action: 'join', block: 12 }, 'אבPxגד'],
      ['a Backspace over the letter behind the picture, a letter waits before it', 10, 2, letter, 'אבwxPד', true],
      ['a Backspace over the letter before that one', 10, 2, before, 'אwxPגד', true],
      ['the picture behind a letter that waits taken', 10, 2, { action: 'deleteBeside', offset: 2, backward: false, placesBefore: 0 }, 'אבwxגד', true],
      ['a note put in where a letter waits', 10, 2, note, 'אבNwxPגד', true],
    ]) await check(`caret places: ${view}, another window: ${name}`, async () => {
      const held = BESIDE[block]
      await go({ block }, at)
      if (waits) await page.keyboard.press('w')
      await other({ block, ...edit })
      await page.keyboard.press('x')
      try { await shows({ block: edit.block ?? block }, expected, "a letter after the other window's edit") } finally {
        await idle()
        for (let i = 0; i < 5 && await shown({ block }) !== held; i++) await undo()
      }
      await shows({ block }, held, 'all undone')
      if (edit.action === 'join') await shows({ block: 13 }, BESIDE[13], 'the join undone')
    }, 60_000)
    const cell = (paragraph) => ({ block: GRID_BLOCK, paragraph })
    /** `edit` made, then all of it undone and the paragraphs as they were, their looks too (one left centred: the next Ctrl+E there is no edit). */
    const undoneAfter = async (held, edit) => {
      const inFile = () => page.evaluate((blocks) => Promise.all(blocks.map((block) => window.__fastDocViewTest.blockFromService(block))).then((all) => JSON.stringify(all)), Object.keys(held).map(Number))
      const before = await inFile()
      try { await edit() } finally {
        await idle()
        for (let i = 0; i < 8; i++) {
          // (a letter not sent yet is on the page alone)
          if (await inFile() === before && (await Promise.all(Object.keys(held).map((block) => shown({ block: +block })))).join() === Object.values(held).join()) break
          await undo()
        }
      }
      if (await inFile() !== before) throw new Error('the paragraphs are not as they were')
      for (const [block, atoms] of Object.entries(held)) await shows({ block: +block }, atoms, 'all undone')
    }
    // a format over a range that holds one, or ends beside it: drawn at the key where the page knows how (a paragraph's), else by the service; the thing stays and the caret on its side of it
    // [the paragraph, the selection's start, how many steps it is long]. Bold over a picture alone is no edit
    for (const [name, block, from, steps] of [['letters alone', 21, 1, 3], ['a picture', 10, 1, 3], ['a picture, its end behind it', 10, 1, 2], ['a letter, its end before a picture', 10, 1, 1], ['a picture alone', 10, 2, 1], ["a picture, a symbol, a note's mark and a control", 2, 1, 5], ['two pictures of a cell', GRID_BLOCK, 1, 1]])
      for (const keys of ['Control+e', 'Control+b']) if (!(keys === 'Control+b' && steps === 1 && from + steps > 2 || keys === 'Control+b' && block === GRID_BLOCK)) await check(`caret places: ${view}, ${keys} over ${name}`, async () => {
        const where = block === GRID_BLOCK ? cell(1) : { block }, held = block === GRID_BLOCK ? GRID[1] : (BODY[block] ?? BESIDE[block] ?? `שורה ${block}`).replace('b', ''), end = from + steps
        try {
          for (const isAtEnd of [true, false]) {
            const at = isAtEnd ? end : from, forward = await home(where), back = forward === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft'
            await press(forward, from)
            for (let i = 0; i < steps; i++) await press(`Shift+${forward}`)
            await page.keyboard.press(keys)
            await idle()
            await page.keyboard.press(isAtEnd ? forward : back)
            await page.keyboard.press('x')
            await shows(where, held.slice(0, at) + 'x' + held.slice(at), `a letter at the ${isAtEnd ? 'end' : 'start'} of what was formatted`)
            await undo()
            await shows(where, held, 'the letter undone')
            await undo()
            await shows(where, held, 'the format undone')
            await page.keyboard.press(isAtEnd ? forward : back)
            await page.keyboard.press('y')
            await shows(where, held.slice(0, at) + 'y' + held.slice(at), `a letter at the ${isAtEnd ? 'end' : 'start'} after the undo`)
            await undo()
            await shows(where, held, 'undone')
          }
        } finally { await idle(); for (let i = 0; i < 6 && await shown(where) !== held; i++) await undo() }
      }, 90_000)
    // the other window formats what the caret here stands in, takes that back and makes it again: no letter and no thing is another, the caret stays on its side
    for (const [name, block, at] of [['a picture', 10, 3], ['a picture, before it', 10, 2], ['a symbol', 11, 4], ["a note's mark", 2, 5]])
      for (const [what, edit] of [['bold', { action: 'format', bold: true }], ['centred', { action: 'paragraph', alignment: 'center' }]]) await check(`caret places: ${view}, another window makes ${what} what stands beside the caret at ${name}`, async () => {
        const held = (BODY[block] ?? BESIDE[block]).replace('b', '')
        for (const steps of [[], ['undo'], ['undo', 'redo']]) await undoneAfter({ [block]: held }, async () => {
          await go({ block }, at)
          await other({ ...edit, block, offset: 1, endBlock: block, endOffset: 3 })
          for (const action of steps) await other({ action, steps: 1 })
          await page.keyboard.press('x')
          await shows({ block }, held.slice(0, at) + 'x' + held.slice(at), `a letter after ${[what, ...steps].join(', ')}`)
        })
      }, 60_000)
    // drawn here and refused then: the text is as it was, the things in their places, and what was typed behind it on the caret's side
    for (const [name, block, at, keys, expected] of [
      ['an alignment, the caret behind a picture', 10, 3, ['Control+e'], { 10: 'אבPxגד' }],
      ['an Enter in letters', 21, 2, ['Enter'], { 21: 'שוxרה 21' }],
      ['a Backspace that joins letters', 31, 0, ['Backspace'], { 30: 'שורה 30', 31: 'xשורה 31' }],
      ['an Enter behind a picture', 10, 3, ['Enter'], { 10: 'אבPxגד' }],
      ['an Enter before a picture', 10, 2, ['Enter'], { 10: 'אבxPגד' }],
      ['an Enter between a picture and a symbol', 11, 3, ['Enter'], { 11: 'אבPxSגד' }],
      ['a Backspace that joins a paragraph to one a picture ends', 13, 0, ['Backspace'], { 12: 'אבP', 13: 'xגד' }],
      ['a Delete at the end of one a picture ends', 12, 3, ['Delete'], { 12: 'אבPx', 13: 'גד' }],
    ]) await check(`caret places: ${view}, refused: ${name}, a letter typed behind it`, () => undoneAfter(Object.fromEntries(Object.keys(expected).map((one) => [one, (BESIDE[one] ?? `שורה ${one}`).replace('E', '')])), async () => {
      await go({ block }, at)
      await page.evaluate(() => {
        const typed = new Promise((go) => { window.__rigTyped = go })
        let refused = null      // (what is typed behind it goes after it, as at the service)
        window.__fdvEditGate = () => { if (refused) return refused.catch(() => {}); return refused = typed.then(() => { throw new Error('refused by the test') }) }
        window.__rigRefused = () => !!refused
      })
      try { for (const key of [...keys, 'x']) { await page.keyboard.press(key); await frame() } } finally { await page.evaluate(() => window.__rigTyped()) }
      await idle()
      await page.evaluate(() => { window.__fdvEditGate = undefined })
      for (const [one, atoms] of Object.entries(expected)) await shows({ block: +one }, atoms, 'refused')
      if (!await page.evaluate(() => window.__rigRefused())) throw new Error('nothing was refused')
    }), 60_000)
    // an undo or a redo that puts a picture, a symbol, a note's mark in or takes it out changes no letter: its row is known by them only once it is drawn again
    for (const [what, block, at] of [['a picture', 10, 3], ['a symbol', 11, 4], ["a note's mark", 2, 5]]) await check(`caret places: ${view}, ${what} brought back by an undo and taken by a redo, keys and clicks before it is drawn`, async () => {
      const held = (BODY[block] ?? BESIDE[block]).replace('b', ''), taken = held.slice(0, at - 1) + held.slice(at), where = { block }, letters = [...held.slice(0, at)].filter((one) => /[א-ת]/.test(one)).length
      const back = async (to) => { await idle(); for (let i = 0; i < 6 && await shown(where) !== to; i++) await undo(); await shows(where, to, 'undone') }
      const take = async () => { await go(where, at); await press('Backspace'); await idle(); await shows(where, taken, 'Backspace') }
      const without = held.slice(0, at - 1) + 'x' + held.slice(at), behind = held.slice(0, at) + 'x' + held.slice(at)
      await take()
      await page.keyboard.press('Control+z')
      await page.keyboard.press('x')
      await shows(where, behind, 'a letter right after the undo')
      await back(held)
      await take()
      await undo()
      await shows(where, held, 'undone')
      await page.keyboard.press('Control+y')
      await page.keyboard.press('x')
      await shows(where, without, 'a letter right after the redo')
      await back(held)
      // from another window, the caret here where it comes back
      await take()
      await other({ action: 'undo', steps: 1 })
      await page.keyboard.press('x')
      await shows(where, behind, "a letter after the other window's undo")
      await back(held)
      if (held[at - 2] && !/[א-ת]/.test(held[at - 2])) return
      // clicked where it comes back while its row does not show it yet
      await take()
      const clicked = await page.evaluate(async ({ block, letters, before }) => {
        const rowOf = () => [...document.querySelectorAll(`[data-index="${block}"], .paged-page:not([data-retiring]) .paged-block[data-block="${block}"]`)].find((one) => one.offsetParent !== null)
        const count = () => rowOf().querySelectorAll('[data-place], fdv-place').length, was = count()
        let isMade = false
        const made = window.__fastDocViewTest.editAsAnotherView({ action: 'undo', steps: 1 }).then(() => { isMade = true })
        while (!isMade) await Promise.resolve().then(() => new Promise((done) => { const { port1, port2 } = new MessageChannel(); port1.onmessage = done; port2.postMessage(0) }))
        const isDrawn = count() !== was
        const walk = document.createTreeWalker(rowOf(), NodeFilter.SHOW_TEXT)
        let node, left = letters
        while ((node = walk.nextNode())) { if (node.parentElement.closest('[data-place], fdv-place, .list-marker')) continue; if (left <= node.data.length) break; left -= node.data.length }
        document.activeElement.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 9, isPrimary: true, buttons: 1 }))
        getSelection().collapse(node, left)
        // (released later, as a hand does: the row is drawn again while the button is down)
        await new Promise((done) => setTimeout(done, 60))
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 9, isPrimary: true }))
        await made
        return isDrawn
      }, { block, letters })
      await page.keyboard.press('x')
      if (!clicked) await shows(where, behind, 'a letter after a click in the row as it was')
      await back(held)
      return clicked ? 'the click came after the drawing: not checked' : 'clicked before the drawing'
    }, 90_000)
    await check(`caret places: ${view}, the caret put behind a picture before its row is drawn again`, async () => {
      await go({ block: 10 }, 0)
      await page.evaluate(async () => {
        const rowOf = () => [...document.querySelectorAll('[data-index="10"], .paged-page:not([data-retiring]) .paged-block[data-block="10"]')].find((one) => one.offsetParent !== null)
        const picture = rowOf().querySelector('img')
        const made = window.__fastDocViewTest.editAsAnotherView({ action: 'text', block: 10, offset: 0, length: 0, text: 'צ' })
        // (its row still shows the text from before when it is told)
        const from = performance.now()
        while (rowOf().textContent.includes('צ') === false && performance.now() - from < 5) await Promise.resolve()
        getSelection().collapse(picture.parentNode, [...picture.parentNode.childNodes].indexOf(picture) + 1)
        await made
      })
      await page.keyboard.press('x')
      await shows({ block: 10 }, 'צאבPxגד', 'a letter')
      await idle()
      for (let i = 0; i < 4 && await shown({ block: 10 }) !== BESIDE[10]; i++) await undo()
      await shows({ block: 10 }, BESIDE[10], 'undone')
    }, 60_000)

    for (const isFast of [true, false]) await check(`caret places: ${view}, a control that draws nothing, keys ${isFast ? 'at once' : 'one by one'}`, async () => {
      const seen = (block) => BESIDE[block].replace('E', ''), pressed = async (key, times) => {
        if (!isFast) for (let i = 0; i < times; i++) { await press(key); await idle() }
        else { for (let i = 0; i < times; i++) await page.keyboard.press(key); await idle() }
      }
      const back = async (block) => { for (let i = 0; i < 5 && await shown({ block }) !== seen(block); i++) await undo(); await shows({ block }, seen(block), 'undone') }
      for (const [block, at, key, times, expected] of [
        [14, 2, 'Delete', 1, 'אבד'], [14, 2, 'Delete', 2, 'אב'], [14, 2, 'Backspace', 1, 'אגד'], [14, 3, 'Backspace', 1, 'אבד'], [14, 3, 'Backspace', 2, 'אד'], [14, 4, 'Backspace', 3, 'א'],
        [15, 3, 'Backspace', 1, 'אבגד'], [15, 3, 'Backspace', 2, 'אגד'], [15, 2, 'Delete', 1, 'אבגד'], [15, 2, 'Delete', 2, 'אבד'], [16, 2, 'Delete', 1, 'אבהו'], [16, 2, 'Delete', 2, 'אבו'],
      ]) {
        await go({ block }, at)
        await pressed(key, times)
        await shows({ block }, expected, `"${BESIDE[block]}", ${key} ${times} at ${at}`)
        await back(block)
      }
      // the control itself is never taken
      await go({ block: 14 }, 2)
      await pressed('Delete', 1)
      const { documentXml } = await saveAndReadDocx(page, waitFor, file)
      await back(14)
      if (!documentXml.match(/<w:p[ >].*?<\/w:p>/gs).some((one) => savedAtoms(one) === 'אבCד')) throw new Error('the empty control is not in the file any more')
    }, 180_000)

    await check(`caret places: ${view}, Home and End beside a box, a mark, a control`, async () => {
      for (const [block, held] of [[9, 'BBאבB'], [2, 'אבPSNCגד'], [12, 'אבP'], [4, 'אבCP'], [7, 'אבBגד'], [20, 'NאבN']]) {
        for (const [keys, expected] of [[['End'], `${held}x`], [['End', 'Home'], `x${held}`], [['End', 'Shift+Home'], 'x'], [['Shift+End'], 'x']]) {
          await home({ block })
          for (const key of keys) await press(key)
          await page.keyboard.type('x')
          if (expected === 'x' && held.includes('C')) { await idle(); await undo(); await shows({ block }, held, `${keys.join(', ')} undone`); continue }      // (what a range takes of a control is told elsewhere)
          await shows({ block }, expected, `a letter after ${keys.join(', ')}`)
          await undo()
          await shows({ block }, held, `${keys.join(', ')} undone`)
        }
      }
    }, 120_000)

    // an input method's word: [where, what is there, the places, how many letters from there are selected, what else happens]
    const keyboard = await page.context().newCDPSession(page)
    const composed = async (where, held, places, { selected = 0, isCancelled = false, isSaved = false } = {}) => {
      const wrong = [], around = where.block === undefined || where.paragraph !== undefined ? [] : [{ block: where.block - 1 }, { block: where.block + 1 }]
      const beside = () => Promise.all(around.map(shown))
      const compose = async (text) => { await keyboard.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length }); await frame() }
      for (const at of places) {
        await go(where, at)
        for (let i = 0; i < selected; i++) await press('Shift+ArrowLeft')
        const before = await beside(), put = (text) => held.slice(0, at) + text + held.slice(at + selected)
        const as = async (expected, when) => { try { await shows(where, expected, when) } catch (error) { wrong.push(`${held} at ${at}: ${error.message}`) } }
        await compose('q')
        if (isSaved) { await page.keyboard.press('Control+s'); await frame() }
        await compose('qw')
        await as(put('qw'), 'while composed')
        if (isCancelled) await compose('')
        else await keyboard.send('Input.insertText', { text: 'qw' })
        await idle()
        await as(put(isCancelled ? '' : 'qw'), isCancelled ? 'cancelled' : 'the word')
        await press('e')
        await as(put(isCancelled ? 'e' : 'qwe'), 'a letter behind it')
        const now = await beside()
        if (String(now) !== String(before)) wrong.push(`${held} at ${at}: the paragraphs beside it, ${before}, became ${now}`)
        await idle()
        for (let i = 0; i < 4 && await shown(where) !== held; i++) await undo()
        await shows(where, held, `the word undone at ${at}`)
      }
      if (wrong.length) throw new Error(wrong.join('; '))
    }
    const BOXES = 'BBאבB', MARKS = 'NאבN'
    for (const [name, all] of [
      ['a word composed', [[{ block: 9 }, BOXES, [0, 1, 2, 3, 4, 5]], [{ block: 20 }, MARKS, [0, 1, 2, 3, 4]], [{ block: 10 }, BESIDE[10], [2, 3, 5]], [{ block: GRID_BLOCK, paragraph: 1 }, GRID[1], [0, 1, 2, 3]]]],
      ['a word composed over selected letters', [[{ block: 9 }, BOXES, [2], { selected: 2 }], [{ block: 20 }, MARKS, [1], { selected: 2 }], [{ block: 10 }, BESIDE[10], [0, 3], { selected: 2 }]]],
      ['a word composed and cancelled', [[{ block: 9 }, BOXES, [0, 1, 5], { isCancelled: true }], [{ block: 10 }, BESIDE[10], [2, 3], { isCancelled: true }]]],
      ['a word saved while it is composed', [[{ block: 9 }, BOXES, [0, 5], { isSaved: true }], [{ block: 10 }, BESIDE[10], [3], { isSaved: true }]]],
    ]) await check(`caret places: ${view}, ${name} beside a box, a picture, a mark`, async () => { for (const one of all) await composed(...one) }, 180_000)
    await check(`caret places: ${view}, a word composed in a note beside a picture and a control`, async () => {
      await page.locator('[data-fast-doc-view-text-root]:visible .note-reference').first().click()
      await typedIn()
      try { await composed({ note: true }, NOTE, [0, 1, 2, 3, 4]) } finally { await leaveNote() }
    }, 120_000)

    await check(`caret places: ${view}, Tab at a list item's start changes its level, behind a picture there it is a tab`, async () => {
      const item = { block: 18 }, held = BESIDE[18].slice(1)
      const label = () => page.evaluate(() => [...document.querySelectorAll('[data-index="18"], .paged-page:not([data-retiring]) .paged-block[data-block="18"]')].find((one) => one.offsetParent !== null).querySelector('.list-marker')?.textContent.trim() ?? null)
      const first = await label()
      await go(item, 1)
      await page.keyboard.press('Tab')
      await idle()
      if (await label() !== first) throw new Error(`the item's level changed: "${first}" to "${await label()}"`)
      await undo()
      await shows(item, held, 'the tab undone')
      await go(item, 1)
      await press('Backspace')
      await shows(item, held.slice(1), 'Backspace behind the picture')
      if (await label() !== first) throw new Error('Backspace took the label')
      await undo()
      await shows(item, held, 'Backspace undone')
      await go(item, 0)
      await page.keyboard.press('Tab')
      await idle()
      if (await label() === first) throw new Error(`the item's level stayed: "${first}"`)
      await undo()
      return `"${first}"`
    }, 60_000)

    await check(`caret places: ${view}, Tab selects the next cell's text with the picture that ends it`, async () => {
      const cell = { block: TAB_BLOCK, paragraph: 1 }
      await go({ block: TAB_BLOCK }, 1)
      await press('Tab')
      await idle()
      await waitFor("the next cell's text selected", () => page.evaluate(() => getSelection().toString().trim() === 'בג'), 10_000)
      await page.keyboard.type('x')
      await shows(cell, 'x', 'a letter over the selected cell')
      await undo()
      await shows(cell, TAB_CELL, 'undone')
    }, 60_000)

    // selected cells and what stands in them without a letter
    const grid = async (expected, when) => { for (let i = 0; i < 4; i++) await shows(cell(i), expected[i], `${when}, cell ${i}`) }
    const taken = () => page.evaluate(() => new Set([...document.querySelectorAll('.fdv-selected-cell')].filter((one) => one.offsetParent !== null)).size)
    const cellsTaken = async (count, when) => { let last; await waitFor(`${when}: ${count} cells selected`, async () => (last = await taken()) === count, 6_000, 20).catch((e) => { throw new Error(`${e.message}: ${last}`) }) }
    /** Behind the picture that is all the first cell holds. */
    const behindFirst = async () => { await go(cell(1), 0); await press('ArrowRight') }
    const undoAll = async () => { await idle(); for (let i = 0; i < 5; i++) { if ((await Promise.all(GRID.map((_, at) => shown(cell(at))))).join() === GRID.join()) break; await undo() } await grid(GRID, 'all undone') }
    await check(`caret places: ${view}, arrows and Shift with them from a picture that ends a cell into the next`, async () => {
      await go(cell(1), 2)
      await press('ArrowLeft', 2)
      await page.keyboard.type('x')
      await shows(cell(2), 'xל', 'over the picture, then into the next cell')
      await undoAll()
      await behindFirst()
      await page.keyboard.type('x')
      await shows(cell(0), 'Px', "back from the second cell's start, behind the picture")
      await undoAll()
      await go(cell(1), 2)
      await press('Shift+ArrowLeft')
      await cellsTaken(0, 'the picture alone selected')
      await press('Shift+ArrowLeft')
      await cellsTaken(4, "from behind the picture into the next row's first cell")
      await behindFirst()
      await press('ArrowLeft')
      await press('Shift+ArrowRight')
      await cellsTaken(0, 'the picture that is all its cell holds')
      await press('Shift+ArrowRight')
      await cellsTaken(2, 'and the cell beside')
    }, 90_000)
    await check(`caret places: ${view}, a picture alone in a selected cell deleted, typed over, undone`, async () => {
      const column = async () => { await go(cell(2), 0); await press('Shift+ArrowUp'); await cellsTaken(2, 'the column') }
      const alone = async () => { await behindFirst(); await press('Shift+ArrowDown'); await press('Shift+ArrowUp'); await cellsTaken(1, 'the one cell') }
      for (const [what, select, key, expected] of [
        ['the column deleted', column, 'Delete', ['', GRID[1], '', GRID[3]]], ['the column typed over', column, 'x', ['', GRID[1], 'x', GRID[3]]],
        ['the cell alone deleted', alone, 'Backspace', ['', GRID[1], GRID[2], GRID[3]]], ['the cell alone typed over', alone, 'x', ['x', GRID[1], GRID[2], GRID[3]]],
      ]) {
        await select()
        await press(key)
        await grid(expected, what)
        await undo()
        await grid(GRID, `${what}, undone`)
        await redo()
        await grid(expected, `${what}, made again`)
        await undoAll()
      }
    }, 120_000)
    for (const [name, at, edit, expected, waits] of [
      ['a column with a picture emptied, the caret between two pictures of another cell', 2, { offset: 0, length: 3 }, ['', 'כPxP', '', GRID[3]]],
      ['the column of the caret emptied, that held two pictures', 2, { offset: 1, length: 4 }, ['P', 'x', 'ל', '']],
      ['the other column emptied, the caret behind the picture its cell holds alone', 0, { offset: 1, length: 4 }, ['Px', '', 'ל', '']],
      ['the row emptied, the caret behind that picture', 0, { offset: 0, length: 1 }, ['x', '', 'ל', GRID[3]]],
      ['the other column emptied, a letter waits before the pictures', 1, { offset: 0, length: 3 }, ['', 'כwxPP', '', GRID[3]], true],
      ['the other column typed over, the caret between two pictures', 2, { offset: 0, length: 3, text: 'אבג' }, ['', 'כPxP', 'אבג', GRID[3]]],
    ]) await check(`caret places: ${view}, another window over cells: ${name}`, async () => {
      if (at) await go(cell(1), at); else await behindFirst()
      if (waits) await page.keyboard.press('w')
      await other({ action: 'text', block: GRID_BLOCK, text: '', ofSelection: true, ...edit })
      await page.keyboard.press('x')
      try { await grid(expected, "a letter after the other window's edit") } finally { await undoAll() }
    }, 60_000)
    // [what is made, undone and made again by the other window, the caret here in the text as it was, in the text as made; what is shown after a letter here then]
    for (const [name, block, edit, at, once] of [
      ['a letter in another cell of the row', GRID_BLOCK, { action: 'text', block: GRID_BLOCK, offset: 0, length: 0, text: 'א', placesBefore: 0 }, [cell(1), 2, ['P', 'כPxP', 'ל', GRID[3]]], [cell(3), 1, ['אP', GRID[1], 'ל', 'מxN']]],
      ['a letter in the row before', GRID_BLOCK, { action: 'text', block: GRID_BLOCK, offset: 1, length: 0, text: 'א', placesBefore: 0 }, [cell(3), 1, ['P', GRID[1], 'ל', 'מxN']], [cell(2), 1, ['P', 'אכPP', 'לx', GRID[3]]]],
      ['two cells emptied', GRID_BLOCK, { action: 'text', block: GRID_BLOCK, offset: 0, length: 3, text: '', ofSelection: true }, [cell(3), 1, ['P', GRID[1], 'ל', 'מxN']], [cell(1), 2, ['', 'כPxP', '', GRID[3]]]],
      ['an Enter in a cell', GRID_BLOCK, { action: 'split', block: GRID_BLOCK, offset: 1, placesBefore: 0 }, [cell(1), 2, ['P', 'כPxP', 'ל', GRID[3]]], null],
    ]) await check(`caret places: ${view}, another window undoes ${name}, the caret in a cell`, async () => {
      await other(edit)
      const [where, places, expected] = at
      if (name.includes('Enter')) { await waitFor('the Enter shown', async () => await shown(cell(2)) !== GRID[2], 6_000, 20); await go(cell(2), places) }
      else await go(where, places)
      await other({ action: 'undo', steps: 1 })
      await page.keyboard.press('x')
      try { await grid(expected, "a letter after the other window's undo") } finally { await undoAll() }
      if (!once) return
      await other(edit)
      await other({ action: 'undo', steps: 1 })
      await grid(GRID, 'made and undone')
      await go(once[0], once[1])
      await other({ action: 'redo', steps: 1 })
      await page.keyboard.press('x')
      try { await grid(once[2], "a letter after the other window's redo") } finally { await undoAll() }
    }, 60_000)
    for (const [name, at, expected] of [['in the paragraph it made', 0, 'אבPxגד'], ['before the picture', null, 'אבxPגד']]) await check(`caret places: ${view}, another window undoes an Enter behind a picture, the caret ${name}`, async () => {
      const held = BESIDE[10]
      await other({ action: 'split', block: 10, offset: 2, placesBefore: 1 })
      await shows({ block: 10 }, 'אבP', 'the Enter')
      await go({ block: at === null ? 10 : 11 }, at ?? 2)
      await other({ action: 'undo', steps: 1 })
      await page.keyboard.press('x')
      try { await shows({ block: 10 }, expected, "a letter after the other window's undo") } finally {
        await idle()
        for (let i = 0; i < 5 && await shown({ block: 10 }) !== held; i++) await undo()
      }
      await shows({ block: 10 }, held, 'all undone')
    }, 60_000)
    await check(`caret places: ${view}, cells that hold pictures and a note's mark copied and pasted`, async () => {
      await go(cell(3), 0)
      await press('Shift+ArrowRight')
      await cellsTaken(2, 'the second row')
      await press('Control+c')
      await idle()
      await behindFirst()
      await press('Control+v')
      await grid(['ל', 'מ', GRID[2], GRID[3]], 'the second row over the first')
      await undoAll()
      await go(cell(1), 0)
      await press('Shift+ArrowRight')
      await cellsTaken(2, 'the first row')
      await press('Control+x')
      await grid(['', '', GRID[2], GRID[3]], 'the first row cut')
      await go(cell(2), 0)
      await press('Control+v')
      await grid(['', '', '', 'כ'], 'and pasted over the second')
      await undoAll()
      // text of one cell, from between its pictures
      await go(cell(1), 2)
      await press('Shift+ArrowLeft')
      await press('Control+x')
      await grid(['P', 'כP', GRID[2], GRID[3]], 'the last picture alone cut')
      await undoAll()
    }, 90_000)
    await check(`caret places: ${view}, words beside pictures; Alt+Enter does nothing beside one, as elsewhere`, async () => {
      const line = { block: 19 }, held = BESIDE[19]
      for (const [at, key, expected] of [[6, 'Control+Backspace', 'אב Pגד'], [5, 'Control+Backspace', 'אב P גד'], [2, 'Control+Delete', 'אבPP גד'], [3, 'Control+Delete', 'אב P גד']]) {
        await go(line, at)
        await press(key)
        await idle()
        await shows(line, expected, `${key} at ${at}`)
        await undo()
        await shows(line, held, `${key} undone`)
      }
      const forward = await home(line)
      for (const stop of [2, 4, 5, 8]) {
        await press(`Control+${forward}`)
        await page.keyboard.type('x')
        await shows(line, held.slice(0, stop) + 'x' + held.slice(stop), `a letter where Ctrl+arrow stopped (${stop})`)
        await undo()
        await shows(line, held, 'the letter undone')
      }
      // (a character comes with it from the keyboard, as with Enter alone; the driver's own press sends none with Alt)
      const keyboard = await page.context().newCDPSession(page)
      for (const at of [4, 1]) {
        await go(line, at)
        for (const type of ['keyDown', 'keyUp']) await keyboard.send('Input.dispatchKeyEvent', { type, modifiers: 1, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' && { text: '\r' }) })
        await frame()
        await idle()
        await shows(line, held, `Alt+Enter at ${at}`)
      }
    }, 90_000)

    await check(`caret places: ${view}, a note, "${NOTE}"`, async () => {
      await page.locator('[data-fast-doc-view-text-root]:visible .note-reference').first().click()
      await typedIn()
      try { return await everyPlace({ note: true }, NOTE, { note: true, paragraph: 1 }) } finally {
        await leaveNote()
      }
    }, 300_000)
  }

  const HELD = BODY[2].replace('b', '')
  for (const at of [2, 3, 4, 5, 6]) await check(`caret places: a paste, a note, a table put in at place ${at} of "${HELD}"`, async () => {
    const block = { block: 2 }, put = (text) => HELD.slice(0, at) + text + HELD.slice(at)
    const back = async (what) => { await undo(); await shows(block, HELD, `${what} undone`) }
    await page.evaluate(() => navigator.clipboard.writeText('xy'))
    await go(block, at)
    await page.keyboard.press('Control+v')
    await shows(block, put('xy'), 'a paste')
    await page.keyboard.type('z')
    await shows(block, put('xyz'), 'a letter after the paste')
    await undo()
    await shows(block, put('xy'), 'the letter undone')
    await back('the paste')
    await go(block, at)
    await page.keyboard.press('Control+Alt+f')
    await typedIn()
    await leaveNote()
    await shows(block, put('N'), 'a note')
    await page.keyboard.type('w')
    await shows(block, put('Nw'), 'a letter after leaving the note')
    await undo()
    await back('the note')
    await go(block, at)
    await page.locator('[data-test="ribbon-tab-insert"]').click()
    await page.locator('[data-test="ribbon-insert-table"]').click()
    await page.locator('[data-test="ribbon-table-1x1"]').click()
    await shows(block, HELD.slice(0, at), 'a table: the text before it')
    await shows({ block: 4 }, HELD.slice(at), 'a table: the text behind it')
    await back('the table')
  }, 120_000)
  await check(`caret places: a header, "${HEADER}"`, async () => {
    const letters = await page.evaluate(() => {
      const header = document.querySelector('.paged-page-header')
      header.closest('.paged-view-scroll').scrollTop = 0
      const walk = document.createTreeWalker(header, NodeFilter.SHOW_TEXT), range = document.createRange()
      let node
      while ((node = walk.nextNode()) && (!node.data.trim() || node.parentElement.closest('[data-place], fdv-place'))) { /* on */ }
      range.selectNodeContents(node)
      const box = range.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    })
    await page.mouse.click(letters.x, letters.y)
    await typedIn()
    const where = { note: true }
    const places = await everyPlace(where, HEADER, { note: true, paragraph: 1 })
    for (const at of [1, 2, 3]) {
      await go(where, at)
      await page.keyboard.press('Alt+Shift+d')
      await shows(where, `${HEADER.slice(0, at)}F${HEADER.slice(at)}`, `a date at place ${at}`)
      await undo()
      await shows(where, HEADER, 'the date undone')
    }
    await leaveNote()
    return `${places}, a field at three`
  }, 300_000)

  await check('caret places: the saved file has the letters where they were typed', async () => {
    const forward = await home({ block: 2 })
    let shownNow = BODY[2].replace('b', '')
    for (const [at, letter] of [[2, 'q'], [4, 'r'], [6, 's'], [8, 't'], [10, 'u']]) {
      await press(forward, at === 2 ? 2 : 1)
      await page.keyboard.type(letter)
      shownNow = shownNow.slice(0, at) + letter + shownNow.slice(at)
      await shows({ block: 2 }, shownNow, `"${letter}"`)
    }
    await idle()
    const { documentXml } = await saveAndReadDocx(page, waitFor, file)
    const saved = savedAtoms(documentXml.match(/<w:p[ >].*?<\/w:p>/gs)[2])
    if (saved.replace('b', '') !== 'אבqPrSsNtCuגד') throw new Error(`in the file: "${saved}"`)
    if (!saved.includes('b') || documentXml.split('w:bookmarkStart').length !== 2) throw new Error(`the bookmark is not whole: "${saved}"`)
    return saved
  }, 60_000)

  await check('caret places: no console errors', async () => {
    const errors = consoleErrors.filter((e) => !/ResizeObserver loop completed|no seforim database is configured|no spell checking dictionary|refused by the test/.test(e))
    if (errors.length) throw new Error(errors.join(' | '))
    return 'none'
  })
}
