/**
 * Monaco's side of the command speed test (notebook-live.yml, scenarios command-speed-...): the same 50,000 paragraphs as lines in Monaco
 * (monaco-editor from npm) in the runner's own Edge, whose engine the app's WebView2 is; real keys, the same meter and the same rounds
 * (command-speed-meter.mjs). Writes the numbers for the rig to compare with, and prints MONACO RESULT lines.
 *   node e2e-hosted/monaco-command-speed.mjs <view-place[-half]> <monaco-editor folder> <results.json>        (only what the part's commands stand beside)
 *
 * Monaco has no formatting, notes or tables; each of ours stands beside the command of Monaco that does the same kind of work on the text:
 *   mark             a character format puts something at both ends of the selection = Toggle Block Comment (blockCommentCommand.ts)
 *   lineMark         a paragraph format, list or style changes something on each line = Toggle Line Comment (lineCommentCommand.ts)
 *   indent, outdent  a level on each line (shiftCommand.ts); a table's column = the same on the table's lines
 *   snippet          a note or a table put in at the caret, the caret then inside it (snippetSession.ts)
 *   insertLine*, deleteLine, join   a table row in, out; two cells into one (linesOperations.ts)
 *   showMarks        the marks shown = whitespace rendered (the renderWhitespace option)
 *   zoom             a bigger font (Editor Font Zoom In, fontZoom.ts); narrow: the editor laid out narrower, as when a side bar opens;
 *                    narrowWrapped: the same with word wrap on, so that its text is wrapped again as a page's is
 *   reveal           a line far away shown with the caret on it, as an outline entry picked (editor.revealLineNearTop)
 *   the rest         the same command in both
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { chromium } from 'playwright'
import { commandsOf } from './command-speed-scenario.mjs'
import { HEADINGS, LINES, PARAGRAPHS, PLACES, TABLE_ROWS, WORD, installMeter, keyPress, kindOf, mousePress, summary, textOf, timeCommand } from './command-speed-meter.mjs'

const [part, monacoDir, output] = process.argv.slice(2)
const base = PLACES[part.split('-')[1]]
const lines = []
let first = 0, table = 0                 // the first target's line, and the table's (1-based)
for (let i = 0; i < PARAGRAPHS; i++) {
  if (i === base) first = lines.length + 1
  const kind = kindOf(i)
  if (kind === 'table') {
    if (i > base && !table) table = lines.length + 1
    lines.push(...TABLE_ROWS.map((row) => `    ${row.join('\t')}`))
  } else lines.push((kind === 'target' ? '    ' : '') + textOf(i))
}

/** The line the outline's pick shows: the heading's. */
const away = lines.indexOf(textOf(HEADINGS[part.split('-')[1] === 'end' ? 0 : 1])) + 1

const vs = path.join(monacoDir, 'min', 'vs')
const server = http.createServer((request, response) => {
  const url = decodeURIComponent(request.url.split('?')[0])
  if (url === '/') {
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end(`<!doctype html><html><body style="margin:0"><div id="e" style="width:1200px;height:700px"></div>
<script src="/vs/loader.js"></script><script>require.config({ paths: { vs: '/vs' } }); require(['vs/editor/editor.main'], () => { window.monacoReady = true })</script></body></html>`)
    return
  }
  const file = path.join(vs, url.replace(/^\/vs\//, ''))
  if (!file.startsWith(vs) || !fs.existsSync(file)) { response.writeHead(404); response.end(); return }
  response.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'application/octet-stream' })
  fs.createReadStream(file).pipe(response)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge', headless: false } : {})
const results = {}, failures = []
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 700 }, permissions: ['clipboard-read', 'clipboard-write'] })
  await page.addInitScript(installMeter)
  await page.goto(`http://127.0.0.1:${server.address().port}/`)
  await page.waitForFunction(() => window.monacoReady, null, { timeout: 120_000 })
  await page.evaluate(([value, tableText, away]) => {
    // a language of comment marks only: no tokenizer, so Monaco pays for no colouring
    monaco.languages.register({ id: 'plain' })
    monaco.languages.setLanguageConfiguration('plain', { comments: { lineComment: '//', blockComment: ['/*', '*/'] } })
    const editor = window.editor = monaco.editor.create(document.getElementById('e'), { value, language: 'plain', automaticLayout: false, minimap: { enabled: false } })
    const { KeyMod, KeyCode } = monaco
    const chord = KeyMod.CtrlCmd | KeyMod.Alt | KeyMod.Shift
    for (const [code, command] of [[KeyCode.KeyU, 'editor.action.transformToUppercase'], [KeyCode.KeyS, 'editor.action.sortLinesDescending'], [KeyCode.KeyJ, 'editor.action.joinLines'], [KeyCode.KeyZ, 'editor.action.fontZoomIn'], [KeyCode.KeyB, 'editor.action.blockComment']])
      monaco.editor.addKeybindingRule({ keybinding: chord | code, command })
    const snippet = (text) => () => editor.getContribution('snippetController2').insert(text)
    editor.addCommand(chord | KeyCode.KeyN, snippet('[$1]$0'))
    editor.addCommand(chord | KeyCode.KeyT, snippet(tableText))
    editor.addCommand(chord | KeyCode.KeyW, () => editor.updateOptions({ renderWhitespace: 'all' }))
    editor.addCommand(chord | KeyCode.KeyL, () => editor.layout({ width: 950, height: 700 }))
    editor.addCommand(chord | KeyCode.KeyR, () => { editor.setPosition({ lineNumber: away, column: 1 }); editor.revealLineNearTop(away) })
    const meter = window.__speedMeter
    meter.window = [0, 0]
    meter.marks = false
    /**
     * The text of the lines around the command as drawn (Monaco keeps a changing number of lines outside the viewport, so only those).
     * The text, not the markup: Monaco marks brackets and unusual letters in it about 100 ms later, which is not the command's result.
     */
    meter.signature = () => {
      const [from, to] = meter.window
      const height = editor.getOption(monaco.editor.EditorOption.lineHeight)
      const top = editor.getDomNode().getBoundingClientRect().top - editor.getScrollTop()
      const drawn = new Map([...document.querySelectorAll('.view-lines > .view-line')].map((line) => [Math.round(line.getBoundingClientRect().top - top), line.textContent]))
      const near = []
      for (let number = from; number <= to; number++) near.push({ number, text: drawn.get(Math.round(editor.getTopForLineNumber(number))) })
      // whitespace is drawn over the text (whitespace.ts), not in it
      const marks = meter.marks ? document.querySelectorAll('.view-overlays svg').length > 0 : ''
      return `${document.querySelector('.monaco-editor').offsetWidth} ${height} ${marks}\n${near.map(({ number, text }) => `${number} ${text}`).join('\n')}`
    }
  }, [lines.join('\n'), `\n${'${1:a}\t${2:b}\t${3:c}\n'.repeat(3)}$0`, away])
  const version = JSON.parse(fs.readFileSync(path.join(monacoDir, 'package.json'), 'utf8')).version
  const agent = await page.evaluate(() => navigator.userAgent)
  console.log(`MONACO ${version}, ${agent}, ${lines.length} lines`)

  const at = 4 + textOf(base).indexOf(WORD) + 1
  const selections = {
    caret: [first, at + 3, first, at + 3], lineStart: [first + 1, 1, first + 1, 1], word: [first, at, first, at + WORD.length], paragraph: [first, 1, first, lines[first - 1].length + 1],
    lines: [first, 1, first + LINES - 1, lines[first + LINES - 2].length + 1], table: [table, 1, table + 2, lines[table + 1].length + 1],
  }
  const select = (scope) => page.evaluate((range) => { window.editor.focus(); window.editor.setSelection(new monaco.Selection(...range)) }, selections[scope])
  const show = (line) => page.evaluate((one) => window.editor.setScrollTop(window.editor.getTopForLineNumber(Math.max(1, one - 1))), line)
  const chord = (letter) => `Control+Alt+Shift+${letter}`
  const edits = ['caret', 'word', 'lines'], ranges = ['word', 'paragraph', 'lines'], perLine = ['caret', 'paragraph', 'lines', 'table']
  /** A row of Monaco's own right-click menu, the pointer on it: its paste asks the browser for the clipboard's text (clipboard.ts, navigator.clipboard.readText), as ours does. */
  const fromMenu = (name) => async () => {
    const at = await page.evaluate(() => { const { top, left, height } = window.editor.getScrolledVisiblePosition(window.editor.getPosition()), box = window.editor.getDomNode().getBoundingClientRect(); return { x: box.left + left - 2, y: box.top + top + height / 2 } })
    await page.mouse.click(at.x, at.y, { button: 'right' })
    await page.getByRole('menuitem', { name, exact: false }).first().hover({ timeout: 10_000 })
    await page.waitForTimeout(200)       // a menu just opened takes no button yet (menu.ts, runOnceToEnableMouseUp: 100 ms)
    return mousePress(page, 'mouseup')
  }
  const back = (run) => ({ undoable: false, cleanup: () => page.evaluate(run) })
  const commands = [
    ['type', edits, 'q'], ['enter', edits, 'Enter'], ['backspace', edits, 'Backspace'], ['joinBack', ['lineStart'], 'Backspace'], ['delete', ['caret'], 'Delete'], ['deleteWord', ['caret'], 'Control+Backspace'],
    ['cut', ['word', 'lines'], 'Control+x'], ['copy', ['word', 'lines'], 'Control+c', { firstFrame: true, undoable: false }],
    ['paste', ['caret'], 'Control+v', { clip: 'word' }], ['pasteLines', ['caret'], 'Control+v', { clip: 'lines' }],
    ['menuCut', ['word'], null, { menu: 'Cut' }], ['menuPaste', ['caret'], null, { menu: 'Paste', clip: 'word' }],
    ['selectAll', ['caret'], 'Control+a', { firstFrame: true, undoable: false }], ['replaceOne', ['caret'], 'Control+Shift+Digit1', { find: true }],
    ['mark', ranges, chord('b')], ['lineMark', perLine, 'Control+Slash'], ['case', ranges, chord('u')], ['indent', perLine, 'Control+BracketRight'], ['outdent', perLine, 'Control+BracketLeft'],
    ['sort', ['lines'], chord('s')], ['snippet', ['caret'], chord('n')], ['tableSnippet', ['caret'], chord('t')],
    ['insertLineAbove', ['caret'], 'Control+Shift+Enter'], ['insertLineBelow', ['caret'], 'Control+Enter'], ['deleteLine', ['caret', 'table'], 'Control+Shift+k'], ['join', ['caret'], chord('j')],
    ['showMarks', ['caret'], chord('w'), { ...back(() => window.editor.updateOptions({ renderWhitespace: 'selection' })), marks: true }],
    ['zoom', ['caret'], chord('z'), back(() => window.editor.trigger('rig', 'editor.action.fontZoomReset', null))],
    ['narrow', ['caret'], chord('l'), back(() => window.editor.layout({ width: 1200, height: 700 }))],
    ['narrowWrapped', ['caret'], chord('l'), { ...back(() => window.editor.layout({ width: 1200, height: 700 })), wraps: true }],
    ['reveal', ['caret'], chord('r'), { undoable: false, scrolls: true }],
  ]
  const wanted = new Set(commandsOf(part).flatMap(({ monaco, beside }) => [monaco, beside]))
  for (const [name, scopes, key, how = {}] of commands.filter(([one]) => wanted.has(one))) for (const scope of scopes) {
    try {
      const line = scope === 'table' ? table : first
      await page.evaluate((wordWrap) => window.editor.updateOptions({ wordWrap }), how.wraps ? 'on' : 'off')
      await page.evaluate(([range, marks]) => Object.assign(window.__speedMeter, { window: range, marks }), [how.scrolls ? [away, away + 1] : [line - 1, line + 7], !!how.marks])
      await show(line)
      if (how.clip) { await select(how.clip); await page.keyboard.press('Control+c'); await page.waitForTimeout(200) }
      const find = () => page.evaluate((text) => {
        const controller = window.editor.getContribution('editor.contrib.findController')
        controller.start({ forceRevealReplace: true, seedSearchStringFromSelection: 'never', shouldFocus: 2, shouldAnimate: false, updateSearchScope: false, loop: true })
        const at = window.editor.getModel().findMatches(text, false, false, true, null, false, 1)[0].range
        window.editor.setSelection(at)       // on the match, so one press replaces it (findModel.ts replace)
        controller.getState().change({ searchString: text, replaceString: 'other words', isReplaceRevealed: true }, false)
      }, textOf(base).slice(0, textOf(base).indexOf(WORD) + WORD.length))
      const timed = await timeCommand({
        page, type: how.menu ? 'mouseup' : 'keydown', firstFrame: how.firstFrame, undoable: how.undoable, cleanup: how.cleanup,
        select: async () => { if (how.scrolls) await show(line); await select(scope); if (how.find) await find() },
        prepare: how.menu ? fromMenu(how.menu) : async () => keyPress(page, key), beforeUndo: () => page.evaluate(() => window.editor.focus()),
      })
      for (const action of ['do', 'undo', 'redo']) {
        if (!timed[action].length) continue
        results[`${name}|${scope}|${action}`] = summary(timed[action])
        console.log(`MONACO RESULT ${name}|${scope}|${action} ${JSON.stringify(results[`${name}|${scope}|${action}`])}`)
      }
      if (how.find) await page.evaluate(() => window.editor.getContribution('editor.contrib.findController').closeFindWidget())
    } catch (error) {
      failures.push(`${name}|${scope}`)
      console.log(`MONACO FAIL ${name}|${scope} ${error.message}${error.told ? `\n want ${String(error.told.want).slice(0, 600)}\n seen ${String(error.told.seen).slice(0, 600)}` : ''}`)
      await page.evaluate((value) => { window.__speedMeter.armed = null; window.editor.setValue(value) }, lines.join('\n'))
    }
  }
  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true })
  fs.writeFileSync(output, JSON.stringify({ version, agent, results, failures }, null, 1))
} finally {
  await browser.close()
  server.close()
}
if (failures.length) console.log(`MONACO not measured: ${failures.join(', ')}`)
process.exit(failures.length ? 1 : 0)
