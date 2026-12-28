/**
 * The reader's own order of the catalog's top-level shelves (settingsStore.catalogRootOrder: category ids).
 * Empty until a shelf is first dragged: the library's order then stands as it is.
 */

/** The shelves in the saved order; those it does not name (a library added later) follow in the library's order. */
export function orderRoots<T extends { id: number }>(roots: T[], order: number[]): T[] {
  if (!order.length) return roots
  const place = new Map(order.map((id, i) => [id, i]))
  const placeOf = (root: T) => place.get(root.id) ?? order.length
  return [...roots].sort((a, b) => placeOf(a) - placeOf(b))   // stable
}

/**
 * The order after `from` was dropped on `to`, taking its place (as userSpaceStore.move).
 * `shown` = the shelves' ids as displayed. Saved ids not shown now (a library that is not connected) keep their place.
 */
export function moveRoot(order: number[], shown: number[], from: number, to: number): number[] {
  const saved = new Set(order)
  const list = [...order, ...shown.filter((id) => !saved.has(id))]
  const fromIndex = list.indexOf(from)
  const toIndex = list.indexOf(to)
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return order
  list.splice(fromIndex, 1)
  list.splice(toIndex, 0, from)
  return list
}
