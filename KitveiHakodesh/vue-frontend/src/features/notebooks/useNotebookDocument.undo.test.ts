// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const edit = vi.hoisted(() => vi.fn())
const noted = vi.hoisted(() => vi.fn())
vi.mock('@/webview-host/notebooksApi', async (original) => ({ ...await original<object>(), fastDocViewEdit: edit, fastDocViewEditHistory: async () => ({ undo: [], redo: [] }), fastDocViewSaveEdits: vi.fn() }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: false }) }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => ({ documentId: 'one', summary: { documentId: 'one', blockCount: 100, version: 0 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), tellsChanges: vi.fn(), noteContentChanged: noted })),
}))

import { useNotebookDocument } from './useNotebookDocument'

afterEach(() => { edit.mockReset(); noted.mockReset() })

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
  it('several steps, a numbered note among them: each range, and where the numbers change from', async () => {
    const told = await toldOnUndo({ blockCount: 100, blocksChanged: [
      { first: 70, oldLast: 71, newLast: 70, isWhole: false }, { first: 5, oldLast: 5, newLast: 6, notesFrom: 7, isReadElsewhere: true, isWhole: false }] })
    expect(told.map((one) => [one.kind, one.first, one.oldLast, one.newLast, one.reach])).toEqual([['blocks', 70, 71, 70, {}], ['blocks', 5, 5, 6, { notesFrom: 7, isReadElsewhere: true }]])
  })
  it('a style, or counts that do not add up: the whole document', async () => {
    expect((await toldOnUndo({ blocksChanged: [{ first: 0, oldLast: 99, newLast: 99, isWhole: true }] })).map((one) => one.kind)).toEqual(['all'])
    expect((await toldOnUndo({ blockCount: 98, blocksChanged: [{ first: 40, oldLast: 41, newLast: 40, isWhole: false }] })).map((one) => one.kind)).toEqual(['all'])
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
    expect((await toldOnEdit({ blocksChanged: [{ first: 0, oldLast: 99, newLast: 99, isWhole: true }] })).map((one) => one.kind)).toEqual(['all'])
  })
  it('an ordinary letter: its block alone', async () => {
    const [told] = await toldOnEdit({ blocksChanged: [{ first: 40, oldLast: 40, newLast: 40, renumbered: null, notesFrom: null, renumbersFrom: null, isReadElsewhere: false, isWhole: false }] })
    expect(told).toMatchObject({ first: 40, oldLast: 40, newLast: 40, reach: { isReadElsewhere: false } })
    expect(Object.keys(told.reach)).toEqual(['isReadElsewhere'])
  })
})
