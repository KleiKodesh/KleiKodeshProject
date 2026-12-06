<script setup lang="ts">
/**
 * "Add text layer": OCR of the whole document or a page range, writing the words into the
 * document as invisible text (usePdfOcrTextLayer). The script is the OCR bar's. The dialog only
 * starts the run; it goes on in the background (PdfOcrTextLayerStatus).
 */
import { computed, ref } from 'vue'
import DialogShell from '@/components/DialogShell.vue'
import DialogCard from '@/components/DialogCard.vue'
import AppSelect from '@/components/AppSelect.vue'
import SettingRow from '@/features/settings/SettingRow.vue'
import ToggleGroup from '@/features/settings/ToggleGroup.vue'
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

const scopeOptions = computed(() => [
  { value: 'whole', label: t('pdfViewer.ocr.layer.wholeDoc') },
  { value: 'pages', label: t('pdfViewer.ocr.layer.pages') },
])
const qualityOptions = computed<{ value: OcrQuality; label: string }[]>(() => [
  { value: 'fast', label: t('pdfViewer.ocr.layer.qualityFast') },
  { value: 'accurate', label: t('pdfViewer.ocr.layer.qualityAccurate') },
])
const onOff = computed(() => [{ value: true, label: t('settings.yes') }, { value: false, label: t('settings.no') }])
</script>

<template>
  <DialogShell width="420px" @close="close">
    <template #title><p class="dlg-title">{{ $t('pdfViewer.ocr.layer.title') }}</p></template>
    <!-- While a run goes on the choices are locked (inert), as the old disabled controls were. -->
    <DialogCard :inert="running" :class="{ 'opt-locked': running }">
      <SettingRow>
        <ToggleGroup :model-value="whole ? 'whole' : 'pages'" :options="scopeOptions" @update:model-value="whole = $event === 'whole'" />
      </SettingRow>
      <SettingRow v-if="!whole" :label="$t('pdfViewer.ocr.layer.pages')">
        <input v-model="pages" class="range-input" type="text" :placeholder="$t('pdfViewer.ocr.layer.pagesHint')" />
      </SettingRow>
      <SettingRow :label="$t('pdfViewer.ocr.layer.overwrite')"><ToggleGroup v-model="overwrite" :options="onOff" /></SettingRow>
      <SettingRow :label="$t('pdfViewer.ocr.layer.quality')"><AppSelect v-model="quality" :options="qualityOptions" /></SettingRow>
    </DialogCard>
    <template #actions>
      <div class="dlg-actions">
        <button class="dlg-btn" @click="close">{{ $t('pdfViewer.cancel') }}</button>
        <button class="dlg-btn primary" :disabled="running" @click="start">{{ $t('pdfViewer.ocr.layer.start') }}</button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.range-input {
  width: 160px;
  max-width: 100%;
  height: 28px;
  box-sizing: border-box;
  padding: 0 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: inherit;
}
.opt-locked {
  opacity: 0.5;
}
</style>
