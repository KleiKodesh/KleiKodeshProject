// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

const showToast = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useToast', () => ({ showToast }))

import { useFastDocViewEditor } from './useFastDocViewEditor'

/*
 * A paragraph with a link that holds a field's code (a table of contents' entry): the drawing shows the link's text, the
 * file's text does not count it. A selection's places are read from the drawing, and its row may be gone when it is used.
 */
const LINKED = '<p>see <a href="#x">Title <span data-field="PAGEREF" contenteditable="false">#</span></a> now, more text</p>'
const LINKED_IN_FILE = 'see  now, more text'

type Texts = (string | undefined)[]
let stop: (() => void) | null = null
afterEach(() => { stop?.(); stop = null; showToast.mockClear() })

/** The editor over drawn paragraphs (`html`, as the service draws them) whose text in the file is `texts`. */
function setUp(html: string[], texts: Texts, kind = 'paragraph') {
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.tabIndex = 0
  host.innerHTML = html.map((one, index) => `<div data-index="${index}"><div data-fast-doc-view-text-root>${one}</div></div>`).join('')
  document.body.append(host)
  const written: string[] = []
  const clipboard = { writeText: vi.fn(async (text: string) => { written.push(text) }), write: vi.fn() }
  Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: clipboard })
  const edits: Record<string, unknown>[] = []
  let refuses = false
  const session = {
    filePath: 'x.docx',
    edit: vi.fn(async (action: Record<string, unknown>) => {
      if (refuses && action.action !== 'undo') throw new Error('refused')
      edits.push(action)
      return { blockCount: html.length, caretBlock: -1, unformattedRuns: 0, skippedTables: 0, canUndo: true, canRedo: false }
    }),
    drawLocally: vi.fn(),
    paragraphText: vi.fn(async (block: number) => texts[block] ?? ''),
    knownText: (block: number) => texts[block],
    save: vi.fn(), reloadAll: vi.fn(async () => {}), selectionText: vi.fn(async (..._range: unknown[]) => 'copied'), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(),
    attachEditor: () => {},
  }
  const fastDocument = {
    blockAt: (index: number) => index < html.length ? { kind, html: html[index] } : undefined, isBlockFresh: () => true, blockCount: ref(html.length),
    drawLocally: vi.fn(), redrawFromFile: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(),
    onSpliced: () => () => {}, onWholeChange: () => () => {}, readBlocks: vi.fn(async () => []), origin: {}, summary: ref(null),
  }
  const scope = effectScope()
  const editor = scope.run(() => useFastDocViewEditor({
    session: session as never, fastDocument: fastDocument as never, host: ref(host), revealIndex: () => {}, scrollToIndex: () => {},
  }))!
  stop = () => { scope.stop(); host.remove() }
  const row = (index: number) => host.querySelector(`[data-index="${index}"]`)!
  /** The DOM place `offset` characters into the text node holding `word`. */
  const at = (index: number, word: string, offset = 0) => {
    const walk = document.createTreeWalker(row(index), NodeFilter.SHOW_TEXT)
    for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null)
      if (node.data.includes(word)) return [node, node.data.indexOf(word) + offset] as const
    throw new Error(`no "${word}"`)
  }
  const select = (from: readonly [Node, number], to: readonly [Node, number]) => {
    host.focus()
    getSelection()!.setBaseAndExtent(from[0], from[1], to[0], to[1])
  }
  return { editor, host, session, edits, written, clipboard, row, at, select, refuse: () => { refuses = true },
    settled: async () => { for (let i = 0; i < 40; i++) await new Promise((resolve) => setTimeout(resolve, 1)) } }
}

describe('a selection whose first row is gone, begun after a link the file does not count', () => {
  const three = () => setUp([LINKED, '<p>two</p>', '<p>three</p>'], [LINKED_IN_FILE, 'two', 'three'])

  it('bold goes to the selected characters of the file', async () => {
    const t = three()
    t.select(t.at(0, 'more', 2), t.at(2, 'three', 3))
    const target = t.editor.captureFormatTarget()
    t.row(0).remove()
    t.editor.applyRunFormat(target, { bold: true })
    await t.settled()
    expect(t.edits).toEqual([expect.objectContaining({ action: 'format', block: 0, offset: LINKED_IN_FILE.indexOf('more') + 2, endBlock: 2, endOffset: 3 })])
  })

  it('a delete is refused, not made at the drawn place', async () => {
    const t = three()
    t.select(t.at(0, 'more', 2), t.at(2, 'three', 3))
    t.editor.cutSelection()
    t.row(0).remove()
    await t.settled()
    expect(t.edits).toEqual([])
    expect(showToast).toHaveBeenCalled()
  })

  it('a paragraph whose drawing is the file\'s text is deleted from as before', async () => {
    const t = setUp(['<p>one <a href="#x">link</a> more</p>', '<p>two</p>', '<p>three</p>'], ['one link more', 'two', 'three'])
    t.select(t.at(0, 'more', 2), t.at(2, 'three', 3))
    t.editor.cutSelection()
    t.row(0).remove()
    await t.settled()
    expect(t.edits).toEqual([expect.objectContaining({ action: 'replace', block: 0, offset: 11, endBlock: 2, endOffset: 3, lines: [''] })])
  })

  it('Ctrl+Shift+End begun there: its anchor is the file\'s place', async () => {
    const t = three()
    const place = t.at(0, 'more', 2)
    t.select(place, place)
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', code: 'End', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
    const copied = t.editor.copySelection()
    t.row(0).remove()
    await copied
    expect(t.session.selectionText).toHaveBeenCalledWith(0, LINKED_IN_FILE.indexOf('more') + 2, 2, 5, {})
  })
})

describe('copy and cut beside such a link', () => {
  const two = (kind?: string) => setUp([LINKED, '<p>two</p>'], [LINKED_IN_FILE, 'two'], kind)

  for (const mounted of [true, false]) it(`the text after it is copied from its place, the link left out (its row ${mounted ? 'drawn' : 'gone'})`, async () => {
    const t = two()
    t.select(t.at(0, ' now', 0), t.at(1, 'two', 2))
    const copied = t.editor.copySelection()
    if (!mounted) t.row(0).remove()
    await copied
    expect(t.session.selectionText).toHaveBeenCalledWith(0, 4, 1, 2, { startsPastNested: true })
    expect(t.written).toEqual(['copied'])
  })

  it('a selection that starts before it, or in it, takes it whole; one that ends in it too', async () => {
    const t = two()
    t.select(t.at(0, 'see ', 4), t.at(1, 'two', 2))
    await t.editor.copySelection()
    t.select(t.at(0, 'Title', 2), t.at(1, 'two', 2))
    await t.editor.copySelection()
    const other = setUp(['<p>two</p>', LINKED], ['two', LINKED_IN_FILE])
    other.select(other.at(0, 'two', 1), other.at(1, 'Title', 2))
    await other.editor.copySelection()
    other.host.remove()
    expect(t.session.selectionText.mock.calls).toEqual([[0, 4, 1, 2, {}], [0, 4, 1, 2, {}]])
    expect(other.session.selectionText).toHaveBeenCalledWith(0, 1, 1, 4, { endsPastNested: true })
  })

  it('a cut that is refused leaves the clipboard as it was', async () => {
    const t = two()
    t.select(t.at(0, 'more', 0), t.at(1, 'two', 2))
    t.editor.cutSelection()
    await t.settled()
    expect([t.written, t.edits]).toEqual([[], []])
    // refused by the service (a field in a paragraph between), not by the page
    const plain = setUp(['<p>one</p>', '<p>two</p>'], ['one', 'two'])
    plain.refuse()
    plain.select(plain.at(0, 'one', 1), plain.at(1, 'two', 2))
    plain.editor.cutSelection()
    await plain.settled()
    plain.host.remove()
    expect(plain.written).toEqual([])
  })

  it('a cut the clipboard does not take is put back', async () => {
    const t = setUp(['<p>one</p>', '<p>two</p>'], ['one', 'two'])
    t.clipboard.writeText.mockRejectedValue(new Error('no clipboard'))
    t.select(t.at(0, 'one', 1), t.at(1, 'two', 2))
    t.editor.cutSelection()
    await t.settled()
    expect(t.edits.map((edit) => edit.action)).toEqual(['replace', 'undo'])
  })
})

it('a format over such a link tells that a part was left', async () => {
  const t = setUp([LINKED], [LINKED_IN_FILE])
  t.select(t.at(0, 'see', 0), t.at(0, 'more', 0))
  t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
  await t.settled()
  expect(t.edits).toEqual([expect.objectContaining({ action: 'format', offset: 0, endOffset: LINKED_IN_FILE.indexOf('more') })])
  expect(showToast).toHaveBeenCalledTimes(1)
})

it('bold over part of an ordinary link, drawn as an <a> for each run, goes to those characters', async () => {
  const text = 'before go to the place after'
  for (const html of ['<p>before <a href="#x">go to the place</a> after</p>', '<p>before <a href="#x">go </a><span style="font-weight:bold"><a href="#x">to</a></span><a href="#x"> the place</a> after</p>']) {
    const t = setUp([html], [text])
    t.select(t.at(0, 'the', 0), t.at(0, 'the', 3))
    t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
    await t.settled()
    expect(t.edits).toEqual([expect.objectContaining({ action: 'format', block: 0, offset: 13, endBlock: 0, endOffset: 16, bold: true })])
    expect(showToast).not.toHaveBeenCalled()
    t.host.remove()
  }
})
