// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, watch } from 'vue'

/** The service: the paragraphs' texts, edited as it does. */
const service = vi.hoisted(() => ({
  texts: [] as string[], version: 0,
  /** The next edit is answered once this is, and fails with what it gives. */
  refusal: null as Promise<Error> | null,
  /** After a refusal: nothing; every edit fails too; or what the failed one left is not told (the service is gone for a moment). */
  /** Actions refused once each. */
  refuses: [] as string[],
  /** Actions refused once each because their text changed: what is asked behind them is dropped. */
  changes: [] as string[],
  /** What a copy's read waits for, or fails with. */
  copying: null as (() => Promise<unknown>) | null,
  after: 'made' as 'made' | 'refused' | 'untold', isRefusing: false,
  counted() { return { documentId: 'one', blockCount: this.texts.length, knownBlockCount: this.texts.length, isIndexComplete: true, isRightToLeft: true, stylesheet: '', headingCount: 0, footnoteCount: 0, endnoteCount: 0, version: this.version } },
}))
/** A block that is no paragraph (a bookmark's end between two). */
const MARKUP = '(markup)'
type Action = { action: string; block: number; offset: number; length: number; text: string; endBlock: number; endOffset: number; lines: string[] }
vi.mock('@/webview-host/fastDocViewApi', async (original) => ({
  ...await original<object>(),
  fastDocViewApi: {
    open: async () => service.counted(), close: async () => {}, headings: async () => [],
    scan: async () => ({ knownBlockCount: service.texts.length, isIndexComplete: true, footnoteCount: 0, endnoteCount: 0 }),
    weights: async () => new Int32Array(service.texts.length),
    blocks: async (_id: string, first: number, count: number) => ({ version: service.version, blockCount: service.texts.length,
      blocks: service.texts.slice(first, first + count).map((text, i) => ({ index: first + i, kind: text === MARKUP ? 'other' : 'paragraph', html: text === MARKUP ? '' : `<p>${text}</p>`, notes: [] })) }),
  },
}))
vi.mock('@/webview-host/notebooksApi', async (original) => ({
  ...await original<object>(),
  fastDocViewParagraphText: async (_id: string, block: number) => service.texts[block],
  fastDocViewParagraphLooks: async () => null, fastDocViewQuickStyles: async () => null, fastDocViewEditHistory: async () => ({ undo: [], redo: [] }),
  fastDocViewSelectionCopy: async () => { await service.copying?.(); return { text: 'copied', html: '' } },
  fastDocViewEdit: async (_id: string, action: Action) => {
    const { texts } = service, was = texts[action.block]!, { block, offset } = action
    const isEdit = !['start', 'flush'].includes(action.action)
    if (service.changes.includes(action.action)) { service.changes = []; throw new FastDocViewTextChanged() }
    if (service.refuses.includes(action.action)) { service.refuses = []; throw new Error('the disk is full') }
    if (isEdit && service.refusal) { const { refusal } = service; service.refusal = null; const error = await refusal; service.isRefusing = true; throw error }
    if (service.isRefusing && service.after === 'refused' && isEdit) throw new Error('the disk is full')
    if (service.isRefusing && service.after === 'untold' && action.action === 'flush') { service.isRefusing = false; throw new Error('no service') }
    if (isEdit) service.version++
    if (action.action === 'split') texts.splice(block, 1, was.slice(0, offset), was.slice(offset))
    if (action.action === 'join') texts.splice(block, 2, was + texts[block + 1])
    if (action.action === 'text') texts[block] = was.slice(0, offset) + action.text + was.slice(offset + action.length)
    if (action.action === 'replace') texts.splice(block, action.endBlock - block + 1, was.slice(0, offset) + action.lines[0] + texts[action.endBlock]!.slice(action.endOffset))
    return { blockCount: texts.length, version: service.version, caretBlock: -1, hasEdits: isEdit, canUndo: isEdit, canRedo: false, recovered: false, droppedEdits: false, unformattedRuns: 0, skippedTables: 0 }
  },
}))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: false }) }))
const showToast = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useToast', () => ({ showToast }))
vi.mock('@/shortcuts/shortcutsStore', () => ({ useShortcutsStore: () => ({ which: () => null, textFor: () => '' }) }))

import { fastDocViewApi } from '@/webview-host/fastDocViewApi'
import { useFastDocViewDocument } from '@/features/fast-doc-view/useFastDocViewDocument'
import { isCopyUnderWay } from '@/features/fast-doc-view/fastDocViewClipboardWriting'
import { FastDocViewTextChanged } from '@/features/fast-doc-view/fastDocViewEditing'
import { installTestClipboard } from '@/features/fast-doc-view/testClipboard'
import { useFastDocViewEditor } from '@/features/fast-doc-view/useFastDocViewEditor'
import type { FastDocViewEditingSession } from '@/features/fast-doc-view/fastDocViewEditing'
import { useNotebookDocument } from './useNotebookDocument'

// jsdom has no layout and no Range.getClientRects (the editor asks where the caret is drawn): nothing drawn
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

let scope = effectScope()
const TEXTS = ['zero', 'one here', 'middle', 'three', 'four', 'five', 'six']
beforeEach(() => { scope = effectScope(); service.texts = [...TEXTS]; service.version = 0; service.refusal = null; service.refuses = []; service.changes = []; service.copying = null; service.after = 'made'; service.isRefusing = false; showToast.mockClear() })
afterEach(() => { scope.stop(); document.body.innerHTML = '' })
const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

/** The notebook in an editor, with rows drawn from its document as the page draws them: written only where their HTML is another. */
async function opened(name: string) {
  const notebook = scope.run(() => useNotebookDocument())!, filePath = `C:/${name}.docx`
  await notebook.load({ folder: '', categoryPath: [], title: name, filePath })
  const session = {
    ...notebook, filePath, isLocked: () => false, recoverCopy: notebook.recover, attachEditor: notebook.attachDrawer,
  } as unknown as FastDocViewEditingSession
  let editor!: ReturnType<typeof useFastDocViewEditor>
  // (as FastDocViewPage.vue: the blocks the editor holds, and its caret put back after a drawing)
  const view = scope.run(() => useFastDocViewDocument({ api: fastDocViewApi, recoverCopy: session.recoverCopy, isBlockHeld: (index) => editor?.isBlockHeld(index) ?? false }))!
  await view.open(filePath)
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0
  document.body.append(host)
  const drawn: string[] = []
  const draw = () => {
    for (let index = 0; index < view.blockCount.value; index++) {
      const html = view.blockAt(index)?.html ?? ''
      let row = host.children[index]
      if (!row) {
        row = document.createElement('div')
        row.innerHTML = '<div data-fast-doc-view-text-root></div>'
        ;(row as HTMLElement).dataset.index = String(index)
        host.append(row)
      }
      // (read again with the same HTML, a row the browser typed in is drawn anew once it is let go: FastDocViewBlock.vue)
      if (drawn[index] !== html || (row.firstElementChild!.innerHTML !== html && !editor?.isBlockHeld(index))) row.firstElementChild!.innerHTML = drawn[index] = html
    }
    while (host.children.length > view.blockCount.value) { host.lastElementChild!.remove(); drawn.pop() }
    editor?.keepCaret()
  }
  await view.ensureBlocks(0, 20)
  draw()
  scope.run(() => {
    editor = useFastDocViewEditor({ session, fastDocument: view, host: ref(host), revealIndex: () => {}, scrollToIndex: () => {} })
    watch([view.refetchVersion, view.blockCount], () => { draw(); void view.ensureBlocks(0, 20).then(draw) }, { flush: 'post' })
  })
  await wait()
  const textAt = (index: number) => { const p = host.children[index]!.querySelector('p')!; return p.firstChild ?? p }
  const select = (from: number, offset: number, to = from, end = offset) => {
    host.focus()
    getSelection()!.setBaseAndExtent(textAt(from), offset, textAt(to), end)
    document.dispatchEvent(new Event('selectionchange'))
  }
  /** A key's input: what the editor leaves to the browser is done here as the browser does it. */
  const press = (inputType: string, data: string | null = null) => {
    const selection = getSelection()!
    const event = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'getTargetRanges', { value: () => [] })
    host.dispatchEvent(event)
    if (event.defaultPrevented || inputType !== 'insertText') return
    if (!selection.isCollapsed) selection.deleteFromDocument()
    const { anchorNode, anchorOffset } = selection
    if (anchorNode instanceof Text) { anchorNode.insertData(anchorOffset, data!); selection.collapse(anchorNode, anchorOffset + data!.length) }
    else { const text = new Text(data!); anchorNode!.insertBefore(text, anchorNode!.childNodes[anchorOffset] ?? null); selection.collapse(text, data!.length) }
    host.dispatchEvent(new InputEvent('input', { inputType, data, bubbles: true }))
  }
  for (let block = 0; block < service.texts.length; block++) await notebook.paragraphText(block)
  const settled = async () => { await wait(150); await editor.flush(); await notebook.settled(); await wait(50); draw(); await nextTick() }
  const shown = () => [...host.children].map((row) => row.textContent)
  const editorSends = async () => { void editor.flush(); await wait(5) }
  const bold = () => editor.applyRunFormat(editor.captureFormatTarget(), { bold: true })
  return { notebook, view, editor, bold, select, press, settled, shown, editorSends }
}

/** The clipboard, whose answer is given by the test: `end(refused)`. */
function heldClipboard() {
  let end!: (isRefused: boolean) => void
  const answer = new Promise<void>((go, refuse) => { end = (isRefused) => isRefused ? refuse(new Error('no clipboard')) : go() })
  const { writeText } = installTestClipboard(() => answer)
  return { end, writeText }
}

type Opened = Awaited<ReturnType<typeof opened>>
/** What is done behind the cut of "ne here / middle / th" (from 1:1 to 3:2), and what the document holds then: the cut refused, and made. */
const BEHIND: [string, (t: Opened) => Promise<void> | void, string[], string[]][] = [
  ['nothing', () => {}, TEXTS, ['zero', 'oree', 'four', 'five', 'six']],
  ['letters', (t) => { for (const letter of 'xyz') t.press('insertText', letter) },
    ['zero', 'one here', 'middle', 'thxyzree', 'four', 'five', 'six'], ['zero', 'oxyzree', 'four', 'five', 'six']],
  ['letters sent before the refusal, and more', async (t) => { t.press('insertText', 'x'); await wait(150); t.press('insertText', 'y') },
    ['zero', 'one here', 'middle', 'thxyree', 'four', 'five', 'six'], ['zero', 'oxyree', 'four', 'five', 'six']],
  ['a letter, an Enter and a letter', async (t) => { t.press('insertText', 'x'); t.press('insertParagraph'); await wait(5); t.press('insertText', 'y') },
    ['zero', 'one here', 'middle', 'thx', 'yree', 'four', 'five', 'six'], ['zero', 'ox', 'yree', 'four', 'five', 'six']],
  ['a letter in a paragraph after it', async (t) => { t.select(3, 2); await wait(5); t.press('insertText', 'x') },
    ['zero', 'one here', 'middle', 'three', 'four', 'fixve', 'six'], ['zero', 'oree', 'four', 'fixve', 'six']],
  ['a letter before it, in its paragraph', async (t) => { t.select(1, 0); await wait(5); t.press('insertText', 'x') },
    ['zero', 'xone here', 'middle', 'three', 'four', 'five', 'six'], ['zero', 'xoree', 'four', 'five', 'six']],
]
for (const [what, behind, kept, made] of BEHIND) for (const isRefused of [true, false])
  it(`a cut the clipboard ${isRefused ? 'refuses' : 'takes'}, with ${what} behind it: ${isRefused ? 'the text is back, and what was typed stays' : 'cut'}`, async () => {
    const { end, writeText } = heldClipboard(), t = await opened(`${what} ${isRefused}`)
    t.select(1, 1, 3, 2)
    t.editor.cutSelection()
    await wait(5)
    expect(t.shown()).toEqual(['zero', 'oree', 'four', 'five', 'six'])          // drawn at the press
    await behind(t)
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled())
    expect(service.texts).toEqual(TEXTS)          // nothing is made before the clipboard answers
    end(isRefused)
    await t.settled()
    expect(service.texts).toEqual(isRefused ? kept : made)
    expect(t.shown()).toEqual(service.texts)
    expect([t.view.blockCount.value, t.view.unacknowledgedDraws()]).toEqual([service.texts.length, 0])
    expect(showToast).toHaveBeenCalledTimes(isRefused ? 1 : 0)
    // and the next key goes where the caret is (after a cut that is made: the live check, file-editing-scenario.mjs; this page draws its rows more simply)
    if (what === 'letters' && isRefused) {
      t.press('insertText', '!')
      await t.settled()
      expect(service.texts).toEqual(kept.map((text) => text.replace('xyz', 'xyz!')))
    }
    await t.notebook.close()
  })

/** Edits over a selection that the page does not draw (a format before them waits): refused, the text stays and the letters typed behind them go after it, never in its place. */
const NOT_DRAWN: [string, (t: Opened) => void, string[]][] = [
  ['a cut over paragraphs', (t) => { t.select(1, 1, 3, 2); t.bold(); t.editor.cutSelection() }, ['zero', 'one here', 'middle', 'thxyzree', 'four', 'five', 'six']],
  ['a cut inside a paragraph', (t) => { t.select(4, 1, 4, 3); t.bold(); t.editor.cutSelection() }, ['zero', 'one here', 'middle', 'three', 'fouxyzr', 'five', 'six']],
  ['a cut of everything', (t) => { t.select(4, 1, 4, 3); t.bold(); t.editor.selectAll(); t.editor.cutSelection() }, [...TEXTS.slice(0, -1), 'sixxyz']],
  ['a paste over paragraphs', (t) => { t.select(1, 1, 3, 2); t.bold(); void t.editor.pasteContent(['new']).catch(() => {}) }, ['zero', 'one here', 'middle', 'thxyzree', 'four', 'five', 'six']],
  ['a paste inside a paragraph', (t) => { t.select(4, 1, 4, 3); t.bold(); void t.editor.pasteContent(['new']).catch(() => {}) }, ['zero', 'one here', 'middle', 'three', 'fouxyzr', 'five', 'six']],
]
for (const [what, act, kept] of NOT_DRAWN) for (const by of what.startsWith('a cut') ? ['clipboard', 'service'] : ['service'])
  it(`${what} behind a waiting format, not drawn by the page, is refused by the ${by}: the text stays, the letters typed behind it go after it`, async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { end, writeText } = heldClipboard(), t = await opened(`not drawn ${what} ${by}`)
    if (by === 'service') service.refuses = ['replace', 'text'].filter((_, i) => i === 0 || what.includes('inside'))
    act(t)
    for (const letter of 'xyz') { t.press('insertText', letter); await wait(2) }
    if (what.startsWith('a cut')) await vi.waitFor(() => expect(writeText).toHaveBeenCalled())
    end(by === 'clipboard')
    await t.settled()
    expect(service.texts).toEqual(kept)
    expect(t.shown()).toEqual(service.texts)
    expect(showToast).toHaveBeenCalledTimes(1)
    // and the next key after them
    // (behind a paste: the live check, format-two-windows-scenario.mjs; this page draws its rows more simply)
    if (!what.startsWith('a cut')) return t.notebook.close()
    t.press('insertText', '!')
    await t.settled()
    expect(service.texts).toEqual(kept.map((text) => text.replace('xyz', 'xyz!')))
    await t.notebook.close()
  })
for (const by of ['clipboard', 'service'])
  it(`a cut not drawn by the page, refused by the ${by} with nothing behind it: the selection stays`, async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { end, writeText } = heldClipboard(), t = await opened(`not drawn, alone ${by}`)
    if (by === 'service') service.refuses = ['replace']
    t.select(1, 1, 3, 2)
    t.bold()
    t.editor.cutSelection()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled())
    end(by === 'clipboard')
    await t.settled()
    expect(service.texts).toEqual(TEXTS)
    expect(getSelection()!.toString().replace(/\s/g, '')).toBe('neheremiddleth')
    await t.notebook.close()
  })

/** A drawn edit that fails, and what is typed behind it: `x`s, so that what is left of them is counted; `at`: where they are then, [paragraph, offset]. */
const DRAWN: [string, (t: Opened) => void, [number, number]][] = [
  ['a letter', (t) => { t.select(4, 4); t.press('insertText', 'q') }, [4, 4]],
  ['a letter typed over some', (t) => { t.select(4, 1, 4, 3); t.press('insertText', 'q') }, [4, 3]],
  ['an Enter', (t) => { t.select(4, 2); t.press('insertParagraph') }, [4, 2]],
  ['a Backspace at a paragraph\'s start', (t) => { t.select(4, 0); t.press('deleteContentBackward') }, [4, 0]],
  ['a Delete at a paragraph\'s end', (t) => { t.select(4, 4); t.press('deleteContentForward') }, [4, 4]],
  ['a delete over paragraphs', (t) => { t.select(1, 1, 3, 2); t.press('deleteContentBackward') }, [3, 2]],
  ['a letter typed over paragraphs', (t) => { t.select(1, 1, 3, 2); t.press('insertText', 'q') }, [3, 2]],
]
/** `here`, `first`: how many of them go to that place, and to the first paragraph's start. */
const TYPED: [string, (t: Opened) => Promise<void> | void, { here: number; first: number }][] = [
  ['nothing', () => {}, { here: 0, first: 0 }],
  ['letters not sent yet', (t) => { for (let i = 0; i < 3; i++) t.press('insertText', 'x') }, { here: 3, first: 0 }],
  ['letters sent', async (t) => { for (let i = 0; i < 3; i++) t.press('insertText', 'x'); await wait(150) }, { here: 3, first: 0 }],
  ['letters sent and not sent', async (t) => { t.press('insertText', 'x'); await wait(150); t.press('insertText', 'x'); t.press('insertText', 'x') }, { here: 3, first: 0 }],
  ['letters in another paragraph', async (t) => { t.select(0, 0); await wait(5); t.press('insertText', 'x'); t.press('insertText', 'x'); await wait(150) }, { here: 0, first: 2 }],
  ['letters in two paragraphs', async (t) => { t.press('insertText', 'x'); await wait(150); t.select(0, 0); await wait(5); t.press('insertText', 'x') }, { here: 1, first: 1 }],
]
const AFTER = { made: 'the letters are where they were typed', refused: 'and so does every edit: the letters are told as not written', untold: 'and what it left is not known: the letters not written are told' }
for (const [what, draw, [block, offset]] of DRAWN) for (const [behind, type, { here, first }] of TYPED) for (const after of ['made', 'refused', 'untold'] as const)
  it(`${what} fails, with ${behind} behind it: ${AFTER[after]}`, async () => {
    const t = await opened(`${what} ${behind} ${after}`)
    let fail!: (error: Error) => void
    service.refusal = new Promise((resolve) => { fail = resolve })
    service.after = after
    draw(t)
    await t.editorSends()
    await type(t)
    fail(new Error('the disk is full'))
    await t.settled()
    await wait(200)
    const failures = showToast.mock.calls.filter(([text]) => String(text).includes('the disk is full')).length
    const lost = showToast.mock.calls.flatMap(([text]) => text === 'notebooks.keysDropped' || !String(text).includes('disk') ? [Number(/\d+/.exec(String(text))?.[0] ?? 1)] : []).reduce((sum, one) => sum + one, 0)
    const expected = [...TEXTS]
    if (after === 'made') {
      expected[block] = TEXTS[block]!.slice(0, offset) + 'x'.repeat(here) + TEXTS[block]!.slice(offset)
      expected[0] = 'x'.repeat(first) + expected[0]
    }
    // (what it left not known: letters in a paragraph it is not of may be written all the same)
    const left = service.texts.join('').split('x').length - TEXTS.join('').split('x').length
    if (after === 'untold') expect(service.texts.map((text, i) => text === TEXTS[i] || (i === 0 && text === 'x'.repeat(left) + TEXTS[0]))).not.toContain(false)
    else expect(service.texts).toEqual(expected)
    expect(t.shown()).toEqual(service.texts)
    if (after === 'refused' && here + first > 0) expect(failures).toBeGreaterThan(1)
    else expect(failures).toBe(1)
    expect(lost).toBe(after === 'untold' ? here + first - left : 0)
    await t.notebook.close().catch(() => {})
  })

it('a Backspace over markup between two paragraphs fails: the letters behind it are told, those in another paragraph are where they were typed', async () => {
  service.texts = ['zero', 'one', MARKUP, 'three', 'four']
  const t = await opened('markup')
  let fail!: (error: Error) => void
  service.refusal = new Promise((resolve) => { fail = resolve })
  t.select(3, 0)
  t.press('deleteContentBackward')
  await t.editorSends()
  t.press('insertText', 'x')
  await wait(150)
  t.select(3, 0)      // (its last paragraph now)
  await wait(5)
  t.press('insertText', 'y')
  await wait(150)
  fail(new Error('the disk is full'))
  await t.settled()
  await wait(200)
  expect(service.texts).toEqual(['zero', 'one', MARKUP, 'three', 'yfour'])
  expect(showToast.mock.calls.length).toBeGreaterThan(1)
  await t.notebook.close().catch(() => {})
})

/** The event of Ctrl+C / Ctrl+X. */
const key = (type: 'copy' | 'cut') => { document.querySelector('[tabindex]')!.dispatchEvent(new Event(type, { bubbles: true, cancelable: true })) }
/** A frame takes 60 ms: what is pressed after an Enter waits for its row. */
const slowFrames = () => { vi.spyOn(window, 'requestAnimationFrame').mockImplementation((run) => setTimeout(() => run(performance.now()), 60) as unknown as number) }
afterEach(() => { vi.restoreAllMocks() })

// a clipboard write begun at the key ends with its copy or cut, whichever way that is over: else every paste after it would wait for ever
const WAYS: [string, (t: Opened, type: 'copy' | 'cut') => Promise<unknown> | unknown, ('copy' | 'cut')?][] = [
  ['made', (_t, type) => key(type)],
  ['its text cannot be read', (_t, type) => { service.copying = async () => { throw new Error('no service') }; key(type) }],
  ['the clipboard does not take it', (_t, type) => { installTestClipboard(async () => { throw new Error('no clipboard') }); key(type) }],
  ['dropped behind an edit whose text had changed', (t, type) => {
    slowFrames()
    t.select(4, 4)
    t.press('insertParagraph')
    service.changes = ['text']
    t.press('insertText', 'x')
    t.select(1, 0, 1, 3)
    key(type)
  }],
  ['behind an Enter, the notebook closed', async (t, type) => { slowFrames(); t.select(4, 4); t.press('insertParagraph'); t.select(1, 0, 1, 3); key(type); await t.notebook.close() }],
  ['behind an Enter, the editor gone', (t, type) => { slowFrames(); t.select(4, 4); t.press('insertParagraph'); t.select(1, 0, 1, 3); key(type); scope.stop() }],
  ['drawn at the key, and skipped behind a drawn edit that fails', (t, type) => { service.refuses = ['split']; t.select(4, 2); t.press('insertParagraph'); t.select(1, 0, 2, 3); key(type) }],
]
for (const type of ['copy', 'cut'] as const) for (const [way, act] of WAYS)
  it(`a ${type}, ${way}: no copy is under way after it`, async () => {
    installTestClipboard()
    const t = await opened(`${type} ${way}`)
    t.select(1, 0, 1, 3)
    await act(t, type)
    await vi.waitFor(() => expect(isCopyUnderWay()).toBe(false), 3000)
    await t.notebook.close().catch(() => {})
  })

it('a read for the clipboard that throws at once is told to who asked', async () => {
  const t = await opened('thrown')
  await expect(t.editor.copyBesideText(() => { throw new Error('no document') })).rejects.toThrow('no document')
  await t.notebook.close().catch(() => {})
})

it('a copy over paragraphs, closed at once: on the clipboard, nothing told', async () => {
  const written: string[] = []
  installTestClipboard(async (text) => { written.push(text) })
  const t = await opened('closed at once')
  service.copying = () => wait(30)
  t.select(1, 1, 3, 2)
  void t.editor.copySelection()
  await t.editor.flush()
  await t.notebook.close()
  expect([written, showToast.mock.calls]).toEqual([['copied'], []])
})

it('letters dragged to another editor stay, whatever is dropped here later', async () => {
  const t = await opened('dragged')
  const drag = (inputType: string, block: number, from: number, to: number, data: string | null = null) => {
    const paragraph = document.querySelectorAll('[data-index]')[block]!.querySelector('p')!, range = new StaticRange({ startContainer: paragraph.firstChild!, startOffset: from, endContainer: paragraph.firstChild!, endOffset: to })
    document.querySelector('[tabindex]')!.dispatchEvent(Object.assign(new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true }), { getTargetRanges: () => [range] }))
  }
  drag('deleteByDrag', 1, 0, 3)
  await t.settled()
  drag('insertFromDrop', 4, 0, 0, 'new')
  await t.settled()
  expect(service.texts).toEqual(['zero', 'one here', 'middle', 'three', 'newfour', 'five', 'six'])
  // (in one task they are a move)
  drag('deleteByDrag', 1, 0, 3)
  drag('insertFromDrop', 5, 0, 0, 'one')
  await t.settled()
  expect(service.texts).toEqual(['zero', ' here', 'middle', 'three', 'newfour', 'onefive', 'six'])
  await t.notebook.close().catch(() => {})
})
