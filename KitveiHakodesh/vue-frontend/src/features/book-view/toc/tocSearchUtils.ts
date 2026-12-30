export { normalizeTocWords, buildTocSearchPaths, matchWords } from '@/utils/tocSearchPaths'
export type { TocNode, TocSearchNode } from '@/utils/tocSearchPaths'
export { SegmentSearchTree as SearchableTree } from '@/utils/segmentSearchTree'
export type { SearchableNode } from '@/utils/segmentSearchTree'
import { rootRepeatsTitle } from './titleRoot'

// Chars stripped before fuzzy title comparison: Hebrew geresh/gershayim, ASCII/curly quotes, maqaf, hyphen
const TITLE_STRIP_RE = /["\u05f4\u05f3\u201c\u201d\u2018\u2019\u05be\-]/g

// Minimum ratio: shorter word-set must be >= this fraction of the longer one
const TITLE_RATIO = 0.6

function normTitle(s: string): string[] {
  return s.replace(TITLE_STRIP_RE, '').split(/\s+/).filter(Boolean)
}

function isTitleVariant(bookTitle: string, rootText: string): boolean {
  const bt = normTitle(bookTitle)
  const rt = normTitle(rootText)
  if (!bt.length || !rt.length) return false
  const [shorter, longer] = bt.length <= rt.length ? [bt, rt] : [rt, bt]
  if (shorter.length < longer.length * TITLE_RATIO) return false
  return shorter.every((w) => longer.includes(w))
}

/**
 * Remove root TOC entries whose text is a title variant of the book title.
 * That is a root that repeats the title (rootRepeatsTitle), or a near one that adds a word or two:
 * the shorter word-set is a subset of the longer one, with a minimum overlap ratio of 0.6.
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
  const rootIds = new Set(
    roots.filter((r) => rootRepeatsTitle(bookTitle, r.text) || isTitleVariant(bookTitle, r.text)).map((r) => r.id),
  )
  if (!rootIds.size) return nodes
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
    })
    return kept
  }
  return kept
    .map((n) => {
      const parentWasRoot = n.parentId !== null && rootIds.has(n.parentId)
      const updated = parentWasRoot ? { ...n, parentId: null } : n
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
