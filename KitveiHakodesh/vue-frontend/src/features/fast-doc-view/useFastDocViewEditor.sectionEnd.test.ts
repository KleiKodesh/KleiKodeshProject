// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))

import { useFastDocViewEditor } from './useFastDocViewEditor'

const END = '<p></p><hr class="section-break">'
let stop = () => {}
afterEach(() => stop())

/** Three paragraphs, the second as `html`, a list item or not by the file; the edits `key` sends with the caret where `caret` says. */
async function press(key: 'Enter' | 'Backspace', caret: (root: HTMLElement) => [Node, number], { listed = true, html = END, text = '' } = {}) {
  const blocks = ['<p>אב</p>', html, '<p>גד</p>'], texts = ['אב', text, 'גד']
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.innerHTML = blocks.map((block, index) => `<div data-index="${index}"><div data-fast-doc-view-text-root>${block}</div></div>`).join('')
  document.body.append(host)
  const session = {
    filePath: 'x.docx', edit: vi.fn(() => new Promise(() => {})), drawLocally: vi.fn(),
    paragraphText: vi.fn(async (block: number) => texts[block]!), knownText: (block: number) => texts[block]!,
    paragraphLooks: vi.fn(async (block: number) => ({ listKind: listed && block < 2 ? 'number' : null })),
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: () => {},
  }
  const fastDocument = {
    blockAt: (block: number) => ({ kind: 'paragraph', html: blocks[block] }), isBlockFresh: () => true, blockCount: ref(blocks.length),
    drawLocally: vi.fn(), redrawFromFile: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(),
    onSpliced: () => () => {}, onWholeChange: () => () => {}, readBlocks: vi.fn(async (block: number) => [{ kind: 'paragraph', html: blocks[block] }]), origin: {}, summary: ref(null),
  }
  const scope = effectScope()
  stop = () => { scope.stop(); host.remove() }
  scope.run(() => useFastDocViewEditor({ session: session as never, fastDocument: fastDocument as never, host: ref(host), revealIndex: () => {}, scrollToIndex: () => {} }))
  await Promise.resolve()
  const root = host.querySelectorAll<HTMLElement>('[data-fast-doc-view-text-root]')[1]!
  host.focus()
  getSelection()!.collapse(...caret(root))
  host.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }))
  const { anchorNode, anchorOffset } = getSelection()!
  const event = new InputEvent('beforeinput', { inputType: key === 'Enter' ? 'insertParagraph' : 'deleteContentBackward', bubbles: true, cancelable: true })
  Object.defineProperty(event, 'getTargetRanges', { value: () => [{ startContainer: anchorNode, startOffset: anchorOffset, endContainer: anchorNode, endOffset: anchorOffset, collapsed: true }] })
  host.dispatchEvent(event)
  await new Promise((resolve) => setTimeout(resolve, 50))
  const edits = (session.edit.mock.calls as unknown[][]).map((call) => call.find((one) => !!one && typeof one === 'object' && 'action' in one))
  return { edits, isPrevented: event.defaultPrevented, isDrawnHere: session.drawLocally.mock.calls.length > 0, caretIn: root.querySelector('p')!.contains(anchorNode) }
}
const inParagraph = (root: HTMLElement): [Node, number] => [root.querySelector('p')!, 0]
const besideIt = (root: HTMLElement): [Node, number] => [root, 1]

const LEFT_THE_LIST = [expect.objectContaining({ action: 'paragraph', block: 1, endBlock: 1, list: 'none' })]

// Word gives an empty list paragraph that ends a section no number, so no label is drawn; the file still has it in the list
describe('an empty list item that ends a section, drawn without a label', () => {
  for (const [where, caret] of [['in it', inParagraph], ["beside it, on the break's line", besideIt]] as const)
    it(`Enter with the caret ${where}: it leaves the list, nothing is split`, async () => {
      const result = await press('Enter', caret)
      expect(result.caretIn).toBe(true)
      expect(result.isPrevented).toBe(true)
      expect(result.edits).toEqual(LEFT_THE_LIST)
      expect(result.isDrawnHere).toBe(false)
    })

  it('Backspace: it leaves the list, not joined to the paragraph before', async () => {
    const result = await press('Backspace', inParagraph)
    expect(result.isPrevented).toBe(true)
    expect(result.edits).toEqual(LEFT_THE_LIST)
  })
})

describe('an empty paragraph that ends a section, in no list', () => {
  for (const [where, caret] of [['in it', inParagraph], ["beside it, on the break's line", besideIt]] as const)
    it(`Enter with the caret ${where}: a new paragraph, no line break`, async () => {
      const result = await press('Enter', caret, { listed: false })
      expect(result.caretIn).toBe(true)
      expect(result.isPrevented).toBe(true)
      expect(result.edits).toHaveLength(1)
      expect(result.edits[0]).not.toMatchObject({ action: 'paragraph' })
      expect(result.edits[0]).toMatchObject({ block: 1, offset: 0 })
    })

  it('Backspace: joined to the paragraph before', async () => {
    expect((await press('Backspace', inParagraph, { listed: false })).edits).toEqual([expect.objectContaining({ action: 'join', block: 0 })])
  })
})

it('Enter in a list item with text that ends a section: a new item, still in the list', async () => {
  const result = await press('Enter', (root) => [root.querySelector('p')!.lastChild!, 0], { html: '<p><span class="list-marker" contenteditable="false">2.</span>הו</p><hr class="section-break">', text: 'הו' })
  expect(result.edits).toHaveLength(1)
  expect(result.edits[0]).not.toMatchObject({ action: 'paragraph' })
})
