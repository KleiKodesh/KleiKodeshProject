// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

/** Each workspace keeps its own windows: saved when it is left, given to the host when it is opened again. */
const host = vi.hoisted(() => ({ open: '', asked: [] as (string | null)[], atStart: [] as (string | null)[] }))
vi.mock('@/webview-host/bridge', () => ({
  swapWindowLayout: async (next: string | null) => { host.asked.push(next); return host.open },
  swapStartupLayout: async (next: string | null) => { host.atStart.push(next); return host.open },
}))
vi.mock('./searchCacheStore', () => ({ useSearchCacheStore: () => ({ unpinAllWithPrefix: async () => {} }) }))
vi.mock('./recentLocations', () => ({ deleteRecentLocations: async () => {} }))
vi.mock('@/utils/persistence', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/persistence')>()),
  idbTabsDeleteByPrefix: async () => {},
  idbDeleteByPrefix: async () => {},
}))

import { useWorkspaceStore, windowLayoutKey } from './workspaceStore'
import { startInLaunchWorkspace, switchWorkspaceAndReload } from './switchWorkspaceAndReload'
import { lsGet, lsSet } from '@/utils/persistence'

/** A switch and the page load that follows it (jsdom does not reload). */
async function switchTo(id: string) {
  await switchWorkspaceAndReload(id)
  useWorkspaceStore().init()
}

describe('the windows of a workspace', () => {
  beforeEach(() => {
    localStorage.clear()
    host.asked.length = host.atStart.length = 0
    delete window.__khsStartWorkspace
    window.__khsPageHost = true
    setActivePinia(createPinia())
    useWorkspaceStore().init()
  })

  it('are saved when it is left and come back with it; a new one has none', async () => {
    const store = useWorkspaceStore()
    const second = (await store.createWorkspace('b')).id
    host.open = 'layout of a'
    await switchTo(second)
    host.open = 'layout of b'
    await switchTo('default')
    host.open = 'layout of a, changed'
    await switchTo(second)
    expect(host.asked).toEqual([null, 'layout of a', 'layout of b'])
    expect(lsGet(windowLayoutKey('default'))).toBe('layout of a, changed')
  })

  it('go with a deleted workspace, and a switch to it does nothing', async () => {
    const store = useWorkspaceStore()
    const second = (await store.createWorkspace('b')).id
    host.open = 'x'
    await switchTo(second)
    await switchTo('default')
    await store.deleteWorkspace(second)
    expect(lsGet(windowLayoutKey(second))).toBeNull()
    const asked = host.asked.length
    await switchTo(second)
    expect(host.asked.length).toBe(asked)
    expect(store.activeId).toBe('default')
  })
})

describe('until the page is gone after a switch', () => {
  it('its tabs are still stored under the workspace it loaded with', async () => {
    localStorage.clear()
    setActivePinia(createPinia())
    const store = useWorkspaceStore()
    store.init()
    const second = (await store.createWorkspace('b')).id
    await store.switchWorkspace(second)
    expect([store.activeId, store.loadedId, store.storageId]).toEqual([second, 'default', 'default'])
    expect(store.isLoadedDeleted()).toBe(false)
    store.init()
    expect(store.storageId).toBe(second)
    await store.deleteWorkspace(second)
    expect(store.isLoadedDeleted()).toBe(true)
  })
})

describe('the app started with a workspace to open', () => {
  let second = ''
  beforeEach(async () => {
    localStorage.clear()
    host.asked.length = host.atStart.length = 0
    window.__khsPageHost = true
    setActivePinia(createPinia())
    useWorkspaceStore().init()
    second = (await useWorkspaceStore().createWorkspace('b')).id
    host.open = 'layout at close'
  })

  it('starts in it, with its own windows, and keeps those of the one it was closed in', async () => {
    lsSet(windowLayoutKey(second), 'layout of b')
    window.__khsStartWorkspace = second
    await startInLaunchWorkspace()
    const store = useWorkspaceStore()
    expect([store.activeId, store.storageId]).toEqual([second, second])
    expect(host.atStart).toEqual(['layout of b'])
    expect(host.asked).toEqual([])
    expect(lsGet(windowLayoutKey('default'))).toBe('layout at close')
  })

  it.each(['default', 'gone', undefined])('nothing changes for %s', async (id) => {
    window.__khsStartWorkspace = id
    await startInLaunchWorkspace()
    expect(useWorkspaceStore().storageId).toBe('default')
    expect(host.atStart).toEqual([])
  })
})
