<script setup lang="ts">
/**
 * A commentary panel in single mode (useSingleCommentary): the panel's toolbar over ONE
 * commentary as a whole book, in the lines view. Takes the place of CommentaryView in
 * CommentaryPanelHost and answers the same calls (CommentaryViewInstance), a flat index being
 * a line of the commentary.
 */
import { computed, ref } from 'vue'
import CommentaryHeaderNav from './CommentaryHeaderNav.vue'
import SingleCommentaryText from './SingleCommentaryText.vue'
import type { CommentaryPanel } from './useCommentaryPanelSlot'

const props = defineProps<{
  panel: CommentaryPanel
  searchActive: boolean
  searchBarVisible: boolean
  minZoom?: number
}>()
const emit = defineEmits<{
  close: []
  'toggle-filter-panel': []
  'toggle-search': []
  'open-book': [bookId: number, lineIndex: number]
}>()

const { single } = props.panel
const headerNavRef = ref<InstanceType<typeof CommentaryHeaderNav> | null>(null)
const activeIndex = computed(() => single.groups.value.findIndex((group) => group.bookId === single.bookId.value))
/** The book has no commentary at all. */
const hasNone = computed(() => single.loaded.value && !single.groups.value.length)

function showAt(index: number) {
  const group = single.groups.value[index]
  if (group) props.panel.pinExplicitly(group.bookId)
}

defineExpose({
  getFilterButtonEl: () => headerNavRef.value?.filterBtnRef ?? null,
  scrollToGroup: (bookId: number) => props.panel.pinExplicitly(bookId),
  scrollToFlatIndex: (index: number, occurrence?: number) => { single.scrollToLine(index, { occurrence }) },
  topVisibleFlatIndex: single.topLineIndex,
  activeBookId: computed(() => single.bookId.value ?? null),
  activePinnedGroup: computed(() => props.panel.pinnedCommentaryGroup.value),
})
</script>

<template>
  <div class="commentary-view" :data-commentary-slot="panel.slot">
    <CommentaryHeaderNav
      ref="headerNavRef"
      class="sticky-nav"
      :groups="single.groups.value"
      :active-index="activeIndex"
      :scroll-to-group-index="showAt"
      :filter-visible="panel.filterOpen.value"
      :detached="panel.detachment.isDetached.value"
      :follows-book="panel.detachment.followsBook.value"
      :sync-mode="panel.syncMode.value"
      single
      @toggle-single="panel.toggleSingle()"
      @toggle-detached="panel.detachment.toggleDetached()"
      @toggle-follows-book="panel.detachment.toggleFollowsBook()"
      @set-sync-mode="panel.setSyncMode"
      @toggle-filter="emit('toggle-filter-panel')"
      @toggle-search="emit('toggle-search')"
      @close="emit('close')"
    />
    <div class="text">
      <SingleCommentaryText
        v-if="single.ready.value && single.bookId.value != null"
        :key="single.bookId.value"
        :panel="panel"
        :book-id="single.bookId.value"
        :search-active="searchActive"
        :search-bar-visible="searchBarVisible"
        :min-zoom="minZoom"
        @toggle-search="emit('toggle-search')"
        @open-book="(id, lineIndex) => emit('open-book', id, lineIndex)"
      />
      <div v-else-if="hasNone" class="hint">{{ $t('bookView.commentary.noneForBook') }}</div>
    </div>
  </div>
</template>

<style scoped>
.commentary-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  container: commentary-view / inline-size;
}
.sticky-nav {
  flex-shrink: 0;
  height: var(--toolbar-horizontal-height); /* the same height as the book toolbar */
  font-size: 13px;
}
/* The lines view in the commentary's type: the reading column reads these names. */
.text {
  flex: 1;
  min-height: 0;
  --text-font: var(--commentary-text-font);
  --font-size: var(--commentary-font-size);
  --font-weight: var(--commentary-font-weight);
  --line-height: var(--commentary-line-height);
  --header-font: var(--commentary-header-font);
  --header-font-weight: var(--commentary-header-font-weight);
}
/* The side margins follow the panel's own width, as the commentators' list does - not the
   whole pane's (readingColumn.css). */
.text :deep(.reading-column-line) {
  padding-inline: calc(12px / var(--app-zoom, 1));
}
@container commentary-view (min-width: 600px) {
  .text :deep(.reading-column-line) {
    padding-inline: calc(22px / var(--app-zoom, 1));
  }
}
.hint {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: var(--text-secondary);
}
</style>
