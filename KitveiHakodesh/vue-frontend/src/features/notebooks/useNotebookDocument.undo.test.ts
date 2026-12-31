// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const edit = vi.hoisted(() => vi.fn())
const noted = vi.hoisted(() => vi.fn())
const paragraphRead = vi.hoisted(() => vi.fn())
vi.mock('@/webview-host/notebooksApi', async (original) => ({ ...await original<object>(), fastDocViewEdit: edit, fastDocViewParagraphText: paragraphRead, fastDocViewEditHistory: async () => ({ undo: [], redo: [] }), fastDocViewSaveEdits: vi.fn() }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: false }) }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => ({ documentId: 'one', summary: { documentId: 'one', blockCount: 100, version: 0 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), tellsChanges: vi.fn(), noteContentChanged: noted })),
}))

import { useNotebookDocument } from './useNotebookDocument'

afterEach(() => { edit.mockReset(); noted.mockReset(); paragraphRead.mockReset() })

/** What the open copy's views are told when the service answers an undo with `answer`. */
async function toldOnUndo(answer: object, madeBy?: string) {
  edit.mockImplementation(async (_id: string, action: { action: string }) => ({ blockCount: 100, version: 0, hasEdits: true, recovered: false, droppedEdits: false, ...(action.action === 'undo' ? answer : {}) }))
  const notebook = useNotebookDocument()
  await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath: 'undo.docx' })
  noted.mockClear()
  await notebook.edit({ action: 'undo' }, undefined, madeBy)
  const told = noted.mock.calls.map(([change]) => JSON.parse(JSON.stringify(change)))
  await notebook.close()
  return told
}

describe('an undo tells the views the blocks it changed', () => {
  it('a joined paragraph: its range, not the whole document', async () => {
    const told = await toldOnUndo({ blockCount: 99, blocksChanged: [{ first: 40, oldLast: 41, newLast: 40, isWhole: false }] })
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ kind: 'blocks', first: 40, oldLast: 41, newLast: 40 })
    expect(told[0].reach).toEqual({})
  })
  it('over paragraphs: those its text is of, with the places in it, and the one beside that is drawn otherwise', async () => {
    const [told] = await toldOnUndo({ blockCount: 99, blocksChanged: [{ first: 39, oldLast: 41, newLast: 40, isWhole: false }],
      stepText: [{ block: 40, offset: 2, endBlock: 41, endOffset: 0, text: '', lines: 1, placesBefore: 1, endPlacesBefore: 0, things: 0 }] })
    expect(told).toMatchObject({ first: 40, oldLast: 41, newLast: 40, reach: { beside: [39, 39] }, replaced: { offset: 2, endBlock: 41, endOffset: 0, lines: [''], placesBefore: 1 } })
    expect(told.isTextUnknown).toBeUndefined()
  })
  it('over cells of a table: a change for each cell; at several places: to be read', async () => {
    const cell = (offset: number) => ({ block: 40, offset, endBlock: 40, endOffset: offset + 1, text: 'x', lines: 1, placesBefore: 0, endPlacesBefore: 1, things: 0 })
    const blocksChanged = [{ first: 40, oldLast: 40, newLast: 40, isWhole: false }]
    const [told] = await toldOnUndo({ blocksChanged, stepText: [cell(1), cell(5)] })
    expect(told).toMatchObject({ textChanges: 'none', changeIn: { block: 40, changes: [{ offset: 1, length: 1, endPlacesBefore: 1 }, { offset: 5, length: 1 }] } })
    expect((await toldOnUndo({ blocksChanged, stepText: null }))[0]).toMatchObject({ isTextUnknown: true })
  })
  it('several steps, a numbered note among them: each range, and where the numbers change from', async () => {
    const told = await toldOnUndo({ blockCount: 100, blocksChanged: [
      { first: 70, oldLast: 71, newLast: 70, isWhole: false }, { first: 5, oldLast: 5, newLast: 6, notesFrom: 7, isReadElsewhere: true, isWhole: false }] })
    expect(told.map((one) => [one.kind, one.first, one.oldLast, one.newLast, one.reach])).toEqual([['blocks', 70, 71, 70, {}], ['blocks', 5, 5, 6, { notesFrom: 7, isReadElsewhere: true }]])
  })
  it('a style, or counts that do not add up: the whole document', async () => {
    expect((await toldOnUndo({ blocksChanged: [{ first: 0, oldLast: 99, newLast: 99, isWhole: true }] })).map((one) => one.kind)).toEqual(['all', 'headers'])
    expect((await toldOnUndo({ blockCount: 98, blocksChanged: [{ first: 40, oldLast: 41, newLast: 40, isWhole: false }] })).map((one) => one.kind)).toEqual(['all', 'headers'])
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
    await Promise.all([first, notebook.edit(typed, { text: '1234x', origin: {} }, {}, () => isMoved ? { ...typed, offset: 7 } : typed)])
    expect(noted.mock.calls[0]![0]).toMatchObject({ kind: 'blocks', first: 3, oldLast: 3, newLast: 3, textChanges: [{ offset: 0, length: 0, text: 'abc' }] })
    expect(edit.mock.calls.filter(([, action]) => action.action === 'text').map(([, action]) => [action.action, action.offset])).toEqual([['text', 0], ['text', 7]])
    expect(notebook.knownText(3)).toBeUndefined()      // the text it was sent with lacks the other view's
    await notebook.close()
  })
  it('over cells: told cell by cell, as the file says, not as the action does', async () => {
    const notebook = useNotebookDocument(), textChanges = [{ offset: 0, length: 2, text: '' }, { offset: 6, length: 2, text: '' }]
    edit.mockImplementation(answered)
    await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath: 'cells.docx' })
    noted.mockClear()
    edit.mockImplementationOnce(async (id, action) => ({ ...await answered(id, action), isOfCells: true, textChanges }))
    await notebook.edit({ action: 'text', block: 3, offset: 0, length: 6, text: '', ofSelection: true }, undefined, {})
    expect(noted.mock.calls[0]![0]).toMatchObject({ kind: 'blocks', first: 3, oldLast: 3, newLast: 3, textChanges })
    // a table pasted over them
    noted.mockClear()
    edit.mockImplementationOnce(async (id, action) => ({ ...await answered(id, action), isOfCells: true, textChanges, blocksChanged: [{ first: 3, oldLast: 3, newLast: 3, isWhole: false }] }))
    await notebook.edit({ action: 'pasteTable', block: 3, offset: 0, endBlock: 3, endOffset: 6, table: { rows: [], widths: [] } as never }, undefined, {})
    expect(noted.mock.calls[0]![0]).toMatchObject({ kind: 'blocks', first: 3, oldLast: 3, newLast: 3, textChanges })
    await notebook.close()
  })
  for (const [what, others, read, isMade] of [
    ['above its paragraph', { action: 'split', block: 1, offset: 2 }, ['1234'], true],
    ['above its paragraph, another text there now', { action: 'split', block: 1, offset: 2 }, ['other'], false],
    ['in its paragraph, before all of its text', { action: 'split', block: 3, offset: 0 }, ['1234'], true],
    ['in its paragraph, between its letters, where it reads as it did before', { action: 'split', block: 3, offset: 1 }, ['1234'], false],
  ] as const)
    it(`the file opened again then, the other's Enter ${what}: ${isMade ? 'made where its paragraph is' : 'not made'}`, async () => {
      let isGone = false
      edit.mockImplementation(async (_id: string, action: { action: string }) => {
        if (action.action === 'text' && isGone) { isGone = false; throw new Error('FastDocViewSourceChanged: the file changed') }
        return { blockCount: action.action === 'split' ? 101 : 100, hasEdits: false, recovered: false, droppedEdits: false }
      })
      paragraphRead.mockImplementation(async () => read[0])
      const notebook = useNotebookDocument(), other = useNotebookDocument()
      for (const one of [notebook, other]) await one.load({ folder: '', categoryPath: [], title: 'x', filePath: 'again.docx' })
      edit.mockClear()
      const typed = { action: 'text', block: 3, offset: 4, length: 0, text: 'x' } as const, moved = { ...typed, block: 4 }
      const first = other.edit(others, undefined, {})
      const mine = notebook.edit(typed, { text: '1234x', origin: {} }, {}, () => moved).then(() => true, () => false)
      isGone = true
      await first
      expect(await mine).toBe(isMade)
      const sent = edit.mock.calls.map(([, action]) => action).filter((action) => action.action === 'text')
      expect(sent).toEqual(isMade ? [moved, moved] : [moved])
      if (isMade) expect(paragraphRead.mock.calls.map(([, block]) => block)).toEqual([4])
      await notebook.close()
      await other.close()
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

it('the whole document changed: by the view that asked, unless an edit not told came between', async () => {
  const style = { blocksChanged: [{ first: 0, oldLast: 99, newLast: 99, isWhole: true }] }
  expect((await toldOnUndo({ ...style, version: 1 }, 'view'))[0]).toMatchObject({ kind: 'all', version: 1, madeBy: 'view' })
  const missed = (await toldOnUndo({ ...style, version: 2 }, 'view'))[0]
  expect(missed).toMatchObject({ kind: 'all', version: 2 })
  expect(missed.madeBy).toBeUndefined()
})

describe('an edit tells the views what the file says it changed', () => {
  type Edit = Parameters<ReturnType<typeof useNotebookDocument>['edit']>[0]
  const letter: Edit = { action: 'text', block: 40, offset: 0, length: 0, text: 'x' }
  const numbers = (first: number, end: number) => [{ list: 1, levels: 1, first, end }]
  async function toldOnEdit(answer: object, drawn?: { text: string; origin: string }, made: Edit = letter) {
    edit.mockImplementation(async (_id: string, action: { action: string }) => ({ blockCount: 100, hasEdits: true, recovered: false, droppedEdits: false, ...(action.action === made.action ? answer : {}) }))
    const notebook = useNotebookDocument()
    await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath: 'letter.docx' })
    noted.mockClear()
    await notebook.edit(made, drawn)
    const told = noted.mock.calls.map(([change]) => JSON.parse(JSON.stringify(change)))
    await notebook.close()
    return told
  }
  it('the first letter of a list paragraph that ends a section, drawn by the view or not: the list\'s numbers after it', async () => {
    for (const drawn of [undefined, { text: 'x', origin: 'view' }]) {
      const told = await toldOnEdit({ blocksChanged: [{ first: 40, oldLast: 40, newLast: 40, renumbered: numbers(41, 90), isWhole: false }] }, drawn)
      expect(told).toHaveLength(1)
      expect(told[0]).toMatchObject({ kind: 'blocks', first: 40, oldLast: 40, newLast: 40, reach: { renumbered: numbers(41, 90) } })
    }
  })
  it('drawn by the view, the blocks beside it look otherwise too: the typed block, the others named', async () => {
    const told = await toldOnEdit({ blocksChanged: [{ first: 39, oldLast: 42, newLast: 42, isWhole: false }] }, { text: 'x', origin: 'view' })
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ first: 40, oldLast: 40, newLast: 40, reach: { beside: [39, 39, 41, 42] } })
  })
  it('a paste of lines: the blocks it made, so that the places after them move by it, and the one after that looks otherwise', async () => {
    const paste: Edit = { action: 'replace', block: 40, offset: 0, endBlock: 40, endOffset: 0, lines: ['a', 'b', 'c'] }
    const told = await toldOnEdit({ blockCount: 102, blocksChanged: [{ first: 40, oldLast: 41, newLast: 43, renumbered: numbers(44, 92), isReadElsewhere: true, isWhole: false }] }, undefined, paste)
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ first: 40, oldLast: 40, newLast: 42, reach: { renumbered: numbers(44, 92), isReadElsewhere: true, beside: [43, 43] } })
  })
  it('all formatting cleared, or paragraphs sorted: the blocks really changed', async () => {
    const edits: Edit[] = [
      { action: 'format', block: 40, offset: 0, endBlock: 45, endOffset: 3, clearFormat: true, resetParagraphs: true },
      { action: 'sortParagraphs', block: 40, endBlock: 45 },
    ]
    for (const made of edits) {
      const told = await toldOnEdit({ blocksChanged: [{ first: 41, oldLast: 43, newLast: 43, changedBlocks: [41, 41, 43, 43], renumbered: numbers(44, 90), isWhole: false }] }, undefined, made)
      expect(told).toHaveLength(1)
      expect(told[0]).toMatchObject({ kind: 'blocks', first: 41, oldLast: 43, newLast: 43, changedBlocks: [41, 41, 43, 43], reach: { renumbered: numbers(44, 90) } })
    }
  })
  it('a section or a style others are in: the whole document', async () => {
    expect((await toldOnEdit({ blocksChanged: [{ first: 0, oldLast: 99, newLast: 99, isWhole: true }] })).map((one) => one.kind)).toEqual(['all', 'headers'])
  })
  it('which headers the sections show, with the blocks holding their properties', async () => {
    const told = await toldOnEdit({ hasOtherHeaders: true, headerStories: [2], blocksChanged: [{ first: 5, oldLast: 5, newLast: 5, isWhole: false }] })
    expect(told.map((one) => [one.kind, one.stories, one.othersShown])).toEqual([['blocks', undefined, undefined], ['headers', [2], true]])
    // (the service does not know which changed)
    const [, unknown] = await toldOnEdit({ hasOtherHeaders: true, headerStories: null, blocksChanged: [] })
    expect(unknown).toMatchObject({ kind: 'headers', stories: null, othersShown: true })
    const [, typed] = await toldOnEdit({ headerStories: [2], blocksChanged: [] })
    expect(typed).toMatchObject({ kind: 'headers', stories: [2], othersShown: false })
  })
  it('an ordinary letter: its block alone', async () => {
    const [told] = await toldOnEdit({ blocksChanged: [{ first: 40, oldLast: 40, newLast: 40, renumbered: null, notesFrom: null, renumbersFrom: null, isReadElsewhere: false, isWhole: false }] })
    expect(told).toMatchObject({ first: 40, oldLast: 40, newLast: 40, reach: { isReadElsewhere: false } })
    expect(Object.keys(told.reach)).toEqual(['isReadElsewhere'])
  })
})
