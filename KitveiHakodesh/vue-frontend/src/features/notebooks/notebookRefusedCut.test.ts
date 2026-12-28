// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, watch } from 'vue'

/** The service: the paragraphs' texts, edited as it does. */
const service = vi.hoisted(() => ({
  texts: [] as string[], version: 0,
  counted() { return { documentId: 'one', blockCount: this.texts.length, knownBlockCount: this.texts.length, isIndexComplete: true, isRightToLeft: true, stylesheet: '', headingCount: 0, footnoteCount: 0, endnoteCount: 0, version: this.version } },
}))
type Action = { action: string; block: number; offset: number; length: number; text: string; endBlock: number; endOffset: number; lines: string[] }
vi.mock('@/webview-host/fastDocViewApi', async (original) => ({
  ...await original<object>(),
  fastDocViewApi: {
    open: async () => service.counted(), close: async () => {}, headings: async () => [],
    scan: async () => ({ knownBlockCount: service.texts.length, isIndexComplete: true, footnoteCount: 0, endnoteCount: 0 }),
    weights: async () => new Int32Array(service.texts.length),
    blocks: async (_id: string, first: number, count: number) => ({ version: service.version, blockCount: service.texts.length,
      blocks: service.texts.slice(first, first + count).map((text, i) => ({ index: first + i, kind: 'paragraph', html: `<p>${text}</p>`, notes: [] })) }),
  },
}))
vi.mock('@/webview-host/notebooksApi', async (original) => ({
  ...await original<object>(),
  fastDocViewParagraphText: async (_id: string, block: number) => service.texts[block],
  fastDocViewParagraphLooks: async () => null, fastDocViewQuickStyles: async () => null, fastDocViewEditHistory: async () => ({ undo: [], redo: [] }),
  fastDocViewSelectionText: async () => 'copied', fastDocViewSelectionHtml: async () => '',
  fastDocViewEdit: async (_id: string, action: Action) => {
    const { texts } = service, was = texts[action.block]!, { block, offset } = action
    const isEdit = !['start', 'flush'].includes(action.action)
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
import { useFastDocViewEditor } from '@/features/fast-doc-view/useFastDocViewEditor'
import type { FastDocViewEditingSession } from '@/features/fast-doc-view/fastDocViewEditing'
import { useNotebookDocument } from './useNotebookDocument'

// jsdom has no layout and no Range.getClientRects (the editor asks where the caret is drawn): nothing drawn
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

let scope = effectScope()
const TEXTS = ['zero', 'one here', 'middle', 'three', 'four', 'five', 'six']
beforeEach(() => { scope = effectScope(); service.texts = [...TEXTS]; service.version = 0; showToast.mockClear() })
afterEach(() => { scope.stop(); document.body.innerHTML = '' })
const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

/** The notebook in an editor, with rows drawn from its document as the page draws them: written only where their HTML is another. */
async function opened(name: string) {
  const notebook = scope.run(() => useNotebookDocument())!, filePath = `C:/${name}.docx`
  await notebook.load({ folder: '', categoryPath: [], title: name, filePath })
  const session = {
    ...notebook, selectionHtml: undefined, filePath, isLocked: () => false, recoverCopy: notebook.recover, attachEditor: notebook.attachDrawer,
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
      if (drawn[index] !== html) row.firstElementChild!.innerHTML = drawn[index] = html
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
  const textAt = (index: number) => host.children[index]!.querySelector('p')!.firstChild ?? host.children[index]!.querySelector('p')!
  const select = (from: number, offset: number, to = from, end = offset) => {
    host.focus()
    getSelection()!.setBaseAndExtent(textAt(from), offset, textAt(to), end)
    document.dispatchEvent(new Event('selectionchange'))
  }
  /** A key's input: what the editor leaves to the browser is done here as the browser does it. */
  const press = (inputType: string, data: string | null = null) => {
    const selection = getSelection()!, { anchorNode, anchorOffset } = selection
    const event = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'getTargetRanges', { value: () => [] })
    host.dispatchEvent(event)
    if (event.defaultPrevented || inputType !== 'insertText') return
    if (anchorNode instanceof Text) { anchorNode.insertData(anchorOffset, data!); selection.collapse(anchorNode, anchorOffset + data!.length) }
    else { const text = new Text(data!); anchorNode!.insertBefore(text, anchorNode!.childNodes[anchorOffset] ?? null); selection.collapse(text, data!.length) }
    host.dispatchEvent(new InputEvent('input', { inputType, data, bubbles: true }))
  }
  for (let block = 0; block < TEXTS.length; block++) await notebook.paragraphText(block)
  const settled = async () => { await wait(150); await editor.flush(); await notebook.settled(); await wait(50); draw(); await nextTick() }
  const shown = () => [...host.children].map((row) => row.textContent)
  return { notebook, view, editor, select, press, settled, shown }
}

/** The clipboard, whose answer is given by the test: `end(refused)`. */
function heldClipboard() {
  let end!: (isRefused: boolean) => void
  const answer = new Promise<void>((go, refuse) => { end = (isRefused) => isRefused ? refuse(new Error('no clipboard')) : go() })
  const writeText = vi.fn(() => answer)
  Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } })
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
