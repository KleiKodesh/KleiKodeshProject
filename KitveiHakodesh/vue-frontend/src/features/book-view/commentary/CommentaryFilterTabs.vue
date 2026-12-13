<script setup lang="ts">
/**
 * A commentary panel's filter dropdown, with tabs like the book view's side bar:
 * the commentary tree, and the book's TOC - an entry picked there selects that line in the
 * book (a panel that does not follow the book loads it in this panel only) - and the book
 * whose commentaries the panel shows: the catalog page, whose pick links that book to the
 * panel (useLinkedCommentaryBook). A linked panel's TOC tab is the linked book's. The dropdown's place and
 * frame belong to whoever renders it (CommentaryPanelHost, BookViewPage for 'bottom').
 */
import { computed, ref } from 'vue'
import MiniCatalog from '@/features/book-catalog/MiniCatalog.vue'
import { IconLibrary16Regular, IconFilter16Regular, IconTextBulletListTree16Regular } from '@iconify-prerendered/vue-fluent'
import type { BookRow } from '@/webview-host/queries.types'
import ReaderSideModes from '@/components/sideBar/ReaderSideModes.vue'
import type { ReaderSideMode } from '@/components/sideBar/readerSideBarTypes'
import TocTreeLayout from '@/components/TocTreeLayout.vue'
import TocTreeSection from '@/components/TocTreeSection.vue'
import CommentaryFilterList from './CommentaryFilterList.vue'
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
  { id: 'book', icon: IconLibrary16Regular, label: 'bookView.commentary.book' },
])
const tab = computed<CommentaryFilterTab>({
  get: () => {
    const chosen = props.panel.filterTab.value
    if (chosen === 'book') return 'book'
    return chosen === 'toc' && tocEntries.value.length ? 'toc' : 'tree'
  },
  set: (value) => { props.panel.filterTab.value = value },
})

const tocQuery = ref('')
const activeTocEntryId = computed(() => {
  const lineId = props.panel.source.activeTocLineId.value
  return lineId == null ? undefined : tocEntries.value.find((e) => e.lineId === lineId)?.id
})

const linkedTitle = computed(() => props.panel.linked.value?.title ?? null)
/** A book picked in the catalog: the panel shows its commentaries, from its TOC tab. */
function onBookPicked(book: Pick<BookRow, 'id' | 'title'>) {
  props.panel.linkBook({ bookId: book.id, title: book.title })
  props.panel.filterTab.value = 'toc'
}
// The panel stays open: the reader often steps through several sections in a row.
function onTocSelect(entry: TocEntry) {
  if (entry.lineId == null) return
  props.panel.source.loadTocEntry(entry)
}
</script>

<template>
  <div class="filter-tabs" dir="rtl">
    <ReaderSideModes v-model="tab" :modes="modes.length > 1 ? modes : []" @close="panel.closeFilter()" />
    <CommentaryFilterList
      v-if="tab === 'tree'"
      class="tab-body"
      :groups="groups"
      :live-book-ids="panel.liveBookIds.value"
      :tree-state="panel.treeState"
      :scope-key="panel.scopeKey"
      :scroll-to-book="scrollToBook"
    />
    <div v-else-if="tab === 'book'" class="tab-body book-tab">
      <div class="linked-row">
        <span class="linked-title">{{
          linkedTitle
            ? $t('bookView.commentary.linkedBook', { title: linkedTitle })
            : panel.hasOwnBook ? $t('bookView.commentary.ownBook') : $t('bookView.commentary.noBookLinked')
        }}</span>
        <button v-if="linkedTitle && panel.hasOwnBook" class="back-btn c-pointer hover-bg" @click="panel.linkBook(null)">
          {{ $t('bookView.commentary.backToOwnBook') }}
        </button>
      </div>
      <MiniCatalog :open-book="onBookPicked" />
    </div>
    <TocTreeLayout v-else v-model:query="tocQuery" class="tab-body toc-tab">
      <div v-if="panel.source.noTocMatch.value" class="no-match">{{ $t('bookView.commentary.noTocMatch') }}</div>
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
.no-match {
  padding: 6px 8px;
  font-size: 12px;
  color: var(--text-secondary);
}
/* The catalog in list view: grows to its rows, like the other tabs. */
.book-tab {
  display: flex;
  flex-direction: column;
  width: max-content;
  min-width: var(--commentary-filter-width);
  max-width: 100%;
  --mini-catalog-min-width: var(--commentary-filter-width);
  /* The catalog's search bar the size of this side bar's other search bars (SidePanelSearchBar:
     6px 8px around a 24px field, 11.5px text), through TopSearchBar's own size hooks. */
  --page-bar-padding: 6px 8px;
  --page-search-height: 24px;
  --page-search-font: 11.5px;
}
/* In the side panel the list sits on the panel's own fill, like the other tabs. */
.book-tab :deep(.mini-catalog) {
  background: transparent;
}
/* The list sets the tab's width, not this line: it adds no width of its own and wraps. */
.linked-row {
  /* The filter rows' section fill (CommentaryScopePills), a touch darker than the list. */
  background: color-mix(in srgb, var(--text-primary) 1%, var(--tree-bg, var(--bg-secondary)));
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border-color);
  font-size: 12px;
  contain: inline-size;
}
.linked-title {
  flex: 1;
  min-width: 0;
}
.back-btn {
  flex-shrink: 0;
  padding: 2px 8px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font: inherit;
}
</style>
