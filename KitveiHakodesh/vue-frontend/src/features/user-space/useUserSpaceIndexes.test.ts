import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'

const service = vi.hoisted(() => ({ data: new Map<string, unknown>(), indexes: [] as Record<string, unknown>[] }))
const state = (folder: string, more = {}) => ({ folder, phase: 'ready', lastPassUtcMs: 1, connected: true, pdfsWaitingForText: 0, ...more })
vi.mock('@/utils/persistence', () => ({
  dbGet: async (_db: string, key: string) => service.data.get(key) ?? null,
  dbUpdate: async (_db: string, key: string, change: (v: unknown) => unknown) => { service.data.set(key, change(service.data.get(key) ?? null)) },
}))
vi.mock('@/webview-host/sharedData', () => ({ announceSharedChange: () => {}, onSharedChange: () => () => {} }))
vi.mock('@/webview-host/bridge', () => ({
  userSpaceRootTitles: async (folders: string[]) => folders.map(() => ''),
  checkUserSpaceFolder: async () => ({ covered: true, reason: '', volume: null }),
  addUserSpaceVolumeFolders: async () => {}, removeUserSpaceVolumeFolder: async () => {},
  resolveUserSpaceVolumeFolders: async () => [], userSpaceVolumesStream: async function* () { await new Promise(() => {}); yield {} },
  folderIndexStatus: async () => ({ indexes: [...service.indexes] }),
  folderIndexStatusStream: async function* () {},
  folderIndexAdd: async (folder: string) => { service.indexes.push(state(folder)); return { folder, indexFolder: folder, created: true } },
  folderIndexSetPaused: async (folder: string, paused: boolean) => {
    const index = service.indexes.find((i) => i.folder === folder)
    if (index) Object.assign(index, { paused, phase: paused ? 'ready' : 'queued' })
    return !!index
  },
  folderIndexRemove: async (folder: string) => { service.indexes = service.indexes.filter((i) => i.folder !== folder); return { removed: true, directory: '', deleteError: '' } },
}))

import { useUserSpaceStore } from '@/stores/userSpaceStore'
import { useUserSpaceIndexes } from './useUserSpaceIndexes'

const open = () => { setActivePinia(createPinia()); return effectScope().run(() => ({ store: useUserSpaceStore(), spaces: useUserSpaceIndexes() }))! }
const paths = (store: ReturnType<typeof useUserSpaceStore>) => store.roots.map((r) => (r as { path: string }).path)

describe('the catalog and the indexes are one list', () => {
  beforeEach(() => { service.data.clear(); service.indexes = [] })

  it('indexing a folder puts it in the catalog', async () => {
    const { store, spaces } = open()
    await spaces.indexFolder('D:\\Books')
    expect(paths(store)).toEqual(['D:\\Books'])
    expect(spaces.isIndexed('D:\\Books')).toBe(true)
  })

  it('adding to the catalog does not index', async () => {
    const { store, spaces } = open()
    await store.ensureLoaded()
    store.addComputerFolder('D:\\Books')
    await spaces.adoptIndexedFolders()
    expect(service.indexes).toEqual([])
    expect(spaces.isIndexed('D:\\Books')).toBe(false)
  })

  it('a folder indexed before joins once; HebrewBooks does not; removed with its index, it stays away', async () => {
    service.indexes = [state('D:\\Old'), state('D:\\HB', { isHebrewBooks: true })]
    const { store, spaces } = open()
    await spaces.adoptIndexedFolders()
    await spaces.adoptIndexedFolders()
    expect(paths(store)).toEqual(['D:\\Old'])
    expect(spaces.userIndexes.value.map((i) => i.folder)).toEqual(['D:\\Old'])
    const key = 'computer:d:\\old'
    expect(spaces.indexesGoneWith(key)).toEqual(['D:\\Old'])
    for (const folder of spaces.indexesGoneWith(key)) await spaces.removeIndex(folder)
    store.remove(key)
    await spaces.adoptIndexedFolders()
    expect(paths(store)).toEqual([])
  })

  it('an index is paused and resumed, and the status says so; no index, no silence', async () => {
    service.indexes = [state('D:\\Books', { phase: 'building', pdfsWaitingForText: 3 })]
    const { spaces } = open()
    await spaces.setPaused('D:\\Books', true)
    expect(spaces.userIndexes.value[0]).toMatchObject({ paused: true, phase: 'ready', pdfsWaitingForText: 3 })
    await spaces.setPaused('D:\\Books', false)
    expect(spaces.userIndexes.value[0]).toMatchObject({ paused: false, phase: 'queued' })
    await expect(spaces.setPaused('D:\\Gone', true)).rejects.toThrow('D:\\Gone')
  })
})
