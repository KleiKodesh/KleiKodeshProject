/**
 * The find matches of the drawn rows, as CSS Custom Highlights (no DOM change, as the spelling underlines). The registry is the
 * window's, shared by every notebook shown in it: each user adds and takes back only its own ranges.
 */
import { onScopeDispose } from 'vue'

/** The highlights' names (styled in FastDocViewPage: `::highlight(...)`). */
export const FIND_HIGHLIGHT = 'fast-doc-view-find'
export const FIND_CURRENT_HIGHLIGHT = 'fast-doc-view-find-current'
export const FIND_SCOPE_HIGHLIGHT = 'fast-doc-view-find-scope'

interface SharedHighlight { add(range: Range): unknown; delete(range: Range): boolean; priority: number }

export function useFindHighlights(hostWindow: Window) {
  const highlights = new Map<string, SharedHighlight>()
  const own = new Map<string, Range[]>()

  function highlightNamed(name: string): SharedHighlight | null {
    const known = highlights.get(name)
    if (known) return known
    const registry = (hostWindow as unknown as { CSS?: { highlights?: Map<string, SharedHighlight> } }).CSS?.highlights
    const HighlightClass = (hostWindow as unknown as { Highlight?: new () => SharedHighlight }).Highlight
    if (!registry || !HighlightClass) return null
    const highlight = registry.get(name) ?? new HighlightClass()
    if (name === FIND_SCOPE_HIGHLIGHT) highlight.priority = -1      // under the matches
    registry.set(name, highlight)
    highlights.set(name, highlight)
    return highlight
  }

  function setRanges(name: string, ranges: Range[]) {
    const highlight = highlightNamed(name)
    if (!highlight) return
    for (const range of own.get(name) ?? []) highlight.delete(range)
    for (const range of ranges) highlight.add(range)
    own.set(name, ranges)
  }
  /** This user's ranges of `name` that start inside `root`. */
  const rangesIn = (name: string, root: HTMLElement) => (own.get(name) ?? []).filter((range) => root.contains(range.startContainer))

  onScopeDispose(() => {
    for (const name of [...own.keys()]) setRanges(name, [])
    own.clear()
  })
  return { setRanges, rangesIn }
}
