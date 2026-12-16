<script setup lang="ts">
/**
 * The Pages view's page thumbnails (side bar tab), the PDF reader's twin (PdfReaderThumbnails.vue) for preview only: no
 * selection, no editing, no reordering. One WindowedScroller row per page, so only the rows near the view are in the DOM;
 * the row count and the pages come from the paginator's page index. A row draws its page with the paginator's own page
 * drawing, scaled down (PagedThumbImage.vue); a page not laid out yet keeps the loading look until the layout reaches
 * it. The current page is marked and kept in view; click or Enter goes there, Up / Down / Home / End move.
 */
import { ref, watch } from 'vue'
import { WindowedScroller, type WindowedScrollerApi } from 'vue-windowed-scroller'
import PagedThumbImage, { type PagedThumbnailSource } from './PagedThumbImage.vue'

const props = defineProps<{
  /** Pages in the document (estimated until the whole document is laid out). */
  pageCount: number
  /** Pages laid out so far, from the first: only these have a picture and can be gone to. */
  laidOutCount: number
  /** The page at the top of the Pages view (1-based). */
  pageNumber: number
  source: PagedThumbnailSource
  /** Restored beside a search result just opened: the panel shows without taking the focus. */
  keepFocus?: boolean
}>()
const emit = defineEmits<{ select: [pageNumber: number] }>()

const THUMB_WIDTH = 120

const scroller = ref<WindowedScrollerApi | null>(null)
/** The panel opens at the page being read (read once: the scroller's start row). */
const initialIndex = Math.max(0, props.pageNumber - 1)

// The current page follows the reader: brought into view (nearest edge) by the scroller itself.
watch(() => props.pageNumber, (n) => scroller.value?.revealIndex(n - 1))

function go(page: number) {
  if (page >= 1 && page <= props.laidOutCount) emit('select', page)
}

function onKeydown(e: KeyboardEvent) {
  const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : e.key === 'Home' ? -Infinity : e.key === 'End' ? Infinity : 0
  if (step) {
    e.preventDefault()
    go(Math.min(Math.max(1, props.laidOutCount), Math.max(1, props.pageNumber + step)))
  } else if (e.key === 'Enter') {
    e.preventDefault()
    go(props.pageNumber)
  }
}

function onOpened() {
  if (props.keepFocus) return
  scroller.value?.scrollerElement?.focus({ preventScroll: true })
}
</script>

<template>
  <div class="thumbs-panel">
    <WindowedScroller
      ref="scroller"
      class="thumbs"
      thin
      tabindex="0"
      :count="Math.max(1, pageCount)"
      :initial-index="initialIndex"
      :end-padding-em="0.6"
      @keydown="onKeydown"
      @opened="onOpened"
    >
      <template #row="{ index }">
        <div class="thumb-row" :class="{ first: index === 0 }">
          <button
            type="button"
            class="thumb"
            :class="{ current: index + 1 === pageNumber, pending: index + 1 > laidOutCount }"
            :title="$t('components.pagedView.thumbnailPage', { n: source.label(index + 1) ?? index + 1 })"
            :disabled="index + 1 > laidOutCount"
            tabindex="-1"
            @click="go(index + 1)"
          >
            <span class="thumb-frame" :style="{ width: `${THUMB_WIDTH}px`, aspectRatio: String(source.aspect(index + 1)) }">
              <PagedThumbImage v-if="index + 1 <= laidOutCount" :page="index + 1" :css-width="THUMB_WIDTH" :source="source" :laid-out-count="laidOutCount" />
              <span v-else class="thumb-pending" />
            </span>
            <span class="thumb-label">{{ index + 1 <= laidOutCount ? (source.label(index + 1) ?? index + 1) : '…' }}</span>
          </button>
        </div>
      </template>
    </WindowedScroller>
  </div>
</template>

<style scoped>
.thumbs-panel {
  /* the paper follows the theme, as the Pages view's (block colours are theme-aware) */
  --paged-page-background: var(--bg-primary);
  --paged-page-color: var(--text-primary);
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.thumbs-panel > .windowed-scroller {
  flex: 1;
  min-height: 0;
}
.thumbs {
  outline: none;
}
.thumb-row {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
}
.thumb-row.first {
  padding-top: 10px;
}
.thumb {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  height: auto;
  padding: 4px;
  border-radius: 4px;
  background: none;
}
.thumb:hover:not(:disabled) {
  background: var(--hover-bg);
}
.thumb:disabled {
  cursor: default;
}
.thumb-frame {
  display: block;
  background: var(--bg-primary);
  box-shadow: 0 0 0 1px var(--border-color);
  overflow: hidden;
}
.thumb.current .thumb-frame {
  box-shadow: 0 0 0 2px var(--accent-color);
}
.thumbs:focus-visible .thumb.current {
  background: var(--hover-bg);
}
.thumb-label {
  font-size: 11px;
  color: var(--text-secondary);
}
.thumb.current .thumb-label {
  color: var(--accent-color);
}
/* a page the layout has not reached: the loading look (the Pages view's own pending pages) */
.thumb-pending {
  display: block;
  width: 100%;
  height: 100%;
  background: var(--bg-secondary);
  animation: thumb-pending 1.4s ease-in-out infinite;
}
@keyframes thumb-pending { 0%, 100% { opacity: .35; } 50% { opacity: .7; } }
</style>
