import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FullTextSearchResult } from './fullTextSearchTypes'
import { encodeNoteLine } from './noteIds'

const ftsHitPlace = vi.fn(async (_lineId: number, _marks: number[]) => ({ noteIndex: -1, marks: [] as number[] }))
vi.mock('@/webview-host/seforimApi', () => ({ ftsHitPlace }))

const { hitPlaceOf } = await import('./hitPlace')

const hit = (lineId: number, snippetMarks: number[]) => ({ lineId, bookId: 1, snippetMarks }) as unknown as FullTextSearchResult

describe('where a hit opens', () => {
  beforeEach(() => ftsHitPlace.mockClear())

  it('opens the footnote the service names, with the marks it gives for the line', async () => {
    ftsHitPlace.mockResolvedValueOnce({ noteIndex: 3, marks: [5, 4, 0] })
    expect(await hitPlaceOf(hit(10, [6, 4, 0, 40, 3, 1]))).toEqual({ noteIndex: 3, marks: [5, 4] })
    expect(ftsHitPlace).toHaveBeenCalledWith(10, [6, 4, 0, 40, 3, 1])
  })

  it('takes a hit of a footnote of its own from its id, without asking', async () => {
    expect(await hitPlaceOf(hit(encodeNoteLine(10, 2), [0, 4, 0]))).toEqual({ noteIndex: 2, marks: undefined })
    expect(ftsHitPlace).not.toHaveBeenCalled()
  })

  it('marks nothing when the place cannot be read', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    ftsHitPlace.mockRejectedValueOnce(new Error('no answer'))
    expect(await hitPlaceOf(hit(10, [6, 4, 0]))).toEqual({ noteIndex: null, marks: undefined })
    error.mockRestore()
  })
})
