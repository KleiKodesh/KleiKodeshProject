// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))

import { useFastDocViewEditor } from './useFastDocViewEditor'

const TEXTS = ['אב', '']
/** Two paragraphs, the second empty, drawn as `html`; Backspace at the last copy's start with the range the browser gives it. */
async function backspace(html: string, start: (host: HTMLElement) => [Node, number], blockElement: (host: HTMLElement) => HTMLElement,
                         caretIn?: (host: HTMLElement) => { caret: [Node, number]; end: [Node, number] }) {
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.innerHTML = html
  document.body.append(host)
  const session = {
    filePath: 'x.docx', edit: vi.fn(() => new Promise(() => {})), drawLocally: vi.fn(),
    paragraphText: vi.fn(async (block: number) => TEXTS[block]!), knownText: (block: number) => TEXTS[block]!,
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: () => {},
  }
  const fastDocument = {
    blockAt: () => ({ kind: 'paragraph', html: '<p></p>' }), isBlockFresh: () => true, blockCount: ref(2),
    drawLocally: vi.fn(), redrawFromFile: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(),
    onSpliced: () => () => {}, onWholeChange: () => () => {}, readBlocks: vi.fn(), origin: {}, summary: ref(null),
  }
  const scope = effectScope()
  scope.run(() => useFastDocViewEditor({
    session: session as never, fastDocument: fastDocument as never, host: ref(host),
    blockElement: (index) => index === 1 ? blockElement(host) : host.querySelector<HTMLElement>('[data-block="0"]'),
    revealIndex: () => {}, scrollToIndex: () => {},
  }))
  await Promise.resolve()
  const caret = blockElement(host).querySelector('p')!
  getSelection()!.collapse(caret, caret.childNodes.length)
  const placed = caretIn?.(host)
  if (placed) getSelection()!.collapse(...placed.caret)
  const [startContainer, startOffset] = start(host)
  const event = new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true })
  const range = { startContainer, startOffset, endContainer: placed?.end[0] ?? caret, endOffset: placed?.end[1] ?? getSelection()!.anchorOffset, collapsed: false }
  Object.defineProperty(event, 'getTargetRanges', { value: () => [range] })
  host.dispatchEvent(event)
  await new Promise((resolve) => setTimeout(resolve, 100))
  const edits = (session.edit.mock.calls as unknown[][]).map((call) => call.find((one) => !!one && typeof one === 'object' && 'action' in one))
  scope.stop()
  host.remove()
  return { edits, isPrevented: event.defaultPrevented }
}
const block = (index: number, html: string) => `<div class="paged-block" data-block="${index}" data-fast-doc-view-text-root><p>${html}</p></div>`
const last = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[data-block="1"]')].at(-1)!

describe('a delete whose range holds no text', () => {
  // the range of notebook-live 51274325043 in the continuous and the Pages view: from the text node the editor's caret is in to
  // the end of the empty run's span (51269776521, 51211907796 and 51218057863 lost the key, four times in a row)
  it('Backspace in an empty paragraph, its range over the empty nodes of its run: joined with the paragraph before', async () => {
    const run = (host: HTMLElement) => {
      const span = last(host).querySelector('span')!
      if (!span.firstChild) span.append(document.createTextNode(''), document.createTextNode(''))
      return span
    }
    const result = await backspace(`<div>${block(0, 'אב')}${block(1, '<span></span>')}</div>`, (host) => [run(host).firstChild!, 0], last,
      (host) => ({ caret: [run(host).firstChild!, 0], end: [run(host), 2] }))
    expect(result.isPrevented).toBe(true)
    expect(result.edits).toEqual([expect.objectContaining({ action: 'join', block: 0 })])
  })

  // Chromium gives this range when the page before holds a clipped copy of the empty paragraph
  it('Backspace in an empty paragraph, its range from the copy a page before holds: joined with the paragraph before', async () => {
    const result = await backspace(`<div>${block(0, 'אב')}${block(1, '')}</div><div>${block(1, '')}</div>`,
      (host) => [host.querySelector('[data-block="1"] p')!, 0], last)
    expect(result.isPrevented).toBe(true)
    expect(result.edits).toEqual([expect.objectContaining({ action: 'join', block: 0 })])
  })

  it('a picture alone before the caret: still nothing of the text deleted', async () => {
    const result = await backspace(`<div>${block(0, 'אב')}${block(1, '<img contenteditable="false">')}</div>`,
      (host) => [last(host).querySelector('p')!, 0], last)
    expect(result.isPrevented).toBe(true)
    expect(result.edits).toEqual([])
  })
})
