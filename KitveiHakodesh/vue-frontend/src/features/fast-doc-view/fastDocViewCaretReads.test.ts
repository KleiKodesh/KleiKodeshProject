// @vitest-environment jsdom
// What one caret move costs: the selection read once, and the page measured only for a block drawn more than once.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))
vi.mock('@/shortcuts/shortcutsStore', () => ({ useShortcutsStore: () => ({ which: () => null, textFor: () => '' }) }))

import { useFastDocViewEditor } from './useFastDocViewEditor'
import { useFastDocViewPagedEditing } from './useFastDocViewPagedEditing'

let scope: EffectScope | null = null
afterEach(() => { scope?.stop(); scope = null; document.body.innerHTML = ''; vi.restoreAllMocks() })
const told = () => new Promise((resolve) => setTimeout(resolve, 20))

/** Two pages; each block drawn on the pages named, its text shown on the last of them only. */
function pages(...blocks: number[][]): HTMLElement {
  const host = document.createElement('div')
  host.tabIndex = 0
  host.contentEditable = 'true'
  host.innerHTML = [0, 1].map((page) => `<div class="paged-page"><div class="paged-page-body">${blocks.map((on, block) => on.includes(page)
    ? `<div class="paged-block" data-block="${block}" data-hidden="${page !== on.at(-1)}" data-fast-doc-view-text-root><p>אבג</p></div>` : '').join('')}</div></div>`).join('')
  document.body.append(host)
  return host
}
const text = (host: HTMLElement, block: number, copy = 0) => host.querySelectorAll(`[data-block="${block}"] p`)[copy]!.firstChild!

describe('a caret move in the Pages view', () => {
  function opened(host: HTMLElement) {
    const measured = vi.fn(function (this: Range) {
      const isHidden = this.startContainer.parentElement!.closest<HTMLElement>('[data-hidden]')!.dataset.hidden === 'true'
      return [new DOMRect(isHidden ? 500 : 10, 10, 1, 10)]
    })
    Object.assign(Range.prototype, { getClientRects: measured })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100))
    scope = effectScope()
    scope.run(() => useFastDocViewPagedEditing({ host: ref(host), editor: () => null, pages: () => null, onBlocksChanged: () => () => {}, isFileBehind: () => false, blockHtml: () => undefined }))
    return measured
  }

  it('in a block on one page: nothing is measured', async () => {
    const host = pages([0], [0, 1])
    const measured = opened(host)
    getSelection()!.collapse(text(host, 0), 1)
    await told()
    expect(measured).not.toHaveBeenCalled()
  })

  it('in the hidden part of a block cut over two pages: goes to the copy that shows it', async () => {
    const host = pages([0], [0, 1])
    opened(host)
    // The page's own move of the caret is told by an event of its own: waited for, else the next test hears it. (On the window in
    // capture: it sees where the caret is before the page moves it.)
    const landed = new Promise<void>((resolve) => {
      window.addEventListener('selectionchange', function heard() {
        if (getSelection()!.anchorNode !== text(host, 1, 1)) return
        window.removeEventListener('selectionchange', heard, { capture: true })
        resolve()
      }, { capture: true })
    })
    getSelection()!.collapse(text(host, 1), 2)
    await landed
    expect(getSelection()!.anchorNode).toBe(text(host, 1, 1))
    expect(getSelection()!.anchorOffset).toBe(2)
  })
})

it('the editor reads the selection once for a caret move, a caret format waiting or not', async () => {
  const host = pages([0], [0])
  const session = {
    filePath: 'x.docx', edit: vi.fn(() => new Promise(() => {})), drawLocally: vi.fn(), paragraphText: vi.fn(async () => 'אבג'), knownText: () => 'אבג',
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(), noteText: vi.fn(), settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: () => {},
  }
  const fastDocument = {
    blockAt: () => ({ kind: 'paragraph', html: '<p></p>' }), isBlockFresh: () => true, blockCount: ref(2), drawLocally: vi.fn(), redrawFromFile: vi.fn(),
    refetchBlocks: vi.fn(), refetchRange: vi.fn(), onSpliced: () => () => {}, onWholeChange: () => () => {}, readBlocks: vi.fn(), origin: {}, summary: ref(null),
  }
  scope = effectScope()
  const editor = scope.run(() => useFastDocViewEditor({
    session: session as never, fastDocument: fastDocument as never, host: ref(host),
    blockElement: (index) => host.querySelector<HTMLElement>(`[data-block="${index}"]`), revealIndex: () => {}, scrollToIndex: () => {},
  }))!
  const reads = vi.spyOn(getSelection()!, 'getRangeAt')
  getSelection()!.collapse(text(host, 0), 1)
  await told()
  expect(reads).toHaveBeenCalledTimes(1)
  editor.applyRunFormat(editor.captureFormatTarget(), { bold: true })
  expect(editor.caretFormatHere()).not.toBeNull()
  await new Promise((resolve) => setTimeout(resolve, 200))      // the focus put back in the text
  reads.mockClear()
  getSelection()!.collapse(text(host, 1), 1)
  await told()
  expect(reads).toHaveBeenCalledTimes(1)
  expect(editor.caretBlock.value).toBe(1)
  getSelection()!.collapse(text(host, 0), 1)
  await told()
  expect(editor.caretFormatHere()).toBeNull()      // dropped by the move
})

describe('the texts the next key needs are read ahead', () => {
  /** Paragraphs of these texts, none known; the blocks read once the selection is `[block, offset]` (to `[endBlock, endOffset]`). */
  async function readsAt(texts: string[], [block, offset]: [number, number], end?: [number, number], kinds: Record<number, string> = {}) {
    const host = document.createElement('div')
    host.tabIndex = 0
    host.contentEditable = 'true'
    host.innerHTML = texts.map((one, index) => `<div class="paged-block" data-block="${index}" data-fast-doc-view-text-root><p>${one}</p></div>`).join('')
    document.body.append(host)
    const known = new Map<number, string>()
    const paragraphText = vi.fn(async (index: number) => { known.set(index, texts[index]!); return texts[index]! })
    const session = {
      filePath: 'x.docx', edit: vi.fn(() => new Promise(() => {})), drawLocally: vi.fn(), paragraphText, knownText: (index: number) => known.get(index),
      save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(), noteText: vi.fn(), settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: () => {},
    }
    const fastDocument = {
      blockAt: (index: number) => ({ kind: kinds[index] ?? 'paragraph', html: '<p></p>' }), isBlockFresh: () => true, blockCount: ref(texts.length), drawLocally: vi.fn(), redrawFromFile: vi.fn(),
      refetchBlocks: vi.fn(), refetchRange: vi.fn(), onSpliced: () => () => {}, onWholeChange: () => () => {}, readBlocks: vi.fn(), origin: {}, summary: ref(null),
    }
    scope = effectScope()
    scope.run(() => useFastDocViewEditor({
      session: session as never, fastDocument: fastDocument as never, host: ref(host),
      blockElement: (index) => host.querySelector<HTMLElement>(`[data-block="${index}"]`), revealIndex: () => {}, scrollToIndex: () => {},
    }))
    if (end) getSelection()!.setBaseAndExtent(text(host, block), offset, text(host, end[0]), end[1])
    else getSelection()!.collapse(text(host, block), offset)
    await told()
    return [...new Set(paragraphText.mock.calls.map(([index]) => index))].sort()
  }
  const TEXTS = ['אבג', 'דהו', 'זחט', 'יכל']
  it('in the middle of a paragraph: its own', async () => expect(await readsAt(TEXTS, [1, 1])).toEqual([1]))
  it('at its start: the one Backspace joins it with too', async () => expect(await readsAt(TEXTS, [1, 0])).toEqual([0, 1]))
  it('at its end: the one Delete joins it with too', async () => expect(await readsAt(TEXTS, [1, 3])).toEqual([1, 2]))
  it('over markup between them', async () => {
    expect(await readsAt(TEXTS, [2, 0], undefined, { 1: 'other' })).toEqual([0, 2])
    expect(await readsAt(TEXTS, [0, 3], undefined, { 1: 'other' })).toEqual([0, 2])
  })
  it('a table beside it is not read', async () => expect(await readsAt(TEXTS, [1, 0], undefined, { 0: 'table' })).toEqual([1]))
  it('at the document\'s edges', async () => {
    expect(await readsAt(TEXTS, [0, 0])).toEqual([0])
    expect(await readsAt(TEXTS, [3, 3])).toEqual([3])
  })
  it('a selection over paragraphs: its two ends, not what is between', async () => expect(await readsAt(TEXTS, [0, 1], [3, 1])).toEqual([0, 3]))
})
