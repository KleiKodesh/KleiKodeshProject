/** An edit's blocks [first, oldLast] are [first, newLast] now. */
type Spliced = (first: number, oldLast: number, newLast: number) => void

type Place = [first: number, last: number]

/**
 * `read` as places that stay on their blocks: each one read moves with the edits that renumber them, another window's too, for as long as something holds it - a menu or
 * a dialog open on it, a command waiting its turn (VS Code: a tracked range, model.deltaDecorations). Work: the few places held, whatever the document.
 */
export function placeMovedWithBlocks(read: () => Place | null, onSpliced: (listener: Spliced) => unknown): () => Place | null {
  const places = new Set<WeakRef<Place>>()
  onSpliced((_first, oldLast, newLast) => {
    for (const held of places) {
      const place = held.deref()
      if (!place) { places.delete(held); continue }
      for (const i of [0, 1] as const) place[i] = place[i] > oldLast ? place[i] + newLast - oldLast : place[i] > newLast ? Math.max(0, newLast) : place[i]
    }
  })
  return () => {
    const now = read()
    if (!now) return null
    const place: Place = [now[0], now[1]]
    places.add(new WeakRef(place))
    return place
  }
}
