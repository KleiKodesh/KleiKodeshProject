// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/webview-host/bridge', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/webview-host/bridge')>(),
  hasNativeChromeTabs: true,
  disposeLocalFileHost: vi.fn(),
  restoreHbPdf: vi.fn(async () => null),
  openLocalFile: vi.fn(async (path: string) => ({ url: `served:${path}`, kind: path.endsWith('.pdf') ? 'pdf' : 'html' })),
}))

import { openLocalFile, restoreHbPdf } from '@/webview-host/bridge'
import { useLocalFileStore } from './localFileStore'
import { useTabStore } from './tabStore'

describe("a library book that is a file of the user's", () => {
  let tabs: ReturnType<typeof useTabStore>
  let files: ReturnType<typeof useLocalFileStore>
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    tabs = useTabStore()
    files = useLocalFileStore()
  })

  function openBook() {
    tabs.updateTab(tabs.activeTab.id, { route: '/books', title: 'catalog' })
    tabs.updateTab(tabs.activeTab.id, { route: '/book-view', title: 'my book', bookId: 7, openTocLineIndex: 3 })
    return tabs.activeTab.id
  }

  it('shows a Word file in the document viewer, and Back leaves it in one step', () => {
    const id = openBook()
    files.showBookFile(id, 'C:\\books\\my book.docx', 'my book')
    expect(tabs.activeTab).toMatchObject({ route: '/fast-doc-view', title: 'my book', localFilePath: 'C:\\books\\my book.docx', localFileName: 'my book.docx' })
    expect(tabs.activeTab.bookId).toBeUndefined()
    expect(tabs.activeTab.openTocLineIndex).toBeUndefined()
    tabs.goHistory(id, -1)
    expect(tabs.activeTab.route).toBe('/books')
    tabs.goHistory(id, 1)
    expect(tabs.activeTab).toMatchObject({ route: '/fast-doc-view', localFilePath: 'C:\\books\\my book.docx' })
    expect(tabs.activeTab.bookId).toBeUndefined()
  })

  it('serves a PDF and an HTML page to their viewers', async () => {
    files.showBookFile(openBook(), 'C:\\books\\a.PDF', 'a')
    expect(tabs.activeTab.route).toBe('/pdf-view')
    files.showBookFile(openBook(), 'C:\\books\\b.html', 'b')
    await vi.waitFor(() => expect(tabs.activeTab.localFileVirtualUrl).toBe('served:C:\\books\\b.html'))
    expect(tabs.activeTab.route).toBe('/html-view')
  })

  it('has one row in the recents: the file, not the book', () => {
    files.showBookFile(openBook(), 'C:\\books\\my book.docx', 'my book')
    expect(tabs.recentLocations.filter((l) => l.title === 'my book').map((l) => [l.route, l.bookId])).toEqual([['/fast-doc-view', undefined]])
  })

  it('keeps nothing of the document the tab showed before', async () => {
    const id = tabs.activeTab.id
    for (const file of ['C:\\a.docx', 'C:\\a.pdf']) {
      tabs.updateTab(id, { route: '/pdf-view', title: 'old', localFileHbBookId: '123', localFileHbBookTitle: 'old', localFileVirtualUrl: 'served:old', isOtzariaAddin: true, localFilePath: undefined })
      openBook()
      vi.mocked(openLocalFile).mockResolvedValueOnce(null)   // the file is gone
      files.showBookFile(id, file, 'mine')
      const clean = { localFilePath: file, localFileHbBookId: undefined, localFileVirtualUrl: undefined }
      expect(tabs.activeTab).toMatchObject(clean)
      expect(tabs.activeTab.isOtzariaAddin).toBeFalsy()
      tabs.goHistory(id, -1)
      tabs.goHistory(id, 1)
      expect(tabs.activeTab.localFilePath).toBe(file)
      expect(tabs.activeTab.localFileHbBookId).toBeUndefined()
      expect(tabs.recentLocations.find((l) => l.title === 'mine')?.localFileHbBookId).toBeUndefined()
    }
    expect(restoreHbPdf).not.toHaveBeenCalled()
  })

  it("carries the book's pin to the file, and keeps the file's own pin at the next open", () => {
    openBook()
    tabs.toggleLocationPin(tabs.recentLocations.find((l) => l.bookId === 7)!.id)
    files.showBookFile(tabs.activeTab.id, 'C:\\a.docx', 'my book')
    files.showBookFile(openBook(), 'C:\\a.docx', 'my book')
    expect(tabs.recentLocations.filter((l) => l.title === 'my book').map((l) => l.pinned)).toEqual([true])
  })

  it('reopens a file with no viewer from the recents on the page that says so', async () => {
    files.showBookFile(openBook(), 'C:\\a.epub', 'my book')
    await files.openFromHistory(tabs.recentLocations.find((l) => l.localFilePath === 'C:\\a.epub')!)
    expect(tabs.activeTab.route).toBe('/fast-doc-view')
  })
})
