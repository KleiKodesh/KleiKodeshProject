export { normalizeTocWords, buildTocSearchPaths, matchWords } from '@/utils/tocSearchPaths'
export type { TocNode, TocSearchNode } from '@/utils/tocSearchPaths'
export { SegmentSearchTree as SearchableTree } from '@/utils/segmentSearchTree'
export type { SearchableNode } from '@/utils/segmentSearchTree'
import { addedToTitle } from './titleRoot'

/**
 * Take the book's name out of the root TOC entries (addedToTitle): a root that adds nothing to the
 * title is removed, one that adds something keeps only that ('ראש יוסף על חולין חלק א': 'חלק א').
 *
 * When a root is removed its direct children are re-parented to null.
 * If nodes carry a `level` field it is decremented by 1 for affected descendants.
 *
 * Pass `singleRootOnly: true` to only strip when there is exactly one root.
 * Pass `inPlace: true` to adjust the given nodes themselves instead of copying the
 * changed ones - for a caller that owns them (freshly fetched, shared with no one).
 */
export function stripTocTitleRoots<T extends { id: number; parentId: number | null; text: string }>(
  nodes: T[],
  bookTitle: string,
  options: { singleRootOnly?: boolean; inPlace?: boolean } = {},
): T[] {
  if (!bookTitle || !nodes.length) return nodes
  const roots = nodes.filter((n) => n.parentId === null)
  if (options.singleRootOnly && roots.length !== 1) return nodes
  const addedByRoot = new Map(roots.map((r) => [r.id, addedToTitle(bookTitle, r.text)]))
  const rootIds = new Set(roots.filter((r) => !addedByRoot.get(r.id)).map((r) => r.id))
  if (roots.every((r) => addedByRoot.get(r.id) === r.text)) return nodes
  const hasLevel = 'level' in nodes[0]!
  // Every descendant of a stripped root moves up one level, not only its children.
  const parentOf = new Map(nodes.map((n) => [n.id, n.parentId]))
  const underStripped = new Map<number, boolean>()
  const isUnderStrippedRoot = (id: number): boolean => {
    const known = underStripped.get(id)
    if (known !== undefined) return known
    const parentId = parentOf.get(id)
    const result = parentId == null ? false : rootIds.has(parentId) || isUnderStrippedRoot(parentId)
    underStripped.set(id, result)
    return result
  }
  const kept = nodes.filter((n) => !rootIds.has(n.id))
  if (options.inPlace) {
    // Decide every node first, then adjust: the walk reads the parent links as they were.
    const lift = hasLevel ? kept.map((n) => isUnderStrippedRoot(n.id)) : null
    kept.forEach((n, i) => {
      if (n.parentId !== null && rootIds.has(n.parentId)) n.parentId = null
      if (lift?.[i]) (n as unknown as { level: number }).level--
      n.text = addedByRoot.get(n.id) ?? n.text
    })
    return kept
  }
  return kept
    .map((n) => {
      const parentWasRoot = n.parentId !== null && rootIds.has(n.parentId)
      const text = addedByRoot.get(n.id) ?? n.text
      const updated = parentWasRoot || text !== n.text ? { ...n, text, parentId: parentWasRoot ? null : n.parentId } : n
      if (hasLevel && isUnderStrippedRoot(n.id)) {
        return { ...updated, level: (updated as unknown as { level: number }).level - 1 }
      }
      return updated
    })
}

/**
 * Given query words, find the longest right-trimmed prefix that matches at least
 * one book's searchPath. Returns { bookWords, tocWords } or null if no split found.
 */
export function splitQuery(
  words: string[],
  matchBooks: (words: string[]) => boolean,
): { bookWords: string[]; tocWords: string[] } | null {
  for (let trim = 1; trim < words.length; trim++) {
    const bookWords = words.slice(0, words.length - trim)
    if (matchBooks(bookWords)) {
      return { bookWords, tocWords: words.slice(words.length - trim) }
    }
  }
  return null
}
