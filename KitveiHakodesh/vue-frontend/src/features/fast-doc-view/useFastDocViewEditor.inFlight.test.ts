// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))
const domText = vi.hoisted(() => vi.fn())
vi.mock('@/features/notebooks/notebookDomText', async (original) => {
  const real = await original<typeof import('@/features/notebooks/notebookDomText')>()
  return { ...real, domText: domText.mockImplementation(real.domText) }
})
// a failed test's editor does not stay in the document of the next one
afterEach(() => { document.body.innerHTML = '' })

import { useFastDocViewEditor } from './useFastDocViewEditor'
import type { FastDocViewEditorHooks } from './fastDocViewEditing'
import { isTypedRootLetGo, rootReplaced } from './fastDocViewTypedRoots'

// jsdom has no layout and no Range.getClientRects (the editor asks where the caret is drawn): nothing drawn
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

// a test that failed leaves its editor and host in the document: the next one starts clean
const running: (() => void)[] = []
afterEach(() => { for (const stop of running.splice(0)) stop() })

/** An editor over a stub document of two paragraphs drawn as '' (a relayout drew the copy) - block 1 has typing in flight. */
function setUp() {
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.innerHTML = '<div data-index="0"><p data-fast-doc-view-text-root></p></div><div data-index="1"><p data-fast-doc-view-text-root></p></div>'
  document.body.append(host)
  let hooks: FastDocViewEditorHooks | null = null
  let splice: ((first: number, oldLast: number, newLast: number, own: boolean) => void) | null = null
  let whole: (() => void) | null = null
  const session = {
    filePath: 'x.docx',
    edit: vi.fn(() => new Promise(() => {})),
    drawLocally: vi.fn(),
    paragraphText: vi.fn(async () => ''),
    knownText: () => '',
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionCopy: vi.fn(), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(),
    attachEditor: (editor: FastDocViewEditorHooks) => { hooks = editor },
  }
  const fastDocument = {
    blockAt: () => ({ kind: 'paragraph' }), isBlockFresh: () => true, blockCount: ref(2),
    drawLocally: vi.fn(), redrawFromFile: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(),
    onSpliced: (listener: typeof splice) => { splice = listener; return () => {} },
    onWholeChange: (listener: () => void) => { whole = listener; return () => {} },
    readBlocks: vi.fn(), origin: {}, summary: ref(null),
  }
  const scope = effectScope()
  const editor = scope.run(() => useFastDocViewEditor({
    session: session as never, fastDocument: fastDocument as never, host: ref(host),
    revealIndex: () => {}, scrollToIndex: () => {},
  }))!
  const stop = () => { scope.stop(); host.remove() }
  running.push(stop)
  return { editor, host, session, fastDocument, hooks: () => hooks!, splice: () => splice!, whole: () => whole!, stop }
}

describe('typing in flight, wired into the editor', () => {
  it('a block whose drawing lost the typing in flight is never typed on', () => {
    const t = setUp()
    t.editor.forTests.sentInFlight.send(1, 'שו', '')
    expect(t.editor.forTests.drawnTextKnown(1)).toBeNull()
    expect(t.editor.forTests.drawnTextKnown(0)).toBe('')
    t.stop()
  })

  for (const [what, fire] of [
    ['a whole-content change', (t: ReturnType<typeof setUp>) => t.whole()()],
    ['a redraw from the file', (t: ReturnType<typeof setUp>) => t.hooks().redrawn()],
    ['a failed drawn edit', (t: ReturnType<typeof setUp>) => t.editor.forTests.drawnEditFailed(new Error('refused'))],
    ["another view's splice over the block", (t: ReturnType<typeof setUp>) => t.splice()(1, 1, 1, false)],
  ] as const) {
    it(`${what}: the flight stays, unknown - its drawing is not typed on even when it shows the text`, () => {
      const t = setUp()
      const flight = t.editor.forTests.sentInFlight.send(1, '', '')     // the drawing ('') shows the flight's text
      expect(t.editor.forTests.drawnTextKnown(1)).toBe('')
      fire(t)
      expect(t.editor.forTests.drawnTextKnown(1)).toBeNull()
      // gone only when it lands
      t.editor.forTests.sentInFlight.landed(flight)
      expect(t.editor.forTests.drawnTextKnown(1)).toBe('')
      t.stop()
    })
  }

  it('the copy typed into last is told with what its paragraph says now: typed, sent, in the file with the caret elsewhere, moved by paragraphs put in above it', async () => {
    const t = setUp(), root = document.querySelector('[data-index="1"] p')!
    let land = () => {}
    t.session.edit.mockImplementation(() => new Promise((resolve) => { land = () => resolve({} as never) }))
    expect(t.editor.typedCopy()).toBeNull()
    t.editor.forTests.typeInPage('insertText', 'שו', { block: 1, offset: 0 }, { block: 1, offset: 0 })
    expect(t.editor.typedCopy()).toEqual({ block: 1, text: 'שו', root })
    t.editor.forTests.sendTyping()
    t.editor.userMovedCaret()
    expect(t.editor.typedCopy()).toEqual({ block: 1, text: 'שו', root })
    t.session.knownText = () => 'שו'
    land()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(t.editor.typedCopy()).toEqual({ block: 1, text: 'שו', root })
    t.splice()(0, 0, 2, true)
    expect(t.editor.typedCopy()).toMatchObject({ block: 3 })
    t.stop()
  })

  // the reply to letter 1 is read while letters 2 and 3 are only on screen: FastDocViewBlock may not draw the paragraph from it
  it('a paragraph typed in is not let go while a letter of it is buffered or in flight, nor in the paragraph next to it', async () => {
    const t = setUp()
    const landed: (() => void)[] = []
    t.session.edit.mockImplementation(() => new Promise((resolve) => { landed.push(() => resolve({} as never)) }))
    const root = document.querySelector('[data-index="1"] p')!
    const type = (text: string, at: number) => {
      expect(t.editor.forTests.typeInPage('insertText', text, { block: 1, offset: at }, { block: 1, offset: at })).toBe(true)
      root.textContent += text      // the browser draws the key
    }
    expect(isTypedRootLetGo(root)).toBe(false)      // never typed in: nothing to draw again
    type('א', 0)
    expect(isTypedRootLetGo(root)).toBe(false)
    t.editor.forTests.sendTyping()
    type('ב', 1)
    await vi.waitFor(() => expect(landed).toHaveLength(1))
    landed[0]!()                                     // letter 1 is in the file, letter 2 on screen only
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(isTypedRootLetGo(root)).toBe(false)
    t.editor.forTests.sendTyping()
    await vi.waitFor(() => expect(landed).toHaveLength(2))
    expect(isTypedRootLetGo(root)).toBe(false)
    landed[1]!()
    await vi.waitFor(() => expect(isTypedRootLetGo(root)).toBe(true))
    expect(isTypedRootLetGo(document.querySelector('[data-index="0"] p')!)).toBe(false)
    t.stop()
  })

  it('a paragraph is not let go while an IME composes in it, begun on its drawing or on a typing that lost it', async () => {
    const t = setUp()
    // (the file has the word then: the caret is placed once the row shows the file's text)
    t.session.edit.mockImplementation(() => { t.session.paragraphText.mockResolvedValue('נ'); return Promise.resolve({} as never) })
    const root = document.querySelector('[data-index="1"] p')!
    getSelection()!.collapse(root, 0)
    t.editor.forTests.onCompositionStart()
    root.textContent = 'נ'
    expect(isTypedRootLetGo(root)).toBe(false)
    t.editor.forTests.onCompositionEnd({ data: 'נ' } as CompositionEvent)
    expect(isTypedRootLetGo(root)).toBe(false)       // until the file has the word
    await vi.waitFor(() => expect(isTypedRootLetGo(root)).toBe(true))
    await vi.waitFor(() => expect(t.editor.inputIdle()).toBe(true))
    // the row lost a typing: the IME composes into the model at the typing's caret (in the row the selection is in)
    getSelection()!.collapse(root.firstChild, 1)
    const flight = t.editor.forTests.sentInFlight.send(1, 'שו', '')
    t.editor.forTests.setTypedCaret({ block: 1, offset: 2 })
    t.editor.forTests.onCompositionStart()
    t.editor.forTests.sentInFlight.landed(flight)
    expect(t.editor.forTests.compositionStart()).not.toBeNull()
    expect(isTypedRootLetGo(root)).toBe(false)
    t.stop()
  })

  // run 51556336948: a Backspace undone in the Pages view, its page drawn again, the caret back where the Backspace had left it
  it('a row drawn again after an undo keeps the caret of the undo, not of the typing before it', async () => {
    const t = setUp()
    const host = t.host
    host.tabIndex = 0
    host.focus()
    expect(document.activeElement).toBe(host)
    const row = document.querySelector('[data-index="1"]')!
    row.innerHTML = '<p data-fast-doc-view-text-root>אב</p>'
    getSelection()!.collapse(row.querySelector('p')!.firstChild, 2)
    document.dispatchEvent(new Event('selectionchange'))
    t.editor.forTests.setTypedCaret({ block: 1, offset: 2 })
    t.session.paragraphText.mockImplementation(async () => 'אבג')
    t.session.edit.mockImplementation(() => { row.innerHTML = '<p data-fast-doc-view-text-root>אבג</p>'; return Promise.resolve({ caretBlock: 1, caretOffset: 3 } as never) })
    t.editor.undo()
    await vi.waitFor(() => expect(getSelection()!.anchorOffset).toBe(3))
    const again = row.cloneNode(true) as HTMLElement
    row.replaceWith(again)      // its page laid out again: the caret is out of the rows
    t.editor.keepCaret()
    expect(getSelection()!.anchorNode).toBe(again.querySelector('p')!.firstChild)
    expect(getSelection()!.anchorOffset).toBe(3)
    t.stop()
  })

  // run 51556341564: a word composed 10 ms after an undo was lost: the undo's caret was put in the row and ended the composition
  for (const isAnsweredFirst of [true, false])
    it(`an IME started behind an undo composes undisturbed, its text put where the undo left the caret (the undo answered ${isAnsweredFirst ? 'while it composes' : 'after it ended'})`, async () => {
      const t = setUp()
      const row = document.querySelector('[data-index="1"]')!
      const root = row.querySelector('p')!
      root.textContent = 'אבx'                         // x typed in the page, undone at once
      const text = root.firstChild as Text
      getSelection()!.collapse(text, 3)
      let file = 'אב'                                  // as the undo leaves it
      t.session.paragraphText.mockImplementation(async () => file)
      t.fastDocument.refetchBlocks.mockImplementation(() => { if (!t.editor.isBlockHeld(1)) root.textContent = file })
      const warned = vi.spyOn(console, 'warn')
      const answers: (() => void)[] = []
      const edits = t.session.edit as unknown as ReturnType<typeof vi.fn<(action: { action: string }) => Promise<unknown>>>
      edits.mockImplementation((action) => action.action === 'undo' ? new Promise((resolve) => { answers.push(() => resolve({ caretBlock: 1, caretOffset: 2 })) }) : Promise.resolve({ caretBlock: 1 }).then((result) => { file = 'אבנס'; return result }))
      t.editor.undo()
      await vi.waitFor(() => expect(answers).toHaveLength(1))
      t.editor.forTests.onCompositionStart()
      text.data = 'אבxנ'
      getSelection()!.collapse(text, 4)
      expect(t.editor.isBlockHeld(1)).toBe(true)
      expect(isTypedRootLetGo(root)).toBe(false)
      const answered = async () => { answers[0]!(); await new Promise((resolve) => setTimeout(resolve, 100)) }
      if (isAnsweredFirst) {
        await answered()
        expect([getSelection()!.anchorNode, getSelection()!.anchorOffset]).toEqual([text, 4])
        expect(t.editor.forTests.compositionStart()?.places).toEqual([{ block: 1, offset: 2, inModel: true }, { block: 1, offset: 2, inModel: true }])
      }
      t.editor.forTests.onCompositionEnd({ data: 'נס' } as CompositionEvent)
      expect(t.editor.isBlockHeld(1)).toBe(true)      // until the file has the word
      if (!isAnsweredFirst) await answered()
      await vi.waitFor(() => expect(edits.mock.calls.map(([action]) => action)).toContainEqual(expect.objectContaining({ action: 'text', block: 1, offset: 2, length: 0, text: 'נס' })))
      await vi.waitFor(() => expect(t.editor.isBlockHeld(1)).toBe(false))
      await vi.waitFor(() => expect(t.editor.inputIdle()).toBe(true))
      expect(root.textContent).toBe('אבנס')
      expect([getSelection()!.anchorNode, getSelection()!.anchorOffset]).toEqual([root.firstChild, 4])
      // nothing waited (60 frames) for the held row to show the undo's text
      expect(warned).not.toHaveBeenCalledWith(expect.stringContaining('the caret was not placed'), expect.anything())
      warned.mockRestore()
      t.stop()
    })

  // Chromium: the row composed in replaced (its page drawn again) - no compositionend, nothing else told (useFastDocViewEditor.composition.test.ts)
  it('a composition whose row was drawn again under it does not hold its block for good', async () => {
    const t = setUp()
    const root = document.querySelector('[data-index="1"] p')!
    root.textContent = 'אב'
    getSelection()!.collapse(root.firstChild, 2)
    t.session.edit.mockImplementation(() => new Promise(() => {}))
    t.editor.undo()                                  // pending: the IME composes into the model
    t.editor.forTests.onCompositionStart()
    expect(t.editor.composedBlock()).toBe(1)
    root.replaceWith(root.cloneNode(true))
    rootReplaced(root)      // as FastDocViewBlock tells
    expect(t.editor.composedBlock()).toBeNull()
    expect(t.editor.isBlockHeld(1)).toBe(false)
    expect(t.fastDocument.refetchBlocks).toHaveBeenCalledWith([1])
    // a second composition with no end of the first: the block is held once, by the second
    t.editor.forTests.onCompositionStart()
    t.editor.forTests.onCompositionStart()
    t.editor.forTests.onCompositionEnd({ data: '' } as CompositionEvent)
    expect(t.editor.composedBlock()).toBeNull()
    t.stop()
  })

  it('a word composed over a selection of two paragraphs is put in, its first row held till then', async () => {
    const t = setUp()
    const [first, second] = [...document.querySelectorAll('p')]
    first!.textContent = 'אב'
    second!.textContent = 'גד'
    t.session.paragraphText.mockImplementation((async (block: number) => block === 0 ? 'אב' : 'גד') as never)
    t.session.edit.mockImplementation(() => Promise.resolve({} as never))
    getSelection()!.setBaseAndExtent(first!.firstChild!, 1, second!.firstChild!, 1)
    t.editor.forTests.onCompositionStart()
    first!.textContent = 'אנ'                        // the IME wrote in the first row
    second!.textContent = 'ד'
    t.fastDocument.refetchBlocks.mockImplementation((blocks: number[]) => { if (blocks.includes(1)) second!.textContent = 'גד' })
    t.editor.forTests.onCompositionEnd({ data: 'נ' } as CompositionEvent)
    await vi.waitFor(() => expect(t.session.edit).toHaveBeenCalledWith(expect.objectContaining({ action: 'replace', block: 0, offset: 1, endBlock: 1, endOffset: 1, lines: ['נ'] }), undefined, expect.anything(), expect.any(Function), undefined))
    t.stop()
  })

  it('the editor going clears every flight', () => {
    const t = setUp()
    t.editor.forTests.sentInFlight.send(1, 'א', '')
    t.stop()
    expect(t.editor.forTests.sentInFlight.size).toBe(0)
  })

  // an edit that never settles (a pipe gone: serviceCall retries for minutes before it throws): the session's reload
  // draws from the file (redrawn) - the flight stays unknown, only its own paragraph is held to the model path
  it('an edit still out when the session reloads: only its paragraph waits, the others are typed on', () => {
    const t = setUp()
    t.editor.forTests.sentInFlight.send(1, '', '')
    t.hooks().redrawn()
    expect(t.editor.forTests.drawnTextKnown(1)).toBeNull()
    expect(t.editor.forTests.drawnTextKnown(0)).toBe('')
    t.stop()
  })

  // CI 49223555857: "שו" typed into the page, a relayout drew block 10 from the copy (''), the next key went to the model
  // at the drawing's caret (0) - ahead of the typing. The caret the typing left is the key's place.
  it("a key after a relayout lost the typing goes at the typing's caret, not the stale drawing's", () => {
    const t = setUp()
    t.editor.forTests.sentInFlight.send(1, 'שו', '')
    t.editor.forTests.setTypedCaret({ block: 1, offset: 2 })
    expect(t.editor.forTests.lostTypingCaret()).toEqual({ block: 1, offset: 2 })
    // the drawing shows the typing: nothing lost
    document.querySelector('[data-index="1"] p')!.textContent = 'שו'
    expect(t.editor.forTests.lostTypingCaret()).toBeNull()
    t.stop()
  })

  // CI 49226255342: typing buffered ("שורה בעמודי") while a relayout drew "שורה "; the next key was typed on that drawing
  it('a buffered typing the drawing lost: the lost caret is the typing\'s, so the key is not typed on the drawing', () => {
    const t = setUp()
    document.querySelector('[data-index="1"] p')!.textContent = 'שורה '
    t.editor.forTests.sentInFlight.send(1, 'שורה בעמודי', '')
    t.editor.forTests.setTypedCaret({ block: 1, offset: 11 })
    expect(t.editor.forTests.lostTypingCaret()).toEqual({ block: 1, offset: 11 })
    t.stop()
  })

  it("the typing's caret moves with this view's own splices; another view's splice over its block drops it", () => {
    const t = setUp()
    t.editor.forTests.setTypedCaret({ block: 1, offset: 2 })
    t.splice()(0, 0, 1, true)            // this view's Enter in block 0
    expect(t.editor.forTests.typedCaret()).toEqual({ block: 2, offset: 2 })
    t.splice()(2, 2, 2, false)           // another view changed that block
    expect(t.editor.forTests.typedCaret()).toBeNull()
    t.stop()
  })

  it('an IME starting on a row that lost the typing composes into the model at the typing\'s caret', () => {
    const t = setUp()
    t.editor.forTests.sentInFlight.send(1, 'שו', '')
    t.editor.forTests.setTypedCaret({ block: 1, offset: 2 })
    t.editor.forTests.onCompositionStart()
    expect(t.editor.forTests.compositionStart()).toMatchObject({ places: [{ block: 1, offset: 2, inModel: true }, { block: 1, offset: 2, inModel: true }], selected: null })
    t.stop()
  })

  it('the lost-typing check is O(1) per key on a long paragraph (no drawing read while the row is the one typed into)', async () => {
    const t = setUp()
    const root = document.querySelector('[data-index="1"] p')!
    const long = 'א'.repeat(200_000)
    root.textContent = long
    await Promise.resolve()                       // the mutation observer's record of that redraw
    t.editor.forTests.sentInFlight.send(1, long, '')
    t.editor.forTests.setTypedCaret({ block: 1, offset: long.length })
    expect(t.editor.forTests.lostTypingCaret()).toBeNull()       // the first check reads it once and settles
    domText.mockClear()      // counted, not timed: a clock says how busy the machine is
    for (let i = 0; i < 1000; i++) t.editor.forTests.lostTypingCaret()
    expect(domText).not.toHaveBeenCalled()
    // a redraw of that row is seen: read again (lost now)
    root.textContent = 'x'
    await Promise.resolve()
    expect(t.editor.forTests.lostTypingCaret()).toEqual({ block: 1, offset: long.length })
    expect(domText).toHaveBeenCalled()
    t.stop()
  })

  it('the fast path is dropped when the truth changes without a redraw (an undo / model edit splice, a new truth)', () => {
    const t = setUp()
    const root = document.querySelector('[data-index="1"] p')!
    root.textContent = 'שו'
    t.editor.forTests.sentInFlight.send(1, 'שו', '')
    t.editor.forTests.setTypedCaret({ block: 1, offset: 2 })
    expect(t.editor.forTests.lostTypingCaret()).toBeNull()          // read once: the row shows the typing
    ;(root.firstChild as Text).data = 'x'                            // the drawing changes in place (no node replaced)
    expect(t.editor.forTests.lostTypingCaret()).toBeNull()          // fast path (nothing told it)
    t.splice()(0, 0, 0, true)                                         // an undo / model edit comes back as a splice
    expect(t.editor.forTests.lostTypingCaret()).toEqual({ block: 1, offset: 2 })
    ;(root.firstChild as Text).data = 'שו'
    expect(t.editor.forTests.lostTypingCaret()).toBeNull()
    // a new truth (another flight) with the row untouched: read again, not taken from the fast path
    t.editor.forTests.sentInFlight.send(1, 'שוב', '')
    expect(t.editor.forTests.lostTypingCaret()).toEqual({ block: 1, offset: 2 })
    t.stop()
  })

  it('an added row wrapper marks every root inside it; the cost per mutation on a large relayout', () => {
    const t = setUp()
    const wrapper = document.createElement('div')
    wrapper.innerHTML = '<p data-fast-doc-view-text-root>a</p><div><p data-fast-doc-view-text-root>b</p></div><p data-fast-doc-view-text-root>c</p>'
    t.editor.forTests.markRedrawn([{ target: document.body, addedNodes: [wrapper] as unknown as NodeList } as unknown as MutationRecord])
    expect(t.editor.forTests.markedRoots()).toBe(3)
    // a relayout of 200 pages x 10 rows: one mutation record per page
    const pages = Array.from({ length: 200 }, () => {
      const page = document.createElement('div')
      page.innerHTML = '<p data-fast-doc-view-text-root>row</p>'.repeat(10)
      return { target: document.body, addedNodes: [page] as unknown as NodeList } as unknown as MutationRecord
    })
    const t0 = performance.now()
    t.editor.forTests.markRedrawn(pages)
    const ms = performance.now() - t0
    console.log(`markRedrawn: 200 page mutations, 2000 rows: ${ms.toFixed(2)} ms (${(ms / 200).toFixed(4)} ms per mutation)`)
    expect(t.editor.forTests.markedRoots()).toBe(2000)
    t.stop()
  })

  it('an IME that started on a row that lost the typing ends in one model edit at the typing\'s caret, the row fetched again', async () => {
    const t = setUp()
    t.editor.forTests.sentInFlight.send(1, 'שו', '')
    t.editor.forTests.setTypedCaret({ block: 1, offset: 2 })
    t.editor.forTests.onCompositionStart()
    t.session.edit.mockClear()
    t.editor.forTests.onCompositionEnd({ data: 'ק' } as CompositionEvent)
    await vi.waitFor(() => expect(t.session.edit).toHaveBeenCalled())
    const [action] = t.session.edit.mock.calls[0] as unknown as [Record<string, unknown>]
    expect(action).toMatchObject({ action: 'text', block: 1, offset: 2, length: 0, text: 'ק' })
    expect(t.editor.forTests.compositionStart()).toBeNull()
    t.stop()
  })
})
