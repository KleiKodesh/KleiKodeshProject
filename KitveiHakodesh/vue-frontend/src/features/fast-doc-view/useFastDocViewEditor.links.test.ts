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

import { COPIED, installTestClipboard } from './testClipboard'
import { COPY_ID_TYPE, copyUnderWay, isCopyUnderWay } from './fastDocViewClipboardWriting'
import { FastDocViewPlaceChanged, FastDocViewTextChanged, RefusedEdit, type FastDocViewBeforeEdit, type FastDocViewEditorHooks } from './fastDocViewEditing'
import { useFastDocViewEditor } from './useFastDocViewEditor'
import { paragraphNow, type ParagraphsNow } from './fastDocViewReopened'

// jsdom has no layout and no Range.getClientRects (the editor asks where the caret is drawn): nothing drawn
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

/*
 * A paragraph with a link that holds a field's code (a table of contents' entry): the drawing shows the link's text, the
 * file's text does not count it. A selection's places are read from the drawing, and its row may be gone when it is used.
 */
const LINKED = '<p>see <a href="#x">Title <span data-field="PAGEREF" contenteditable="false">#</span></a> now, more text</p>'
const LINKED_IN_FILE = 'see  now, more text'

/** Behind all that stands at an offset. */
const ALL_PLACES = 0x7fffffff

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
  const clipboard = installTestClipboard(async (text) => { written.push(text) })
  const edits: Record<string, unknown>[] = []
  let refuses = false
  const others: (() => void)[] = []
  let spliced: (first: number, oldLast: number, newLast: number, own: boolean) => void = () => {}, whole: (own: boolean) => void = () => {}
  let opensAgain: NonNullable<FastDocViewEditorHooks['opensAgain']> = () => ({ asked: [], count: 0 }), placeLost = () => {}
  const session = {
    filePath: 'x.docx',
    edit: vi.fn(async (action: Record<string, unknown>, _drawn?: unknown, _madeBy?: unknown, atTurn?: () => Record<string, unknown> | null, beforeEdit?: FastDocViewBeforeEdit) => {
      others.splice(0).forEach((edit) => edit())      // edits queued before this one, another window's
      if (beforeEdit) await beforeEdit((atTurn ? atTurn() : action) as never, session.selectionCopy)
      if (atTurn) { const now = atTurn(); if (!now) throw new Error('changed'); action = now }
      if (refuses && action.action !== 'undo') throw new Error('refused')
      edits.push(action)
      return { blockCount: html.length, caretBlock: -1, unformattedRuns: 0, skippedTables: 0, canUndo: true, canRedo: false }
    }),
    drawLocally: vi.fn(),
    paragraphText: vi.fn(async (block: number) => texts[block] ?? ''),
    knownText: (block: number): string | undefined => texts[block],
    save: vi.fn(async (_ready?: Promise<unknown>) => {}), reloadAll: vi.fn(async () => {}), selectionCopy: vi.fn(async (..._range: unknown[]) => COPIED), noteText: vi.fn(),
    settled: vi.fn(async () => {}), recoverCopy: vi.fn(),
    attachEditor: (hooks: FastDocViewEditorHooks) => { opensAgain = hooks.opensAgain!; placeLost = hooks.placeLost! },
  }
  const fastDocument = {
    blockAt: (index: number) => index < html.length ? { kind: typeof kind === 'string' ? kind : kind[index], html: html[index] } : undefined, isBlockFresh: () => true, blockCount: ref(html.length),
    drawLocally: vi.fn(), redrawFromFile: vi.fn(), takeBackDrawn: vi.fn(), refetchBlocks: vi.fn(), refetchRange: vi.fn(),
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
  /** Another window adds a paragraph after `block`: in the file, in what is drawn, and told. */
  const addParagraph = (block: number) => {
    html.splice(block + 1, 0, '<p>new</p>')
    texts.splice(block + 1, 0, 'new')
    row(block).insertAdjacentHTML('afterend', '<div><div data-fast-doc-view-text-root><p>new</p></div></div>')
    ;[...host.children].forEach((one, index) => one.setAttribute('data-index', String(index)))
    spliced(block, block, block + 1, false)
  }
  /** The file opened again as `now` (another program wrote it): its rows drawn from it before the editor goes on. */
  const openAgain = async (now: string[]) => {
    let told!: (now: ParagraphsNow) => void
    const { asked } = opensAgain(new Promise((resolve) => { told = resolve }))
    const paragraphs = await Promise.all(asked.map(async (was) => [was.block, await paragraphNow(was, now.length, async (block) => now[block])] as const))
    html.splice(0, html.length, ...now.map((text) => `<p>${text}</p>`))
    texts.splice(0, texts.length, ...now)
    host.innerHTML = html.map((one, index) => `<div data-index="${index}"><div data-fast-doc-view-text-root>${one}</div></div>`).join('')
    await new Promise((resolve) => setTimeout(resolve, 5))
    fastDocument.blockCount.value = now.length      // (the view's own count follows later)
    told(new Map(paragraphs.map(([block, now]) => [block, { now }])))
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
  return { openAgain, placeLost: () => placeLost(), others, fastDocument, drawLocally: fastDocument.drawLocally, addParagraph, spliced: (...change: Parameters<typeof spliced>) => spliced(...change), whole: (own = false) => whole(own), editor, host, session, edits, written, clipboard, row, at, select, refuse: () => { refuses = true },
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
    expect(t.session.selectionCopy).toHaveBeenCalledWith(0, LINKED_IN_FILE.indexOf('more') + 2, 2, 5, { placesBefore: 0, endPlacesBefore: ALL_PLACES })
  })
})

describe('a format whose last table is left out', () => {
  // the end is in a cell's link that the file does not count: the table cannot be formatted from the drawing, what is before it can
  const TABLE = '<table><tbody><tr><td><p><a href="#x">Title <span data-field="PAGEREF" contenteditable="false">#</span></a></p></td></tr></tbody></table>'
  const open = () => {
    const t = setUp(['<p>one</p>', '<p></p>', TABLE], ['one', '', ''], ['paragraph', 'paragraph', 'table'])
    t.select(t.at(0, 'one'), t.at(2, 'Title', 3))
    return t
  }

  it('the empty paragraph before the table is taken whole', async () => {
    const t = open()
    t.editor.clearFormatting(t.editor.captureFormatTarget(), true)
    await vi.waitFor(() => expect(t.edits).toHaveLength(1), 5000)
    expect(t.edits[0]).toMatchObject({ action: 'format', block: 0, offset: 0, endBlock: 1, endOffset: 0, resetParagraphs: true, toDocumentEnd: true })
  })

  it('a selection that comes to that paragraph\'s start leaves it', async () => {
    const t = open()
    t.select(t.at(0, 'one'), [t.row(1).querySelector('p')!, 0])
    t.editor.clearFormatting(t.editor.captureFormatTarget(), true)
    await vi.waitFor(() => expect(t.edits).toHaveLength(1), 5000)
    expect(t.edits[0]).toMatchObject({ endBlock: 1, endOffset: 0, toDocumentEnd: false })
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
    expect(t.session.selectionCopy).toHaveBeenCalledWith(0, 4, 1, 2, { placesBefore: ALL_PLACES })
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
    expect(t.session.selectionCopy.mock.calls).toEqual([[0, 4, 1, 2, { placesBefore: 0 }], [0, 4, 1, 2, { placesBefore: 0 }]])
    expect(other.session.selectionCopy).toHaveBeenCalledWith(0, 1, 1, 4, { endPlacesBefore: ALL_PLACES })
  })

  it('a cut that is refused leaves the clipboard as it was', async () => {
    const t = two()
    t.select(t.at(0, 'more', 0), t.at(1, 'two', 2))
    t.editor.cutSelection()
    // told once the drawing had its frames to become the file's: waited for, or it is told in a later test
    await vi.waitFor(() => expect(showToast).toHaveBeenCalled(), 3000)
    expect([t.written, t.edits]).toEqual([[], []])
    // refused by the service (a field in a paragraph between), not by the page: told with the text, before the write
    const plain = setUp(['<p>one</p>', '<p>two</p>'], ['one', 'two'])
    plain.session.selectionCopy.mockRejectedValue(new Error('refused'))
    plain.select(plain.at(0, 'one', 1), plain.at(1, 'two', 2))
    plain.editor.cutSelection()
    await plain.settled()
    plain.host.remove()
    expect(plain.session.selectionCopy).toHaveBeenCalledWith(0, 1, 1, 2, { cutOffset: 1, cutEndOffset: 2 })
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

  /** The event of Ctrl+C / Ctrl+X on the text; what it put on the clipboard itself beside its name, undefined: left to the browser. */
  const keyed = (t: ReturnType<typeof setUp>, type: 'copy' | 'cut') => {
    const put: Record<string, string> = {}
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clipboardData: { setData: (kind: string, text: string) => { put[kind] = text } } })
    t.host.dispatchEvent(event)
    if (!event.defaultPrevented) return undefined
    const { [COPY_ID_TYPE]: id, ...rest } = put
    expect(id).toBeTruthy()
    return rest
  }
  for (const type of ['copy', 'cut'] as const) it(`a ${type} inside one paragraph: its drawn text at once, then what the service says; the selection of the key, though it moves`, async () => {
    const t = setUp(['<p>one two</p>'], ['one two'])
    t.select(t.at(0, 'one', 0), t.at(0, 'one', 3))
    let answer!: (text: string) => void
    t.session.selectionCopy.mockImplementationOnce(() => new Promise<typeof COPIED>((resolve) => { answer = (text) => resolve({ ...COPIED, text }) }))
    expect(keyed(t, type)).toEqual({ 'text/plain': 'one' })
    expect(t.clipboard.write).toHaveBeenCalledTimes(1)      // begun at the key: the window may lose the focus before the answer
    expect(t.row(0).textContent).toBe(type === 'cut' ? ' two' : 'one two')
    t.select(t.at(0, 'two', 0), t.at(0, 'two', 3))
    await vi.waitFor(() => expect(t.session.selectionCopy).toHaveBeenCalled())
    expect([t.written, t.edits]).toEqual([[], []])
    answer('one')
    await vi.waitFor(() => expect(t.written).toEqual(['one']))
    await t.settled()
    expect(t.clipboard.html).toEqual(['<p>copied</p>'])
    expect(t.session.selectionCopy).toHaveBeenCalledWith(0, 0, 0, 3, expect.anything())
    expect(t.edits).toEqual(type === 'copy' ? [] : [expect.objectContaining({ action: 'text', block: 0, offset: 0, length: 3, text: '' })])
  })
  it('nothing selected: the browser\'s; over paragraphs: the drawn letters at once, then the service\'s', async () => {
    const t = setUp(['<p>one</p>', '<p>two</p>'], ['one', 'two'])
    t.select(t.at(0, 'one', 1), t.at(0, 'one', 1))
    expect([keyed(t, 'copy'), keyed(t, 'cut')]).toEqual([undefined, undefined])
    t.select(t.at(0, 'one', 1), t.at(1, 'two', 2))
    expect(keyed(t, 'copy')).toEqual({ 'text/plain': 'netw' })
    await vi.waitFor(() => expect(t.written).toEqual(['copied']))
  })
  it('Ctrl+X inside one paragraph that is refused: nothing deleted, told; its text is on the clipboard, as VS Code\'s cut in a read-only editor leaves it', async () => {
    const t = two()
    t.select(t.at(0, 'more', 0), t.at(0, 'more', 4))
    expect(keyed(t, 'cut')).toEqual({ 'text/plain': 'more' })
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

describe('a cut over paragraphs the page draws', () => {
  const three = () => { const t = setUp(['<p>one</p>', '<p>two</p>', '<p>three</p>'], ['one', 'two', 'three']); t.select(t.at(0, 'one', 1), t.at(1, 'two', 2)); return t }
  const cutHtml = [0, 1, [{ kind: 'paragraph', html: '<p>oo</p>' }]]

  it('drawn at the press, before its text is read; the document changes once the clipboard holds it', async () => {
    const t = three(), order: string[] = []
    let written!: () => void
    t.session.selectionCopy.mockImplementation(async () => { order.push(`read, ${t.edits.length} edits`); return COPIED })
    t.clipboard.writeText.mockImplementation(async () => { order.push(`write, ${t.edits.length} edits`); await new Promise<void>((go) => { written = go }) })
    t.editor.cutSelection()
    expect(t.drawLocally.mock.calls).toEqual([cutHtml])
    await t.settled()
    expect([order, t.edits]).toEqual([['read, 0 edits', 'write, 0 edits'], []])
    written()
    await t.settled()
    expect(t.edits).toEqual([expect.objectContaining({ action: 'replace', block: 0, offset: 1, endBlock: 1, endOffset: 2, lines: [''] })])
  })

  for (const refusing of ['clipboard', 'service'] as const) it(`refused by the ${refusing}: nothing deleted, its text put back in the drawing with nothing else drawn again, told`, async () => {
    const t = three()
    if (refusing === 'clipboard') t.clipboard.writeText.mockRejectedValue(new Error('no clipboard'))
    else t.session.selectionCopy.mockRejectedValue(new Error('refused'))
    t.editor.cutSelection()
    await t.settled()
    expect([t.written, t.edits]).toEqual([[], []])
    expect(t.fastDocument.takeBackDrawn.mock.calls).toEqual([[0, 1, 0, { replaced: { offset: 1, endBlock: 0, endOffset: 1, lines: ['ne', 'tw'] } }]])
    expect(t.session.reloadAll).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  it('inside one paragraph, refused by the clipboard: drawn at the press, nothing deleted, its letters put back in the drawing, told', async () => {
    const t = three()
    t.clipboard.writeText.mockRejectedValue(new Error('no clipboard'))
    t.select(t.at(2, 'three', 1), t.at(2, 'three', 3))
    t.editor.cutSelection()
    expect(t.row(2).textContent).toBe('tee')
    await t.settled()
    expect([t.written, t.edits]).toEqual([[], []])
    expect(t.fastDocument.takeBackDrawn.mock.calls).toEqual([[2, 2, 2, { textChanges: [expect.objectContaining({ offset: 1, length: 0, text: 'hr' })] }]])
    expect(showToast).toHaveBeenCalledTimes(1)
  })

  it('skipped before its turn: no copy is under way any more, which the next paste would wait for', async () => {
    const t = three()
    t.session.edit.mockRejectedValueOnce(new Error('an earlier edit failed'))
    t.editor.cutSelection()
    expect(isCopyUnderWay()).toBe(true)
    await t.settled()
    expect([isCopyUnderWay(), t.written]).toEqual([false, []])
  })

  it('another window\'s edit made before its turn: what was selected is copied and goes, or nothing where its text changed', async () => {
    const moved = three()
    moved.others.push(() => moved.spliced(0, -1, 0, false))
    moved.editor.cutSelection()
    await moved.settled()
    expect(moved.session.selectionCopy).toHaveBeenCalledWith(1, 1, 2, 2, { cutOffset: 1, cutEndOffset: 2 })
    expect(moved.edits).toEqual([expect.objectContaining({ action: 'replace', block: 1, offset: 1, endBlock: 2, endOffset: 2 })])
    moved.host.remove()
    const changed = three()
    changed.others.push(() => changed.spliced(1, 1, 1, false))
    changed.editor.cutSelection()
    await changed.settled()
    expect([changed.written, changed.edits]).toEqual([[], []])
    expect(showToast).toHaveBeenCalled()
  })
})

describe('a cut the page does not draw, while another window edits', () => {
  // (not drawn: what the file says there is not known here)
  const four = () => { const t = setUp(['<p>zero</p>', '<p>one</p>', '<p>two</p>', '<p>three</p>'], ['zero', 'one', 'two', 'three']); t.session.knownText = () => undefined; return t }
  const start = (t: ReturnType<typeof setUp>) => { t.select(t.at(1, 'one', 1), t.at(2, 'two', 2)) }
  const waits = { 'its text is read': 'read', 'the clipboard is written': 'write', 'its delete waits its turn': 'turn' } as const
  /** `edit` runs while the cut waits at `at`. */
  const during = (t: ReturnType<typeof setUp>, at: typeof waits[keyof typeof waits], edit: () => void) => {
    if (at === 'read') t.session.selectionCopy.mockImplementationOnce(async () => { edit(); return { text: 'other', html: '' } })
    else if (at === 'write') t.clipboard.writeText.mockImplementationOnce(async (text: string) => { edit(); t.written.push(text) })
    else t.others.push(edit)
  }
  for (const [when, at] of Object.entries(waits)) {
    it(`a paragraph added above while ${when}: the selected text is what goes`, async () => {
      const t = four()
      start(t)
      during(t, at, () => t.addParagraph(0))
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
    t.editor.caretTo({ block: 0, offset: 0 })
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
    if (type === 'cut') expect(t.session.selectionCopy).toHaveBeenCalledWith(0, 0, 0, 0, { endPlacesBefore: ALL_PLACES, cutOffset: -1, cutEndOffset: -1 })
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
    if (way === 'refused') t.session.selectionCopy.mockRejectedValueOnce(new Error('refused'))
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
    t.session.selectionCopy.mockImplementationOnce(async () => {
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
    t.editor.caretTo({ block: 0, offset: 0 })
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
    t.editor.caretTo({ block: 0, offset: 0 })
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
    expect(t.session.selectionCopy).toHaveBeenCalledWith(0, 0, 1, 3, { cutOffset: -1, cutEndOffset: -1, endPlacesBefore: ALL_PLACES })
    expect(t.edits).toEqual([expect.objectContaining({ action: 'replace', offset: -1, endOffset: -1 })])
  })

  it('a copy begun after a link that is a page number alone leaves it out', async () => {
    const t = setUp(['<p>see <a href="#x"><span data-field="PAGEREF" contenteditable="false">#</span></a>now</p>', '<p>two</p>'], ['see now', 'two'])
    t.select(t.at(0, 'now', 0), t.at(1, 'two', 2))
    await t.editor.copySelection()
    t.select(t.at(0, 'see ', 4), t.at(1, 'two', 2))
    await t.editor.copySelection()
    expect(t.session.selectionCopy.mock.calls).toEqual([[0, 4, 1, 2, { placesBefore: ALL_PLACES }], [0, 4, 1, 2, { placesBefore: 0 }]])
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
    const t = refused ? setUp([LINKED, '<p>two</p>'], [LINKED_IN_FILE, 'two']) : setUp(['<p>one more</p>', '<p>two</p>'], ['one more', 'two'])
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // a caret still landing: its row comes in a later frame, so the keys wait
    t.editor.caretTo({ block: 0, offset: 0 })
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

it('keys waiting at close, their caret in a paragraph with such a link: not typed at the drawn place, counted and told', async () => {
  const t = setUp([LINKED, '<p>two</p>'], [LINKED_IN_FILE, 'two'])
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  t.editor.caretTo({ block: 0, offset: 'see Title  now'.length })
  t.host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true }))
  t.host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: 'y', bubbles: true, cancelable: true }))
  await t.editor.flush()
  await t.settled()
  expect(t.edits).toEqual([])
  expect(warned).toHaveBeenCalledWith(expect.stringContaining('2 key(s) typed while closing were dropped'))
  expect(showToast).toHaveBeenCalledTimes(1)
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

describe('a selection that ends at the start of a paragraph', () => {
  const open = (clicks: number) => {
    const t = setUp(['<p>one</p>', '<p>two</p>', '<p>three</p>'], ['one', 'two', 'three'])
    t.host.dispatchEvent(new MouseEvent('mousedown', { button: 0, detail: clicks, bubbles: true }))
    t.select(t.at(0, 'one'), t.at(1, 'two'))
    return t
  }

  it('a triple click\'s is the clicked paragraph alone', async () => {
    const t = open(3)
    t.editor.applyParagraphFormat(t.editor.captureFormatTarget(), { alignment: 'center' })
    await vi.waitFor(() => expect(t.edits).toHaveLength(1), 5000)
    expect(t.edits[0]).toMatchObject({ block: 0, offset: 0, endBlock: 0, endOffset: 3 })
  })

  it('any other takes that paragraph: a sort too', async () => {
    const t = open(1)
    t.editor.applyParagraphFormat(t.editor.captureFormatTarget(), { alignment: 'center' })
    await vi.waitFor(() => expect(t.edits).toHaveLength(1), 5000)
    expect(t.edits[0]).toMatchObject({ block: 0, endBlock: 1, endOffset: 0 })
    t.select(t.at(0, 'one'), t.at(1, 'two'))
    t.editor.sortParagraphs(t.editor.captureFormatTarget(), false)
    await vi.waitFor(() => expect(t.edits).toHaveLength(2), 5000)
    expect(t.edits[1]).toMatchObject({ action: 'sortParagraphs', block: 0, endBlock: 1 })
  })
})

describe('Enter with a look chosen at the caret', () => {
  const press = (t: ReturnType<typeof setUp>, type: string, data: string | null = null) => {
    const event = new InputEvent('beforeinput', { inputType: type, data, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'getTargetRanges', { value: () => [] })
    t.host.dispatchEvent(event)
    return event
  }
  const bolded = (offset: number, kind = 'paragraph', html = '<p>plain</p>') => {
    const t = setUp([html, '<p>next</p>'], ['plain', 'next'], [kind, 'paragraph'])
    t.select(t.at(0, 'plain', offset), t.at(0, 'plain', offset))
    t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
    return t
  }

  it.each([5, 2, 0])('goes with the Enter, in one edit, at %i', async (offset) => {
    const t = bolded(offset)
    expect(press(t, 'insertParagraph').defaultPrevented).toBe(true)
    await t.settled()
    expect(t.edits).toEqual([{ action: 'replace', block: 0, offset, endBlock: 0, endOffset: offset, lines: ['', ''], bold: true }])
    expect(t.session.drawLocally).not.toHaveBeenCalled()
  })

  it('in a table cell too', async () => {
    const t = bolded(5, 'table', '<table><tbody><tr><td><p>plain</p></td></tr></tbody></table>')
    press(t, 'insertParagraph')
    await t.settled()
    expect(t.edits).toEqual([expect.objectContaining({ action: 'replace', block: 0, endBlock: 0, lines: ['', ''], bold: true })])
  })

  it('is gone once the caret is elsewhere', async () => {
    const t = bolded(5)
    t.select(t.at(0, 'plain', 1), t.at(0, 'plain', 1))
    press(t, 'insertParagraph')
    await t.settled()
    expect(t.edits.length).toBe(1)
    expect(t.edits[0]).not.toHaveProperty('bold')
  })
})

/** What a paste pressed now takes of a copy of ours, the clipboard holding what the last event put there; null: the clipboard as it is. */
const comingNow = (put: Record<string, string> = {}) => copyUnderWay({ text: put['text/plain'] ?? '', id: put[COPY_ID_TYPE] ?? '' })
/** Ctrl+C, and what it put on the clipboard itself. */
const copyKey = (t: ReturnType<typeof setUp>) => {
  const put: Record<string, string> = {}
  t.host.dispatchEvent(Object.assign(new Event('copy', { bubbles: true, cancelable: true }), { clipboardData: { setData: (kind: string, text: string) => { put[kind] = text } } }))
  return put
}

it('a copy that waits behind a caret still landing: a paste pressed behind it is told what it copies, one after it has the clipboard', async () => {
  const t = setUp(['<p>one more</p>', '<p>two</p>'], ['one more', 'two'])
  t.select(t.at(0, 'more', 2), t.at(1, 'two', 1))
  t.editor.caretTo({ block: 0, offset: 1 })
  const put = copyKey(t), coming = comingNow(put)
  expect([put, coming !== null, t.written]).toEqual([{}, true, []])      // (the clipboard stays as it was: maybe nothing is selected in its turn)
  await t.settled()      // (nothing is selected where the caret lands: what a paste has then is the clipboard as it was)
  expect([await coming, comingNow(), t.written]).toEqual([null, null, []])
  t.select(t.at(0, 'more', 2), t.at(1, 'two', 1))
  const next = comingNow(copyKey(t))
  await t.settled()
  expect([await next, comingNow(), t.written]).toEqual([COPIED, null, ['copied']])
})

for (const type of ['copy', 'cut'] as const) it(`all selected and a ${type} the service refuses: the clipboard as it was, told, nothing deleted; a paste behind it takes what is there`, async () => {
  const t = setUp(['<p>one more</p>', '<p>two</p>'], ['one more', 'two']), put: Record<string, string> = {}
  t.session.selectionCopy.mockRejectedValue(new Error('refused'))
  t.editor.selectAll()
  t.host.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clipboardData: { setData: (kind: string, text: string) => { put[kind] = text } } }))
  const coming = comingNow()
  expect([put, coming !== null]).toEqual([{}, true])
  await t.settled()
  expect([await coming, comingNow(), t.written, t.edits]).toEqual([null, null, [], []])
  expect(showToast).toHaveBeenCalledTimes(1)
})

it('two copies one behind the other, the second of nothing: the first is on the clipboard, and what a paste behind both takes', async () => {
  const t = setUp(['<p>one more</p>', '<p>two</p>'], ['one more', 'two'])
  t.select(t.at(0, 'more', 2), t.at(1, 'two', 1))
  copyKey(t)
  t.editor.caretTo({ block: 0, offset: 1 })
  copyKey(t)
  const coming = comingNow()
  await t.settled()
  expect([await coming, t.written]).toEqual([COPIED, ['copied']])
})

it('a copy over paragraphs, a click, a copy at the bare caret, a paste: the first copy is on the clipboard, and is what is pasted', async () => {
  const t = setUp(['<p>one more</p>', '<p>two</p>'], ['one more', 'two'])
  t.select(t.at(0, 'more', 2), t.at(1, 'two', 1))
  const put = copyKey(t)
  t.select(t.at(1, 'two', 2), t.at(1, 'two', 2))
  expect(copyKey(t)).toEqual({})
  const coming = comingNow(put)
  expect(coming).not.toBeNull()
  await t.settled()
  expect([await coming, t.written]).toEqual([COPIED, ['copied']])
})

describe('Ctrl+Left / Right with letters selected', () => {
  it.each([['ArrowRight', [4, 5], 7], ['ArrowRight', [5, 4], 7], ['ArrowLeft', [5, 6], 4], ['ArrowLeft', [9, 5], 4]] as const)('%s, %j selected: the word\'s own edge from the end that moves, not the browser\'s step', (key, [from, to], caret) => {
    const t = setUp(['<p>one two three</p>'], ['one two three'])
    t.select(t.at(0, 'one', from), t.at(0, 'one', to))
    const event = new KeyboardEvent('keydown', { key, code: key, ctrlKey: true, bubbles: true, cancelable: true })
    t.host.dispatchEvent(event)
    const { anchorOffset, isCollapsed } = getSelection()!
    expect([event.defaultPrevented, isCollapsed, anchorOffset]).toEqual([true, true, caret])
  })
})

describe('Ctrl+S behind a letter that waits', () => {
  it('its paragraph\'s text not known yet: the save comes after the letter', async () => {
    const t = setUp(['<p>one</p>'], ['one'])
    t.session.knownText = () => undefined
    let saved: unknown[] | null = null
    t.session.save.mockImplementation(async (ready?: Promise<unknown>) => { await ready; saved = [...t.edits] })
    t.select(t.at(0, 'one', 3), t.at(0, 'one', 3))
    document.dispatchEvent(new Event('selectionchange'))
    t.host.dispatchEvent(Object.assign(new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', bubbles: true, cancelable: true }), { getTargetRanges: () => [] }))
    t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))
    await t.settled()
    expect(t.edits).toEqual([expect.objectContaining({ action: 'text', text: 'x', offset: 3 })])
    expect(saved).toEqual(t.edits)
    expect(t.session.save).toHaveBeenCalledTimes(1)
  })
})

describe('the file opened again (another program wrote it, the service was started anew)', () => {
  const WAS = ['one', 'two', 'three words', 'four', 'five']
  /** The caret behind "thr", then the file is `now`: where it is after, or null. */
  const after = async (now: string[], was = WAS, at = 2) => {
    const t = setUp(was.map((text) => `<p>${text}</p>`), [...was])
    t.select(t.at(at, was[at]!, 3), t.at(at, was[at]!, 3))
    document.dispatchEvent(new Event('selectionchange'))
    await t.openAgain(now)
    const { anchorNode, anchorOffset } = getSelection()!
    return anchorNode instanceof Text && t.host.contains(anchorNode) ? `${anchorNode.data.slice(0, anchorOffset)}|${anchorNode.data.slice(anchorOffset)}` : null
  }
  it.each([
    ['as it was', WAS, 'thr|ee words'], ['a paragraph right above', ['one', 'two', 'new', 'three words', 'four', 'five'], 'thr|ee words'], ['one at the start', ['new', ...WAS], 'thr|ee words'],
    ['one below', [...WAS, 'new'], 'thr|ee words'], ['one gone above', WAS.slice(1), 'thr|ee words'], ['its own words changed', ['one', 'two', 'my three words', 'four', 'five'], 'my thr|ee words'],
    ['its paragraph gone', ['one', 'two', 'four', 'five'], null], ['its paragraph gone, the next one like the one before that', ['one', 'two', 'four', 'four', 'five'], null, ['one', 'two', 'three words', 'four', 'four', 'five']], ['paragraphs above and below', ['new', ...WAS, 'new'], 'thr|ee words'], ['another file altogether', ['a', 'b', 'c', 'd', 'e'], null],
  ])('%s', async (_, now, caret, was = WAS) => expect(await after(now, was as string[])).toBe(caret))
  it('one of many alike, one more put in among them: by what is the same from the start (modelService.ts _computeEdits: the common start goes first)', async () => {
    expect(await after(['same', 'same', 'same', 'same', 'same', 'same'], ['same', 'same', 'same', 'same', 'same'])).toBe('sam|e')
  })
})

describe('a key whose place is not known in the file opened again is refused: whatever else was pressed before the user puts a caret is refused with it', () => {
  const input = (t: ReturnType<typeof setUp>, inputType: string, data: string | null = null) => { t.host.dispatchEvent(Object.assign(new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true }), { getTargetRanges: () => [] })) }
  const KINDS: Record<string, (t: ReturnType<typeof setUp>) => void> = {
    'a letter': (t) => input(t, 'insertText', 'y'),
    'Enter': (t) => input(t, 'insertParagraph'),
    'Backspace': (t) => input(t, 'deleteContentBackward'),
    'Delete': (t) => input(t, 'deleteContentForward'),
    'a word deleted': (t) => input(t, 'deleteWordBackward'),
    'a paste': (t) => void t.editor.pasteContent(['P']),
    'a paste of lines': (t) => void t.editor.pasteContent(['P', 'Q']),
    'centred': (t) => void t.editor.applyParagraphFormat(t.editor.captureFormatTarget(), { alignment: 'center' } as never),
    'undo': (t) => { t.host.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true })) },
  }
  const NOW = ['one', '', '', 'three']
  it.each(Object.keys(KINDS).flatMap((kind) => [[kind, true], [kind, false]] as const))('%s (refused before it: %s)', async (kind, isRefused) => {
    const t = setUp(NOW.map((text) => `<p>${text}</p>`), [...NOW])
    t.select([t.row(2).querySelector('p')!, 0], [t.row(2).querySelector('p')!, 0])
    document.dispatchEvent(new Event('selectionchange'))
    await t.openAgain(NOW)
    let answer!: () => void
    const answered = new Promise<void>((resolve) => { answer = resolve })
    const make = t.session.edit.getMockImplementation()!
    t.session.edit.mockImplementationOnce(async (...asked: unknown[]) => {
      await answered
      if (!isRefused) return make(...asked as Parameters<typeof make>)
      ;(asked.find((one, at) => at > 1 && typeof one === 'function') as () => unknown)()
      t.placeLost()
      throw new FastDocViewPlaceChanged('')
    })
    void t.editor.pasteContent(['X'])
    KINDS[kind]!(t)
    await t.settled()
    expect(t.edits).toEqual([])
    answer()
    await t.settled()
    await t.settled()
    if (!isRefused) return expect(t.edits.length).toBeGreaterThan(1)
    expect(t.edits).toEqual([])
    // the user puts a caret: made again
    t.row(0).dispatchEvent(new Event('pointerdown', { bubbles: true }))
    t.select(t.at(0, 'one', 1), t.at(0, 'one', 1))
    document.dispatchEvent(new Event('selectionchange'))
    window.dispatchEvent(new Event('pointerup'))
    void t.editor.pasteContent(['z'])
    await vi.waitFor(() => expect(t.edits.length).toBe(1), 2000)
  })
})

describe('undo and redo after a key was refused and told, its place not known', () => {
  const press = (t: ReturnType<typeof setUp>, code: string) => t.host.dispatchEvent(new KeyboardEvent('keydown', { key: code.slice(3).toLowerCase(), code, ctrlKey: true, bubbles: true, cancelable: true }))
  it.each([['KeyZ', 'undo'], ['KeyY', 'redo']])('%s is made, no caret put before it, and what is pressed behind it goes where it leaves the caret', async (code, action) => {
    const t = setUp(['<p>one</p>', '<p>two</p>'], ['one', 'two'])
    t.select(t.at(1, 'two', 1), t.at(1, 'two', 1))
    document.dispatchEvent(new Event('selectionchange'))
    await t.openAgain(['one', 'two'])
    t.session.edit.mockImplementationOnce(async (...asked: unknown[]) => {
      ;(asked.find((one, at) => at > 1 && typeof one === 'function') as () => unknown)()
      t.placeLost()
      throw new FastDocViewPlaceChanged('')
    })
    void t.editor.pasteContent(['X'])
    await vi.waitFor(() => expect(showToast).toHaveBeenCalled())
    void t.editor.pasteContent(['Y'])
    await t.settled()
    expect(t.edits).toEqual([])
    const make = t.session.edit.getMockImplementation()!
    t.session.edit.mockImplementationOnce(async (...asked) => ({ ...await make(...asked), caretBlock: 0, caretOffset: 2 }))
    press(t, code)
    void t.editor.pasteContent(['Z'])
    await vi.waitFor(() => expect(t.edits.map((edit) => [edit.action, edit.block, edit.offset])).toEqual([[action, undefined, undefined], ['text', 0, 2]]), 2000)
  })
})

describe('a command on what is selected (commandInTurn)', () => {
  const type = (t: ReturnType<typeof setUp>, data: string) => t.host.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data, bubbles: true, cancelable: true }))
  /** The next edit is on its way till it is answered: made, or refused. */
  const held = (t: ReturnType<typeof setUp>) => {
    const make = t.session.edit.getMockImplementation()!
    let answer!: (refusal: Error | null) => void
    const answered = new Promise<Error | null>((resolve) => { answer = resolve })
    t.session.edit.mockImplementationOnce(async (...asked) => {
      const refusal = await answered
      if (refusal) throw refusal
      return make(...asked)
    })
    return answer
  }
  const opened = () => {
    const t = setUp(['<p>one more</p>', '<p>two</p>'], ['one more', 'two'])
    t.select(t.at(0, 'one', 1), t.at(0, 'one', 1))
    document.dispatchEvent(new Event('selectionchange'))
    return t
  }

  it('nothing waits: made in the key', () => {
    const t = opened(), command = vi.fn()
    t.editor.commandInTurn(command)
    expect(command).toHaveBeenCalledTimes(1)
  })

  it('behind an edit that moves the caret, in order with the keys typed before and after it', async () => {
    const t = opened(), answer = held(t), made: string[] = []
    void t.editor.pasteContent(['X'])
    t.editor.commandInTurn(() => made.push(`first behind ${t.edits.map(({ text }) => text)}`))
    type(t, 'y')
    t.editor.commandInTurn(() => made.push(`second behind ${t.edits.map(({ text }) => text)}`))
    await t.settled()
    expect(made).toEqual([])
    answer(null)
    await vi.waitFor(() => expect(made).toEqual(['first behind X', 'second behind X,y']), 3000)
  })

  it('behind a format, which leaves what is selected: made in the key', async () => {
    const t = opened(), command = vi.fn()
    t.select(t.at(0, 'one', 0), t.at(0, 'one', 3))
    const answer = held(t)
    t.editor.applyRunFormat(t.editor.captureFormatTarget(), { bold: true })
    t.editor.commandInTurn(command)
    expect(command).toHaveBeenCalledTimes(1)
    answer(null)
    await t.settled()
  })

  it('behind an edit that is refused, the text as it was: made', async () => {
    const t = opened(), command = vi.fn(), answer = held(t)
    void t.editor.pasteContent(['X'])
    t.editor.commandInTurn(command)
    answer(new RefusedEdit())
    await vi.waitFor(() => expect(command).toHaveBeenCalledTimes(1), 3000)
    expect([t.edits, showToast.mock.calls.length]).toEqual([[], 1])
  })

  it('behind an edit whose text another view changed: what is selected then is not what was meant, so not made, and told', async () => {
    const t = opened(), command = vi.fn(), answer = held(t)
    void t.editor.pasteContent(['X'])
    t.editor.commandInTurn(command)
    answer(new FastDocViewTextChanged())
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(2), 3000)      // (the edit's own message, and the command's)
    await t.settled()
    expect([command.mock.calls.length, t.edits]).toEqual([0, []])
  })
})
