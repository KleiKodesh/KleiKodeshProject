/**
 * `--command-speed <view>-<place> --monaco <results.json>` scenario of the hosted rig: every small command of the notebook editor on a
 * 50,000-paragraph .docx, each from the places it lives in (keyboard, ribbon, tab strip, side bar, right-click menu, find bar), beside
 * Monaco's nearest command (monaco-command-speed.mjs, run just before on the same runner with the same meter, command-speed-meter.mjs).
 * Timed from the browser's own time stamp of the key / click to the end of the first frame that shows the finished result; with it the
 * longest frame until the editor is idle again, and the time in the service, the redraw and the page layout. A command more than CLOSE_ENOUGH_MS over
 * Monaco's fails its check; the worst are then run again under the CPU profiler.
 *
 *   <view>: flow | pages; <place>: start | middle | end; then -1 or -2: every other command, the two halves side by side (neither: all of them)
 *
 * Not timed here, and why: the Font / Paragraph / Notes dialog and menus opening, find next / its options - no edit (the dialog's OK makes the edits
 * timed here); character formats at a bare caret - nothing in the text changes until a key; Layout > Page Setup and Columns
 * - page-layout-scenario.mjs; Replace All - replace-speed-scenario.mjs; style create / update / rename / delete - over the whole document;
 * inline suggestions - need a library; save, AutoSave, read aloud, the View tab's toolbar - not edits. The editor has no page break or link command yet.
 */
import fs from 'node:fs'
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'
import { logProfile } from './replace-speed-scenario.mjs'
import { HEADINGS, LINES, LIST_AT, PARAGRAPHS, PLACES, ROUNDS, ROUNDS_TO_BE_SURE, TABLE_AT, TABLE_ROWS, WORD, installMeter, keyPress, kindOf, mousePress, rounded, spread, summary, textOf, timeCommand } from './command-speed-meter.mjs'

const HEADING_TEXT = (i) => `כותרת ${i}`

/** The .docx: 50,000 paragraphs, the places' tables and list items among them, Word's usual styles. */
function writeDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const paragraph = (properties, text) => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`
  const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`).join('')
  const rows = TABLE_ROWS.map((row) => `<w:tr>${row.map((text) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${paragraph('<w:bidi/>', text)}</w:tc>`).join('')}</w:tr>`).join('')
  const table = `<w:tbl><w:tblPr><w:bidiVisual/><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="3000"/>'.repeat(3)}</w:tblGrid>${rows}</w:tbl>`
  const body = Array.from({ length: PARAGRAPHS }, (_, i) => {
    switch (kindOf(i)) {
      case 'table': return table
      case 'heading': return paragraph('<w:pStyle w:val="Heading1"/><w:bidi/>', HEADING_TEXT(i))
      case 'list': return paragraph('<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:bidi/>', textOf(i))
      case 'target': return paragraph('<w:bidi/><w:ind w:left="720"/>', textOf(i))
      default: return paragraph('<w:bidi/>', textOf(i))
    }
  }).join('')
  const heading = (n, size) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`
  const levels = [0, 1, 2].map((level) => `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%${level + 1}."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (level + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('')
  const part = (name) => `<Override PartName="/word/${name}.xml" ContentType="${type}.${name === 'document' ? 'document.main' : name}+xml"/>`
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${['document', 'styles', 'numbering'].map(part).join('')}</Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${rel}/numbering" Target="numbering.xml"/></Relationships>`,
    'word/styles.xml': `${head}<w:styles ${w}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${heading(1, 32)}${heading(2, 28)}${heading(3, 24)}</w:styles>`,
    'word/numbering.xml': `${head}<w:numbering ${w}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>${levels}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    'word/document.xml': `${head}<w:document ${w}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
}

const RANGES = ['word', 'paragraph', 'lines'], PARAGRAPH_SCOPES = ['caret', 'paragraph', 'lines'], TEXT_SCOPES = ['caret', 'word', 'lines']
/**
 * Every command. Its press: `key`; `button` (a ribbon control, on `tab`), then the `item` (its label) or `test` (its data-test) picked in the
 * menu it opens; `style` (a gallery tile); `menu` (an item of the text's right-click menu); `strip` (the tab strip's end); `side` (the side bar).
 * `oneFrame`: also shown in the first frame, none longer than LONGEST_FRAME_MS (its pair is slow itself: no limit alone); `beside`: another of Monaco's, told for information.
 * `monaco`: its pair in monaco-command-speed.mjs, the reason there; `monacoScope` / `monacoAction` when they differ.
 */
const COMMANDS = [
  { id: 'type a letter', scopes: TEXT_SCOPES, key: 'q', monaco: 'type' },
  { id: 'Enter', scopes: TEXT_SCOPES, key: 'Enter', monaco: 'enter' },
  { id: 'Backspace', scopes: TEXT_SCOPES, key: 'Backspace', monaco: 'backspace' },
  { id: 'Delete', scopes: ['caret'], key: 'Delete', monaco: 'delete' },
  { id: 'Ctrl+Backspace', scopes: ['caret'], key: 'Control+Backspace', monaco: 'deleteWord' },
  { id: 'Backspace joins paragraphs', scopes: ['lineStart'], key: 'Backspace', monaco: 'joinBack', monacoScope: 'lineStart' },
  { id: 'cut (keys)', scopes: ['word', 'lines'], key: 'Control+x', monaco: 'cut' },
  { id: 'copy (keys)', scopes: ['word', 'lines'], key: 'Control+c', monaco: 'copy', firstFrame: true, undoable: false },
  { id: 'paste (keys)', scopes: ['caret'], key: 'Control+v', monaco: 'paste', clip: 'word' },
  { id: 'paste 5 paragraphs (keys)', scopes: ['caret'], key: 'Control+v', monaco: 'pasteLines', clip: 'lines' },
  { id: 'cut (right-click menu)', scopes: ['word'], menu: (b) => b.edit.cut, monaco: 'menuCut' },
  { id: 'paste (right-click menu)', scopes: ['caret'], menu: (b) => b.edit.paste, monaco: 'menuPaste', clip: 'word' },
  { id: 'select all (keys)', scopes: ['caret'], key: 'Control+a', monaco: 'selectAll', undoable: false, firstFrame: true },
  { id: 'replace one (find bar)', scopes: ['find'], test: 'replace-one', monaco: 'replaceOne', monacoScope: 'caret' },
  { id: 'undo (tab strip)', scopes: ['word'], strip: 'undo', monaco: 'mark', monacoAction: 'undo', undoable: false },
  { id: 'redo (tab strip)', scopes: ['word'], strip: 'redo', monaco: 'mark', monacoAction: 'redo', undoable: false },
  { id: 'undo 3 steps (tab strip list)', scopes: ['word'], strip: 'undo-list', monaco: 'mark', monacoAction: 'undo', undoable: false },
  { id: 'zoom in (tab strip)', scopes: ['caret'], strip: 'zoom-in', monaco: 'zoom', undoable: false },
  { id: 'side bar opened (tab strip)', scopes: ['caret'], strip: 'toc', monaco: 'narrowWrapped', beside: 'narrow', oneFrame: true, undoable: false },
  { id: 'heading picked (side bar)', scopes: ['caret'], side: 'heading', monaco: 'reveal', undoable: false },
  // its blocks are read from the file at the click; above they may still be held from the round before (its `calls` tell)
  { id: 'heading picked, first jump (side bar)', scopes: ['caret'], side: 'heading', isFirstJump: true, monaco: 'reveal', undoable: false },
  { id: 'bold (keys)', scopes: RANGES, key: 'Control+b', monaco: 'mark' },
  { id: 'bold (ribbon)', scopes: ['word'], button: 'bold', monaco: 'mark' },
  { id: 'italic', scopes: RANGES, key: 'Control+i', monaco: 'mark' },
  { id: 'underline', scopes: RANGES, key: 'Control+u', monaco: 'mark' },
  { id: 'underline style', scopes: RANGES, button: 'underline-menu', item: (l) => l.font.underlineStyles.double, monaco: 'mark' },
  { id: 'strikethrough', scopes: RANGES, button: 'strike', monaco: 'mark' },
  { id: 'subscript', scopes: RANGES, key: 'Control+Equal', monaco: 'mark' },
  { id: 'superscript', scopes: RANGES, key: 'Control+Shift+Equal', monaco: 'mark' },
  { id: 'font name', scopes: RANGES, button: 'font-name-menu', item: () => 'Tahoma', monaco: 'mark' },
  { id: 'font size', scopes: RANGES, button: 'font-size-menu', item: () => '20', monaco: 'mark' },
  { id: 'grow font', scopes: RANGES, key: 'Control+Shift+Period', monaco: 'mark' },
  { id: 'shrink font', scopes: RANGES, key: 'Control+Shift+Comma', monaco: 'mark' },
  { id: 'text colour', scopes: RANGES, button: 'font-color', monaco: 'mark' },
  { id: 'highlight', scopes: RANGES, button: 'highlight', monaco: 'mark' },
  { id: 'change case', scopes: RANGES, key: 'Shift+F3', monaco: 'case' },
  { id: 'clear formatting (Ctrl+Space)', scopes: ['formatted'], key: 'Control+Space', monaco: 'mark', monacoScope: 'word' },
  { id: 'clear all formatting (ribbon)', scopes: PARAGRAPH_SCOPES, button: 'clear-formatting', monaco: 'lineMark' },
  { id: 'format painter (paste format)', scopes: RANGES, key: 'Control+Shift+v', monaco: 'mark', painted: true },
  { id: 'align centre (keys)', scopes: PARAGRAPH_SCOPES, key: 'Control+e', monaco: 'lineMark' },
  { id: 'align left (ribbon)', scopes: PARAGRAPH_SCOPES, button: 'align-left', monaco: 'lineMark' },
  { id: 'justify (keys)', scopes: PARAGRAPH_SCOPES, key: 'Control+j', monaco: 'lineMark' },
  { id: 'indent', scopes: PARAGRAPH_SCOPES, key: 'Control+m', monaco: 'indent' },
  { id: 'outdent', scopes: PARAGRAPH_SCOPES, key: 'Control+Shift+m', monaco: 'outdent' },
  { id: 'left to right', scopes: PARAGRAPH_SCOPES, button: 'ltr', monaco: 'lineMark' },
  { id: 'line spacing', scopes: PARAGRAPH_SCOPES, button: 'line-spacing', item: () => '2.0', monaco: 'lineMark' },
  { id: 'space after', scopes: PARAGRAPH_SCOPES, button: 'line-spacing', item: (l) => l.paragraphGroup.addSpaceAfter, monaco: 'lineMark' },
  { id: 'shading', scopes: PARAGRAPH_SCOPES, button: 'shading', monaco: 'lineMark' },
  { id: 'border', scopes: PARAGRAPH_SCOPES, button: 'borders', monaco: 'lineMark' },
  { id: 'list', scopes: PARAGRAPH_SCOPES, button: 'list', monaco: 'lineMark' },
  { id: 'Hebrew numbering', scopes: PARAGRAPH_SCOPES, button: 'list-menu', test: 'ribbon-number-library-hebrew1', monaco: 'lineMark' },
  { id: 'heading 1 (keys)', scopes: PARAGRAPH_SCOPES, key: 'Control+Alt+Digit1', monaco: 'lineMark' },
  { id: 'style (gallery)', scopes: PARAGRAPH_SCOPES, style: 'Heading2', monaco: 'lineMark' },
  { id: 'sort', scopes: ['lines'], button: 'sort', item: (l) => l.paragraphGroup.sortDescending, monaco: 'sort' },
  { id: 'show marks', scopes: ['caret'], key: 'Control+Shift+Digit8', monaco: 'showMarks', undoable: false },
  { id: 'list item a level down', scopes: ['listItem'], key: 'Control+m', monaco: 'indent', monacoScope: 'caret' },
  { id: 'Enter in a list', scopes: ['listItem'], key: 'Enter', monaco: 'enter', monacoScope: 'caret' },
  { id: 'footnote', scopes: ['caret'], key: 'Control+Alt+f', monaco: 'snippet', note: true },
  { id: 'endnote', scopes: ['caret'], key: 'Control+Alt+d', monaco: 'snippet', note: true },
  { id: 'type in a table cell', scopes: ['cell'], key: 'q', monaco: 'type', monacoScope: 'caret' },
  { id: 'insert table 3x3', scopes: ['caret'], tab: 'insert', button: 'insert-table', test: 'ribbon-table-3x3', monaco: 'tableSnippet' },
  { id: 'table row above', scopes: ['cell'], tab: 'insert', button: 'table-row-above', monaco: 'insertLineAbove', monacoScope: 'caret' },
  { id: 'table row below', scopes: ['cell'], tab: 'insert', button: 'table-row-below', monaco: 'insertLineBelow', monacoScope: 'caret' },
  { id: 'table new row (Tab in the last cell)', scopes: ['lastCell'], key: 'Tab', monaco: 'insertLineBelow', monacoScope: 'caret' },
  { id: 'table delete row', scopes: ['cell'], tab: 'insert', button: 'table-delete-row', monaco: 'deleteLine', monacoScope: 'caret' },
  { id: 'table column right', scopes: ['cell'], tab: 'insert', button: 'table-column-right', monaco: 'indent', monacoScope: 'table' },
  { id: 'table column left', scopes: ['cell'], tab: 'insert', button: 'table-column-left', monaco: 'indent', monacoScope: 'table' },
  { id: 'table delete column', scopes: ['cell'], tab: 'insert', button: 'table-delete-column', monaco: 'outdent', monacoScope: 'table' },
  { id: 'table merge cells', scopes: ['cells'], tab: 'insert', button: 'table-merge-cells', monaco: 'join', monacoScope: 'caret' },
  { id: 'table split cell', scopes: ['cell'], tab: 'insert', button: 'table-split-cell', test: 'ribbon-table-2x2', monaco: 'enter', monacoScope: 'caret' },
  { id: 'delete table', scopes: ['cell'], tab: 'insert', button: 'delete-table', monaco: 'deleteLine', monacoScope: 'table' },
]

/** In the Pages view each undo of any edit takes the same way, so it is timed for these only. */
const UNDONE_IN_PAGES = ['type a letter / caret', 'Enter / caret', 'cut (keys) / lines', 'paste 5 paragraphs (keys) / caret', 'bold (keys) / word', 'align centre (keys) / caret', 'list / lines', 'insert table 3x3 / caret', 'table row below / cell']

/** In our page: what the meter looks at, when the editor is idle, and how a selection is put. */
function installHands() {
  window.__pagedViewTimings = true
  console.debug = () => {}      // the edit trail's log lines are the rig's, not the command's (its performance measures stay)
  // the paged view tells its layout passes on the console (pagedView.ts trace): counted here, not printed
  let passSince = 0
  const info = console.info
  console.info = (...told) => {
    if (told[0] !== '[paged trace]' || (told[1] !== 'run start' && told[1] !== 'run end')) { info.apply(console, told); return }
    const pass = JSON.parse(told[2])
    if (pass.kind === 'idle') return
    passSince = told[1] === 'run start' ? performance.now() : 0
    if (told[1] === 'run end') performance.measure(`paged pass over ${pass.newLast - pass.first > 1000 ? 'the whole document' : 'the changed blocks'}`, { start: performance.now() - pass.ms, duration: pass.ms })
  }
  const meter = window.__speedMeter
  const hook = () => window.__fastDocViewTest
  meter.idle = () => {
    if (hook().state().editorIdle === false) return false
    if (!meter.onScreen && !meter.near().length) return false      // Pages: blank until the layout reaches the place again
    // Pages: the edit's own layout pass done. Not the idle passes over the rest of the document: after an undo they last for minutes
    return !passSince || performance.now() - passSince > 5000      // (a pass given up tells no end)
  }
  meter.isLaidOut = () => { const pages = hook().pagesState(); return !pages || (pages.dirtyBlocks === 0 && !pages.hasLayoutWork) }
  meter.rows = () => [...document.querySelectorAll('[data-fast-doc-view-text-root]')].map((text) => {
    const row = text.closest('[data-index], .paged-block[data-block]')
    return row && row.offsetParent !== null ? { text, index: Number(row.dataset.index ?? row.dataset.block) } : null
  }).filter(Boolean)
  meter.window = [0, 0]
  /** Only rows inside the viewport count (a jump: its target is shown once it is on the screen). */
  meter.onScreen = false
  /** Where the text stands counts too (the side bar moves it over, and wraps none of it where there is room). */
  meter.isPlaced = false
  /** The rows around the command as drawn: what is in them, how they look, where they stand against the first. Not what no one sees: a note's number in the file, what the next Enter asks. */
  meter.near = () => { const [from, to] = meter.window; return meter.rows().filter((row) => row.index >= from && row.index <= to) }
  /** As fastDocViewFormatDrawing.ts isSameDrawing: the page's drawing of a font size and the service's give a line's height as 1.15 and 1.1499, and their declarations in another order; the page keeps its own. */
  const asShown = (html) => html.replace(/ style="([^"]*)"/g, (_, style) => ` style="${style.replace(/line-height:([\d.]+)(?=;|$)/g, (_, height) => `line-height:${Number(height).toFixed(3)}`).split(';').sort().join(';')}"`)
  meter.signature = () => {
    let near = meter.near().map((row) => ({ ...row, box: row.text.getBoundingClientRect() }))
    if (meter.onScreen) near = near.filter(({ box }) => box.top > 100 && box.bottom < innerHeight)
    near.sort((a, b) => a.index - b.index || a.box.top - b.box.top)
    const top = near.length ? near[0].box.top : 0, left = near.length ? near[0].box.left : 0      // (sideways too: a page moves over when the pages' width settles)
    const marks = document.querySelector('.fdv-show-marks') ? 'marks\n' : ''
    return marks + (meter.isPlaced ? `at ${Math.round(left)}\n` : '') + near.map(({ text, index, box }) => `${index} ${Math.round(box.left - left)},${Math.round(box.top - top)} ${Math.round(box.width)}x${Math.round(box.height)} ${text.getAttribute('style') ?? ''} ${asShown(text.innerHTML.replace(/ data-(?:note-id="\d+|enter-read="\w+)"/g, ''))}`).join('\n')
  }
  const host = () => document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])')
  meter.focusText = () => { if (document.activeElement !== host()) host().focus({ preventScroll: true }) }
  const place = (element, offset) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    let last = null
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement.closest('[contenteditable="false"]')) continue
      last = node
      if (offset <= node.data.length) return [node, offset]
      offset -= node.data.length
    }
    return last ? [last, last.data.length] : [element, 0]
  }
  /** Selects from { block, cell?, at } to `to` (none: a caret); `at`: an offset, -1 for the text's end. */
  meter.select = (from, to = from) => {
    const of = ({ block, cell, at }) => {
      const row = meter.rows().find((one) => one.index === block)
      if (!row) throw new Error(`block ${block} is not drawn, only ${meter.rows().map((one) => one.index)}`)
      return place(cell === undefined ? row.text : row.text.querySelectorAll('td')[cell], at < 0 ? Infinity : at)
    }
    host().focus({ preventScroll: true })
    getSelection().setBaseAndExtent(...of(from), ...of(to))
    const active = document.activeElement
    meter.focused = `${active.tagName}.${active.className} ${host().contains(active) ? 'the text' : 'not the text'}, ${document.querySelectorAll('[contenteditable="true"]:has([data-fast-doc-view-text-root])').length} hosts`
  }
}

/** Close to Monaco is enough, not exactly the same (user, 2026-12-31); how close is our choice: three frames of a display of 60 a second, which nobody feels in a command (at two, an endnote was red by 1 ms: run 52985398138). */
const CLOSE_ENOUGH_MS = 3 * 1000 / 60
/** 1.5 frames of it. */
const LONGEST_FRAME_MS = 1.5 * 1000 / 60
/** `monacoResults`: null where speed is not judged (run-linux-rig.mjs): each command, its undo and its redo must still show what they should. */
/** The commands of a part: its half, and of those COMMAND_SPEED_ONLY=<regular expression> (while working on one). Whole commands, so that a command's `do` is told from one job. */
export function commandsOf(part) {
  const half = Number(part.split('-')[2] ?? 0), only = process.env.COMMAND_SPEED_ONLY ? new RegExp(process.env.COMMAND_SPEED_ONLY) : null
  return COMMANDS.filter((command, i) => (!half || i % 2 === half - 1) && (!only || only.test(command.id)))
}

/** Not close to Monaco. */
const isOver = (ours, theirs) => ours.ms > theirs.ms + CLOSE_ENOUGH_MS || ours.longest > theirs.longest + CLOSE_ENOUGH_MS
const isOverOneFrame = (command, ours) => command.oneFrame && (ours.frames > 1 || ours.longest > LONGEST_FRAME_MS)

export async function runCommandSpeed({ page, check, waitFor, root, log, frontendDir, part, monacoResults }) {
  const [view, place] = part.split('-')
  if (!/^(flow|pages)-(start|middle|end)(-[12])?$/.test(part)) throw new Error(`--command-speed ${part}: <flow|pages>-<start|middle|end>[-1|-2]`)
  const base = PLACES[place]
  const monaco = monacoResults !== null && fs.existsSync(monacoResults) ? JSON.parse(fs.readFileSync(monacoResults, 'utf8')) : { results: {} }
  if (monacoResults !== null) log(`SPREAD command-speed ${spread(monaco.results)} ms: how far apart the medians of Monaco's own two halves are, the middle one of ${Object.keys(monaco.results).length} actions`)
  const locale = (name) => ['he', 'en'].map((lang) => JSON.parse(fs.readFileSync(path.join(frontendDir, 'src', 'i18n', 'locales', lang, `${name}.json`), 'utf8')))
  const docLabels = (pick) => locale('fastDocView').map(pick), bookLabels = (pick) => locale('bookView').map(pick)
  const artifacts = path.resolve(process.env.NOTEBOOK_ARTIFACTS ?? path.join(root, 'notebook-artifacts'))
  fs.mkdirSync(artifacts, { recursive: true })
  const file = path.join(root, 'command-speed-50k.docx')
  writeDocument(file)

  // the meter's listeners before the page's own, so an event a handler of the app stops is still seen
  await page.addInitScript(installMeter)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitFor('test hooks after the reload', () => page.evaluate(() => !!window.__khTest && !!window.__speedMeter?.arm), 60_000)
  // the right-click menu's paste reads the clipboard, which WebView2 asks the user about: allowed, as the user would
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch((error) => log(`clipboard permission: ${error.message}`))
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await page.evaluate(installHands)
  const settled = () => page.evaluate(() => window.__speedMeter.settled())
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const pages = () => page.evaluate(() => window.__fastDocViewTest?.pagesState() ?? null)

  const scrollTo = async (block) => {
    const isDrawn = () => page.evaluate((b) => window.__speedMeter.rows().some((row) => row.index === b), block)
    await page.evaluate((b) => { void window.__fastDocViewTest.scrollToBlock(b) }, block)
    if (!await waitFor(`block ${block} drawn`, isDrawn, 15_000).then(() => true, () => false)) {
      // a reader's blank screen, or a fault of this test: what is on the screen, and what the view says of itself
      const seen = await page.evaluate(() => {
        const viewport = [...document.querySelectorAll('.windowed-scroller-viewport')].find((one) => one.getBoundingClientRect().height > 0)
        const box = viewport?.getBoundingClientRect()
        const inView = (one) => { const r = one.getBoundingClientRect(); return !!box && r.height > 0 && r.bottom > box.top && r.top < box.bottom }
        return { scrollTop: viewport?.scrollTop, scrollHeight: viewport?.scrollHeight, blocks: window.__speedMeter.rows().map((row) => row.index),
          pages: [...document.querySelectorAll('.paged-page')].filter(inView).map((one) => one.textContent.length), text: document.elementFromPoint(box ? box.left + box.width / 2 : 0, box ? box.top + box.height / 2 : 0)?.className }
      })
      // what the jump itself answers: true = landed, false = its rows were refused, nothing = no scroller, 'pending' = still waiting
      const answer = await page.evaluate((b) => Promise.race([Promise.resolve(window.__fastDocViewTest.scrollToBlock(b)).then((landed) => landed ?? 'nothing', String),
        new Promise((resolve) => setTimeout(() => resolve('pending'), 3000))]), block)
      const { search, ...told } = await state()
      log(`NOT DRAWN block ${block}: the jump answered ${answer}; ${JSON.stringify(seen)}; state ${JSON.stringify(told).slice(0, 1500)}; pages ${JSON.stringify(await pages())}`)
      await page.screenshot({ path: path.join(artifacts, `not-drawn-${block}-${Date.now()}.png`) }).catch(() => {})
      throw new Error(`block ${block} not drawn after a jump`)
    }
    // the Pages view's jump shows the block's page from its top: the block itself brought up, as the reader who edits it sees it
    if (view === 'pages' && await pages()) {
      await page.evaluate((b) => window.__speedMeter.rows().find((row) => row.index === b)?.text.scrollIntoView({ block: 'start' }), block)
      await page.waitForTimeout(300)
      await waitFor(`block ${block} still drawn`, () => page.evaluate((b) => window.__speedMeter.rows().some((row) => row.index === b), block), 15_000)
    }
  }

  let opened = false
  await check(`command speed ${part}: the 50k document open for editing`, async () => {
    await page.evaluate((p) => {
      const name = p.split(/[\\/]/).pop()
      window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
    }, file)
    await waitFor('the text', async () => ((await state())?.blockCount ?? 0) > 0, 90_000)
    await waitFor('the index', async () => (await state()).isIndexComplete, 120_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), view === 'pages')
    await waitFor(`the ${view} view`, async () => view === 'pages' ? ((await pages())?.mountedPages ?? 0) > 0 : (await pages()) === null, 60_000)
    await page.locator('[data-fast-doc-view-text-root]:visible').first().click()
    const began = Date.now()
    await page.waitForTimeout(3000)
    await waitFor('the layout settled', () => page.evaluate(() => window.__speedMeter.isLaidOut()), 240_000)
    const seen = await page.evaluate(() => ({ window: [innerWidth, innerHeight], ratio: devicePixelRatio, agent: navigator.userAgent }))
    // (the service counts the section's end as a block of its own: the last one)
    if ((await state()).blockCount < PARAGRAPHS) throw new Error(`${(await state()).blockCount} blocks`)
    await scrollTo(base)
    const text = await page.evaluate((block) => window.__speedMeter.rows().find((row) => row.index === block).text.textContent, base)
    if (text !== textOf(base)) throw new Error(`block ${base} is "${text}"`)
    opened = true
    return `layout settled after ${Date.now() - began} ms, ${JSON.stringify(seen)}`
  }, 600_000)
  if (!opened) return

  // ── the hands: selection, buttons, menus ──
  const wordAt = textOf(base).indexOf(WORD)
  const target = (block, at, cell) => ({ block: base + block, at, cell })
  const selections = {
    caret: [target(0, wordAt + 3)], lineStart: [target(1, 0)], word: [target(0, wordAt), target(0, wordAt + WORD.length)],
    paragraph: [target(0, 0), target(0, -1)], lines: [target(0, 0), target(LINES - 1, -1)], listItem: [target(LIST_AT + 1, -1)],
    cell: [target(TABLE_AT, 2, 4)], lastCell: [target(TABLE_AT, -1, 8)], cells: [target(TABLE_AT, 0, 1), target(TABLE_AT, -1, 4)],
    away: [target(5, textOf(base + 5).indexOf(WORD)), target(5, textOf(base + 5).indexOf(WORD) + WORD.length)],
  }
  selections.formatted = selections.word
  selections.find = [target(0, 0), target(0, wordAt + WORD.length)]      // on the match, so one press replaces it (useVsCodeFind.ts replaceOne)
  const select = (scope) => page.evaluate((places) => window.__speedMeter.select(...places), selections[scope])
  /**
   * The press of a timed click: the pointer is brought there first, as a hand does it, and only the button is timed. Playwright's own `click`
   * looks up what is under the pointer in the page's thread during the press, between the event's time stamp and the app's work: no key
   * press, Monaco's nor ours, carries that.
   */
  const click = async (locator, type = 'click') => {
    await locator.hover({ timeout: 10_000 })
    return mousePress(page, type)
  }
  /** A ribbon control, behind its group's "more" button when the window is too narrow for it. */
  const control = async (test) => {
    const wanted = page.locator(`[data-test="${test}"]`).first()
    if (await wanted.count()) return wanted
    const more = page.locator('[data-test^="ribbon-overflow-"]')
    for (let i = 0; i < await more.count(); i++) {
      await more.nth(i).click()
      if (await wanted.count()) return wanted
      await more.nth(i).click()
    }
    throw new Error(`no "${test}" on the open ribbon tab, nor behind its more buttons`)
  }
  const menuItem = async (names) => {
    const items = page.locator('.context-menu .context-menu-item')
    await items.first().waitFor({ timeout: 10_000 })
    const texts = await items.evaluateAll((all) => all.map((item) => (item.querySelector('.item-label') ?? item).textContent.trim()))
    const at = texts.findIndex((text) => names.includes(text))
    if (at < 0) throw new Error(`no menu item ${names.join(' / ')} among ${texts.join(', ')}`)
    return items.nth(at)
  }
  /** A button at the tab strip's end, or its row in the layout menu when it does not fit there. */
  const stripButton = async (test, names) => {
    const button = page.locator(`[data-test="${test}"]`).first()
    if (await button.count()) return button
    await page.locator('[data-test="ribbon-fold"]').click()
    return menuItem(names)
  }
  const isSideOpen = () => page.locator('.reader-side-bar').count().then((count) => count > 0)
  const sideShown = async (shown) => { if (await isSideOpen() !== shown) { await page.locator('[data-test="ribbon-toc"]').click(); await page.locator('.reader-side-bar').waitFor({ state: shown ? 'visible' : 'detached', timeout: 10_000 }) } }
  const keys = async (...pressed) => { for (const key of pressed) { await page.keyboard.press(key); await settled() } }

  async function stripPress(strip) {
    switch (strip) {
      case 'undo': await keys('Control+b'); return click(await stripButton('ribbon-undo', docLabels((l) => l.ribbon.undo)))
      case 'redo': await keys('Control+b', 'Control+z'); return click(await stripButton('ribbon-redo', docLabels((l) => l.ribbon.redo)))
      case 'undo-list': {
        await keys('Control+b', 'Control+i', 'Control+b')
        await page.locator('[data-test="ribbon-undo-list"]').click({ timeout: 10_000 })
        const steps = page.locator('.edit-history-step')
        await steps.nth(2).waitFor({ timeout: 10_000 })
        return click(steps.nth(2))
      }
      case 'zoom-in': return click(page.locator('[data-test="ribbon-zoom-in"]'), 'pointerdown')
      case 'toc': return click(page.locator('[data-test="ribbon-toc"]'))
    }
  }
  const press = (command, scope) => async () => {
    if (command.key) return keyPress(page, command.key)
    if (command.strip) return stripPress(command.strip)
    if (command.side) {
      await sideShown(true)
      const row = page.locator('.reader-side-bar').getByText(HEADING_TEXT(HEADINGS[place === 'end' ? 0 : 1])).first()
      await row.waitFor({ timeout: 10_000 })
      return click(row)
    }
    if (command.menu) {
      const at = await page.evaluate(() => { const box = getSelection().getRangeAt(0).getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 } })
      await page.mouse.click(at.x, at.y, { button: 'right' })
      return click(await menuItem(bookLabels(command.menu)))
    }
    if (command.style) {
      const styles = page.locator('[data-test="ribbon-style"]')
      const at = (await styles.evaluateAll((all) => all.map((tile) => tile.dataset.style.replace(/\s/g, '').toLowerCase()))).indexOf(command.style.toLowerCase())
      if (at < 0) throw new Error(`no style ${command.style} in the gallery's row`)
      return click(styles.nth(at))
    }
    if (scope === 'find') return click(page.locator(`[data-test="${command.test}"]`))
    const button = await control(`ribbon-${command.button}`)
    if (!command.item && !command.test) return click(button)
    await button.click({ timeout: 10_000 })
    if (command.item && !await page.locator('.context-menu .context-menu-item').first().waitFor({ timeout: 2_000 }).then(() => true, () => false)) {
      log(`${command.id}: the menu did not open at the first click`)
      await button.click({ timeout: 10_000 })
    }
    return click(command.item ? await menuItem(docLabels(command.item)) : page.locator(`[data-test^="${command.test}"]`).first())
  }
  /** After a round of a command that Ctrl+Z does not take back (it is no edit, or is itself an undo). */
  const cleanups = {
    redo: () => keys('Control+z'), 'zoom-in': () => page.evaluate(() => window.__fastDocViewTest.setZoom(100)), toc: () => sideShown(false),
  }

  const heading = HEADINGS[place === 'end' ? 0 : 1]
  const showPages = async (on) => {
    await page.evaluate((shown) => window.__fastDocViewTest.setPagesView(shown), on)
    await waitFor(`the ${on ? 'pages' : 'flow'} view`, async () => on ? ((await pages())?.mountedPages ?? 0) > 0 : (await pages()) === null, 60_000)
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    if (on) await waitFor('the layout settled', () => page.evaluate(() => window.__speedMeter.isLaidOut()), 120_000)
  }
  /**
   * The Pages view after a round. `undo`: undone there (timeCommand's undoesLast), and the layout waited for, so the next round is
   * not timed beside its idle passes. `restore` (the block count and the texts kept): the undo made in the file and the blocks read again;
   * else: undone in the flow view and the pages laid out afresh.
   */
  const afterPagesRound = (how, top, isNote = false) => async (isUndone) => {
    if (isNote) await page.keyboard.press('Escape')
    if (how === 'undo') await waitFor('the layout settled', () => page.evaluate(() => window.__speedMeter.isLaidOut()), 60_000)
    else if (how === 'restore') {
      const told = await page.evaluate(async ([first, last]) => {
        const undone = await window.__fastDocViewTest.serviceEdit({ action: 'undo' })
        await window.__fastDocViewTest.refetchRange(first, last)
        return undone
      }, [top, top + 12])
      if (told.error) throw new Error(`restoring: ${told.error}`)
    } else {
      await showPages(false)
      if (!isUndone) { await scrollTo(top); await page.evaluate(() => window.__speedMeter.focusText()); await page.keyboard.press('Control+z') }
      await settled()
      await showPages(true)
      await scrollTo(top)
    }
    await settled()
  }

  /** After a command that failed: whatever it left in the document undone in the file (every timed round undoes its own), and all read again. */
  const cleaned = async (blocks) => {
    if (view === 'pages') await showPages(false)
    await page.keyboard.press('Escape')
    await page.evaluate((range) => Object.assign(window.__speedMeter, { window: range, onScreen: false }), [base - 1, base + 7])
    await scrollTo(base - 1)
    await page.evaluate(() => window.__speedMeter.focusText())
    const undoButton = page.locator('[data-test="ribbon-undo"]').first()
    for (let i = 0; i < 40 && await undoButton.isEnabled(); i++) { await page.keyboard.press('Control+z'); await page.waitForTimeout(250) }
    if (await undoButton.isEnabled()) throw new Error('the document could not be put back: 40 undos were not enough')
    // what was undone in the file alone (afterPagesRound's restore) is read again
    await page.evaluate(() => window.__fastDocViewTest.reloadAll())
    await waitFor('the document as it was', async () => (await state()).blockCount === blocks, 30_000)
    await scrollTo(base - 1)
    await settled()
    if (view === 'pages') await showPages(true)
  }

  const { blockCount } = await state()
  if (view === 'pages') {
    await check(`command speed ${part}: the text's own keys`, async () => {
      const routes = () => page.evaluate(() => window.__khTest.tabStore.tabs.map((one) => one.route))
      const before = await routes(), blocks = (await state()).blockCount
      await page.evaluate((range) => Object.assign(window.__speedMeter, { window: range, onScreen: false }), [base - 1, base + 7])
      await select('word')
      await page.keyboard.press('Control+u')
      await page.waitForTimeout(1500)
      const after = await routes()
      if (after.length === before.length) return 'Ctrl+U underlines, and opens no page of the app'
      await page.evaluate((path) => { const { tabStore } = window.__khTest; tabStore.activeTabId = tabStore.tabs.find((one) => one.localFilePath === path).id }, file)
      await waitFor('the document shown again', async () => (await state())?.isIndexComplete, 60_000)
      await cleaned(blocks)
      throw new Error(`Ctrl+U in the text opened ${after.at(-1)}: the app took a key of the text (useAppTitleBarShortcuts.ts isTextEditingKey)`)
    })
  }

  let tab = 'home'
  /** `how`: 'undo' = undo and redo timed too; Pages only: 'restore', 'afresh' (afterPagesRound) = the command alone. */
  async function run(command, scope, rounds, how) {
    if ((command.tab ?? 'home') !== tab) { tab = command.tab ?? 'home'; await page.locator(`[data-test="ribbon-tab-${tab}"]`).click() }
    const isLow = ['cell', 'cells', 'lastCell', 'listItem'].includes(scope)      // the table and the list, under the paragraphs
    await page.evaluate(([range, onScreen, isPlaced]) => Object.assign(window.__speedMeter, { window: range, onScreen, isPlaced }),
      command.side ? [view === 'pages' ? [heading - 45, heading + 45] : [heading, heading + 1], true, false] : [isLow ? [base + 5, base + 11] : [base - 1, base + 7], false, command.strip === 'toc'])
    const top = isLow ? base + 4 : base - 1
    await scrollTo(top)
    await settled()
    if (command.clip) { await select(command.clip); await page.keyboard.press('Control+c'); await page.waitForTimeout(300) }
    const isBolded = scope === 'formatted' || command.painted
    if (isBolded) {       // a bold word: what Ctrl+Space clears, or what the painter copies from
      await select(command.painted ? 'away' : 'word')
      await keys('Control+b')
      if (command.painted) await page.keyboard.press('Control+Shift+c')
    }
    if (scope === 'find') {
      await select('caret')
      await page.keyboard.press('Control+h')
      await page.locator('[data-test="find-input"]').first().fill(textOf(base).slice(0, wordAt + WORD.length))
      await page.locator('[data-test="replace-input"]').first().fill('other words')
      await waitFor('the match', async () => { const { search } = await state(); return !search.isSearching && search.matchCount > 0 }, 30_000)
    }
    try {
      return await timeCommand({
        page, rounds, type: command.key ? 'keydown' : command.strip === 'zoom-in' ? 'pointerdown' : 'click', firstFrame: command.firstFrame,
        undoable: how === 'undo' && command.undoable !== false, undoesLast: view === 'flow' || how === 'undo',
        select: async () => {
          // a first jump: the page's block cache (800, the farthest from the reader go first) filled from other places
          if (command.isFirstJump) for (const place of [5_000, 10_000, 15_000, 20_000, 25_000, 30_000]) { await scrollTo(place); await settled() }
          if (command.side) { await scrollTo(top); await settled() }
          await select(scope)
        },
        prepare: press(command, scope),
        beforeUndo: async () => { if (command.note) await page.keyboard.press('Escape'); await page.evaluate(() => window.__speedMeter.focusText()) },
        cleanup: command.id === 'show marks' ? () => keys('Control+Shift+Digit8') : command.strip || command.undoable === false ? cleanups[command.strip] : view === 'pages' ? afterPagesRound(how, top, command.note) : undefined,
      })
    } finally {
      if (scope === 'find') await page.locator('[data-test="find-close"]').first().click().catch(() => {})
      await page.keyboard.press('Escape')      // a menu a failure left open
      if (command.side) await sideShown(false).catch(() => {})
      if (isBolded && view === 'pages') await afterPagesRound('restore', top)(false).catch(() => {})
      else if (isBolded) { await page.evaluate(() => window.__speedMeter.focusText()); await keys('Control+z').catch(() => {}) }
    }
  }

  // ── the table ──
  const results = [], failures = [], over = []
  /** The service calls of the round nearest the median, for the cause. */
  const callsOf = (rounds) => [...rounds].sort((a, b) => a.ms - b.ms)[rounds.length >> 1].calls
  const longFrame = (rounds) => rounds.map((r) => r.long).filter(Boolean).sort((a, b) => b.ms - a.ms)[0] ?? null
  const wanted = commandsOf(part)
  /** Pages: the commands that keep the texts and the count first, on a layout no undo has dropped. */
  const isInPlace = (command) => ['mark', 'lineMark', 'indent', 'outdent'].includes(command.monaco) && !command.strip && !command.tab
  const jobs = wanted.flatMap((command) => command.scopes.map((scope) => ({ command, scope, how: view === 'flow' || UNDONE_IN_PAGES.includes(`${command.id} / ${scope}`) ? 'undo' : isInPlace(command) ? 'restore' : 'afresh' })))
  jobs.push(...jobs.filter((job) => view === 'pages' && job.how === 'undo' && isInPlace(job.command)).map((job) => ({ ...job, how: 'restore' })))
  const order = ({ command, how }) => view === 'flow' ? 0 : ['undo', 'redo', 'undo-list'].includes(command.strip) ? 3 : { restore: 0, afresh: 1, undo: 2 }[how]
  jobs.sort((a, b) => order(a) - order(b))
  for (const { command, scope, how } of jobs) {
    const name = `${command.id} / ${scope}${view === 'pages' && how === 'undo' ? ' (undo, redo)' : ''}`
    await check(`command speed ${part}: ${name}`, async () => {
      if ((await pages() !== null) !== (view === 'pages')) await showPages(view === 'pages')      // a failure before left the other view
      if ((await pages() !== null) !== (view === 'pages')) throw new Error(`not the ${view} view`)
      let timed
      const theirsOf = (action) => monaco.results[`${command.monaco}|${command.monacoScope ?? scope}|${command.monacoAction ?? action}`] ?? null
      const isSlow = () => ['do', 'undo', 'redo'].some((action) => {
        if (!timed[action].length) return false
        const ours = summary(timed[action]), theirs = theirsOf(action)
        return isOverOneFrame(command, ours) || (theirs && isOver(ours, theirs))
      })
      try {
        timed = await run(command, scope, ROUNDS, how)
        if (monacoResults !== null && isSlow()) {
          log(`AGAIN ${name}: over the limit in ${ROUNDS} rounds, measured with ${ROUNDS_TO_BE_SURE}`)
          timed = await run(command, scope, ROUNDS_TO_BE_SURE, how)
        }
      } catch (error) {
        if (monacoResults === null && error.message.startsWith('no menu item Tahoma ')) {      // (the Linux rig)
          await cleaned(blockCount)
          return { notChecked: 'no Tahoma on this machine' }
        }
        failures.push(`${name}: ${error.message.split('\n')[0]}`)
        if (error.told) {      // each row that differs, not the look's beginning
          const want = String(error.told.want).split('\n'), seen = String(error.told.seen).split('\n')
          const differ = Array.from({ length: Math.max(want.length, seen.length) }, (_, i) => i).filter((i) => want[i] !== seen[i])
          log(`NOTSHOWN ${name}: ${differ.length} of ${want.length} rows differ (${seen.length} seen)${differ.slice(0, 6).map((i) => `\n  want ${want[i]?.slice(0, 400)}\n  seen ${seen[i]?.slice(0, 400)}`).join('')}`)
        }
        await page.screenshot({ path: path.join(artifacts, `${part}-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {})
        const seen = await page.evaluate(() => { window.__speedMeter.armed = null; return { focusedAtSelect: window.__speedMeter.focused, isOpen: !!window.__fastDocViewTest, tab: window.__khTest.tabStore.activeTab?.route } })
        log(`FAILED ${name}: ${error.message.split('\n')[0]}; ${JSON.stringify(seen)}`)
        if (!seen.isOpen) {      // the key went to the app and opened another tab: back to the document, for the commands after
          await page.evaluate((file) => { const { tabStore } = window.__khTest; const tab = tabStore.tabs.find((one) => one.localFilePath === file); tabStore.activeTabId = tab.id }, file)
          await waitFor('the document shown again', async () => (await state())?.isIndexComplete, 60_000)
          await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), view === 'pages')
        }
        await cleaned(blockCount)
        throw new Error(`not measured: ${error.message}`)
      }
      const told = [], shown = []
      for (const action of ['do', 'undo', 'redo']) {
        if (!timed[action].length || (action === 'do' && results.some((r) => r.command === command.id && r.scope === scope && r.action === 'do'))) continue
        const ours = summary(timed[action]), theirs = theirsOf(action)
        const line = { view, place, command: command.id, scope, action, ours, monaco: theirs, monacoCommand: command.monaco, ratio: theirs && rounded(ours.ms / theirs.ms), long: longFrame(timed[action]), calls: callsOf(timed[action]) }
        results.push(line)
        const beside = command.beside && monaco.results[`${command.beside}|${scope}|${action}`]
        shown.push(`${action} ${ours.ms}/${theirs?.ms ?? '?'}${beside ? ` (${command.beside} ${beside.ms})` : ''}`)
        log(`RESULT command-speed ${JSON.stringify(line)}`)
        if (monacoResults === null) continue
        if (isOverOneFrame(command, ours)) told.push(`${action} shown in frame ${ours.frames}, the longest ${ours.longest} ms (one frame of ${rounded(LONGEST_FRAME_MS)})`)
        if (!theirs) told.push(`${action}: Monaco's ${command.monaco} was not measured`)
        else if (isOver(ours, theirs)) {
          told.push(`${action} ${ours.ms} ms, longest frame ${ours.longest} (Monaco ${theirs.ms}, ${theirs.longest}; ${rounded(CLOSE_ENOUGH_MS)} over is close enough)`)
          over.push({ command, scope, how, excess: ours.ms - theirs.ms })
        }
      }
      if (told.length) throw new Error(`over Monaco: ${told.join('; ')}`)
      return `ours / Monaco ms: ${shown.join(', ')}`
    }, 600_000)      // (its rounds end sooner by themselves: timeCommand; a check that ends here stops the checks after it)
    fs.writeFileSync(path.join(artifacts, `command-speed-${part}.json`), JSON.stringify({ part, monaco, results, failures }, null, 1))
  }

  await check(`command speed ${part}: the clicks' answers are read in their own frames`, async () => {
    const { taken, missed } = await page.evaluate(() => window.__khReplies)
    if (wanted.some((one) => !one.key && !one.clip) && taken <= missed) throw new Error(`${taken} read in the click's frame, ${missed} not there by then (serviceReplyBuffer.ts)`)
    return `${taken} read in the click's frame, ${missed} not there by then`
  })

  // why: the commands furthest over Monaco once more under the CPU profiler, its own cost in the numbers
  await check(`command speed ${part}: CPU profiles of the commands over Monaco`, async () => {
    const worstOf = new Map()
    for (const one of over) if (one.excess > (worstOf.get(one.command.id)?.excess ?? -Infinity)) worstOf.set(one.command.id, one)
    const session = await page.context().newCDPSession(page)
    const chosen = [...worstOf.values()].sort((a, b) => b.excess - a.excess).slice(0, 12)
    for (const { command, scope, how } of chosen) {
      await session.send('Profiler.enable')
      await session.send('Profiler.setSamplingInterval', { interval: 200 })
      await session.send('Profiler.start')
      try { await run(command, scope, 3, how) } catch (error) { log(`profile of ${command.id}: ${error.message}`) }
      const { profile } = await session.send('Profiler.stop')
      logProfile(`${command.id} / ${scope}`, profile, 18)
      fs.writeFileSync(path.join(artifacts, `${part}-${command.id.replace(/\W+/g, '-')}.cpuprofile`), JSON.stringify(profile))
    }
    return `${chosen.length} profiled of ${over.length} timings over Monaco`
  }, 900_000)
}
