<script setup lang="ts">
/**
 * The Borders tab of the text dialog (FastDocViewTextDialog), Word's Borders and Shading for paragraphs (the fill is the ribbon's Shading): a line is
 * picked (style, width, colour) and put on a side by its button, taken off by the same button when the side has that line; None and Box; each side's
 * distance from the text (LibreOffice: cui/source/tabpages/border.cxx FillItemSet). Offers the lines the page draws; another the paragraph has stays on
 * its side and is not offered for the others (Word's art lines are for pages).
 * `changes`: the sides changed, as the edit names them - of a side whose line stays, its distance alone; undefined when none, null while a distance is
 * not valid.
 */
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FastDocViewParagraphLooks } from '@/webview-host/notebooksApi'
import FastDocViewSwatchGrid from './FastDocViewSwatchGrid.vue'
import { colorChoices } from './fastDocViewFontChoices'
import IconWord from './ribbon/IconWord.vue'

const props = defineProps<{ looks: FastDocViewParagraphLooks }>()
const { t } = useI18n()

const SIDES = ['top', 'bottom', 'left', 'right', 'between'] as const
type Side = typeof SIDES[number]
interface Line { style: string; size: number; color: string }
const STYLES = ['single', 'dotted', 'dashSmallGap', 'dashed', 'double']
/** Word's widths, eighths of a point. */
const SIZES = [2, 4, 6, 8, 12, 18, 24, 36, 48]
const ICONS = { top: 'borderTop', bottom: 'borderBottom', left: 'borderLeft', right: 'borderRight', between: 'borderInside' } as const

const lines = reactive<Partial<Record<Side, Line>>>({})
/** Word's distances for a new line: 1 pt above and below, 4 pt beside the text. */
const spaces = reactive<Record<Side, number>>({ top: 1, bottom: 1, left: 4, right: 4, between: 1 })
for (const text of props.looks.borderLines) {
  const [side, style, size, space, color] = text.split(':') as [Side, string, string, string, string]
  lines[side] = { style, size: Number(size), color }
  spaces[side] = Number(space)
}
const initial = new Map(props.looks.borderLines.map((text) => [text.slice(0, text.indexOf(':')), text.slice(text.indexOf(':') + 1)]))
const first = SIDES.map((side) => lines[side]).find((line) => line && STYLES.includes(line.style) && line.size >= 2 && line.size <= 96)
const picked = reactive<Line>({ style: first?.style ?? 'single', size: first?.size ?? 4, color: first?.color ?? 'auto' })
const sizes = SIZES.includes(picked.size) ? SIZES : [...SIZES, picked.size].sort((a, b) => a - b)
const choices = colorChoices(t)
const colorsShown = ref(false)

const isPicked = (line?: Line) => !!line && line.style === picked.style && line.size === picked.size && line.color.toLowerCase() === picked.color.toLowerCase()
function toggle(side: Side) {
  if (isPicked(lines[side])) delete lines[side]
  else lines[side] = { ...picked }
}
function none() { for (const side of SIDES) delete lines[side] }
function box() { for (const side of ['top', 'bottom', 'left', 'right'] as const) lines[side] = { ...picked } }
function pickColor(value: string) {
  picked.color = value
  colorsShown.value = false
}

const isSpace = (value: number) => Number.isInteger(value) && value >= 0 && value <= 31
const changes = computed<string | null | undefined>(() => {
  if (SIDES.some((side) => lines[side] && !isSpace(spaces[side]))) return null
  const changed = SIDES.flatMap((side) => {
    const line = lines[side]
    const held = initial.get(side)?.split(':')
    if (!line) return held ? [`${side}-`] : []
    if (!held || held[0] !== line.style || Number(held[1]) !== line.size || held[3] !== line.color) return [`${side}+:${line.style}:${line.size}:${spaces[side]}:${line.color}`]
    return Number(held[2]) === spaces[side] ? [] : [`${side}+:::${spaces[side]}:`]
  })
  return changed.length ? changed.join(',') : undefined
})
defineExpose({ changes })
const cssColor = (color: string) => color === 'auto' ? 'currentColor' : `#${color}`
const cssStyle = (style: string) => style.startsWith('dash') ? 'dashed' : style === 'dotted' || style === 'double' ? style : 'solid'
const css = (line?: Line) => line ? `${Math.max(1, line.size / 6)}px ${cssStyle(line.style)} ${cssColor(line.color)}` : 'none'
const preview = computed(() => ({ borderTop: css(lines.top), borderBottom: css(lines.bottom), borderLeft: css(lines.left), borderRight: css(lines.right) }))
</script>

<template>
  <div class="borders-dialog" data-test="borders-dialog">
    <fieldset class="section">
      <legend>{{ t('fastDocView.paragraphGroup.borderLines.line') }}</legend>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.borderLines.style') }}</span>
        <select v-model="picked.style" data-test="borders-style">
          <option v-for="style in STYLES" :key="style" :value="style">{{ t(`fastDocView.paragraphGroup.borderLines.styles.${style}`) }}</option>
        </select>
      </label>
      <label class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.borderLines.width') }}</span>
        <select v-model.number="picked.size" data-test="borders-width">
          <option v-for="size in sizes" :key="size" :value="size">{{ size / 8 }} {{ t('fastDocView.paragraphGroup.dialog.points') }}</option>
        </select>
      </label>
      <div class="row">
        <span class="row-label">{{ t('fastDocView.paragraphGroup.borderLines.color') }}</span>
        <button type="button" class="side color" :aria-expanded="colorsShown" :aria-label="t('fastDocView.paragraphGroup.borderLines.color')" data-test="borders-color" @click="colorsShown = !colorsShown" @keydown.enter.stop><span :style="{ background: cssColor(picked.color) }" /></button>
      </div>
      <FastDocViewSwatchGrid v-if="colorsShown" @keydown.enter.stop :choices="choices" :current="picked.color" :on-pick="pickColor" />
    </fieldset>
    <fieldset class="section">
      <legend>{{ t('fastDocView.paragraphGroup.borderLines.sides') }}</legend>
      <div class="row">
        <button type="button" class="side" :title="t('fastDocView.paragraphGroup.borders.none')" data-test="borders-none" @click="none" @keydown.enter.stop><IconWord name="borderNone" /></button>
        <button type="button" class="side" :title="t('fastDocView.paragraphGroup.borders.outside')" data-test="borders-box" @click="box" @keydown.enter.stop><IconWord name="borderOutside" /></button>
        <span class="gap" />
        <button
          v-for="side in SIDES" :key="side" type="button" class="side" :class="{ selected: lines[side] }" :aria-pressed="!!lines[side]" :data-test="`borders-${side}`"
          :title="t(`fastDocView.paragraphGroup.borders.${side === 'between' ? 'inside' : side}`)" @click="toggle(side)" @keydown.enter.stop
        ><IconWord :name="ICONS[side]" /></button>
      </div>
      <div class="preview" :style="preview" aria-hidden="true"><i /><i /><hr :style="{ borderTop: css(lines.between) }" /><i /><i /></div>
    </fieldset>
    <fieldset class="section">
      <legend>{{ t('fastDocView.paragraphGroup.borderLines.distance') }}</legend>
      <div class="distances">
        <label v-for="side in (['top', 'bottom', 'left', 'right'] as const)" :key="side" class="row">
          <span>{{ t(`fastDocView.paragraphGroup.borderLines.from.${side}`) }}</span>
          <input v-model.number="spaces[side]" :class="{ invalid: lines[side] && !isSpace(spaces[side]) }" type="number" min="0" max="31" :disabled="!lines[side]" :data-test="`borders-space-${side}`" /><span class="unit">{{ t('fastDocView.paragraphGroup.dialog.points') }}</span>
        </label>
      </div>
    </fieldset>
  </div>
</template>

<style scoped>
.borders-dialog { display: flex; flex-direction: column; gap: 8px; font-size: 12px; }
.section { display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--border-color); border-radius: 4px; padding: 4px 8px 8px; }
.row { display: flex; align-items: center; gap: 6px; }
.row-label { flex: 0 0 110px; }
.unit { flex: 0 0 24px; opacity: 0.8; }
.row input.invalid { border-color: var(--danger-color, #c42b1c) !important; }
.row select, .row input[type='number'] {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  color: var(--text-primary);
}
.row select:disabled, .row input:disabled { opacity: 0.5; }
.side { display: flex; align-items: center; justify-content: center; width: 28px; height: 26px; border: 1px solid var(--border-color); border-radius: 4px; background: var(--bg-primary); color: var(--text-primary); }
.side.selected { background: color-mix(in srgb, var(--accent-color) 20%, transparent); }
.color span { width: 16px; height: 12px; border-radius: 2px; }
.gap { flex: 1; }
.preview { display: flex; flex-direction: column; gap: 5px; padding: 8px; margin: 4px 40px; }
.preview i { height: 3px; background: currentColor; opacity: 0.25; }
.preview hr { width: 100%; margin: 0; border: 0; }
.distances { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 12px; }
.distances .row > span:first-child { flex: 0 0 56px; }
</style>
