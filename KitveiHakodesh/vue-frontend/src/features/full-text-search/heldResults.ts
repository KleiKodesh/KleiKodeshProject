/**
 * Held search results (useFullTextSearch.refine): a widened or loosened search merges its new
 * hits into the held ones by index position, and tells the service which positions it holds.
 */
import type { FullTextSearchResult } from './fullTextSearchTypes'

/** Hits of both arrays (each in index order) in index order. */
export function mergeByPosition(a: FullTextSearchResult[], b: FullTextSearchResult[]): FullTextSearchResult[] {
  if (!b.length) return a.slice()
  const out: FullTextSearchResult[] = new Array(a.length + b.length)
  let i = 0, j = 0, k = 0
  while (i < a.length && j < b.length) out[k++] = a[i]!.indexPosition <= b[j]!.indexPosition ? a[i++]! : b[j++]!
  while (i < a.length) out[k++] = a[i++]!
  while (j < b.length) out[k++] = b[j++]!
  return out
}

/** The held hits' index positions as a bitmap (bit p of byte p / 8): the service skips them. */
export function positionBitmap(hits: readonly FullTextSearchResult[]): Uint8Array {
  let max = 0
  for (const hit of hits) if (hit.indexPosition > max) max = hit.indexPosition
  const bits = new Uint8Array((max >> 3) + 1)
  for (const hit of hits) {
    const p = hit.indexPosition
    if (p > 0) bits[p >> 3]! |= 1 << (p & 7)
  }
  return bits
}
