import type { SortColumn } from './useExplorerItems'

export type SideColumn = Exclude<SortColumn, 'name'>
export type SideWidths = Record<SideColumn, number>

const NAME_FROM = 140, SIDE_FROM = 44, TYPE_FROM = 72
/** What gives way as the list gets narrower. */
const SETS: SideColumn[][] = [['modified', 'size', 'type'], ['modified', 'size'], ['modified'], []]

/**
 * The columns beside the name and their widths; the name has all the rest, so the list is always filled. In a narrow list the type is cut
 * first, then the type, the size and the date go, one after another.
 */
export function layOutColumns(total: number, wanted: SideWidths): { column: SideColumn; width: number }[] {
  for (const set of SETS) {
    const widths = { ...wanted }
    const over = set.reduce((sum, column) => sum + widths[column], 0) - (total - NAME_FROM)
    if (over > 0 && set.includes('type')) widths.type = Math.min(widths.type, Math.max(TYPE_FROM, widths.type - over))
    if (set.reduce((sum, column) => sum + widths[column], 0) <= total - NAME_FROM) return set.map((column) => ({ column, width: widths[column] }))
  }
  return []
}

/** The edge after `column` was moved by `by`: what one column gains its neighbour gives. */
export function moveEdge(total: number, shown: { column: SideColumn; width: number }[], column: SortColumn, by: number): Partial<SideWidths> {
  const index = shown.findIndex((one) => one.column === column)
  const before = shown[index], after = shown[index + 1]
  if (!after) return {}
  const least = before ? SIDE_FROM - before.width : NAME_FROM - (total - shown.reduce((sum, one) => sum + one.width, 0))
  const moved = Math.round(Math.max(Math.min(least, 0), Math.min(after.width - SIDE_FROM, by)))
  return { ...(before && { [before.column]: before.width + moved }), [after.column]: after.width - moved }
}
