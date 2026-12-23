// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const edit = vi.hoisted(() => vi.fn())
const saveEdits = vi.hoisted(() => vi.fn())
/** What each open copy tells when another view found it changed on the disk. */
const retired = vi.hoisted(() => [] as (() => void)[])
vi.mock('@/webview-host/notebooksApi', async (original) => ({ ...await original<object>(), fastDocViewEdit: edit, fastDocViewSaveEdits: saveEdits }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: true }) }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => ({ documentId: 'one', summary: { documentId: 'one', blockCount: 1 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), noteContentChanged: vi.fn(), onRetired: (told: () => void) => { retired.push(told); return () => {} } })),
}))

import { useNotebookDocument } from './useNotebookDocument'

const STARTED = { blockCount: 1, hasEdits: false, recovered: false, droppedEdits: false }
afterEach(() => edit.mockReset())

/** A view of `filePath` and the notices it got. */
function view() {
  const notebook = useNotebookDocument()
  const notices: string[] = []
  notebook.onNotice((notice) => notices.push(notice))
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
    await expect(first.notebook.edit(plan(1), undefined, undefined, () => null)).rejects.toThrow()
    expect(replaces().length).toBe(1)
    await Promise.all([first.notebook.close(), second.notebook.close()])
  })
  it('goes to the copy a save before it opened (its new id)', async () => {
    edit.mockImplementation(async (_id: string, action: { action: string }) => ({ ...STARTED, hasEdits: action.action === 'split' }))
    saveEdits.mockImplementation(async () => ({ summary: { documentId: 'two', blockCount: 1 }, changedOutside: false }))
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

describe('what the file says of editing it', () => {
  it('is told to every view, and read again when the file is opened again', async () => {
    let started: object = { ...STARTED, tracksChanges: true, protection: 'trackedChanges' }
    edit.mockImplementation(async (_id: string, action: { action: string }) => action.action === 'start' ? started : STARTED)
    const [first, second] = [view(), view()]
    expect([first.notebook.tracksChanges.value, first.notebook.protection.value]).toEqual([false, null])
    await first.show('locked.docx')
    await second.show('locked.docx')
    for (const { notebook } of [first, second]) expect([notebook.tracksChanges.value, notebook.protection.value]).toEqual([true, 'trackedChanges'])
    started = STARTED
    await first.notebook.revertToFile()
    expect([second.notebook.tracksChanges.value, second.notebook.protection.value]).toEqual([false, null])
    await Promise.all([first.notebook.close(), second.notebook.close()])
  })

  it('is read again when Word saved the file while it is open here: a lock taken off, a lock set', async () => {
    const LOCKED = { ...STARTED, protection: 'readOnly' }
    let started: object = LOCKED
    let changed = false
    edit.mockImplementation(async (_id: string, action: { action: string }) => {
      if (action.action === 'start') return started
      if (changed) { changed = false; throw new Error('FastDocViewSourceChanged') }
      return STARTED
    })
    const one = view()
    await one.show('word.docx')
    expect(one.notebook.protection.value).toBe('readOnly')
    // read only, nothing is sent from here: the view that reads the file finds the change
    started = STARTED
    retired.at(-1)!()
    await vi.waitFor(() => expect(one.notebook.protection.value).toBeNull())
    // editable: the next edit finds it, and is asked again of a file that is locked now (the service refuses it)
    started = LOCKED
    changed = true
    await one.notebook.edit({ action: 'split', block: 0, offset: 0 })
    expect(one.notebook.protection.value).toBe('readOnly')
    await one.notebook.close()
  })

  it('leaves edits of an earlier session to be saved, though the file is locked', async () => {
    let held = true
    edit.mockImplementation(async (_id: string, action: { action: string }) => ({ ...STARTED, protection: 'readOnly', hasEdits: held, recovered: held && action.action === 'start' }))
    saveEdits.mockImplementation(async () => { held = false; return { summary: { documentId: 'two', blockCount: 1 }, changedOutside: false } })
    saveEdits.mockClear()
    const one = view()
    await one.show('left.docx')
    expect([one.notices, one.notebook.protection.value, one.notebook.hasUnsavedEdits.value]).toEqual([['recovered'], 'readOnly', true])
    one.notebook.keepRecovered()
    expect(await one.notebook.saveHeld()).toBe(true)
    expect([saveEdits.mock.calls.length, one.notebook.hasUnsavedEdits.value]).toEqual([1, false])
    await one.notebook.close()
  })
})
