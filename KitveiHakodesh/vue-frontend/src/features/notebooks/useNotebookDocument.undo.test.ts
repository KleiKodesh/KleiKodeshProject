// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const edit = vi.hoisted(() => vi.fn())
const noted = vi.hoisted(() => vi.fn())
const paragraphRead = vi.hoisted(() => vi.fn())
vi.mock('@/webview-host/notebooksApi', async (original) => ({ ...await original<object>(), fastDocViewEdit: edit, fastDocViewParagraphText: paragraphRead, fastDocViewSaveEdits: vi.fn() }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: false }) }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => ({ documentId: 'one', summary: { documentId: 'one', blockCount: 100 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), tellsChanges: vi.fn(), noteContentChanged: noted })),
}))

import { useNotebookDocument } from './useNotebookDocument'

afterEach(() => { edit.mockReset(); noted.mockReset(); paragraphRead.mockReset() })

/** What the open copy's views are told when the service answers an undo with `answer`. */
async function toldOnUndo(answer: object) {
  edit.mockImplementation(async (_id: string, action: { action: string }) => ({ blockCount: 100, hasEdits: true, recovered: false, droppedEdits: false, ...(action.action === 'undo' ? answer : {}) }))
  const notebook = useNotebookDocument()
  await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath: 'undo.docx' })
  noted.mockClear()
  await notebook.edit({ action: 'undo' })
  const told = noted.mock.calls.map(([change]) => JSON.parse(JSON.stringify(change)))
  await notebook.close()
  return told
}

describe('an undo tells the views the blocks it changed', () => {
  it('a joined paragraph: its range, not the whole document', async () => {
    const told = await toldOnUndo({ blockCount: 99, blocksChanged: [{ first: 40, oldLast: 41, newLast: 40, isWhole: false }] })
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ kind: 'blocks', first: 40, oldLast: 41, newLast: 40 })
    expect(told[0].renumbersFrom).toBeUndefined()
  })
  it('several steps, a numbered note among them: each range, and where the numbers change from', async () => {
    const told = await toldOnUndo({ blockCount: 100, blocksChanged: [
      { first: 70, oldLast: 71, newLast: 70, isWhole: false }, { first: 5, oldLast: 5, newLast: 6, renumbersFrom: 7, isWhole: false }] })
    expect(told.map((one) => [one.kind, one.first, one.oldLast, one.newLast, one.renumbersFrom])).toEqual([['blocks', 70, 71, 70, undefined], ['blocks', 5, 5, 6, 7]])
  })
  it('a style, or counts that do not add up: the whole document', async () => {
    expect((await toldOnUndo({ blocksChanged: [{ first: 0, oldLast: 99, newLast: 99, isWhole: true }] })).map((one) => one.kind)).toEqual(['all'])
    expect((await toldOnUndo({ blockCount: 98, blocksChanged: [{ first: 40, oldLast: 41, newLast: 40, isWhole: false }] })).map((one) => one.kind)).toEqual(['all'])
  })
})

describe("another view's edit made before an edit that waits its turn", () => {
  const answered = async (_id: string, action: { action: string }) => ({ blockCount: 100, hasEdits: true, recovered: false, droppedEdits: false, action })
  it('is told with what it did to the text, and the waiting edit is made as it is then', async () => {
    edit.mockImplementation(answered)
    const notebook = useNotebookDocument()
    await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath: 'behind.docx' })
    noted.mockClear()
    edit.mockClear()
    const typed = { action: 'text', block: 3, offset: 4, length: 0, text: 'x' } as const
    let isMoved = false
    noted.mockImplementationOnce(() => { isMoved = true })
    const first = notebook.edit({ action: 'text', block: 3, offset: 0, length: 0, text: 'abc' }, undefined, {})
    await Promise.all([first, notebook.edit(typed, { text: '1234x', origin: {} }, {}, (action) => isMoved ? { ...typed, offset: 7 } : action)])
    expect(noted.mock.calls[0]![0]).toMatchObject({ kind: 'blocks', first: 3, oldLast: 3, newLast: 3, textChange: { offset: 0, length: 0, text: 'abc' } })
    expect(edit.mock.calls.filter(([, action]) => action.action === 'text').map(([, action]) => [action.action, action.offset])).toEqual([['text', 0], ['text', 7]])
    expect(notebook.knownText(3)).toBeUndefined()      // the text it was sent with lacks the other view's
    await notebook.close()
  })
  it("both drawn in one paragraph, neither moved: neither view's text is taken for the file's", async () => {
    edit.mockImplementation(answered)
    const mine = useNotebookDocument(), other = useNotebookDocument()
    for (const one of [mine, other]) await one.load({ folder: '', categoryPath: [], title: 'x', filePath: 'both.docx' })
    await Promise.all([other.edit({ action: 'text', block: 3, offset: 4, length: 0, text: 'XY' }, { text: 'abcdXY', origin: {} }, {}),
      mine.edit({ action: 'text', block: 3, offset: 2, length: 0, text: 'Q' }, { text: 'abQcd', origin: {} }, {})])      // the file: abQcdXY
    expect(mine.knownText(3)).toBeUndefined()
    expect(other.knownText(3)).toBeUndefined()
    await mine.close()
    await other.close()
  })
  // the random probe's seeds 1, 5 and 75, two views: the older text stayed, and every key there was refused
  it('drawn while the other view reads the paragraph: the text read before it is not kept', async () => {
    edit.mockImplementation(answered)
    let answer!: (text: string) => void
    paragraphRead.mockImplementationOnce(() => new Promise<string>((resolve) => { answer = resolve }))
    const mine = useNotebookDocument(), other = useNotebookDocument()
    for (const one of [mine, other]) await one.load({ folder: '', categoryPath: [], title: 'x', filePath: 'read.docx' })
    const read = mine.paragraphText(3)
    await vi.waitFor(() => expect(paragraphRead).toHaveBeenCalled())
    const drawn = other.edit({ action: 'text', block: 3, offset: 0, length: 0, text: 'XY' }, { text: 'XYabcd', origin: {} }, {})
    answer('abcd')
    expect(await read).toBe('abcd')
    await drawn
    expect(mine.knownText(3)).toBe('XYabcd')
    await mine.close()
    await other.close()
  })
  it('asked for before letters were drawn and read after: not kept; a text an edit not drawn waits to change is asked again', async () => {
    edit.mockImplementation(answered)
    paragraphRead.mockImplementation(async () => 'abcd')
    const mine = useNotebookDocument(), other = useNotebookDocument()
    for (const one of [mine, other]) await one.load({ folder: '', categoryPath: [], title: 'x', filePath: 'asked.docx' })
    const first = other.edit({ action: 'text', block: 5, offset: 0, length: 0, text: 'z' }, undefined, {})
    const read = mine.paragraphText(3)      // behind that edit
    const typed = mine.edit({ action: 'text', block: 3, offset: 4, length: 0, text: 'x' }, { text: 'abcdx', origin: {} }, {})
    await Promise.all([first, read, typed])
    expect(mine.knownText(3)).not.toBe('abcd')
    await mine.paragraphText(4)
    expect(mine.knownText(4)).toBe('abcd')
    const waits = mine.edit({ action: 'text', block: 4, offset: 0, length: 1, text: '' }, undefined, {})
    expect(mine.knownText(4)).toBeUndefined()
    await waits
    await mine.close()
    await other.close()
  })
  it('an Enter, a join and a replace over paragraphs say where they were made', async () => {
    edit.mockImplementation(async (_id: string, action: { action: string }) => ({ blockCount: action.action === 'split' ? 101 : 100, caretOffset: 7, hasEdits: true, recovered: false, droppedEdits: false }))
    const notebook = useNotebookDocument()
    await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath: 'where.docx' })
    noted.mockClear()
    await notebook.edit({ action: 'split', block: 3, offset: 2 }, { origin: {} })
    await notebook.edit({ action: 'join', block: 3 }, { origin: {} })
    await notebook.edit({ action: 'replace', block: 3, offset: 1, endBlock: 4, endOffset: 2, lines: ['a', 'b'] }, { origin: {} })
    expect(noted.mock.calls.map(([change]) => change.replaced)).toEqual([
      { offset: 2, endBlock: 3, endOffset: 2, lines: ['', ''] }, { offset: 7, endBlock: 4, endOffset: 0, lines: [''] }, { offset: 1, endBlock: 4, endOffset: 2, lines: ['a', 'b'] }])
    await notebook.close()
  })
  it('its place lost: refused, the edit is not sent to the service', async () => {
    edit.mockImplementation(answered)
    const notebook = useNotebookDocument()
    await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath: 'lost.docx' })
    edit.mockClear()
    await expect(notebook.edit({ action: 'text', block: 3, offset: 4, length: 0, text: 'x' }, undefined, {}, () => { throw new Error('lost') })).rejects.toThrow('lost')
    expect(edit.mock.calls.map(([, action]) => action)).toEqual([{ action: 'flush' }])      // asked whether the refused edit changed the file (tellIfChanged)
    await notebook.close()
  })
})

describe('an edit in place tells the views where the numbers change', () => {
  type Edit = Parameters<ReturnType<typeof useNotebookDocument>['edit']>[0]
  const letter: Edit = { action: 'text', block: 40, offset: 0, length: 0, text: 'x' }
  async function toldOnEdit(answer: object, drawn?: { text: string; origin: string }, made: Edit = letter) {
    edit.mockImplementation(async (_id: string, action: { action: string }) => ({ blockCount: 100, hasEdits: true, recovered: false, droppedEdits: false, ...(action.action === made.action ? answer : {}) }))
    const notebook = useNotebookDocument()
    await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath: 'letter.docx' })
    noted.mockClear()
    await notebook.edit(made, drawn)
    const told = noted.mock.calls.map(([change]) => change)
    await notebook.close()
    return told
  }
  it('the first letter of a list paragraph that ends a section, drawn by the view or not', async () => {
    for (const drawn of [undefined, { text: 'x', origin: 'view' }]) {
      const told = await toldOnEdit({ renumbersFrom: 41 }, drawn)
      expect(told).toHaveLength(1)
      expect(told[0]).toMatchObject({ kind: 'blocks', first: 40, oldLast: 40, newLast: 40, renumbersFrom: 41 })
    }
  })
  it('all formatting cleared, or paragraphs sorted: where the file says', async () => {
    const edits: Edit[] = [
      { action: 'format', block: 40, offset: 0, endBlock: 41, endOffset: 3, clearFormat: true, resetParagraphs: true },
      { action: 'sortParagraphs', block: 40, endBlock: 41 },
    ]
    for (const made of edits) {
      const told = await toldOnEdit({ renumbersFrom: 42 }, undefined, made)
      expect(told).toHaveLength(1)
      expect(told[0]).toMatchObject({ kind: 'blocks', first: 40, oldLast: 41, newLast: 41, renumbersFrom: 42 })
    }
  })
  it('an ordinary letter: no numbers (the service answers null)', async () => {
    expect((await toldOnEdit({ renumbersFrom: null }))[0].renumbersFrom).toBeUndefined()
  })
})
