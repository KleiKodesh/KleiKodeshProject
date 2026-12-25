import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { SearchCacheEntry } from '@/stores/searchCacheStore'
import { SORT_BIT_OUT_OF_ORDER } from './fullTextSearchRelevance'
import type { FullTextSearchResult } from './fullTextSearchTypes'
import type { IndexingState } from './useFullTextSearchIndexingStatus'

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
/** The saved matchers: of the cached search, and of the one the page runs. */
const HELD = new Uint8Array([1])
const NEW = new Uint8Array([2])
/** The service's answer for rows: their lines marked. */
const ftsMarkLines = vi.fn(async (args: { matcher: Uint8Array, lineIds: number[], contextWords: number }) => ({
  hits: args.lineIds.map((lineId) => ({ lineId, score: 0, snippetStart: 2, snippetEnd: 5, snippetFlags: 0, snippetMarks: [2, 3, 0] })),
  terms: ['word'], snippetTexts: args.lineIds.map((lineId) => ({ lineId, text: '1 word 2', before: '', after: '' })), refused: false,
}))
const ftsIndexStamp = vi.fn(async (): Promise<string | null> => 'now')
vi.mock('@/webview-host/seforimApi', () => ({
  ftsIndexStamp, isScopeWithin: async () => true, filterBooksBySelection: async (ids: number[]) => ids, orderBooks: async (ids: number[]) => ids,
  ftsMarkLines, ftsResultRows: async () => [],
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
  get: vi.fn(async () => cached), init: vi.fn(async () => {}), resume: vi.fn(async () => true), setIndex: vi.fn(),
  appendBatch: vi.fn(), flush: vi.fn(), markComplete: vi.fn(async () => {}), remove: vi.fn(async () => {}), pin: vi.fn(async () => {}),
}
vi.mock('@/stores/searchCacheStore', () => ({ useSearchCacheStore: () => cache }))

const { useFullTextSearch } = await import('./useFullTextSearch')
const { ensureSnippets, snippetHtmlOf } = await import('./fullTextSearchSnippets')

const hit = (lineId: number, indexPosition: number) => ({
  lineId, bookId: 1, indexPosition, score: 0, wordDistance: 0, snippetStart: 0, snippetEnd: 0, snippetFlags: 0, snippetMarks: [], bookFlags: 0,
}) as unknown as FullTextSearchResult
const entry = (complete: boolean): SearchCacheEntry =>
  ({ results: [hit(1, 11), hit(2, 12)], terms: [], complete, indexingComplete: true, indexStamp: 'then', matcher: HELD })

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
      { indexStamp: 'now', matcher: NEW, restarted: true, results: [], done: false },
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
    expect(cache.setIndex).toHaveBeenCalledWith(expect.any(String), 'now', NEW)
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

  it.each([
    ['the same index', {}],
    ['a library update runs', { isUpdating: true }],
    ['no index can be read', { isReady: false }],
  ])('its rows are marked with the matcher kept with it, and nothing is searched: %s', async (_what, state) => {
    cached = entry(true)
    ftsIndexStamp.mockResolvedValueOnce('then')
    const s = search()
    await s.loadCachedResults('word')
    await aWhile()
    index = { ...READY, ...state }
    const [first, second] = s.results.value
    await ensureSnippets([first!])
    expect(snippetHtmlOf(first!)).toBe('<mark>wor</mark>')
    await ensureSnippets([first!, second!])   // only the row not marked yet is asked for
    await aWhile()
    expect(ftsMarkLines.mock.calls.map(([args]) => args)).toEqual([
      { matcher: HELD, lineIds: [1], contextWords: 30 }, { matcher: HELD, lineIds: [2], contextWords: 30 },
    ])
    expect(s.matchedTermsOf(second!)).toEqual(['word'])
    expect(serviceStream).not.toHaveBeenCalled()
    index = READY
  })

  it('a matcher the service refuses: one new search, whose rows are marked with its own', async () => {
    cached = entry(true)
    ftsIndexStamp.mockResolvedValueOnce('then')
    const s = search()
    await s.loadCachedResults('word')
    await aWhile()
    const refused = { hits: [], terms: [], snippetTexts: [], refused: true }
    ftsMarkLines.mockResolvedValueOnce(refused)
    await ensureSnippets(s.results.value.slice())
    await vi.waitFor(() => expect(lines(s)).toEqual([7]))
    await vi.waitFor(() => expect(s.isSearching.value).toBe(false))
    expect(serviceStream).toHaveBeenCalledTimes(1)
    expect(serviceStream.mock.calls[0]![1]).not.toHaveProperty('resumeAfterPosition')
    // refused again, right after a search: not searched over and over
    ftsMarkLines.mockResolvedValueOnce(refused)
    await ensureSnippets(s.results.value.slice())
    await aWhile()
    expect(ftsMarkLines.mock.calls[1]![0].matcher).toEqual(NEW)
    expect(serviceStream).toHaveBeenCalledTimes(1)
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

  it('a row shown mid-stream is marked with the stream\'s matcher; the index changing meanwhile searches nothing again', async () => {
    index = { ...READY, isUpdating: true }
    const s = search()
    const showRows = async () => { await ensureSnippets(s.results.value.slice()) }
    earlier = [[{ indexStamp: 'then', matcher: NEW, results: [hit(1, 11)], bookFlags: [1, 0], done: false }, showRows,
      { results: [hit(2, 12)], done: false }, { results: [], done: true }]]
    await s.executeSearch('word')
    index = READY
    await aWhile()
    expect(ftsMarkLines).toHaveBeenCalledTimes(1)
    expect(ftsMarkLines.mock.calls[0]![0]).toEqual({ matcher: NEW, lineIds: [1], contextWords: 30 })
    expect(s.results.value.map((h) => h.snippetEnd)).toEqual([5, 0])
    expect(serviceStream).toHaveBeenCalledTimes(1)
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
