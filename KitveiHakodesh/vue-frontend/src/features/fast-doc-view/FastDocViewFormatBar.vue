<script setup lang="ts">
/**
 * Editing mode's formatting bar, under the FastDocView toolbar (shown / hidden by the toolbar's toggle), Word-style:
 * Home > Clipboard (paste with its options, cut, copy, Format Painter - useFastDocViewClipboard) | paragraph style | font size | bold, italic, underline | text colour, highlight | clear all formatting. The state (what the selection looks
 * like, the last colours) and the actions are useFastDocViewFormatting's, shared with the editing keys. Buttons and
 * menus keep the focus in the text (mousedown.prevent on the bar, as ContextMenu's rows); only the size box takes it,
 * so the selection is taken when it is pressed.
 */
import { computed, markRaw, ref, watch, type Component } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useI18n } from 'vue-i18n'
import {
  IconTextBold20Regular,
  IconTextItalic20Regular,
  IconTextUnderline20Regular,
  IconTextColor20Regular,
  IconHighlight20Regular,
  IconChevronDown12Regular,
  IconTextClearFormatting20Regular,
  IconClipboardPaste20Regular,
  IconCut20Regular,
  IconCopy20Regular,
  IconPaintBrush20Regular,
  IconClipboardTextLtr20Regular,
  IconTextEffects20Regular,
  IconTextT20Regular,
} from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import FastDocViewSwatchGrid, { type SwatchChoice } from './FastDocViewSwatchGrid.vue'
import FastDocViewStyleList, { type StyleChoice } from './FastDocViewStyleList.vue'
import type { FastDocViewHighlight, FastDocViewParagraphStyleId } from '@/webview-host/notebooksApi'
import type { FastDocViewFormatting, FormatShortcutId } from './useFastDocViewFormatting'
import type { FastDocViewClipboard } from './useFastDocViewClipboard'
import type { FastDocViewPasteOption } from './fastDocViewPasteHtml'
import { logged } from '@/utils/errorLog'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'

const props = defineProps<{ formatting: FastDocViewFormatting; clipboard?: FastDocViewClipboard | null }>()
const { t } = useI18n()
const shortcuts = useShortcutsStore()
const f = props.formatting
const hostWindow = useHostWindow()

// ── Paragraph style ──
const STYLE_KEYS: Record<FastDocViewParagraphStyleId, FormatShortcutId> = {
  Normal: 'doc.format.normal', Heading1: 'doc.format.heading1', Heading2: 'doc.format.heading2', Heading3: 'doc.format.heading3',
}
const styleLabel = (style: FastDocViewParagraphStyleId) =>
  style === 'Normal' ? t('fastDocView.formatBar.normal') : t('fastDocView.formatBar.heading', { level: Number(style.slice(-1)) })
const styleChoices = computed<StyleChoice[]>(() => (['Normal', 'Heading1', 'Heading2', 'Heading3'] as const).map((value) => ({
  value, label: styleLabel(value), keys: shortcuts.textFor(STYLE_KEYS[value]),
})))

// ── Colours ──
/** Word's standard colours (its palette's bottom row) plus greys. */
const TEXT_COLORS: [string, string][] = [
  ['C00000', 'darkRed'], ['FF0000', 'red'], ['FFC000', 'orange'], ['FFFF00', 'yellow'], ['92D050', 'lightGreen'], ['00B050', 'green'],
  ['00B0F0', 'lightBlue'], ['0070C0', 'blue'], ['002060', 'darkBlue'], ['7030A0', 'purple'], ['808080', 'gray'], ['000000', 'black'],
]
const colorChoices = computed<SwatchChoice[]>(() => [
  { value: 'auto', css: null, label: t('fastDocView.formatBar.automatic') },
  ...TEXT_COLORS.map(([value, name]) => ({ value, css: `#${value}`, label: t(`fastDocView.formatBar.colors.${name}`) })),
])
const HIGHLIGHT_CSS: Partial<Record<FastDocViewHighlight, string>> = {
  yellow: '#FFFF00', green: '#00FF00', cyan: '#00FFFF', magenta: '#FF00FF', blue: '#0000FF', red: '#FF0000',
  darkYellow: '#808000', lightGray: '#C0C0C0',
}
const highlightChoices = computed<SwatchChoice[]>(() => [
  { value: 'none', css: null, label: t('fastDocView.formatBar.noHighlight') },
  ...Object.entries(HIGHLIGHT_CSS).map(([value, css]) => ({ value, css, label: t(`fastDocView.formatBar.highlights.${value}`) })),
])
/** The selected text's colour / highlight as palette values (no ring when it is none of them). */
const currentColor = computed(() => {
  const hex = f.runLooks.value.color
  return hex && TEXT_COLORS.some(([value]) => value === hex) ? hex : null
})
const currentHighlight = computed(() => {
  const hex = f.runLooks.value.highlight
  if (!hex) return 'none'
  return Object.entries(HIGHLIGHT_CSS).find(([, css]) => css.slice(1).toUpperCase() === hex)?.[0] ?? null
})
const lastHighlightCss = computed(() => HIGHLIGHT_CSS[f.lastHighlight.value] ?? '#FFFF00')

// ── Font size ──
const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48]
const sizeText = ref('')
const sizeInput = ref<HTMLInputElement | null>(null)
// the size at the selection, unless the user is typing one
watch(() => f.runLooks.value.sizePt, (points) => {
  if (hostWindow.document.activeElement !== sizeInput.value) sizeText.value = points == null ? '' : String(points)
}, { immediate: true })
let sizeTarget: ReturnType<FastDocViewFormatting['captureTarget']> = null
function onSizeBoxPress() {
  // the selection as it is before the box takes the focus
  sizeTarget = f.captureTarget()
}
function applySizeBox() {
  const points = Number(sizeText.value.trim())
  if (!Number.isFinite(points) || points < 1 || points > 1638) return
  sizeText.value = String(Math.round(points * 2) / 2)
  f.applyFontSize(points, sizeTarget ?? f.captureTarget())
}

// ── Menus: one ContextMenu, filled by the control that opened it ──
const menuRef = ref<InstanceType<typeof ContextMenu> | null>(null)
const menuItems = ref<ContextMenuItem[]>([])
/** The control the open menu hangs from; a press on it closes the menu (the menu's outside press hides it first). */
let openAnchor: HTMLElement | null = null
let closedByPressOn: HTMLElement | null = null
const anchorOf = (element: HTMLElement) => (element.closest('.format-control') ?? element) as HTMLElement
// the menu's outside listener hides it on the click after this press, so here it is still open
useEventListener(hostWindow, 'pointerdown', (event: PointerEvent) => {
  const target = event.target as HTMLElement | null
  closedByPressOn = openAnchor && menuRef.value?.isOpen() && target && openAnchor.contains(target) ? openAnchor : null
}, { capture: true })
function openMenu(event: MouseEvent, items: ContextMenuItem[]) {
  // anchored to the whole control (a split button's both halves)
  const anchor = anchorOf(event.currentTarget as HTMLElement)
  if (closedByPressOn === anchor) {
    closedByPressOn = null
    menuRef.value?.hide()
    return
  }
  openAnchor = anchor
  const rect = anchor.getBoundingClientRect()
  menuItems.value = items
  void menuRef.value?.showAtPosition(rect.left, rect.bottom + 3, rect.right)
}
const component = (comp: object, props: Record<string, unknown>): ContextMenuItem => ({ type: 'component', component: markRaw(comp), props })
function openStyles(event: MouseEvent) {
  openMenu(event, [component(FastDocViewStyleList, { choices: styleChoices.value, current: f.paragraphStyle.value, onPick: f.applyStyle })])
}
function openColors(event: MouseEvent) {
  openMenu(event, [component(FastDocViewSwatchGrid, { choices: colorChoices.value, current: currentColor.value, onPick: f.applyColor })])
}
function openHighlights(event: MouseEvent) {
  openMenu(event, [component(FastDocViewSwatchGrid, {
    choices: highlightChoices.value, current: currentHighlight.value, onPick: (value: string) => f.applyHighlight(value as FastDocViewHighlight),
  })])
}
function openSizes(event: MouseEvent) {
  openMenu(event, FONT_SIZES.map((points): ContextMenuItem => ({
    type: 'checkbox', label: String(points), checked: sizeText.value === String(points),
    onChange: () => { sizeText.value = String(points); f.applyFontSize(points, sizeTarget ?? f.captureTarget()); sizeTarget = null; menuRef.value?.hide() },
  })))
}

// ── Clipboard: paste (its arrow: the three options, as Word's Paste menu), cut, copy, Format Painter ──
function pasteAs(option?: FastDocViewPasteOption) {
  menuRef.value?.hide()
  void props.clipboard?.pasteFromClipboard(option).catch(logged('FastDocViewFormatBar: paste'))
}
function openPasteMenu(event: MouseEvent) {
  const options: [FastDocViewPasteOption, Component][] = [['keepSource', IconClipboardTextLtr20Regular], ['merge', IconTextEffects20Regular], ['textOnly', IconTextT20Regular]]
  openMenu(event, options.map(([option, icon]): ContextMenuItem => ({ label: t(`fastDocView.clipboard.${option}`), icon: markRaw(icon), action: () => pasteAs(option) })))
}
/** One click paints once, a double click keeps painting (the double click's first click already turned it on once). */
let painterClick: number | undefined
function onPainterClick() {
  if (painterClick !== undefined) return
  painterClick = hostWindow.setTimeout(() => { painterClick = undefined; props.clipboard?.togglePainter(false) }, 250)
}
function onPainterDoubleClick() {
  if (painterClick !== undefined) { hostWindow.clearTimeout(painterClick); painterClick = undefined }
  props.clipboard?.togglePainter(true)
}

/** Bar presses never take the focus from the text, except in the size box. */
function keepFocusInText(event: MouseEvent) {
  if (!(event.target as HTMLElement).closest('input')) event.preventDefault()
}

</script>

<template>
  <div class="fast-doc-view-format-bar" dir="rtl" role="toolbar" :aria-label="$t('fastDocView.formatBar.title')" @mousedown="keepFocusInText">
    <!-- Home > Clipboard: paste (split: the options), cut, copy, Format Painter -->
    <template v-if="clipboard">
      <div class="format-group" role="group" :aria-label="$t('fastDocView.clipboard.title')">
        <div class="format-control split-button">
          <button class="split-main paste-main" data-test="ribbon-paste" :title="clipboard.withKeys($t('fastDocView.clipboard.paste'), 'doc.paste')" @click="pasteAs()">
            <IconClipboardPaste20Regular />
          </button>
          <button class="split-arrow" data-test="ribbon-paste-menu" :title="$t('fastDocView.clipboard.pasteMenu')" aria-haspopup="menu" @click="openPasteMenu"><IconChevronDown12Regular /></button>
        </div>
        <button class="format-button" data-test="ribbon-cut" :title="clipboard.withKeys($t('fastDocView.clipboard.cut'), 'doc.cut')" @click="clipboard.cut()"><IconCut20Regular /></button>
        <button class="format-button" data-test="ribbon-copy" :title="clipboard.withKeys($t('fastDocView.clipboard.copy'), 'doc.copy')" @click="clipboard.copy()"><IconCopy20Regular /></button>
        <button
          class="format-button" data-test="ribbon-format-painter" :class="{ active: !!clipboard.painter.value }" :aria-pressed="!!clipboard.painter.value"
          :title="clipboard.withKeys($t('fastDocView.clipboard.formatPainterHint'), 'doc.copyFormat')"
          @click="onPainterClick" @dblclick="onPainterDoubleClick"
        ><IconPaintBrush20Regular /></button>
      </div>
      <span class="separator" role="separator" />
    </template>
    <!-- paragraph style: the current one by name -->
    <div class="format-group">
      <button
        class="format-control style-picker"
        :title="$t('fastDocView.formatBar.paragraphStyle')"
        aria-haspopup="listbox"
        @click="openStyles"
      >
        <span class="style-picker-name" :class="`style-${formatting.paragraphStyle.value}`">{{ styleLabel(formatting.paragraphStyle.value) }}</span>
        <IconChevronDown12Regular class="chevron" />
      </button>
    </div>
    <span class="separator" role="separator" />

    <!-- font size: a box to type in, and the usual sizes -->
    <div class="format-group">
      <div class="format-control size-combo" :title="$t('fastDocView.formatBar.fontSize')">
        <input
          ref="sizeInput"
          v-model="sizeText"
          class="size-input"
          inputmode="decimal"
          :placeholder="$t('fastDocView.formatBar.sizePlaceholder')"
          :aria-label="$t('fastDocView.formatBar.fontSize')"
          @mousedown="onSizeBoxPress"
          @blur="sizeTarget = null; sizeText = formatting.runLooks.value.sizePt == null ? '' : String(formatting.runLooks.value.sizePt)"
          @keydown.enter.prevent="applySizeBox"
          @focus="($event.target as HTMLInputElement).select()"
        />
        <button class="size-chevron" :title="$t('fastDocView.formatBar.fontSize')" @click="openSizes"><IconChevronDown12Regular /></button>
      </div>
    </div>
    <span class="separator" role="separator" />

    <!-- bold / italic / underline, lit when the text at the caret has them -->
    <div class="format-group">
      <button
        class="format-button" :class="{ active: formatting.looks.value.bold }" :aria-pressed="formatting.looks.value.bold"
        :title="formatting.withKeys($t('fastDocView.formatBar.bold'), 'doc.format.bold')" @click="formatting.toggle('bold')"
      ><IconTextBold20Regular /></button>
      <button
        class="format-button" :class="{ active: formatting.looks.value.italic }" :aria-pressed="formatting.looks.value.italic"
        :title="formatting.withKeys($t('fastDocView.formatBar.italic'), 'doc.format.italic')" @click="formatting.toggle('italic')"
      ><IconTextItalic20Regular /></button>
      <button
        class="format-button" :class="{ active: formatting.looks.value.underline }" :aria-pressed="formatting.looks.value.underline"
        :title="formatting.withKeys($t('fastDocView.formatBar.underline'), 'doc.format.underline')" @click="formatting.toggle('underline')"
      ><IconTextUnderline20Regular /></button>
    </div>
    <span class="separator" role="separator" />

    <!-- colours: the main half applies the last colour (its swatch under the icon), the arrow opens the palette -->
    <div class="format-group">
      <div class="format-control split-button">
        <button class="split-main" :title="$t('fastDocView.formatBar.textColor')" @click="formatting.applyColor(formatting.lastColor.value)">
          <IconTextColor20Regular />
          <span class="color-bar" :style="{ background: `#${formatting.lastColor.value}` }" />
        </button>
        <button class="split-arrow" :title="$t('fastDocView.formatBar.moreColors')" aria-haspopup="listbox" @click="openColors"><IconChevronDown12Regular /></button>
      </div>
      <div class="format-control split-button">
        <button class="split-main" :title="$t('fastDocView.formatBar.highlight')" @click="formatting.applyHighlight(formatting.lastHighlight.value)">
          <IconHighlight20Regular />
          <span class="color-bar" :style="{ background: lastHighlightCss }" />
        </button>
        <button class="split-arrow" :title="$t('fastDocView.formatBar.moreHighlights')" aria-haspopup="listbox" @click="openHighlights"><IconChevronDown12Regular /></button>
      </div>
    </div>
    <span class="separator" role="separator" />

    <!-- Word's Home > Font eraser: character formatting cleared and the paragraphs back to Normal -->
    <div class="format-group">
      <button class="format-button" :title="$t('fastDocView.formatBar.clearAll')" @click="formatting.clearFormatting(true)"><IconTextClearFormatting20Regular /></button>
    </div>

    <ContextMenu ref="menuRef" :items="menuItems" />
  </div>
</template>

<style scoped>
.fast-doc-view-format-bar {
  --format-button-size: 30px;
  display: flex;
  align-items: center;
  gap: 2px;
  min-height: 38px;
  padding: 3px 10px;
  background: var(--bg-toolbar);
  border-bottom: 1px solid var(--border-color);
  box-shadow: 0 1px 2px color-mix(in srgb, var(--text-primary) 6%, transparent);
  flex-shrink: 0;
  overflow-x: auto;
  scrollbar-width: none;
  user-select: none;
}
.format-group {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
.separator {
  width: 1px;
  height: 20px;
  margin-inline: 6px;
  background: var(--border-color);
  flex-shrink: 0;
}

/* ── Buttons: one size, hover / pressed / lit ── */
button {
  display: flex;
  align-items: center;
  justify-content: center;
  height: var(--format-button-size);
  border-radius: 4px;
  color: var(--text-primary);
  flex-shrink: 0;
  transition: background-color 80ms;
}
button svg {
  width: 18px;
  height: 18px;
}
button:active {
  background: color-mix(in srgb, var(--text-primary) 14%, transparent);
}
.format-button {
  width: var(--format-button-size);
  padding: 0;
}
.format-button.active {
  background: color-mix(in srgb, var(--accent-color) 18%, transparent);
  color: var(--accent-color);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent-color) 45%, transparent);
}
.format-button.active:hover {
  background: color-mix(in srgb, var(--accent-color) 26%, transparent);
}
button:focus-visible,
.size-input:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: -1px;
}
.chevron,
.split-arrow svg,
.size-chevron svg {
  width: 10px;
  height: 10px;
  opacity: 0.75;
}

/* ── Style picker: a field naming the current style, drawn in it ── */
.style-picker {
  justify-content: space-between;
  gap: 8px;
  width: 128px;
  padding: 0 8px;
  border: 1px solid var(--border-color);
  background: var(--bg-primary);
}
.style-picker-name {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 12px;
}
.style-picker-name.style-Heading1,
.style-picker-name.style-Heading2,
.style-picker-name.style-Heading3 {
  font-weight: 700;
}
.style-picker-name.style-Heading1 { font-size: 14px; }
.style-picker-name.style-Heading2 { font-size: 13px; }

/* ── Font size: box + arrow in one field ── */
.size-combo {
  display: flex;
  align-items: center;
  height: var(--format-button-size);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  overflow: hidden;
}
.size-combo:focus-within {
  border-color: var(--accent-color);
}
.size-input {
  width: 38px;
  height: 100%;
  padding: 0 6px;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12px;
  text-align: center;
  outline: none;
}
.size-chevron {
  width: 16px;
  height: 100%;
  padding: 0;
  border-radius: 0;
  border-inline-start: 1px solid var(--border-color);
}

/* ── Split colour buttons: the last colour as a bar under the icon ── */
.split-button {
  display: flex;
  align-items: stretch;
  border-radius: 4px;
}
.split-button:hover {
  box-shadow: inset 0 0 0 1px var(--border-color);
}
.split-main {
  flex-direction: column;
  gap: 1px;
  width: var(--format-button-size);
  padding: 3px 0 4px;
  border-start-end-radius: 0;
  border-end-end-radius: 0;
}
.split-main svg {
  width: 16px;
  height: 16px;
}
.color-bar {
  width: 16px;
  height: 4px;
  border-radius: 1px;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text-primary) 20%, transparent);
}
.split-main.paste-main svg {
  width: 20px;
  height: 20px;
}
.split-arrow {
  width: 14px;
  padding: 0;
  border-start-start-radius: 0;
  border-end-start-radius: 0;
}
</style>
