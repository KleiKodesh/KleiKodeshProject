<script setup lang="ts">
import { useTabText } from '@/composables/useTabText'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import TocTreeLayout from '@/components/TocTreeLayout.vue'
import TocTreeSection from '@/components/TocTreeSection.vue'
import type { TreeNodeItem } from '@/components/treeTypes'
import { SegmentSearchTree } from '@/utils/segmentSearchTree'
import type { FastDocViewOutlineNode } from './fastDocViewOutline'
import type { TreeViewScrollPosition } from '@/components/treeViewRows'

/**
 * The FastDocView table of contents: the book view's TOC panel (the shared TocTreeLayout +
 * TocTreeSection - same rows, search box and states), fed the document's headings. The search
 * is the book view TOC's own (TreeView filter over a SegmentSearchTree of the heading paths);
 * `activeNodeId` is the heading at the reader's position, highlighted as in the book view.
 */
export interface FastDocViewTocState {
  searchQuery?: string
  expanded?: number[]
  /** The first visible row and the pixels into it, in the tree as expanded above. */
  scroll?: TreeViewScrollPosition | null
}

const props = defineProps<{
  outline: FastDocViewOutlineNode[]
  activeNodeId?: number
  isRightToLeft: boolean
  /** The panel's state when it last closed / the tab was saved - applied on mount, as the book view's TOC restoreState. */
  savedState?: FastDocViewTocState
  /** Restored beside a search result just opened: the panel shows without taking the focus (TocTreeLayout). */
  keepFocus?: boolean
}>()
const emit = defineEmits<{ select: [node: FastDocViewOutlineNode] }>()

const query = ref('')
useTabText(`fast-doc-view-toc|${usePaneNavigation().activeTab.localFilePath ?? ''}`, query)
const sectionRef = ref<InstanceType<typeof TocTreeSection> | null>(null)
const searchTree = computed(() => new SegmentSearchTree(props.outline))
/** Headings changed by an edit are the same tree: the panel stays where the reader left it. The first headings are a new one. */
const isEdited = ref(false)
watch(() => props.outline, (outline, before) => { isEdited.value = before.length > 0 && outline.length > 0 })

function focusList() {
  sectionRef.value?.containerRef?.()?.focus()
}
function onSelect(node: TreeNodeItem) {
  emit('select', node as FastDocViewOutlineNode)
}

// ── Persistence (as BookViewTocTree) ───────────────────────────────────────
// The panel is v-if'd away on close and on tab switch, so the page snapshots this on close /
// save and hands it back through savedState. Expanded ids land before the scroll offset:
// expanding changes the scroll height. Saved by position (plus one), the ids of a document just opened: an edited one's differ.
function positionsOf(ids: readonly number[]): number[] {
  const wanted = new Set(ids)
  return props.outline.flatMap((node, position) => (wanted.has(node.id) ? [position + 1] : []))
}
function snapshotState(): FastDocViewTocState {
  return {
    searchQuery: query.value || undefined,
    expanded: positionsOf(sectionRef.value?.getExpanded() ?? []),
    scroll: sectionRef.value?.getScrollPosition() ?? null,
  }
}
function applyState(saved: FastDocViewTocState) {
  if (saved.searchQuery) query.value = saved.searchQuery
  const expanded = (saved.expanded ?? []).flatMap((position) => props.outline[position - 1]?.id ?? [])
  if (expanded.length || saved.scroll) sectionRef.value?.setExpanded(expanded, saved.scroll)
}
onMounted(() => {
  const saved = props.savedState
  if (!saved) return
  // The headings can arrive after the panel opens (restored open on a fresh tab).
  if (props.outline.length) return applyState(saved)
  const stop = watch(
    () => props.outline.length,
    (count) => {
      if (!count) return
      stop()
      nextTick(() => applyState(saved))
    },
  )
})
defineExpose({ snapshotState })
</script>

<template>
  <!-- the document's direction applies to its heading rows only; the panel chrome and search box follow the app -->
  <TocTreeLayout v-model:query="query" :keep-focus="keepFocus" @search-keydown="sectionRef?.onSearchKeydown($event)" @focus-list="focusList">
    <TocTreeSection
      ref="sectionRef"
      class="fast-doc-view-toc-section"
      :dir="isRightToLeft ? 'rtl' : 'ltr'"
      :title="null"
      :entries="outline"
      :filter="query"
      :active-entry-id="activeNodeId"
      :search-tree="query ? searchTree : undefined"
      :nodes-update-in-place="isEdited"
      @select="onSelect"
    />
  </TocTreeLayout>
</template>

<style scoped>
.fast-doc-view-toc-section {
  flex: 1;
  min-height: 0;
}
</style>
