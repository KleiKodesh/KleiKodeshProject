import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const db = vi.hoisted(() => ({ list: null as unknown }))
vi.mock('@/utils/persistence', () => ({
  dbGet: async () => db.list,
  dbUpdate: async (_db: string, _key: string, apply: (list: unknown) => unknown) => { db.list = apply(db.list) },
}))
vi.mock('@/webview-host/sharedData', () => ({ announceSharedChange: () => {}, onSharedChange: () => {} }))
import { frequentFoldersRevision, resetFrequentFoldersCache, useFrequentFoldersStore } from './frequentFoldersStore'

beforeEach(() => { db.list = null; resetFrequentFoldersCache(); setActivePinia(createPinia()) })
const settle = () => new Promise((done) => setTimeout(done))

it('a folder never opened from is pinned, first in the list, and leaves it when the pin is taken away', async () => {
  const store = useFrequentFoldersStore()
  store.trackFolderVisit('C:\\Used')
  await settle()
  const before = frequentFoldersRevision.value
  expect(await store.setFolderPin('D:\\Books', true)).toBe(true)
  expect((await store.getList()).map((e) => [e.name, !!e.pinned])).toEqual([['Books', true], ['Used', false]])
  expect(frequentFoldersRevision.value).toBe(before + 1)
  await store.setFolderPin('d:\\books', false)
  await settle()
  expect((await store.getList()).map((e) => e.name)).toEqual(['Used'])
  expect(db.list).toHaveLength(1)
})
it('a folder opened from keeps its place without the pin', async () => {
  const store = useFrequentFoldersStore()
  store.trackFolderVisit('C:\\Used')
  await settle()
  await store.setFolderPin('C:\\Used', true)
  await store.setFolderPin('C:\\Used', false)
  expect((await store.getList()).map((e) => [e.name, !!e.pinned])).toEqual([['Used', false]])
})
