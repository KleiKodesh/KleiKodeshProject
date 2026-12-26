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

const MATCHER = new Uint8Array([1, 2, 3])

describe('the index a cached search came from', () => {
  beforeEach(() => { db.clear(); setActivePinia(createPinia()) })

  it('is kept with the results, an interrupted search included', async () => {
    const cache = useSearchCacheStore()
    await cache.init('key', 'word', true, [])
    cache.setIndex('another key', 'other', new Uint8Array([9]))
    cache.setIndex('key', 'stamp', MATCHER)
    cache.appendBatch('key', [hit])
    cache.flush('key')
    expect(await cache.get('key', 'word')).toMatchObject({ indexStamp: 'stamp', matcher: MATCHER, complete: false })
    await cache.markComplete('key')
    expect(await cache.get('key', 'word')).toMatchObject({ indexStamp: 'stamp', matcher: MATCHER, complete: true })
  })

  const metaBytes = () => (db.get('search:meta:key') as { bytes: number }).bytes
  const matchers = () => [...db.keys()].filter((key) => key.endsWith(':matcher'))

  it('the matcher is counted once in the entry\'s bytes, a resumed search included, and goes with the entry', async () => {
    const cache = useSearchCacheStore()
    await cache.init('key', 'word', true, [])
    cache.setIndex('key', 'stamp', MATCHER)
    cache.appendBatch('key', [hit])
    cache.flush('key')
    await cache.get('key', 'word')   // the queued writes landed
    const once = metaBytes()
    await cache.resume('key', [])
    cache.setIndex('key', 'stamp', new Uint8Array(10))
    await cache.markComplete('key')
    expect(metaBytes()).toBe(once + 10 - MATCHER.byteLength)
    expect((await cache.get('key', 'word'))!.matcher).toEqual(new Uint8Array(10))
    expect(matchers().length).toBe(1)
    await cache.remove('key')
    expect(matchers()).toEqual([])
  })

  it('results without their matcher are a miss; a search that found nothing needs none', async () => {
    const cache = useSearchCacheStore()
    await cache.init('key', 'word', true, [])
    cache.setIndex('key', 'stamp', null)
    await cache.markComplete('key')
    expect(await cache.get('key', 'word')).toMatchObject({ results: [], matcher: null })
    await cache.init('key', 'word', true, [])
    cache.setIndex('key', 'stamp', null)
    cache.appendBatch('key', [hit])
    await cache.markComplete('key')
    expect(await cache.get('key', 'word')).toBeNull()
  })

  it('an entry that names no index is a miss', async () => {
    const cache = useSearchCacheStore()
    await cache.init('key', 'word', true, [])
    cache.appendBatch('key', [hit])
    await cache.markComplete('key')
    expect(await cache.get('key', 'word')).toBeNull()
  })
})
