// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const edit = vi.hoisted(() => vi.fn())
const told = vi.hoisted(() => vi.fn())
vi.mock('@/webview-host/notebooksApi', async (original) => ({ ...await original<object>(), fastDocViewEdit: edit, fastDocViewSaveEdits: vi.fn(async () => ({ summary: { documentId: 'two', blockCount: 1 }, changedOutside: false })) }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: true }) }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => ({ documentId: 'one', summary: { documentId: 'one', blockCount: 1 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), tellsChanges: vi.fn(), noteContentChanged: told })),
}))

import { useNotebookDocument } from './useNotebookDocument'

afterEach(() => { vi.useRealTimers() })

describe('typing and the lists read whole', () => {
  it('a letter keeps the outline and the lengths; a few hundred characters have them read again', async () => {
    vi.useFakeTimers()
    edit.mockImplementation(async (_id: string, action: { action: string }) => ({ blockCount: 1, hasEdits: action.action === 'text', recovered: false, droppedEdits: false, outlineKept: true }))
    const notebook = useNotebookDocument()
    await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath: 'outline.docx' })
    const type = async (text: string) => {
      told.mockClear()
      await notebook.edit({ action: 'text', block: 0, offset: 0, length: 0, text })
      return told.mock.calls[0]![0].outlineKept
    }
    expect(await type('a')).toBe(true)
    expect(await type('b'.repeat(200))).toBe(true)
    expect(await type('c'.repeat(200))).toBe(false)      // 401 since they were read
    expect(await type('d')).toBe(true)
    const closing = notebook.close()
    await vi.advanceTimersByTimeAsync(5000)
    await closing
  })
})
