/**
 * `keys-in-turn` scenario of the hosted rig: a key acts on what the keys before it left, however fast they come. The same keys are pressed in paragraphs that are alike:
 * slowly, each once the one before it is answered; with every edit held back till the last key is pressed; and with 0, 12 and 40 ms between them. The text, its formats, and the
 * caret or selection must be the same each time, and the slow ones as written here (VS Code: every command acts on the model's cursor, which the command before it moved at once, cursor.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeDocxParts } from './docx-files.mjs'

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
/** What the user can be told of the document itself; a message of another part of the app (no library on this machine) is none of the keys'. */
const textsOf = (all) => typeof all === 'string' ? all.split(' | ') : Object.values(all).flatMap(textsOf)
const TOLD = ['notebooks', 'fastDocView'].flatMap((name) => textsOf(JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'i18n', 'locales', 'he', `${name}.json`), 'utf8'))))
  .map((text) => new RegExp(`^${text.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\w+\}/g, '[^]+')}$`))
const LINE = 'שורה אחת', FEW = ['>', '>', '>']
/**
 * `text`: the paragraph, P a picture and S a symbol. `at`: letters before the caret. `keys`: > and < an arrow forward and back in the text, with + Shift held; ime:xy a word composed letter by letter;
 * set:1:3 a script selects from letter 1 to 3, no press or key told (touch handles, a screen reader); press:3:2 the mouse in cell 3 (the paragraph: 0) behind its second letter. `right`: the paragraphs after it.
 * `isBrowsersCopy`: pressed slowly the copy is the browser's, which writes the looks another way than the service: the looks are not compared.
 * `isUntold`: slowly only. Which letters a script's selection is at depends on whether the row shows the letter before it yet, and VS Code takes none within 100 ms of a selection of
 * its own (textAreaEditContextInput.ts _installSelectionChangeListener).
 * `isMovedUnderMouse`: what the press selects depends on when the text moves under it: not compared.
 * `isByMouse`: the caret is put by a press at its letter.
 * `cells`: the text is a table's, rows by /, cells by |; `at`: cell, letters.
 */
const CASES = [
  { name: 'an arrow forward behind bold', text: LINE, at: 1, keys: ['+>', '+>', '+>', 'Control+b', '>', 'x'], right: ['שורהx אחת'] },
  { name: 'an arrow back behind bold', text: LINE, at: 1, keys: ['+>', '+>', '+>', 'Control+b', '<', 'x'], right: ['שxורה אחת'] },
  { name: 'an arrow and Backspace behind bold', text: LINE, at: 1, keys: ['+>', '+>', '+>', 'Control+b', '>', 'Backspace', 'x'], right: ['שורx אחת'] },
  { name: 'an arrow back behind centred, from the start', text: 'אבP', at: 0, keys: ['+>', '+>', '+>', 'Control+e', '<', 'x'], right: ['xאבP'] },
  { name: 'cut behind bold', text: LINE, at: 1, keys: ['+>', '+>', '+>', 'Control+b', 'Control+x', 'x'], right: ['שx אחת'] },
  { name: 'Delete behind bold', text: LINE, at: 1, keys: ['+>', '+>', '+>', 'Control+b', 'Delete'], right: ['ש אחת'] },
  { name: 'Backspace behind bold', text: LINE, at: 1, keys: ['+>', '+>', '+>', 'Control+b', 'Backspace'], right: ['ש אחת'] },
  { name: 'a letter behind bold', text: LINE, at: 1, keys: ['+>', '+>', '+>', 'Control+b', 'x'], right: ['שx אחת'] },
  { name: 'Enter behind bold', text: LINE, at: 1, keys: ['+>', '+>', '+>', 'Control+b', 'Enter', 'x'], right: ['ש', 'x אחת'] },
  { name: 'the selection made longer behind bold', text: LINE, at: 1, keys: ['+>', '+>', 'Control+b', '+>', 'x'], right: ['שx אחת'] },
  { name: 'the selection made shorter behind bold, selected backward', text: LINE, at: 4, keys: ['+<', '+<', '+<', 'Control+b', '+>', 'x'], right: ['שוx אחת'] },
  { name: 'an arrow and cut behind italic', text: LINE, at: 1, keys: ['+>', '+>', '+>', 'Control+i', '<', 'Control+x'], right: [LINE] },
  { name: 'an arrow and bold behind italic', text: LINE, at: 1, keys: ['+>', '+>', '+>', 'Control+i', '<', 'Control+b'], right: [LINE] },
  { name: 'an arrow, one letter selected and cut behind italic', text: LINE, at: 1, keys: ['+>', '+>', '+>', 'Control+i', '>', '+>', 'Control+x'], right: ['שורהאחת'] },
  { name: 'a letter, Enter before a symbol', text: 'אבPSגד', at: 3, keys: ['x', 'Enter', 'x'], right: ['אבPx', 'xSגד'] },
  { name: 'bold, an arrow, Enter before a picture', text: 'אבPSגד', at: 1, keys: ['+>', 'Control+b', '>', 'Enter', 'x'], right: ['אב', 'xPSגד'] },
  { name: 'Backspace, Enter before a picture', text: 'אבPSגד', at: 2, keys: ['Backspace', 'Enter', 'x'], right: ['א', 'xPSגד'] },
  { name: 'bold, letters', text: LINE, at: 4, keys: ['x', 'Control+b', 'y', 'z'], right: ['שורהxyz אחת'] },
  { name: 'paste behind bold and an arrow', text: LINE, at: 1, keys: ['+>', '+>', 'Control+c', 'Control+b', '>', 'Control+v', 'x'], right: ['שורורxה אחת'] },
  { name: 'justified and a letter behind bold and an arrow', text: LINE, at: 1, keys: ['+>', 'Control+b', '>', 'Control+j', 'x'], right: ['שוxרה אחת'] },
  { name: 'to the line end with Shift, behind bold', text: LINE, at: 1, keys: ['+>', 'Control+b', 'Shift+End', 'x'], right: ['שx'] },
  { name: 'a word on, behind bold', text: LINE, at: 1, keys: ['+>', 'Control+b', 'Control+ArrowLeft', 'x'], right: ['שורהx אחת'] },
  { name: 'Tab behind bold and an arrow', text: LINE, at: 1, keys: ['+>', 'Control+b', '>', 'Tab', 'x'], right: ['שו\txרה אחת'] },
  { name: 'undo behind bold and a letter', text: LINE, at: 4, keys: ['x', 'Control+b', 'y', 'Control+z', 'z'] },
  { name: 'undo behind Delete over what is bold', text: LINE, at: 1, keys: ['+>', '+>', 'Control+b', 'Delete', 'Control+z', 'x'], right: ['שxה אחת'] },
  { name: 'copy behind italic and an arrow, pasted', text: LINE, at: 1, keys: ['+>', '+>', 'Control+i', '>', '+>', 'Control+c', '>', 'Control+v'], right: ['שורהה אחת'], isBrowsersCopy: true },
  { name: 'cut behind bold, an arrow, pasted', text: LINE, at: 1, keys: ['+>', '+>', 'Control+b', 'Control+x', '>', 'Control+v'], right: ['שהור אחת'], isBrowsersCopy: true },
  { name: 'a word behind bold and an arrow', text: LINE, at: 1, keys: ['+>', 'Control+b', '>', 'ime:xy', 'z'], right: ['שוxyzרה אחת'] },
  { name: 'arrows over blank paragraphs the caret was in', text: LINE, at: 8, keys: ['Enter', 'Enter', 'ArrowUp', 'ArrowUp', 'ArrowDown', 'x'], right: [LINE, 'x', ''] },
  { name: 'a word behind Enter', text: LINE, at: 4, keys: ['Enter', 'ime:xy', 'z'], right: ['שורה', 'xyz אחת'] },
  { name: 'a word, an arrow over a picture, a word', text: 'אבPSגד', at: 2, keys: ['ime:xy', '>', 'ime:zw'], right: ['אבxyPzwSגד'] },
  { name: 'a letter, an arrow over a picture, a letter', text: 'אבPSגד', at: 2, keys: ['x', '>', 'y'], right: ['אבxPySגד'] },
  { name: 'a press and a letter behind undo', text: LINE, at: 4, keys: ['x', 'Control+z', 'press:0:2', 'y'], right: ['שוyרה אחת'] },
  { name: 'a press and a letter behind bold', text: LINE, at: 4, keys: ['+>', '+>', 'Control+b', 'press:0:2', 'y'], right: ['שוyרה אחת'] },
  { name: 'End, a letter and a press behind bold', text: LINE, at: 1, keys: ['+>', 'Control+b', 'End', 'x', 'press:0:2', 'y'], right: ['שוyרה אחתx'] },
  { name: 'Home, a letter and a press behind bold', text: LINE, at: 4, keys: ['+>', 'Control+b', 'Home', 'x', 'press:0:2'], right: ['xשורה אחת'], isMovedUnderMouse: true },
  { name: 'to the line end with Shift, a letter and a press behind bold', text: LINE, at: 3, keys: ['+<', 'Control+b', 'Shift+End', 'x', 'press:0:1', 'y'], right: ['שyורx'] },
  { name: 'to the line start with Shift, cut and a press behind bold', text: LINE, at: 2, keys: ['+>', 'Control+b', 'Shift+Home', 'Control+x', 'press:0:4'], right: ['רה אחת'], isMovedUnderMouse: true },
  { name: 'a press and a letter behind an Enter and bold', text: LINE, at: 4, keys: ['Enter', '+>', '+>', 'Control+b', 'press:0:2', 'y'], right: ['שוyרה', ' אחת'] },
  { name: 'End with a press alone behind bold', text: LINE, at: 1, keys: ['+>', 'Control+b', 'End', 'press:0:2'], right: [LINE] },
  { name: 'End, a letter and a press behind an Enter and bold', text: LINE, at: 4, keys: ['Enter', '+>', '+>', 'Control+b', 'End', 'x', 'press:0:2', 'y'], right: ['שוyרה', ' אחתx'] },
  { name: 'cells: a press and a letter behind undo', cells: 'abcd|efgh/ijkl|mnop/qrst|uvwx', at: [0, 4], keys: ['x', 'Control+z', 'press:3:2', 'y'] },
  { name: 'cells: a press and a letter behind the undo of Delete', cells: 'abcd|efgh/ijkl|mnop/qrst|uvwx', at: [0, 4], keys: ['Shift+ArrowDown', 'Delete', 'Control+z', 'press:3:2', 'y'] },
  { name: 'a letter, two selected and cut, a press', isByMouse: true, text: LINE, at: 3, keys: ['ק', '+>', '+>', 'Control+x', 'press:0:1', 'צ'], right: ['שצורקאחת'] },
  { name: 'a letter, one copied, a press, pasted', isByMouse: true, text: LINE, at: 3, keys: ['ק', '+>', 'Control+c', 'press:0:1', 'Control+v'], right: ['שהורקה אחת'], isBrowsersCopy: true },
  { name: 'a letter, one copied, an arrow, a copy of nothing, pasted', isByMouse: true, text: LINE, at: 1, keys: ['ק', '+>', 'Control+c', '>', 'Control+c', 'Control+v'], right: ['שקוורה אחת'], isBrowsersCopy: true },
  { name: 'a letter, two selected, bold, a press', isByMouse: true, text: LINE, at: 3, keys: ['ק', '+>', '+>', 'Control+b', 'press:0:1', 'צ'], right: ['שצורקה אחת'] },
  { name: 'a letter, one selected and centred, a press', isByMouse: true, text: LINE, at: 1, keys: ['ק', '+>', 'Control+e', 'press:0:1'], right: ['שקורה אחת'], isMovedUnderMouse: true },
  { name: 'a letter, one selected and bold, a press', isByMouse: true, text: LINE, at: 1, keys: ['ק', '+>', 'Control+b', 'press:0:1'], right: ['שקורה אחת'], isMovedUnderMouse: true },
  { name: 'a letter, two selected and cut, a press behind it', isByMouse: true, text: LINE, at: 1, keys: ['ק', '+>', '+>', 'Control+x', 'press:0:1'], right: ['שקה אחת'], isMovedUnderMouse: true },
  { name: 'untold: a letter, a caret set, a letter', isUntold: true, isByMouse: true, text: LINE, at: 1, keys: ['ק', 'set:6:6', 'צ'], right: ['שקורה צאחת'] },
  { name: 'untold: a letter, two letters set, cut, a letter', isUntold: true, text: LINE, at: 1, keys: ['ק', 'set:6:8', 'Control+x', 'צ'], right: ['שקורה צת'] },
  { name: 'untold: a letter, two letters set, bold, a letter', isUntold: true, text: LINE, at: 1, keys: ['ק', 'set:6:8', 'Control+b', 'צ'], right: ['שקורה צת'] },
  { name: 'untold: bold, a caret set, a letter', isUntold: true, text: LINE, at: 1, keys: ['+>', '+>', 'Control+b', 'set:5:5', 'צ'], right: ['שורה צאחת'] },
  { name: 'untold: bold, two letters set, Backspace, a letter', isUntold: true, text: LINE, at: 1, keys: ['+>', 'Control+b', 'set:6:8', 'Backspace', 'צ'], right: ['שורה אצ'] },
  { name: 'untold: a letter, an arrow, a caret set, a letter', isUntold: true, text: LINE, at: 1, keys: ['ק', '>', 'set:7:7', 'צ'], right: ['שקורה אצחת'] },
  { name: 'untold: a letter, undo, a caret set, a letter', isUntold: true, isByMouse: true, text: LINE, at: 1, keys: ['ק', 'Control+z', 'set:5:5', 'צ'], right: ['שורה צאחת'] },
  { name: 'cells: an arrow and cut behind italic', cells: 'abcd|efgh/ijkl|mnop/qrst|uvwx', at: [1, 0], keys: ['Shift+ArrowDown', 'Control+i', 'ArrowLeft', 'Control+x'] },
  { name: 'cells: an arrow and bold behind centred', cells: 'abcd|efgh/ijkl|mnop/qrst|uvwx', at: [0, 4], keys: ['Shift+ArrowDown', 'Control+e', 'ArrowLeft', 'Control+b'] },
  { name: 'cells: letters and bold', cells: 'abcd|efgh/ijkl|mnop/qrst|uvwx', at: [0, 4], keys: ['Shift+ArrowDown', 'x', 'y', 'Control+b'] },
  { name: 'cells: Delete and italic', cells: 'abcd|efgh/ijkl|mnop/qrst|uvwx', at: [3, 3], keys: ['Shift+ArrowUp', 'Delete', 'Control+i'] },
  { name: 'cells: Delete, a size and letters', cells: 'abcd|efgh/ijkl|mnop/qrst|uvwx', at: [0, 3], keys: ['Shift+ArrowDown', 'Shift+ArrowUp', 'Delete', 'Control+Shift+Period', 'p', 'q'] },
]
/** The time between the keys (null: each once the one before it is answered). A script puts the caret in every other one, a press and arrows in the rest. */
const WAYS = [['slow', null], ['held', 0], ['held, 300 ms', 300], ['0 ms', 0], ['5 ms', 5], ['10 ms', 10], ['15 ms', 15], ['20 ms', 20], ['30 ms', 30], ['answered late, 0 ms', 0], ['answered late, 10 ms', 10]]
const VIEWS = ['continuous', 'Pages']
/** Each case, view and way has three blocks of its own: a paragraph, the case's, a paragraph. */
const blockOf = (one, view, way) => ((one * VIEWS.length + view) * WAYS.length + way) * 3 + 1

function writeDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const names = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${rel}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"`
  let id = 10
  const things = {
    P: () => `<w:r><w:drawing><wp:inline><wp:extent cx="190500" cy="190500"/><wp:docPr id="${++id}" name="p"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="p"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdPixel"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="190500" cy="190500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`,
    S: () => '<w:r><w:sym w:font="Wingdings" w:char="F04A"/></w:r>',
  }
  const paragraph = (text, isKept = false) => `<w:p><w:pPr>${isKept ? '<w:keepNext/>' : ''}${/[א-ת]/.test(text) ? '<w:bidi/>' : ''}</w:pPr>${text.split(/([PS])/).filter(Boolean).map((part) => things[part]?.() ?? `<w:r><w:t xml:space="preserve">${part}</w:t></w:r>`).join('')}</w:p>`
  // (whole on one page: a cell on the next one would be out of the mouse's reach)
  const table = (cells) => `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${cells.split('/').map((row) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${row.split('|').map((text) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${paragraph(text, true)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`
  const body = CASES.map(({ text, cells }) => `${paragraph('לפני')}${cells ? table(cells) : paragraph(text)}${paragraph('אחרי')}`.repeat(VIEWS.length * WAYS.length)).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdPixel" Type="${rel}/image" Target="media/pixel.png"/></Relationships>`,
    'word/media/pixel.png': Buffer.from(PIXEL, 'base64'),
    'word/document.xml': `${head}<w:document ${names}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
}

/** `half` 0 or 1: every second case, two runs side by side on Windows (some 8 minutes each); none: all of them. */
export async function runKeysInTurn({ page, check, waitFor, root, half }) {
  const only = process.env.KEYS_IN_TURN_ONLY ? new RegExp(process.env.KEYS_IN_TURN_ONLY) : null
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const file = path.join(root, 'keys-in-turn.docx')
  writeDocument(file)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  const idle = () => waitFor('the edits taken in', async () => (await state())?.editorIdle !== false, 30_000, 10)
  const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done)))))
  await check('keys in turn: a document of paragraphs that are alike open for editing', async () => {
    await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 30_000 })
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    await waitFor('its editor', async () => (await state())?.editorIdle === true, 30_000)
    await page.evaluate(() => {
      /** A row on the screen, its paragraphs, and the places in them: one for each letter, and for each thing that has no letter. */
      const rig = window.__keysRig = {}
      rig.row = (block) => [...document.querySelectorAll(`[data-index="${block}"], .paged-page:not([data-retiring]) .paged-block[data-block="${block}"]`)].find((one) => one.offsetParent !== null) ?? null
      const THING = '[data-place], fdv-place'
      rig.shown = (element) => {
        const copy = element.cloneNode(true)
        for (const one of [...copy.querySelectorAll(THING)]) if (copy.contains(one)) one.replaceWith(one.matches('img') || one.querySelector('img') ? 'P' : 'S')
        return copy.textContent.replace(/[\u200b\u200e\u200f]/g, '')
      }
      /** The letters and things of `block` before a place in the page. */
      rig.before = (row, node, offset) => {
        const range = document.createRange()
        range.setStart(row, 0)
        range.setEnd(node, offset)
        const box = document.createElement('div')
        box.append(range.cloneContents())
        return rig.shown(box).length
      }
    })
  }, 90_000)

  const keyboard = await page.context().newCDPSession(page)
  const press = async (key, isRtl, spots, block) => {
    if (key.startsWith('set:')) return page.evaluate(({ block, key }) => {
      const spots = [], [, from, to] = key.split(':').map(Number), texts = document.createTreeWalker(window.__keysRig.row(block), NodeFilter.SHOW_TEXT)
      while (texts.nextNode()) { const { data } = texts.currentNode; if (!data.trim()) continue; if (!spots.length) spots.push([texts.currentNode, 0]); for (let i = 1; i <= data.length; i++) spots.push([texts.currentNode, i]) }
      getSelection().setBaseAndExtent(...spots[from], ...spots[to])
    }, { block, key })
    if (key.startsWith('press:')) { const { x, y } = spots[key]; return page.mouse.click(x, y) }
    // (a key press of the keyboard's own: Playwright's puts a letter in that no key gave)
    if (/^[א-ת]$/.test(key)) { for (const type of ['keyDown', 'keyUp']) await keyboard.send('Input.dispatchKeyEvent', { type, key, ...(type === 'keyDown' && { text: key }) }); return }
    if (key.startsWith('ime:')) {
      const word = key.slice(4)
      for (let to = 1; to <= word.length; to++) await keyboard.send('Input.imeSetComposition', { text: word.slice(0, to), selectionStart: to, selectionEnd: to })
      return keyboard.send('Input.insertText', { text: word })
    }
    const arrow = { '>': isRtl ? 'ArrowLeft' : 'ArrowRight', '<': isRtl ? 'ArrowRight' : 'ArrowLeft' }[key.at(-1)]
    return page.keyboard.press(!arrow ? key : key.length > 1 ? `Shift+${arrow}` : arrow)
  }
  /** Where the mouse goes for press:cell:letters. */
  const spotsOf = (block, keys) => page.evaluate(({ block, keys }) => Object.fromEntries(keys.filter((key) => key.startsWith('press:')).map((key) => {
    const [, cell, letters] = key.split(':').map(Number), row = window.__keysRig.row(block), range = document.createRange()
    const texts = document.createTreeWalker(row.querySelectorAll('td')[cell] ?? row, NodeFilter.SHOW_TEXT)
    let node = texts.nextNode()
    while (!node.data.trim()) node = texts.nextNode()
    range.setStart(node, letters - 1)
    range.setEnd(node, letters)
    const box = range.getBoundingClientRect(), isRtl = getComputedStyle(node.parentElement).direction === 'rtl'
    return [key, { x: isRtl ? box.left + 1 : box.right - 1, y: box.top + box.height / 2 }]
  })), { block, keys })
  /** The keys of `one` pressed in the block, and what is there then: the paragraphs' drawings from the service, their text, and what is selected. */
  async function pressed({ text = '', cells, at, keys, isByMouse }, block, [way, pause], isByScript) {
    await page.evaluate((block) => window.__fastDocViewTest.scrollToBlock(block), block)
    await waitFor('the paragraph on the screen', () => page.evaluate((block) => !!window.__keysRig.row(block)?.getClientRects().length, block), 10_000, 20)
    await frames()
    const isRtl = /[א-ת]/.test(text), before = cells ? at[1] : at
    const spot = await page.evaluate(({ block, cell, before, isByScript }) => {
      const row = window.__keysRig.row(block), element = cell === null ? row : row.querySelectorAll('td')[cell], walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      const { top, bottom } = row.getBoundingClientRect(), view = element.closest('.windowed-scroller-viewport, .paged-view-scroll')?.getBoundingClientRect()
      if (bottom > Math.min(innerHeight - 40, view?.bottom ?? innerHeight) || top < (view?.top ?? 0)) row.scrollIntoView({ block: 'center' })
      const isOfThing = (text) => !text.data.trim() || text.parentElement.closest('[data-place], fdv-place')
      let node
      while ((node = walk.nextNode()) && isOfThing(node)) { /* on */ }
      const range = document.createRange()
      if (isByScript) {
        element.closest('[contenteditable="true"]').focus({ preventScroll: true })
        // behind the letter or the thing before it
        const spots = []
        const all = document.createTreeWalker(element, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
        for (let one = all.nextNode(); one; one = all.nextNode()) {
          if (one.nodeType === 3) { if (!isOfThing(one)) for (let i = 1; i <= one.data.length; i++) spots.push([one, i]) }
          else if (one.matches('[data-place], fdv-place') && !one.parentElement.closest('[data-place], fdv-place')) spots.push([one.parentNode, [...one.parentNode.childNodes].indexOf(one) + 1])
        }
        getSelection().collapse(...(before ? spots[before - 1] : [node, 0]))
      }
      range.selectNodeContents(node)
      const box = range.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    }, { block, cell: cells ? at[0] : null, before, isByScript: isByScript && !isByMouse })
    if (isByMouse) {
      const key = `press:0:${before}`
      await press(key, isRtl, await spotsOf(block, [key]))
    } else if (!isByScript) {
      await page.mouse.click(spot.x, spot.y)
      await page.keyboard.press('Home')
      await frames()
      for (let i = 0; i < before; i++) { await press('>', isRtl); await frames() }
    }
    await frames()
    await idle()
    await page.evaluate(() => navigator.clipboard.writeText('of before'))
    const count = (await state()).blockCount
    if (way.startsWith('held')) await page.evaluate(() => { window.__fdvEditGate = new Promise((go) => { window.__keysAnswer = go }) })
    const spots = await spotsOf(block, keys)
    if (way.startsWith('answered late')) await page.evaluate(() => {
      const real = window.__keysFetch ??= window.fetch.bind(window)
      window.fetch = async (...asked) => { const answer = await real(...asked); if (String(asked[0]).includes('fastDocViewEdit')) await new Promise((go) => setTimeout(go, 300)); return answer }
    })
    for (const key of keys) {
      await press(key, isRtl, spots, block)
      if (pause) await page.waitForTimeout(pause)
      if (pause === null) { await idle(); await frames(); await page.waitForTimeout(30) }
    }
    if (way.startsWith('held')) await page.evaluate(() => { window.__fdvEditGate = undefined; window.__keysAnswer() })
    await idle()
    await page.waitForTimeout(way.startsWith('answered late') ? 900 : 180)      // (a letter the page drew is sent 100 ms after the last one, with nothing waiting: useFastDocViewEditor.ts sendTypingSoon)
    await idle()
    if (way.startsWith('answered late')) await page.evaluate(() => { window.fetch = window.__keysFetch })
    const read = () => page.evaluate(async ({ block, was, isCells }) => {
      const rig = window.__keysRig, hook = window.__fastDocViewTest, texts = [], html = []
      const end = block + 2 + hook.state().blockCount - was
      for (let i = block - 1; i < end; i++) {
        const theirs = document.createElement('div')
        theirs.innerHTML = await hook.blockFromService(i)
        const row = rig.row(i), text = rig.shown(theirs)
        if (row && rig.shown(row) !== text) texts.push(`[the page shows ${rig.shown(row)}]`)
        texts.push(text)
        html.push(theirs.innerHTML.replace(/\d{4,}/g, '#').replace(/ (id|src|data-[a-z-]+)="[^"]*"/g, ''))
      }
      const at = (node, offset) => {
        const row = (node.nodeType === 1 ? node : node.parentElement)?.closest('[data-index], .paged-block[data-block]')
        return row ? `${Number(row.dataset.index ?? row.dataset.block) - block}:${rig.before(row, node, offset)}` : 'outside the text'
      }
      const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection()
      const cells = isCells ? [...rig.row(block)?.querySelectorAll('td') ?? []].map((cell) => cell.className ? 1 : 0).join('') : ''
      return {
        texts, html, selected: anchorNode ? `${at(anchorNode, anchorOffset)} to ${at(focusNode, focusOffset)}${cells && `, cells ${cells}`}` : 'nothing',
        told: [...document.querySelectorAll('.toast')].map((one) => one.innerText),
      }
    }, { block, was: count, isCells: !!cells })
    // (a letter the page drew itself is sent a moment later, with nothing waiting)
    let there = await read()
    for (let tries = 0; tries < 12 && there.texts.some((text) => text.startsWith('[the page shows')); tries++) { await page.waitForTimeout(100); there = await read() }
    return there
  }

  // from the end of the document: an Enter gives the paragraphs behind it other numbers
  for (const [index, one] of [...CASES.entries()].reverse()) {
    if ((only && !only.test(one.name)) || (half !== undefined && index % 2 !== half)) continue
    for (const view of [1, 0]) {
      await check(`keys in turn: ${VIEWS[view]} view, ${one.name}`, async () => {
        const isPages = view === 1
        await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), isPages)
        await waitFor(`the ${VIEWS[view]} view`, async () => { const now = await page.evaluate(() => window.__fastDocViewTest.pagesState()); return isPages ? (now?.mountedPages ?? 0) > 0 : now === null }, 30_000, 20)
        const wrong = [], made = {}
        for (const [w, way] of [...WAYS.entries()].reverse()) if (!one.isUntold || way[0] === 'slow') made[way[0]] = await pressed(one, blockOf(index, view, w), way, (index + w) % 2 === 1)
        const { slow } = made, asked = one.right ? ['לפני', ...one.right, 'אחרי'].join(' / ') : null
        if (asked && slow.texts.join(' / ') !== asked) wrong.push(`slow: ${slow.texts.join(' / ')}, not ${asked}`)
        for (const [way, is] of Object.entries(made)) {
          if (way !== 'slow') for (const part of one.isBrowsersCopy ? ['texts', 'selected'] : one.isMovedUnderMouse ? ['texts', 'html'] : ['texts', 'html', 'selected']) {
            if (JSON.stringify(is[part]) === JSON.stringify(slow[part])) continue
            wrong.push(`${way}: ${part} ${part === 'html' ? is.html.find((html, i) => html !== slow.html[i]) : [is[part]].flat().join(' / ')}, slow ${part === 'html' ? slow.html.find((html, i) => html !== is.html[i]) : [slow[part]].flat().join(' / ')}`)
            break
          }
          const told = is.told.map((text) => text.trim()).filter((text) => TOLD.some((one) => one.test(text)))
          if (told.length) wrong.push(`${way}: told ${told.join(', ')}`)
        }
        if (wrong.length) throw new Error(wrong.join('\n      '))
        return `${slow.texts.slice(1, -1).join(' / ')}; ${slow.selected}`
      }, 180_000)
    }
  }
}
