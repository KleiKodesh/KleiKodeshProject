// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

const showToast = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useToast', () => ({ showToast }))

const readDrawing = vi.hoisted(() => vi.fn())
vi.mock('@/features/notebooks/notebookDomText', async (original) => {
  const real = await original<typeof import('@/features/notebooks/notebookDomText')>()
  return { ...real, readDrawing: readDrawing.mockImplementation(real.readDrawing) }
})

import { fastDocViewSidedOffset } from '@/webview-host/notebooksApi'
import { useFastDocViewEditor } from './useFastDocViewEditor'

/*
 * A paragraph with a link that holds a field's code (a table of contents' entry): the drawing shows the link's text, the
 * file's text does not count it. A selection's places are read from the drawing, and its row may be gone when it is used.
 */
const LINKED = '<p>see <a href="#x">Title <span data-field="PAGEREF" contenteditable="false">#</span></a> now, more text</p>'
const LINKED_IN_FILE = 'see  now, more text'
/** A drawing with text the file's does not count that is no link and no field (a tracked insertion). */
const UNKNOWN = '<p>one <ins>shown</ins> now, more</p>', UNKNOWN_IN_FILE = 'one  now, more'

type Texts = (string | undefined)[]
let stop: (() => void) | null = null
afterEach(() => { stop?.(); stop = null; showToast.mockClear() })

/** The editor over drawn paragraphs (`html`, as the service draws them) whose text in the file is `texts`. */
function setUp(html: string[], texts: Texts, kind: string | string[] = 'paragraph') {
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
  const others: (() => void)[] = []
  let spliced: (first: number, oldLast: number, newLast: number, own: boolean) => void = () => {}, whole: (own: boolean) => void = () => {}
  const session = {
    filePath: 'x.docx',
    edit: vi.fn(async (action: Record<string, unknown>, _drawn?: unknown, _madeBy?: unknown, atTurn?: () => Record<string, unknown> | null) => {
      others.splice(0).forEach((edit) => edit())      // edits queued before this one, another window's
      if (atTurn) { const now = atTurn(); if (!now) throw new Error('changed'); action = now }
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
    blockAt: (index: number) => index < html.length ? { kind: typeof kind === 'string' ? kind : kind[index], html: html[index] } : undefined, isBlockFresh: () => true, blockCount: ref(html.length),
    drawLocally: vi.fn(), redrawFromFile: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(),
    onSpliced: (listener: typeof spliced) => { spliced = listener; return () => {} }, onWholeChange: (listener: typeof whole) => { whole = listener; return () => {} }, readBlocks: vi.fn(async () => []), origin: {}, summary: ref(null),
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
  return { others, fastDocument, spliced: (...change: Parameters<typeof spliced>) => spliced(...change), whole: (own = false) => whole(own), editor, host, session, edits, written, clipboard, row, at, select, refuse: () => { refuses = true },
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

  it('a delete goes to the place in the file, not the drawn one', async () => {
    const t = three()
    t.select(t.at(0, 'more', 2), t.at(2, 'three', 3))
    t.editor.cutSelection()
    t.row(0).remove()
    await t.settled()
    expect(t.edits).toEqual([expect.objectContaining({ action: 'replace', block: 0, offset: LINKED_IN_FILE.indexOf('more') + 2, endBlock: 2, endOffset: 3, lines: [''] })])
    expect(showToast).not.toHaveBeenCalled()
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
    const t = setUp([UNKNOWN, '<p>two</p>'], [UNKNOWN_IN_FILE, 'two'])
    t.select(t.at(0, 'more', 0), t.at(1, 'two', 2))
    t.editor.cutSelection()
    // told once the drawing had its frames to become the file's: waited for, or it is told in a later test
    await vi.waitFor(() => expect(showToast).toHaveBeenCalled(), 3000)
    expect([t.written, t.edits]).toEqual([[], []])
    // refused by the service (a field in a paragraph between), not by the page: told with the text, before the write
    const plain = setUp(['<p>one</p>', '<p>two</p>'], ['one', 'two'])
    plain.session.selectionText.mockRejectedValue(new Error('refused'))
    plain.select(plain.at(0, 'one', 1), plain.at(1, 'two', 2))
    plain.editor.cutSelection()
    await plain.settled()
    plain.host.remove()
    expect(plain.session.selectionText).toHaveBeenCalledWith(0, 1, 1, 2, { cutOffset: 1, cutEndOffset: 2 })
    expect([plain.written, plain.edits]).toEqual([[], []])
  })

  it('a cut writes the clipboard, then deletes; a delete that fails after all leaves the text in both, nothing undone', async () => {
    const t = setUp(['<p>one</p>', '<p>two</p>'], ['one', 'two'])
    t.select(t.at(0, 'one', 1), t.at(1, 'two', 2))
    const writtenAfter: number[] = []
    t.clipboard.writeText.mockImplementation(async (text) => { writtenAfter.push(t.edits.length); t.written.push(text) })
    t.editor.cutSelection()
    await t.settled()
    expect([t.written, writtenAfter, t.edits.map((edit) => edit.action)]).toEqual([['copied'], [0], ['replace']])
    t.refuse()
    t.select(t.at(0, 'one', 1), t.at(1, 'two', 2))
    t.editor.cutSelection()
    await vi.waitFor(() => expect(t.written.length).toBe(2), 3000)      // (after the caret of the first)
    await t.settled()
    expect(t.edits.length).toBe(1)
  })

  it('Ctrl+X inside one paragraph: the browser\'s own, but where it would be refused (the browser writes the clipboard first)', async () => {
    const cut = (t: ReturnType<typeof setUp>) => { const event = new Event('cut', { bubbles: true, cancelable: true }); t.host.dispatchEvent(event); return event.defaultPrevented }
    const plain = setUp(['<p>one <a href="#x">link</a></p>'], ['one link'])
    plain.select(plain.at(0, 'one', 1), plain.at(0, 'one', 3))
    expect(cut(plain)).toBe(false)
    plain.host.remove()
    const linked = two()
    linked.select(linked.at(0, 'more', 0), linked.at(0, 'more', 4))
    expect(cut(linked)).toBe(true)
    await linked.settled()
    linked.host.remove()
    expect([linked.written, linked.edits]).toEqual([['copied'], [expect.objectContaining({ offset: LINKED_IN_FILE.indexOf('more'), length: 4, text: '' })]])
    const t = setUp([UNKNOWN, '<p>two</p>'], [UNKNOWN_IN_FILE, 'two'])
    t.select(t.at(0, 'more', 0), t.at(0, 'more', 4))
    expect(cut(t)).toBe(true)
    await vi.waitFor(() => expect(showToast).toHaveBeenCalled(), 3000)      // (the drawing gets its frames to become the file's)
    expect([t.written, t.edits]).toEqual([[], []])
  })

  it('a cut the clipboard does not take leaves the text', async () => {
    const t = setUp(['<p>one</p>', '<p>two</p>'], ['one', 'two'])
    t.clipboard.writeText.mockRejectedValue(new Error('no clipboard'))
    t.select(t.at(0, 'one', 1), t.at(1, 'two', 2))
    t.editor.cutSelection()
    await t.settled()
    expect(t.edits.map((edit) => edit.action)).toEqual([])
  })
})

describe('a cut while another window edits', () => {
  const four = () => setUp(['<p>zero</p>', '<p>one</p>', '<p>two</p>', '<p>three</p>'], ['zero', 'one', 'two', 'three'])
  const start = (t: ReturnType<typeof setUp>) => { t.select(t.at(1, 'one', 1), t.at(2, 'two', 2)) }
  const waits = { 'its text is read': 'read', 'the clipboard is written': 'write', 'its delete waits its turn': 'turn' } as const
  /** `edit` runs while the cut waits at `at`. */
  const during = (t: ReturnType<typeof setUp>, at: typeof waits[keyof typeof waits], edit: () => void) => {
    if (at === 'read') t.session.selectionText.mockImplementationOnce(async () => { edit(); return 'other' })
    else if (at === 'write') t.clipboard.writeText.mockImplementationOnce(async (text: string) => { edit(); t.written.push(text) })
    else t.others.push(edit)
  }
  for (const [when, at] of Object.entries(waits)) {
    it(`a paragraph added above while ${when}: the selected text is what goes`, async () => {
      const t = four()
      start(t)
      during(t, at, () => t.spliced(0, 0, 1, false))
      t.editor.cutSelection()
      await vi.waitFor(() => expect(t.edits.length).toBe(1), 3000)
      expect([t.written, t.edits]).toEqual([['copied'], [expect.objectContaining({ action: 'replace', block: 2, offset: 1, endBlock: 3, endOffset: 2 })]])
    })
    it(`its own text changed while ${when}: nothing deleted, told`, async () => {
      const t = four()
      start(t)
      during(t, at, () => t.spliced(2, 2, 2, false))
      t.editor.cutSelection()
      await vi.waitFor(() => expect(showToast).toHaveBeenCalled(), 3000)
      expect([t.written, t.edits]).toEqual([at === 'read' ? [] : ['copied'], []])
    })
  }
  for (const [where, first, oldLast, newLast] of [['before the first', 0, -1, 0], ['after the last', 4, 3, 4]] as const) it(`select all, a paragraph added ${where}: nothing deleted, told`, async () => {
    const t = four()
    t.host.focus()
    t.editor.selectAll()
    t.others.push(() => t.spliced(first, oldLast, newLast, false))
    t.editor.cutSelection()
    await vi.waitFor(() => expect(showToast).toHaveBeenCalled(), 3000)
    expect(t.edits).toEqual([])
  })
  it('the file opened again before the delete: nothing deleted', async () => {
    const t = four()
    start(t)
    t.others.push(() => t.whole())
    t.editor.cutSelection()
    await vi.waitFor(() => expect(showToast).toHaveBeenCalled(), 3000)
    expect(t.edits).toEqual([])
  })
  it('its own undo running when all is selected and cut: what is there then is cut', async () => {
    const t = four()
    t.host.focus()
    t.others.push(() => t.whole(true))
    t.editor.undoInTurn(false)
    t.editor.selectAll()
    t.editor.cutSelection()
    await vi.waitFor(() => expect(t.edits.length).toBe(2), 3000)
    expect(t.edits[1]).toMatchObject({ action: 'replace', block: 0, offset: -1, endBlock: 3, endOffset: -1 })
    expect(showToast).not.toHaveBeenCalled()
  })
  it('a cut at close too', async () => {
    const t = four()
    t.editor.caretTo({ block: 0, offset: 0, isInFile: false })
    start(t)
    t.host.dispatchEvent(new Event('cut', { bubbles: true, cancelable: true }))
    t.others.push(() => t.spliced(0, 0, 1, false))
    await t.editor.flush()
    expect(t.edits).toEqual([expect.objectContaining({ action: 'replace', block: 2, offset: 1, endBlock: 3, endOffset: 2 })])
  })
})

describe('the document\'s own edges, and the last keys', () => {
  const ALONE = '<p><a href="#x">Title <span data-field="PAGEREF" contenteditable="false">#</span></a></p>'
  const press = (t: ReturnType<typeof setUp>, type: string) => t.host.dispatchEvent(new InputEvent('beforeinput', { inputType: type, bubbles: true, cancelable: true }))

  for (const mounted of [true, false]) it(`select all and Delete take a contents link at the start and the end too (rows ${mounted ? 'drawn' : 'gone'})`, async () => {
    const t = setUp([ALONE, '<p>two</p>', ALONE], ['', 'two', ''])
    t.host.focus()
    t.editor.selectAll()
    if (!mounted) { t.row(0).remove(); t.row(2).remove(); t.editor.selectAll() }
    press(t, 'deleteContentBackward')
    await t.settled()
    expect(t.edits).toEqual([expect.objectContaining({ action: 'replace', block: 0, offset: -1, endBlock: 2, endOffset: -1, lines: [''] })])
  })

  for (const type of ['deleteContentBackward', 'deleteContentForward', 'cut']) it(`a document that is a contents link alone: select all and ${type} take it`, async () => {
    const t = setUp([ALONE], [''])
    t.host.focus()
    t.editor.selectAll()
    if (type === 'cut') t.editor.cutSelection()
    else press(t, type)
    await t.settled()
    expect(t.edits).toEqual([expect.objectContaining({ action: 'replace', block: 0, offset: -1, endBlock: 0, endOffset: -1, lines: [''] })])
    if (type === 'cut') expect(t.session.selectionText).toHaveBeenCalledWith(0, 0, 0, 0, { endsPastNested: true, cutOffset: -1, cutEndOffset: -1 })
  })

  it('select all of an empty document is a caret', async () => {
    const t = setUp(['<p></p>'], [''])
    t.host.focus()
    t.editor.selectAll()
    press(t, 'deleteContentBackward')
    t.editor.selectAll()
    t.editor.cutSelection()
    await t.settled()
    expect([t.edits, t.written]).toEqual([[], []])
  })

  for (const way of ['refused', 'not copied', 'key']) it(`select all, then a cut or a key that is ${way}: all of it stays selected`, async () => {
    const t = setUp(['<p>one</p>', '<p>two</p>', '<p>three</p>'], ['one', 'two', 'three'])
    t.host.focus()
    t.row(1).remove(); t.row(2).remove()
    t.editor.selectAll()
    if (way === 'not copied') t.clipboard.writeText.mockRejectedValueOnce(new Error('no clipboard'))
    if (way === 'refused') t.session.selectionText.mockRejectedValueOnce(new Error('refused'))
    if (way === 'key') { t.session.edit.mockRejectedValueOnce(new Error('refused')); press(t, 'deleteContentBackward') }
    else t.editor.cutSelection()
    await vi.waitFor(() => expect(showToast).toHaveBeenCalled(), 3000)
    await t.settled()
    press(t, 'deleteContentBackward')
    await t.settled()
    expect(t.edits).toEqual([expect.objectContaining({ action: 'replace', block: 0, offset: -1, endBlock: 2, endOffset: -1 })])
  })

  it('a ribbon field pressed while a cut is being refused keeps the focus', async () => {
    const t = setUp(['<p>one</p>', '<p>two</p>'], ['one', 'two'])
    const ribbon = document.createElement('div')
    ribbon.className = 'fdv-ribbon'
    ribbon.innerHTML = '<input>'
    document.body.append(ribbon)
    const field = ribbon.firstElementChild as HTMLInputElement
    t.host.focus()
    t.editor.selectAll()
    t.session.selectionText.mockImplementationOnce(async () => {
      field.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      field.focus()
      throw new Error('refused')
    })
    t.editor.cutSelection()
    await vi.waitFor(() => expect(showToast).toHaveBeenCalled(), 3000)
    await t.settled()
    expect(document.activeElement).toBe(field)
    ribbon.remove()
  })

  it('closing: keys the service refuses are told once, all of them', async () => {
    const t = setUp(['<p>one</p>'], ['one'])
    t.refuse()
    t.editor.caretTo({ block: 0, offset: 0, isInFile: false })
    press(t, 'insertParagraph')
    press(t, 'insertParagraph')
    await t.editor.flush()
    await t.settled()
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  for (const failing of ['clipboard', 'service']) it(`closing: a cut the ${failing} refuses and the key after it are counted and told, the key not typed before the uncut text`, async () => {
    const t = setUp(['<p>one more</p>', '<p>two</p>'], ['one more', 'two'])
    if (failing === 'clipboard') t.clipboard.writeText.mockRejectedValue(new Error('no clipboard'))
    else t.session.edit.mockRejectedValueOnce(new Error('refused'))
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    t.editor.caretTo({ block: 0, offset: 0, isInFile: false })
    t.select(t.at(0, 'more', 2), t.at(1, 'two', 1))
    t.host.dispatchEvent(new Event('cut', { bubbles: true, cancelable: true }))
    press(t, 'insertParagraph')
    await t.editor.flush()
    await t.settled()
    expect(t.edits).toEqual([])
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('2 key(s) typed while closing were dropped'))
    expect(showToast).toHaveBeenCalledTimes(1)
    warned.mockRestore()
  })

  it('a cut of everything: asked and deleted with the same edges', async () => {
    const t = setUp([ALONE, '<p>two</p>'], ['', 'two'])
    t.host.focus()
    t.editor.selectAll()
    t.editor.cutSelection()
    await t.settled()
    expect(t.session.selectionText).toHaveBeenCalledWith(0, 0, 1, 3, { cutOffset: -1, cutEndOffset: -1 })
    expect(t.edits).toEqual([expect.objectContaining({ action: 'replace', offset: -1, endOffset: -1 })])
  })

  it('a copy begun after a link that is a page number alone leaves it out', async () => {
    const t = setUp(['<p>see <a href="#x"><span data-field="PAGEREF" contenteditable="false">#</span></a>now</p>', '<p>two</p>'], ['see now', 'two'])
    t.select(t.at(0, 'now', 0), t.at(1, 'two', 2))
    await t.editor.copySelection()
    t.select(t.at(0, 'see ', 4), t.at(1, 'two', 2))
    await t.editor.copySelection()
    expect(t.session.selectionText.mock.calls).toEqual([[0, 4, 1, 2, { startsPastNested: true }], [0, 4, 1, 2, {}]])
  })

  it('the drawing is read when a selection is used, not each time it changes', async () => {
    const t = setUp(['<p>one</p>', '<p>two</p>'], ['one', 'two'])
    await t.settled()
    readDrawing.mockClear()
    for (let to = 0; to < 3; to++) { t.select(t.at(0, 'one', 1), t.at(1, 'two', to)); document.dispatchEvent(new Event('selectionchange')) }
    await t.settled()
    expect(readDrawing).not.toHaveBeenCalled()
    t.editor.captureFormatTarget()
    expect(readDrawing).toHaveBeenCalledTimes(2)
  })

  for (const refused of [true, false]) it(`closing with a cut waiting and a key after it: ${refused ? 'a refused cut drops both' : 'the text is copied, cut, and the key typed at its start'}`, async () => {
    const t = refused ? setUp([UNKNOWN, '<p>two</p>'], [UNKNOWN_IN_FILE, 'two']) : setUp(['<p>one more</p>', '<p>two</p>'], ['one more', 'two'])
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // a caret still landing: its row comes in a later frame, so the keys wait
    t.editor.caretTo({ block: 0, offset: 0, isInFile: false })
    t.select(t.at(0, 'more', 2), t.at(1, 'two', 1))
    t.host.dispatchEvent(new Event('cut', { bubbles: true, cancelable: true }))
    t.host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true }))
    await t.editor.flush()
    await t.settled()
    if (refused) {
      expect([t.edits, t.written]).toEqual([[], []])
      expect(warned).toHaveBeenCalledWith(expect.stringContaining('2 key(s) typed while closing were dropped'))
      expect(showToast).toHaveBeenCalledTimes(1)
    } else {
      expect(t.written).toEqual(['copied'])
      expect(t.edits).toEqual([expect.objectContaining({ action: 'replace', block: 0, offset: 6, endBlock: 1, endOffset: 1 }), expect.objectContaining({ action: 'text', block: 0, offset: 6, text: 'x' })])
    }
    warned.mockRestore()
  })
})

it('keys waiting at close, their caret in a paragraph with such a link: typed at the place in the file', async () => {
  const t = setUp([LINKED, '<p>two</p>'], [LINKED_IN_FILE, 'two'])
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  t.editor.caretTo({ block: 0, offset: 'see Title  now'.length, isInFile: false })
  t.host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true }))
  t.host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'y', bubbles: true, cancelable: true }))
  await t.editor.flush()
  await t.settled()
  expect(t.edits).toEqual([expect.objectContaining({ action: 'text', offset: 'see  now'.length, text: 'x' }), expect.objectContaining({ action: 'text', offset: 'see  now'.length + 1, text: 'y' })])
  expect(showToast).not.toHaveBeenCalled()
  warned.mockRestore()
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

describe('keys beside a link the file does not count', () => {
  const sided = (offset: number, nested: number) => -2 - offset * 64 - nested
  /** One paragraph `ab[Title #]cd`, the caret put by `place`, a key pressed. */
  async function key(place: (t: ReturnType<typeof setUp>) => readonly [Node, number], inputType: string, data: string | null = null, html = '<p>ab<a href="#x">Title <span data-field="PAGEREF" contenteditable="false">#</span></a>cd</p>', text = 'abcd') {
    const t = setUp([html], [text])
    const at = place(t)
    t.select(at, at)
    const event = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true })
    // a delete's range is the browser's: the drawn character, in the link's text too
    const range = document.createRange()
    range.setStart(...at)
    if (inputType === 'deleteContentBackward' && at[1] === 0) range.setStart(t.row(0).querySelector('a')?.firstChild ?? at[0], 5)
    Object.assign(event, { getTargetRanges: () => [range] })
    t.host.dispatchEvent(event)
    await t.settled()
    return t.edits
  }
  const link = (t: ReturnType<typeof setUp>) => t.row(0).querySelector('a')!
  const before = (t: ReturnType<typeof setUp>) => t.at(0, 'ab', 2)
  const after = (t: ReturnType<typeof setUp>) => t.at(0, 'cd')
  const inEnd = (t: ReturnType<typeof setUp>) => [link(t), 2] as const

  it('typed on the caret\'s side', async () => {
    expect(await key(before, 'insertText', 'X')).toEqual([expect.objectContaining({ action: 'text', offset: sided(2, 0), length: 0, text: 'X' })])
    expect(await key(after, 'insertText', 'X')).toEqual([expect.objectContaining({ action: 'text', offset: sided(2, 1), length: 0, text: 'X' })])
    expect(await key(inEnd, 'insertText', 'X')).toEqual([expect.objectContaining({ action: 'text', offset: sided(2, 1), text: 'X' })])
    expect(await key((t) => t.at(0, 'cd', 1), 'insertText', 'X')).toEqual([expect.objectContaining({ action: 'text', offset: 3, text: 'X' })])
  })
  it('inside it: refused', async () => {
    expect(await key((t) => t.at(0, 'Title', 2), 'insertText', 'X')).toEqual([])
    expect(showToast).toHaveBeenCalled()
  })
  it('Enter on the caret\'s side', async () => {
    expect(await key(before, 'insertParagraph')).toEqual([expect.objectContaining({ action: 'replace', offset: sided(2, 0), endOffset: sided(2, 0), lines: ['', ''] })])
    expect(await key(after, 'insertParagraph')).toEqual([expect.objectContaining({ action: 'replace', offset: sided(2, 1), endOffset: sided(2, 1), lines: ['', ''] })])
  })
  it('Backspace and Delete take it whole beside it, the character on the other side', async () => {
    const whole = [expect.objectContaining({ action: 'replace', offset: sided(2, 0), endOffset: sided(2, 1), lines: [''] })]
    expect(await key(after, 'deleteContentBackward')).toEqual(whole)
    expect(await key(before, 'deleteContentForward')).toEqual(whole)
    expect(await key(before, 'deleteContentBackward')).toEqual([expect.objectContaining({ action: 'replace', offset: 1, endOffset: sided(2, 0), lines: [''] })])
    expect(await key(after, 'deleteContentForward')).toEqual([expect.objectContaining({ action: 'replace', offset: sided(2, 1), endOffset: 3, lines: [''] })])
  })
  it('a page number alone: both its sides, though the drawing is the file\'s text', async () => {
    const page = '<p>ab<span data-field="PAGE" contenteditable="false">3</span>cd</p>'
    expect(await key(before, 'insertText', 'X', page)).toEqual([expect.objectContaining({ offset: sided(2, 0) })])
    expect(await key(after, 'insertText', 'X', page)).toEqual([expect.objectContaining({ offset: sided(2, 1) })])
  })
  it('composed with an input method on the caret\'s side', async () => {
    for (const [place, nested] of [[before, 0], [after, 1]] as const) {
      const t = setUp(['<p>ab<a href="#x">Title <span data-field="PAGEREF" contenteditable="false">#</span></a>cd</p>'], ['abcd'])
      const at = place(t)
      t.select(at, at)
      t.host.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      ;(at[0] as Text).insertData(at[1], 'XY')      // the browser draws it as it is composed
      t.host.dispatchEvent(new CompositionEvent('compositionend', { data: 'XY', bubbles: true }))
      await t.settled()
      expect(t.edits).toEqual([expect.objectContaining({ action: 'text', offset: sided(2, nested), length: 0, text: 'XY' })])
      t.host.remove()
    }
  })
  it('alone in its paragraph', async () => {
    const alone = '<p><a href="#x">Title <span data-field="PAGEREF" contenteditable="false">#</span></a></p>'
    expect(await key((t) => [link(t).parentNode!, 0], 'insertText', 'X', alone, '')).toEqual([expect.objectContaining({ offset: sided(0, 0) })])
    expect(await key((t) => [link(t).parentNode!, 1], 'insertText', 'X', alone, '')).toEqual([expect.objectContaining({ offset: sided(0, 1) })])
  })
})

describe('a place an edit left counts the file\'s text, and is not converted again', () => {
  const press = (t: ReturnType<typeof setUp>, type: string, data: string | null = null) => {
    const event = new InputEvent('beforeinput', { inputType: type, data, bubbles: true, cancelable: true })
    event.getTargetRanges = () => []      // (not in jsdom)
    t.host.dispatchEvent(event)
  }

  it('Enter in a cell after one with such a link, and a key at once: the key goes into the new paragraph', async () => {
    const t = setUp([`<table><tbody><tr><td>${LINKED}</td><td><p>beside</p></td></tr></tbody></table>`], [`${LINKED_IN_FILE}\x07beside`], 'table')
    const at = LINKED_IN_FILE.length + 1 + 'bes'.length
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList      // (not in jsdom)
    t.select(t.at(0, 'beside', 3), t.at(0, 'beside', 3))
    press(t, 'insertParagraph')
    press(t, 'insertText', 'x')
    await vi.waitFor(() => expect(t.edits.length).toBe(2), 5000)
    expect(t.edits).toEqual([expect.objectContaining({ action: 'replace', offset: at, endOffset: at, lines: ['', ''] }), expect.objectContaining({ action: 'text', offset: at + 1, text: 'x' })])
    expect(showToast).not.toHaveBeenCalled()
  })

  for (const [name, last, text, end] of [
    ['before its end', LINKED, LINKED_IN_FILE, LINKED_IN_FILE.length],
    ['at its very end', '<p>see <a href="#x">Title <span data-field="PAGEREF" contenteditable="false">#</span></a></p>', 'see ', fastDocViewSidedOffset(4, 1)],
  ] as const) it(`a selection to the final section break, such a link in the last paragraph ${name}: all of it goes`, async () => {
    const t = setUp(['<p>one</p>', last, '<div class="section-break">break</div>'], ['one', text, ''], ['paragraph', 'paragraph', 'other'])
    t.select(t.at(0, 'one', 1), t.at(2, 'break', 0))
    press(t, 'deleteContentBackward')
    await vi.waitFor(() => expect(t.edits.length).toBe(1), 5000)
    expect(t.edits).toEqual([expect.objectContaining({ action: 'replace', block: 0, offset: 1, endBlock: 1, endOffset: end, lines: [''] })])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('Backspace right after such a link, drawn as an <a> for each of its runs: the link whole', async () => {
    const t = setUp(['<p>see <a href="#x">Title </a><a href="#x" data-link-goes-on=""></a><a href="#x" data-link-goes-on="">7</a> now</p>'], ['see  now'])
    t.select(t.at(0, ' now', 0), t.at(0, ' now', 0))
    press(t, 'deleteContentBackward')
    await vi.waitFor(() => expect(t.edits.length).toBe(1), 5000)
    expect(t.edits).toEqual([expect.objectContaining({ action: 'replace', offset: fastDocViewSidedOffset(4, 0), endOffset: fastDocViewSidedOffset(4, 1), lines: [''] })])
  })

  it('Backspace joins to a paragraph with such a link, and a key at once: the key goes to the join', async () => {
    const t = setUp([LINKED, '<p>two</p>'], [LINKED_IN_FILE, 'two'])
    t.select(t.at(1, 'two', 0), t.at(1, 'two', 0))
    press(t, 'deleteContentBackward')
    press(t, 'insertText', 'x')
    await vi.waitFor(() => expect(t.edits.length).toBe(2), 5000)
    expect(t.edits).toEqual([expect.objectContaining({ action: 'join', block: 0 }), expect.objectContaining({ action: 'text', block: 0, offset: LINKED_IN_FILE.length, text: 'x' })])
  })
})

describe('keys typed while one before them is still made', () => {
  const press = (t: ReturnType<typeof setUp>, key: string) => {
    if (/^(Arrow|Home|End)/.test(key)) { t.host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); return }
    const type = key === 'Delete' ? 'deleteContentForward' : 'insertText'
    const event = new InputEvent('beforeinput', { inputType: type, data: type === 'insertText' ? key : null, bubbles: true, cancelable: true })
    event.getTargetRanges = () => []      // (not in jsdom)
    t.host.dispatchEvent(event)
  }

  it('Delete right before a note\'s mark takes the note, not the character after it', async () => {
    const t = setUp(['<p>ab<sup class="note-reference" data-note-kind="footnote" contenteditable="false">1</sup>cd<sup class="note-reference" data-note-kind="footnote" contenteditable="false">2</sup></p>'], ['abcd'])
    t.select(t.at(0, 'ab', 2), t.at(0, 'ab', 2))
    press(t, 'Delete')
    await vi.waitFor(() => expect(t.edits.length).toBe(1), 5000)
    expect(t.edits).toEqual([{ action: 'deleteNote', block: 0, ordinal: 0 }])
  })
  it('a step from a place read off the drawing counts the file\'s text', async () => {
    const t = setUp([LINKED], [LINKED_IN_FILE]), end = [t.row(0).querySelector('p')!.lastChild!, ' now, more text'.length] as const
    // jsdom has no caret moves of its own: End as the browser makes it
    getSelection()!.modify = (_alter?: string, direction?: string, granularity?: string) => {
      if (granularity === 'lineboundary') getSelection()!.collapse(...end)
      else if (direction === 'left') getSelection()!.collapse(getSelection()!.focusNode, getSelection()!.focusOffset - 1)
    }
    t.select(t.at(0, 'see', 4), t.at(0, 'see', 4))
    for (const key of ['x', 'End', 'ArrowLeft', 'y']) press(t, key)
    await vi.waitFor(() => expect(t.edits.length).toBe(2), 5000)
    expect(t.edits[1]).toEqual(expect.objectContaining({ action: 'text', offset: LINKED_IN_FILE.length - 1, text: 'y' }))
  })
  it('two Enters before such a link: the second is told its side, the new paragraph is not drawn yet', async () => {
    const t = setUp([LINKED], [LINKED_IN_FILE])
    t.select(t.at(0, 'see', 4), t.at(0, 'see', 4))
    for (let i = 0; i < 2; i++) {
      const event = new InputEvent('beforeinput', { inputType: 'insertParagraph', bubbles: true, cancelable: true })
      event.getTargetRanges = () => []
      t.host.dispatchEvent(event)
    }
    await vi.waitFor(() => expect(t.edits.length).toBe(2), 5000)
    expect(t.edits[1]).toEqual(expect.objectContaining({ action: 'replace', block: 1, offset: fastDocViewSidedOffset(0, 0) }))
  })
  it('an arrow right after a note\'s mark, before the last move\'s selectionchange: from before the mark', () => {
    const t = setUp(['<p>ab<sup class="note-reference" data-note-kind="footnote" contenteditable="false">1</sup>cd</p>'], ['abcd'])
    t.select(t.at(0, 'cd', 0), t.at(0, 'cd', 0))
    press(t, 'ArrowLeft')
    expect([getSelection()!.focusNode, getSelection()!.focusOffset]).toEqual([...t.at(0, 'ab', 2)])
  })
  it('a place asked for beside a link while typing is not sent: the paragraph is not drawn from the file, which would lose the typing', async () => {
    const text = 'see link now', t = setUp(['<p>see <a href="#x">link</a> now</p>'], [text])
    const [node, offset] = t.at(0, ' now', 4)
    t.select([node, offset], [node, offset])
    const event = new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true })
    event.getTargetRanges = () => []
    t.host.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    ;(node as Text).insertData(offset, 'x')      // the browser draws the key
    getSelection()!.collapse(node, offset + 1)
    t.host.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: 'x', bubbles: true }))
    const caret = t.editor.caretOrLast()!
    expect(await t.editor.placeInText(caret)).toEqual(expect.objectContaining({ offset: text.length + 1 }))
    expect(t.fastDocument.refetchBlocks).not.toHaveBeenCalled()
  })
})

describe('a page drawn again', () => {
  it('while the last arrow\'s selectionchange has not come: the caret is where the arrow put it', async () => {
    const t = setUp(['<p>one two</p>'], ['one two'])
    t.select(t.at(0, 'one', 5), t.at(0, 'one', 5))
    document.dispatchEvent(new Event('selectionchange'))
    await t.settled()
    getSelection()!.collapse(...t.at(0, 'one', 2))
    t.editor.keepCaret()      // the new page is filled, the old one still stands
    t.row(0).replaceWith(t.row(0).cloneNode(true))
    t.editor.keepCaret()
    expect([getSelection()!.focusNode, getSelection()!.focusOffset]).toEqual([...t.at(0, 'one', 2)])
  })
})
