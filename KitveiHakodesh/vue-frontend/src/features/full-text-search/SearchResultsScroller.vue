<script setup lang="ts">
/**
 * The scrolling list of search results - the library search's and the folder search's alike: a windowed
 * scroller of rows (`SearchResultRow`s in the row slot) with everything a results list has:
 *   - the text size from the settings and the zoom;
 *   - the abbreviation tooltip, and the scrollbar tooltip naming the result under the pointer;
 *   - a selection dragged over many results keeps its two end rows mounted, and copy / drag-out build
 *     their payload from the result model (the caller's `buildCopyHtml`), not from the few rows in the DOM;
 *   - keyboard navigation: the arrows move a highlight (background only) while the field keeps the caret;
 *     Enter / click activates.
 * The caller owns where its rows come from (fetched snippets, rows in memory) and what a row shows.
 */
import { computed, ref, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { WindowedScroller } from 'vue-windowed-scroller'
import type { WindowedScrollerApi } from 'vue-windowed-scroller'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useSettingsStore } from '@/stores/settingsStore'
import { useInputListNavigation } from '@/composables/useInputListNavigation'
import { useVirtualizedTextSelection } from '@/composables/useVirtualizedTextSelection'
import { wrapRtlHtml, htmlToPlainText } from '@/composables/useLineCopy'
import BookViewAbbrevTooltip from '@/features/book-view/lines/BookViewAbbrevTooltip.vue'
import { useBookViewAbbrevTooltip } from '@/features/book-view/lines/useBookViewAbbrevTooltip'
import BookViewScrollbarTocTooltip from '@/features/book-view/lines/BookViewScrollbarTocTooltip.vue'
import { useBookViewScrollbarTocTooltip } from '@/features/book-view/lines/useBookViewScrollbarTocTooltip'

const props = defineProps<{
  /** Rows now; grows in place while a search streams. */
  count: number
  /** The scroller re-asks its rows when this changes. */
  rowSourceVersion: number
  /** Bumped when the rows are REBUILT (a new search, a new order, a filter): the highlight and the selection pins reset. */
  generation: number
  isSearching?: boolean
  zoom?: number
  /** Rows are fetched before they mount (the library's snippets); omitted = rows are in memory. */
  ensureRows?: (start: number, end: number) => Promise<void>
  initialIndex?: number
  initialOffsetPx?: number
  /** The number-and-title and the path the scrollbar tooltip shows for a row. */
  labelAt: (index: number) => { bookTitle: string; path: string }
  /** Fetches a row's book title and TOC path when it is not mounted (the label shows under the pointer meanwhile). */
  requestLabelAt?: (index: number) => Promise<void>
  /** The clipboard HTML for the rows the selection spans; null = leave the copy alone. */
  buildCopyHtml: (rows: { firstRowIndex: number; lastRowIndex: number } | null) => string | null
  /** A selector for content nested in a row that handles its own selection (the library's preview). */
  ignoreWithin?: string
}>()

const emit = defineEmits<{
  activate: [index: number, openInNewTab: boolean]
  opened: []
}>()

defineSlots<{ row(props: { index: number; focused: boolean }): unknown }>()

const hostWindow = useHostWindow()
const settingsStore = useSettingsStore()

const windowedScroller = ref<InstanceType<typeof WindowedScroller> | null>(null)
const scroller = (): WindowedScrollerApi | null => windowedScroller.value
const scrollEl = computed<HTMLElement | null>(() => windowedScroller.value?.scrollerElement ?? null)
const scrollbarElement = computed(() => windowedScroller.value?.scrollbarElement ?? null)

const fontPx = computed(() => ((props.zoom ?? 100) / 100) * (settingsStore.fontSize / 100) * 15)

const { abbrevTooltip } = useBookViewAbbrevTooltip(scrollEl, { ignoreWithin: props.ignoreWithin })

const { scrollbarTocTooltip, onScrollerMove, closeScrollbarTocTooltip } = useBookViewScrollbarTocTooltip(scrollbarElement, {
  getCurrentLineIndex: () => null,
  getTargetLineIndex: (clientY) => scroller()?.barTargetAt(clientY) ?? null,
  getBookTitle: () => '',
  getLabelAt: (index) => props.labelAt(index),
  requestLabelAt: (index) => props.requestLabelAt?.(index) ?? Promise.resolve(),
  // Streaming results resize the thumb under a resting pointer; the label waits for them.
  isSuspended: () => !!props.isSearching,
})
watch(() => props.isSearching, (searching) => { if (searching) closeScrollbarTocTooltip() })

// Keeps the rows holding a selection's two ends mounted however far they scroll away; without it a drag
// down the list unmounts the row it started in and the selection silently comes to mean something else.
const { pinnedRowIndexes, selectedRowIndexRange } = useVirtualizedTextSelection(scrollEl, () => props.generation)

/** The payload for the current selection, or null when nothing is selected here (the copy event is then left alone). */
function selectionCopyHtml(): string | null {
  const selection = hostWindow.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (!scrollEl.value?.contains(range.commonAncestorContainer)) return null
  const container =
    range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement
  if (props.ignoreWithin && container?.closest(props.ignoreWithin)) return null
  return props.buildCopyHtml(selectedRowIndexRange())
}

// Ctrl+C and the context menu's copy fire a native copy event on the scroller, and a drag into Word a dragstart.
// Writing a payload preventDefaults the copy, which stands GlobalContextMenu's fallback down.
useEventListener(scrollEl, 'copy', (event: ClipboardEvent) => {
  const html = selectionCopyHtml()
  if (html === null) return
  event.clipboardData?.setData('text/html', wrapRtlHtml(html))
  event.clipboardData?.setData('text/plain', htmlToPlainText(html))
  event.preventDefault()
})
useEventListener(scrollEl, 'dragstart', (event: DragEvent) => {
  const html = selectionCopyHtml()
  if (html === null) return
  event.dataTransfer?.setData('text/html', wrapRtlHtml(html))
  event.dataTransfer?.setData('text/plain', htmlToPlainText(html))
})

// ── Keyboard navigation ───────────────────────────────────────────────────────
// The combobox model every search list uses (useInputListNavigation): the arrows move a HIGHLIGHT, not DOM
// focus, so the field keeps the caret. The highlight is an INDEX (rows are windowed - an element would be
// dropped when its row scrolls out); revealing it goes through the scroller.

function revealResult(index: number) {
  scroller()?.revealIndex(index, { landMounted: true })
}

const { activeIndex, onKeydown: moveHighlight } = useInputListNavigation({
  getCount: () => props.count,
  onActivate: (index, openInNewTab) => { activeIndex.value = index; emit('activate', index, openInNewTab) },
  scrollIntoView: revealResult,
})

const ENTERING_KEYS = ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp']

/**
 * A keydown aimed at the results (from the field or the page's window handler). True when consumed.
 * A movement key with nothing highlighted enters at the row the reader is LOOKING at, not the top - this
 * list is a page they scroll. At the top of the list the shared rule stands.
 */
function onKeydown(event: KeyboardEvent): boolean {
  const isEnteringKey = ENTERING_KEYS.includes(event.code) && !event.ctrlKey && !event.metaKey && !event.altKey
  if (isEnteringKey && activeIndex.value < 0) {
    const firstVisible = scroller()?.readFirstVisible(0, true)?.index
    if (firstVisible) {
      event.preventDefault()
      activeIndex.value = firstVisible
      revealResult(firstVisible)
      return true
    }
  }
  return moveHighlight(event)
}

/** A rebuilt list addresses different results under the same indexes: the old highlight would point at an unrelated row. */
watch(() => props.generation, () => { activeIndex.value = -1 })

/** The page calls this on every edit of the query text: results stand still until the search is RUN. */
function clearHighlight() {
  activeIndex.value = -1
}

function setActive(index: number) {
  activeIndex.value = index
}

defineExpose({ scroller: windowedScroller, scrollEl, activeIndex, onKeydown, clearHighlight, setActive })
</script>

<template>
  <div dir="rtl" class="results-scroll">
    <BookViewAbbrevTooltip v-if="abbrevTooltip" :key="abbrevTooltip.id" :data="abbrevTooltip" />
    <BookViewScrollbarTocTooltip v-if="scrollbarTocTooltip" :data="scrollbarTocTooltip" />
    <WindowedScroller
      ref="windowedScroller"
      class="scroller"
      :count="count"
      :end-padding-em="1"
      :initial-index="initialIndex"
      :initial-offset-px="initialOffsetPx"
      :ensure-rows="ensureRows"
      :row-source-version="rowSourceVersion"
      :pinned-indexes="pinnedRowIndexes"
      tabindex="0"
      :style="{ fontSize: `${fontPx}px` }"
      @opened="emit('opened')"
      @move="onScrollerMove"
    >
      <template #row="{ index }">
        <slot name="row" :index="index" :focused="activeIndex === index" />
      </template>
    </WindowedScroller>
  </div>
</template>

<style scoped>
.results-scroll {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  position: relative;
  display: flex;
  flex-direction: column;
}
/* `.scroller` lands on the WindowedScroller's viewport (attributes fall through);
   the scroller's root fills the column beside its drawn bar. */
.results-scroll > :deep(.windowed-scroller) {
  flex: 1;
  min-height: 0;
}
.scroller {
  overflow-x: hidden;
  outline: none;
}
</style>
