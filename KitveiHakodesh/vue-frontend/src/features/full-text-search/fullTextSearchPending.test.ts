import { describe, expect, it, vi } from 'vitest'
import type { FullTextSearchResult } from './fullTextSearchTypes'
import { SNIPPET_FLAG_PENDING } from './fullTextSearchTypes'

const evaluate = vi.fn(async (args: { lineIds: number[], positions?: number[] }) => ({
  hits: args.lineIds.map((lineId) => ({ lineId, snippetStart: 0, snippetEnd: 4, snippetFlags: 0, snippetMarks: [0, 4, 0], wordDistance: lineId % 3, score: 4 })),
  terms: ['word'],
}))
vi.mock('@/webview-host/seforimApi', () => ({ ftsEvaluateLines: evaluate, ftsResultRows: vi.fn() }))
vi.mock('@/stores/bookSummaries', () => ({ seedBookSummaries: vi.fn() }))

const { locatePendingHits, registerSnippetHits } = await import('./fullTextSearchSnippets')

const hit = (lineId: number, pending: boolean) => ({
  lineId, bookId: 1, indexPosition: lineId, score: 0, wordDistance: 0, snippetStart: 0, snippetEnd: 0, snippetMarks: [],
  snippetFlags: pending ? SNIPPET_FLAG_PENDING : 0, snippetDistance: 10, snippetContext: 8,
}) as FullTextSearchResult

describe('pending hits before the relevance sort', () => {
  it('locates every pending hit (not only the rows shown) and leaves located ones alone', async () => {
    const hits = [hit(1, false), ...Array.from({ length: 2500 }, (_, i) => hit(i + 2, true))]
    registerSnippetHits(hits, { query: 'word', maxWordDistance: 10, requireOrdered: false, contextWords: 8, mapTerms: (t) => t.map((_, i) => i) })
    await locatePendingHits(hits)
    expect(hits.every((h) => (h.snippetFlags & SNIPPET_FLAG_PENDING) === 0)).toBe(true)
    expect(hits[0]!.wordDistance).toBe(0)
    expect(hits[3]!.wordDistance).toBe(4 % 3)
    const asked = evaluate.mock.calls.flatMap((c) => c[0].lineIds)
    expect(asked).not.toContain(1)
    expect(asked.length).toBe(2500)
    expect(evaluate.mock.calls[0]![0].positions![0]).toBe(2)
  })
})
