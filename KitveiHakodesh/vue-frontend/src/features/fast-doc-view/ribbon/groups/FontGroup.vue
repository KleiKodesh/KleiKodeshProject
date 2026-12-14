<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'font', tab: 'home', order: 20, labelKey: 'fastDocView.font.title' }
</script>

<script setup lang="ts">
/**
 * Home > Font, as Word's (two rows): font name, size, grow / shrink, change case, clear all formatting; bold, italic,
 * underline (+ its styles), strikethrough, subscript, superscript, highlight and font colour (split buttons: the main
 * half applies the last one), and the Font dialog launcher (Ctrl+D). The state and the actions are
 * useFastDocViewFormatting's (one format edit, one undo step each). Fields take the focus, so the selection is taken
 * when they are pressed; every other press keeps it in the text (the ribbon's mousedown).
 */
import { computed, markRaw, ref, watch, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  IconChevronDown12Regular,
  IconFontIncrease20Regular,
  IconFontDecrease20Regular,
  IconTextChangeCase20Regular,
  IconTextClearFormatting20Regular,
  IconTextBold20Regular,
  IconTextItalic20Regular,
  IconTextUnderline20Regular,
  IconTextUnderlineDouble20Regular,
  IconTextStrikethrough20Regular,
  IconTextSubscript20Regular,
  IconTextSuperscript20Regular,
  IconHighlight20Regular,
  IconTextColor20Regular,
  IconArrowExpand20Regular,
  IconTextCaseLowercase20Regular,
  IconTextCaseUppercase20Regular,
  IconTextCaseTitle20Regular,
} from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { detectAvailableFonts } from '@/webview-host/fontsApi'
import { logged } from '@/utils/errorLog'
import type { FastDocViewCaseChange, FastDocViewHighlight, FastDocViewUnderlineStyle } from '@/webview-host/notebooksApi'
import FastDocViewSwatchGrid from '../../FastDocViewSwatchGrid.vue'
import FastDocViewFontDialog from '../../FastDocViewFontDialog.vue'
import { FONT_SIZES, HIGHLIGHT_CSS, UNDERLINE_STYLES, colorChoices, highlightChoices } from '../../fastDocViewFontChoices'
import { useRibbonContext, useRibbonMenu } from '../fastDocViewRibbon'

const { t } = useI18n()
const hostWindow = useHostWindow()
const formatting = useRibbonContext().formatting
const f = formatting
const { menuRef, menuItems, openMenu, hide } = useRibbonMenu()

// ── Fields: font name and size (typed, Enter applies; the selection taken when the field was pressed) ──
type Target = ReturnType<typeof f.captureTarget>
let fieldTarget: Target = null
const nameText = ref('')
const nameInput = ref<HTMLInputElement | null>(null)
const sizeText = ref('')
const sizeInput = ref<HTMLInputElement | null>(null)
watch(() => f.runLooks.value.fontName, (name) => { if (hostWindow.document.activeElement !== nameInput.value) nameText.value = name ?? '' }, { immediate: true })
watch(() => f.runLooks.value.sizePt, (points) => { if (hostWindow.document.activeElement !== sizeInput.value) sizeText.value = points == null ? '' : String(points) }, { immediate: true })
function takeTarget() { fieldTarget = f.captureTarget() }
function applyName(name = nameText.value.trim()) {
  if (!name) return
  nameText.value = name
  f.applyFontName(name, fieldTarget ?? f.captureTarget())
  fieldTarget = null
}
function applySize(points = Number(sizeText.value.trim())) {
  if (!Number.isFinite(points) || points < 1 || points > 1638) return
  sizeText.value = String(Math.round(points * 2) / 2)
  f.applyFontSize(points, fieldTarget ?? f.captureTarget())
  fieldTarget = null
}

const fonts = ref<string[]>([])
async function openFonts(event: MouseEvent) {
  if (!fieldTarget) takeTarget()
  if (!fonts.value.length) fonts.value = await detectAvailableFonts().catch((error) => { logged('FontGroup: fonts')(error); return [] })
  openMenu(event, fonts.value.map((name): ContextMenuItem => ({
    type: 'checkbox', label: name, checked: name === nameText.value, onChange: () => { hide(); applyName(name) },
  })))
}
function openSizes(event: MouseEvent) {
  if (!fieldTarget) takeTarget()
  openMenu(event, FONT_SIZES.map((points): ContextMenuItem => ({
    type: 'checkbox', label: String(points), checked: sizeText.value === String(points), onChange: () => { hide(); applySize(points) },
  })))
}

// ── Menus ──
const CASES: [FastDocViewCaseChange, Component][] = [
  ['sentence', IconTextChangeCase20Regular], ['lower', IconTextCaseLowercase20Regular], ['upper', IconTextCaseUppercase20Regular],
  ['title', IconTextCaseTitle20Regular], ['toggle', IconTextChangeCase20Regular],
]
function openCases(event: MouseEvent) {
  openMenu(event, CASES.map(([mode, icon]): ContextMenuItem => ({ label: t(`fastDocView.font.case.${mode}`), icon: markRaw(icon), action: () => { hide(); f.changeCase(mode) } })))
}
function openUnderlines(event: MouseEvent) {
  openMenu(event, UNDERLINE_STYLES.map((style): ContextMenuItem => ({
    label: t(`fastDocView.font.underlineStyles.${style}`), icon: markRaw(style === 'double' ? IconTextUnderlineDouble20Regular : IconTextUnderline20Regular),
    action: () => { hide(); f.applyUnderlineStyle(style) },
  })))
}
const component = (comp: object, props: Record<string, unknown>): ContextMenuItem => ({ type: 'component', component: markRaw(comp), props })
const currentColor = computed(() => f.runLooks.value.color)
const currentHighlight = computed(() => {
  const hex = f.runLooks.value.highlight
  if (!hex) return 'none'
  return Object.entries(HIGHLIGHT_CSS).find(([, css]) => css.slice(1).toUpperCase() === hex)?.[0] ?? null
})
function openColors(event: MouseEvent) {
  openMenu(event, [component(FastDocViewSwatchGrid, { choices: colorChoices(t), current: currentColor.value, onPick: f.applyColor })])
}
function openHighlights(event: MouseEvent) {
  openMenu(event, [component(FastDocViewSwatchGrid, { choices: highlightChoices(t), current: currentHighlight.value, onPick: (value: string) => f.applyHighlight(value as FastDocViewHighlight) })])
}
const lastHighlightCss = computed(() => HIGHLIGHT_CSS[f.lastHighlight.value] ?? '#FFFF00')

// ── Font dialog (the launcher, Ctrl+D) ──
const dialogTarget = ref<Target>(null)
const dialogOpen = ref(false)
function openDialog() {
  dialogTarget.value = f.captureTarget()
  dialogOpen.value = true
}
watch(f.fontDialogRequests, openDialog)
function onDialogApply(value: Parameters<typeof f.applyFontDialog>[0]) {
  dialogOpen.value = false
  f.applyFontDialog(value, dialogTarget.value)
}
const underlineStyles: readonly FastDocViewUnderlineStyle[] = UNDERLINE_STYLES
</script>

<template>
  <div class="font-group">
    <div class="font-row">
      <div class="ribbon-field font-name-field" :title="$t('fastDocView.font.name')">
        <input
          ref="nameInput" v-model="nameText" class="field-input name-input" data-test="ribbon-font-name" :aria-label="$t('fastDocView.font.name')"
          @mousedown="takeTarget" @keydown.enter.prevent="applyName()" @focus="($event.target as HTMLInputElement).select()"
          @blur="nameText = formatting.runLooks.value.fontName ?? ''"
        />
        <button class="ribbon-split-arrow field-arrow" data-test="ribbon-font-name-menu" :title="$t('fastDocView.font.name')" aria-haspopup="menu" @mousedown="takeTarget" @click="openFonts"><IconChevronDown12Regular /></button>
      </div>
      <div class="ribbon-field size-field" :title="$t('fastDocView.formatBar.fontSize')">
        <input
          ref="sizeInput" v-model="sizeText" class="field-input size-input" inputmode="decimal" data-test="ribbon-font-size"
          :placeholder="$t('fastDocView.formatBar.sizePlaceholder')" :aria-label="$t('fastDocView.formatBar.fontSize')"
          @mousedown="takeTarget" @keydown.enter.prevent="applySize()" @focus="($event.target as HTMLInputElement).select()"
          @blur="sizeText = formatting.runLooks.value.sizePt == null ? '' : String(formatting.runLooks.value.sizePt)"
        />
        <button class="ribbon-split-arrow field-arrow" data-test="ribbon-font-size-menu" :title="$t('fastDocView.formatBar.fontSize')" aria-haspopup="menu" @mousedown="takeTarget" @click="openSizes"><IconChevronDown12Regular /></button>
      </div>
      <button class="ribbon-button" data-test="ribbon-grow-font" :title="formatting.withKeys($t('fastDocView.font.grow'), 'doc.format.growFont')" @click="formatting.growFont(1)"><IconFontIncrease20Regular /></button>
      <button class="ribbon-button" data-test="ribbon-shrink-font" :title="formatting.withKeys($t('fastDocView.font.shrink'), 'doc.format.shrinkFont')" @click="formatting.growFont(-1)"><IconFontDecrease20Regular /></button>
      <div class="ribbon-split">
        <button class="ribbon-split-main" data-test="ribbon-change-case" :title="formatting.withKeys($t('fastDocView.font.changeCase'), 'doc.format.changeCase')" aria-haspopup="menu" @click="openCases"><IconTextChangeCase20Regular /></button>
      </div>
      <button class="ribbon-button" data-test="ribbon-clear-formatting" :title="$t('fastDocView.formatBar.clearAll')" @click="formatting.clearFormatting(true)"><IconTextClearFormatting20Regular /></button>
    </div>
    <div class="font-row">
      <button
        class="ribbon-button" data-test="ribbon-bold" :class="{ active: formatting.looks.value.bold }" :aria-pressed="formatting.looks.value.bold"
        :title="formatting.withKeys($t('fastDocView.formatBar.bold'), 'doc.format.bold')" @click="formatting.toggle('bold')"
      ><IconTextBold20Regular /></button>
      <button
        class="ribbon-button" data-test="ribbon-italic" :class="{ active: formatting.looks.value.italic }" :aria-pressed="formatting.looks.value.italic"
        :title="formatting.withKeys($t('fastDocView.formatBar.italic'), 'doc.format.italic')" @click="formatting.toggle('italic')"
      ><IconTextItalic20Regular /></button>
      <div class="ribbon-split">
        <button
          class="ribbon-split-main" data-test="ribbon-underline" :class="{ active: formatting.looks.value.underline }" :aria-pressed="formatting.looks.value.underline"
          :title="formatting.withKeys($t('fastDocView.formatBar.underline'), 'doc.format.underline')" @click="formatting.toggle('underline')"
        ><IconTextUnderline20Regular /></button>
        <button class="ribbon-split-arrow" data-test="ribbon-underline-menu" :title="$t('fastDocView.font.underlineMenu')" aria-haspopup="menu" @click="openUnderlines"><IconChevronDown12Regular /></button>
      </div>
      <button
        class="ribbon-button" data-test="ribbon-strike" :class="{ active: formatting.runLooks.value.strike }" :aria-pressed="formatting.runLooks.value.strike"
        :title="$t('fastDocView.font.strike')" @click="formatting.toggleStrike()"
      ><IconTextStrikethrough20Regular /></button>
      <button
        class="ribbon-button" data-test="ribbon-subscript" :class="{ active: formatting.runLooks.value.subscript }" :aria-pressed="formatting.runLooks.value.subscript"
        :title="formatting.withKeys($t('fastDocView.font.subscript'), 'doc.format.subscript')" @click="formatting.toggleVertAlign('subscript')"
      ><IconTextSubscript20Regular /></button>
      <button
        class="ribbon-button" data-test="ribbon-superscript" :class="{ active: formatting.runLooks.value.superscript }" :aria-pressed="formatting.runLooks.value.superscript"
        :title="formatting.withKeys($t('fastDocView.font.superscript'), 'doc.format.superscript')" @click="formatting.toggleVertAlign('superscript')"
      ><IconTextSuperscript20Regular /></button>
      <div class="ribbon-split">
        <button class="ribbon-split-main color-main" data-test="ribbon-highlight" :title="$t('fastDocView.formatBar.highlight')" @click="formatting.applyHighlight(formatting.lastHighlight.value)">
          <IconHighlight20Regular /><span class="color-bar" :style="{ background: lastHighlightCss }" />
        </button>
        <button class="ribbon-split-arrow" data-test="ribbon-highlight-menu" :title="$t('fastDocView.formatBar.moreHighlights')" aria-haspopup="listbox" @click="openHighlights"><IconChevronDown12Regular /></button>
      </div>
      <div class="ribbon-split">
        <button class="ribbon-split-main color-main" data-test="ribbon-font-color" :title="$t('fastDocView.formatBar.textColor')" @click="formatting.applyColor(formatting.lastColor.value)">
          <IconTextColor20Regular /><span class="color-bar" :style="{ background: `#${formatting.lastColor.value}` }" />
        </button>
        <button class="ribbon-split-arrow" data-test="ribbon-font-color-menu" :title="$t('fastDocView.formatBar.moreColors')" aria-haspopup="listbox" @click="openColors"><IconChevronDown12Regular /></button>
      </div>
      <button class="ribbon-button launcher" data-test="ribbon-font-dialog" :title="formatting.withKeys($t('fastDocView.font.dialog'), 'doc.format.fontDialog')" @click="openDialog"><IconArrowExpand20Regular /></button>
    </div>
    <ContextMenu ref="menuRef" :items="menuItems" />
    <FastDocViewFontDialog
      v-if="dialogOpen" :looks="formatting.runLooks.value" :bold="formatting.looks.value.bold" :italic="formatting.looks.value.italic"
      :underline-styles="underlineStyles" @apply="onDialogApply" @close="dialogOpen = false"
    />
  </div>
</template>

<style scoped>
.font-group { display: flex; flex-direction: column; gap: 1px; }
.font-row { display: flex; align-items: center; gap: 2px; }
.font-group { --ribbon-button-size: 26px; }
.field-input {
  height: 100%;
  padding: 0 6px;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12px;
  outline: none;
}
.name-input { width: 118px; }
.size-input { width: 34px; text-align: center; }
.ribbon-field:focus-within { border-color: var(--accent-color); }
.field-arrow { height: 100%; border-inline-start: 1px solid var(--border-color); }
.color-main { flex-direction: column; gap: 1px; }
.color-main svg { width: 16px !important; height: 16px !important; }
.color-bar {
  width: 16px;
  height: 4px;
  border-radius: 1px;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text-primary) 20%, transparent);
}
.launcher svg { width: 12px !important; height: 12px !important; }
</style>
