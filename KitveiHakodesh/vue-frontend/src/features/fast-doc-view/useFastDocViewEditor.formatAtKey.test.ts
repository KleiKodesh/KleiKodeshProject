// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, shallowReactive } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))

import { useFastDocViewEditor } from './useFastDocViewEditor'

// jsdom has no layout and no Range.getClientRects (the editor asks where the caret is drawn): nothing drawn
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

let stop = () => {}
afterEach(() => { stop(); vi.restoreAllMocks() })

/** Paragraphs drawn from `html`, as the scroller's rows are; the service answers when `answer` / `refuse` is called. */
function setUp(html: string[], shown: readonly [number, number] | null = [0, html.length]) {
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0
  document.body.append(host)
  const blocks = shallowReactive(new Map(html.map((one, index) => [index, { index, kind: 'paragraph', html: one }])))
  const rows = html.map((_, index) => {
    const row = document.createElement('div')
    row.dataset.index = String(index)
    row.innerHTML = `<div data-fast-doc-view-text-root></div>`
    host.append(row)
    return row.firstElementChild as HTMLElement
  })
  const draw = () => rows.forEach((root, index) => { if (root.innerHTML !== blocks.get(index)!.html) root.innerHTML = blocks.get(index)!.html })
  draw()
  let answer!: (changed?: boolean) => void, refuse!: (error: unknown) => void
  const session = {
    filePath: 'x.docx', drawLocally: vi.fn(), paragraphText: vi.fn(async (block: number) => rows[block]!.textContent), knownText: () => undefined,
    edit: vi.fn((..._: unknown[]) => new Promise((resolve, reject) => { answer = (changed = true) => resolve({ caretBlock: changed ? 0 : -1, unformattedRuns: 0, skippedTables: 0, canUndo: true, canRedo: false }); refuse = reject })),
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(), noteText: vi.fn(), settled: vi.fn(async () => {}), recoverCopy: vi.fn(), attachEditor: () => {},
  }
  const refetchBlocks = vi.fn((indexes: number[]) => { for (const index of indexes) blocks.set(index, { index, kind: 'paragraph', html: html[index]! }); draw() })
  const fastDocument = {
    blockAt: (block: number) => blocks.get(block), isBlockFresh: () => true, blockCount: ref(html.length), shownRange: () => shown,
    drawFormatLocally: vi.fn((drawn: [number, string][]) => { for (const [index, one] of drawn) blocks.set(index, { index, kind: 'paragraph', html: one }); draw() }),
    drawLocally: vi.fn(), redrawFromFile: vi.fn(), refetchBlocks, refetchRange: vi.fn(),
    onSpliced: () => () => {}, onWholeChange: () => () => {}, readBlocks: vi.fn(), origin: {}, summary: ref(null),
  }
  const scope = effectScope()
  const editor = scope.run(() => useFastDocViewEditor({ session: session as never, fastDocument: fastDocument as never, host: ref(host), revealIndex: () => {}, scrollToIndex: () => {} }))!
  stop = () => { scope.stop(); host.remove() }
  host.focus()
  const select = (first: number, start: number, last: number, end: number) => getSelection()!.setBaseAndExtent(rows[first]!.firstChild!.firstChild!, start, rows[last]!.firstChild!.firstChild!, end)
  const bold = () => editor.applyRunFormat(editor.captureFormatTarget(), { bold: true })
  const paragraph = (...format: Parameters<typeof editor.applyParagraphFormat> extends [unknown, ...infer F] ? F : never) => editor.applyParagraphFormat(editor.captureFormatTarget(), ...format)
  const shows = () => rows.map((root) => root.innerHTML)
  const sent = () => vi.waitFor(() => expect(session.edit).toHaveBeenCalled())
  return { select, bold, paragraph, shows, sent, session, fastDocument, refetchBlocks, answer: (changed?: boolean) => answer(changed), refuse: (error: unknown) => refuse(error) }
}
const BOLD = (text: string) => `<span style="font-weight:bold;">${text}</span>`

it('a format over three paragraphs is drawn at the key, the selection kept; the answer writes nothing', async () => {
  const t = setUp(['<p>abcd</p>', '<p></p>', '<p>efgh</p>'])
  t.select(0, 2, 2, 1)
  t.bold()
  expect(t.shows()).toEqual([`<p>ab${BOLD('cd')}</p>`, '<p></p>', `<p>${BOLD('e')}fgh</p>`])
  await nextTick()
  expect(getSelection()!.toString()).toBe('cde')
  await t.sent()
  t.answer()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(t.fastDocument.drawFormatLocally).toHaveBeenCalledTimes(1)
  expect(t.refetchBlocks).not.toHaveBeenCalled()
  expect(getSelection()!.toString()).toBe('cde')
})

for (const [what, end] of [['refused', (t: ReturnType<typeof setUp>) => t.refuse(new Error('refused'))], ['answered as changing nothing', (t: ReturnType<typeof setUp>) => t.answer(false)]] as const)
  it(`a format ${what} is taken back from the page, and the selection is over its letters again`, async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = setUp(['<p>abcd</p>'])
    t.select(0, 1, 0, 3)
    t.bold()
    expect(t.shows()).toEqual([`<p>a${BOLD('bc')}d</p>`])
    await t.sent()
    end(t)
    await vi.waitFor(() => expect(t.shows()).toEqual(['<p>abcd</p>']))
    await vi.waitFor(() => expect(getSelection()!.toString()).toBe('bc'))
  })

it('left to the answer: a paragraph the page cannot draw among them, letters that have the format, an end not shown, the Pages view', async () => {
  for (const [html, shown] of [
    [['<p>abcd</p>', '<p>ef<span class="of-another-kind">gh</span></p>'], [0, 2]],
    [[`<p>${BOLD('abcd')}</p>`, `<p>${BOLD('efgh')}</p>`], [0, 2]],
    [['<p>abcd</p>', '<p>efgh</p>'], [0, 1]],
    [['<p>abcd</p>', '<p>efgh</p>'], null],
  ] as const) {
    const t = setUp([...html], shown)
    getSelection()!.setBaseAndExtent(document.querySelector('[data-index="0"] p')!, 0, document.querySelector('[data-index="1"] p')!, 1)
    t.bold()
    expect(t.fastDocument.drawFormatLocally).not.toHaveBeenCalled()
    await t.sent()
    stop()
  }
})

it('an alignment and an indent at a caret are drawn at the key: the first by the paragraph\'s direction, the second by its neighbours', async () => {
  const t = setUp(['<p style="margin-inline-start:20pt;" data-tabs="36 20 0 0">abcd</p>', '<p dir="rtl">efgh</p>'])
  t.select(1, 2, 1, 2)
  t.paragraph(async () => ({ alignment: 'right' }), (isRightToLeft) => ({ alignment: isRightToLeft ? 'right' : 'left' }))
  expect(t.shows()[1]).toBe('<p dir="rtl" style="text-align:left;">efgh</p>')
  await nextTick()
  expect([getSelection()!.anchorNode!.textContent, getSelection()!.anchorOffset, getSelection()!.isCollapsed]).toEqual(['efgh', 2, true])
  stop()
  const other = setUp(['<p style="margin-inline-start:20pt;" data-tabs="36 20 0 0">abcd</p>', '<p dir="rtl">efgh</p>'])
  other.select(1, 0, 1, 0)
  other.paragraph({ indentSteps: 1 })
  expect(other.shows()[1]).toBe('<p dir="rtl" style="margin-inline-start:20pt;" data-tabs="36 20 0 0">efgh</p>')
})

it('a paragraph format read in its turn, with nothing told of what it will be, is left to the answer', async () => {
  const t = setUp(['<p>abcd</p>'])
  t.select(0, 1, 0, 1)
  t.paragraph(async () => ({ alignment: 'center' }))
  expect(t.fastDocument.drawFormatLocally).not.toHaveBeenCalled()
  await t.sent()
})
