import { describe, expect, it, vi } from 'vitest'
import { pack, unpackInto } from '@/stores/searchCacheStore'
import { relevanceKeyOf, sortBitsFactory, typedWordsOf, SORT_BIT_INEXACT, SORT_BIT_OUT_OF_ORDER } from './fullTextSearchRelevance'
import { BOOK_FLAG_NON_BASE, SNIPPET_FLAG_PENDING, type FullTextSearchResult } from './fullTextSearchTypes'

vi.mock('@/webview-host/serviceClient', () => ({ serviceCall: vi.fn(), serviceStream: vi.fn() }))

const TERMS = ['a', 'b', 'x']   // x: matched by an expansion, never typed
const bitsOf = () => sortBitsFactory(['a', 'b'], (id) => TERMS[id])

const hit = (fields: Partial<FullTextSearchResult>) => ({
  lineId: 1, bookId: 1, indexPosition: 1, score: 0, wordDistance: 0, snippetStart: 0, snippetEnd: 0, snippetMarks: [],
  snippetFlags: 0, snippetDistance: 10, snippetContext: 8, bookFlags: 0, ...fields,
}) as FullTextSearchResult

describe('relevance sort bits', () => {
  it('reads order and exactness off the window terms', () => {
    const of = bitsOf()
    expect(of([0, 1])).toBe(0)                       // a b
    expect(of([1, 0])).toBe(SORT_BIT_OUT_OF_ORDER)   // b a
    expect(of([0, 2])).toBe(SORT_BIT_INEXACT)        // a x
    expect(of([1, 2, 0])).toBe(SORT_BIT_INEXACT | SORT_BIT_OUT_OF_ORDER)
    expect(of([1, 0, 1])).toBe(0)                    // b a b holds a b
  })

  it('reads a quoted phrase as its words', () => {
    expect(typedWordsOf('"a b"')).toEqual(['a', 'b'])
    const of = sortBitsFactory(typedWordsOf('"a b"'), (id) => TERMS[id])
    expect(of([0, 1])).toBe(0)
    expect(of([0, 2])).toBe(SORT_BIT_INEXACT)
  })

  it('scores a hit from its own numbers', () => {
    expect(relevanceKeyOf(hit({ wordDistance: 4 }))).toBe(4)
    expect(relevanceKeyOf(hit({ wordDistance: 1, sortBits: SORT_BIT_OUT_OF_ORDER }))).toBe(4)
    expect(relevanceKeyOf(hit({ wordDistance: 1, sortBits: SORT_BIT_INEXACT, bookFlags: BOOK_FLAG_NON_BASE }))).toBe(5)
  })

  it('keeps the word distance and the sort bits through the cache', () => {
    const hits = [0, 1, 2, 3].map((sortBits) => hit({ lineId: 2 ** 52 + sortBits, wordDistance: sortBits * 250, sortBits, snippetFlags: SNIPPET_FLAG_PENDING }))
    const back: FullTextSearchResult[] = []
    unpackInto(pack(hits), back)
    expect(back.map((h) => [h.lineId, h.wordDistance, h.sortBits, h.snippetFlags])).toEqual(hits.map((h) => [h.lineId, h.wordDistance, h.sortBits, h.snippetFlags]))
    expect(back.map(relevanceKeyOf)).toEqual(hits.map(relevanceKeyOf))
  })
})
