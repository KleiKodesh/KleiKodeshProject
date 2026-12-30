// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const host = vi.hoisted(() => ({ listeners: [] as ((msg: unknown) => void)[], cancel: vi.fn() }))
vi.mock('@/webview-host/bridge', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/webview-host/bridge')>(),
  getHbDownloadProgress: vi.fn(async () => ({ active: false, received: 0, total: 0 })),
  cancelHbDownload: host.cancel,
}))
vi.mock('@/webview-host/seforimDb', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/webview-host/seforimDb')>(),
  onWebviewEvent: (listener: (msg: unknown) => void) => { host.listeners.push(listener); return () => {} },
}))
// The recent documents are saved to a database jsdom does not have.
vi.mock('./recentLocations', async (importOriginal) => ({
  ...await importOriginal<typeof import('./recentLocations')>(),
  saveRecentLocations: vi.fn(async () => {}),
}))

import { useLocalFileStore } from './localFileStore'
import { useTabStore } from './tabStore'

describe('a HebrewBooks download in a tab', () => {
  let store: ReturnType<typeof useLocalFileStore>
  let tabs: ReturnType<typeof useTabStore>
  let tabId: string
  const stalled = (bookId: string) => host.listeners.forEach((l) => l({ event: 'hbPdfCancelled', tabId, bookId, stalled: true }))
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    host.listeners.length = 0
    host.cancel.mockClear()
    setActivePinia(createPinia())
    tabs = useTabStore()
    store = useLocalFileStore()
    tabId = tabs.activeTab.id
    store.startHbDownload('a', tabId, '1')
  })
  afterEach(() => { vi.useRealTimers() })

  it('waits for the service, which tries the other sources, however long nothing arrives', async () => {
    await vi.advanceTimersByTimeAsync(120_000)
    expect(host.cancel).not.toHaveBeenCalled()
    expect(store.downloadFailures[tabId]).toBeUndefined()
    expect(tabs.activeTab.localFileConverting).toBe(true)
  })

  it('shows that it stalled once the service says so', () => {
    stalled('1')
    expect(store.downloadFailures[tabId]).toBeTruthy()
    expect(tabs.activeTab.localFileConverting).toBe(false)
  })

  it("does not take an earlier book's late failure for the book shown now", () => {
    store.startHbDownload('b', tabId, '2')
    stalled('1')
    expect(store.downloadFailures[tabId]).toBeUndefined()
    expect(tabs.activeTab.localFileConverting).toBe(true)
  })
})
