/**
 * Search logic for the commentary filter panel.
 * Builds a hierarchical search tree from the visibility list and provides
 * token-based search with union matching (any token matches), and the sections for its pills.
 */
import { computed } from 'vue'
import { SegmentSearchTree } from '@/utils/segmentSearchTree'
import type { SearchableNode } from '@/utils/segmentSearchTree'
import { normalize } from '@/utils/normalizeText'
import type { CommentaryGroup } from './useCommentary'
import { isCommentaryBookUnchecked } from './uncheckedCommentaryBooks'
import type { CommentaryTreeState, CommentaryVisibilityItem } from '../bookViewTypes'
import type { CommentaryScopeSection } from './CommentaryScopePills.vue'

interface CommentarySearchNode extends SearchableNode {
  itemIndex: number // index into visibilityList; -1 for section/subsection nodes
}

export function useCommentaryFilterSearch(
  groups: () => CommentaryGroup[],
  treeState: CommentaryTreeState,
  scopeKey: string,
) {
  // ── Flat list sync ────────────────────────────────────────────────────────
  function itemKey(item: CommentaryVisibilityItem): string {
    return `${item.bookId}::${item.sectionLabel}::${item.subSectionLabel}`
  }

  function groupKey(group: CommentaryGroup): string {
    return `${group.bookId}::${group.sectionLabel ?? ''}::${group.subSectionLabel ?? ''}`
  }

  function syncVisibilityList() {
    const existing = new Map(treeState.visibilityList.map((item) => [itemKey(item), item]))
    treeState.visibilityList = groups().map((group) => {
      const found = existing.get(groupKey(group))
      // isChecked always mirrors this tab's unchecked rules — all types
      // (including ציונים/אחר) are checked by default, and an uncheck survives
      // tab switches but not app restarts. Section/subsection rules cover books
      // that first appear on later lines. See uncheckedCommentaryBooks.ts.
      const isChecked = !isCommentaryBookUnchecked(
        scopeKey,
        group.sectionLabel ?? '',
        group.subSectionLabel ?? '',
        group.bookId,
      )
      if (found) {
        found.isChecked = isChecked
        return found
      }
      return {
        bookId: group.bookId,
        sectionLabel: group.sectionLabel ?? '',
        subSectionLabel: group.subSectionLabel ?? '',
        bookTitle: group.bookTitle,
        isChecked,
        isSearchMatch: true,
      }
    })
  }

  // ── Search index ──────────────────────────────────────────────────────────
  const searchNodes = computed<CommentarySearchNode[]>(() => {
    const nodes: CommentarySearchNode[] = []
    let sectionIdCounter = -1
    const sectionIdMap = new Map<string, number>()

    for (let index = 0; index < treeState.visibilityList.length; index++) {
      const item = treeState.visibilityList[index]!
      const sectionLabel = normalize(item.sectionLabel || String(item.bookId))
      const subLabel = item.subSectionLabel ? normalize(item.subSectionLabel) : null

      const sectionKey = sectionLabel
      if (!sectionIdMap.has(sectionKey)) {
        sectionIdMap.set(sectionKey, sectionIdCounter--)
        nodes.push({
          id: sectionIdMap.get(sectionKey)!,
          parentId: null,
          text: sectionLabel,
          hasChildren: true,
          itemIndex: -1,
        })
      }
      const sectionId = sectionIdMap.get(sectionKey)!

      // When the subsection label duplicates the section label, skip the intermediate
      // node and attach the book directly to the section.
      const effectiveSubLabel = subLabel && subLabel !== sectionLabel ? subLabel : null

      let parentId = sectionId
      if (effectiveSubLabel) {
        const subKey = `${sectionLabel}::${effectiveSubLabel}`
        if (!sectionIdMap.has(subKey)) {
          sectionIdMap.set(subKey, sectionIdCounter--)
          nodes.push({
            id: sectionIdMap.get(subKey)!,
            parentId: sectionId,
            text: effectiveSubLabel,
            hasChildren: true,
            itemIndex: -1,
          })
        }
        parentId = sectionIdMap.get(subKey)!
      }

      const bookTitle = normalize(groups()[index]?.bookTitle ?? '')
      nodes.push({ id: index, parentId, text: bookTitle, hasChildren: false, itemIndex: index })
    }
    return nodes
  })

  const searchTree = computed(() => new SegmentSearchTree(searchNodes.value))
  const leafSearchNodes = computed(() => searchNodes.value.filter((n) => !n.hasChildren))
  const isSearching = computed(() =>
    treeState.searchQuery.trim().length > 0 || treeState.tokens.length > 0,
  )

  // Match a single query string against the leaf nodes — returns matched item indexes.
  function matchQuery(query: string): Set<number> {
    const trimmed = normalize(query.trim())
    if (!trimmed) return new Set()
    const words = trimmed.split(/\s+/).filter(Boolean)
    // Intersect per-word results so word order doesn't matter within one query
    const perWordSets = words.map((word) => {
      const results = searchTree.value.search(leafSearchNodes.value, word)
      return new Set(results.map((n) => (n as CommentarySearchNode).itemIndex))
    })
    return perWordSets.reduce((intersection, set) => {
      const result = new Set<number>()
      for (const index of intersection) {
        if (set.has(index)) result.add(index)
      }
      return result
    })
  }

  function applyFilter() {
    const allTokens = [
      ...treeState.tokens,
      ...(treeState.searchQuery.trim() ? [treeState.searchQuery] : []),
    ]
    if (!allTokens.length) {
      treeState.visibilityList.forEach((item) => { item.isSearchMatch = true })
      return
    }
    // Union: item matches if it appears in any token's result set
    const matched = new Set<number>()
    for (const token of allTokens) {
      for (const index of matchQuery(token)) matched.add(index)
    }
    treeState.visibilityList.forEach((item, index) => {
      item.isSearchMatch = matched.has(index)
    })
  }

  // ── Sections for the pills ────────────────────────────────────────────────
  // Each section with its subsections, in list order. A subsection that repeats its section's
  // name is not one of its own (the section pill covers it).
  const sections = computed((): CommentaryScopeSection[] => {
    const bySection = new Map<string, CommentaryScopeSection>()
    for (const item of treeState.visibilityList) {
      if (!item.sectionLabel) continue
      let section = bySection.get(item.sectionLabel)
      if (!section) {
        section = { label: item.sectionLabel, subsections: [] }
        bySection.set(item.sectionLabel, section)
      }
      const sub = item.subSectionLabel
      if (sub && sub !== item.sectionLabel && !section.subsections.includes(sub)) section.subsections.push(sub)
    }
    return [...bySection.values()]
  })

  // ── List rows (every book with its section path; the search filters them) ──
  const listRows = computed(() => {
    const leafByIndex = new Map<number, CommentarySearchNode>()
    for (const node of searchNodes.value) if (!node.hasChildren) leafByIndex.set(node.itemIndex, node)
    return treeState.visibilityList
      .map((item, index) => {
        const leafNode = leafByIndex.get(index)
        const displayPath = leafNode?.parentId != null
          ? (searchTree.value.displayPaths.get(leafNode.parentId) ?? '')
          : ''
        return { item, displayPath }
      })
      .filter(({ item }) => !isSearching.value || item.isSearchMatch)
  })

  return {
    syncVisibilityList,
    applyFilter,
    isSearching,
    sections,
    listRows,
  }
}
