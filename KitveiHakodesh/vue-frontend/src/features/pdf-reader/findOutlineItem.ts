/** One outline item as PDFDocumentProxy.getOutline() returns it (only what the match reads). */
export interface OutlineItemLike {
  title: string
  dest: string | unknown[] | null
  items: OutlineItemLike[]
}

const normalize = (text: string | undefined) =>
  (text || '').replace(/[֑-ׇ]/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()

/**
 * Finds the outline item for a middle-dot-separated section path (a book view breadcrumb).
 * Deepest segment first, then shallower ones; among items whose title matches a segment, the
 * one with the most matching ancestors wins. Titles equal as written (trimmed) beat normalised
 * equality, which beats containment: normalising drops punctuation, so the two sides of a daf
 * ("2." and "2:") are alike once normalised and only the written title tells them apart.
 * Returns null when nothing matches. (Same rule the old PDF.js viewer used for its outline jump.)
 */
export function findOutlineItem<T extends OutlineItemLike>(outline: readonly T[], path: string): T | null {
  const rawSegments = path.split('·').map((s) => s.trim()).filter(Boolean)
  const segments = rawSegments.map(normalize)
  const flat: { item: T; raw: string; title: string; rawAncestors: string[]; ancestors: string[] }[] = []
  const walk = (items: readonly T[], rawAncestors: string[], ancestors: string[]) => {
    for (const item of items) {
      const raw = (item.title || '').trim()
      const title = normalize(item.title)
      flat.push({ item, raw, title, rawAncestors, ancestors })
      walk((item.items ?? []) as T[], [...rawAncestors, raw], [...ancestors, title])
    }
  }
  walk(outline, [], [])
  type Mode = 'raw' | 'exact' | 'contains'
  const matches = (title: string, segment: string, mode: Mode) =>
    mode === 'contains' ? title.includes(segment) || (title.length > 0 && segment.includes(title)) : title === segment
  for (const mode of ['raw', 'exact', 'contains'] as const) {
    const segs = mode === 'raw' ? rawSegments : segments
    for (let i = segs.length - 1; i >= 0; i--) {
      let best: T | null = null
      let bestScore = -1
      for (const entry of flat) {
        const title = mode === 'raw' ? entry.raw : entry.title
        const ancestors = mode === 'raw' ? entry.rawAncestors : entry.ancestors
        if (!entry.item.dest || !matches(title, segs[i]!, mode)) continue
        const score = segs.slice(0, i).filter((s) => ancestors.some((a) => matches(a, s, mode))).length
        if (score > bestScore) {
          best = entry.item
          bestScore = score
        }
      }
      if (best) return best
    }
  }
  return null
}
