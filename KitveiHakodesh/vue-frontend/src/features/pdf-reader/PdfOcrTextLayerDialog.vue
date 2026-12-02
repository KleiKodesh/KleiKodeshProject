<script setup lang="ts">
/**
 * "Add text layer": OCR of the whole document or a page range, writing the words into the
 * document as invisible text (usePdfOcrTextLayer). The script is the OCR bar's. The dialog only
 * starts the run; it goes on in the background (PdfOcrTextLayerStatus).
 */
import { computed, ref } from 'vue'
import DialogShell from '@/components/DialogShell.vue'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import type { OcrQuality, PdfOcrTextLayer } from './usePdfOcrTextLayer'

const props = defineProps<{ layer: PdfOcrTextLayer }>()
const emit = defineEmits<{ close: [] }>()

const whole = ref(true)
const pages = ref('')
/** Off: pages that already have readable text are skipped. */
const overwrite = ref(false)
/** Fast (200 DPI) or accurate (300 DPI, about twice as slow). */
const quality = ref<OcrQuality>('fast')
const running = computed(() => props.layer.running.value)

function start() {
  // "Pages" chosen but nothing typed: not the whole document by accident.
  if (!whole.value && !pages.value.trim()) {
    showToast(t('pdfViewer.ocr.layer.badRange'), { variant: 'error' })
    return
  }
  // Runs in the background (PdfOcrTextLayerStatus shows it): the dialog is only for the choice.
  void props.layer.start(whole.value ? '' : pages.value, !overwrite.value, quality.value)
  emit('close')
}
const close = () => emit('close')
</script>

<template>
  <DialogShell width="380px" @close="close">
    <p class="dlg-title">{{ $t('pdfViewer.ocr.layer.title') }}</p>
    <label class="opt-check">
      <input v-model="whole" type="radio" :value="true" :disabled="running" />
      <span>{{ $t('pdfViewer.ocr.layer.wholeDoc') }}</span>
    </label>
    <label class="opt-check">
      <input v-model="whole" type="radio" :value="false" :disabled="running" />
      <span>{{ $t('pdfViewer.ocr.layer.pages') }}</span>
      <input v-model="pages" class="range-input" type="text" :placeholder="$t('pdfViewer.ocr.layer.pagesHint')" :disabled="whole || running" />
    </label>
    <label class="opt-check">
      <input v-model="overwrite" type="checkbox" :disabled="running" />
      <span>{{ $t('pdfViewer.ocr.layer.overwrite') }}</span>
    </label>
    <label class="opt-check">
      <span>{{ $t('pdfViewer.ocr.layer.quality') }}</span>
      <select v-model="quality" class="range-input" :disabled="running">
        <option value="fast">{{ $t('pdfViewer.ocr.layer.qualityFast') }}</option>
        <option value="accurate">{{ $t('pdfViewer.ocr.layer.qualityAccurate') }}</option>
      </select>
    </label>
    <div class="opt-actions">
      <button class="opt-ok" :disabled="running" @click="start">{{ $t('pdfViewer.ocr.layer.start') }}</button>
      <button @click="close">{{ $t('pdfViewer.cancel') }}</button>
    </div>
  </DialogShell>
</template>

<style scoped>
.opt-check {
  display: flex;
  align-items: center;
  gap: 8px;
}
.range-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  color: inherit;
}
.opt-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}
.opt-actions button {
  padding: 6px 14px;
  border-radius: 4px;
  border: 1px solid var(--border-color);
}
.opt-actions button:disabled {
  opacity: 0.5;
}
.opt-actions .opt-ok {
  background: var(--accent-color);
  border-color: var(--accent-color);
  color: #fff;
}
</style>
