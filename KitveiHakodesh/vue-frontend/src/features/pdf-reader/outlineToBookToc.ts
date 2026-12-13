import type { TocEntry } from '@/webview-host/queries.types'

/*
 * A scanned edition's outline matched to its text book's TOC (Otzaria's Talmud scans carry the TOC as their
 * bookmarks): the book line of the page shown, so "back to the text" lands on the daf the PDF shows.
 */

/** A title as both lists can agree on it: the Hebrew letters and the amud marks only (spaces, quotes, numbering dropped). */
export function titleKey(text: string): string {
  return text.replace(/[^א-ת.:]/g, '')
}
function sameTitle(a: string, b: string): boolean {
  if (!a || !b) return false
  // one may carry more words (the tractate's name, "daf") before the same daf and amud
  return a === b || (b.length >= 2 && a.endsWith(b)) || (a.length >= 2 && b.endsWith(a))
}
/** How far ahead an entry may find its row (a few rows one list has and the other has not). */
const MATCH_LOOKAHEAD = 6
/** The share of TOC entries that must find their row for the PDF to count as this book's. */
const MATCH_MIN_SHARE = 0.9

/**
 * The book's line of the outline row `activeId`, or null when the outline is not the book's TOC (fewer than
 * MATCH_MIN_SHARE of the entries find their row, in order) or that row has no entry.
 */
export function bookLineOfOutlineRow(
  nodes: readonly { id: number | string; text: string }[],
  activeId: number | string,
  entries: readonly TocEntry[],
): number | null {
  if (!nodes.length || !entries.length) return null
  const nodeKeys = nodes.map((node) => titleKey(node.text))
  let next = 0
  let found = 0
  let line: number | null = null
  for (const entry of entries) {
    const key = titleKey(entry.text)
    let hit = -1
    for (let k = next; k < Math.min(nodes.length, next + MATCH_LOOKAHEAD); k++) {
      if (sameTitle(nodeKeys[k]!, key)) { hit = k; break }
    }
    if (hit < 0) continue
    if (nodes[hit]!.id === activeId) line = entry.lineIndex ?? null
    next = hit + 1
    found++
  }
  return found >= MATCH_MIN_SHARE * Math.min(entries.length, nodes.length) ? line : null
}
