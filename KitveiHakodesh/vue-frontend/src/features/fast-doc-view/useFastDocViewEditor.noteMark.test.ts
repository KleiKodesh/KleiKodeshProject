// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { effectScope, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))

import { useFastDocViewEditor } from './useFastDocViewEditor'

const TEXT = 'אבגד'
const MARK = '<span><sup class="note-reference" data-note-kind="footnote" contenteditable="false">1</sup></span>'
const soon = () => new Promise((resolve) => setTimeout(resolve, 30))

/** A paragraph with a note's mark in the middle of its text, and the final section break after it. */
function editorOf() {
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.innerHTML = `<div class="paged-block" data-block="0" data-fast-doc-view-text-root><p><span>אב</span>${MARK}<span>גד</span></p></div>`
    + '<div class="paged-block" data-block="1" data-fast-doc-view-text-root><div class="section-break"></div></div>'
  const parent = document.createElement('div')
  parent.append(host)
  document.body.append(parent)
  const session = {
    filePath: 'x.docx', edit: vi.fn(() => new Promise(() => {})), drawLocally: vi.fn(),
    paragraphText: vi.fn(async () => TEXT), knownText: (block: number) => block === 0 ? TEXT : undefined,
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: () => {},
  }
  const fastDocument = {
    blockAt: (block: number) => ({ kind: block === 0 ? 'paragraph' : 'other', html: '' }), isBlockFresh: () => true, blockCount: ref(2),
    drawLocally: vi.fn(), redrawFromFile: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(),
    onSpliced: () => () => {}, onWholeChange: () => () => {}, readBlocks: vi.fn(), origin: {}, summary: ref(null),
  }
  const scope = effectScope()
  const editor = scope.run(() => useFastDocViewEditor({
    session: session as never, fastDocument: fastDocument as never, host: ref(host),
    blockElement: (index) => host.querySelector<HTMLElement>(`[data-block="${index}"]`), revealIndex: () => {}, scrollToIndex: () => {},
  }))!
  onTestFinished(() => { scope.stop(); parent.remove() })
  const [before, after] = [...host.querySelectorAll('p > span:not(:has(sup))')].map((span) => span.firstChild as Text) as [Text, Text]
  const edits = () => (session.edit.mock.calls as unknown[][]).map((call) => call.find((one) => !!one && typeof one === 'object' && 'action' in one))
  const press = (key: string) => host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  /** Backspace, with the range Chromium gives it: the letter before the caret. */
  const backspace = () => {
    const { anchorNode, anchorOffset } = getSelection()!
    const event = new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true })
    Object.defineProperty(event, 'getTargetRanges', { value: () => [{ startContainer: anchorNode, startOffset: anchorOffset - 1, endContainer: anchorNode, endOffset: anchorOffset, collapsed: false }] })
    host.dispatchEvent(event)
    return event
  }
  return { host, editor, before, after, edits, press, backspace }
}

describe('the caret at a note\'s mark', () => {
  it('come to from behind the mark: Backspace takes the note', async () => {
    const { before, after, edits, press, backspace } = editorOf()
    await soon()
    getSelection()!.collapse(after, 1)
    await soon()
    press('ArrowRight')
    getSelection()!.collapse(after, 0)
    await soon()
    expect(getSelection()!.anchorNode === before.parentNode!.parentNode && getSelection()!.anchorOffset === 1).toBe(true)      // before the mark
    expect(backspace().defaultPrevented).toBe(true)
    await soon()
    expect(edits()).toEqual([expect.objectContaining({ action: 'deleteNote', block: 0, ordinal: 0 })])
  })

  it('come to from the text before it, or gone on from behind it: Backspace takes the letter', async () => {
    const { before, after, edits, press, backspace } = editorOf()
    await soon()
    press('ArrowRight')
    getSelection()!.collapse(after, 0)
    await soon()
    press('ArrowRight')
    getSelection()!.collapse(before, 1)
    await soon()
    press('ArrowLeft')
    getSelection()!.collapse(before, 2)
    await soon()
    backspace()
    await soon()
    expect(edits().some((edit) => (edit as { action: string }).action === 'deleteNote')).toBe(false)
  })

  it('an arrow into the final section mark, and Ctrl+Alt+F before the caret is brought back: the note goes to the text\'s end', async () => {
    const { host, editor, edits } = editorOf()
    await soon()
    getSelection()!.collapse(host.querySelector('.section-break')!, 0)
    editor.insertNote(() => {})
    await soon()
    expect(edits()).toEqual([expect.objectContaining({ action: 'insertNote', block: 0, offset: 4 })])
  })
})
