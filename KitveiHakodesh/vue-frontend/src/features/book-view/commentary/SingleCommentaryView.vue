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

// Another commentary is another text element. Focus inside the old one waits on the box around
// them, so the panel's keys go on working, and the new text takes it when it opens.
const textEl = ref<HTMLElement | null>(null)
const focusWaits = ref(false)
function holdFocus() {
  const box = textEl.value
  if (!box?.contains(box.ownerDocument.activeElement)) return
  box.focus({ preventScroll: true })
  focusWaits.value = true // after focus(): leaving the old text clears it (focusout)
}

function showAt(index: number) {
  const group = single.groups.value[index]
  if (!group) return
  if (group.bookId !== single.bookId.value) holdFocus()
  props.panel.pinExplicitly(group.bookId)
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
    <div ref="textEl" class="text" tabindex="-1" @focusout="focusWaits = false">
      <SingleCommentaryText
        v-if="single.ready.value && single.bookId.value != null"
        :key="single.bookId.value"
        :panel="panel"
        :book-id="single.bookId.value"
        :search-active="searchActive"
        :search-bar-visible="searchBarVisible"
        :min-zoom="minZoom"
        :takes-focus="focusWaits"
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
  outline: none;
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
