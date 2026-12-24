// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const edit = vi.hoisted(() => vi.fn())
const noted = vi.hoisted(() => vi.fn())
vi.mock('@/webview-host/notebooksApi', async (original) => ({ ...await original<object>(), fastDocViewEdit: edit, fastDocViewSaveEdits: vi.fn() }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: false }) }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => ({ documentId: 'one', summary: { documentId: 'one', blockCount: 100 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), noteContentChanged: noted })),
}))

import { useNotebookDocument } from './useNotebookDocument'

afterEach(() => { edit.mockReset(); noted.mockReset() })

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

describe('the numbers after an edit (SEQ captions, lists)', () => {
  it('an edit hands on where they change from; the rest is counted on when idle until nothing waits', async () => {
    vi.useFakeTimers()
    try {
      const folds = [{ changedBlocks: null, numbersToFold: true }, { changedBlocks: [45, 45, 60, 61], numbersToFold: false }]
      edit.mockImplementation(async (_id: string, action: { action: string }) => ({ blockCount: 100, hasEdits: true, recovered: false, droppedEdits: false,
        ...(action.action === 'style' ? { renumbersFrom: 45, numbersToFold: true } : action.action === 'foldNumbers' ? folds.shift() : {}) }))
      const notebook = useNotebookDocument()
      await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath: 'numbers.docx' })
      noted.mockClear()
      await notebook.edit({ action: 'style', block: 40, offset: 0, endBlock: 40, endOffset: 0, styleId: 'Heading1' })
      expect(noted.mock.calls[0]![0]).toMatchObject({ kind: 'blocks', first: 40, renumbersFrom: 45 })
      expect(edit.mock.calls.filter(([, action]) => action.action === 'foldNumbers')).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(500)
      expect(edit.mock.calls.filter(([, action]) => action.action === 'foldNumbers')).toHaveLength(2)
      expect(noted.mock.calls.slice(1).map(([change]) => change)).toEqual([{ kind: 'numbers', changedBlocks: [45, 45, 60, 61] }])
      await notebook.close()
    } finally { vi.useRealTimers() }
  })
})
