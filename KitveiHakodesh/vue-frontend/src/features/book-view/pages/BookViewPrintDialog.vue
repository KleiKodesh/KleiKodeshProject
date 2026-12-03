<script setup lang="ts">
/**
 * The print dialog: the reader picks the paper, margins, text size and text layout of the printed book, then sees the pages
 * being prepared (laid out, then drawn) until the browser's print dialog opens. Cancel stops the preparation.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import DialogShell from '@/components/DialogShell.vue'
import TopProgressBar from '@/components/TopProgressBar.vue'
import type { PrintProgress } from '@/components/pagedView/printPagedDocument'
import { PRINT_BINDINGS, PRINT_MARGINS, PRINT_PAPERS, type PrintOptions, type PrintPaper, type PrintMargin, type PrintBinding, type PrintStage } from './usePrintBook'

const { t } = useI18n()

const props = defineProps<{ stage: PrintStage; progress: PrintProgress | null }>()
const options = defineModel<PrintOptions>('options', { required: true })
const emit = defineEmits<{ start: []; cancel: [] }>()

const isPreparing = computed(() => props.stage === 'preparing')
const percent = computed(() => (props.progress && props.progress.phase !== 'dialog' ? props.progress.percent : NaN))
const phaseLabel = computed(() => (props.progress?.phase === 'drawing' ? t('bookView.print.drawing') : t('bookView.print.layout')))
const percentLabel = computed(() => (Number.isNaN(percent.value) ? '' : `${Math.round(percent.value)}%`))

const paperNames: Record<PrintPaper, string> = { a4: 'A4', letter: 'Letter', a5: 'A5' }
const marginKeys = Object.keys(PRINT_MARGINS) as PrintMargin[]
const bindingKeys = Object.keys(PRINT_BINDINGS) as PrintBinding[]

function setLayout(change: Partial<PrintOptions['layout']>) {
  options.value = { ...options.value, layout: { ...options.value.layout, ...change } }
}
</script>

<template>
  <DialogShell
    width="420px"
    :aria-label="t('bookView.print.title')"
    :close-on-backdrop="!isPreparing"
    @close="emit('cancel')"
  >
    <h3 class="dlg-title">{{ t('bookView.print.title') }}</h3>

    <template v-if="!isPreparing">
      <label class="print-row">
        <span>{{ t('bookView.print.paper') }}</span>
        <select v-model="options.paper">
          <option v-for="paper in Object.keys(PRINT_PAPERS)" :key="paper" :value="paper">{{ paperNames[paper as PrintPaper] }}</option>
        </select>
      </label>
      <label class="print-row">
        <span>{{ t('bookView.print.margins') }}</span>
        <select v-model="options.margin">
          <option v-for="margin in marginKeys" :key="margin" :value="margin">{{ t(`bookView.print.margin.${margin}`) }}</option>
        </select>
      </label>
      <label class="print-row">
        <span>{{ t('bookView.print.binding') }}</span>
        <select v-model="options.binding">
          <option v-for="binding in bindingKeys" :key="binding" :value="binding">{{ t(`bookView.print.bindingSize.${binding}`) }}</option>
        </select>
      </label>
      <label class="print-row">
        <span>{{ t('bookView.print.textSize') }}</span>
        <span class="print-size">
          <input v-model.number="options.textSizePercent" type="range" min="60" max="200" step="5" />
          <output>{{ options.textSizePercent }}%</output>
        </span>
      </label>
      <label class="print-check"><input type="checkbox" :checked="options.layout.twoColumns" @change="setLayout({ twoColumns: ($event.target as HTMLInputElement).checked })" />{{ t('bookView.print.twoColumns') }}</label>
      <label class="print-check"><input type="checkbox" :checked="options.layout.headingsSpan" :disabled="!options.layout.twoColumns" @change="setLayout({ headingsSpan: ($event.target as HTMLInputElement).checked })" />{{ t('bookView.print.headingsSpan') }}</label>
      <label class="print-check"><input type="checkbox" :checked="options.layout.centerLastLine" @change="setLayout({ centerLastLine: ($event.target as HTMLInputElement).checked })" />{{ t('bookView.print.centerLastLine') }}</label>
      <label class="print-check"><input type="checkbox" :checked="options.layout.openingWord" @change="setLayout({ openingWord: ($event.target as HTMLInputElement).checked })" />{{ t('bookView.print.openingWord') }}</label>
      <div class="dlg-actions">
        <button class="dlg-btn" type="button" @click="emit('cancel')">{{ t('bookView.print.cancel') }}</button>
        <button class="dlg-btn primary" type="button" @click="emit('start')">{{ t('bookView.print.start') }}</button>
      </div>
    </template>

    <template v-else>
      <p class="dlg-text print-phase">{{ phaseLabel }} <span class="print-percent">{{ percentLabel }}</span></p>
      <div class="print-bar"><TopProgressBar :label="phaseLabel" :percent="percent" :delay-ms="0" /></div>
      <p class="dlg-text print-hint">{{ t('bookView.print.hint') }}</p>
      <div class="dlg-actions">
        <button class="dlg-btn" type="button" @click="emit('cancel')">{{ t('bookView.print.cancel') }}</button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.print-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 12px; }
.print-row select { height: 28px; min-width: 120px; background: var(--control-bg); color: var(--text-primary); border: 1px solid var(--border-color); border-radius: 4px; }
.print-size { display: flex; align-items: center; gap: 8px; }
.print-check { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.print-bar { position: relative; height: 4px; overflow: hidden; border-radius: 2px; background: var(--border-color); }
.print-phase { display: flex; justify-content: space-between; }
.print-hint { opacity: 0.7; }
</style>
