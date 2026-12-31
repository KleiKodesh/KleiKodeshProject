/**
 * The Word panes show ONE tab list. Each pane is a page with a memory of its own, so a save brings the pane's own changes
 * into the stored list (this file) and never writes its whole copy over it; the pane then takes the result (tabStore.ts
 * adoptSharedTabs) and the others read it again (sharedData.ts).
 *
 * A closed tab is told by its id in `closed`, never by its absence: two panes that save in the same moment can miss each
 * other's write, and a tab lost that way must come back with its pane's next save, not be taken for closed. Ids are never
 * used again (tabStore newTabId).
 */

/** A tab as it is saved. */
export type SavedTab = { id: string; pinned?: boolean } & Record<string, unknown>

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Which page and document a tab shows. */
export function showsSame(a: SavedTab, b: SavedTab, identity: readonly string[]): boolean {
  return identity.every((field) => (a[field] || undefined) === (b[field] || undefined))
}

/** One tab changed in both places since `base` (what this pane last had in common with the stored list). */
function mergeTab(base: SavedTab | undefined, mine: SavedTab, stored: SavedTab, identity: readonly string[]): SavedTab {
  if (!base) return mine
  const pick = (field: string) => (same(mine[field], base[field]) ? stored[field] : mine[field])
  // Another page or document: its fields belong together, so they come from one side. This pane's own move wins.
  const whole = !showsSame(mine, base, identity) ? mine : !showsSame(stored, base, identity) ? stored : null
  const fields = whole ? ['pinned'] : [...new Set([...Object.keys(stored), ...Object.keys(mine)])]
  const merged: SavedTab = { ...(whole ?? stored) }
  for (const field of fields) {
    const value = pick(field)
    if (value === undefined) delete merged[field]
    else merged[field] = value
  }
  return merged
}

/**
 * `mine`: this pane's tabs in order; `base`: the same as they were at its last save; `stored`: the list saved now;
 * `closed`: every tab closed in any pane. The order is this pane's when it moved a tab since `base`, else the stored one's.
 */
export function mergeTabLists(
  base: ReadonlyMap<string, SavedTab>, mine: readonly SavedTab[], stored: readonly SavedTab[], closed: ReadonlySet<string>, identity: readonly string[],
): SavedTab[] {
  const storedById = new Map(stored.map((tab) => [tab.id, tab]))
  const mineIds = new Set(mine.map((tab) => tab.id))
  const common = (ids: Iterable<string>, others: { has(id: string): boolean }) => [...ids].filter((id) => others.has(id))
  const isReordered = !same(common(base.keys(), mineIds), common(mineIds, base))
  const own = mine.map((tab) => {
    const theirs = storedById.get(tab.id)
    return theirs ? mergeTab(base.get(tab.id), tab, theirs, identity) : tab
  })
  const ownById = new Map(own.map((tab) => [tab.id, tab]))
  const [first, second] = isReordered ? [own, stored] : [stored.map((tab) => ownById.get(tab.id) ?? tab), own]
  const merged = [...first]
  // A tab only the second list has comes after the one it follows there.
  second.forEach((tab, at) => {
    if (merged.some((one) => one.id === tab.id)) return
    const before = second[at - 1]
    merged.splice(before ? merged.findIndex((one) => one.id === before.id) + 1 : 0, 0, tab)
  })
  return merged.filter((tab) => !closed.has(tab.id))
}
