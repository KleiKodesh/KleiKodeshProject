import type { CommentaryVisibilityItem } from '../bookViewTypes'

/** Internal tree node — sections and subsections only. Books are leaves (CommentaryVisibilityItem). */
export interface CommentaryTreeNode {
  label: string
  children: (CommentaryTreeNode | CommentaryVisibilityItem)[]
}

export function isTreeNode(
  node: CommentaryTreeNode | CommentaryVisibilityItem,
): node is CommentaryTreeNode {
  return 'children' in node
}

/** One row of the flattened filter tree, as the windowed list draws it (CommentaryTreeRow.vue). */
export type CommentaryTreeRow =
  | {
      kind: 'section'
      label: string
      /** 0 = section, 1 = subsection. */
      depth: number
      /** Store key of the node: sectionLabel, or `${sectionLabel}::${subSectionLabel}`. */
      nodeKey: string
      expanded: boolean
      state: 'checked' | 'unchecked' | 'indeterminate'
      leaves: CommentaryVisibilityItem[]
    }
  | { kind: 'book'; item: CommentaryVisibilityItem }
