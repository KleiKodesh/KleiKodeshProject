import type { PagedEditReach } from '@fast-doc-view-paged'
import type { FastDocViewBlocksChange } from '@/webview-host/notebooksApi'

/**
 * What an edit changed outside its own blocks (PagedEditReach), carried through the edits made after it or not in the file yet: its places move as
 * the blocks do. The rule itself is one, in the paged view (isReached, after FastDocView.Docx.DocxBlocksChange.Reaches).
 */

type Splice = { first: number; oldLast: number; newLast: number }

/** Where the first block of a range is after `splice` (DocxBlocksChange.Moved). */
const movedStart = (block: number, { first, oldLast, newLast }: Splice) => block > oldLast ? block + newLast - oldLast : Math.min(block, first)
/** The same for the block after its last: a range that ends inside the edit's takes all of what those blocks became (DocxBlocksChange.MovedEnd). */
const movedEnd = (end: number, { first, oldLast, newLast }: Splice) => end > oldLast ? end + newLast - oldLast : end > first ? Math.max(end, newLast + 1) : end

/** [first, last] pairs after `splice`; one it removed whole goes. */
export function movedPairs(pairs: readonly number[], splice: Splice): number[] {
  const moved: number[] = []
  for (let k = 0; k < pairs.length; k += 2) {
    const first = movedStart(pairs[k]!, splice), last = movedEnd(pairs[k + 1]! + 1, splice) - 1
    if (last < first) continue
    if (moved.length > 0 && first <= moved.at(-1)!) moved[moved.length - 1] = Math.max(moved.at(-1)!, last)
    else moved.push(first, last)
  }
  return moved
}

export function movedReach(reach: PagedEditReach, splice: Splice): PagedEditReach {
  const start = (block: number | null | undefined) => block == null ? undefined : movedStart(block, splice)
  return {
    renumbered: reach.renumbered?.map((one) => ({ ...one, first: movedStart(one.first, splice), end: movedEnd(one.end, splice) })),
    notesFrom: start(reach.notesFrom),
    counted: reach.counted && { first: movedStart(reach.counted.first, splice), end: movedEnd(reach.counted.end, splice) },
    renumbersFrom: start(reach.renumbersFrom),
    isReadElsewhere: reach.isReadElsewhere,
    beside: reach.beside && movedPairs(reach.beside, splice),
  }
}

/** Nothing outside the edit's own blocks. */
export const isNoReach = ({ renumbered, notesFrom, counted, renumbersFrom, isReadElsewhere, beside }: PagedEditReach) =>
  !renumbered?.length && notesFrom == null && counted == null && renumbersFrom == null && !isReadElsewhere && !beside?.length

/** What the service told of `change` beside its blocks; `own`: the blocks the edit itself made of its own ones, when the caller goes by those. */
export function reachOf(change: FastDocViewBlocksChange, own?: { first: number; newLast: number }): PagedEditReach {
  const beside: number[] = []
  if (own && change.first < own.first) beside.push(change.first, own.first - 1)
  if (own && change.newLast > own.newLast) beside.push(own.newLast + 1, change.newLast)
  return {
    renumbered: change.renumbered ?? undefined,
    notesFrom: change.notesFrom ?? undefined,
    counted: change.counted ?? undefined,
    renumbersFrom: change.renumbersFrom ?? undefined,
    isReadElsewhere: change.isReadElsewhere,
    beside: beside.length > 0 ? beside : undefined,
  }
}
