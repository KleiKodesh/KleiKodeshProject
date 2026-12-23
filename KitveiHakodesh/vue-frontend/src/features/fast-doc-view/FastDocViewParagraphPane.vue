<script setup lang="ts">
/**
 * The Paragraph tab of the Font and Paragraph dialog (FastDocViewTextDialog), Word's Indents and Spacing: General (alignment,
 * direction), Indentation (before / after text, Special: first line / hanging, By), Spacing (before / after in points, line
 * spacing: Single, 1.5 lines, Double, At least, Exactly, Multiple, At). Opens on the paragraph's look; `changes` holds only what
 * was changed, null while a value is not valid. Indents in centimetres (Hebrew Word's unit), spacing in points.
 */
import { computed, reactive } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FastDocViewParagraphFormat, FastDocViewParagraphLooks } from '@/webview-host/notebooksApi'

const props = defineProps<{ looks: FastDocViewParagraphLooks }>()
const { t } = useI18n()

const TWIPS_PER_CM = 1440 / 2.54
type LineChoice = 'single' | 'oneHalf' | 'double' | 'atLeast' | 'exactly' | 'multiple'
type Special = 'none' | 'firstLine' | 'hanging'

const cm = (twips: number) => Math.round(twips / TWIPS_PER_CM * 100) / 100
const pt = (twips: number) => Math.round(twips / 20 * 10) / 10
function lineChoiceOf(look: FastDocViewParagraphLooks): LineChoice {
  if (look.lineRule === 'exact') return 'exactly'
  if (look.lineRule === 'atLeast') return 'atLeast'
  return look.line === 240 ? 'single' : look.line === 360 ? 'oneHalf' : look.line === 480 ? 'double' : 'multiple'
}
function lineAtOf(look: FastDocViewParagraphLooks): number {
  return look.lineRule === 'auto' ? Math.round(look.line / 240 * 100) / 100 : pt(look.line)
}

const initial = {
  alignment: props.looks.alignment,
  rightToLeft: props.looks.rightToLeft,
  start: cm(props.looks.indentStart),
  end: cm(props.looks.indentEnd),
  special: (props.looks.firstLine > 0 ? 'firstLine' : props.looks.firstLine < 0 ? 'hanging' : 'none') as Special,
  by: cm(Math.abs(props.looks.firstLine)),
  before: pt(props.looks.spaceBefore),
  after: pt(props.looks.spaceAfter),
  lineChoice: lineChoiceOf(props.looks),
  lineAt: lineAtOf(props.looks),
  outlineLevel: props.looks.outlineLevel,
  sameStyle: props.looks.switches.includes('contextualSpacing'),
}
const form = reactive({ ...initial })

/** Alignment as Word's dialog lists it: visual left / right from the chosen direction (w:jc is logical: left = start). */
const ALIGNMENTS = ['left', 'center', 'right', 'justify'] as const
const visualAlignment = computed({
  get: () => form.alignment === 'center' ? 'center' : form.alignment === 'both' ? 'justify'
    : (form.alignment === 'left') === !form.rightToLeft ? 'left' : 'right',
  set: (visual: typeof ALIGNMENTS[number]) => {
    form.alignment = visual === 'center' ? 'center' : visual === 'justify' ? 'both'
      : ((visual === 'left') !== form.rightToLeft ? 'left' : 'right')
  },
})
const atUnit = computed(() => form.lineChoice === 'multiple' ? '' : form.lineChoice === 'atLeast' || form.lineChoice === 'exactly' ? t('fastDocView.paragraphGroup.dialog.points') : '')
const atEnabled = computed(() => form.lineChoice === 'multiple' || form.lineChoice === 'atLeast' || form.lineChoice === 'exactly')
const isIndent = (v: number) => Number.isFinite(v) && Math.abs(v) <= 55
const isSpace = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1584
const invalid = computed(() => ({
  start: !isIndent(form.start), end: !isIndent(form.end), by: form.special !== 'none' && !isIndent(form.by),
  before: !isSpace(form.before), after: !isSpace(form.after), lineAt: atEnabled.value && !(isSpace(form.lineAt) && form.lineAt > 0),
}))
const valid = computed(() => !Object.values(invalid.value).includes(true))

const changes = computed<FastDocViewParagraphFormat | null>(() => {
  if (!valid.value) return null
  const format: FastDocViewParagraphFormat = {}
  if (form.alignment !== initial.alignment) format.alignment = form.alignment
  if (form.rightToLeft !== initial.rightToLeft) format.rightToLeft = form.rightToLeft
  if (form.outlineLevel !== initial.outlineLevel) format.outlineLevel = form.outlineLevel
  if (form.sameStyle !== initial.sameStyle) format.switches = `contextualSpacing${form.sameStyle ? '+' : '-'}`
  if (form.start !== initial.start) format.indentStart = Math.round(form.start * TWIPS_PER_CM)
  if (form.end !== initial.end) format.indentEnd = Math.round(form.end * TWIPS_PER_CM)
  if (form.special !== initial.special || form.by !== initial.by) {
    const by = Math.round(form.by * TWIPS_PER_CM)
    format.firstLine = form.special === 'none' ? 0 : form.special === 'firstLine' ? by : -by
  }
  if (form.before !== initial.before) format.spaceBefore = Math.round(form.before * 20)
  if (form.after !== initial.after) format.spaceAfter = Math.round(form.after * 20)
  if (form.lineChoice !== initial.lineChoice || form.lineAt !== initial.lineAt) {
    switch (form.lineChoice) {
      case 'single': format.line = 240; format.lineRule = 'auto'; break
      case 'oneHalf': format.line = 360; format.lineRule = 'auto'; break
      case 'double': format.line = 480; format.lineRule = 'auto'; break
      case 'multiple': format.line = Math.round(form.lineAt * 240); format.lineRule = 'auto'; break
      case 'atLeast': format.line = Math.round(form.lineAt * 20); format.lineRule = 'atLeast'; break
      case 'exactly': format.line = Math.round(form.lineAt * 20); format.lineRule = 'exact'; break
    }
  }
  return format
})
function pickLine(choice: LineChoice) {
  form.lineChoice = choice
  if (choice === 'multiple' && initial.lineChoice !== 'multiple') form.lineAt = 3
  if ((choice === 'atLeast' || choice === 'exactly') && initial.lineChoice !== choice) form.lineAt = 12
}
defineExpose({ changes })
</script>

<template>
  <div class="paragraph-dialog" data-test="paragraph-dialog">
    <fieldset class="section">
      <legend>{{ t('fastDocView.paragraphGroup.dialog.general') }}</legend>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.dialog.alignment') }}</span>
        <select v-model="visualAlignment" data-test="paragraph-dialog-alignment">
          <option v-for="a in ALIGNMENTS" :key="a" :value="a">{{ t(`fastDocView.paragraphGroup.align.${a}`) }}</option>
        </select>
      </label>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.dialog.outlineLevel') }}</span>
        <!-- a heading style's level is the style's own (Word) -->
        <select v-model.number="form.outlineLevel" :disabled="looks.isHeadingStyle" data-test="paragraph-dialog-outline">
          <option :value="9">{{ t('fastDocView.paragraphGroup.dialog.bodyText') }}</option>
          <option v-for="level in 9" :key="level" :value="level - 1">{{ t('fastDocView.paragraphGroup.dialog.level', { level }) }}</option>
        </select>
      </label>
      <div class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.dialog.direction') }}</span>
        <label class="radio"><input v-model="form.rightToLeft" type="radio" :value="true" data-test="paragraph-dialog-rtl" />{{ t('fastDocView.paragraphGroup.rtl') }}</label>
        <label class="radio"><input v-model="form.rightToLeft" type="radio" :value="false" data-test="paragraph-dialog-ltr" />{{ t('fastDocView.paragraphGroup.ltr') }}</label>
      </div>
    </fieldset>
    <fieldset class="section">
      <legend>{{ t('fastDocView.paragraphGroup.dialog.indentation') }}</legend>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.dialog.beforeText') }}</span>
        <input v-model.number="form.start" :class="{ invalid: invalid.start }" type="number" step="0.1" data-test="paragraph-dialog-start" /><span class="unit">{{ t('fastDocView.paragraphGroup.dialog.cm') }}</span>
      </label>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.dialog.afterText') }}</span>
        <input v-model.number="form.end" :class="{ invalid: invalid.end }" type="number" step="0.1" data-test="paragraph-dialog-end" /><span class="unit">{{ t('fastDocView.paragraphGroup.dialog.cm') }}</span>
      </label>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.dialog.special') }}</span>
        <select v-model="form.special" data-test="paragraph-dialog-special">
          <option v-for="s in (['none', 'firstLine', 'hanging'] as const)" :key="s" :value="s">{{ t(`fastDocView.paragraphGroup.dialog.specials.${s}`) }}</option>
        </select>
      </label>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.dialog.by') }}</span>
        <input v-model.number="form.by" :class="{ invalid: invalid.by }" type="number" step="0.1" min="0" :disabled="form.special === 'none'" data-test="paragraph-dialog-by" /><span class="unit">{{ t('fastDocView.paragraphGroup.dialog.cm') }}</span>
      </label>
    </fieldset>
    <fieldset class="section">
      <legend>{{ t('fastDocView.paragraphGroup.dialog.spacing') }}</legend>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.dialog.before') }}</span>
        <input v-model.number="form.before" :class="{ invalid: invalid.before }" type="number" step="6" min="0" data-test="paragraph-dialog-before" /><span class="unit">{{ t('fastDocView.paragraphGroup.dialog.points') }}</span>
      </label>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.dialog.after') }}</span>
        <input v-model.number="form.after" :class="{ invalid: invalid.after }" type="number" step="6" min="0" data-test="paragraph-dialog-after" /><span class="unit">{{ t('fastDocView.paragraphGroup.dialog.points') }}</span>
      </label>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.dialog.lineSpacing') }}</span>
        <select :value="form.lineChoice" data-test="paragraph-dialog-line" @change="pickLine(($event.target as HTMLSelectElement).value as LineChoice)">
          <option v-for="c in (['single', 'oneHalf', 'double', 'atLeast', 'exactly', 'multiple'] as const)" :key="c" :value="c">{{ t(`fastDocView.paragraphGroup.dialog.lines.${c}`) }}</option>
        </select>
      </label>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.dialog.at') }}</span>
        <input v-model.number="form.lineAt" :class="{ invalid: invalid.lineAt }" type="number" step="0.25" min="0" :disabled="!atEnabled" data-test="paragraph-dialog-at" /><span class="unit">{{ atUnit }}</span>
      </label>
      <label class="radio"><input v-model="form.sameStyle" type="checkbox" data-test="paragraph-dialog-same-style" />{{ t('fastDocView.paragraphGroup.dialog.sameStyle') }}</label>
    </fieldset>
  </div>
</template>

<style scoped>
.paragraph-dialog { display: flex; flex-direction: column; gap: 8px; font-size: 12px; }
.section { display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--border-color); border-radius: 4px; padding: 4px 8px 8px; }
.row { display: flex; align-items: center; gap: 6px; }
.row-label { flex: 0 0 110px; }
.radio { display: flex; align-items: center; gap: 4px; margin-inline-end: 10px; }
.unit { flex: 0 0 24px; opacity: 0.8; }
.row input.invalid { border-color: var(--danger-color, #c42b1c) !important; }
.row select, .row input[type='number'] {
  flex: 1;
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  color: var(--text-primary);
}
</style>
