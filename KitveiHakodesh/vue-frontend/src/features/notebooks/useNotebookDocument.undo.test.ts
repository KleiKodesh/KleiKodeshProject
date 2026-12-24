// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const edit = vi.hoisted(() => vi.fn())
const noted = vi.hoisted(() => vi.fn())
const count = vi.hoisted(() => vi.fn())
const saveEdits = vi.hoisted(() => vi.fn())
vi.mock('@/webview-host/notebooksApi', async (original) => ({ ...await original<object>(), fastDocViewEdit: edit, fastDocViewSaveEdits: saveEdits, fastDocViewCountNumbers: count }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: false }) }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => ({ documentId: 'one', summary: { documentId: 'one', blockCount: 100 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), noteListsTold: vi.fn(), noteContentChanged: noted })),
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
    expect(told[0].renumbersFrom).toBeNull()      // told: no later block shows another number
  })
  it('several steps, a numbered note among them: each range, and where the numbers change from', async () => {
    const told = await toldOnUndo({ blockCount: 100, blocksChanged: [
      { first: 70, oldLast: 71, newLast: 70, isWhole: false }, { first: 5, oldLast: 5, newLast: 6, renumbersFrom: 7, isWhole: false }] })
    expect(told.map((one) => [one.kind, one.first, one.oldLast, one.newLast, one.renumbersFrom])).toEqual([['blocks', 70, 71, 70, null], ['blocks', 5, 5, 6, 7]])
  })
  it('the drawn blocks that came with the reply go along, with one range only', async () => {
    const drawnBlocks = [{ index: 40, kind: 'paragraph', html: '<p>ab</p>', notes: [] }]
    const one = await toldOnUndo({ blockCount: 99, blocksChanged: [{ first: 40, oldLast: 41, newLast: 40, isWhole: false }], drawnBlocks })
    expect(edit).toHaveBeenCalledWith('one', { action: 'undo' }, { lastBlock: -1 })
    expect(one[0].drawnBlocks).toEqual(drawnBlocks)
    const two = await toldOnUndo({ blocksChanged: [{ first: 70, oldLast: 71, newLast: 70, isWhole: false }, { first: 40, oldLast: 40, newLast: 41, isWhole: false }], drawnBlocks })
    expect(two.map((change) => change.drawnBlocks)).toEqual([undefined, undefined])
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

  it('steps are short right after an edit, longer once no edit came for a moment', async () => {
    const notebook = await opened()
    const quiet: boolean[] = []
    count.mockImplementation(async (_id: string, isQuiet: boolean) => { quiet.push(isQuiet); await new Promise((resolve) => setTimeout(resolve, 60)); return { changed: [], hasMore: quiet.length < 6 } })
    await notebook.edit({ action: 'undo' })
    await vi.waitFor(() => expect(quiet).toHaveLength(6), 3000)
    expect(quiet[0]).toBe(false)
    expect(quiet.at(-1)).toBe(true)
    await notebook.close()
  })

  it('a step that fails ends the counting', async () => {
    const notebook = await opened()
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    count.mockRejectedValue(new Error('gone'))
    await notebook.edit({ action: 'undo' })
    await vi.waitFor(() => expect(said).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(count).toHaveBeenCalledTimes(1)
    said.mockRestore()
    await notebook.close()
  })
})
