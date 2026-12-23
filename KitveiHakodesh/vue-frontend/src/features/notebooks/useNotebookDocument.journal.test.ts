// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const edit = vi.hoisted(() => vi.fn())
const saveEdits = vi.hoisted(() => vi.fn())
vi.mock('@/webview-host/notebooksApi', async (original) => ({ ...await original<object>(), fastDocViewEdit: edit, fastDocViewSaveEdits: saveEdits }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: true }) }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => ({ documentId: 'one', summary: { documentId: 'one', blockCount: 1 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), noteContentChanged: vi.fn() })),
}))

import { useNotebookDocument } from './useNotebookDocument'

afterEach(() => { vi.useRealTimers(); edit.mockReset(); saveEdits.mockReset() })

describe('the journal write that comes due while the file is saved', () => {
  // the save closes the copy: a write asked of it then met a closed document (notebook-live 51216318988, 51218057863)
  it('is not asked of the copy the save closes; the edits after the save are written', async () => {
    vi.useFakeTimers()
    const flushes = () => edit.mock.calls.filter(([, action]) => action.action === 'flush').map(([id]) => id)
    edit.mockImplementation(async (_id: string, action: { action: string }) => ({ blockCount: 1, hasEdits: action.action === 'split', recovered: false, droppedEdits: false }))
    let written: (result: object) => void = () => {}
    saveEdits.mockImplementation(() => new Promise((resolve) => { written = resolve }))
    const notebook = useNotebookDocument()
    await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath: 'journal.docx' })
    await notebook.edit({ action: 'split', block: 0, offset: 0 })
    const saved = notebook.save()
    await vi.advanceTimersByTimeAsync(1500)
    expect(saveEdits).toHaveBeenCalledTimes(1)
    expect(flushes()).toEqual([])
    written({ summary: { documentId: 'two', blockCount: 1 }, changedOutside: false })
    await saved
    await vi.advanceTimersByTimeAsync(1500)
    expect(flushes()).toEqual([])                     // the file holds the edits: nothing to write
    await notebook.edit({ action: 'split', block: 0, offset: 0 })
    await vi.advanceTimersByTimeAsync(1500)
    expect(flushes()).toEqual(['two'])
    const closing = notebook.close()
    await vi.advanceTimersByTimeAsync(10)
    written({ summary: { documentId: 'three', blockCount: 1 }, changedOutside: false })
    await closing
  })

  // an edit finds the file changed in Word and the user keeps this version: that save closes the copy just the same
  it('is not asked during the save an edit asks for, after the file was changed outside', async () => {
    vi.useFakeTimers()
    const flushes = () => edit.mock.calls.filter(([, action]) => action.action === 'flush').map(([id]) => id)
    let isChanged = false
    edit.mockImplementation(async (id: string, action: { action: string }) => {
      if (isChanged && id === 'one' && action.action === 'split') throw new Error('FastDocViewChangedOutside: changed')
      return { blockCount: 1, hasEdits: action.action === 'split', recovered: false, droppedEdits: false }
    })
    let written: (result: object) => void = () => {}
    saveEdits.mockImplementation(() => new Promise((resolve) => { written = resolve }))
    const notebook = useNotebookDocument()
    await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath: 'changed.docx' })
    await notebook.edit({ action: 'split', block: 0, offset: 0 })
    isChanged = true
    const second = notebook.edit({ action: 'split', block: 0, offset: 0 })
    await vi.advanceTimersByTimeAsync(1500)
    expect(saveEdits).toHaveBeenCalledWith('one', true)
    expect(flushes()).toEqual([])
    written({ summary: { documentId: 'two', blockCount: 1 }, changedOutside: false, historyKept: true })
    await vi.advanceTimersByTimeAsync(10)
    await second
    const closing = notebook.close()
    await vi.advanceTimersByTimeAsync(10)
    written({ summary: { documentId: 'three', blockCount: 1 }, changedOutside: false, historyKept: true })
    await closing
  })
})
