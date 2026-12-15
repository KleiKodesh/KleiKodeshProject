<script setup lang="ts">
/** Word's Format Painter (useFastDocViewClipboard). In the overflow panel it stays open on a press (`data-keep-open`): a double click keeps painting. */
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useRibbonContext } from './fastDocViewRibbon'
import IconWord from './IconWord.vue'

const hostWindow = useHostWindow()
const { clipboard } = useRibbonContext()
/** One click paints once, a double click keeps painting (the double click's first click must not turn it on once). */
let painterClick: number | undefined
function onPainterClick() {
  if (painterClick !== undefined) return
  painterClick = hostWindow.setTimeout(() => { painterClick = undefined; clipboard?.togglePainter(false) }, 250)
}
function onPainterDoubleClick() {
  if (painterClick !== undefined) { hostWindow.clearTimeout(painterClick); painterClick = undefined }
  clipboard?.togglePainter(true)
}
</script>

<template>
  <button
    v-if="clipboard" data-keep-open
    class="ribbon-button" data-test="ribbon-format-painter" :class="{ active: !!clipboard.painter.value }" :aria-pressed="!!clipboard.painter.value"
    :title="clipboard.withKeys($t('fastDocView.clipboard.formatPainterHint'), 'doc.copyFormat')"
    @click="onPainterClick" @dblclick="onPainterDoubleClick"
  ><IconWord name="painter" /></button>
</template>
