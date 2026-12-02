<script setup lang="ts">
/** A small floating line while the text layer is being added in the background: progress and Stop. */
import { computed } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { PdfOcrTextLayer } from './usePdfOcrTextLayer'

const props = defineProps<{ layer: PdfOcrTextLayer }>()
const hostWindow = useHostWindow()
/** Of everything to read, counting how far the current page is (so one page moves too); 99% at most until it is written into the document. */
const percent = computed(() => {
  const { done, total, page } = props.layer.progress.value
  return total ? Math.min(99, Math.round(((done + page) / total) * 100)) : 0
})
/** The page being read (1-based). */
const current = computed(() => Math.min(props.layer.progress.value.done + 1, props.layer.progress.value.total))
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div v-if="layer.running.value" class="ocr-layer-status" role="status">
      <div class="status-text">
        <span>{{ $t('pdfViewer.ocr.layer.running') }} - {{ $t('pdfViewer.ocr.layer.progress', { done: current, total: layer.progress.value.total }) }} ({{ percent }}%)</span>
        <div class="status-bar"><div class="status-fill" :style="{ width: `${percent}%` }" /></div>
      </div>
      <button @click="layer.cancel()">{{ $t('pdfViewer.ocr.layer.stop') }}</button>
    </div>
  </Teleport>
</template>

<style scoped>
.ocr-layer-status {
  position: fixed;
  z-index: 9000;
  bottom: 16px;
  inset-inline-start: 16px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 8px 6px 12px;
  font-size: 12px;
  background: var(--bg-toolbar);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.18);
}
.status-text {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 190px;
}
.status-bar {
  height: 3px;
  border-radius: 2px;
  overflow: hidden;
  background: color-mix(in srgb, var(--border-color) 60%, transparent);
}
.status-fill {
  height: 100%;
  background: var(--accent-color);
  transition: width 150ms ease;
}
.ocr-layer-status button {
  padding: 3px 10px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
}
</style>
