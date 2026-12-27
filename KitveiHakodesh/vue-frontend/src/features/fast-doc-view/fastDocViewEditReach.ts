import type { PagedEditReach } from '@fast-doc-view-paged'
import type { FastDocViewBlocksChange } from '@/webview-host/notebooksApi'

/**
 * What an edit changed outside its own blocks (PagedEditReach), carried through the edits made after it or not in the file yet: its places move as
 * the blocks do. The rule itself is one, in the paged view (isReached, after FastDocView.Docx.DocxBlocksChange.Reaches).
 */

export type Splice = { first: number; oldLast: number; newLast: number }

/** Where the first block of a range is after `splice` (DocxBlocksChange.Moved). */
const movedStart = (block: number, { first, oldLast, newLast }: Splice) => block > oldLast ? block + newLast - oldLast : Math.min(block, first)
/** The same for the block after its last: a range that ends inside the edit's takes all of what those blocks became, no more (DocxBlocksChange.MovedEnd may take more: it only reads again). */
const movedEnd = (end: number, { first, oldLast, newLast }: Splice) => end > oldLast ? end + newLast - oldLast : end > first ? newLast + 1 : end

/** `splice` as it is once `other`, made on the same blocks, is in: the same count of blocks more or fewer; over the same paragraph, all of what that became. */
export function splicedAfter(splice: Splice, other: Splice): Splice {
  const first = movedStart(splice.first, other), oldLast = Math.max(movedEnd(splice.oldLast + 1, other), first) - 1
  return { first, oldLast, newLast: oldLast + splice.newLast - splice.oldLast }
}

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

/** The blocks of both, [first, last] pairs in order; those beside each other are one range. */
export function mergedPairs(pairs: readonly number[], others: readonly number[]): number[] {
  const merged: number[] = []
  for (let i = 0, k = 0; i < pairs.length || k < others.length;) {
    const isFirst = k >= others.length || (i < pairs.length && pairs[i]! <= others[k]!)
    const [first, last] = isFirst ? [pairs[i]!, pairs[i + 1]!] : [others[k]!, others[k + 1]!]
    if (isFirst) i += 2
    else k += 2
    if (merged.length > 0 && first <= merged.at(-1)! + 1) merged[merged.length - 1] = Math.max(merged.at(-1)!, last)
    else merged.push(first, last)
  }
  return merged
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

/** The open notes, each by the block its reference is in, moved with an edit above them (oldLast became newLast, by the view's numbers). */
export function moveNotes(notes: Iterable<{ block: number }>, oldLast: number, newLast: number): void {
  for (const note of notes) if (note.block > oldLast) note.block += newLast - oldLast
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
