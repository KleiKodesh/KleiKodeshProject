import type { FullTextSearchResult } from './fullTextSearchTypes'
import { sourceBookOf } from './noteIds'

/**
 * One stream's per-book flags (FtsStreamChunk.BookFlags): Core reads them off its search thread
 * and sends one follow-up frame per hits frame, with a pair for EVERY book that frame named first.
 * It may land after later hits frames, never before its own, always before Done. A hit whose
 * book's pair is in is stamped on arrival; the others wait by book (hits only, no copies) and are
 * stamped when the pair lands. A note hit takes its source book's flags.
 */
export function createBookFlagStamper() {
  const flags = new Map<number, number>()
  const waiting = new Map<number, FullTextSearchResult[]>()
  /** A pair came flagged unknown (BookFlagUnknown, -1: Core could not read it). */
  let anyUnknown = false
  return {
    /** A hits frame arrived. */
    hits(hits: readonly FullTextSearchResult[]) {
      for (const hit of hits) {
        const book = sourceBookOf(hit.bookId)
        const f = flags.get(book)
        hit.bookFlags = f ?? 0
        if (f === undefined) {
          const list = waiting.get(book)
          if (list) list.push(hit)
          else waiting.set(book, [hit])
        }
      }
    },
    /** A follow-up frame: flat (bookId, flags) pairs. */
    apply(pairs: readonly number[]) {
      for (let i = 0; i + 1 < pairs.length; i += 2) {
        const book = pairs[i]!
        let f = pairs[i + 1]!
        // Unknown: the hits keep no flag (0) and the search is not kept (see unknown()).
        if (f < 0) { anyUnknown = true; f = 0 }
        flags.set(book, f)
        const list = waiting.get(book)
        if (!list) continue
        waiting.delete(book)
        if (f) for (const hit of list) hit.bookFlags = f
      }
    },
    /** Some book's flags could not be read: the results may sort wrong, so they are not kept. */
    unknown(): boolean {
      return anyUnknown
    },
    /** A restarted search: the hits waiting for pairs are gone with it. */
    dropWaiting(): void {
      waiting.clear()
    },
    /** Every one of these hits' books has its pair in (their flags are final). */
    settled(hits: readonly FullTextSearchResult[]): boolean {
      return hits.every((hit) => flags.has(sourceBookOf(hit.bookId)))
    },
  }
}
