// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const edit = vi.hoisted(() => vi.fn())
vi.mock('@/webview-host/notebooksApi', async (original) => ({ ...await original<object>(), fastDocViewEdit: edit }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: true }) }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => ({ documentId: 'one', summary: { documentId: 'one', blockCount: 1 }, release: vi.fn(async () => {}), retire: vi.fn(), noteContentChanged: vi.fn() })),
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
