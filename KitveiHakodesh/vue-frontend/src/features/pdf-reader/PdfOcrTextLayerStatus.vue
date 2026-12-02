<script setup lang="ts">
/** A small floating line while the text layer is being added in the background: progress and Stop. */
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { PdfOcrTextLayer } from './usePdfOcrTextLayer'

defineProps<{ layer: PdfOcrTextLayer }>()
const hostWindow = useHostWindow()
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div v-if="layer.running.value" class="ocr-layer-status" role="status">
      <span>{{ $t('pdfViewer.ocr.layer.running') }} - {{ $t('pdfViewer.ocr.layer.progress', { done: layer.progress.value.done, total: layer.progress.value.total }) }}</span>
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
.ocr-layer-status button {
  padding: 3px 10px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
}
</style>
