// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const edit = vi.hoisted(() => vi.fn())
const saveEdits = vi.hoisted(() => vi.fn())
const saveAsCopy = vi.hoisted(() => vi.fn())
const deleteFile = vi.hoisted(() => vi.fn())
/** What an opening waits for, or fails with, before it answers. */
const opening = vi.hoisted(() => vi.fn())
vi.mock('@/webview-host/notebooksApi', async (original) => ({ ...await original<object>(), fastDocViewEdit: edit, fastDocViewSaveEdits: saveEdits, fastDocViewSaveEditsAsCopy: saveAsCopy, fastDocViewEditHistory: async () => ({ undo: [], redo: [] }), fastDocViewKeptVersions: async () => [] }))
vi.mock('@/webview-host/bridge', async (original) => ({ ...await original<object>(), deleteNotebookFile: deleteFile }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: false }) }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: async () => await opening() ?? ({ documentId: 'one', summary: { documentId: 'one', blockCount: 1, version: 0 }, release: async () => {}, retire: () => {}, replace: () => {}, tellsChanges: () => {}, noteContentChanged: () => {} }),
}))

import { createPinia, setActivePinia } from 'pinia'
import { heldFile, useNotebookDocument } from './useNotebookDocument'

/** Letters a view typed: unsaved until they are in the file, whatever becomes of sending them. */
describe('what was typed and not sent', () => {
  let count = 0, notebook: ReturnType<typeof useNotebookDocument>, file: ReturnType<typeof heldFile>, told: unknown[]
  let flush: () => Promise<void>
  beforeEach(async () => {
    setActivePinia(createPinia())
    vi.spyOn(console, 'error').mockImplementation(() => {})
    edit.mockResolvedValue({ blockCount: 1, version: 0, hasEdits: false, recovered: false, droppedEdits: false })
    saveEdits.mockResolvedValue({ summary: { documentId: 'two', blockCount: 1 }, changedOutside: false, historyKept: true })
    const where = { folder: '', categoryPath: [], title: 'x', filePath: `typed-${++count}.docx` }
    notebook = useNotebookDocument()
    told = []
    notebook.onSaveFailed((error) => told.push(error))
    flush = async () => {}
    notebook.attachDrawer({ shapeOf: () => ({ before: 1, last: 0 }), beforeRedraw: () => {}, redrawn: () => {}, flush: () => flush() })
    await notebook.load(where)
    file = heldFile(where)
    notebook.noteTyped(false)
  })

  it('is unsaved at once, and no more once a save sent it', async () => {
    expect(file.hasUnsavedChanges()).toBe(true)
    await notebook.save()
    expect(file.hasUnsavedChanges()).toBe(false)
  })
  it('stays unsaved when a save\'s `ready` fails: the save fails, a close asks', async () => {
    await expect(notebook.save(Promise.reject(new Error('not sent')))).rejects.toThrow('not sent')
    expect(file.hasUnsavedChanges()).toBe(true)
  })
  it.each([['throws', () => { throw new Error('no editor') }], ['rejects', async () => { throw new Error('no editor') }]])('stays unsaved when the view\'s flush %s: File > Save is told and says it did not save', async (_how, fails) => {
    flush = fails
    expect(await file.save()).toBe(false)
    expect([file.hasUnsavedChanges(), told.length]).toEqual([true, 1])
  })
  it('a File > Save whose letters could not be sent before it leaves them unsaved, though a later flush goes through', async () => {
    expect(await notebook.saveHeld(Promise.reject(new Error('not sent')))).toBe(false)
    expect(file.hasUnsavedChanges()).toBe(true)
  })
  it('typed during a save and not to be sent after it: the close goes on to its question', async () => {
    let answer = (_saved: object) => {}
    edit.mockResolvedValue({ blockCount: 1, version: 1, hasEdits: true })
    await notebook.edit({ action: 'split', block: 0, offset: 0 })
    edit.mockResolvedValue({ blockCount: 1, version: 0, hasEdits: false, recovered: false, droppedEdits: false })
    saveEdits.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const saved = notebook.save()
    await vi.waitFor(() => expect(saveEdits).toHaveBeenCalled())
    notebook.noteTyped(false)
    flush = async () => { throw new Error('no editor') }
    const settled = file.pendingSave()
    answer({ summary: { documentId: 'two', blockCount: 1 }, changedOutside: false, historyKept: true })
    await Promise.all([saved, settled])
    expect([file.hasUnsavedChanges(), file.pendingSave()]).toEqual([true, null])
  })
  it('an Enter, a paste or bold is unsaved from the moment it is made, not once the service answers', async () => {
    await notebook.save()
    let answer = (_result: object) => {}
    edit.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const made = notebook.edit({ action: 'split', block: 0, offset: 0 })
    expect(file.hasUnsavedChanges()).toBe(true)
    answer({ blockCount: 1, version: 1, hasEdits: true })
    await made
    expect(file.hasUnsavedChanges()).toBe(true)
  })
  it('a letter whose edit fails after the save: the close is told, and the tab stays', async () => {
    edit.mockResolvedValue({ blockCount: 1, version: 1, hasEdits: true })
    await notebook.edit({ action: 'split', block: 0, offset: 0 })
    let answer = (_saved: object) => {}
    saveEdits.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    edit.mockImplementation(async (_id: string, action: { action: string }) => {
      if (action.action === 'text') throw new Error('refused')
      return { blockCount: 1, version: 0, hasEdits: false, recovered: false, droppedEdits: false }
    })
    const saved = notebook.save()
    await vi.waitFor(() => expect(saveEdits).toHaveBeenCalled())
    notebook.noteTyped(false)
    flush = async () => { notebook.edit({ action: 'text', block: 0, offset: 0, length: 0, text: 'a' }, { text: 'a' }).catch(() => {}) }
    const settled = file.pendingSave()
    answer({ summary: { documentId: 'two', blockCount: 1 }, changedOutside: false, historyKept: true })
    await saved
    await expect(settled).rejects.toThrow('could not be put')
  })
  describe('a letter that waits in another window of the same document (VS Code: one model for all its editors)', () => {
    /** What the service was asked for, in order. */
    let asked: string[], letterComes: () => void, other: ReturnType<typeof useNotebookDocument>, otherFlush: () => Promise<void>
    beforeEach(async () => {
      asked = []
      edit.mockImplementation(async (_id: string, { action }: { action: string }) => { if (action !== 'start') asked.push(action); return { blockCount: 1, version: 1, hasEdits: true, recovered: false, droppedEdits: false } })
      saveEdits.mockImplementation(async () => { asked.push('save'); return { summary: { documentId: 'two', blockCount: 1 }, changedOutside: false, historyKept: true } })
      saveAsCopy.mockImplementation(async () => { asked.push('saveAs'); return { undoDropped: false } })
      deleteFile.mockImplementation(async () => { asked.push('delete'); return null })
      other = useNotebookDocument()
      const waits = new Promise<void>((resolve) => { letterComes = resolve })
      otherFlush = async () => { await waits; await other.edit({ action: 'text', block: 0, offset: 0, length: 0, text: 'a' }) }
      other.attachDrawer({ shapeOf: () => ({ before: 1, last: 0 }), beforeRedraw: () => {}, redrawn: () => {}, isBusy: () => true, flush: () => otherFlush() })
      await other.load({ folder: '', categoryPath: [], title: 'x', filePath: `typed-${count}.docx` })
      await notebook.edit({ action: 'split', block: 0, offset: 0 })
      asked = []
    })
    it.each([['Ctrl+S', () => notebook.save(), 'save'], ['Save As', () => notebook.saveAs('other.docx'), 'saveAs'], ['deleting it (its last text goes to the Recycle Bin)', () => notebook.remove(false), 'delete']])('%s waits for it', async (_name, save, written) => {
      const saved = save()
      await new Promise((resolve) => setTimeout(resolve))
      letterComes()
      await saved
      expect(asked.filter((one) => one === 'text' || one === written)).toEqual(['text', written])
    })
    it('a letter typed here while Ctrl+S waits for it is in the file saved: unsaved no more', async () => {
      const saved = notebook.save()
      notebook.noteTyped(false)
      await notebook.edit({ action: 'text', block: 0, offset: 0, length: 0, text: 'b' }, { text: 'b' })
      letterComes()
      await saved
      expect(asked).toEqual(['text', 'text', 'save'])
      await vi.waitFor(() => expect(file.hasUnsavedChanges()).toBe(false), { timeout: 2500 })
    })
    it.each([['Ctrl+S', () => notebook.save()], ['Save As', () => notebook.saveAs('other.docx')], ['deleting it', () => notebook.remove(false)]])('%s fails when it cannot be sent: nothing is written without it and called saved', async (_name, save) => {
      otherFlush = async () => { throw new Error('no editor') }
      await expect(save()).rejects.toThrow('no editor')
      expect(asked).toEqual([])
      expect(file.hasUnsavedChanges()).toBe(true)
    })
  })
  it('an input still in the editor: a close waits for it, and only its edit makes the file unsaved', async () => {
    await notebook.save()
    let isBusy = true
    notebook.attachDrawer({ shapeOf: () => ({ before: 1, last: 0 }), beforeRedraw: () => {}, redrawn: () => {}, isBusy: () => isBusy,
      flush: async () => { isBusy = false; void notebook.edit({ action: 'split', block: 0, offset: 0 }) } })
    edit.mockResolvedValue({ blockCount: 2, version: 1, hasEdits: true })
    expect(file.hasUnsavedChanges()).toBe(false)
    await file.pendingSave()
    expect([file.hasUnsavedChanges(), file.pendingSave()]).toEqual([true, null])
  })
  it('an input the editor told of is unsaved from the key press on, and no more once it is given or its view closed', async () => {
    await notebook.save()
    notebook.inputsWait(true)
    notebook.inputsWait(true)
    expect(file.hasUnsavedChanges()).toBe(true)
    notebook.inputsWait(false)
    expect(file.hasUnsavedChanges()).toBe(false)
    const again = useNotebookDocument()
    await again.load({ folder: '', categoryPath: [], title: 'x', filePath: `typed-${count}.docx` })
    again.inputsWait(true)
    await again.close()
    again.inputsWait(true)
    expect(file.hasUnsavedChanges()).toBe(false)
  })
  it('taken back while its tab stays: the file is shown again, the letters not sent went with the edits, and a letter after it is unsaved again', async () => {
    const sent: string[] = []
    edit.mockImplementation(async (_id: string, { action }: { action: string }) => { sent.push(action); return { blockCount: 1, version: 1, hasEdits: action === 'split', recovered: false, droppedEdits: false } })
    flush = async () => { if (!sent.length) void notebook.edit({ action: 'split', block: 0, offset: 0 }) }
    await file.revert()
    expect([sent, file.hasUnsavedChanges(), notebook.summary.value?.documentId]).toEqual([['split', 'revert', 'start'], false, 'one'])
    notebook.noteTyped(false)
    expect(file.hasUnsavedChanges()).toBe(true)
  })
  it('given up and shown again at once: the file as it is on the disk, not an empty page', async () => {
    edit.mockResolvedValue({ blockCount: 1, version: 1, hasEdits: true })
    await notebook.edit({ action: 'split', block: 0, offset: 0 })
    edit.mockResolvedValue({ blockCount: 1, version: 0, hasEdits: false, recovered: false, droppedEdits: false })
    const given = file.discard()
    const closed = notebook.close()
    const again = useNotebookDocument()
    await again.load({ folder: '', categoryPath: [], title: 'x', filePath: `typed-${count}.docx` })
    await Promise.all([given, closed])
    expect([again.summary.value?.documentId, file.hasUnsavedChanges()]).toEqual(['one', false])
  })
  it('a Replace All is a running edit until it is over: unsaved, told as a replace, a save and a close behind it', async () => {
    let end = () => {}
    edit.mockImplementation(async (_id: string, { action }: { action: string }) => {
      if (action === 'replacePlain') await new Promise<void>((resolve) => { end = resolve })
      return { blockCount: 1, version: 1, hasEdits: true, recovered: false, droppedEdits: false }
    })
    saveEdits.mockClear()
    const replacing = notebook.edit({ action: 'replacePlain', stopId: 'one', block: 0, offset: 0, endBlock: 0, endOffset: 9, text: 'x', preserveCase: false, query: 'a+b', matchCase: true, wholeWord: false, isRegex: true })
    await vi.waitFor(() => expect(edit).toHaveBeenLastCalledWith('one', expect.objectContaining({ action: 'replacePlain' })))
    const saved = notebook.save()
    expect([file.hasUnsavedChanges(), notebook.isReplacing(), saveEdits.mock.calls.length]).toEqual([true, true, 0])
    end()
    await Promise.all([replacing, saved])
    expect([notebook.isReplacing(), saveEdits.mock.calls.length]).toEqual([false, 1])
  })
  it('what a closing view still sends after its edits were given up never lands in the file opened again', async () => {
    edit.mockResolvedValue({ blockCount: 1, version: 1, hasEdits: true })
    await notebook.edit({ action: 'split', block: 0, offset: 0 })
    edit.mockResolvedValue({ blockCount: 1, version: 0, hasEdits: false, recovered: false, droppedEdits: false })
    const given = file.discard()
    const again = useNotebookDocument()
    const shown = again.load({ folder: '', categoryPath: [], title: 'x', filePath: `typed-${count}.docx` })
    edit.mockClear()
    const late = notebook.edit({ action: 'split', block: 0, offset: 0 })      // a key that waited in its editor
    await Promise.all([given, shown, late, notebook.close()])
    expect(edit.mock.calls.map(([, action]) => action.action)).toEqual(['revert', 'start'])
    await again.edit({ action: 'split', block: 0, offset: 0 })
    expect(edit).toHaveBeenLastCalledWith('one', expect.objectContaining({ action: 'split' }))
  })
  it('shown in another window while the edits given up are still being dropped: the file, in both', async () => {
    edit.mockResolvedValue({ blockCount: 1, version: 1, hasEdits: true })
    await notebook.edit({ action: 'split', block: 0, offset: 0 })
    let dropped = () => {}
    const started = { blockCount: 1, version: 0, hasEdits: false, recovered: false, droppedEdits: false }
    edit.mockImplementation(async (_id: string, { action }: { action: string }) => {
      if (action === 'revert') await new Promise<void>((resolve) => { dropped = resolve })
      return started
    })
    const reverted = notebook.revertToFile()
    await vi.waitFor(() => expect(edit).toHaveBeenLastCalledWith('one', { action: 'revert' }))
    const again = useNotebookDocument()
    const shown = again.load({ folder: '', categoryPath: [], title: 'x', filePath: `typed-${count}.docx` })
    dropped()
    await Promise.all([reverted, shown])
    expect([again.summary.value?.documentId, notebook.summary.value?.documentId]).toEqual(['one', 'one'])
  })
  it('an opening that fails leaves nothing open: a view waiting behind it opens the file itself', async () => {
    const where = { folder: '', categoryPath: [], title: 'x', filePath: `fails-${count}.docx` }
    opening.mockRejectedValueOnce(new Error('held by another program'))
    const [first, second] = [useNotebookDocument(), useNotebookDocument()]
    const failed = expect(first.load(where)).rejects.toThrow('held by another program')
    const shown = second.load(where)
    await Promise.all([failed, shown])
    expect(second.summary.value?.documentId).toBe('one')
  })
})
