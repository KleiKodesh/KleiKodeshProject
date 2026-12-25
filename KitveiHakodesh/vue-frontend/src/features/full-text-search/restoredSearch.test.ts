import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { SearchCacheEntry } from '@/stores/searchCacheStore'
import { SORT_BIT_OUT_OF_ORDER } from './fullTextSearchRelevance'
import type { FullTextSearchResult } from './fullTextSearchTypes'
import type { IndexingState } from './useFullTextSearchIndexingStatus'
import { SNIPPET_FLAG_PENDING } from './fullTextSearchTypes'

// A search restored from the cache: shown at once, and searched again when the index is another one now.
// A search the index left (replaced under it, or not ready): run again by itself.

/** A frame, or what happens between two frames. */
type Step = Record<string, unknown> | (() => Promise<void>)
let frames: Record<string, unknown>[] = []
/** The frames of the streams before the last ones (`frames`). */
let earlier: Step[][] = []
const serviceStream = vi.fn((_op: string, _args: Record<string, unknown>) => {
  const mine: Step[] = earlier.shift() ?? frames
  return (async function* () {
    for (const step of mine) {
      if (typeof step === 'function') await step()
      else yield step
    }
  })()
})
vi.mock('@/webview-host/serviceClient', () => ({ serviceStream, serviceCall: vi.fn() }))
/** The service's answer for rows: located by their line ids, the index being another one than their search's. */
const byLineId = async (args: Record<string, unknown>) => ({
  hits: (args.lineIds as number[]).map((lineId) => ({ lineId, score: 0, snippetStart: 2, snippetEnd: 5, snippetFlags: 0, snippetMarks: [] })),
  terms: [], indexChanged: true, notReady: false,
})
const ftsEvaluateLines = vi.fn(byLineId)
const ftsIndexStamp = vi.fn(async (): Promise<string | null> => 'now')
vi.mock('@/webview-host/seforimApi', () => ({
  ftsIndexStamp, isScopeWithin: async () => true, filterBooksBySelection: async (ids: number[]) => ids, orderBooks: async (ids: number[]) => ids,
  ftsEvaluateLines, ftsResultRows: async () => [],
}))
vi.mock('@/webview-host/semanticApi', () => ({ semanticSearch: vi.fn() }))
vi.mock('@/stores/bookSummaries', () => ({ seedBookSummaries: vi.fn() }))
vi.mock('@/i18n', () => ({ t: (key: string) => key }))
vi.mock('./useFullTextSearchIndexingStatus', async () => {
  const { ref } = await import('vue')
  return {
    indexBookOrder: ref('catalogOrder'),
    INDEX_ASK_AGAIN_MS: ASK_AGAIN,
    isIndexSearchable: (s: IndexingState) => s.isReady,
    isIndexSettled: (s: IndexingState) => s.isReady && !s.isIndexing && !s.isUpdating,
    whenFullTextSearchIndex: async (reached: (s: IndexingState) => boolean, wanted: () => boolean, unavailable?: () => void) => {
      while (wanted() && !reached(index)) {
        if (index.buildFailed) unavailable?.()
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      return wanted()
    },
  }
})
const ASK_AGAIN = 100
const READY = { isReady: true, isIndexing: false, buildFailed: false, dbNotFound: false } as IndexingState
let index = READY
vi.mock('@/stores/settingsStore', async () => {
  const { defineStore } = await import('pinia')
  return {
    useSettingsStore: defineStore('settings', {
      state: () => ({ searchMaxWordDistance: 10, searchRequireOrdered: false, searchContextMarginWords: 30, searchSemantic: false, searchCombined: false }),
    }),
  }
})
let cached: SearchCacheEntry | null = null
const cache = {
  get: vi.fn(async () => cached), init: vi.fn(async () => {}), resume: vi.fn(async () => true), setIndexStamp: vi.fn(),
  appendBatch: vi.fn(), flush: vi.fn(), markComplete: vi.fn(async () => {}), remove: vi.fn(async () => {}), pin: vi.fn(async () => {}),
}
vi.mock('@/stores/searchCacheStore', () => ({ useSearchCacheStore: () => cache }))

const { useFullTextSearch } = await import('./useFullTextSearch')
const { ensureSnippets, snippetHtmlOf } = await import('./fullTextSearchSnippets')

const hit = (lineId: number, indexPosition: number) => ({
  lineId, bookId: 1, indexPosition, score: 0, wordDistance: 0, snippetStart: 0, snippetEnd: 0, snippetFlags: 0, snippetMarks: [], bookFlags: 0,
}) as unknown as FullTextSearchResult
const entry = (complete: boolean): SearchCacheEntry =>
  ({ results: [hit(1, 11), hit(2, 12)], terms: [], complete, indexingComplete: true, indexStamp: 'then' })

function search() {
  return effectScope(true).run(() => useFullTextSearch(() => false))!
}
const lines = (s: ReturnType<typeof search>) => s.results.value.map((r) => r.lineId)
const aWhile = () => new Promise((resolve) => setTimeout(resolve, 20))

describe('a search restored from the cache', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    index = READY
    earlier = []
    frames = [
      { indexStamp: 'now', restarted: true, results: [], done: false },
      { results: [hit(7, 3)], bookFlags: [1, 0], done: false },
      { results: [], done: true },
    ]
  })

  it('runs again from the start when the index changed since', async () => {
    cached = entry(true)
    ftsIndexStamp.mockResolvedValueOnce('now')
    const s = search()
    expect(await s.loadCachedResults('word')).toBe(true)
    await vi.waitFor(() => expect(cache.markComplete).toHaveBeenCalled())
    expect(lines(s)).toEqual([7])
    expect(serviceStream).toHaveBeenCalledTimes(1)
    // the held hits stay shown until the service says that the index is another one
    expect(serviceStream.mock.calls[0]![1]).toMatchObject({ resumeAfterPosition: 12, indexStamp: 'then', afterOthers: true })
    expect(cache.setIndexStamp).toHaveBeenCalledWith(expect.any(String), 'now')
  })

  it('searches nothing when the index is the same', async () => {
    cached = entry(true)
    ftsIndexStamp.mockResolvedValueOnce('then')
    const s = search()
    await s.loadCachedResults('word')
    await vi.waitFor(() => expect(ftsIndexStamp).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(lines(s)).toEqual([1, 2])
    expect(serviceStream).not.toHaveBeenCalled()
  })

  it('resumes an unfinished one after the last position held, under the stamp held', async () => {
    cached = entry(false)
    frames[0] = { indexStamp: 'then', restarted: false, results: [], done: false }
    const s = search()
    await s.loadCachedResults('word')
    await vi.waitFor(() => expect(cache.markComplete).toHaveBeenCalled())
    expect(serviceStream.mock.calls[0]![1]).toMatchObject({ resumeAfterPosition: 12, indexStamp: 'then' })
    expect(lines(s)).toEqual([1, 2, 7])
  })

  it('drops the hits held when the resumed stream says the index changed', async () => {
    cached = entry(false)
    const s = search()
    await s.loadCachedResults('word')
    await vi.waitFor(() => expect(cache.markComplete).toHaveBeenCalled())
    expect(lines(s)).toEqual([7])
    expect(cache.init).toHaveBeenCalled()
  })

  for (const [name, stamp, held] of [['resumed', 'then', [1, 2]], ['restarted', 'now', []]] as const) {
    it(`a ${name} stream's terms and sort bits are read off its own table`, async () => {
      // the held run's table numbers the words the other way round, after one the new run never sends
      cached = { ...entry(false), terms: ['x', 'b', 'a'] }
      frames = [
        { indexStamp: stamp, restarted: name === 'restarted', results: [], done: false },
        { newTerms: ['a', 'b'], bookFlags: [1, 0], done: false, results: [
          { ...hit(7, 13), sortTerms: [0, 1], snippetMarks: [0, 1, 0, 2, 1, 1] }, { ...hit(8, 14), sortTerms: [1, 0] },
        ] },
        { results: [], done: true },
      ]
      const s = search()
      await s.loadCachedResults('a b')
      await vi.waitFor(() => expect(cache.markComplete).toHaveBeenCalled())
      expect(lines(s)).toEqual([...held, 7, 8])
      const [seven, eight] = s.results.value.slice(-2)
      expect(s.matchedTermsOf(seven!)).toEqual(['a', 'b'])
      expect([seven!.sortBits, eight!.sortBits]).toEqual([0, SORT_BIT_OUT_OF_ORDER])
    })
  }

  it.each([['the same index', 'then', [1, 2], 0], ['another one', 'now', [7], 1]])(
    'waits for a build going on, then asks the index once: %s', async (_what, stamp, expected, searches) => {
      cached = entry(true)
      index = { ...READY, isIndexing: true }   // searchable, and still being built
      ftsIndexStamp.mockResolvedValue(stamp)
      const s = search()
      await s.loadCachedResults('word')
      await aWhile()
      expect(ftsIndexStamp).not.toHaveBeenCalled()
      expect(serviceStream).not.toHaveBeenCalled()
      expect(lines(s)).toEqual([1, 2])
      index = READY
      await vi.waitFor(() => expect(lines(s)).toEqual(expected))
      await aWhile()
      expect(ftsIndexStamp).toHaveBeenCalledTimes(1)
      expect(serviceStream).toHaveBeenCalledTimes(searches)
    })

  it('made while the index was built: kept when the finished index is the same one', async () => {
    cached = { ...entry(true), indexingComplete: false }
    ftsIndexStamp.mockResolvedValueOnce('then')
    const s = search()
    await s.loadCachedResults('word')
    await aWhile()
    expect(lines(s)).toEqual([1, 2])
    expect(serviceStream).not.toHaveBeenCalled()
  })

  it('searches nothing for a page that is gone', async () => {
    cached = entry(true)
    index = { ...READY, isReady: false, isIndexing: true }
    const scope = effectScope(true)
    const s = scope.run(() => useFullTextSearch(() => false))!
    await s.loadCachedResults('word')
    scope.stop()
    index = READY
    await aWhile()
    expect(ftsIndexStamp).not.toHaveBeenCalled()
  })

  /** Restored, compared with the index and found the same; the rows are not located yet. */
  async function restoredPending() {
    const pending = (lineId: number, position: number) => ({ ...hit(lineId, position), snippetFlags: SNIPPET_FLAG_PENDING }) as FullTextSearchResult
    cached = { ...entry(true), results: [pending(1, 11), pending(2, 12)] }
    ftsIndexStamp.mockResolvedValueOnce('then')
    const s = search()
    await s.loadCachedResults('word')
    await aWhile()
    return s
  }

  it('a library update runs: the results stay and their rows are located by line id; searched again once, after it', async () => {
    const s = await restoredPending()
    index = { ...READY, isUpdating: true }
    const [first, second] = s.results.value.slice()
    await ensureSnippets([first!])      // after one commit of the update
    await ensureSnippets([second!])     // and after another one
    await aWhile()
    expect(ftsEvaluateLines.mock.calls[0]![0]).toMatchObject({ positions: [11], indexStamp: 'then' })
    expect([first!.snippetFlags, second!.snippetFlags, second!.snippetEnd]).toEqual([0, 0, 5])
    expect(lines(s)).toEqual([1, 2])
    expect(serviceStream).not.toHaveBeenCalled()
    index = READY
    await vi.waitFor(() => expect(lines(s)).toEqual([7]))
    await aWhile()
    expect(serviceStream).toHaveBeenCalledTimes(1)
  })

  it('no index to read when a row is shown: the row waits, then is asked for again, and nothing is searched', async () => {
    const s = await restoredPending()
    index = { ...READY, isReady: false }
    ftsEvaluateLines.mockResolvedValueOnce({ hits: [], terms: [], indexChanged: false, notReady: true })
    const [first] = s.results.value
    await ensureSnippets([first!])
    expect(snippetHtmlOf(first!)).toBeUndefined()   // the row on screen
    await aWhile()
    expect(ftsEvaluateLines).toHaveBeenCalledTimes(1)   // not asked over and over meanwhile
    expect(first!.snippetFlags).toBe(SNIPPET_FLAG_PENDING)
    ftsEvaluateLines.mockImplementation(async (args) => ({ ...await byLineId(args), indexChanged: false }))
    index = READY
    await vi.waitFor(() => { snippetHtmlOf(first!); expect(first!.snippetFlags).toBe(0) })
    ftsEvaluateLines.mockImplementation(byLineId)
    expect(serviceStream).not.toHaveBeenCalled()
  })

  it('ready, but no stamp yet: asked again after a while, not at once', async () => {
    cached = entry(true)
    ftsIndexStamp.mockResolvedValue(null)
    const s = search()
    await s.loadCachedResults('word')
    await aWhile()   // shorter than ASK_AGAIN
    expect(ftsIndexStamp).toHaveBeenCalledTimes(1)
    ftsIndexStamp.mockResolvedValue('now')
    await vi.waitFor(() => expect(lines(s)).toEqual([7]))
    expect(ftsIndexStamp).toHaveBeenCalledTimes(2)
  })

  it('the build failed: the results stay, and a later build that succeeds is picked up', async () => {
    cached = entry(true)
    ftsIndexStamp.mockResolvedValue('now')
    index = { ...READY, isReady: false, buildFailed: true }
    const s = search()
    await s.loadCachedResults('word')
    await aWhile()
    expect(lines(s)).toEqual([1, 2])
    index = READY
    await vi.waitFor(() => expect(lines(s)).toEqual([7]))
    expect(serviceStream).toHaveBeenCalledTimes(1)
  })
})

describe('a search the index left', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    index = { ...READY, isReady: false, isIndexing: true }
    frames = [{ indexStamp: 'now', results: [hit(7, 3), hit(8, 4)], bookFlags: [1, 0], done: false }, { results: [], done: true }]
  })

  it('stopped mid-way: still searching, then goes on once the index is ready - whole, being another one', async () => {
    frames[0]!.restarted = true
    earlier = [[{ indexStamp: 'then', results: [hit(1, 11)], bookFlags: [1, 0], done: false }, { stopped: true, results: [], done: false }]]
    const s = search()
    await s.executeSearch('word')
    await aWhile()
    expect(lines(s)).toEqual([1])
    expect(s.isSearching.value).toBe(true)
    expect(cache.markComplete).not.toHaveBeenCalled()
    expect(serviceStream).toHaveBeenCalledTimes(1)
    index = READY
    await vi.waitFor(() => expect(cache.markComplete).toHaveBeenCalled())
    expect(lines(s)).toEqual([7, 8])
    expect(serviceStream).toHaveBeenCalledTimes(2)
    expect(serviceStream.mock.calls[1]![1]).toMatchObject({ resumeAfterPosition: 11, indexStamp: 'then', afterOthers: true })
    await vi.waitFor(() => expect(s.isSearching.value).toBe(false))
  })

  it("ended by another tab's search: not shown as finished, and goes on after its last hit, in its turn", async () => {
    index = READY
    earlier = [[{ indexStamp: 'now', results: [hit(1, 1)], bookFlags: [1, 0], done: false }, { superseded: true, results: [], done: false }]]
    const s = search()
    await s.executeSearch('word')
    expect(serviceStream.mock.calls[0]![1]).not.toHaveProperty('afterOthers')   // the user's own search does not wait
    await vi.waitFor(() => expect(cache.markComplete).toHaveBeenCalled())
    expect(serviceStream.mock.calls[1]![1]).toMatchObject({ resumeAfterPosition: 1, indexStamp: 'now', afterOthers: true })
    expect(lines(s)).toEqual([1, 7, 8])
    expect(serviceStream).toHaveBeenCalledTimes(2)
  })

  it('a row shown mid-stream is of another index: the stream goes on to its end, then one search', async () => {
    index = { ...READY, isUpdating: true }
    frames[0]!.restarted = true
    const s = search()
    const showRows = async () => { await ensureSnippets(s.results.value.slice()) }
    const pending = { ...hit(1, 11), snippetFlags: SNIPPET_FLAG_PENDING }
    earlier = [[{ indexStamp: 'then', results: [pending], bookFlags: [1, 0], done: false }, showRows, showRows,
      { results: [hit(2, 12)], done: false }, { results: [], done: true }]]
    await s.executeSearch('word')
    await aWhile()
    expect(ftsEvaluateLines).toHaveBeenCalled()
    expect(lines(s)).toEqual([1, 2])
    expect(serviceStream).toHaveBeenCalledTimes(1)
    index = READY
    ftsIndexStamp.mockResolvedValue('now')
    await vi.waitFor(() => expect(lines(s)).toEqual([7, 8]))
    await aWhile()
    expect(serviceStream).toHaveBeenCalledTimes(2)
  })

  it('stopped, and the build failed: says so, and runs when a later build succeeds', async () => {
    earlier = [[{ stopped: true, results: [], done: false }]]
    const s = search()
    await s.executeSearch('word')
    index = { ...READY, isReady: false, buildFailed: true }
    await vi.waitFor(() => expect(s.searchError.value).toBe('indexNotReady'))
    expect(s.isSearching.value).toBe(false)
    expect(serviceStream).toHaveBeenCalledTimes(1)
    index = READY
    await vi.waitFor(() => expect(lines(s)).toEqual([7, 8]))
    expect(s.searchError.value).toBeNull()
  })

  it('cancelled by the user while it waits: not run again', async () => {
    earlier = [[{ stopped: true, results: [], done: false }]]
    const s = search()
    await s.executeSearch('word')
    await s.cancelSearch()
    index = READY
    await aWhile()
    expect(serviceStream).toHaveBeenCalledTimes(1)
  })

  it('asked before the index is ready: run as soon as it is', async () => {
    earlier = [[{ ready: false, results: [], done: true }]]
    const s = search()
    await s.executeSearch('word')
    expect(s.searchError.value).toBe('indexNotReady')
    index = { ...READY, isIndexing: true }   // the first lines are searchable, the build goes on
    await vi.waitFor(() => expect(lines(s)).toEqual([7, 8]))
    expect(s.searchError.value).toBeNull()
  })
})
