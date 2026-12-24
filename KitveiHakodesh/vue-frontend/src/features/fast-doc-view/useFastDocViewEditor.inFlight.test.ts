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
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(), noteText: vi.fn(),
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
  return { editor, session, fastDocument, hooks: () => hooks!, splice: () => splice!, whole: () => whole!, stop: () => { scope.stop(); host.remove() } }
}

describe('typing in flight, wired into the editor', () => {
  it('a block whose drawing lost the typing in flight is never typed on', () => {
    const t = setUp()
    t.editor.forTests.sentInFlight.send(1, 'שו')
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
      const flight = t.editor.forTests.sentInFlight.send(1, '')     // the drawing ('') shows the flight's text
      expect(t.editor.forTests.drawnTextKnown(1)).toBe('')
      fire(t)
      expect(t.editor.forTests.drawnTextKnown(1)).toBeNull()
      // gone only when it lands
      t.editor.forTests.sentInFlight.landed(flight)
      expect(t.editor.forTests.drawnTextKnown(1)).toBe('')
      t.stop()
    })
  }

  it('the editor going clears every flight', () => {
    const t = setUp()
    t.editor.forTests.sentInFlight.send(1, 'א')
    t.stop()
    expect(t.editor.forTests.sentInFlight.size).toBe(0)
  })

  // an edit that never settles (a pipe gone: serviceCall retries for minutes before it throws): the session's reload
  // draws from the file (redrawn) - the flight stays unknown, only its own paragraph is held to the model path
  it('an edit still out when the session reloads: only its paragraph waits, the others are typed on', () => {
    const t = setUp()
    t.editor.forTests.sentInFlight.send(1, '')
    t.hooks().redrawn()
    expect(t.editor.forTests.drawnTextKnown(1)).toBeNull()
    expect(t.editor.forTests.drawnTextKnown(0)).toBe('')
    t.stop()
  })

  // CI 49223555857: "שו" typed into the page, a relayout drew block 10 from the copy (''), the next key went to the model
  // at the drawing's caret (0) - ahead of the typing. The caret the typing left is the key's place.
  it("a key after a relayout lost the typing goes at the typing's caret, not the stale drawing's", () => {
    const t = setUp()
    t.editor.forTests.sentInFlight.send(1, 'שו')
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
    t.editor.forTests.sentInFlight.send(1, 'שורה בעמודי')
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
    t.editor.forTests.sentInFlight.send(1, 'שו')
    t.editor.forTests.setTypedCaret({ block: 1, offset: 2 })
    t.editor.forTests.onCompositionStart()
    expect(t.editor.forTests.compositionStart()).toEqual({ places: [{ block: 1, offset: 2 }, { block: 1, offset: 2 }], selected: null })
    t.stop()
  })

  it('the lost-typing check is O(1) per key on a long paragraph (no drawing read while the row is the one typed into)', async () => {
    const t = setUp()
    const root = document.querySelector('[data-index="1"] p')!
    const long = 'א'.repeat(200_000)
    root.textContent = long
    await Promise.resolve()                       // the mutation observer's record of that redraw
    t.editor.forTests.sentInFlight.send(1, long)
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
    t.editor.forTests.sentInFlight.send(1, 'שו')
    t.editor.forTests.setTypedCaret({ block: 1, offset: 2 })
    expect(t.editor.forTests.lostTypingCaret()).toBeNull()          // read once: the row shows the typing
    ;(root.firstChild as Text).data = 'x'                            // the drawing changes in place (no node replaced)
    expect(t.editor.forTests.lostTypingCaret()).toBeNull()          // fast path (nothing told it)
    t.splice()(0, 0, 0, true)                                         // an undo / model edit comes back as a splice
    expect(t.editor.forTests.lostTypingCaret()).toEqual({ block: 1, offset: 2 })
    ;(root.firstChild as Text).data = 'שו'
    expect(t.editor.forTests.lostTypingCaret()).toBeNull()
    // a new truth (another flight) with the row untouched: read again, not taken from the fast path
    t.editor.forTests.sentInFlight.send(1, 'שוב')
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
    t.editor.forTests.sentInFlight.send(1, 'שו')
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
