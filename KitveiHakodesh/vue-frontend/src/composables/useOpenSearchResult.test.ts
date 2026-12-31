// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/webview-host/bridge', async (original) => ({
  ...(await original<typeof import('@/webview-host/bridge')>()),
  hasNativeChromeTabs: true, isVstoEnvironment: false, navigatesDestinationsInPlace: false,
}))
vi.mock('@/utils/persistence', async (original) => ({
  ...(await original<typeof import('@/utils/persistence')>()),
  idbTabsGet: async () => null, idbTabsSet: async () => undefined, idbTabsDelete: async () => undefined, idbTabsDeleteByPrefix: async () => undefined,
  dbGet: async () => null, dbSet: async () => undefined, dbDelete: async () => undefined, dbCount: async () => 0, dbListEntries: async () => [],
}))
const target = { id: '' }
vi.mock('@/composables/usePaneNavigation', () => ({
  usePaneNavigation: () => ({ get activeTabId() { return target.id }, get openTargetTabId() { return target.id }, openTab: (tab: never) => useTabStore().openTab(tab) }),
}))

import { useTabStore } from '@/stores/tabStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useOpenSearchResult } from './useOpenSearchResult'

const PDF = { route: '/pdf-view' as const, title: 'a', localFileName: 'a.pdf', localFilePath: 'C:\\a.pdf' }
const DOC = { route: '/fast-doc-view' as const, title: 'b', localFileName: 'b.docx', localFilePath: 'C:\\b.docx' }
const BOOK = { route: '/book-view' as const, title: 'c', bookId: 7, openTocLineIndex: 3 }

describe('opening a search result (issue #466)', () => {
  let tabs: ReturnType<typeof useTabStore>
  beforeEach(() => {
    setActivePinia(createPinia())
    tabs = useTabStore()
    target.id = tabs.openTab({ route: '/search', title: 'results' }).id
  })
  const at = (id: string | undefined) => tabs.tabs.find((tab) => tab.id === id)

  it('split view: the book opens beside the results, which stay, and the next result takes the same pane', () => {
    const { openSearchResult: open } = useOpenSearchResult()
    open('split', BOOK)
    const pane = tabs.splitPaneOf(target.id)!
    expect(at(target.id)?.route).toBe('/search')
    expect(pane).toMatchObject({ route: '/book-view', bookId: 7, openTocLineIndex: 3 })
    const nonce = pane.navNonce
    open('split', { ...BOOK, openTocLineIndex: 9 })
    expect(tabs.splitPaneOf(target.id)).toMatchObject({ id: pane.id, openTocLineIndex: 9 })
    expect(at(pane.id)?.navNonce).not.toBe(nonce)
  })

  it('leaves nothing of the document the pane showed before', () => {
    const { openSearchResult: open } = useOpenSearchResult()
    open('split', { ...PDF, localFileHbBookId: '55' })
    open('split', { ...DOC, fastDocViewInitialHit: { blockIndex: 4 } })
    expect(tabs.splitPaneOf(target.id)).toMatchObject({ route: '/fast-doc-view', localFilePath: DOC.localFilePath, localFileHbBookId: undefined, fastDocViewInitialHit: { blockIndex: 4 } })
    open('split', BOOK)
    expect(tabs.splitPaneOf(target.id)).toMatchObject({ bookId: 7, localFilePath: undefined, fastDocViewInitialHit: undefined })
  })

  it('a search in the second pane opens its result in the first', () => {
    const paneId = tabs.openSplitPane(target.id, { route: '/search', title: 'results' })
    const hostId = target.id
    target.id = paneId
    const opened = vi.fn()
    useOpenSearchResult().openSearchResult('split', PDF, { opened })
    expect(opened).toHaveBeenCalledWith(hostId)
    expect(at(hostId)?.route).toBe('/pdf-view')
    expect(at(paneId)?.route).toBe('/search')
  })

  it('an unsaved PDF in the pane is asked about first: nothing opens and the focus is left to the question', () => {
    const { openSearchResult: open } = useOpenSearchResult()
    open('split', PDF)
    const guard = vi.spyOn(useBookViewStore(), 'hasUnsavedPdfChanges').mockReturnValue(true)
    const opened = vi.fn()
    expect(open('split', BOOK, { opened })).toBe(false)
    expect(opened).not.toHaveBeenCalled()
    expect(tabs.splitPaneOf(target.id)?.route).toBe('/pdf-view')
    guard.mockReturnValue(false)
    expect(open('split', BOOK, { opened })).toBe(true)
    expect(opened).toHaveBeenCalledOnce()
  })

  it('new tab and current tab do not split', () => {
    const { openSearchResult: open } = useOpenSearchResult()
    const before = tabs.tabs.length
    open('tab', BOOK)
    expect(at(target.id)?.route).toBe('/search')
    // No `opened` callback here, as the library search calls it: the tab opens all the same (issue #481).
    expect(tabs.tabs).toHaveLength(before + 1)
    expect(at(tabs.activeTabId)).toMatchObject({ route: '/book-view', bookId: 7, openTocLineIndex: 3 })
    const opened = vi.fn()
    open('tab', PDF, { opened })
    expect(opened).toHaveBeenCalledWith(tabs.activeTabId)
    open('current', BOOK)
    expect(at(target.id)?.route).toBe('/book-view')
    expect(tabs.splitPaneOf(target.id)).toBeUndefined()
  })

  it('a split tab opens results beside them, from either pane; an unsplit one as the toggle says', () => {
    const { placeFor } = useOpenSearchResult()
    const settings = useSettingsStore()
    const places = () => [placeFor(false), placeFor(true)]
    expect(places()).toEqual(['tab', 'current'])
    settings.searchOpenInNewTab = false
    expect(places()).toEqual(['current', 'tab'])
    const hostId = target.id
    const paneId = tabs.splitTab(hostId)
    expect(places()).toEqual(['split', 'tab'])
    target.id = paneId
    expect(places()).toEqual(['split', 'tab'])
    target.id = hostId
    tabs.closeSplitPane(hostId)
    expect(places()).toEqual(['current', 'tab'])
  })
})
