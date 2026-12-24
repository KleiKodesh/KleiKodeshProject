<script setup lang="ts">
/**
 * Word's Columns dialog (Layout > Columns > More Columns, "Apply to: This section"): number of columns, line between, equal column
 * width, and each column's width and the space after it when they are not equal. Lengths in cm (Hebrew) or inches (English), kept in
 * twips. With columns of their own widths the last column takes what the others leave of the text width, as LibreOffice's
 * SectionPropertyMap::ApplyColumnProperties gives the last column the remainder (sw/source/writerfilter/dmapper/PropertyMap.cxx).
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import DialogShell from '@/components/DialogShell.vue'
import type { FastDocViewColumns } from '@/webview-host/notebooksApi'

const props = defineProps<{ current: FastDocViewColumns; /** The section's text width (page width less margins and gutter), twips. */ textWidth: number }>()
const emit = defineEmits<{ apply: [columns: FastDocViewColumns]; close: [] }>()
const { t, locale } = useI18n()

/** Word's Columns dialog allows 45 (FastDocView DocxSetColumns.MaxColumns); LibreOffice's least column width MINLAY is 23 twips. */
const MAX_COLUMNS = 45
const MIN_WIDTH = 23
const perUnit = computed(() => (locale.value === 'he' ? 1440 / 2.54 : 1440))
const unit = computed(() => t(locale.value === 'he' ? 'fastDocView.columnsGroup.cm' : 'fastDocView.columnsGroup.inch'))
const shown = (twips: number) => Math.round((twips / perUnit.value) * 100) / 100
/** A typed length in twips; an empty or unreadable field (NaN, '') counts as 0. */
const twips = (value: number | string) => {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? Math.round(n * perUnit.value) : 0
}
/** A length for display: "—" when it is not a number. */
const shownText = (twipsValue: number) => (Number.isFinite(twipsValue) ? String(shown(twipsValue)) : '—')

const count = ref(props.current.count)
const separator = ref(props.current.hasSeparator)
const equal = ref(props.current.widths.length === 0)
const space = ref(shown(props.current.space))
/** Columns of their own widths, in the unit shown: width and space after (the last one's space unused). */
const columns = ref(props.current.widths.length > 0
  ? props.current.widths.map((width, i) => ({ width: shown(width), space: shown(props.current.spaces[i] ?? 0) }))
  : evenColumns(props.current.count, props.current.space))

function evenColumns(n: number, spaceTwips: number) {
  const width = Math.max(MIN_WIDTH, Math.floor((props.textWidth - spaceTwips * (n - 1)) / Math.max(1, n)))
  return Array.from({ length: n }, () => ({ width: shown(width), space: shown(spaceTwips) }))
}

// a new count: the columns laid out evenly again (Word's dialog does the same)
watch(count, (n) => {
  const clamped = Math.min(MAX_COLUMNS, Math.max(1, Math.round(n || 1)))
  if (clamped !== n) { count.value = clamped; return }
  columns.value = evenColumns(clamped, twips(space.value || 0))
})

/** The last column's width: what the others and the spaces leave of the text width. */
const lastWidth = computed(() => {
  const list = columns.value
  let used = 0
  for (let i = 0; i < list.length - 1; i++) used += twips(list[i]!.width) + twips(list[i]!.space)
  return props.textWidth - used
})

const result = computed<FastDocViewColumns>(() => {
  const n = Number.isFinite(count.value) ? count.value : 1
  if (n <= 1 || equal.value) return { count: n, space: Math.max(0, twips(space.value || 0)), hasSeparator: n > 1 && separator.value, widths: [], spaces: [] }
  const list = columns.value
  return {
    count: n, space: Math.max(0, twips(list[0]?.space ?? 0)), hasSeparator: separator.value,
    widths: list.map((column, i) => (i === list.length - 1 ? lastWidth.value : twips(column.width))),
    spaces: list.map((column, i) => (i === list.length - 1 ? 0 : twips(column.space))),
  }
})

const fits = computed(() => {
  const r = result.value
  if (r.count < 1 || r.count > MAX_COLUMNS) return false
  if (r.widths.length === 0) return r.count === 1 || (props.textWidth - r.space * (r.count - 1)) / r.count >= MIN_WIDTH
  if (!r.widths.every((width) => width >= MIN_WIDTH) || !r.spaces.every((s) => s >= 0)) return false
  // the widths and spaces fill the text width (FastDocView DocxSetColumns.ThrowIfInvalid refuses more, WidthTolerance aside)
  return r.widths.reduce((sum, width) => sum + width, 0) + r.spaces.reduce((sum, s) => sum + s, 0) <= props.textWidth + MAX_COLUMNS
})

function ok() {
  if (!fits.value) return
  emit('apply', result.value)
}
</script>

<template>
  <DialogShell width="360px" :aria-label="t('fastDocView.columnsGroup.dialogTitle')" @close="emit('close')">
    <template #title><p class="dlg-title">{{ t('fastDocView.columnsGroup.dialogTitle') }}</p></template>
    <div class="columns-dialog" @keydown.stop @keydown.enter.prevent="!$event.isComposing && ok()">
      <label class="columns-row">
        <span>{{ t('fastDocView.columnsGroup.count') }}</span>
        <input v-model.number="count" type="number" min="1" :max="MAX_COLUMNS" data-test="columns-count" />
      </label>
      <label class="columns-row check">
        <input v-model="separator" type="checkbox" :disabled="count < 2" data-test="columns-separator" />
        <span>{{ t('fastDocView.columnsGroup.separator') }}</span>
      </label>
      <!-- widths of their own only where the section has them already: the Pages view draws every column equally wide -->
      <label v-if="current.widths.length > 0" class="columns-row check">
        <input v-model="equal" type="checkbox" :disabled="count < 2" data-test="columns-equal" />
        <span>{{ t('fastDocView.columnsGroup.equal') }}</span>
      </label>
      <label v-if="equal || count < 2" class="columns-row">
        <span>{{ t('fastDocView.columnsGroup.spacing') }} ({{ unit }})</span>
        <input v-model.number="space" type="number" min="0" step="0.01" data-test="columns-spacing" />
      </label>
      <table v-else class="columns-table">
        <thead><tr><th>#</th><th>{{ t('fastDocView.columnsGroup.width') }} ({{ unit }})</th><th>{{ t('fastDocView.columnsGroup.spacing') }} ({{ unit }})</th></tr></thead>
        <tbody>
          <tr v-for="(column, i) in columns" :key="i">
            <td>{{ i + 1 }}</td>
            <td v-if="i < columns.length - 1"><input v-model.number="column.width" type="number" min="0" step="0.01" :data-test="`columns-width-${i}`" /></td>
            <td v-else class="computed">{{ shownText(lastWidth) }}</td>
            <td><input v-if="i < columns.length - 1" v-model.number="column.space" type="number" min="0" step="0.01" /></td>
          </tr>
        </tbody>
      </table>
      <p v-if="!fits" class="columns-error" role="alert">{{ t('fastDocView.columnsGroup.noFit') }}</p>
    </div>
    <template #actions>
      <div class="dlg-actions">
        <button class="dlg-btn" @click="emit('close')">{{ t('components.cancel') }}</button>
        <button class="dlg-btn primary" :disabled="!fits" data-test="columns-ok" @click="ok">{{ t('fastDocView.font.ok') }}</button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.columns-dialog { display: flex; flex-direction: column; gap: 8px; font-size: 13px; color: var(--text-primary); }
.columns-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.columns-row.check { justify-content: flex-start; }
.columns-row input[type='number'], .columns-table input { width: 80px; height: 26px; box-sizing: border-box; padding: 0 6px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-primary); color: var(--text-primary); }
.columns-table { width: 100%; border-collapse: collapse; }
.columns-table th, .columns-table td { padding: 2px 4px; text-align: start; font-weight: normal; }
.columns-table .computed { color: var(--text-secondary); }
.columns-error { margin: 0; font-size: 12px; color: var(--text-secondary); }
</style>
