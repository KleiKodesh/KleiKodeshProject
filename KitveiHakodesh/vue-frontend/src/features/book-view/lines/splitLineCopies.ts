// The Pages view draws a line cut by a page edge twice - once at the foot of one page, once at the head of the next, each
// copy the WHOLE line clipped to its part. Both copies are `[data-index]` rows with the same index and the same markup.
// A selection across the cut starts in one copy and ends in the other: read naively, the line's text counts twice.
// These helpers read such a selection as one span of one line. In the lines view every line is drawn once and they
// change nothing.

/** The `[data-index]` row holding `node`. */
export function rowOf(node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : node?.parentElement ?? null
  return element?.closest<HTMLElement>('[data-index]') ?? null
}

/** The same DOM position in `toRoot` as `node`/`offset` is in `fromRoot` (two copies of the same markup). */
function twinPoint(node: Node, offset: number, fromRoot: Node, toRoot: Node): { node: Node; offset: number } | null {
  const path: number[] = []
  for (let at: Node | null = node; at && at !== fromRoot; at = at.parentNode) {
    const parent: Node | null = at.parentNode
    if (!parent) return null
    path.unshift(Array.prototype.indexOf.call(parent.childNodes, at))
  }
  let twin: Node | undefined = toRoot
  for (const index of path) twin = twin?.childNodes[index]
  return twin ? { node: twin, offset } : null
}

/**
 * `range` with both ends in the same copy when they sit in two copies of ONE line (a selection across a page cut inside
 * that line); otherwise `range` itself.
 */
export function rangeInOneCopy(range: Range): Range {
  const startRow = rowOf(range.startContainer)
  const endRow = rowOf(range.endContainer)
  if (!startRow || !endRow || startRow === endRow || startRow.dataset.index !== endRow.dataset.index) return range
  const end = twinPoint(range.endContainer, range.endOffset, endRow, startRow)
  if (!end) return range
  const one = range.cloneRange()
  one.setEnd(end.node, end.offset)
  return one
}

/**
 * Elements drawn for the same line (by their `[data-index]` row) reduced to one each, in order: for the line holding the
 * range's start the copy that holds it, for the line holding its end the copy that holds that, else the first copy.
 */
export function oneCopyPerLine<T extends Element>(elements: readonly T[], range: Range): T[] {
  const byIndex = new Map<string, T[]>()
  const order: string[] = []
  for (const element of elements) {
    const index = rowOf(element)?.dataset.index ?? `#${order.length}`
    const list = byIndex.get(index)
    if (list) list.push(element)
    else { byIndex.set(index, [element]); order.push(index) }
  }
  const startRow = rowOf(range.startContainer)
  const endRow = rowOf(range.endContainer)
  return order.map((index) => {
    const copies = byIndex.get(index)!
    if (copies.length === 1) return copies[0]!
    return copies.find((copy) => startRow?.contains(copy) || copy.contains(range.startContainer))
      ?? copies.find((copy) => endRow?.contains(copy) || copy.contains(range.endContainer))
      ?? copies[0]!
  })
}
