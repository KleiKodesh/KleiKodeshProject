// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))

import { showToast } from '@/composables/useToast'
import { FAST_DOC_VIEW_DOCUMENT_EDGE } from '@/webview-host/notebooksApi'
import { useFastDocViewEditor } from './useFastDocViewEditor'
import { FastDocViewPlaceOutsideParagraph, type FastDocViewEditorHooks } from './fastDocViewEditing'
import { rootReplaced } from './fastDocViewTypedRoots'
import { withTextChange, type FastDocViewReplacedRange, type FastDocViewTextChange } from './fastDocViewTextChange'
import type { FastDocViewSpliceListener } from './useFastDocViewDocument'

// jsdom has no layout and no Range.getClientRects (the editor asks where the caret is drawn): nothing drawn
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

type Edit = { action: string; block: number; offset: number; length: number; text: string; lines: string[]; endBlock: number; endOffset: number }

const running: (() => void)[] = []
beforeEach(() => vi.mocked(showToast).mockClear())
afterEach(() => { for (const stop of running.splice(0)) stop() })

/**
 * An editor over a small document whose edits are really made in `file`, its rows drawn from it (never a held one). `undos`: the
 * paragraphs each undo leaves; an undo is answered when the test calls `answer()`. `mountsRows` false: a new row is drawn by `draw()`.
 */
function setUp(texts: string[], undos: { file: string[]; caretBlock: number }[] = []) {
  let file = [...texts]
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0
  document.body.append(host)
  let splice: FastDocViewSpliceListener = () => {}
  let whole: (own: boolean) => void = () => {}
  let hooks: FastDocViewEditorHooks | null = null
  const count = ref(file.length)
  /** `gate`: the edits given to the session wait for it, one after the other, as behind a slow one, and the reads too; `editGate`: the edits alone. */
  const state = { mountsRows: true, isRenumbering: false, gate: null as Promise<void> | null, editGate: null as Promise<void> | null }
  const rootOf = (block: number) => host.querySelector<HTMLElement>(`[data-index="${block}"] p`)
  const drawRow = (block: number) => {
    const row = document.createElement('div')
    row.dataset.index = String(block)
    row.innerHTML = '<div data-fast-doc-view-text-root><p></p></div>'
    row.querySelector('p')!.textContent = file[block]!
    const old = host.querySelector(`[data-index="${block}"]`)
    if (old) {
      old.replaceWith(row)
      rootReplaced(old.querySelector('[data-fast-doc-view-text-root]') ?? old)      // as FastDocViewBlock tells
    }
    else host.append(row)
  }
  const draw = () => {
    for (const row of host.querySelectorAll<HTMLElement>('[data-index]')) if (Number(row.dataset.index) >= file.length) row.remove()
    for (let block = 0; block < file.length; block++) if (rootOf(block)?.textContent !== file[block] && !editor?.isBlockHeld(block)) drawRow(block)
  }
  const answers: (() => void)[] = []
  const known = new Map<number, string>()
  const edits: Edit[] = []
  /** Each text edit's paragraph as it was before it. */
  const texts0: [number, string][] = []
  const edit = vi.fn(async (asked: Edit, drawn?: object, _madeBy?: object, inTurn?: (action: Edit) => Edit) => {
    if (state.gate) await state.gate
    if (state.editGate) await state.editGate
    const action = inTurn?.(asked) ?? asked
    edits.push(action)
    if (drawn && action.action !== 'text') return { caretBlock: action.block }      // made in the page already (drawLocally)
    if (action.action === 'undo') {
      const undo = undos.shift()
      if (!undo) {      // the last edit of a paragraph's text taken back
        const [block, text] = texts0.pop()!
        file[block] = text
        known.clear()
        splice(block, block, block, true)
        draw()
        return { caretBlock: block }
      }
      await new Promise<void>((resolve) => { answers.push(resolve) })
      const before = file.length
      file = [...undo.file]
      known.clear()
      count.value = file.length
      splice(undo.caretBlock, undo.caretBlock + Math.max(0, before - file.length), undo.caretBlock + Math.max(0, file.length - before), true)
      draw()
      return { caretBlock: undo.caretBlock }
    }
    if (action.action === 'text') {
      const text = file[action.block]!
      if (action.offset + action.length > text.length) throw new FastDocViewPlaceOutsideParagraph(action.block, action.block, 'past the text', new Error('past the text'))
      texts0.push([action.block, text])
      file[action.block] = text.slice(0, action.offset) + action.text + text.slice(action.offset + action.length)
    } else if (action.action === 'replace') {
      const lines = [...action.lines]
      lines[0] = file[action.block]!.slice(0, action.offset) + lines[0]
      lines[lines.length - 1] += action.endOffset === FAST_DOC_VIEW_DOCUMENT_EDGE ? '' : file[action.endBlock]!.slice(action.endOffset)      // (the document's own end)
      file.splice(action.block, action.endBlock - action.block + 1, ...lines)
      count.value = file.length
    }
    known.clear()
    queueMicrotask(() => { if (state.mountsRows) draw() })      // read from the file again
    return { caretBlock: action.block, noteOrdinal: 0 }
  })
  const session = {
    filePath: 'x.docx', edit,
    // an Enter or a join the page draws: the texts are this view's at once
    drawLocally: vi.fn((first: number, _was: number, now: [number, string][]) => {
      const isSplit = now.length > 1
      file.splice(first, isSplit ? 1 : file.length - count.value + 1, ...now.map(([, text]) => text))
    }),
    paragraphText: vi.fn(async (block: number) => { if (state.gate) await state.gate; known.set(block, file[block]!); return file[block]! }),
    knownText: (block: number) => known.get(block),
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: (editor: FastDocViewEditorHooks) => { hooks = editor },
  }
  const fastDocument = {
    blockAt: () => ({ kind: 'paragraph' }), isBlockFresh: () => true, blockCount: count,
    drawLocally: vi.fn((first: number, last: number, blocks: unknown[]) => {
      count.value += blocks.length - (last - first + 1)
      splice(first, last, first + blocks.length - 1, true)
      // Vue draws in a microtask, the new row a frame later
      queueMicrotask(() => { if (state.mountsRows) draw() })
    }),
    redrawFromFile: vi.fn(), refetchRange: vi.fn(),
    refetchBlocks: vi.fn((blocks: number[]) => { for (const block of blocks) if (block < file.length && !editor!.isBlockHeld(block)) drawRow(block) }),
    onSpliced: (listener: typeof splice) => { splice = listener; return () => {} },
    onWholeChange: (listener: typeof whole) => { whole = listener; return () => {} }, readBlocks: vi.fn(), origin: {}, summary: ref(null),
  }
  let editor: ReturnType<typeof useFastDocViewEditor> | undefined
  draw()
  const scope = effectScope()
  editor = scope.run(() => useFastDocViewEditor({ session: session as never, fastDocument: fastDocument as never, host: ref(host), blockElement: () => state.isRenumbering ? null : undefined, revealIndex: () => {}, scrollToIndex: () => {} }))!
  running.push(() => { scope.stop(); host.remove() })
  host.focus()
  for (let block = 0; block < file.length; block++) known.set(block, file[block]!)
  const selectionChanged = () => document.dispatchEvent(new Event('selectionchange'))
  const caretAt = (block: number, offset: number) => {
    const root = rootOf(block)!
    getSelection()!.collapse(root.firstChild ?? root, offset)
    selectionChanged()
  }
  const send = (type: string, data: string | null = null) => host.dispatchEvent(Object.assign(
    new InputEvent('beforeinput', { inputType: type, data, bubbles: true, cancelable: true }), { getTargetRanges: () => [] }))      // (jsdom has none)
  const ime = {
    start: () => host.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })),
    /** The browser draws `text` in the node the caret is in. */
    draws: (text: string) => {
      const selection = getSelection()!
      const { startContainer, startOffset } = selection.getRangeAt(0)
      const node = startContainer.nodeType === Node.TEXT_NODE ? startContainer as Text : startContainer.appendChild(document.createTextNode(''))
      node.insertData(Math.min(startOffset, node.length), text)
      selection.collapse(node, Math.min(startOffset, node.length) + text.length)
      host.dispatchEvent(new InputEvent('input', { inputType: 'insertCompositionText', isComposing: true, data: text, bubbles: true }))
    },
    end: (data: string) => host.dispatchEvent(new CompositionEvent('compositionend', { data, bubbles: true })),
  }
  return {
    /** The page does not know the text of `block` (not read yet). */
    forget: (block: number) => { known.delete(block) },
    editor, host, session, fastDocument, edits, state, draw, drawRow, rootOf, caretAt, send, ime,
    file: () => file, splice: (first: number, oldLast: number, newLast: number, own: boolean) => splice(first, oldLast, newLast, own),
    /** Another view's edit of paragraph `block`: to `change` (a whole text: how it came to it is not told), as useNotebookDocument tells it; `inFile`: its number there, when edits drawn here are not in it yet. */
    othersEdit: (block: number, change: string | FastDocViewTextChange, inFile = block) => {
      file[block] = typeof change === 'string' ? change : withTextChange(file[block]!, change)
      known.delete(block)
      splice(block, block, block, false, () => typeof change === 'string' ? null : change, undefined, { first: inFile, oldLast: inFile, newLast: inFile })
      hooks!.beforeRedraw()
      if (state.mountsRows) draw()
    },
    /** Another view's edit over paragraphs, from `block` on; `isTold` false: only which paragraphs (its undo). */
    othersReplace: (block: number, replaced: FastDocViewReplacedRange, isTold = true) => {
      const lines = [...replaced.lines]
      lines[0] = file[block]!.slice(0, replaced.offset) + lines[0]
      lines[lines.length - 1] += file[replaced.endBlock]!.slice(replaced.endOffset)
      file.splice(block, replaced.endBlock - block + 1, ...lines)
      known.clear()
      count.value = file.length
      splice(block, replaced.endBlock, block + lines.length - 1, false, () => null, isTold ? replaced : undefined)
      hooks!.beforeRedraw()
      if (state.mountsRows) draw()
    },
    /** Another view changed the whole content (its undo of a style): the paragraphs are `texts` now. */
    othersWhole: (texts: string[]) => {
      file = [...texts]
      known.clear()
      count.value = file.length
      whole(false)
      hooks!.beforeRedraw()
      if (state.mountsRows) draw()
    },
    answer: async () => { await vi.waitFor(() => expect(answers.length).toBeGreaterThan(0)); answers.shift()!(); await new Promise((resolve) => setTimeout(resolve, 60)) },
    idle: () => vi.waitFor(() => { expect(editor!.inputIdle()).toBe(true); for (let block = 0; block < file.length; block++) expect(editor!.isBlockHeld(block)).toBe(false) }, { timeout: 3000 }),
    caret: () => {
      const selection = getSelection()!
      const row = (selection.anchorNode as Node).parentElement?.closest<HTMLElement>('[data-index]')
      return { block: row ? Number(row.dataset.index) : -1, offset: selection.anchorOffset }
    },
  }
}

describe('an IME begun before the caret an edit left is drawn', () => {
  it('after Enter: the word goes into the new paragraph, the caret after it', async () => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    t.ime.start()                       // the new row is not drawn yet: the caret is still in the paragraph before
    t.ime.draws('נס')
    t.state.mountsRows = true
    t.draw()
    await new Promise((resolve) => setTimeout(resolve, 60))
    t.ime.end('נס')
    await t.idle()
    expect(t.fastDocument.drawLocally).toHaveBeenCalledTimes(1)      // the page drew the Enter
    expect(t.file()).toEqual(['אב', 'גד', 'נסהו'])
    expect(t.rootOf(1)!.textContent).toBe('גד')
    expect(t.caret()).toEqual({ block: 2, offset: 2 })
  })

  it('after Enter in the Pages view, its pages still laid out again: no row is known, the word goes into the new paragraph', async () => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    t.state.isRenumbering = true
    t.ime.start()
    t.ime.draws('נס')
    t.ime.end('נס')
    t.state.isRenumbering = false
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גד', 'נסהו'])
  })

  it('after a Backspace that joins two paragraphs: the word goes where they meet', async () => {
    const t = setUp(['אב', 'גד'])
    t.caretAt(1, 0)
    t.state.mountsRows = false
    t.send('deleteContentBackward')
    t.ime.start()
    t.ime.end('נס')
    await t.idle()
    expect(t.fastDocument.drawLocally).toHaveBeenCalledTimes(1)
    expect(t.file()).toEqual(['אבנסגד'])
  })

  it('after a delete over two paragraphs: the word goes at its start', async () => {
    const t = setUp(['אב', 'גד'])
    getSelection()!.setBaseAndExtent(t.rootOf(0)!.firstChild!, 1, t.rootOf(1)!.firstChild!, 1)
    t.state.mountsRows = false
    t.send('deleteContentBackward')
    t.ime.start()
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אנסד'])
  })

  it('after Enter and a click elsewhere: the word goes where the click was', async () => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    t.host.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    t.caretAt(0, 1)
    t.ime.start()
    t.ime.draws('נס')
    t.ime.end('נס')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אנסב', 'גד', 'הו'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a word begun behind a queued key goes after it', async () => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    t.send('insertText', 'x')           // waits for the new row
    t.ime.start()
    t.ime.end('נס')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גד', 'xנסהו'])
  })
})

describe("another view's edit while an IME composes behind an undo", () => {
  it('in the paragraph the word goes in: refused and told, not put at an old offset', async () => {
    const t = setUp(['אב', 'גדx'], [{ file: ['אב', 'גד'], caretBlock: 1 }])
    t.caretAt(1, 3)
    t.editor.undo()
    t.ime.start()
    t.ime.draws('נס')
    await t.answer()
    t.othersEdit(1, 'אחרגד')
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחרגד'])
    expect(showToast).toHaveBeenCalledTimes(1)
    expect(t.rootOf(1)!.textContent).toBe('אחרגד')
  })

  it('in another paragraph: the word goes in', async () => {
    const t = setUp(['אב', 'גדx'], [{ file: ['אב', 'גד'], caretBlock: 1 }])
    t.caretAt(1, 3)
    t.editor.undo()
    t.ime.start()
    await t.answer()
    t.othersEdit(0, 'אחר')
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אחר', 'גדנס'])
    expect(showToast).not.toHaveBeenCalled()
  })
})

describe('a composition whose node was taken out of the document', () => {
  // as tried in Chromium (2026-12-25): no compositionend; nothing else is told
  const composing = (isInModel: boolean) => {
    const t = setUp(['אב', isInModel ? 'גדx' : 'גד'], [{ file: ['אב', 'גד'], caretBlock: 1 }])
    t.caretAt(1, isInModel ? 3 : 2)
    if (isInModel) t.editor.undo()
    t.ime.start()
    t.ime.draws('נ')
    expect(t.editor.composedBlock()).toBe(1)
    return t
  }
  for (const isInModel of [false, true]) {
    const kind = isInModel ? 'begun behind an undo' : 'drawn as typing'
    it(`${kind}: its block is let go at once, with no key after it`, async () => {
      const t = composing(isInModel)
      if (isInModel) await t.answer()
      t.drawRow(1)
      await Promise.resolve()           // the mutation observer's turn: before any other event
      expect(t.editor.composedBlock()).toBeNull()
      expect(t.editor.isBlockHeld(1)).toBe(false)
      await t.idle()
      expect(t.rootOf(1)!.textContent).toBe('גד')
      expect(t.caret()).toEqual({ block: 1, offset: 2 })
      // a command right after
      await t.editor.pasteContent(['ק'])
      await t.idle()
      expect(t.file()).toEqual(['אב', 'גדק'])
    })

    it(`${kind}: still running while another row is drawn again, or its own row's look changes`, async () => {
      const t = composing(isInModel)
      if (isInModel) await t.answer()
      t.drawRow(0)
      t.rootOf(1)!.className = 'x'
      await Promise.resolve()
      expect(t.editor.composedBlock()).toBe(1)
      t.ime.end('נס')
      await t.idle()
      expect(t.file()).toEqual(['אב', 'גדנס'])
    })
  }

  // tried in Chromium (2026-12-25): over a whole paragraph of a bold and a plain run, or whole paragraphs, the IME's first letter takes out the
  // node it began in; a listener before the editor's lets what waits run (the Pages view's), before the editor sees the input
  for (const [what, blocks] of [['a paragraph', 1], ['two paragraphs', 2]] as const) {
    it(`the browser itself took out ${what} it was begun over: still running, the word in their place`, async () => {
      const t = setUp(['אב', 'גד', 'הו'])
      const first = t.rootOf(0)!, last = t.rootOf(blocks - 1)!
      getSelection()!.setBaseAndExtent(first.firstChild!, 0, last.firstChild!, 2)
      t.ime.start()
      const root = first.closest('[data-fast-doc-view-text-root]')!
      const word = document.createElement('p')
      root.replaceChildren(word)
      if (blocks > 1) last.remove()
      getSelection()!.collapse(word, 0)
      await Promise.resolve()
      t.ime.draws('נ')
      await Promise.resolve()
      expect(t.editor.composedBlock()).toBe(0)
      word.firstChild!.nodeValue = 'נס'
      t.ime.end('נס')
      await t.idle()
      expect(t.file()).toEqual(blocks === 1 ? ['נס', 'גד', 'הו'] : ['נס', 'הו'])
      expect(showToast).not.toHaveBeenCalled()
    })
  }

  it('an end with no start known: the word is told, never dropped with nothing said', async () => {
    const t = setUp(['אב', 'גד'])
    t.caretAt(1, 2)
    t.rootOf(1)!.firstChild!.nodeValue = 'גדנס'
    t.ime.end('נס')
    await t.idle()
    expect(showToast).toHaveBeenCalledTimes(1)
    expect(t.rootOf(1)!.textContent).toBe('גד')
  })

  it('the browser itself put the word in another node: still running', async () => {
    const t = setUp(['אב', 'גד'])
    t.caretAt(1, 2)
    t.ime.start()
    const text = document.createTextNode('גדנ')
    t.rootOf(1)!.firstChild!.replaceWith(text)
    getSelection()!.collapse(text, 3)
    t.host.dispatchEvent(new InputEvent('input', { inputType: 'insertCompositionText', isComposing: true, data: 'נ', bubbles: true }))
    await Promise.resolve()
    expect(t.editor.composedBlock()).toBe(1)
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גדנס'])
  })

  it('after an Enter: the word sent as a plain key goes into the new paragraph', async () => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    t.ime.start()
    t.state.mountsRows = true
    t.drawRow(1)
    t.draw()
    await Promise.resolve()
    expect(t.editor.composedBlock()).toBeNull()
    t.send('insertText', 'נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גד', 'נסהו'])
  })

  it('composed over a selection of two paragraphs: the selected text went with the first letter', async () => {
    const t = setUp(['אב', 'גד'])
    getSelection()!.setBaseAndExtent(t.rootOf(0)!.firstChild!, 1, t.rootOf(1)!.firstChild!, 1)
    t.ime.start()
    t.rootOf(0)!.firstChild!.nodeValue = 'א'
    getSelection()!.collapse(t.rootOf(0)!.firstChild!, 1)
    t.ime.draws('נ')
    t.drawRow(0)
    await Promise.resolve()
    t.send('insertText', 'נס')
    await t.idle()
    expect(t.file()).toEqual(['אנסד'])
  })
})

describe('an edit made at once after an undo', () => {
  it('a paste goes where the undo left the caret', async () => {
    const t = setUp(['אב', 'גדx'], [{ file: ['אב', 'גד'], caretBlock: 1 }])
    t.caretAt(1, 3)
    t.editor.undo()
    const pasted = t.editor.pasteContent(['קר'])
    await t.answer()
    await expect(pasted).resolves.not.toBeNull()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גדקר'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a note goes where the undo left the caret', async () => {
    const t = setUp(['אב', 'גדx'], [{ file: ['אב', 'גד'], caretBlock: 1 }])
    t.caretAt(1, 3)
    t.editor.undo()
    const inserted = vi.fn()
    t.editor.insertNote(inserted)
    await t.answer()
    await vi.waitFor(() => expect(inserted).toHaveBeenCalledWith(1, 0))
    expect(t.edits.at(-1)).toMatchObject({ action: 'insertNote', block: 1, offset: 2 })
  })

  it('a place the service refuses is told: the text is in no paragraph', async () => {
    const t = setUp(['אב', 'גד'])
    t.caretAt(1, 2)
    t.session.edit.mockImplementationOnce(async () => { throw new FastDocViewPlaceOutsideParagraph(1, 1, 'past the text', new Error('past the text')) })
    await expect(t.editor.pasteContent(['קר'])).resolves.toBeNull()
    await vi.waitFor(() => expect(t.fastDocument.refetchRange).toHaveBeenCalledWith(1, 1))
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  it('a word composed over two paragraphs is not put against a text its places were not read from', async () => {
    const t = setUp(['אב', 'גד'])
    t.rootOf(0)!.firstChild!.nodeValue = 'אבג'      // the drawing is behind the file
    getSelection()!.setBaseAndExtent(t.rootOf(0)!.firstChild!, 3, t.rootOf(1)!.firstChild!, 1)
    t.ime.start()
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גד'])
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  it('a second undo leaves the caret where it changed the text, not where both did', async () => {
    const t = setUp(['אב', '1x2y3'], [{ file: ['אב', '1x23'], caretBlock: 1 }, { file: ['אב', '123'], caretBlock: 1 }])
    t.caretAt(1, 5)
    t.editor.undo()
    t.editor.undo()
    await t.answer()
    await t.answer()
    await t.idle()
    expect(t.caret()).toEqual({ block: 1, offset: 1 })
  })
})

describe("another view's edit in the paragraph typed in here", () => {
  /** A key drawn by the page: the browser puts it where the caret is. */
  const type = (t: ReturnType<typeof setUp>, letter: string) => {
    t.send('insertText', letter)
    const selection = getSelection()!, node = selection.anchorNode as Text, at = selection.anchorOffset
    node.insertData(at, letter)
    selection.collapse(node, at + letter.length)
    t.host.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: letter, bubbles: true }))
  }
  const before = { offset: 0, length: 0, text: 'אחר' }

  it('before a letter not sent yet: the letter goes where it was typed, the caret after it, and the next one there', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 4)
    type(t, 'x')
    t.othersEdit(1, before)
    t.send('insertText', 'y')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר1234xy'])
    expect(t.rootOf(1)!.textContent).toBe('אחר1234xy')
    expect(t.caret()).toEqual({ block: 1, offset: 9 })
    expect(showToast).not.toHaveBeenCalled()
  })

  it('not told how: the letter is refused and told, not put at the old offset', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 4)
    type(t, 'x')
    t.othersEdit(1, 'אחר1234')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר1234'])
    expect(t.rootOf(1)!.textContent).toBe('אחר1234')
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  it('told for the paragraph, its text as it was: the letter goes in', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    type(t, 'x')
    t.othersEdit(1, '1234')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12x34'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it("that replaced the letters around it: where VS Code's caret goes (text replaced letter for letter keeps it)", async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    type(t, 'x')
    t.othersEdit(1, { offset: 1, length: 2, text: 'אחר' })
    await t.idle()
    expect(t.file()).toEqual(['אב', '1אxחר4'])
  })

  it('that took out a letter deleted here too: refused and told', async () => {
    const t = setUp(['אב', '1234'])
    getSelection()!.setBaseAndExtent(t.rootOf(1)!.firstChild!, 1, t.rootOf(1)!.firstChild!, 3)
    t.send('insertText', 'x')
    t.rootOf(1)!.firstChild!.nodeValue = '1x4'
    getSelection()!.collapse(t.rootOf(1)!.firstChild!, 2)
    t.host.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: 'x', bubbles: true }))
    t.othersEdit(1, { offset: 2, length: 1, text: '' })
    await t.idle()
    expect(t.file()).toEqual(['אב', '124'])
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  it('made before a letter already sent: the letter goes where it was typed, the next key after it', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 4)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    type(t, 'x')
    t.editor.sendPendingTyping()
    t.othersEdit(1, before)
    t.send('insertText', 'y')
    open()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר1234xy'])
    expect(t.caret()).toEqual({ block: 1, offset: 9 })
    expect(showToast).not.toHaveBeenCalled()
  })

  it('made before two letters, one sent and one not', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    type(t, 'x')
    t.editor.sendPendingTyping()
    type(t, 'y')
    t.othersEdit(1, before)
    open()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר12xy34'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('while an IME composes in the page: the whole word goes where it was begun', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 4)
    t.ime.start()
    t.ime.draws('נ')
    t.othersEdit(1, before)
    expect(t.editor.composedBlock()).toBe(1)
    t.ime.draws('ס')
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר1234נס'])
    expect(t.rootOf(1)!.textContent).toBe('אחר1234נס')
    expect(t.caret()).toEqual({ block: 1, offset: 9 })
    expect(showToast).not.toHaveBeenCalled()
  })

  it('while an IME composes in the page, in another paragraph: the word goes in whole', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 4)
    t.ime.start()
    t.ime.draws('נ')
    t.othersEdit(0, 'אחר')
    t.ime.draws('ס')
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אחר', '1234נס'])
  })

  it('while an IME composes behind an undo: the word goes where the undo left the caret', async () => {
    const t = setUp(['אב', '1234x'], [{ file: ['אב', '1234'], caretBlock: 1 }])
    t.caretAt(1, 5)
    t.editor.undo()
    t.ime.start()
    t.ime.draws('נס')
    await t.answer()
    t.othersEdit(1, before)
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר1234נס'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('before the place a caret rests at: the caret goes with its letters, and the next key there', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.othersEdit(1, before)
    await t.idle()
    expect(t.caret()).toEqual({ block: 1, offset: 5 })
    type(t, 'x')
    t.editor.sendPendingTyping()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר12x34'])
  })

  it('before the place a caret rests at, a key typed before the row is drawn again: it goes with its letters', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.othersEdit(1, before)
    t.send('insertText', 'x')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר12x34'])
    expect(t.caret()).toEqual({ block: 1, offset: 6 })
  })

  it('before a selection: the same letters stay selected', async () => {
    const t = setUp(['אב', '1234'])
    getSelection()!.setBaseAndExtent(t.rootOf(1)!.firstChild!, 1, t.rootOf(1)!.firstChild!, 3)
    t.othersEdit(1, before)
    await t.idle()
    expect(getSelection()!.toString()).toBe('23')
  })

  /** `act` queued behind another view's edit: both given to the session, the other's first. */
  const behindOthers = async (texts: string[], caret: [number, number], act: (t: ReturnType<typeof setUp>) => void, block = 1) => {
    const t = setUp(texts)
    t.caretAt(...caret)
    let open!: () => void
    t.state.editGate = new Promise((resolve) => { open = resolve })
    act(t)
    // given to the session, and not in the file: it is the turn that moves it
    await vi.waitFor(() => expect(t.session.edit).toHaveBeenCalled())
    expect(t.edits).toEqual([])
    t.othersEdit(block, before)
    open()
    t.state.editGate = null
    await t.idle()
    return t
  }

  it('made before a paste given already: the paste goes where it was made', async () => {
    const t = await behindOthers(['אב', '1234'], [1, 2], (t) => { void t.editor.pasteContent(['קר']) })
    expect(t.file()).toEqual(['אב', 'אחר12קר34'])
    expect(t.caret()).toEqual({ block: 1, offset: 7 })
  })

  it('made before a format given already: the same letters are formatted', async () => {
    const t = await behindOthers(['אב', '1234'], [1, 2], (t) => {
      const node = t.rootOf(1)!.firstChild!
      getSelection()!.setBaseAndExtent(node, 1, node, 3)
      t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
    })
    expect(t.edits.at(-1)).toMatchObject({ action: 'format', block: 1, offset: 4, endBlock: 1, endOffset: 6 })
  })

  it('made before an Enter given already: the paragraph is split where the Enter was made', async () => {
    const t = await behindOthers(['אב', '1234'], [1, 2], (t) => { t.send('insertParagraph') })
    expect(t.edits.at(-1)).toMatchObject({ action: 'split', block: 1, offset: 5 })
    expect(t.file()).toEqual(['אב', 'אחר12', '34'])
    expect([1, 2].map((block) => t.rootOf(block)!.textContent)).toEqual(['אחר12', '34'])
    expect(t.caret()).toEqual({ block: 2, offset: 0 })
  })

  it('made before a cut whose turn has not come: the letters it was made on are copied and taken out', async () => {
    const t = setUp(['אב', '1234', '5678'])
    const written = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: written } })
    t.session.selectionText.mockImplementation(async () => 'copied')
    t.caretAt(0, 0)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    void t.editor.pasteContent(['קר'])
    getSelection()!.setBaseAndExtent(t.rootOf(1)!.firstChild!, 2, t.rootOf(2)!.firstChild!, 1)
    document.dispatchEvent(new Event('selectionchange'))
    t.host.dispatchEvent(new Event('cut', { bubbles: true, cancelable: true }))
    t.othersEdit(1, before)
    open()
    t.state.gate = null
    await t.idle()
    expect(written).toHaveBeenCalledTimes(1)
    expect(t.session.selectionText).toHaveBeenCalledWith(1, 5, 2, 1, { cutOffset: 5, cutEndOffset: 1 })
    expect(t.file()).toEqual(['קראב', 'אחר12678'])
  })

  /** Ctrl+Shift+End at 1,2, then another view's edit of that paragraph. */
  const selectedToEnd = () => {
    const t = setUp(['אב', '1234', '5678'])
    t.caretAt(1, 2)
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', code: 'End', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    expect(getSelection()!.isCollapsed).toBe(false)
    t.othersEdit(1, before)
    return t
  }

  it('before the start of a selection to the end of the document: a key right then replaces what was selected', async () => {
    const t = selectedToEnd()
    t.send('insertText', 'x')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר12x'])
  })

  it('the same, a key once the row is drawn again', async () => {
    const t = selectedToEnd()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(getSelection()!.toString()).toContain('34')
    expect(getSelection()!.toString()).not.toContain('12')
    t.send('insertText', 'x')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר12x'])
  })

  it('while a paste reads its paragraph: the paste goes where it was made', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    void t.editor.pasteContent(['קר'])      // (paragraphText waits for the gate: nothing is given to the session yet)
    t.othersEdit(1, before)
    open()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר12קר34'])
  })
})

describe('an IME that runs while something else is done', () => {
  const typeKey = (t: ReturnType<typeof setUp>, letter: string) => {
    t.send('insertText', letter)
    const selection = getSelection()!, node = selection.anchorNode as Text, at = selection.anchorOffset
    node.insertData(at, letter)
    selection.collapse(node, at + letter.length)
    t.host.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: letter, bubbles: true }))
  }

  // VS Code: both are TypingOther, no undo stop between them (cursorTypeEditOperations.ts shouldPushStackElementBetween); an undo ends the step (cursor.ts onModelContentChanged)
  it('a key right after a word goes on its undo step; a word after an undo begins its own', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.ime.start()
    t.ime.draws('נס')
    t.ime.end('נס')
    await t.idle()
    typeKey(t, 'x')
    t.editor.sendPendingTyping()
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נסx34'])
    expect(t.edits.map((edit) => !!(edit as { continuesUndoStep?: boolean }).continuesUndoStep)).toEqual([false, true])
    t.editor.undo()
    await t.idle()
    t.ime.start()
    t.ime.draws('ק')
    t.ime.end('ק')
    await t.idle()
    expect(t.edits.at(-1)).toMatchObject({ action: 'text', text: 'ק' })
    expect((t.edits.at(-1) as { continuesUndoStep?: boolean }).continuesUndoStep).toBeFalsy()
  })

  it('an undo right after a letter and the first of a word: it takes the letter back, never the step before it', async () => {
    const t = setUp(['אב', '1234'])
    await t.editor.pasteContent(['קר'], undefined, { block: 0, offset: 2 })
    await t.idle()
    t.caretAt(1, 2)
    typeKey(t, 'x')
    t.ime.start()
    t.ime.draws('נ')
    t.editor.undo()
    t.ime.draws('ס')
    await new Promise((resolve) => setTimeout(resolve, 60))
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אבקר', '12נס34'])
    expect(t.rootOf(1)!.textContent).toBe('12נס34')
    expect(t.caret()).toEqual({ block: 1, offset: 4 })
  })

  it('the same with another view\'s edit before the word ends (live run 51685044387)', async () => {
    const t = setUp(['אב', '1234'])
    await t.editor.pasteContent(['קר'], undefined, { block: 0, offset: 2 })
    await t.idle()
    t.caretAt(1, 2)
    typeKey(t, 'x')
    t.ime.start()
    t.ime.draws('נ')
    t.editor.undo()
    await new Promise((resolve) => setTimeout(resolve, 60))
    t.othersEdit(1, { offset: 0, length: 0, text: 'אחר' })
    t.ime.draws('ס')
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אבקר', 'אחר12נס34'])
    expect(t.rootOf(1)!.textContent).toBe('אחר12נס34')
  })

  it('a save in the middle of the word: what there is of it goes in, and its end takes its place', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.ime.start()
    t.ime.draws('נ')
    await t.editor.flush()
    expect(t.file()).toEqual(['אב', '12נ34'])
    expect(t.editor.composedBlock()).toBe(1)
    t.ime.draws('ס')
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נס34'])
    expect(t.rootOf(1)!.textContent).toBe('12נס34')
    expect(t.caret()).toEqual({ block: 1, offset: 4 })
  })

  it('a save in the middle of a word that is then cancelled: none of it stays', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.ime.start()
    t.ime.draws('נ')
    await t.editor.flush()
    t.ime.end('')
    await t.idle()
    expect(t.file()).toEqual(['אב', '1234'])
    expect(t.rootOf(1)!.textContent).toBe('1234')
  })

  it('begun right behind a paste that still reads its paragraph: the paste is made, the word after it', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    void t.editor.pasteContent(['x'])
    t.ime.start()
    t.ime.draws('נ')
    t.ime.end('נ')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12xנ34'])
    expect(showToast).not.toHaveBeenCalled()
  })

  // the random probe's seeds 8 and 18: the paragraph's text not read yet when the keys come, so they wait for it
  for (const isAnswered of [true, false]) it(`keys in a paragraph whose text is not known yet, a word composed right behind them${isAnswered ? '' : ', still composed when their turn comes'}: all of it goes in, in order`, async () => {
    const t = setUp(['אב', '1234'])
    t.forget(1)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    t.caretAt(1, 2)
    t.send('insertText', 'x')
    t.send('insertText', 'y')
    t.ime.start()
    t.ime.draws('נ')
    if (isAnswered) t.ime.end('נ')
    open()
    t.state.gate = null
    if (!isAnswered) {
      await vi.waitFor(() => expect(t.file()).toEqual(['אב', '12xy34']))
      t.ime.end('נ')
    }
    await t.idle()
    expect(t.file()).toEqual(['אב', '12xyנ34'])
    expect(t.rootOf(1)!.textContent).toBe('12xyנ34')
    expect(t.caret()).toEqual({ block: 1, offset: 5 })
    expect(showToast).not.toHaveBeenCalled()
  })

  it('an Enter drawn here and not in the file yet, told by the file\'s numbers: the letter after it goes where it was typed', async () => {
    const t = setUp(['אב', '1234'])
    let open!: () => void
    t.state.editGate = new Promise((resolve) => { open = resolve })
    t.caretAt(0, 1)
    t.send('insertParagraph')
    await vi.waitFor(() => expect(t.rootOf(2)?.textContent).toBe('1234'))
    await vi.waitFor(() => expect(t.caret()).toEqual({ block: 1, offset: 0 }))
    t.caretAt(2, 2)
    typeKey(t, 'x')
    t.othersEdit(2, { offset: 0, length: 0, text: 'אחר' }, 1)
    open()
    t.state.editGate = null
    await t.idle()
    expect(t.file()).toEqual(['א', 'ב', 'אחר12x34'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a key behind an edit that leaves no caret, a word composed right behind it: the key goes where it was typed', async () => {
    const t = setUp(['אב', '1234'])
    t.forget(1)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    const node = t.rootOf(1)!.firstChild!
    getSelection()!.setBaseAndExtent(node, 0, node, 1)
    t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
    t.caretAt(1, 2)
    t.send('insertText', 'x')
    t.ime.start()
    t.ime.draws('נ')
    t.ime.end('נ')
    open()
    t.state.gate = null
    await t.idle()
    expect(t.file()).toEqual(['אב', '12xנ34'])
    expect(showToast).not.toHaveBeenCalled()
  })

  const type = typeKey, before = { offset: 0, length: 0, text: 'אחר' }
  const enterAt = (block: number, offset: number): FastDocViewReplacedRange => ({ offset, endBlock: block, endOffset: offset, lines: ['', ''] })

  it('an Enter before the place a caret rests at: the caret goes with its letters, and the next key there', async () => {
    const t = setUp(['אב', '123456'])
    t.caretAt(1, 4)
    t.othersReplace(1, enterAt(1, 2))
    await t.idle()
    expect(t.caret()).toEqual({ block: 2, offset: 2 })
    type(t, 'x')
    t.editor.sendPendingTyping()
    await t.idle()
    expect(t.file()).toEqual(['אב', '12', '34x56'])
  })

  it('an Enter in the paragraph of a letter not sent yet: the letter goes where it was typed', async () => {
    const t = setUp(['אב', '123456'])
    t.caretAt(1, 4)
    type(t, 'x')
    t.othersReplace(1, enterAt(1, 2))
    await t.idle()
    expect(t.file()).toEqual(['אב', '12', '34x56'])
    expect(t.caret()).toEqual({ block: 2, offset: 3 })
    expect(showToast).not.toHaveBeenCalled()
  })

  it('a join of the paragraph the caret rests in to the one before: the caret goes with its letters', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 3)
    t.othersReplace(0, { offset: 2, endBlock: 1, endOffset: 0, lines: [''] })
    await t.idle()
    expect(t.caret()).toEqual({ block: 0, offset: 5 })
  })

  it('paragraphs added where the caret rests, not told where: no caret, and a key is told', async () => {
    const t = setUp(['אב', '123456'])
    t.caretAt(1, 4)
    t.othersReplace(1, enterAt(1, 2), false)
    await t.idle()
    expect(getSelection()!.rangeCount).toBe(0)
    t.send('insertText', 'x')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12', '3456'])
    expect(showToast).toHaveBeenCalled()
  })

  it('a Backspace or a Delete after the other view\'s undo in the paragraph: takes the letter beside the caret now', async () => {
    for (const [type, left] of [['deleteContentBackward', '124'], ['deleteContentForward', '123']] as const) {
      const t = setUp(['אב', '12345'])
      t.caretAt(1, 3)
      t.othersEdit(1, '1234')
      t.send(type)
      await t.idle()
      expect(t.file()).toEqual(['אב', left])
    }
  })

  it('paragraphs added where the caret rested, and a click before that is told: the click\'s caret stays', async () => {
    const t = setUp(['אב', '123456'])
    t.caretAt(1, 4)
    let open!: () => void
    t.state.gate = new Promise<void>((resolve) => { open = resolve })
    t.editor.applyParagraphStyle(t.editor.captureFormatTarget(), 'Heading1')      // (an edit on its way: what follows waits)
    t.othersReplace(1, enterAt(1, 2), false)
    for (const click of ['pointerdown', 'mousedown']) t.host.dispatchEvent(new MouseEvent(click, { bubbles: true }))
    t.caretAt(0, 1)
    open()
    await t.idle()
    expect(t.caret()).toEqual({ block: 0, offset: 1 })
  })

  it('no caret: every key that would edit is told, no other', async () => {
    const t = setUp(['אב', '123456'])
    t.caretAt(1, 4)
    t.othersReplace(1, enterAt(1, 2), false)
    await t.idle()
    const press = (key: string, more: KeyboardEventInit = {}) => {
      vi.mocked(showToast).mockClear()
      t.host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }))
      return vi.mocked(showToast).mock.calls.length
    }
    for (const key of ['x', 'Enter', 'Backspace', 'Delete', 'Tab', 'Process']) expect([key, press(key)]).toEqual([key, 1])
    expect(press('v', { ctrlKey: true, code: 'KeyV' })).toBe(1)
    for (const key of ['Escape', 'Shift', 'F5']) expect([key, press(key)]).toEqual([key, 0])
    expect(press('c', { ctrlKey: true, code: 'KeyC' })).toBe(0)
  })

  it('a click and a key in a row not drawn again yet: the key goes with the letters it was typed at', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(0, 1)
    t.state.mountsRows = false
    t.othersEdit(1, before)
    t.caretAt(1, 3)
    t.send('insertText', 'x')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר123x4'])
  })

  it('the same over a selection the other view typed right at an end of, not drawn yet: its own letters go', async () => {
    for (const offset of [1, 3]) {
      const t = setUp(['אב', '1234'])
      t.caretAt(0, 1)
      t.state.mountsRows = false
      t.othersEdit(1, { offset, length: 0, text: 'אחר' })
      getSelection()!.setBaseAndExtent(t.rootOf(1)!.firstChild!, 1, t.rootOf(1)!.firstChild!, 3)
      t.send('deleteContentBackward')
      t.state.mountsRows = true
      t.draw()
      await t.idle()
      expect(t.file()).toEqual(['אב', '1אחר4'])
    }
    expect(showToast).not.toHaveBeenCalled()
  })

  it('the same over a selection the other view typed in, not drawn yet: refused and told', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(0, 1)
    t.state.mountsRows = false
    t.othersEdit(1, { offset: 2, length: 0, text: 'אחר' })
    getSelection()!.setBaseAndExtent(t.rootOf(1)!.firstChild!, 1, t.rootOf(1)!.firstChild!, 3)
    t.send('deleteContentBackward')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', '12אחר34'])
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  it('after letters not sent and a click further on: the caret stays where the click put it', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 0)
    type(t, 'x')
    type(t, 'y')
    t.caretAt(1, 4)      // xy12|34
    t.othersEdit(1, { offset: 3, length: 0, text: 'ז' })
    await t.idle()
    expect(t.file()).toEqual(['אב', 'xy123ז4'])
    expect(t.caret()).toEqual({ block: 1, offset: 4 })
  })

  it("a Backspace whose letter the other view took out meanwhile takes no other letter", async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 3)
    t.forget(1)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    t.send('deleteContentBackward')
    t.othersEdit(1, { offset: 2, length: 1, text: '' })
    open()
    t.state.gate = null
    await t.idle()
    expect(t.file()).toEqual(['אב', '124'])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('the same, the row not drawn again yet', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(0, 1)
    t.state.mountsRows = false
    t.othersEdit(1, { offset: 2, length: 1, text: '' })
    t.caretAt(1, 3)
    t.send('deleteContentBackward')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', '124'])
  })

  it('a Backspace takes the letter it was pressed behind, not what the other view typed right there meanwhile', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.forget(1)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    t.send('deleteContentBackward')
    t.othersEdit(1, { offset: 2, length: 0, text: 'אחר' })
    open()
    t.state.gate = null
    await t.idle()
    expect(t.file()).toEqual(['אב', '1אחר34'])
  })

  it('the same, what the other view typed not drawn yet', async () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(0, 1)
    t.state.mountsRows = false
    t.othersEdit(1, { offset: 2, length: 0, text: 'אחר' })
    t.caretAt(1, 2)
    t.send('deleteContentBackward')
    t.state.mountsRows = true
    t.draw()
    await t.idle()
    expect(t.file()).toEqual(['אב', '1אחר34'])
  })

  it('an Enter in a paragraph above, while the caret an edit left is put back: it goes to its paragraph, and the next key there', async () => {
    const t = setUp(['אבגד', '1234', '56'])
    t.caretAt(1, 2)
    void t.editor.pasteContent(['קר'])
    await vi.waitFor(() => expect(t.file()[1]).toBe('12קר34'))
    t.othersReplace(0, enterAt(0, 2))
    await t.idle()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(t.caret()).toEqual({ block: 2, offset: 4 })
    type(t, 'x')
    t.editor.sendPendingTyping()
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גד', '12קרx34', '56'])
  })

  it('a caret at rest below an Enter of the other view stays in its paragraph', async () => {
    const t = setUp(['אבגד', '1234', '56'])
    t.caretAt(1, 3)
    t.othersReplace(0, enterAt(0, 2))
    await t.idle()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(t.caret()).toEqual({ block: 2, offset: 3 })
  })

  it('a selection made backward stays backward', async () => {
    const t = setUp(['אב', '1234'])
    getSelection()!.setBaseAndExtent(t.rootOf(1)!.firstChild!, 3, t.rootOf(1)!.firstChild!, 1)
    t.othersEdit(1, before)
    await t.idle()
    expect(getSelection()!.toString()).toBe('23')
    expect([getSelection()!.anchorOffset, getSelection()!.focusOffset]).toEqual([6, 4])
  })

  describe('that changed the whole content', () => {
    it('an edit given already is refused and told, not put at its old offset', async () => {
      const t = setUp(['אב', '1234'])
      t.caretAt(1, 2)
      let open!: () => void
      t.state.editGate = new Promise((resolve) => { open = resolve })
      void t.editor.pasteContent(['קר'])
      await vi.waitFor(() => expect(t.session.edit).toHaveBeenCalled())
      t.othersWhole(['אב', 'אחר1234'])
      open()
      t.state.editGate = null
      await t.idle()
      expect(t.file()).toEqual(['אב', 'אחר1234'])
      expect(showToast).toHaveBeenCalledTimes(1)
    })
    for (const [what, now, then] of [['as it was', '1234', '12נ34'], ['changed', 'אחר1234', 'אחר1234']] as const)
      it(`a word composed, its paragraph ${what}: ${now === then ? 'refused and told' : 'it goes in'}`, async () => {
        const t = setUp(['אב', '1234'])
        t.caretAt(1, 2)
        t.ime.start()
        t.ime.draws('נ')
        t.othersWhole(['אב', now])
        t.ime.end('נ')
        await t.idle()
        expect(t.file()).toEqual(['אב', then])
        expect(showToast).toHaveBeenCalledTimes(now === then ? 1 : 0)
      })
  })

  // the random probe's seed 22, two views
  it("a Backspace that waits for its row to be drawn after another view's edit, a word begun meanwhile: it is made, and the word goes in", async () => {
    const t = setUp(['אב', '1234'])
    t.forget(1)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    t.caretAt(1, 2)
    t.send('insertText', 'x')
    t.send('deleteContentBackward')
    t.state.mountsRows = false      // the row is read from the file, slowly
    const read = t.fastDocument.refetchBlocks.getMockImplementation()!
    t.fastDocument.refetchBlocks.mockImplementation(() => {})
    open()
    t.state.gate = null
    await vi.waitFor(() => expect(t.file()).toEqual(['אב', '12x34']))
    t.fastDocument.refetchBlocks.mockClear()
    t.othersEdit(1, { offset: 0, length: 0, text: 'אחר' })
    await vi.waitFor(() => expect(t.fastDocument.refetchBlocks).toHaveBeenCalledWith([1]))
    t.ime.start()
    t.ime.draws('נ')
    await vi.waitFor(() => expect(t.file()).toEqual(['אב', 'אחר1234']))
    t.fastDocument.refetchBlocks.mockImplementation(read)
    t.state.mountsRows = true
    t.ime.end('נ')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'אחר12נ34'])
    expect(t.rootOf(1)!.textContent).toBe('אחר12נ34')
    expect(showToast).not.toHaveBeenCalled()
  })
})

describe('a word composed in its own box: the row of its paragraph is scrolled away or not drawn yet', () => {
  type Opened = ReturnType<typeof setUp>
  const scrolledAway = (t: Opened, isAway: boolean) => t.rootOf(1)!.closest('[data-index]')!.classList.toggle('pinned-out-of-window', isAway)
  /** Composes `text`: in the box, in no paragraph. */
  const compose = (t: Opened, text: string) => {
    const drawn = [...t.host.querySelectorAll('p')].map((one) => one.textContent)
    t.ime.start()
    t.ime.draws(text)
    expect(getSelection()!.anchorNode!.parentElement!.style.position).toBe('fixed')
    expect([...t.host.querySelectorAll('p')].map((one) => one.textContent)).toEqual(drawn)
  }
  const opened = () => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    scrolledAway(t, true)
    return t
  }
  const save = async (t: Opened) => { await t.editor.flush(); await new Promise((resolve) => setTimeout(resolve, 60)) }

  it('a save in its middle and nothing more composed: it is in the text once', async () => {
    const t = opened()
    compose(t, 'נ')
    await save(t)
    expect(t.file()).toEqual(['אב', '12נ34'])
    scrolledAway(t, false)
    t.ime.end('נ')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נ34'])
  })

  it('a save in its middle and more composed: the whole word takes the place of what was saved', async () => {
    const t = opened()
    compose(t, 'נ')
    await save(t)
    scrolledAway(t, false)
    t.ime.draws('ס')
    t.ime.end('נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נס34'])
  })

  it('keys right behind the word: after it, in order', async () => {
    const t = opened()
    compose(t, 'נ')
    scrolledAway(t, false)
    t.ime.end('נ')
    t.send('insertText', 'x')
    t.send('insertText', 'y')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נxy34'])
  })

  it('after an Enter whose row is not drawn yet, a save in its middle: once, in the new paragraph', async () => {
    const t = setUp(['אב', 'גדהו'])
    t.caretAt(1, 2)
    t.state.mountsRows = false
    t.send('insertParagraph')
    compose(t, 'נ')
    await save(t)
    t.state.mountsRows = true
    t.draw()
    await new Promise((resolve) => setTimeout(resolve, 60))
    t.ime.end('נ')
    await t.idle()
    expect(t.file()).toEqual(['אב', 'גד', 'נהו'])
  })

  it('behind a Backspace that waits for the row, a save in its middle: both made, once each', async () => {
    const t = opened()
    t.send('deleteContentBackward')
    compose(t, 'נ')
    await save(t)
    scrolledAway(t, false)
    t.ime.end('נ')
    await t.idle()
    expect(t.file()).toEqual(['אב', '1נ34'])
  })

  it('a key queued behind an edit, the box opened before its turn: the key goes where it was typed', async () => {
    const t = setUp(['אב', '1234'])
    t.forget(1)
    let open!: () => void
    t.state.gate = new Promise((resolve) => { open = resolve })
    const node = t.rootOf(1)!.firstChild!
    getSelection()!.setBaseAndExtent(node, 0, node, 1)
    t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
    t.caretAt(1, 2)
    t.send('insertText', 'x')
    scrolledAway(t, true)
    compose(t, 'נ')
    open()
    t.state.gate = null
    await new Promise((resolve) => setTimeout(resolve, 60))
    scrolledAway(t, false)
    t.ime.end('נ')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12xנ34'])
    expect(showToast).not.toHaveBeenCalled()
  })

  describe('the page saves or closes right after it, before its caret lands', () => {
    for (const isSaved of [false, true]) for (const [end, file] of [['נס', '12נס34'], ['נ', '12נ34'], ['', '1234'], ['ק', '12ק34']] as const)
      it(`${isSaved ? 'a part of it saved before' : 'nothing of it saved before'}, it ends as "${end}"`, async () => {
        const t = opened()
        compose(t, 'נ')
        if (isSaved) await save(t)
        scrolledAway(t, false)
        t.ime.end(end)
        await save(t)
        expect(t.file()).toEqual(['אב', file])
        await t.idle()
        expect(t.file()).toEqual(['אב', file])
        expect(showToast).not.toHaveBeenCalled()
      })

    it('keys pressed after the word: behind it, in order, and those pressed after the save too', async () => {
      const t = opened()
      compose(t, 'נ')
      await save(t)
      scrolledAway(t, false)
      t.ime.end('נס')
      t.send('insertText', 'x')
      t.send('insertText', 'y')
      t.send('deleteContentBackward')
      await save(t)
      expect(t.file()).toEqual(['אב', '12נסx34'])
      await t.idle()
      const isDrawn = t.send('insertText', 'z')
      if (isDrawn) t.ime.draws('z')
      await save(t)
      await t.idle()
      expect(t.file()).toEqual(['אב', '12נסxz34'])
    })

    it('keys that wait before the word, a save while it is composed and another as it ends', async () => {
      const t = opened()
      t.send('insertText', 'x')
      compose(t, 'נ')
      await save(t)
      expect(t.file()).toEqual(['אב', '12xנ34'])
      scrolledAway(t, false)
      t.ime.end('נס')
      await save(t)
      await t.idle()
      expect(t.file()).toEqual(['אב', '12xנס34'])
      expect(showToast).not.toHaveBeenCalled()
    })
  })
})

describe('a word dropped by Chromium (its row drawn again) with a part of it saved', () => {
  type Opened = ReturnType<typeof setUp>
  /** `isRunning`: dropped while that save is still made. */
  const dropped = async (isRunning: boolean, part = 'נ') => {
    const t = setUp(['אב', '1234'])
    t.caretAt(1, 2)
    t.ime.start()
    t.ime.draws(part)
    let open = () => {}
    if (isRunning) t.state.editGate = new Promise((resolve) => { open = resolve })
    const saving = t.editor.flush()
    if (!isRunning) { await saving; await new Promise((resolve) => setTimeout(resolve, 60)) }
    t.drawRow(1)
    expect(t.editor.composedBlock()).toBeNull()
    if (!isRunning) await t.idle()
    return { t, answered: async () => { open(); t.state.editGate = null; await saving; await t.idle() } }
  }
  /** A key's text: drawn by the browser unless the editor takes it. */
  const typed = (t: Opened, text: string) => {
    if (!t.send('insertText', text)) return
    const selection = getSelection()!, node = selection.anchorNode as Text, at = selection.anchorOffset
    node.insertData(at, text)
    selection.collapse(node, at + text.length)
    t.host.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: text, bubbles: true }))
  }
  const word = (t: Opened, text: string) => { t.ime.start(); t.ime.draws(text); t.ime.end(text) }
  for (const isRunning of [false, true]) {
    const when = isRunning ? 'the save still running' : 'the save done'
    for (const [what, act, file] of [
      ['it does not come again: what was saved stays', () => {}, '12נ34'],
      ['it is begun anew and goes on: once', (t: Opened) => word(t, 'נס'), '12נס34'],
      ['it comes as plain text: once', (t: Opened) => typed(t, 'נס'), '12נס34'],
      ['another word is composed: after what was saved', (t: Opened) => word(t, 'קר'), '12נקר34'],
      ['another word comes as plain text: after what was saved', (t: Opened) => typed(t, 'קר'), '12נקר34'],
      ['begun anew and cancelled: what was saved stays', (t: Opened) => word(t, ''), '12נ34'],
    ] as const)
      it(`${when}, ${what}`, async () => {
        const { t, answered } = await dropped(isRunning)
        act(t)
        await answered()
        await t.editor.flush()
        await t.idle()
        expect(t.file()).toEqual(['אב', file])
        if (file === '12נ34') expect(t.caret()).toEqual({ block: 1, offset: 3 })
        t.editor.keepCaret()      // (as the page does when it has drawn the row again)
        typed(t, 'x')
        await t.editor.flush()
        await t.idle()
        expect(t.file()).toEqual(['אב', `${file.slice(0, -2)}x34`])
        expect(showToast).not.toHaveBeenCalled()
      })
  }

  it('begun anew and saved again before it is as long as it was: once, whole', async () => {
    const { t } = await dropped(false, 'נס')
    t.ime.start()
    t.ime.draws('נ')
    await t.editor.flush()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(t.file()).toEqual(['אב', '12נס34'])
    t.ime.end('נסק')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נסק34'])
  })

  it('an undo after it, then a word: put in anew where the undo left the caret', async () => {
    const { t } = await dropped(false)
    t.editor.undo()
    await t.idle()
    expect(t.file()).toEqual(['אב', '1234'])
    word(t, 'נס')
    await t.idle()
    expect(t.file()).toEqual(['אב', '12נס34'])
  })
})
