// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

const showToast = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useToast', () => ({ showToast }))

const readDrawing = vi.hoisted(() => vi.fn())
vi.mock('@/features/notebooks/notebookDomText', async (original) => {
  const real = await original<typeof import('@/features/notebooks/notebookDomText')>()
  return { ...real, readDrawing: readDrawing.mockImplementation(real.readDrawing) }
})

import { useFastDocViewEditor } from './useFastDocViewEditor'

/*
 * A paragraph holding a tracked insertion or a content control: the drawing shows its text, the file's text does not count it. No edit
 * may go to a place counted in the drawing.
 */
type Texts = (string | undefined)[]
let stop: (() => void) | null = null
/** The editor waits up to 60 frames for a drawing to be as the file (drawnWith): on a clock of the test's own, since a timer of 1 ms takes up to 16 on Windows. */
const LONGEST_WAIT_MS = 2000
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame'] }) })
afterEach(() => { stop?.(); stop = null; showToast.mockClear(); vi.useRealTimers() })

/** The editor over drawn paragraphs (`html`, as the service draws them) whose text in the file is `texts`. */
function setUp(html: string[], texts: Texts, kind: string | string[] = 'paragraph') {
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0
  host.innerHTML = html.map((one, index) => `<div data-index="${index}"><div data-fast-doc-view-text-root>${one}</div></div>`).join('')
  document.body.append(host)
  const written: string[] = []
  const clipboard = { writeText: vi.fn(async (text: string) => { written.push(text) }), write: vi.fn() }
  Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: clipboard })
  const edits: Record<string, unknown>[] = []
  let refuses = false
  const others: (() => void)[] = []
  let spliced: (first: number, oldLast: number, newLast: number, own: boolean) => void = () => {}, whole: (own: boolean) => void = () => {}
  const session = {
    filePath: 'x.docx',
    edit: vi.fn(async (action: Record<string, unknown>, _drawn?: unknown, _madeBy?: unknown, atTurn?: () => Record<string, unknown> | null) => {
      others.splice(0).forEach((edit) => edit())      // edits queued before this one, another window's
      if (atTurn) { const now = atTurn(); if (!now) throw new Error('changed'); action = now }
      if (refuses && action.action !== 'undo') throw new Error('refused')
      edits.push(action)
      return { blockCount: html.length, caretBlock: -1, unformattedRuns: 0, skippedTables: 0, canUndo: true, canRedo: false }
    }),
    drawLocally: vi.fn(),
    paragraphText: vi.fn(async (block: number) => texts[block] ?? ''),
    knownText: (block: number): string | undefined => texts[block],
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(async (..._range: unknown[]) => 'copied'), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(),
    attachEditor: () => {},
  }
  const fastDocument = {
    blockAt: (index: number) => index < html.length ? { kind: typeof kind === 'string' ? kind : kind[index], html: html[index] } : undefined, isBlockFresh: () => true, blockCount: ref(html.length),
    drawLocally: vi.fn(), redrawFromFile: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(),
    onSpliced: (listener: typeof spliced) => { spliced = listener; return () => {} }, onWholeChange: (listener: typeof whole) => { whole = listener; return () => {} }, readBlocks: vi.fn(async () => []), origin: {}, summary: ref(null),
  }
  const scope = effectScope()
  const editor = scope.run(() => useFastDocViewEditor({
    session: session as never, fastDocument: fastDocument as never, host: ref(host), revealIndex: () => {}, scrollToIndex: () => {},
  }))!
  stop = () => { scope.stop(); host.remove() }
  const row = (index: number) => host.querySelector(`[data-index="${index}"]`)!
  /** The DOM place `offset` characters into the text node holding `word`. */
  const at = (index: number, word: string, offset = 0) => {
    const walk = document.createTreeWalker(row(index), NodeFilter.SHOW_TEXT)
    for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null)
      if (node.data.includes(word)) return [node, node.data.indexOf(word) + offset] as const
    throw new Error(`no "${word}"`)
  }
  const select = (from: readonly [Node, number], to: readonly [Node, number]) => {
    host.focus()
    getSelection()!.setBaseAndExtent(from[0], from[1], to[0], to[1])
  }
  return { others, spliced: (...change: Parameters<typeof spliced>) => spliced(...change), whole: (own = false) => whole(own), editor, host, session, edits, written, clipboard, row, at, select, refuse: () => { refuses = true },
    settled: async () => { await vi.advanceTimersByTimeAsync(40) } }
}


const FILE = 'ab cd'
const INSERTED = '<p>ab<ins> new</ins> cd</p>', AT_END = '<p>ab cd<ins> new</ins></p>', CONTROL = '<p>ab<span class="content-control"> new</span> cd</p>'
/** A key as a browser sends it, with the range it takes; one the editor does not stop changes the drawing, as a browser does (jsdom has neither). */
const input = (t: ReturnType<typeof setUp>, inputType: string, data: string | null = null) => {
  const event = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true })
  const range = getSelection()!.getRangeAt(0).cloneRange()
  if (range.collapsed && inputType.startsWith('delete') && range.startContainer instanceof Text) {
    if (inputType === 'deleteContentForward') range.setEnd(range.startContainer, Math.min(range.startOffset + 1, range.startContainer.length))
    else range.setStart(range.startContainer, Math.max(0, range.startOffset - 1))
  }
  Object.defineProperty(event, 'getTargetRanges', { value: () => [range] })
  t.host.dispatchEvent(event)
  if (event.defaultPrevented) return
  range.deleteContents()
  if (data) range.insertNode(document.createTextNode(data))
  range.collapse(false)
  getSelection()!.setBaseAndExtent(range.startContainer, range.startOffset, range.startContainer, range.startOffset)
  t.host.dispatchEvent(new InputEvent('input', { inputType, data, bubbles: true }))
}
type Editor = ReturnType<typeof setUp>
/** The browser's own commands, as Chromium makes a script's: no beforeinput, the input event alone. Those asked for, in order. */
function browserCommands(t: Editor): string[] {
  const asked: string[] = []
  Object.defineProperty(InputEvent.prototype, 'getTargetRanges', { configurable: true, value: () => [] })
  document.execCommand = (name) => {
    asked.push(name)
    if (name !== 'delete') return true
    getSelection()!.getRangeAt(0).deleteContents()
    return t.host.dispatchEvent(new InputEvent('input', { inputType: 'deleteContentBackward', bubbles: true }))
  }
  return asked
}
const COMMANDS: Record<string, (t: Editor) => unknown> = {
  type: (t) => input(t, 'insertText', 'x'),
  backspace: (t) => input(t, 'deleteContentBackward'),
  delete: (t) => input(t, 'deleteContentForward'),
  'word backspace': (t) => input(t, 'deleteWordBackward'),
  enter: (t) => input(t, 'insertParagraph'),
  paste: (t) => t.editor.pasteText('one\ntwo'),
  bold: (t) => t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true }),
  clear: (t) => t.editor.clearFormatting(t.editor.captureFormatTarget(), true),
  cut: (t) => { browserCommands(t); t.editor.cutSelection() },
  note: (t) => t.editor.insertNote(() => {}, 'footnote'),
  table: (t) => t.editor.insertTable(2, 2),
  style: (t) => t.editor.applyParagraphStyle(t.editor.captureFormatTarget(), 'heading1'),
  'new style': (t) => t.editor.createParagraphStyle(t.editor.captureFormatTarget(), 'Mine', null),
  paragraph: (t) => t.editor.applyParagraphFormat(t.editor.captureFormatTarget(), { alignment: 'center' }),
}

const ON_PARAGRAPHS = ['style', 'new style', 'paragraph']      // on the whole paragraph
/** What the edit must say: a new style has the look of the text at its place; for the others the service takes the block alone. */
const expected = (command: string, blocks: Record<string, number>, places: Record<string, number>) => [command === 'new style' ? { ...blocks, ...places } : blocks]
/** The caret and the range as the file's text counts them: an insertion's own text is none of it. */
const PLACES: Record<string, { offset: number; endOffset: number }[]> = {
  'an insertion before': [{ offset: 4, endOffset: 4 }, { offset: 4, endOffset: 5 }], 'a control before': [{ offset: 4, endOffset: 4 }, { offset: 4, endOffset: 5 }],
  'inside an insertion': [{ offset: 3, endOffset: 3 }, { offset: 3, endOffset: 3 }], 'inside one at the end': [{ offset: 5, endOffset: 5 }, { offset: 5, endOffset: 5 }],
}
/** The command, to its end: what it waits for runs on the test's clock. */
const done = async (t: Editor, command: string) => {
  const ended = Promise.resolve().then(() => COMMANDS[command]!(t)).catch(() => { /* refused */ })
  await vi.advanceTimersByTimeAsync(LONGEST_WAIT_MS)
  await ended
}
const run = async (html: string[], texts: string[], select: (t: Editor) => void, command: string) => {
  const t = setUp(html, texts)
  select(t)
  await t.settled()
  await done(t, command)
  return t.edits
}

describe('an edit in a paragraph the file counts otherwise than it is drawn', () => {
  for (const [name, html, word] of [['an insertion before', INSERTED, 'cd'], ['a control before', CONTROL, 'cd'], ['inside an insertion', INSERTED, 'new'], ['inside one at the end', AT_END, 'new']] as const)
    for (const command of Object.keys(COMMANDS))
      for (const ranged of [false, true])
        it(`${name}, ${command}${ranged ? ' over a range' : ''}`, async () => {
          const edits = await run([html, '<p>next</p>'], [FILE, 'next'], (t) => t.select(t.at(0, word, 1), t.at(0, word, ranged ? 2 : 1)), command)
          if (ON_PARAGRAPHS.includes(command)) expect(edits).toMatchObject(expected(command, { block: 0, endBlock: 0 }, PLACES[name]![ranged ? 1 : 0]!))
          else expect(edits).toEqual([])
        })
  // the same commands where the two agree: sent
  for (const command of Object.keys(COMMANDS))
    it(`plain, ${command}`, async () => {
      expect((await run(['<p>ab cd</p>', '<p>next</p>'], [FILE, 'next'], (t) => t.select(t.at(0, 'cd', 1), t.at(0, 'cd', 2)), command)).length).toBeGreaterThan(0)
    })
  it('plain, the menu\'s cut: copied by the browser and drawn in the press, one edit after it', async () => {
    const t = setUp(['<p>ab cd</p>', '<p>next</p>'], [FILE, 'next'])
    t.select(t.at(0, 'cd', 0), t.at(0, 'cd', 2))
    await t.settled()
    const asked = browserCommands(t)
    t.editor.cutSelection()
    expect([asked[0], t.host.querySelector('p')!.textContent, t.edits.length]).toEqual(['copy', 'ab ', 0])
    await vi.advanceTimersByTimeAsync(LONGEST_WAIT_MS)
    expect(t.edits).toMatchObject([{ action: 'text', block: 0, length: 2, text: '' }])
  })
  it('a cut is an undo step of its own: neither a letter before it nor one after it joins it', async () => {
    const t = setUp(['<p>ab cd</p>', '<p>next</p>'], [FILE, 'next'])
    t.select(t.at(0, 'cd', 0), t.at(0, 'cd', 0))
    await t.settled()
    input(t, 'insertText', 'x')
    t.select(t.at(0, 'cd', 0), t.at(0, 'cd', 2))
    input(t, 'deleteByCut')
    t.select(t.at(0, 'x', 1), t.at(0, 'x', 1))      // (the caret stands there: jsdom leaves it between nodes)
    input(t, 'deleteContentBackward')
    await vi.advanceTimersByTimeAsync(LONGEST_WAIT_MS)
    expect(t.edits.map((one) => [one.offset, one.length, one.text, !!one.continuesUndoStep])).toEqual([[3, 0, 'x', false], [4, 2, '', false], [3, 1, '', false]])
  })
  for (const [name, first, second] of [['from', 1, 2], ['to', 0, 1]] as const)
    for (const command of Object.keys(COMMANDS))
      it(`a selection ${name} it, ${command}`, async () => {
        const words = ['next', 'cd', 'last'], html = ['<p>next</p>', INSERTED, '<p>last</p>'], texts = ['next', FILE, 'last']
        const [a, b] = [first, second]
        const edits = await run(html, texts, (t) => t.select(t.at(a, words[a]!, 1), t.at(b, words[b]!, 1)), command)
        if (ON_PARAGRAPHS.includes(command)) expect(edits).toMatchObject(expected(command, { block: a, endBlock: b }, { offset: name === 'from' ? 4 : 1, endOffset: name === 'from' ? 1 : 4 }))
        // (put at the selection's end, in the paragraph after it)
        else if (name === 'from' && (command === 'note' || command === 'table')) expect(edits).toMatchObject([{ block: 2, offset: 1 }])
        else expect(edits).toEqual([])
      })
  it('a cell after one with an insertion: its own paragraph is formatted', async () => {
    const table = '<table><tbody><tr><td><p>ab<ins> new text</ins></p></td><td><p>second</p></td><td><p>third</p></td></tr></tbody></table>'
    for (const command of ON_PARAGRAPHS) {
      const t = setUp([table], ['ab\x07second\x07third'], 'table')
      t.select(t.at(0, 'second', 1), t.at(0, 'second', 1))
      await t.settled()
      await done(t, command)
      expect(t.edits).toMatchObject([{ block: 0, endBlock: 0, offset: 4, endOffset: 4 }])
      stop?.()
    }
  })
  // drawn without its saved text, which the file counts; a note's mark: drawn, and no text in either
  for (const [name, html, file, places] of [
    ['a field', '<p>ab<span class="field-page" contenteditable="false" data-field="PAGE">7</span> cd</p>', 'ab12 cd', [6, 7]],
    ['a note mark', '<p>ab<sup class="note-reference" contenteditable="false" data-note-kind="footnote" data-note-id="2">1</sup> cd</p>', 'ab cd', [4, 5]],
  ] as const)
    for (const command of ON_PARAGRAPHS)
      it(`beside ${name}, ${command}`, async () => {
        const at = (to: number) => run([html, '<p>next</p>'], [file, 'next'], (t) => t.select(t.at(0, 'cd', 1), t.at(0, 'cd', to)), command)
        expect(await at(1)).toMatchObject(expected(command, { block: 0, endBlock: 0 }, { offset: places[0], endOffset: places[0] }))
        expect(await at(2)).toMatchObject(expected(command, { block: 0, endBlock: 0 }, { offset: places[0], endOffset: places[1] }))
      })
  // one call for a press: the edit (the paragraph's text not known yet, as right after an edit)
  for (const command of ['style', 'paragraph'])
    it(`${command}: the service is asked nothing first`, async () => {
      for (const html of ['<p>ab cd</p>', INSERTED]) {
        const t = setUp([html, '<p>next</p>'], [FILE, 'next'])
        t.select(t.at(0, 'cd', 1), t.at(1, 'next', 1))
        await t.settled()
        t.session.knownText = () => undefined
        t.session.paragraphText.mockClear()
        COMMANDS[command]!(t)
        while (!t.edits.length) await t.settled()
        expect(t.session.paragraphText).not.toHaveBeenCalled()
        expect(t.session.edit).toHaveBeenCalledTimes(1)
        stop?.()
      }
    })
  it('backspace at the start of the one after it', async () => {
    expect(await run([INSERTED, '<p>next</p>'], [FILE, 'next'], (t) => t.select(t.at(1, 'next'), t.at(1, 'next')), 'backspace')).toEqual([])
  })
})
