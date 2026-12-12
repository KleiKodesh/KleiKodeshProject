import { shallowRef } from 'vue'
import { getLineCharSums } from '@/webview-host/seforimApi'
import { FLOW_MAX_WEIGHT } from 'vue-windowed-scroller'

/** A row's weight on a library without `line.charCount`: a median line (the scroller's own fallback). */
const FALLBACK_ROW_WEIGHT = 150
/**
 * A stretch of more rows than this is answered "too long to flow" without asking: a line holds at
 * least one character in practice, and FLOW_MAX_WEIGHT's stretches are far shorter. Also bounds
 * every read to this many rows (Core cuts there too, SeforimDbQueries.MaxLineCharSumRows).
 */
const MAX_ASKED_ROWS = 2000
/** Waits after a stretch's failed reads, then it is no longer asked (stays a block per row). */
const RETRY_DELAYS_MS: readonly number[] = [1000, 4000, 16000]

/**
 * The flow layout's stretch weights (the summed character count of the lines between two TOC
 * landmarks), read ON DEMAND, an indexed range sum per stretch, never the whole book:
 * - `ensure(marks, count, start, end)` learns the stretches a range cuts BEFORE the scroller mounts
 *   it (wrapped around its ensureRows), so rows are first drawn in their final kind;
 * - `weight(start, end)` answers the scroller's block plan; a stretch not known yet answers null
 *   (a block per row) and is read with the others asked in the same tick, then `revision` bumps.
 * The stretch bounds follow the scroller's flow plan: stretch k is (marks[k-1], marks[k]).
 * A failed stretch is asked again only on demand, after a growing wait, a few times at most.
 * Kept for the mounted view only (one book).
 */
export function useStretchWeights(bookId: number) {
  const revision = shallowRef(0)
  const known = new Map<string, number>()
  // In flight, by stretch: the batch that reads it.
  const reading = new Map<string, Promise<void>>()
  // Failed reads by stretch: how many, and when it may be asked again.
  const failures = new Map<string, { count: number; retryAt: number }>()
  let queue: [number, number][] = []
  let batch: Promise<void> | null = null

  const keyOf = (start: number, end: number) => `${start}:${end}`

  /** Too long to flow, answered without a read. */
  function tooLong(start: number, end: number): number | null {
    return end - start > MAX_ASKED_ROWS ? FLOW_MAX_WEIGHT + 1 : null
  }

  function failed(start: number, end: number, why: string) {
    const key = keyOf(start, end)
    const count = (failures.get(key)?.count ?? 0) + 1
    failures.set(key, { count, retryAt: Date.now() + (RETRY_DELAYS_MS[count - 1] ?? Infinity) })
    console.error(`[book-view] book ${bookId}: flow stretch ${start}-${end} weight not read (${why}); failure ${count}`)
  }

  function ask(start: number, end: number): Promise<void> {
    const key = keyOf(start, end)
    const running = reading.get(key)
    if (running) return running
    const failure = failures.get(key)
    if (failure && Date.now() < failure.retryAt) return Promise.resolve()
    queue.push([start, end])
    batch ??= Promise.resolve().then(flush)
    reading.set(key, batch)
    return batch
  }

  async function flush() {
    batch = null
    const asked = queue
    queue = []
    if (!asked.length) return
    try {
      const sums = await getLineCharSums(bookId, asked.map(([start]) => start), asked.map(([, end]) => end))
      let stored = 0
      asked.forEach(([start, end], i) => {
        const sum = sums ? sums[i] : (end - start) * FALLBACK_ROW_WEIGHT
        if (sum == null) { failed(start, end, `the reply had ${sums?.length ?? 0} sums for ${asked.length} stretches`); return }
        known.set(keyOf(start, end), sum)
        failures.delete(keyOf(start, end))
        stored++
      })
      if (stored) revision.value++
    } catch (error) {
      console.error(`[book-view] book ${bookId}: reading the flow stretch weights failed (${asked.length} stretches)`, error)
      for (const [start, end] of asked) failed(start, end, 'the read failed')
    } finally {
      for (const [start, end] of asked) reading.delete(keyOf(start, end))
    }
  }

  function weight(start: number, end: number): number | null {
    const value = known.get(keyOf(start, end)) ?? tooLong(start, end)
    if (value != null) return value
    void ask(start, end)
    return null
  }

  /**
   * Resolves once every stretch [start, end) cuts is known, or could not be read (logged; never
   * rejects). `marks`: the landmark rows, sorted and unique; clipped to `count` (the live row count) here.
   */
  async function ensure(marks: readonly number[], count: number, start: number, end: number): Promise<void> {
    end = Math.min(end, count)
    if (end <= start) return
    // The plan's marks lie inside the list.
    let markCount = marks.length
    while (markCount > 0 && marks[markCount - 1]! >= count) markCount--
    // The first stretch that can reach `start`: the one after the last mark before it.
    let low = 0
    let high = markCount
    while (low < high) {
      const middle = (low + high) >> 1
      if (marks[middle]! < start) low = middle + 1
      else high = middle
    }
    // `start` itself a mark: it is a block of its own, its stretch begins after it.
    if (low < markCount && marks[low] === start) low++
    const waits: Promise<void>[] = []
    for (let k = low; k <= markCount; k++) {
      const stretchStart = k === 0 ? 0 : marks[k - 1]! + 1
      if (stretchStart >= end) break
      const stretchEnd = k < markCount ? marks[k]! : count
      if (stretchEnd <= stretchStart) continue
      if (known.has(keyOf(stretchStart, stretchEnd)) || tooLong(stretchStart, stretchEnd) != null) continue
      waits.push(ask(stretchStart, stretchEnd))
    }
    await Promise.all(waits)
  }

  return { weight, ensure, revision }
}
