import { describe, expect, it, vi } from 'vitest'
import type { FullTextSearchResult } from './fullTextSearchTypes'
import { SNIPPET_FLAG_PENDING, SNIPPET_FLAG_POSITIONS } from './fullTextSearchTypes'

// relevanceOnly: (0, 0, term) triples - term 1 then term 0 - and a word distance, no window
const evaluate = vi.fn(async (args: { lineIds: number[], positions?: number[], relevanceOnly?: boolean }) => ({
  hits: args.lineIds.map((lineId) => ({ lineId, snippetStart: 0, snippetEnd: 0, snippetFlags: SNIPPET_FLAG_POSITIONS, snippetMarks: [0, 0, 1, 0, 0, 0], wordDistance: lineId % 3, score: 0 })),
  terms: ['first', 'second'],
}))
vi.mock('@/webview-host/seforimApi', () => ({ ftsEvaluateLines: evaluate, ftsResultRows: vi.fn() }))
vi.mock('@/stores/bookSummaries', () => ({ seedBookSummaries: vi.fn() }))

const { loadRelevanceInputs, registerSnippetHits } = await import('./fullTextSearchSnippets')
const { relevanceKeyFactory } = await import('./fullTextSearchRelevance')

const hit = (lineId: number, flags: number) => ({
  lineId, bookId: 1, indexPosition: lineId, score: 0, wordDistance: 0, snippetStart: 0, snippetEnd: 0, snippetMarks: [],
  snippetFlags: flags, snippetDistance: 10, snippetContext: 8,
}) as FullTextSearchResult

describe('relevance inputs on an index with positions', () => {
  it('reads every positions hit (shown or not) in pages, relevance only, and leaves other hits alone', async () => {
    const own = hit(1, 0)
    const hits = [own, hit(2, SNIPPET_FLAG_POSITIONS), ...Array.from({ length: 6000 }, (_, i) => hit(i + 3, SNIPPET_FLAG_POSITIONS | SNIPPET_FLAG_PENDING))]
    // term table of the search: 'second' = 0, 'first' = 1
    registerSnippetHits(hits, { query: 'first second', maxWordDistance: 10, requireOrdered: false, contextWords: 8, mapTerms: (t) => t.map((w) => (w === 'second' ? 0 : 1)) })
    await loadRelevanceInputs(hits)
    const asked = evaluate.mock.calls.flatMap((c) => c[0].lineIds)
    expect(asked).not.toContain(1)
    expect(asked.length).toBe(6001)
    expect(evaluate.mock.calls.length).toBe(2)
    expect(evaluate.mock.calls.every((c) => c[0].relevanceOnly === true)).toBe(true)
    expect(evaluate.mock.calls[0]![0].positions![0]).toBe(2)
    // no window touched: the snippet stays pending
    expect(hits[2]!.snippetFlags & SNIPPET_FLAG_PENDING).toBe(SNIPPET_FLAG_PENDING)
    expect(hits[3]!.relevanceTerms).toEqual([0, 1])
    expect(hits[3]!.relevanceDistance).toBe(4 % 3)
    expect(own.relevanceTerms).toBeUndefined()
    // the same settings: nothing read again
    await loadRelevanceInputs(hits)
    expect(evaluate.mock.calls.length).toBe(2)
  })

  it('keys a positions hit by its terms from the positions as a located hit by its marks', () => {
    const keyOf = relevanceKeyFactory(['a', 'b'], (id) => ['a', 'b', 'x'][id])
    const located = { ...hit(1, 0), wordDistance: 2, snippetMarks: [0, 1, 1, 5, 1, 0] } as FullTextSearchResult   // b then a
    const positioned = { ...hit(2, SNIPPET_FLAG_POSITIONS), wordDistance: 0, relevanceTerms: [1, 0], relevanceDistance: 2 } as FullTextSearchResult
    expect(keyOf(positioned)).toBe(keyOf(located))
    const inexact = { ...positioned, relevanceTerms: [0, 2] } as FullTextSearchResult
    expect(keyOf(inexact)).toBe(2 + 2)
  })
})
