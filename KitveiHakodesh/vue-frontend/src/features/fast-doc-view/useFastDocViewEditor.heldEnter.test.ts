// @vitest-environment jsdom
// A held Enter in the Pages view: each one is drawn by the page, one that waited for the layout before it too.
import { afterEach, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))

import { useFastDocViewEditor } from './useFastDocViewEditor'

// jsdom has no layout and no Range.getClientRects (the editor asks where the caret is drawn): nothing drawn
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

let stop = () => {}
afterEach(() => { stop(); vi.restoreAllMocks() })

const ticks = async () => { for (let i = 0; i < 50; i++) await Promise.resolve() }

/** Two paragraphs, the caret in the first; the pages draw an edit when `layOut` is called, and frames come when `frame` is. */
function opened() {
  const blocks = ['<p>\u05d0\u05d1</p>', '<p>\u05d2</p>']
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0      // (jsdom gives the focus to no contenteditable without it)
  const draw = () => { host.innerHTML = blocks.map((html, index) => `<div data-index="${index}"><div data-fast-doc-view-text-root>${html}</div></div>`).join('') }
  draw()
  document.body.append(host)
  const frames: FrameRequestCallback[] = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback))
  const textOf = (block: number) => blocks[block]!.replace(/<[^>]*>/g, '')
  const session = {
    filePath: 'x.docx', edit: vi.fn((_action: { action: string }) => new Promise(() => {})), drawLocally: vi.fn(),
    paragraphText: vi.fn(async (block: number) => textOf(block)), knownText: textOf, paragraphLooks: vi.fn(async () => ({ listKind: null })),
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(), noteText: vi.fn(), settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: () => {},
  }
  const blockCount = ref(blocks.length)
  let layout: { drawn: Promise<void>; end: () => void } | null = null
  const fastDocument = {
    blockAt: (block: number) => ({ kind: 'paragraph', html: blocks[block] }), isBlockFresh: () => true, blockCount,
    drawLocally: (first: number, oldLast: number, drawn: { html: string }[]) => {
      blocks.splice(first, oldLast - first + 1, ...drawn.map(({ html }) => html))
      blockCount.value = blocks.length
      let end = () => {}
      layout = { drawn: new Promise<void>((resolve) => { end = resolve }), end: () => end() }
    },
    redrawFromFile: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(),
    onSpliced: () => () => {}, onWholeChange: () => () => {}, readBlocks: vi.fn(async (block: number) => [{ kind: 'paragraph', html: blocks[block] }]), origin: {}, summary: ref(null),
  }
  const scope = effectScope()
  stop = () => { scope.stop(); host.remove() }
  const editor = scope.run(() => useFastDocViewEditor({
    session: session as never, fastDocument: fastDocument as never, host: ref(host), revealIndex: () => {}, scrollToIndex: () => {},
    blockElement: (index) => layout ? null : host.querySelector<HTMLElement>(`[data-index="${index}"] [data-fast-doc-view-text-root]`),
    renumbered: () => layout?.drawn ?? null,
  }))!
  host.focus()
  getSelection()!.collapse(host.querySelector('p')!.firstChild!, 1)
  return {
    actions: () => session.edit.mock.calls.map(([action]) => action),
    enter: () => {
      const event = new InputEvent('beforeinput', { inputType: 'insertParagraph', bubbles: true, cancelable: true })
      Object.defineProperty(event, 'getTargetRanges', { value: () => [] })
      host.dispatchEvent(event)
    },
    layOut: () => { const ended = layout!; layout = null; draw(); ended.end() },
    frame: () => { for (const callback of frames.splice(0)) callback(0) },
    /** The page drawn again: its caret goes with it, and the view asks for it back (useFastDocViewPagedEditing pageFilled). */
    drawAgain: () => { draw(); editor.keepCaret() },
    caretRow: () => (getSelection()!.anchorNode as Node).parentElement?.closest<HTMLElement>('[data-index]')?.dataset.index,
  }
}

it('the caret is in the new paragraph as the layout ends, without a frame', async () => {
  const { enter, layOut, caretRow, actions } = opened()
  enter()
  expect(actions()).toMatchObject([{ action: 'split', block: 0, offset: 1 }])
  await ticks()
  layOut()
  await ticks()
  expect(caretRow()).toBe('1')
})

it('an Enter pressed before that is drawn by the page too, after the one before it', async () => {
  const { enter, layOut, frame, caretRow, actions } = opened()
  enter()
  enter()
  await ticks()
  expect(actions()).toHaveLength(1)
  layOut()
  await ticks()
  frame()
  await ticks()
  expect(actions()).toMatchObject([{ action: 'split', block: 0, offset: 1 }, { action: 'split', block: 1, offset: 0 }])
  layOut()
  await ticks()
  expect(caretRow()).toBe('2')
})

it('the page drawn again just after the caret went in, before the browser told of it: the caret stays in the new paragraph', async () => {
  const { enter, layOut, drawAgain, caretRow } = opened()
  document.dispatchEvent(new Event('selectionchange'))
  enter()
  document.dispatchEvent(new Event('selectionchange'))      // told late, of the caret before the Enter
  await ticks()
  layOut()
  await ticks()
  expect(caretRow()).toBe('1')
  drawAgain()
  expect(caretRow()).toBe('1')
})
