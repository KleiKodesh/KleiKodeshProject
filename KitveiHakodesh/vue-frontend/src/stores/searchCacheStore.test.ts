import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { FullTextSearchResult } from '@/features/full-text-search/fullTextSearchTypes'

const db = new Map<string, unknown>()
vi.mock('@/utils/persistence', () => ({
  idbGet: async (key: string) => structuredClone(db.get(key) ?? null),
  idbSet: async (key: string, value: unknown) => { db.set(key, structuredClone(value)) },
  idbDelete: async (key: string) => { db.delete(key) },
  idbDeleteByPrefix: async (prefix: string) => { for (const key of [...db.keys()]) if (key.startsWith(prefix)) db.delete(key) },
  idbUpdate: async (key: string, change: (value: unknown) => unknown) => { db.set(key, change(structuredClone(db.get(key) ?? null))) },
}))
vi.mock('@/webview-host/sharedData', () => ({ withSharedLock: (_name: string, work: () => Promise<unknown>) => work() }))

const { useSearchCacheStore } = await import('./searchCacheStore')

const hit = { lineId: 5, bookId: 1, indexPosition: 9, score: 0, wordDistance: 0, snippetStart: 0, snippetEnd: 0, snippetFlags: 0, snippetMarks: [] } as unknown as FullTextSearchResult

describe('the index a cached search came from', () => {
  beforeEach(() => { db.clear(); setActivePinia(createPinia()) })

  it('is kept with the results, an interrupted search included', async () => {
    const cache = useSearchCacheStore()
    await cache.init('key', 'word', true, [])
    cache.setIndexStamp('another key', 'other')
    cache.setIndexStamp('key', 'stamp')
    cache.appendBatch('key', [hit])
    cache.flush('key')
    expect(await cache.get('key', 'word')).toMatchObject({ indexStamp: 'stamp', complete: false })
    await cache.markComplete('key')
    expect(await cache.get('key', 'word')).toMatchObject({ indexStamp: 'stamp', complete: true })
  })

  it('an entry that names no index is a miss', async () => {
    const cache = useSearchCacheStore()
    await cache.init('key', 'word', true, [])
    cache.appendBatch('key', [hit])
    await cache.markComplete('key')
    expect(await cache.get('key', 'word')).toBeNull()
  })
})
