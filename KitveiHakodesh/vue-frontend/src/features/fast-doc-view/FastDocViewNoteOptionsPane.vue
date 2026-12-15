<script setup lang="ts">
/**
 * The Notes tab of the merged dialog (FastDocViewTextDialog), Word's "Footnote and Endnote": Location (footnotes at the page's
 * bottom or below the text, endnotes at the section's or the document's end - the radio picks which kind the rest edits), Format
 * (number format, Start at, Numbering continuous / restart each section / each page), for the whole document. Opens with the
 * document's values (its last section's w:footnotePr / w:endnotePr); `changes` holds only the kinds changed, null while a
 * start number is not valid.
 */
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FastDocViewNoteChange } from './useFastDocViewParagraph'
import type { FastDocViewNoteKind, FastDocViewNoteKindProperties, FastDocViewNoteProperties, FastDocViewNotePosition, FastDocViewNoteRestart } from '@/webview-host/notebooksApi'

const props = defineProps<{ properties: FastDocViewNoteProperties }>()
const { t } = useI18n()

/** Word's footnote / endnote number formats (ST_NumberFormat), Hebrew among them. */
const FORMATS = ['decimal', 'lowerLetter', 'upperLetter', 'lowerRoman', 'upperRoman', 'chicago', 'hebrew1', 'hebrew2'] as const
const POSITIONS: Record<FastDocViewNoteKind, FastDocViewNotePosition[]> = { footnote: ['pageBottom', 'beneathText'], endnote: ['sectEnd', 'docEnd'] }
/** Endnotes have no page of their own: no "restart each page" (ST_RestartNumber, as Word's dialog). */
const RESTARTS: Record<FastDocViewNoteKind, FastDocViewNoteRestart[]> = { footnote: ['continuous', 'eachSect', 'eachPage'], endnote: ['continuous', 'eachSect'] }

const kind = ref<FastDocViewNoteKind>('footnote')
/** A value the dialog cannot offer for its kind (another writer's endnote restarting each page): Word's default shown instead. */
function offered(kind: FastDocViewNoteKind, value: FastDocViewNoteKindProperties): FastDocViewNoteKindProperties {
  return {
    ...value,
    position: POSITIONS[kind].includes(value.position) ? value.position : POSITIONS[kind][kind === 'footnote' ? 0 : 1]!,
    restart: RESTARTS[kind].includes(value.restart) ? value.restart : 'continuous',
  }
}
const forms = reactive<Record<FastDocViewNoteKind, FastDocViewNoteKindProperties>>({
  footnote: offered('footnote', props.properties.footnote),
  endnote: offered('endnote', props.properties.endnote),
})
const form = computed(() => forms[kind.value])
/** A format the document uses that this list lacks stays offered as it is. */
const formats = computed(() => FORMATS.includes(form.value.format as never) ? [...FORMATS] : [...FORMATS, form.value.format])
const startValid = (kind: FastDocViewNoteKind) => Number.isInteger(forms[kind].start) && forms[kind].start >= 1 && forms[kind].start <= 16383

const KINDS = ['footnote', 'endnote'] as const
const initial = JSON.parse(JSON.stringify(forms)) as typeof forms
const changes = computed<FastDocViewNoteChange[] | null>(() => KINDS.every(startValid)
  ? KINDS.filter((each) => JSON.stringify(forms[each]) !== JSON.stringify(initial[each])).map((each) => ({ kind: each, value: { ...forms[each] } }))
  : null)
/** Shows the kind whose start number is not valid (OK was pressed on it). */
function showInvalid() { kind.value = KINDS.find((each) => !startValid(each)) ?? kind.value }
defineExpose({ changes, showInvalid })
</script>

<template>
  <div class="note-dialog" data-test="note-dialog">
    <fieldset class="section">
      <legend>{{ t('fastDocView.footnotesGroup.location') }}</legend>
      <label v-for="option in KINDS" :key="option" class="row">
        <input v-model="kind" type="radio" name="note-kind" :value="option" :data-test="`note-dialog-kind-${option}`" />
        <span class="row-label">{{ t(`fastDocView.footnotesGroup.${option}s`) }}</span>
        <select v-model="forms[option].position" :disabled="kind !== option" :data-test="`note-dialog-position-${option}`">
          <option v-for="position in POSITIONS[option]" :key="position" :value="position">{{ t(`fastDocView.footnotesGroup.positions.${position}`) }}</option>
        </select>
      </label>
    </fieldset>
    <fieldset class="section">
      <legend>{{ t('fastDocView.footnotesGroup.format') }}</legend>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.footnotesGroup.numberFormat') }}</span>
        <select v-model="form.format" data-test="note-dialog-format">
          <option v-for="format in formats" :key="format" :value="format">{{ FORMATS.includes(format as never) ? t(`fastDocView.footnotesGroup.formats.${format}`) : format }}</option>
        </select>
      </label>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.footnotesGroup.startAt') }}</span>
        <input v-model.number="form.start" type="number" min="1" max="16383" :class="{ invalid: !startValid(kind) }" data-test="note-dialog-start" />
      </label>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.footnotesGroup.numbering') }}</span>
        <select v-model="form.restart" data-test="note-dialog-restart">
          <option v-for="restart in RESTARTS[kind]" :key="restart" :value="restart">{{ t(`fastDocView.footnotesGroup.restart.${restart}`) }}</option>
        </select>
      </label>
    </fieldset>
    <div class="apply-to">{{ t('fastDocView.footnotesGroup.applyTo') }}</div>
  </div>
</template>

<style scoped>
.note-dialog { display: flex; flex-direction: column; gap: 8px; font-size: 12px; }
.section { display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--border-color); border-radius: 4px; padding: 4px 8px 8px; }
.row { display: flex; align-items: center; gap: 6px; }
.row-label { flex: 0 0 100px; }
.row select, .row input[type='number'] {
  flex: 1;
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  color: var(--text-primary);
}
.row input.invalid { border-color: var(--danger-color, #c42b1c); }
.apply-to { opacity: 0.8; }
</style>
