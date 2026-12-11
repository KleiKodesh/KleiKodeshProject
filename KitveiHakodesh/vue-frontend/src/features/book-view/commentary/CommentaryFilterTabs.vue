<script setup lang="ts">
/**
 * A commentary panel's filter dropdown, with tabs like the book view's side bar:
 * the commentary tree, and the book's TOC - an entry picked there selects that line in the
 * book (a panel that does not follow the book loads it in this panel only). The dropdown's place and
 * frame belong to whoever renders it (CommentaryPanelHost, BookViewPage for 'bottom').
 */
import { computed, ref, watch } from 'vue'
import { IconFilter16Regular, IconTextBulletListTree16Regular } from '@iconify-prerendered/vue-fluent'
import ReaderSideModes from '@/components/sideBar/ReaderSideModes.vue'
import type { ReaderSideMode } from '@/components/sideBar/readerSideBarTypes'
import TocTreeLayout from '@/components/TocTreeLayout.vue'
import TocTreeSection from '@/components/TocTreeSection.vue'
import BookTocLazyTree from '../toc/BookTocLazyTree.vue'
import CommentaryTreePanel from './CommentaryTreePanel.vue'
import type { CommentaryPanel, CommentaryFilterTab } from './useCommentaryPanelSlot'
import type { CommentaryGroup } from './useCommentary'
import type { TocEntry } from '@/webview-host/queries.types'
import type { TreeSearcher } from '@/utils/segmentSearchTree'
import { searchBookToc, type BookTocSearchHit } from '@/webview-host/seforimApi'

const props = defineProps<{
  panel: CommentaryPanel
  groups: CommentaryGroup[]
  scrollToBook: (bookId: number) => void
}>()

const source = computed(() => props.panel.source)
const hasToc = computed(() => source.value.bookId != null && source.value.toc.hasToc())
const modes = computed<ReaderSideMode<CommentaryFilterTab>[]>(() => [
  { id: 'tree', icon: IconFilter16Regular, label: 'bookView.commentary.tree' },
  ...(hasToc.value
    ? [{ id: 'toc' as const, icon: IconTextBulletListTree16Regular, label: 'bookView.commentary.toc', iconClass: 'dir-icon-ltr' }]
    : []),
])
const tab = computed<CommentaryFilterTab>({
  get: () => (props.panel.filterTab.value === 'toc' && hasToc.value ? 'toc' : 'tree'),
  set: (value) => { props.panel.filterTab.value = value },
})

/** The entry of the heading line picked in this panel (asked of the service). */
const activeTocEntryId = ref<number | undefined>(undefined)
watch(
  () => source.value.tocPickLineId.value,
  async (lineId) => {
    const entry = lineId == null ? null : await source.value.toc.entryByLineId(lineId).catch(() => null)
    if (lineId === source.value.tocPickLineId.value) activeTocEntryId.value = entry?.id
  },
  { immediate: true },
)

// ── Search: the service's TOC search, the main TOC's rows only ──
const tocQuery = ref('')
const results = ref<{ query: string; entries: TocEntry[]; paths: Map<number, string> } | null>(null)
let searchAsk = 0
watch([tocQuery, () => source.value.bookId], async ([query]) => {
  const asked = ++searchAsk
  const bookId = source.value.bookId
  if (!query.trim() || bookId == null) { results.value = null; return }
  const hits = await searchBookToc(bookId, query, 100, source.value.toc.titles()).catch(() => [] as BookTocSearchHit[])
  if (asked !== searchAsk) return
  const main = hits.filter((h) => h.pane === 0)
  results.value = {
    query,
    entries: main.map((h) => ({ ...h.entry, parentId: null })),
    paths: new Map(main.map((h) => [h.entry.id, h.path])),
  }
})
/** The service already ranked the rows; the tree shows them as they are, with their paths. */
const resultsSearcher = computed<TreeSearcher>(() => ({
  search: (nodes) => nodes,
  displayPaths: { get: (id) => results.value?.paths.get(id) },
}))

// The panel stays open: the reader often steps through several sections in a row.
function onTocSelect(entry: TocEntry) {
  if (entry.lineId == null) return
  props.panel.source.loadTocEntry(entry)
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
        v-if="tocQuery && results"
        class="toc-body"
        :title="null"
        :entries="results.entries"
        :filter="results.query"
        :search-tree="resultsSearcher"
        @select="onTocSelect($event as TocEntry)"
      />
      <BookTocLazyTree
        v-else-if="source.bookId != null"
        class="toc-body"
        :book-id="source.bookId"
        :pane="0"
        :titles="source.toc.titles()"
        :active-node-id="activeTocEntryId"
        @select="onTocSelect($event)"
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
  /* One minimum for both tabs: the filter tree is this wide, the TOC at least this wide. */
  --commentary-filter-width: 180px;
  background: var(--tree-bg, var(--bg-secondary));
}
.tab-body {
  flex: 1;
  min-height: 0;
}
.toc-tab {
  /* As wide as its entries, no wider: the dropdown shrinks to the TOC. */
  width: max-content;
  min-width: var(--commentary-filter-width);
  max-width: 100%;
}
.toc-body {
  flex: 1;
  min-height: 0;
}
</style>
