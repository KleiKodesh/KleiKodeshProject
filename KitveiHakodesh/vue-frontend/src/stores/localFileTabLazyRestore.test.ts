import { describe, it, expect, vi, beforeEach } from 'vitest'
import { reactive, nextTick } from 'vue'
const tabs = reactive<{ tabs: any[]; activeTabId: string }>({ tabs: [], activeTabId: '1' })
const restoreTab = vi.fn()
vi.mock('./tabStore', () => ({ useTabStore: () => tabs }))
vi.mock('./localFileStore', () => ({ useLocalFileStore: () => ({ restoreTab }) }))
import { restoreLocalFileTabsLazily } from './localFileTabLazyRestore'

describe('PDF in the second pane after a restart', () => {
  beforeEach(() => restoreTab.mockClear())
  it('is restored together with the tab on screen', async () => {
    tabs.tabs = [{ id: '1', route: '/pdf-view' }, { id: '2', route: '/pdf-view', splitOf: '1' }]
    tabs.activeTabId = '1'
    restoreLocalFileTabsLazily()
    await nextTick()
    expect(restoreTab.mock.calls.map((c) => c[0])).toEqual(['1', '2'])
  })

  it('is restored when its split tab is switched to later', async () => {
    tabs.tabs = [{ id: '0', route: '/' }, { id: '1', route: '/' }, { id: '2', route: '/pdf-view', splitOf: '1' }]
    tabs.activeTabId = '0'
    restoreLocalFileTabsLazily()
    expect(restoreTab).not.toHaveBeenCalled()
    tabs.activeTabId = '1'
    await nextTick()
    expect(restoreTab.mock.calls.map((c) => c[0])).toEqual(['2'])
  })
})
