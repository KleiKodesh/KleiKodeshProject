/** A file read again (another program saved it) as one change of its blocks, so that what is drawn stays and moves with it. */
export interface RereadSplice { first: number; oldLast: number; newLast: number }

/**
 * Blocks [first, oldLast] of `countBefore` became [first, newLast] of `count`; null: as many as before, each changed in place. VS Code (modelService.ts _computeEdits): what is the same from the start goes first, then what is
 * the same of the rest from the end, and the change is what lies between. Not the whole file is compared but `rows`, those drawn side by side (by number, as they were), with `now`, the same numbers in the file as it is:
 * all of them the same: the change is below them; all the same when moved by as many as there are more: above them.
 */
export function spliceOfReread(rows: ReadonlyMap<number, string>, now: (block: number) => string | undefined, countBefore: number, count: number): RereadSplice | null {
  const added = count - countBefore
  if (added === 0) return null
  const start = Math.min(...rows.keys()), end = Math.max(...rows.keys())
  if (rows.size === 0) return { first: 0, oldLast: countBefore - 1, newLast: count - 1 }
  let from = start, to = end
  while (from <= end && rows.get(from) === now(from)) from++
  while (to >= from && rows.get(to) === now(to + added)) to--
  // (nothing above the rows is known to have changed but what was taken out there)
  const first = Math.min(count, to < start && added < 0 ? start + added : from)
  const oldLast = Math.min(countBefore - 1, Math.max(to < start ? start - 1 : to, first - 1 - Math.min(added, 0)))
  return { first, oldLast, newLast: oldLast + added }
}
