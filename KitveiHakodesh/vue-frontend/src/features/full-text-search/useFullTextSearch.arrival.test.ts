/**
 * Hits as they arrive (useFullTextSearch): term ids mapped onto the search's table on every stream, sort bits
 * from the window's terms alone, and a widened or loosened search sorted as a fresh one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, type EffectScope } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { SNIPPET_FLAG_PENDING, type FullTextSearchResult } from './fullTextSearchTypes'

/** What each opened stream plays, in order; a function step runs between frames. */
type Step = Record<string, unknown> | (() => Promise<void>)
const service = vi.hoisted(() => ({
  streams: [] as unknown[][],
  asked: [] as Record<string, unknown>[],
  evaluate: (_args: { lineIds: number[] }): unknown => ({ hits: [], terms: [] }),
}))
vi.mock('@/webview-host/serviceClient', () => ({
  serviceCall: vi.fn(),
  serviceStream: async function* (_op: string, args: Record<string, unknown>) {
    service.asked.push(args)
    for (const step of (service.streams.shift() ?? []) as Step[]) {
      if (typeof step === 'function') await step()
      else yield step
    }
  },
}))
vi.mock('@/webview-host/seforimApi', () => ({
  orderBooks: async (ids: number[]) => ids,
  filterBooksBySelection: async (ids: number[]) => ids,
  isScopeWithin: async (scope: unknown, held: unknown[]) => held.some((h) => JSON.stringify(h) === JSON.stringify(scope)),
  ftsEvaluateLines: async (args: { lineIds: number[] }) => service.evaluate(args),
  ftsResultRows: async () => [],
  ftsIndexStamp: async () => null,
}))
vi.mock('@/webview-host/semanticApi', () => ({ semanticSearch: vi.fn() }))
vi.mock('@/stores/bookSummaries', () => ({ seedBookSummaries: vi.fn() }))
vi.mock('@/composables/useSearchIndexStatus', () => ({ reportSearchIndexStatus: vi.fn() }))
vi.mock('@/stores/searchCacheStore', () => ({
  useSearchCacheStore: () => ({
    pin: async () => {}, init: async () => {}, resume: async () => true, get: async () => null,
    markComplete: async () => {}, remove: async () => {}, appendBatch: () => {}, flush: () => {}, setIndexStamp: () => {},
  }),
}))
vi.mock('@/stores/settingsStore', async () => {
  const { defineStore } = await import('pinia')
  const { ref } = await import('vue')
  return {
    useSettingsStore: defineStore('settings', () => ({
      searchMaxWordDistance: ref(10), searchRequireOrdered: ref(false), searchContextMarginWords: ref(8),
      searchSemantic: ref(false), searchCombined: ref(false),
      searchWildcardPrefix: ref(false), searchWildcardSuffix: ref(false), searchGrammarPrefix: ref(false),
      searchGrammarSuffix: ref(false), searchFuzzy: ref(false), searchExpandKetiv: ref(false),
      searchExpandInflections: ref(false), searchExpandSynonyms: ref(false),
    })),
  }
})

import { useSettingsStore } from '@/stores/settingsStore'
import { ensureSnippets } from './fullTextSearchSnippets'
import { SORT_BIT_INEXACT, SORT_BIT_OUT_OF_ORDER } from './fullTextSearchRelevance'
import { useFullTextSearch, WHOLE_LIBRARY, type SearchScope } from './useFullTextSearch'

const hit = (position: number, sortTerms: number[], fields: Partial<FullTextSearchResult> = {}) => ({
  lineId: position, bookId: 1, indexPosition: position, score: 0, wordDistance: 0, snippetStart: 0, snippetEnd: 0,
  snippetMarks: [], snippetFlags: SNIPPET_FLAG_PENDING, sortTerms, ...fields,
}) as FullTextSearchResult
const frame = (newTerms: string[], ...results: FullTextSearchResult[]) => ({ ready: true, done: false, newTerms, results })
const DONE = { ready: true, done: true, results: [] }

describe('hits as they arrive', () => {
  let scope: EffectScope
  let inside: SearchScope
  let search: ReturnType<typeof useFullTextSearch>
  beforeEach(() => {
    setActivePinia(createPinia())
    service.streams = []
    service.asked = []
    service.evaluate = () => ({ hits: [], terms: [] })
    inside = WHOLE_LIBRARY
    scope = effectScope()
    search = scope.run(() => useFullTextSearch(undefined, undefined, async () => inside))!
  })
  afterEach(() => scope.stop())

  const byRelevance = async () => {
    search.sortOrder.value = 'relevance'
    await nextTick()
    await vi.waitFor(() => expect(search.isSearching.value).toBe(false))
    return search.results.value.map((h) => h.lineId)
  }

  it('reads the sort bits off the window terms, never the snippet marks, and lets the terms go', async () => {
    // hit 1: its context marks hold another word and the typed ones reversed; its window is exact, in order
    service.streams = [[frame(['a', 'b', 'x'],
      hit(1, [0, 1], { snippetFlags: 0, snippetEnd: 9, snippetMarks: [0, 1, 1, 2, 1, 2, 4, 1, 0, 6, 1, 1] }),
      hit(2, [1, 0]), hit(3, [0, 2])), DONE]]
    await search.executeSearch('a b')
    expect(search.results.value.map((h) => h.sortBits)).toEqual([0, SORT_BIT_OUT_OF_ORDER, SORT_BIT_INEXACT])
    expect(search.results.value.every((h) => h.sortTerms === undefined)).toBe(true)
    expect(await byRelevance()).toEqual([1, 3, 2])
  })

  it('maps the stream term ids when a row located mid-stream added a term to the table', async () => {
    service.evaluate = (args) => ({
      hits: args.lineIds.map((lineId) => ({ lineId, wordDistance: 7, score: 0, snippetStart: 0, snippetEnd: 5, snippetFlags: 0, snippetMarks: [0, 1, 0] })),
      terms: ['between'],
    })
    service.streams = [[
      frame(['a'], hit(1, [0, 0])),
      async () => { await ensureSnippets([search.results.value[0]!]) },   // the table is now a, between
      frame(['b'], hit(2, [0, 1], { snippetFlags: 0, snippetEnd: 9, snippetMarks: [0, 1, 0, 2, 1, 1] })),
      DONE,
    ]]
    await search.executeSearch('a b')
    const [first, second] = search.results.value
    expect(search.matchedTermsOf(first!)).toEqual(['between'])
    expect(search.matchedTermsOf(second!)).toEqual(['a', 'b'])
    expect(second!.sortBits).toBe(0)
    // locating a row changes what it shows, not where it sorts
    expect([first!.wordDistance, first!.sortBits]).toEqual([0, 0])
  })

  for (const [name, change] of [
    ['widened (another scope)', () => { inside = { rules: [], atBookIds: [2] } }],
    ['loosened (a larger distance)', () => { useSettingsStore().searchMaxWordDistance = 20 }],
  ] as const) {
    it(`a ${name} search sorts its merged hits as a fresh one`, async () => {
      service.streams = [
        [frame(['b', 'a'], hit(10, [1, 0]), hit(20, [0, 1])), DONE],   // a b; b a
        [frame(['a', 'x', 'b'], hit(5, [2, 0]), hit(15, [0, 2]), hit(25, [0, 1])), DONE],   // b a; a b; a x
      ]
      await search.executeSearch('a b')
      await new Promise((resolve) => setTimeout(resolve, 0))   // the refine that follows every search: nothing to do
      expect(service.asked.length).toBe(1)
      change()
      await search.refine()
      expect(service.asked.length).toBe(2)
      expect(search.results.value.map((h) => [h.lineId, h.sortBits])).toEqual([
        [5, SORT_BIT_OUT_OF_ORDER], [10, 0], [15, 0], [20, SORT_BIT_OUT_OF_ORDER], [25, SORT_BIT_INEXACT],
      ])
      expect(await byRelevance()).toEqual([10, 15, 25, 5, 20])
    })
  }
})
