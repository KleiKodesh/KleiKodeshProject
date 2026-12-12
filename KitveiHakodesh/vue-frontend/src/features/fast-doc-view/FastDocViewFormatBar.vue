<script setup lang="ts">
/**
 * Editing mode's formatting bar, under the FastDocView toolbar (shown / hidden by the toolbar's toggle): bold, italic,
 * underline, paragraph style, text colour, highlight and font size over the selection, as one service edit each
 * (useFastDocViewEditor's applyRunFormat / applyParagraphStyle). Its controls keep the focus in the text
 * (mousedown.prevent, as ContextMenu's rows), and the editor puts the focus and the selection back after each edit.
 */
import { h, type FunctionalComponent } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  IconTextBold20Regular,
  IconTextItalic20Regular,
  IconTextUnderline20Regular,
  IconTextParagraph20Regular,
  IconTextHeader120Regular,
  IconTextHeader220Regular,
  IconTextHeader320Regular,
  IconTextColor20Regular,
  IconHighlight20Regular,
  IconTextFontSize20Regular,
  IconTextT20Regular,
} from '@iconify-prerendered/vue-fluent'
import PdfIconDropdown, { type IconDropdownOption } from '@/features/pdf-reader/PdfIconDropdown.vue'
import type { FastDocViewHighlight, FastDocViewParagraphStyleId, FastDocViewRunFormat } from '@/webview-host/notebooksApi'
import type { useFastDocViewEditor } from './useFastDocViewEditor'

const props = defineProps<{
  editor: Pick<ReturnType<typeof useFastDocViewEditor>, 'captureFormatTarget' | 'selectionLooks' | 'applyRunFormat' | 'applyParagraphStyle'>
}>()
const { t } = useI18n()

/**
 * What the bar acts on: the selection as it is when a control acts. Nothing is held between a press and the pick: the
 * bar's buttons and menus never take the focus or the selection (mousedown.prevent), so a dismissed menu leaves nothing
 * stale, and a key on a focused control takes the selection fresh (the caret's last place when there is none).
 */
const currentTarget = () => props.editor.captureFormatTarget()

function toggle(field: 'bold' | 'italic' | 'underline') {
  const looks = props.editor.selectionLooks()
  props.editor.applyRunFormat(currentTarget(), { [field]: !looks[field] })
}
function format(value: FastDocViewRunFormat) {
  props.editor.applyRunFormat(currentTarget(), value)
}

/** A round swatch of `color` as a menu icon (no colour: an empty ring). */
function swatch(color: string | null): FunctionalComponent {
  return () => h('svg', { viewBox: '0 0 20 20', width: 16, height: 16 }, [
    h('circle', { cx: 10, cy: 10, r: 7, fill: color ?? 'none', stroke: 'currentColor', 'stroke-width': 1, 'stroke-opacity': 0.5 }),
  ])
}

type StyleChoice = FastDocViewParagraphStyleId
const styleOptions: IconDropdownOption<StyleChoice>[] = [
  { value: 'Normal', label: t('fastDocView.formatBar.normal'), icon: IconTextParagraph20Regular },
  { value: 'Heading1', label: t('fastDocView.formatBar.heading', { level: 1 }), icon: IconTextHeader120Regular },
  { value: 'Heading2', label: t('fastDocView.formatBar.heading', { level: 2 }), icon: IconTextHeader220Regular },
  { value: 'Heading3', label: t('fastDocView.formatBar.heading', { level: 3 }), icon: IconTextHeader320Regular },
]

const TEXT_COLORS = [
  ['auto', null], ['C00000', '#C00000'], ['FF0000', '#FF0000'], ['FFC000', '#FFC000'], ['00B050', '#00B050'],
  ['0070C0', '#0070C0'], ['002060', '#002060'], ['7030A0', '#7030A0'], ['808080', '#808080'],
] as const
const colorOptions: IconDropdownOption<string>[] = TEXT_COLORS.map(([value, css]) => ({
  value,
  label: value === 'auto' ? t('fastDocView.formatBar.automatic') : `#${value}`,
  icon: swatch(css),
}))

const HIGHLIGHTS: [FastDocViewHighlight, string | null][] = [
  ['none', null], ['yellow', '#FFFF00'], ['green', '#00FF00'], ['cyan', '#00FFFF'], ['magenta', '#FF00FF'],
  ['blue', '#0000FF'], ['red', '#FF0000'], ['lightGray', '#C0C0C0'], ['darkYellow', '#808000'],
]
const highlightOptions: IconDropdownOption<FastDocViewHighlight>[] = HIGHLIGHTS.map(([value, css]) => ({
  value,
  label: value === 'none' ? t('fastDocView.formatBar.noHighlight') : t(`fastDocView.formatBar.highlights.${value}`),
  icon: swatch(css),
}))

/** Point sizes offered (sent as half-points); 0 = the style's own size. */
const FONT_SIZES = [0, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36]
const sizeOptions: IconDropdownOption<number>[] = FONT_SIZES.map((points) => ({
  value: points,
  label: points === 0 ? t('fastDocView.formatBar.defaultSize') : String(points),
  icon: points === 0 ? IconTextFontSize20Regular : IconTextT20Regular,
}))
</script>

<template>
  <div class="fast-doc-view-format-bar" dir="rtl" role="toolbar" :aria-label="$t('fastDocView.formatBar.title')">
    <button :title="$t('fastDocView.formatBar.bold')" @mousedown.prevent @click="toggle('bold')"><IconTextBold20Regular /></button>
    <button :title="$t('fastDocView.formatBar.italic')" @mousedown.prevent @click="toggle('italic')"><IconTextItalic20Regular /></button>
    <button :title="$t('fastDocView.formatBar.underline')" @mousedown.prevent @click="toggle('underline')"><IconTextUnderline20Regular /></button>
    <span class="separator" role="separator" />
    <PdfIconDropdown
      :menu-title="$t('fastDocView.formatBar.paragraphStyle')"
      :options="styleOptions"
      :value="null"
      :button-icon="IconTextParagraph20Regular"
      @select="editor.applyParagraphStyle(currentTarget(), $event === 'Normal' ? null : $event)"
    />
    <span class="separator" role="separator" />
    <PdfIconDropdown
      :menu-title="$t('fastDocView.formatBar.textColor')"
      :options="colorOptions"
      :value="null"
      :button-icon="IconTextColor20Regular"
      @select="format({ color: $event })"
    />
    <PdfIconDropdown
      :menu-title="$t('fastDocView.formatBar.highlight')"
      :options="highlightOptions"
      :value="null"
      :button-icon="IconHighlight20Regular"
      @select="format({ highlight: $event })"
    />
    <PdfIconDropdown
      :menu-title="$t('fastDocView.formatBar.fontSize')"
      :options="sizeOptions"
      :value="null"
      :button-icon="IconTextFontSize20Regular"
      @select="format({ fontSizeHalfPoints: $event * 2 })"
    />
  </div>
</template>

<style scoped>
.fast-doc-view-format-bar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px 8px;
  background: var(--bg-toolbar);
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}
button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--toolbar-button-size);
  height: var(--toolbar-button-size);
  padding: 6px;
  border-radius: 4px;
  flex-shrink: 0;
}
button svg {
  width: 16px;
  height: 16px;
}
.separator {
  width: 1px;
  height: 16px;
  margin-inline: 4px;
  background: var(--border-color);
}
</style>
