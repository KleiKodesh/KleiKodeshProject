// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const host = vi.hoisted(() => ({ listeners: [] as ((msg: unknown) => void)[] }))
vi.mock('@/webview-host/bridge', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/webview-host/bridge')>(),
  hasNativeChromeTabs: true,
  disposeLocalFileHost: vi.fn(),
  openLocalFile: vi.fn(async (path: string) => ({ url: `served:${path}`, kind: 'pdf' })),
}))
vi.mock('@/webview-host/seforimDb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/webview-host/seforimDb')>(),
  onWebviewEvent: (listener: (msg: unknown) => void) => { host.listeners.push(listener); return () => {} },
}))

import { openLocalFile } from '@/webview-host/bridge'
import { useLocalFileStore } from './localFileStore'
import { useTabStore } from './tabStore'

const open = (filePath: string, page: number | null) => host.listeners.forEach((l) => l({ event: 'hostOpenPdf', filePath, page }))

describe('a PDF opened from outside at a page', () => {
  let tabs: ReturnType<typeof useTabStore>
  beforeEach(() => {
    localStorage.clear()
    host.listeners.length = 0
    setActivePinia(createPinia())
    tabs = useTabStore()
    useLocalFileStore()
  })

  it('takes over a lone home tab, then gets tabs of its own', async () => {
    open('C:\\s\\a.pdf', 5)
    await vi.waitFor(() => expect(tabs.activeTab.localFileVirtualUrl).toBe('served:C:\\s\\a.pdf'))
    expect(tabs.tabs).toHaveLength(1)
    expect(tabs.activeTab).toMatchObject({ route: '/pdf-view', title: 'a', localFileName: 'a.pdf', pdfInitialPage: 5 })
    open('C:\\s\\b.pdf', null)
    expect(tabs.tabs).toHaveLength(2)
    expect(tabs.activeTab.pdfInitialPage).toBeUndefined()
  })

  it('goes to the page in the tab that shows the file already', () => {
    open('C:\\s\\a.pdf', 5)
    const id = tabs.activeTab.id
    open('C:\\s\\b.pdf', 1)
    open('c:\\S\\A.pdf', 9)
    expect(tabs.tabs).toHaveLength(2)
    expect(tabs.activeTab.id).toBe(id)
    expect(tabs.activeTab.pdfInitialPage).toBe(9)
  })

  it('loads the file again in a tab where it could not be opened before', async () => {
    vi.mocked(openLocalFile).mockResolvedValueOnce(null)
    open('E:\\a.pdf', 5)
    await new Promise((done) => setTimeout(done))
    expect(tabs.activeTab.localFileVirtualUrl).toBeUndefined()
    const { id } = tabs.activeTab
    const count = tabs.tabs.length
    vi.mocked(openLocalFile).mockClear()
    open('E:\\a.pdf', 6)
    open('E:\\a.pdf', 7)
    await vi.waitFor(() => expect(tabs.activeTab.localFileVirtualUrl).toBe('served:E:\\a.pdf'))
    expect([tabs.activeTab.id, tabs.tabs.length]).toEqual([id, count])
    expect(tabs.activeTab.pdfInitialPage).toBe(7)
    expect(openLocalFile).toHaveBeenCalledTimes(1)
  })
})

describe('a recents row opened from the home page or the taskbar', () => {
  it('opens a document in a new tab where the reader stopped', async () => {
    localStorage.clear()
    setActivePinia(createPinia())
    const tabs = useTabStore()
    const file = 'C:\\s\\a.docx'
    const tab = tabs.openTab({ route: '/fast-doc-view', title: 'a', localFilePath: file })
    // (kept in memory; jsdom has no IndexedDB to store it in)
    tabs.setTabViewState(tab.id, { fastDocViewFile: file, fastDocViewBlockIndex: 40, fastDocViewBlockOffset: 2 }).catch(() => {})
    const row = tabs.recentLocations.find((l) => l.localFilePath === file)!
    await useLocalFileStore().openFromHistory(row, true)
    expect(tabs.activeTab.id).not.toBe(tab.id)
    expect(tabs.activeTab.openFilePlace).toMatchObject({ documentBlock: 40, documentBlockOffset: 2 })
  })
})
