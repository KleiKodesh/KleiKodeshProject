// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const edit = vi.hoisted(() => vi.fn())
const noted = vi.hoisted(() => vi.fn())
const count = vi.hoisted(() => vi.fn())
const saveEdits = vi.hoisted(() => vi.fn())
vi.mock('@/webview-host/notebooksApi', async (original) => ({ ...await original<object>(), fastDocViewEdit: edit, fastDocViewSaveEdits: saveEdits, fastDocViewCountNumbers: count }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: false }) }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => ({ documentId: 'one', summary: { documentId: 'one', blockCount: 100 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), noteContentChanged: noted })),
}))

import { acquireSharedOpen } from '@/features/fast-doc-view/fastDocViewSharedOpens'
import { heldFile, useNotebookDocument } from './useNotebookDocument'

afterEach(() => { edit.mockReset(); noted.mockReset(); count.mockReset(); saveEdits.mockReset() })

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

describe('the list numbers after an edit are counted on in steps', () => {
  async function opened() {
    edit.mockImplementation(async (_id: string, action: { action: string }) => ({ blockCount: 100, hasEdits: action.action !== 'start', recovered: false, droppedEdits: false, blocksChanged: [], hasNumbersToCount: action.action === 'undo' }))
    const notebook = useNotebookDocument()
    await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath: 'numbers.docx' })
    return notebook
  }
  const numbers = () => noted.mock.calls.map(([change]) => change).filter((change) => change.kind === 'numbers').map((change) => change.pairs)

  it('until none is left, each step told; an edit goes before the next step', async () => {
    const notebook = await opened()
    const order: string[] = []
    let steps = 0, second: Promise<unknown> | null = null
    count.mockImplementation(async () => {
      order.push(`step ${++steps}`)
      if (steps === 2) second = notebook.edit({ action: 'redo' }).then(() => { order.push('redo') })
      return { changed: steps === 1 ? [] : [steps * 10, steps * 10 + 9], hasMore: steps < 4 }
    })
    await notebook.edit({ action: 'undo' })
    expect(count).not.toHaveBeenCalled()          // the edit is answered first
    edit.mockImplementation(async () => ({ blockCount: 100, hasEdits: true, blocksChanged: [], hasNumbersToCount: true }))
    await vi.waitFor(() => expect(order).toEqual(['step 1', 'step 2', 'redo', 'step 3', 'step 4']))
    await second
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(steps).toBe(4)
    expect(numbers()).toEqual([[20, 29], [30, 39], [40, 49]])
    await notebook.close()
  })

  it('a save does not wait for them: the blocks from the edit on are read again from the saved copy', async () => {
    const notebook = await opened()
    count.mockImplementation(async () => ({ changed: [20, 29], hasMore: true }))
    saveEdits.mockImplementation(async () => ({ summary: { documentId: 'two', blockCount: 100 }, historyKept: true }))
    edit.mockImplementation(async () => ({ blockCount: 100, hasEdits: true, blocksChanged: [{ first: 40, oldLast: 40, newLast: 40, isWhole: false }], hasNumbersToCount: true }))
    await notebook.edit({ action: 'undo' })
    await vi.waitFor(() => expect(count).toHaveBeenCalled())
    edit.mockImplementation(async () => ({ blockCount: 100, hasEdits: false, blocksChanged: [] }))
    await notebook.save()
    const steps = count.mock.calls.length
    expect(saveEdits).toHaveBeenCalledTimes(1)
    expect(numbers().at(-1)).toEqual([40, 99])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(count).toHaveBeenCalledTimes(steps)          // the saved copy is not asked to count
    await notebook.close()
  })

  it('a notebook closed during a step: the close goes through and no step is asked for after it', async () => {
    const notebook = await opened()
    let answer = (_: unknown) => {}
    count.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    saveEdits.mockImplementation(async () => ({ summary: { documentId: 'two', blockCount: 100 }, historyKept: true }))
    await notebook.edit({ action: 'undo' })
    await vi.waitFor(() => expect(count).toHaveBeenCalledTimes(1))
    // saved first, so that the last view's leaving lets the document go
    edit.mockImplementation(async () => ({ blockCount: 100, hasEdits: false, blocksChanged: [] }))
    const saved = notebook.save()
    const closed = notebook.close()
    answer({ changed: [], hasMore: true })
    await saved
    await closed
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(count).toHaveBeenCalledTimes(1)
  })

  it('a notebook opened again during a step: the new copy is counted', async () => {
    const notebook = await opened()
    let answer = (_: unknown) => {}
    const asked: string[] = []
    count.mockImplementation((id: string) => { asked.push(id); return asked.length === 1 ? new Promise((resolve) => { answer = resolve }) : Promise.resolve({ changed: [7, 9], hasMore: false }) })
    await notebook.edit({ action: 'undo' })
    await vi.waitFor(() => expect(asked).toHaveLength(1))
    // the file taken again as it is on the disk, its numbers to be counted too
    vi.mocked(acquireSharedOpen).mockImplementationOnce(async () => ({ documentId: 'two', summary: { documentId: 'two', blockCount: 100 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), noteContentChanged: noted }) as never)
    edit.mockImplementation(async (_id: string, action: { action: string }) => ({ blockCount: 100, hasEdits: false, recovered: false, droppedEdits: false, blocksChanged: [], hasNumbersToCount: action.action === 'start' }))
    const reverted = notebook.revertToFile()
    answer({ changed: [], hasMore: false })
    await reverted
    await vi.waitFor(() => expect(asked).toEqual(['one', 'two']))
    await vi.waitFor(() => expect(numbers()).toEqual([[7, 9]]))
    await notebook.close()
  })

  it('a notebook dropped between the timer and the step: the step asks nothing', async () => {
    const notebook = await opened()
    count.mockResolvedValue({ changed: [], hasMore: true })
    const undone = notebook.edit({ action: 'undo' })
    const dropped = heldFile({ folder: '', categoryPath: [], title: 'x', filePath: 'numbers.docx' }).discard()          // queued behind the edit, before its first step
    await undone
    await dropped
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(count).not.toHaveBeenCalled()
  })

  it('an edit does not wait for a step under way; what the step tells is widened by the blocks the edit moved', async () => {
    const notebook = await opened()
    let answer = (_: unknown) => {}
    count.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    count.mockResolvedValue({ changed: [], hasMore: false })
    await notebook.edit({ action: 'undo' })
    await vi.waitFor(() => expect(count).toHaveBeenCalledTimes(1))
    edit.mockImplementation(async () => ({ blockCount: 101, hasEdits: true, blocksChanged: [{ first: 5, oldLast: 5, newLast: 6, isWhole: false }], hasNumbersToCount: true }))
    await notebook.edit({ action: 'redo' })          // answered while the step still runs
    expect(numbers()).toEqual([])
    answer({ changed: [20, 29], hasMore: false })
    await vi.waitFor(() => expect(numbers()).toEqual([[19, 30]]))
    await vi.waitFor(() => expect(count).toHaveBeenCalledTimes(2))          // the redo's own numbers are still to be counted
    await notebook.close()
  })

  it('a save between a step\'s answer and its telling: the blocks are read again all the same', async () => {
    const notebook = await opened()
    let answer = (_: unknown) => {}
    count.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    saveEdits.mockImplementation(async () => { answer({ changed: [50, 99], hasMore: false }); return { summary: { documentId: 'two', blockCount: 100 }, historyKept: true } })
    edit.mockImplementation(async () => ({ blockCount: 100, hasEdits: true, blocksChanged: [{ first: 40, oldLast: 40, newLast: 40, isWhole: false }], hasNumbersToCount: true }))
    await notebook.edit({ action: 'undo' })
    await vi.waitFor(() => expect(count).toHaveBeenCalledTimes(1))
    await notebook.save()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(numbers()).toEqual([[40, 99]])
    await notebook.close()
  })

  it('a view whose drawing fails after the edit: the numbers are counted all the same', async () => {
    const notebook = await opened()
    count.mockResolvedValue({ changed: [7, 9], hasMore: false })
    edit.mockImplementation(async () => ({ blockCount: 100, hasEdits: true, blocksChanged: [{ first: 40, oldLast: 40, newLast: 40, isWhole: false }], hasNumbersToCount: true }))
    noted.mockImplementationOnce(() => { throw new Error('a view failed') })
    await expect(notebook.edit({ action: 'undo' })).rejects.toThrow('a view failed')
    await vi.waitFor(() => expect(numbers()).toEqual([[7, 9]]))
    await notebook.close()
  })

  it('a step that fails is asked for once more', async () => {
    const notebook = await opened()
    count.mockRejectedValueOnce(new Error('busy'))
    count.mockResolvedValue({ changed: [7, 9], hasMore: false })
    await notebook.edit({ action: 'undo' })
    await vi.waitFor(() => expect(numbers()).toEqual([[7, 9]]), 3000)
    await notebook.close()
  })

  it('a step that fails twice ends the counting; the blocks from the edit on are read again', async () => {
    const notebook = await opened()
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    count.mockRejectedValue(new Error('gone'))
    await notebook.edit({ action: 'undo' })
    await vi.waitFor(() => expect(said).toHaveBeenCalled(), 3000)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(count).toHaveBeenCalledTimes(2)
    expect(numbers()).toEqual([[0, 99]])
    said.mockRestore()
    await notebook.close()
  })
})
