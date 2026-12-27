<script setup lang="ts">
/**
 * Word's Columns dialog (Layout > Columns > More Columns, "Apply to: This section"): number of columns, line between, equal column
 * width, and each column's width and the space after it when they are not equal. Lengths in cm (Hebrew) or inches (English), kept in
 * twips. What is typed always fits, as in LibreOffice's Columns dialog (sw/source/ui/frmdlg/column.cxx): no more columns than have room beside the spacing
 * (`mostColumns`), no more spacing than leaves each column its least width (`mostSpace`), a width typed made up for by its neighbour (`typed`).
 */
import { computed, onMounted, ref, watch } from 'vue'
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
/** A field's length: the twips `kept` while the field shows them (a hundredth of a unit is up to 14 twips), or is empty or unreadable. */
const lengthOf = (value: number | string, kept: number) => (typeof value !== 'number' || !Number.isFinite(value) || value === shown(kept) ? kept : Math.round(value * perUnit.value))

/** What the count field holds, half typed or empty too; the columns follow the last number that can be a count. */
const typedCount = ref<number | ''>(props.current.count)
const count = ref(props.current.count)
const separator = ref(props.current.hasSeparator)
const equal = ref(props.current.widths.length === 0)
/** What the spacing field holds, and the spacing: what is typed, counted from the spacing the field had when it was last left (`keptSpace`), which an empty field gives back. */
const typedSpace = ref<number | ''>(shown(props.current.space))
const space = ref(props.current.space)
let keptSpace = props.current.space
/** Columns of their own widths, in the unit shown: width and space after (the last one's space unused). */
const columns = ref(props.current.widths.length > 0
  ? props.current.widths.map((width, i) => columnOf(width, props.current.spaces[i] ?? 0))
  : evenColumns(props.current.count, props.current.space))

function evenColumns(n: number, spaceTwips: number) {
  const width = Math.max(MIN_WIDTH, Math.floor((props.textWidth - spaceTwips * (n - 1)) / Math.max(1, n)))
  return Array.from({ length: n }, () => columnOf(width, spaceTwips))
}
/** A column's fields, and the twips they stand for as long as they are not typed in. */
function columnOf(width: number, spaceTwips: number) {
  return { width: shown(width), space: shown(spaceTwips), kept: { width, space: spaceTwips } }
}
/** The most spacing `n` columns leave room for (LibreOffice SwColumnPage::GapModify, nMaxGap). */
const mostSpace = (n: number) => (n < 2 ? Infinity : Math.max(0, Math.floor((props.textWidth - n * MIN_WIDTH) / (n - 1))))
/** The file's own spacing stays as it is, one that has no room too. */
const fitting = (twips: number) => (twips === props.current.space && count.value === props.current.count ? twips : Math.max(0, Math.min(mostSpace(count.value), twips)))
watch(typedSpace, (typed) => { space.value = fitting(lengthOf(typed, keptSpace)) }, { flush: 'sync' })
const setSpace = (twips: number) => { keptSpace = space.value = fitting(twips); typedSpace.value = shown(space.value) }
const showSpace = () => { setSpace(space.value) }
/** The gap shown first in columns of their own widths: the spacing of what is made of them. */
const takeFirstGap = () => { setSpace(spaceOf(columns.value[0]!)) }

/** The most columns there are, by the spacing between them (LibreOffice SwColumnPage::ResetColWidth, m_xCLNrEdt set_max). */
const mostColumns = computed(() => Math.max(1, Math.min(MAX_COLUMNS, Math.floor(props.textWidth / ((equal.value || count.value < 2 ? space.value : spaceOf(columns.value[0]!)) + MIN_WIDTH)))))
/** The file's own number is never too many (SwColumnPage::Reset). */
const countOf = (typed: number) => (Math.round(typed) === props.current.count ? props.current.count : Math.min(mostColumns.value, Math.max(1, Math.round(typed))))
watch(typedCount, (typed) => { if (typeof typed === 'number' && typed >= 1) count.value = countOf(typed) })
/** Left: the field shows the count the columns have (LibreOffice's spin field formats what was typed when the focus leaves it). */
const showCount = () => { typedCount.value = count.value }
// a new count: the columns laid out evenly again, as far apart as the first two shown (LibreOffice column.cxx SwColumnPage::ColModify)
// (one column shows the spacing field itself)
watch(count, (n, was) => { if (!equal.value && was > 1) takeFirstGap(); columns.value = evenColumns(n, space.value) })
/** Equal width on or off: every gap is the first one's now, and the columns are even, to be typed over when it is off (LibreOffice column.cxx SwColumnPage::AutoWidthHdl). */
watch(equal, (isEqual) => {
  if (isEqual) takeFirstGap()
  columns.value = evenColumns(count.value, space.value)
})

const countField = ref<HTMLInputElement | null>(null)
onMounted(() => { countField.value?.focus(); countField.value?.select() })

type ColumnFields = ReturnType<typeof columnOf>
const widthOf = (column: ColumnFields) => lengthOf(column.width, column.kept.width)
const spaceOf = (column: ColumnFields) => lengthOf(column.space, column.kept.space)

/** The widths and spaces when the field typed in took the focus: each number typed is counted from these, so half a number leaves nothing behind. */
let before: { widths: number[]; spaces: number[] } | null = null
const twipsOf = (list: ColumnFields[]) => ({ widths: list.map(widthOf), spaces: list.map(spaceOf) })
function beginTyping() {
  const widths = columns.value.map(widthOf), spaces = columns.value.map(spaceOf), last = widths.length - 1
  // what the file leaves of the text width, or has too much, is the last column's (LibreOffice sw/source/writerfilter/dmapper/PropertyMap.cxx
  // SectionPropertyMap::ApplyColumnProperties)
  widths[last] = props.textWidth - widths.slice(0, last).reduce((sum, width, i) => sum + width + spaces[i]!, 0)
  // (a file whose widths leave it nothing: laid out evenly)
  if (widths[last]! < MIN_WIDTH) { before = twipsOf(evenColumns(last + 1, Math.min(spaces[0]!, mostSpace(last + 1)))); return }
  before = { widths, spaces }
}
/**
 * A width or a space typed: the text width stays filled. LibreOffice sw/source/ui/frmdlg/column.cxx: a width is made up for by the next column, the last
 * one's by the first (SwColumnPage::Timeout), a space by the column after it, then by the one before it (GapModify); none gets below the least width,
 * the typed number gives way there.
 */
function typed(i: number, field: 'width' | 'space') {
  if (!before) beginTyping()
  const widths = [...before!.widths], spaces = [...before!.spaces], fields = columns.value[i]!
  const from = field === 'width' ? widths : spaces, wanted = Math.max(field === 'width' ? MIN_WIDTH : 0, lengthOf(fields[field], from[i]!))
  let more = wanted - from[i]!
  const givers = field === 'width' ? [i === widths.length - 1 ? 0 : i + 1] : [i + 1, i]
  for (const giver of givers) {
    const given = Math.min(more, Math.max(0, widths[giver]! - MIN_WIDTH))      // (less than 0: it gets what is freed)
    widths[giver]! -= given
    from[i]! += given
    more -= given
  }
  const shownNow = fields[field]
  columns.value = widths.map((width, k) => columnOf(width, spaces[k]!))
  // the field typed in shows what is typed, until it is left (settle)
  if (more === 0) columns.value[i]![field] = shownNow
}
/** The field is left: every field shows the length its column has. */
function settle() {
  if (before) columns.value = columns.value.map((column) => columnOf(widthOf(column), spaceOf(column)))
  before = null
}

const result = computed<FastDocViewColumns>(() => {
  const n = count.value, { current } = props
  const hasSeparator = separator.value === current.hasSeparator ? current.hasSeparator : n > 1 && separator.value
  if (n <= 1 || equal.value) return { count: n, space: space.value, hasSeparator, widths: [], spaces: [] }
  const list = columns.value
  // the widths the file has, none typed over: as they are, the last one too
  if (n === current.widths.length && list.every((column, i) => widthOf(column) === current.widths[i] && spaceOf(column) === (current.spaces[i] ?? 0))) return { ...current, hasSeparator }
  return {
    count: n, space: Math.max(0, spaceOf(list[0]!)), hasSeparator,
    widths: list.map(widthOf),
    spaces: list.map((column, i) => (i === list.length - 1 ? 0 : spaceOf(column))),
  }
})

function ok() {
  emit('apply', result.value)
}
</script>

<template>
  <DialogShell width="360px" :aria-label="t('fastDocView.columnsGroup.dialogTitle')" @close="emit('close')">
    <template #title><p class="dlg-title">{{ t('fastDocView.columnsGroup.dialogTitle') }}</p></template>
    <div class="columns-dialog" @keydown.stop @keydown.enter.prevent="!$event.isComposing && ok()">
      <label class="columns-row">
        <span>{{ t('fastDocView.columnsGroup.count') }}</span>
        <input ref="countField" v-model.number="typedCount" type="number" min="1" :max="Math.max(mostColumns, current.count)" data-test="columns-count" @change="showCount" @blur="showCount" />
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
        <input v-model.number="typedSpace" type="number" min="0" step="0.01" :disabled="count < 2" data-test="columns-spacing" @change="showSpace" @blur="showSpace" />
      </label>
      <table v-else class="columns-table">
        <thead><tr><th>#</th><th>{{ t('fastDocView.columnsGroup.width') }} ({{ unit }})</th><th>{{ t('fastDocView.columnsGroup.spacing') }} ({{ unit }})</th></tr></thead>
        <tbody>
          <tr v-for="(column, i) in columns" :key="i">
            <td>{{ i + 1 }}</td>
            <td><input v-model.number="column.width" type="number" min="0" step="0.01" :data-test="`columns-width-${i}`" @focus="beginTyping" @input="typed(i, 'width')" @blur="settle" /></td>
            <td><input v-if="i < columns.length - 1" v-model.number="column.space" type="number" min="0" step="0.01" :data-test="`columns-space-${i}`" @focus="beginTyping" @input="typed(i, 'space')" @blur="settle" /></td>
          </tr>
        </tbody>
      </table>
    </div>
    <template #actions>
      <div class="dlg-actions">
        <button class="dlg-btn" @click="emit('close')">{{ t('components.cancel') }}</button>
        <button class="dlg-btn primary" data-test="columns-ok" @click="ok">{{ t('fastDocView.font.ok') }}</button>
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
</style>
