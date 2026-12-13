<script setup lang="ts">
/**
 * A search result's live preview in a dialog over the results (the row's eye button), like a PDF hit's
 * page (user-space/PdfPagePreviewDialog.vue): the same windowed preview the row used to expand inline,
 * taller. Escape or a click outside closes it. It stays within the FTS page's box (`within`), never wider,
 * and follows it live when the window or the layout moves.
 */
import { computed, ref, shallowRef } from 'vue'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { IconArrowReset24Regular, IconDismiss24Regular } from '@iconify-prerendered/vue-fluent'
import DialogShell from '@/components/DialogShell.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import FullTextSearchResultPreview from './FullTextSearchResultPreview.vue'
import type { PreviewState } from './useFullTextSearchPreview'

const props = defineProps<{
  /** The FTS page's results area: the dialog is drawn inside its bounds. */
  within: HTMLElement | null
  title: string
  state: PreviewState
  renderHtml: (html: string) => string
  loadAbove: () => Promise<number>
  loadBelow: () => Promise<number>
  reseed: () => Promise<void>
}>()
/** `open`: the title was clicked (or middle-clicked) - open the result, like the row's header. */
const emit = defineEmits<{ close: []; open: [event: MouseEvent] }>()

const hostWindow = useHostWindow()
const previewEl = ref<InstanceType<typeof FullTextSearchResultPreview> | null>(null)

/** The page area's box in the window, kept live (its own resizes and the window's). */
const box = shallowRef({ left: 0, top: 0, width: hostWindow.innerWidth, height: hostWindow.innerHeight })
function measure() {
  const r = props.within?.getBoundingClientRect()
  box.value = r ? { left: r.left, top: r.top, width: r.width, height: r.height } : { left: 0, top: 0, width: hostWindow.innerWidth, height: hostWindow.innerHeight }
}
measure()
useResizeObserver(() => props.within, measure, { window: hostWindow })
useEventListener(hostWindow, 'resize', measure)

const MARGIN = 12
const cardWidth = computed(() => Math.max(0, Math.min(box.value.width - 2 * MARGIN, 760)))
const cardStyle = computed(() => ({
  position: 'fixed',
  left: `${box.value.left + (box.value.width - cardWidth.value) / 2}px`,
  top: `${box.value.top + MARGIN}px`,
  maxHeight: `${Math.max(0, box.value.height - 2 * MARGIN)}px`,
  boxSizing: 'border-box',
  padding: '0',
  maxWidth: 'none',
  gap: '0',
  display: 'flex',
  flexDirection: 'column',
}))
</script>

<template>
  <DialogShell :width="`${cardWidth}px`" :card-style="cardStyle" :aria-label="title" @close="emit('close')">
    <div dir="rtl" class="head ui-chrome">
      <span class="title" :title="title" @click="emit('open', $event)" @auxclick.middle="emit('open', $event)">{{ title }}</span>
      <button class="head-btn" :title="$t('fullTextSearch.list.backToResultLine')" @click="previewEl?.recenter()">
        <IconArrowReset24Regular />
      </button>
      <button class="head-btn" :title="$t('fullTextSearch.list.closePreview')" @click="emit('close')">
        <IconDismiss24Regular />
      </button>
    </div>
    <FullTextSearchResultPreview
      ref="previewEl"
      class="dialog-preview"
      :state="state"
      :render-html="renderHtml"
      :load-above="loadAbove"
      :load-below="loadBelow"
      :reseed="reseed"
    />
  </DialogShell>
</template>

<style scoped>
.head {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px 10px 2px 4px;
}
.title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  cursor: pointer;
}
.title:hover {
  color: var(--accent-color);
}
.head-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.head-btn:hover {
  color: var(--accent-color);
}
.head-btn svg {
  width: 16px;
  height: 16px;
}
/* Taller than the inline box: fills the card, which fits the page's height. */
.head ~ .dialog-preview {
  flex: 1;
  min-height: 0;
  /* Text off the scrollbar: room on both sides, the scrollbar sits in the gutter. */
  --preview-pad-inline: 14px;
  padding-bottom: 8px;
  scrollbar-gutter: stable;
  height: 70vh;
  font-size: 1em;
}
</style>
