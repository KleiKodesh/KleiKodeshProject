<script setup lang="ts">
// One row of the Pages view's scroller (a page, a pair of pages, a row of wrapped pages): the element the paginator draws the
// row's pages into (PagedView.attachRow). Its size is bound here, so a zoom resizes the rows inside the scroller's own update
// and the scroller keeps the reader's place; the pages are drawn after it (onUpdated), before the scroller holds the place.
import { onBeforeUnmount, onMounted, onUpdated, ref } from 'vue'
import type { PagedView } from '@fast-doc-view-paged'

const props = defineProps<{
  view: PagedView
  row: number
  /** The row's size along the scrolling axis and across it (CSS px). */
  size: number
  crossSize: number
  horizontal: boolean
  /** Bumped whenever the paginator's rows changed: the row is drawn again (its pages may have changed). */
  version: number
  /** The row's pages were drawn: some may have been taken out or moved here. */
  drawn?: () => void
}>()

const element = ref<HTMLElement | null>(null)
const draw = () => {
  if (!element.value) return
  props.view.attachRow(props.row, element.value)
  props.drawn?.()
}
onMounted(draw)
onUpdated(draw)
onBeforeUnmount(() => {
  if (!element.value) return
  props.view.detachRow(element.value)
  props.drawn?.()
})
</script>

<template>
  <div
    ref="element"
    class="paged-row"
    :data-row="row"
    :style="horizontal ? { width: `${size}px`, height: `${crossSize}px` } : { width: `${crossSize}px`, height: `${size}px` }"
  />
</template>
