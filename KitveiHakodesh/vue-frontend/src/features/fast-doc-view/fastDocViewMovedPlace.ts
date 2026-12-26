/** An edit's blocks [first, oldLast] are [first, newLast] now. */
type Spliced = (first: number, oldLast: number, newLast: number) => void

/**
 * `read` as a place that stays on its blocks: the one last read moves with the edits that renumber them, another window's too, for as long as a menu or
 * a dialog is open on it (VS Code: a tracked range, model.deltaDecorations). Work: one place, whatever the document.
 */
export function placeMovedWithBlocks(read: () => [first: number, last: number] | null, onSpliced: (listener: Spliced) => unknown): () => [first: number, last: number] | null {
  let place: [number, number] | null = null
  onSpliced((_first, oldLast, newLast) => {
    if (place) for (const i of [0, 1] as const) place[i] = place[i] > oldLast ? place[i] + newLast - oldLast : place[i] > newLast ? Math.max(0, newLast) : place[i]
  })
  return () => { const now = read(); return place = now && [now[0], now[1]] }
}
