// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const edit = vi.hoisted(() => vi.fn())
const reveal = vi.hoisted(() => vi.fn(async () => true))
vi.mock('@/webview-host/notebooksApi', async (original) => ({ ...await original<object>(), fastDocViewEdit: edit, fastDocViewKeptVersions: vi.fn(async () => []) }))
vi.mock('@/webview-host/bridge', () => ({ revealFileInFolder: reveal }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: true }) }))
vi.mock('@/composables/detachedWindow/hostWindow', () => ({ useHostWindow: () => window, activeHostWindow: () => window }))
vi.mock('@/i18n', () => ({ t: (key: string, named?: { count?: number }) => (named?.count ?? 1) > 1 ? `${key} ${named!.count}` : key }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async () => ({ documentId: 'one', summary: { documentId: 'one', blockCount: 1 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), noteContentChanged: vi.fn() })),
}))

import { useToast } from '@/composables/useToast'
import { useNotebookDocument } from './useNotebookDocument'
import { useNotebookNotices } from './useNotebookNotices'

const toast = useToast()
const started = (more: object) => edit.mockResolvedValue({ blockCount: 1, hasEdits: false, recovered: false, droppedEdits: false, ...more })

async function open(filePath: string) {
  const notebook = useNotebookDocument()
  useNotebookNotices(notebook)
  await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath })
  return notebook
}

beforeEach(() => { edit.mockReset(); reveal.mockClear(); toast.dismissToast() })

describe('another version kept beside the file', () => {
  it('is told in one line, a click shows it in its folder', async () => {
    started({ keptVersionPaths: ['D:\\n\\a.kept'] })
    const notebook = await open('kept.docx')
    expect(toast.message.value).toBe('notebooks.keptVersion')
    expect(toast.variant.value).toBe('info')
    toast.onClick.value!()
    expect(reveal).toHaveBeenCalledWith('D:\\n\\a.kept')
    await notebook.close()
  })
  it('two at once are told together, a click shows the newest', async () => {
    started({ keptVersionPaths: ['D:\\n\\new.kept', 'D:\\n\\old.kept'] })
    const notebook = await open('two.docx')
    expect(toast.message.value).toBe('notebooks.keptVersion 2')
    toast.onClick.value!()
    expect(reveal).toHaveBeenCalledWith('D:\\n\\new.kept')
    await notebook.close()
  })
  it('waits when dropped edits are told', async () => {
    started({ keptVersionPaths: ['D:\\n\\b.kept'], droppedEdits: true })
    const first = await open('both.docx')
    expect(toast.message.value).toBe('notebooks.droppedEdits')
    await first.close()
    started({})
    const second = await open('both.docx')
    expect(toast.message.value).toBe('notebooks.keptVersion')
    await second.close()
  })
})
