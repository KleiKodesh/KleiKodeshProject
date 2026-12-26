// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const edit = vi.hoisted(() => vi.fn())
const saveEdits = vi.hoisted(() => vi.fn())
const saveCopy = vi.hoisted(() => vi.fn())
const editHistory = vi.hoisted(() => vi.fn(async () => ({ undo: [], redo: [] })))
const keptVersions = vi.hoisted(() => vi.fn(async (_path: string, _told?: string[]): Promise<string[]> => []))
const notebookFile = vi.hoisted(() => vi.fn())
const openShared = vi.hoisted(() => vi.fn())
vi.mock('@/webview-host/notebooksApi', async (original) => ({ ...await original<object>(), fastDocViewEdit: edit, fastDocViewSaveEdits: saveEdits, fastDocViewSaveEditsAsCopy: saveCopy, fastDocViewKeptVersions: keptVersions, fastDocViewEditHistory: editHistory, notebookFile }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: true }) }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async (...args: unknown[]) => openShared(...args) ?? ({ documentId: 'one', summary: { documentId: 'one', blockCount: 1, version: 0 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), tellsChanges: vi.fn(), noteContentChanged: vi.fn() })),
}))

import { createPinia, setActivePinia } from 'pinia'
import { useBookViewStore } from '@/stores/bookViewStore'
import { heldFile, useNotebookDocument } from './useNotebookDocument'

const STARTED = { blockCount: 1, version: 0, hasEdits: false, recovered: false, droppedEdits: false }
afterEach(() => { edit.mockReset(); keptVersions.mockReset(); keptVersions.mockResolvedValue([]); openShared.mockReset(); saveEdits.mockReset() })

describe('a notebook closed after its save failed', () => {
  const where = { folder: 'n', categoryPath: [], title: 'held' }
  let journalFails = false
  async function closed() {
    setActivePinia(createPinia())
    vi.useFakeTimers()
    notebookFile.mockResolvedValue({ path: 'n/held.docx', exists: true })
    const release = vi.fn(async () => {})
    openShared.mockImplementation(() => ({ documentId: 'one', summary: { documentId: 'one', blockCount: 1, version: 0 }, release, retire: vi.fn(), replace: vi.fn(), tellsChanges: vi.fn(), noteContentChanged: vi.fn() }))
    edit.mockImplementation(async (_id: string, action: { action: string }) => {
      if (action.action === 'flush' && journalFails) throw new Error('the disk refuses')
      return { ...STARTED, hasEdits: action.action === 'split' }
    })
    saveEdits.mockRejectedValue(new Error('the disk is full'))
    const one = view()
    await one.notebook.load(where)
    await one.notebook.edit({ action: 'split', block: 0, offset: 0 })
    await one.notebook.close()
    return release
  }
  afterEach(() => { vi.useRealTimers(); saveEdits.mockReset(); notebookFile.mockReset() })
  it('is let go when its journal is on the disk: the next opening has the text', async () => {
    journalFails = false
    expect(await closed()).toHaveBeenCalledTimes(1)
    expect(useBookViewStore().unsavedTabIds()).toEqual([])
  })
  it('is held when the journal failed too, asked about at the app\'s close, and let go once a save goes through', async () => {
    journalFails = true
    const release = await closed()
    await vi.advanceTimersByTimeAsync(7000)
    expect(release).not.toHaveBeenCalled()
    expect(useBookViewStore().unsavedTabIds().flatMap((id) => useBookViewStore().unsavedTitles(id))).toEqual(['held'])
    saveEdits.mockResolvedValue({ summary: { documentId: 'two', blockCount: 1 }, changedOutside: false, historyKept: true })
    await vi.advanceTimersByTimeAsync(3000)
    expect(release).toHaveBeenCalledTimes(1)
    expect(useBookViewStore().unsavedTabIds()).toEqual([])
  })
  it('puts its version beside the file another program saved, before the file\'s is taken; not written: it stays held', async () => {
    journalFails = true
    const release = await closed()
    const order: string[] = []
    const answer = edit.getMockImplementation()!
    edit.mockImplementation((id: string, action: { action: string }) => { order.push(action.action); return answer(id, action) })
    saveEdits.mockResolvedValue({ changedOutside: true })
    saveCopy.mockImplementation(async () => { order.push('copy'); throw new Error('the disk is full') })
    await vi.advanceTimersByTimeAsync(3000)
    expect([order.includes('copy'), order.includes('revert'), release.mock.calls.length, useBookViewStore().unsavedTabIds().length]).toEqual([true, false, 0, 1])
    saveCopy.mockImplementation(async () => { order.push('copy written'); return { path: 'n/held (kept 1).docx' } })
    await vi.advanceTimersByTimeAsync(3000)
    expect(order.slice(order.indexOf('copy written'), order.indexOf('copy written') + 3)).toEqual(['copy written', 'revert', 'start'])
    expect(saveCopy).toHaveBeenLastCalledWith('one', { asKept: true })
    expect(saveEdits.mock.calls.filter(([, overwrites]) => overwrites)).toEqual([])
    expect(useBookViewStore().unsavedTabIds()).toEqual([])
  })
  it('opens again while neither its save nor its journal can be written, and goes on trying', async () => {
    journalFails = true
    const release = await closed()
    const again = view()
    await again.notebook.load(where)
    expect([again.notebook.hasUnsavedEdits.value, release.mock.calls.length]).toEqual([true, 0])
    const summary = { documentId: 'two', blockCount: 1 }
    saveEdits.mockResolvedValue({ summary, changedOutside: false, historyKept: true })
    await vi.advanceTimersByTimeAsync(3000)
    expect(again.notebook.hasUnsavedEdits.value).toBe(false)
    await again.notebook.close()
  })
  it('is saved again once every few seconds while Word holds the file, not by a chain for each refusal', async () => {
    journalFails = true
    await closed()
    saveEdits.mockRejectedValue(new Error('FastDocViewFileBusy'))
    await vi.advanceTimersByTimeAsync(9000)
    saveEdits.mockClear()
    await vi.advanceTimersByTimeAsync(9000)
    expect(saveEdits.mock.calls.length).toBe(3)
  })
})

describe('a version another program saved meanwhile', () => {
  const changed = async (_id: string, overwrites?: boolean) => overwrites ? { cannotOverwrite: true } : { changedOutside: true }
  async function edited(filePath: string) {
    edit.mockImplementation(async (_id: string, action: { action: string }) => ({ ...STARTED, hasEdits: action.action === 'split' }))
    saveEdits.mockImplementation(changed)
    saveCopy.mockReset()
    const one = view()
    await one.show(filePath)
    await one.notebook.edit({ action: 'split', block: 0, offset: 0 })
    return one
  }
  const reverts = () => edit.mock.calls.filter(([, action]) => action.action === 'revert').length
  it('with the last view closed is not written over: this one goes beside it', async () => {
    const one = await edited('no-view.docx')
    const asked = vi.fn(() => true)
    one.notebook.onChangedOutside(asked, () => {})
    saveCopy.mockResolvedValue({ path: 'no-view (kept 1).docx' })
    await one.notebook.close()
    expect([asked.mock.calls.length, saveCopy.mock.calls, reverts()]).toEqual([0, [['one', { asKept: true }]], 1])
    expect(saveEdits.mock.calls.every(([, overwrites]) => !overwrites)).toBe(true)
  })
  it('nothing of this one can stand beside it (whole paragraphs were deleted): the next view is told', async () => {
    const one = await edited('nothing-kept.docx')
    saveCopy.mockResolvedValue({ path: '', nothingToKeep: true })
    await one.notebook.close()
    const next = view()
    await next.show('nothing-kept.docx')
    expect(next.notices).toEqual(['droppedEdits'])
    await next.notebook.close()
  })
  it('a save asked for a file no view shows any more: told where this version went, and only then as saved', async () => {
    const one = await edited('asked.docx')
    saveCopy.mockRejectedValueOnce(new Error('the disk is full')).mockResolvedValue({ path: 'asked (kept 1).docx' })
    await one.notebook.close()
    const file = heldFile({ folder: '', categoryPath: [], title: 'x', filePath: 'asked.docx' })
    expect(file.hasUnsavedChanges()).toBe(true)
    edit.mockImplementation(async (_id: string, action: { action: string }) => ({ ...STARTED, keptVersionPaths: action.action === 'start' ? ['asked (kept 1).docx'] : [] }))
    expect(await file.save()).toBe(true)
    expect(one.notices).toEqual(['keptVersion'])
    expect(keptVersions).toHaveBeenCalledWith('asked.docx', ['asked (kept 1).docx'])
  })
  it('the file\'s taken: nothing is left to save, and it is not told as saved', async () => {
    const one = await edited('taken.docx')
    one.notebook.onChangedOutside(() => false, () => {})
    expect(await one.notebook.saveHeld()).toBe(false)
    expect(one.notebook.hasUnsavedEdits.value).toBe(false)
    await one.notebook.close()
  })
  it('with a view: the edits stay when keeping them as a copy fails', async () => {
    const one = await edited('copy-fails.docx')
    const told = vi.fn()
    one.notebook.onChangedOutside(() => true, told)
    saveCopy.mockRejectedValue(new Error('the disk is full'))
    await expect(one.notebook.save()).rejects.toThrow('the disk is full')
    expect([reverts(), told.mock.calls.length, one.notebook.hasUnsavedEdits.value]).toEqual([0, 0, true])
    saveCopy.mockResolvedValue({ path: 'copy.docx' })
    await one.notebook.save()
    expect([reverts(), told.mock.calls.length, one.notebook.hasUnsavedEdits.value]).toEqual([1, 1, false])
    await one.notebook.close()
  })
})

/** A view of `filePath` and the notices it got. */
function view() {
  const notebook = useNotebookDocument()
  const notices: string[] = []
  notebook.onNotice((notice, _path, _count, onEnd) => { notices.push(notice); onEnd?.(true) })
  const show = (filePath: string) => notebook.load({ folder: '', categoryPath: [], title: 'x', filePath })
  return { notebook, notices, show }
}

describe('edits of another version, dropped when the file is opened', () => {
  it('are told once to the view that opened it', async () => {
    edit.mockImplementation(async (_id: string, action: { action: string }) => ({ ...STARTED, droppedEdits: action.action === 'start' }))
    const [first, second] = [view(), view()]
    await first.show('told.docx')
    await second.show('told.docx')
    expect([first.notices, second.notices]).toEqual([['droppedEdits'], []])
    await Promise.all([first.notebook.close(), second.notebook.close()])
  })

  it('are told to the next view when the one that opened it is gone before the answer', async () => {
    let started: (result: object) => void = () => {}
    edit.mockImplementation((_id: string, action: { action: string }) => action.action === 'start' ? new Promise((resolve) => { started = resolve }) : Promise.resolve(STARTED))
    const first = view()
    const shown = first.show('late.docx')
    await vi.waitFor(() => expect(edit).toHaveBeenCalled())
    const closed = first.notebook.close()
    started({ ...STARTED, droppedEdits: true })
    await Promise.all([shown, closed])
    expect(first.notices).toEqual([])
    // the journal is gone: the next open has nothing to tell by itself
    edit.mockImplementation(async () => STARTED)
    const second = view()
    await second.show('late.docx')
    expect(second.notices).toEqual(['droppedEdits'])
    await second.notebook.close()
  })
})

describe('versions kept beside the file', () => {
  const saved = { summary: { documentId: 'two', blockCount: 1 }, changedOutside: false, historyKept: true }
  /** "start" tells of them only after a save (that save kept one). */
  function keptAtSave() {
    let starts = 0
    edit.mockImplementation(async (_id: string, action: { action: string }) =>
      ({ ...STARTED, hasEdits: action.action === 'split', keptVersionPaths: action.action === 'start' && starts++ ? ['a (kept 2)', 'a (kept 1)'] : [] }))
  }
  it('are told when a save kept them, and marked told', async () => {
    keptAtSave()
    saveEdits.mockImplementation(async () => saved)
    const one = view()
    await one.show('kept-at-save.docx')
    await one.notebook.edit({ action: 'split', block: 0, offset: 0 })
    expect(one.notices).toEqual([])
    await one.notebook.save()
    expect(one.notices).toEqual(['keptVersion'])
    expect(keptVersions).toHaveBeenCalledWith('kept-at-save.docx', ['a (kept 2)', 'a (kept 1)'])
    await one.notebook.close()
  })
  it('are not marked told, and told to the next view, when the notice went before its time', async () => {
    keptAtSave()
    saveEdits.mockImplementation(async () => saved)
    const one = view()
    one.notebook.onNotice((_notice, _path, _count, onEnd) => onEnd?.(false))
    await one.show('kept-unseen.docx')
    await one.notebook.edit({ action: 'split', block: 0, offset: 0 })
    await one.notebook.save()
    expect(keptVersions).not.toHaveBeenCalled()
    const next = view()
    await next.show('kept-unseen.docx')
    expect(next.notices).toEqual(['keptVersion'])
    expect(keptVersions).toHaveBeenCalledTimes(1)
    await Promise.all([one.notebook.close(), next.notebook.close()])
  })
  it('are told when the save went over a version another program wrote', async () => {
    keptAtSave()
    saveEdits.mockImplementation(async (_id: string, overwrite?: boolean) => overwrite ? saved : { changedOutside: true })
    const one = view()
    one.notebook.onChangedOutside(() => true, () => {})
    await one.show('kept-over.docx')
    await one.notebook.edit({ action: 'split', block: 0, offset: 0 })
    await one.notebook.save()
    expect(one.notices).toEqual(['keptVersion'])
    await one.notebook.close()
  })
  it('are told when the notebook itself is missing', async () => {
    notebookFile.mockResolvedValue({ path: 'n/gone.docx', exists: false })
    keptVersions.mockResolvedValue(['n/gone (kept 1).docx'])
    const one = view()
    await one.notebook.load({ folder: 'n', categoryPath: [], title: 'gone' })
    expect(one.notices).toEqual(['keptVersion'])
    expect(keptVersions.mock.calls).toEqual([['n/gone.docx'], ['n/gone.docx', ['n/gone (kept 1).docx']]])
    await one.notebook.close()
  })
  it('are told when a file of the user\'s does not open', async () => {
    openShared.mockImplementation(() => { throw new Error('no such file') })
    keptVersions.mockResolvedValue(['lost (kept 1).docx'])
    const one = view()
    await one.show('lost.docx').catch(() => {})
    expect(one.notices).toEqual(['keptVersion'])
    await one.notebook.close()
  })
})

describe('an edit asked for at its turn (a cut, whose clipboard is written first)', () => {
  const plan = (block: number) => ({ action: 'replace' as const, block, offset: 1, endBlock: block + 1, endOffset: 2, lines: [''] })
  const replaces = () => edit.mock.calls.filter(([, action]) => action.action === 'replace')
  it('is asked after the edits queued before it, another view\'s too', async () => {
    let block = 1
    edit.mockImplementation(async (_id: string, action: { action: string }) => { if (action.action === 'split') block = 2; return STARTED })
    const [first, second] = [view(), view()]
    await first.show('turn.docx')
    await second.show('turn.docx')
    const other = second.notebook.edit({ action: 'split', block: 0, offset: 0 })
    await Promise.all([other, first.notebook.edit(plan(1), undefined, undefined, () => plan(block))])
    expect(replaces()).toEqual([['one', plan(2)]])
    // refused at its turn: nothing was sent, so what it left in the file is not asked either
    const sent = edit.mock.calls.length
    await expect(first.notebook.edit(plan(1), undefined, undefined, () => null)).rejects.toThrow()
    expect(edit.mock.calls.length).toBe(sent)
    await Promise.all([first.notebook.close(), second.notebook.close()])
  })
  it('goes to the copy a save before it opened (its new id)', async () => {
    edit.mockImplementation(async (_id: string, action: { action: string }) => ({ ...STARTED, hasEdits: action.action === 'split' }))
    saveEdits.mockImplementation(async () => ({ summary: { documentId: 'two', blockCount: 1, version: 0 }, changedOutside: false }))
    const one = view()
    await one.show('saved.docx')
    await one.notebook.edit({ action: 'split', block: 0, offset: 0 })
    const saved = one.notebook.save()
    await Promise.all([saved, one.notebook.edit(plan(1), undefined, undefined, () => plan(1))])
    expect(saveEdits).toHaveBeenCalled()
    expect(replaces()).toEqual([['two', plan(1)]])
    await one.notebook.close()
  })
  it('is asked again when the file was opened again: not made on another text', async () => {
    edit.mockImplementation(async (_id: string, action: { action: string }) => {
      if (action.action === 'replace') throw new Error('FastDocViewSourceChanged')
      return STARTED
    })
    const one = view()
    await one.show('again.docx')
    let asked = 0
    await expect(one.notebook.edit(plan(1), undefined, undefined, () => asked++ ? null : plan(1))).rejects.toThrow()
    expect([asked, replaces().length]).toEqual([2, 1])
    await one.notebook.close()
  })
})

describe('the file changed by another program with nothing unsaved', () => {
  it('an undo then acts on the file opened again', async () => {
    let isOld = true
    edit.mockImplementation(async (_id: string, action: { action: string }) => {
      if (action.action === 'undo' && isOld) { isOld = false; throw new Error('FastDocViewSourceChanged') }
      return { ...STARTED, blocksChanged: [] }
    })
    const one = view()
    await one.show('outside.docx')
    const opens = one.notebook.opens()
    await one.notebook.edit({ action: 'undo' })
    expect(one.notebook.opens()).toBe(opens + 1)
    expect(edit.mock.calls.map(([, action]) => action.action).slice(0, 4)).toEqual(['start', 'undo', 'start', 'undo'])
    await one.notebook.close()
  })
  it('tells that the undo there was is gone, only when there was one and it is', async () => {
    const steps = { undo: true, after: false }
    let refuses = false
    edit.mockImplementation(async (_id: string, action: { action: string }) => {
      if (action.action === 'flush' && refuses) { refuses = false; throw new Error('FastDocViewSourceChanged') }
      return { ...STARTED, canUndo: action.action === 'start' ? steps.after : steps.undo, canRedo: false }
    })
    const one = view()
    await one.show('steps.docx')
    const reopened = async () => { refuses = true; await one.notebook.edit({ action: 'flush' }) }
    await reopened()
    expect(one.notices).toEqual([])                                   // nothing done yet: no undo lost
    await one.notebook.edit({ action: 'split', block: 0, offset: 0 })
    steps.after = true
    await reopened()
    expect(one.notices).toEqual([])                                   // brought back (the journal's edits)
    steps.after = false
    await reopened()
    expect(one.notices).toEqual(['undoDroppedReopened'])
    await one.notebook.close()
  })
  it('a copy found old when its editing starts is opened again, once', async () => {
    let refusals = 1
    edit.mockImplementation(async (_id: string, action: { action: string }) => {
      if (action.action === 'start' && refusals-- > 0) throw new Error('FastDocViewSourceChanged')
      return STARTED
    })
    const one = view()
    await one.show('old-copy.docx')
    expect(edit.mock.calls.filter(([, action]) => action.action === 'start').length).toBe(2)
    await one.notebook.close()
    refusals = 5
    await expect(view().show('always-old.docx')).rejects.toThrow('FastDocViewSourceChanged')
    expect(refusals).toBe(3)
  })
})

describe('Save As', () => {
  it('tells only when the new file starts with no undo', async () => {
    edit.mockImplementation(async () => STARTED)
    const one = view()
    await one.show('as.docx')
    saveCopy.mockResolvedValueOnce({ path: 'b.docx', textOnly: false, editedTextOnly: false, undoDropped: false })
    await one.notebook.saveAs('b.docx')
    expect(one.notices).toEqual([])
    saveCopy.mockResolvedValueOnce({ path: 'c.docx', textOnly: false, editedTextOnly: false, undoDropped: true })
    await one.notebook.saveAs('c.docx')
    expect(one.notices).toEqual(['undoDropped'])
    await one.notebook.close()
  })
})
