// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

/** Each workspace keeps its own windows: saved when it is left, given to the host when it is opened again. */
const host = vi.hoisted(() => ({ open: '', asked: [] as (string | null)[] }))
vi.mock('@/webview-host/bridge', () => ({
  swapWindowLayout: async (next: string | null) => { host.asked.push(next); return host.open },
}))
vi.mock('./searchCacheStore', () => ({ useSearchCacheStore: () => ({ unpinAllWithPrefix: async () => {} }) }))
vi.mock('./recentLocations', () => ({ deleteRecentLocations: async () => {} }))
vi.mock('@/utils/persistence', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/persistence')>()),
  idbTabsDeleteByPrefix: async () => {},
  idbDeleteByPrefix: async () => {},
}))

import { useWorkspaceStore, windowLayoutKey } from './workspaceStore'
import { switchWorkspaceAndReload } from './switchWorkspaceAndReload'
import { lsGet } from '@/utils/persistence'

describe('the windows of a workspace', () => {
  beforeEach(() => {
    localStorage.clear()
    host.asked.length = 0
    window.__khsPageHost = true
    setActivePinia(createPinia())
    useWorkspaceStore().init()
  })

  it('are saved when it is left and come back with it; a new one has none', async () => {
    const store = useWorkspaceStore()
    const second = (await store.createWorkspace('b')).id
    host.open = 'layout of a'
    await switchWorkspaceAndReload(second)
    host.open = 'layout of b'
    await switchWorkspaceAndReload('default')
    host.open = 'layout of a, changed'
    await switchWorkspaceAndReload(second)
    expect(host.asked).toEqual([null, 'layout of a', 'layout of b'])
    expect(lsGet(windowLayoutKey('default'))).toBe('layout of a, changed')
  })

  it('go with a deleted workspace, and a switch to it does nothing', async () => {
    const store = useWorkspaceStore()
    const second = (await store.createWorkspace('b')).id
    host.open = 'x'
    await switchWorkspaceAndReload(second)
    await switchWorkspaceAndReload('default')
    await store.deleteWorkspace(second)
    expect(lsGet(windowLayoutKey(second))).toBeNull()
    const asked = host.asked.length
    await switchWorkspaceAndReload(second)
    expect(host.asked.length).toBe(asked)
    expect(store.activeId).toBe('default')
  })
})
