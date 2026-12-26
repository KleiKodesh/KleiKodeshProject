// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))

import { useFastDocViewEditor } from './useFastDocViewEditor'

// jsdom has no layout and no Range.getClientRects (the editor asks where the caret is drawn): nothing drawn
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

let stop = () => {}
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { stop(); vi.useRealTimers(); vi.restoreAllMocks() })

/** A notebook just made whose start block never comes: its keys wait, and no caret lands for them. */
function setUp() {
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0
  host.innerHTML = '<div data-index="0"><p data-fast-doc-view-text-root>abcd</p></div>'
  document.body.append(host)
  const session = {
    filePath: 'x.docx', edit: vi.fn(() => new Promise(() => {})), drawLocally: vi.fn(), startCaret: { block: 1, offset: 0 },
    paragraphText: vi.fn(async () => 'abcd'), knownText: () => 'abcd',
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: () => {},
  }
  const fastDocument = {
    blockAt: (block: number) => block === 0 ? { kind: 'paragraph', html: '<p>abcd</p>' } : undefined, isBlockFresh: () => true, blockCount: ref(2),
    drawLocally: vi.fn(), redrawFromFile: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(),
    onSpliced: () => () => {}, onWholeChange: () => () => {}, readBlocks: vi.fn(), origin: {}, summary: ref(null),
  }
  const scope = effectScope()
  const editor = scope.run(() => useFastDocViewEditor({ session: session as never, fastDocument: fastDocument as never, host: ref(host), revealIndex: () => {}, scrollToIndex: () => {} }))!
  stop = () => { scope.stop(); host.remove() }
  host.focus()
  const text = host.querySelector('p')!.firstChild!
  const select = (start: number, end: number) => getSelection()!.setBaseAndExtent(text, start, text, end)
  const type = (data: string) => host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data, bubbles: true, cancelable: true }))
  return { editor, session, select, type }
}

for (const [what, start, end] of [['a selection', 1, 3], ['a caret', 2, 2]] as const)
  it(`a format over ${what}, queued behind a key whose caret never lands, is dropped with it: the ribbon no longer shows it`, async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const t = setUp()
    t.select(start, end)
    t.type('x')
    t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
    expect(t.editor.pendingFormatHere()).toMatchObject({ format: { bold: true } })
    await nextTick()
    getSelection()!.removeAllRanges()
    ;(document.activeElement as HTMLElement | null)?.blur()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(warned.mock.calls.flat().some((told) => String(told).includes('the caret did not land'))).toBe(true)
    expect(t.session.edit).not.toHaveBeenCalled()
    t.select(start, end)
    expect(t.editor.pendingFormatHere()).toBeNull()
  })

it('keys taken at close: the format queued with them is not shown any more either', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const t = setUp()
  t.select(1, 3)
  t.type('x')
  t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
  t.editor.flush().catch(() => {})
  expect(t.editor.pendingFormatHere()).toBeNull()
})
