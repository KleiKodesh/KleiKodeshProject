// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const edit = vi.hoisted(() => vi.fn())
const active = vi.hoisted(() => ({ window: undefined as unknown as Window }))
const saveEdits = vi.hoisted(() => vi.fn())
const keptVersions = vi.hoisted(() => vi.fn(async (_path: string, _told?: string[]): Promise<string[]> => []))
const openShared = vi.hoisted(() => vi.fn())
const reveal = vi.hoisted(() => vi.fn(async () => true))
vi.mock('@/webview-host/notebooksApi', async (original) => ({ ...await original<object>(), fastDocViewEdit: edit, fastDocViewSaveEdits: saveEdits, fastDocViewKeptVersions: keptVersions }))
vi.mock('@/webview-host/bridge', () => ({ hasNativeChromeTabs: true, revealFileInFolder: reveal }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => ({ fastDocViewAutoSave: true }) }))
vi.mock('@/composables/detachedWindow/hostWindow', () => ({ useHostWindow: () => window, activeHostWindow: () => active.window }))
vi.mock('@/i18n', () => ({ t: (key: string, named?: { count?: number }) => (named?.count ?? 1) > 1 ? `${key} ${named!.count}` : key }))
vi.mock('@/features/fast-doc-view/fastDocViewSharedOpens', () => ({
  acquireSharedOpen: vi.fn(async (...args: unknown[]) => openShared(...args) ?? ({ documentId: 'one', summary: { documentId: 'one', blockCount: 1, version: 0 }, release: vi.fn(async () => {}), retire: vi.fn(), replace: vi.fn(), tellsChanges: vi.fn(), noteContentChanged: vi.fn() })),
}))

import { updateToast, useToast } from '@/composables/useToast'
import { useNotebookDocument } from './useNotebookDocument'
import { useNotebookNotices } from './useNotebookNotices'

const toast = useToast()
const started = (more: object) => edit.mockResolvedValue({ blockCount: 1, version: 0, hasEdits: false, recovered: false, droppedEdits: false, ...more })

async function open(filePath: string) {
  const notebook = useNotebookDocument()
  useNotebookNotices(notebook)
  await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath })
  return notebook
}

beforeEach(() => { active.window = window; vi.useFakeTimers(); toast.dropToastsOf(window); edit.mockReset(); openShared.mockReset(); reveal.mockClear(); keptVersions.mockReset(); keptVersions.mockResolvedValue([]) })
afterEach(() => { vi.useRealTimers() })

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
  it('comes after the dropped edits, once those were read', async () => {
    started({ keptVersionPaths: ['D:\\n\\b.kept'], droppedEdits: true })
    const first = await open('both.docx')
    expect(toast.message.value).toBe('notebooks.droppedEdits')
    toast.closeToast()
    expect(toast.message.value).toBe('notebooks.keptVersion')
    await first.close()
  })
  it('a file that does not open: the failure is told at once, the kept version after it and only then marked told', async () => {
    openShared.mockImplementation(() => { throw new Error('no such file') })
    keptVersions.mockResolvedValue(['lost.kept'])
    const notebook = useNotebookDocument()
    useNotebookNotices(notebook)
    await notebook.load({ folder: '', categoryPath: [], title: 'x', filePath: 'lost.docx' }).catch(() => toast.showToast('openFileFailed', { variant: 'error' }))
    expect(toast.message.value).toBe('openFileFailed')
    vi.advanceTimersByTime(3500)
    expect(toast.message.value).toBe('notebooks.keptVersion')
    expect(keptVersions.mock.calls).toEqual([['lost.docx']])
    vi.advanceTimersByTime(10000)
    expect(toast.message.value).toBe(null)
    expect(keptVersions.mock.calls).toEqual([['lost.docx'], ['lost.docx', ['lost.kept']]])
    await notebook.close()
  })
  it('a save that kept one and could not keep the undo: "saved" covers neither', async () => {
    started({})
    const notebook = await open('covered.docx')
    started({ hasEdits: true })
    await notebook.edit({ action: 'split', block: 0, offset: 0 })
    started({ keptVersionPaths: ['c.kept'] })
    saveEdits.mockResolvedValue({ summary: { documentId: 'two', blockCount: 1, version: 0 }, changedOutside: false, historyKept: false })
    await notebook.save()
    toast.showToast('saved')
    const told = []
    for (; toast.message.value; toast.closeToast()) told.push(toast.message.value)
    expect(told).toEqual(['notebooks.undoDropped', 'notebooks.keptVersion', 'saved'])
    await notebook.close()
  })
})

describe('banners beside one that stays', () => {
  it('an error is shown at once and lost to no other: both that stay come back after it', () => {
    toast.showToast('stays', { stays: true })
    toast.showToast('waits')
    toast.showToast('error', { variant: 'error' })
    toast.showToast('stays too', { stays: true })
    const told = []
    for (; toast.message.value; toast.closeToast()) told.push(toast.message.value)
    expect(told).toEqual(['error', 'stays', 'waits', 'stays too'])
  })
  it('of another window is shown at once, the one that stays comes back after it', () => {
    toast.showToast('stays', { stays: true })
    active.window = {} as Window
    toast.showToast('elsewhere')
    expect(toast.message.value).toBe('elsewhere')
    vi.advanceTimersByTime(3500)
    expect([toast.message.value, toast.targetWindow.value === window]).toEqual(['stays', true])
  })
  it('waits for an error of another window', () => {
    toast.showToast('error', { variant: 'error' })
    active.window = {} as Window
    toast.showToast('stays', { stays: true })
    expect(toast.message.value).toBe('error')
    toast.closeToast()
    expect(toast.message.value).toBe('stays')
    toast.closeToast()
  })
  it('a job\'s banner waiting behind it is updated and closed by its id', () => {
    toast.showToast('stays', { stays: true })
    const id = toast.showToast('job', { duration: 0, progress: 0 })
    updateToast(id, 'job 2', 50)
    toast.closeToast()
    expect([toast.message.value, toast.progress.value]).toEqual(['job 2', 50])
    toast.dismissToast(id)
    expect(toast.message.value).toBe(null)
    toast.showToast('stays', { stays: true })
    toast.showToast('saving', { duration: 0 })
    toast.dismissToast()      // a cancelled save takes back its own banner, not the one that stays
    toast.closeToast()
    expect(toast.message.value).toBe(null)
  })
})
