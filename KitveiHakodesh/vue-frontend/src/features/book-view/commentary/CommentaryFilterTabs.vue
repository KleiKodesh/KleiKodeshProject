<script setup lang="ts">
/**
 * A commentary panel's filter dropdown, with tabs like the book view's side bar:
 * the commentary tree, and the book's TOC - an entry picked there loads that section's
 * commentary in this panel only (the book does not move). The dropdown's place and
 * frame belong to whoever renders it (CommentaryPanelHost, BookViewPage for 'bottom').
 */
import { computed, ref } from 'vue'
import { IconFilter16Regular, IconTextBulletListTree16Regular } from '@iconify-prerendered/vue-fluent'
import ReaderSideModes from '@/components/sideBar/ReaderSideModes.vue'
import type { ReaderSideMode } from '@/components/sideBar/readerSideBarTypes'
import TocTreeLayout from '@/components/TocTreeLayout.vue'
import TocTreeSection from '@/components/TocTreeSection.vue'
import CommentaryTreePanel from './CommentaryTreePanel.vue'
import type { CommentaryPanel, CommentaryFilterTab } from './useCommentaryPanelSlot'
import type { CommentaryGroup } from './useCommentary'
import type { TocEntry } from '@/webview-host/queries.types'

const props = defineProps<{
  panel: CommentaryPanel
  groups: CommentaryGroup[]
  scrollToBook: (bookId: number) => void
}>()

const tocEntries = computed(() => props.panel.source.tocEntries())
const modes = computed<ReaderSideMode<CommentaryFilterTab>[]>(() => [
  { id: 'tree', icon: IconFilter16Regular, label: 'bookView.commentary.tree' },
  ...(tocEntries.value.length
    ? [{ id: 'toc' as const, icon: IconTextBulletListTree16Regular, label: 'bookView.commentary.toc', iconClass: 'dir-icon-ltr' }]
    : []),
])
const tab = computed<CommentaryFilterTab>({
  get: () => (props.panel.filterTab.value === 'toc' && tocEntries.value.length ? 'toc' : 'tree'),
  set: (value) => { props.panel.filterTab.value = value },
})

const tocQuery = ref('')
const activeTocEntryId = computed(() => {
  const lineId = props.panel.source.tocPickLineId.value
  return lineId == null ? undefined : tocEntries.value.find((e) => e.lineId === lineId)?.id
})
function onTocSelect(entry: TocEntry) {
  if (entry.lineId == null) return
  props.panel.source.loadTocEntry(entry)
  props.panel.closeFilter()
}
</script>

<template>
  <div class="filter-tabs" dir="rtl">
    <ReaderSideModes v-if="modes.length > 1" v-model="tab" :modes="modes" />
    <CommentaryTreePanel
      v-if="tab === 'tree'"
      class="tab-body"
      :groups="groups"
      :live-book-ids="panel.liveBookIds.value"
      :tree-state="panel.treeState"
      :scope-key="panel.scopeKey"
      :scroll-to-book="scrollToBook"
    />
    <TocTreeLayout v-else v-model:query="tocQuery" class="tab-body toc-tab">
      <TocTreeSection
        class="toc-body"
        :title="null"
        :entries="tocEntries"
        :filter="tocQuery"
        :active-entry-id="activeTocEntryId"
        :search-tree="panel.source.tocSearchTree()"
        @select="onTocSelect($event as TocEntry)"
      />
    </TocTreeLayout>
  </div>
</template>

<style scoped>
.filter-tabs {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: fit-content;
  max-width: 100%;
  background: var(--tree-bg, var(--bg-secondary));
}
.tab-body {
  flex: 1;
  min-height: 0;
}
.toc-tab {
  /* As wide as its entries, no wider: the dropdown shrinks to the TOC. */
  width: max-content;
  max-width: 100%;
}
.toc-body {
  flex: 1;
  min-height: 0;
}
</style>
