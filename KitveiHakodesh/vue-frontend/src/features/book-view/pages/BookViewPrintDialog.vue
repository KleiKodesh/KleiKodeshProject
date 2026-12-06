<script setup lang="ts">
/**
 * The print dialog: the reader picks the paper, margins, binding, text size, text layout and page number place of the
 * printed book (the Pages view's own choices to start with), then sees the pages being prepared (laid out, then drawn)
 * until the browser's print dialog opens. Cancel stops the preparation. Drawn as the settings page draws its rows.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import DialogShell from '@/components/DialogShell.vue'
import TopProgressBar from '@/components/TopProgressBar.vue'
import AppSelect from '@/components/AppSelect.vue'
import SettingRow from '@/features/settings/SettingRow.vue'
import ToggleGroup from '@/features/settings/ToggleGroup.vue'
import SliderSetting from '@/features/settings/SliderSetting.vue'
import { provideSettingsCardStyle } from '@/features/settings/settingsCardStyle'
import type { PrintProgress } from '@/components/pagedView/printPagedDocument'
import type { PagesMargins, PagesNumberPlace, PagesTextLayout } from '@/stores/settingsStore'
import { PRINT_BINDINGS, PRINT_PAPERS, type PrintOptions, type PrintPaper, type PrintBinding, type PrintStage } from './usePrintBook'

const { t } = useI18n()
provideSettingsCardStyle()

const props = defineProps<{ stage: PrintStage; progress: PrintProgress | null }>()
const options = defineModel<PrintOptions>('options', { required: true })
const emit = defineEmits<{ start: []; cancel: [] }>()

const isPreparing = computed(() => props.stage === 'preparing')
const percent = computed(() => (props.progress && props.progress.phase !== 'dialog' ? props.progress.percent : NaN))
const phaseLabel = computed(() => (props.progress?.phase === 'drawing' ? t('bookView.print.drawing') : t('bookView.print.layout')))
const percentLabel = computed(() => (Number.isNaN(percent.value) ? '' : `${Math.round(percent.value)}%`))

const paperNames: Record<PrintPaper, string> = { a4: 'A4', letter: 'Letter', a5: 'A5' }
const paperOptions = (Object.keys(PRINT_PAPERS) as PrintPaper[]).map(value => ({ value, label: paperNames[value] }))
const marginOptions = computed(() => (['narrow', 'normal', 'wide'] as PagesMargins[]).map(value => ({ value, label: t(`bookView.pagesTextLayout.margins_${value}`) })))
const bindingOptions = computed(() => (Object.keys(PRINT_BINDINGS) as PrintBinding[]).map(value => ({ value, label: t(`bookView.print.bindingSize.${value}`) })))
const numberOptions = computed(() => [
  { value: 'footer' as PagesNumberPlace, label: t('components.pagedView.pagesNumberFooter') },
  { value: 'header' as PagesNumberPlace, label: t('components.pagedView.pagesNumberHeader') },
])
const onOff = computed(() => [{ value: true, label: t('settings.yes') }, { value: false, label: t('settings.no') }])

function set<K extends keyof PrintOptions>(key: K, value: PrintOptions[K]) {
  options.value = { ...options.value, [key]: value }
}
function setLayout<K extends keyof PagesTextLayout>(key: K, value: PagesTextLayout[K]) {
  options.value = { ...options.value, layout: { ...options.value.layout, [key]: value } }
}
</script>

<template>
  <DialogShell
    width="520px"
    :card-style="{ overflow: 'hidden', maxHeight: 'calc(100vh - 32px)' }"
    :aria-label="t('bookView.print.title')"
    :close-on-backdrop="!isPreparing"
    @close="emit('cancel')"
  >
    <h3 class="dlg-title">{{ t('bookView.print.title') }}</h3>

    <template v-if="!isPreparing">
      <!-- the choices scroll; the buttons under them stay in view -->
      <div class="print-scroll">
      <div class="print-card">
        <SettingRow :label="t('bookView.print.paper')"><AppSelect :model-value="options.paper" :options="paperOptions" @update:model-value="set('paper', $event)" /></SettingRow>
        <SettingRow :label="t('bookView.print.margins')"><AppSelect :model-value="options.layout.margins" :options="marginOptions" @update:model-value="setLayout('margins', $event)" /></SettingRow>
        <SettingRow :label="t('bookView.print.binding')"><AppSelect :model-value="options.binding" :options="bindingOptions" @update:model-value="set('binding', $event)" /></SettingRow>
        <SliderSetting :label="t('bookView.print.textSize')" :model-value="options.textSizePercent" :min="60" :max="200" :step="5" suffix="%" @update:model-value="set('textSizePercent', $event)" />
        <SettingRow :label="t('components.pagedView.pagesNumberPlace')"><ToggleGroup :model-value="options.numberPlace" :options="numberOptions" @update:model-value="set('numberPlace', $event)" /></SettingRow>
      </div>
      <div class="print-card">
        <SettingRow :label="t('bookView.print.twoColumns')"><ToggleGroup :model-value="options.layout.twoColumns" :options="onOff" @update:model-value="setLayout('twoColumns', $event)" /></SettingRow>
        <SettingRow v-if="options.layout.twoColumns" :label="t('bookView.print.headingsSpan')"><ToggleGroup :model-value="options.layout.headingsSpan" :options="onOff" @update:model-value="setLayout('headingsSpan', $event)" /></SettingRow>
        <SettingRow :label="t('bookView.print.centerLastLine')"><ToggleGroup :model-value="options.layout.centerLastLine" :options="onOff" @update:model-value="setLayout('centerLastLine', $event)" /></SettingRow>
        <SettingRow :label="t('bookView.print.openingWord')" :hint="t('bookView.pagesTextLayout.openingWordTitle')"><ToggleGroup :model-value="options.layout.openingWord" :options="onOff" @update:model-value="setLayout('openingWord', $event)" /></SettingRow>
      </div>
      </div>
      <div class="dlg-actions print-actions">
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
/* the choices scroll inside the card; the title and the buttons keep their place */
.print-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; }
/* the scrollbar sits in the dialog's own padding (an 8px bar, the gutter always kept): the cards stay flush with the
   buttons under them, scrollbar or not */
.print-scroll {
  scrollbar-gutter: stable;
  margin-inline-end: -16px;
  padding-inline-end: 8px;
}
.print-scroll::-webkit-scrollbar { width: 8px; }
.print-scroll::-webkit-scrollbar-thumb { border-radius: 4px; background: color-mix(in srgb, var(--text-primary) 25%, transparent); }
.print-scroll::-webkit-scrollbar-track { background: transparent; }
/* the buttons as the settings page's choice chips: soft grey, the main one solid accent */
.print-actions { flex-shrink: 0; border-top: none; }
.print-actions .dlg-btn { height: 30px; padding: 0 16px; border: none; border-radius: 8px; font-size: 13px; background: color-mix(in srgb, var(--text-primary) 9%, transparent); color: var(--text-primary); }
.print-actions .dlg-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--text-primary) 14%, transparent); }
.print-actions .dlg-btn.primary { background: var(--accent-color); color: #fff; }
.print-actions .dlg-btn.primary:hover:not(:disabled) { background: color-mix(in srgb, var(--accent-color) 88%, #000); }
.print-actions .dlg-btn:focus-visible { outline: 2px solid var(--accent-color); outline-offset: 1px; }
/* the settings page's card (SettingsPage.vue [data-section]): a soft fill, 12px corners, rows parted by space, not lines */
.print-card { display: flex; flex-direction: column; flex-shrink: 0; margin-bottom: 12px; border-radius: 12px; background: color-mix(in srgb, var(--text-primary) 6%, transparent); }
/* a dialog body is a flex column of fixed height: the cards and rows keep their own height (the body scrolls) */
.print-card > :deep(.setting-row-item) { flex-shrink: 0; min-height: 52px; padding: 8px 18px; box-sizing: border-box; }
/* a narrow window: label and control wrap onto two lines, and nothing keeps a width wider than the card */
.print-card :deep(.card-row-text), .print-card :deep(.card-slider-text) { flex-basis: 140px; }
.print-card :deep(.card-slider-control) { min-width: 0; flex: 1 1 160px; }
.print-card :deep(.setting-control) { min-width: 0; max-width: 100%; flex-shrink: 1; }
.print-card :deep(.segmented) { grid-auto-columns: minmax(0, 1fr); max-width: 100%; min-width: 0; }
/* the segments share the room and their labels wrap, instead of running off the card */
.print-card :deep(.segmented .segment) { min-width: 0; padding: 4px 8px; white-space: normal; overflow-wrap: anywhere; line-height: 1.2; height: auto; min-height: 28px; }
@media (max-width: 360px) { .print-card > :deep(.setting-row-item) { padding: 8px 10px; } }
.print-bar { position: relative; height: 4px; overflow: hidden; border-radius: 2px; background: var(--border-color); }
.print-phase { display: flex; justify-content: space-between; }
.print-hint { opacity: 0.7; }
</style>
