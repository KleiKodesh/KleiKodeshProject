<script setup lang="ts">
import { ref } from 'vue'
import TreeView from './TreeView.vue'
import type { TreeNodeItem } from './treeTypes'
import type { TreeSearcher } from '@/utils/segmentSearchTree'
import type { TreeViewScrollPosition } from './treeViewRows'

/**
 * One table-of-contents tree (title row optional) - the book view's TOC and the FastDocView
 * outline share it, so both look the same by construction. Nodes are TreeView rows.
 */

defineProps<{
  title: string | null
  entries: TreeNodeItem[]
  filter: string
  activeEntryId?: number
  /** Added to every row's level when indenting (see TreeNode). */
  levelOffset?: number
  searchTree?: TreeSearcher
  /** What the tree is created with on a restored session - see TreeView. */
  initialExpanded?: readonly number[]
  initialPosition?: TreeViewScrollPosition | null
  /** See TreeView: new `entries` are the same tree edited in place. */
  nodesUpdateInPlace?: boolean
}>()
defineEmits<{ select: [TreeNodeItem] }>()

const treeViewRef = ref<InstanceType<typeof TreeView> | null>(null)
defineExpose({
  containerRef: () => treeViewRef.value?.containerRef ?? null,
  getExpanded: () => treeViewRef.value?.getExpanded() ?? [],
  /** Expanded ids and, optionally, the saved first visible row (else the top row stays where it is). */
  setExpanded: (ids: readonly number[], position?: TreeViewScrollPosition | null) =>
    treeViewRef.value?.setExpanded(ids, position),
  getScrollPosition: () => treeViewRef.value?.getScrollPosition() ?? null,
  /** Collapse everything and go back to the top. */
  reset: () => treeViewRef.value?.reset(),
  expandNode: (id: number) => treeViewRef.value?.expandNode(id),
  revealNode: (id: number) => treeViewRef.value?.revealNode(id),
  focusedNode: () => treeViewRef.value?.focusedNode() ?? null,
  /** The search box's keydown: moves the tree's highlight, the box keeps the focus. */
  onSearchKeydown: (event: KeyboardEvent) => treeViewRef.value?.onSearchKeydown(event) ?? false,
  highlightedNode: () => treeViewRef.value?.highlightedNode() ?? null,
  clearHighlight: () => treeViewRef.value?.clearHighlight(),
})
</script>

<template>
  <div class="toc-section">
    <div v-if="title" class="section-title">{{ title }}</div>
    <TreeView
      ref="treeViewRef"
      :nodes="entries"
      :filter="filter"
      :active-node-id="activeEntryId"
      :level-offset="levelOffset"
      :search-tree="searchTree"
      :initial-expanded="initialExpanded"
      :initial-position="initialPosition"
      :nodes-update-in-place="nodesUpdateInPlace"
      @select="$emit('select', $event)"
    >
      <!-- A caller's own row (TreeView's `row` slot), passed through only when given. -->
      <template v-if="$slots.row" #row="rowProps">
        <slot name="row" v-bind="rowProps" />
      </template>
    </TreeView>
  </div>
</template>

<style scoped>
.toc-section {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 120px;
  flex: 1;
}
.section-title {
  font-size: 0.7rem;
  font-weight: 600;
  color: var(--text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  padding: 4px 10px 3px;
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}
</style>
