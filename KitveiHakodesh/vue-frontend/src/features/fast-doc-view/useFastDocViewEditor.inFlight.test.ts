// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))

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
  return { editor, hooks: () => hooks!, splice: () => splice!, whole: () => whole!, stop: () => { scope.stop(); host.remove() } }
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
})
