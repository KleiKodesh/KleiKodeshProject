// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))

import { useFastDocViewEditor } from './useFastDocViewEditor'

// jsdom has no layout and no Range.getClientRects (the editor asks where the caret is drawn): nothing drawn
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

let stop = () => {}
afterEach(() => stop())

/** Three paragraphs; the second one's row is kept mounted out of the window (the scroller's class) until it is brought into view. */
function scrolledAway(html = '<p>אב</p>') {
  const blocks = ['<p>א</p>', html, '<p>גד</p>'], texts = ['א', html.replace(/<[^>]*>/g, ''), 'גד']
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0      // (jsdom gives the focus to no contenteditable without it)
  host.innerHTML = blocks.map((block, index) => `<div data-index="${index}"><div data-fast-doc-view-text-root>${block}</div></div>`).join('')
  document.body.append(host)
  const row = host.children[1]!
  row.classList.add('pinned-out-of-window')
  const session = {
    filePath: 'x.docx', edit: vi.fn(() => new Promise(() => {})), drawLocally: vi.fn(),
    paragraphText: vi.fn(async (block: number) => texts[block]!), knownText: (block: number) => texts[block]!, paragraphLooks: vi.fn(async () => ({ listKind: null })),
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(), noteText: vi.fn(), settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: () => {},
  }
  const fastDocument = {
    blockAt: (block: number) => ({ kind: 'paragraph', html: blocks[block] }), isBlockFresh: () => true, blockCount: ref(blocks.length),
    drawLocally: vi.fn(), redrawFromFile: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(),
    onSpliced: () => () => {}, onWholeChange: () => () => {}, readBlocks: vi.fn(async (block: number) => [{ kind: 'paragraph', html: blocks[block] }]), origin: {}, summary: ref(null),
  }
  // the scroller lands on the row: it is one of the rows shown again
  const revealIndex = vi.fn((index: number, _offset?: number) => { host.children[index]!.classList.remove('pinned-out-of-window') })
  const scope = effectScope()
  stop = () => { scope.stop(); host.remove() }
  const view = { sent: 0 }
  const editor = scope.run(() => useFastDocViewEditor({ session: session as never, fastDocument: fastDocument as never, host: ref(host), revealIndex, scrollToIndex: () => {}, viewSent: () => view.sent }))!
  host.focus()
  const type = (text: string) => {
    const { anchorNode, anchorOffset } = getSelection()!
    const event = new InputEvent('beforeinput', { inputType: 'insertText', data: text, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'getTargetRanges', { value: () => [{ startContainer: anchorNode, startOffset: anchorOffset, endContainer: anchorNode, endOffset: anchorOffset, collapsed: true }] })
    host.dispatchEvent(event)
    return event
  }
  /** An IME writes `text` as Chromium does: where the selection stands after compositionstart. */
  const compose = (text: string) => {
    host.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    getSelection()!.getRangeAt(0).insertNode(document.createTextNode(text))
    const drawn = [...host.querySelectorAll('[data-fast-doc-view-text-root]')].map((root) => root.textContent)
    host.dispatchEvent(new CompositionEvent('compositionend', { data: text, bubbles: true }))
    return drawn
  }
  const looseText = () => [...host.childNodes].filter((node) => !(node as Element).matches?.('[data-index]')).map((node) => node.textContent)
  return { host, session, editor, view, revealIndex, type, compose, looseText }
}

describe('a key typed after the view was scrolled away from the caret', () => {
  for (const [what, html, offset] of [['in text', '<p>אב</p>', 1], ['in an empty paragraph', '<p></p>', 0]] as const)
    it(`${what}: its row is brought into view first and the letter goes there, never drawn by the browser in the hidden row`, async () => {
      const { host, session, revealIndex, type } = scrolledAway(html)
      const paragraph = host.querySelectorAll('p')[1]!
      getSelection()!.collapse(paragraph.firstChild ?? paragraph, offset)
      expect(type('ג').defaultPrevented).toBe(true)
      expect(session.edit).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(session.edit).toHaveBeenCalled())
      expect(revealIndex.mock.calls).toEqual([[1, offset]])
      expect((session.edit.mock.calls as unknown[][])[0]![0]).toMatchObject({ action: 'text', block: 1, offset, text: 'ג' })
    })

  it('a caret in a row shown: nothing is brought into view', async () => {
    const { host, revealIndex, type } = scrolledAway()
    getSelection()!.collapse(host.querySelectorAll('p')[2]!.firstChild!, 1)
    type('ה')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(revealIndex).not.toHaveBeenCalled()
  })

  it('a word an IME composes: in no paragraph while it is composed, then in the caret\'s own', async () => {
    const { host, session, revealIndex, compose, looseText } = scrolledAway()
    getSelection()!.collapse(host.querySelectorAll('p')[1]!.firstChild!, 1)
    expect(compose('יום')).toEqual(['א', 'אב', 'גד'])
    expect(looseText()).toEqual([])
    await vi.waitFor(() => expect(session.edit).toHaveBeenCalled())
    expect(revealIndex.mock.calls).toEqual([[1, 1]])
    expect(session.edit).toHaveBeenCalledTimes(1)
    expect((session.edit.mock.calls as unknown[][])[0]![0]).toMatchObject({ action: 'text', block: 1, offset: 1, text: 'יום' })
  })

  it('a word composed when the caret stands in no paragraph (its row is not drawn): in the caret\'s own too', async () => {
    const { host, session, compose, looseText } = scrolledAway()
    getSelection()!.collapse(host.querySelectorAll('p')[1]!.firstChild!, 2)
    document.dispatchEvent(new Event('selectionchange'))
    // the row windowed away, the selection with it
    const row = host.children[1]!
    row.remove()
    getSelection()!.removeAllRanges()
    expect(compose('יום')).toEqual(['א', 'גד'])
    expect(looseText()).toEqual([])
    host.insertBefore(row, host.children[1]!)
    await vi.waitFor(() => expect(session.edit).toHaveBeenCalled())
    expect((session.edit.mock.calls as unknown[][])[0]![0]).toMatchObject({ action: 'text', block: 1, offset: 2, text: 'יום' })
  })

  it('a word composed while the caret of an edit is still landing: where it lands', async () => {
    const { host, session, editor, compose } = scrolledAway()
    getSelection()!.collapse(host.querySelectorAll('p')[2]!.firstChild!, 1)
    editor.caretTo({ block: 1, offset: 1 })
    expect(compose('יום')).toEqual(['א', 'אב', 'גד'])
    await vi.waitFor(() => expect(session.edit).toHaveBeenCalled())
    expect((session.edit.mock.calls as unknown[][])[0]![0]).toMatchObject({ action: 'text', block: 1, offset: 1, text: 'יום' })
  })

  it('a caret left undrawn while the focus was in another field: the next key goes to it, not where the drawn one stands', async () => {
    const { host, session, editor, view, type } = scrolledAway()
    getSelection()!.collapse(host.querySelectorAll('p')[2]!.firstChild!, 1)
    const field = document.createElement('input')
    document.body.append(field)
    field.focus()
    editor.caretTo({ block: 1, offset: 1 })
    view.sent++
    // the wait for its row is over (60 frames)
    await vi.waitFor(() => expect(editor.inputIdle()).toBe(true), 5000)
    field.remove()
    host.focus()
    expect(type('ג').defaultPrevented).toBe(true)
    await vi.waitFor(() => expect(session.edit).toHaveBeenCalled())
    expect((session.edit.mock.calls as unknown[][])[0]![0]).toMatchObject({ action: 'text', block: 1, offset: 1, text: 'ג' })
  })

  it('an undo waiting for a caret, then the wheel: its caret does not take the view back', async () => {
    const { host, session, editor, view, revealIndex } = scrolledAway()
    session.edit.mockImplementation(async () => ({ caretBlock: 2, canUndo: false, canRedo: true }))
    getSelection()!.collapse(host.querySelectorAll('p')[1]!.firstChild!, 1)
    document.dispatchEvent(new Event('selectionchange'))
    // a caret is still landing (its row shows the text a moment later) when the undo is pressed
    editor.caretTo({ block: 1, offset: 1 })
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }))
    expect(session.edit).not.toHaveBeenCalled()
    view.sent++
    host.children[2]!.classList.add('pinned-out-of-window')
    await vi.waitFor(() => expect(session.edit).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(revealIndex.mock.calls.filter(([index]) => index === 2)).toEqual([])
  })
})
