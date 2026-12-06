<script setup lang="ts">
/**
 * Font settings dropdown in the BookView toolbar: the settings page's own font controls
 * (FontDisplaySettings) for the book text and for the commentaries, one tab each. A change here
 * is this book's own (saved with the tab and the book's last-read place); "Set as default" makes
 * the book's values the settings page's, the defaults every other book follows.
 *
 * The panel is teleported to the window's body and placed under its anchor: the toolbar
 * button, or the "more" button when the control has collapsed into that menu (moreMenuRow).
 */
import { ref, computed, nextTick } from 'vue'
import { IconTextFont20Regular } from '@iconify-prerendered/vue-fluent'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { storeToRefs } from 'pinia'
import {
  useSettingsStore,
  DEFAULT_HEADER_FONT_FAMILY,
  DEFAULT_TEXT_FONT_FAMILY,
  DEFAULT_TEAMIM_FONT_FAMILY,
} from '@/stores/settingsStore'
import { useBookFont } from './useBookFont'
import FontDisplaySettings from '@/features/settings/FontDisplaySettings.vue'
import SliderSetting from '@/features/settings/SliderSetting.vue'
import { provideSettingsCardStyle } from '@/features/settings/settingsCardStyle'
import '@/features/settings/settingsCards.css'
import type { ContextMenuItem } from '@/components/ContextMenu.vue'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const hostWindow = useHostWindow()
const bookFont = useBookFont()
const headerFont = bookFont.field('headerFont')
const textFont = bookFont.field('textFont')
const teamimTextFont = bookFont.field('teamimTextFont')
const fontSize = bookFont.field('fontSize')
const fontWeight = bookFont.field('fontWeight')
const linePadding = bookFont.field('linePadding')
const commentaryHeaderFont = bookFont.field('commentaryHeaderFont')
const commentaryTextFont = bookFont.field('commentaryTextFont')
const commentaryFontSize = bookFont.field('commentaryFontSize')
const commentaryFontWeight = bookFont.field('commentaryFontWeight')
const commentaryLinePadding = bookFont.field('commentaryLinePadding')
const linesContentMaxWidth = bookFont.field('linesContentMaxWidth')

// The settings page's rows and cards (Edge style), not the setup wizard's.
provideSettingsCardStyle()

// Same slider as the settings page: 500-900 px, the top stop (950) = unlimited (stored 0).
const MAX_WIDTH_UNLIMITED = 950
const maxWidthSlider = computed({
  get: () => (linesContentMaxWidth.value === 0 ? MAX_WIDTH_UNLIMITED : linesContentMaxWidth.value),
  set: (v: number) => (linesContentMaxWidth.value = v === MAX_WIDTH_UNLIMITED ? 0 : v),
})
function formatMaxWidth(value: number): string {
  return value === MAX_WIDTH_UNLIMITED ? t('settings.book.unlimited') : `${value}px`
}
// Exact line spacing is one attribute on <html> for every book: it stays the global setting.
const { fixedLineHeight } = storeToRefs(useSettingsStore())

const tab = ref<'lines' | 'commentary'>('lines')
const isOpen = ref(false)
const panelRef = ref<HTMLElement | null>(null)
const toggleButtonRef = ref<HTMLElement | null>(null)
const panelStyle = ref<Record<string, string>>({})

const { justClosed } = useDropdownClose(panelRef, () => (isOpen.value = false), {
  toggleButton: toggleButtonRef,
  // the font pickers' lists are teleported out of the panel
  ignore: ['.select-dropdown'],
})

const PANEL_WIDTH = 340
const MARGIN = 8

/** Place the panel under (or beside) the anchor, kept inside the window. */
function placeUnder(anchor: HTMLElement) {
  const r = anchor.getBoundingClientRect()
  const vw = hostWindow.innerWidth
  const vh = hostWindow.innerHeight
  const width = Math.min(PANEL_WIDTH, vw - 2 * MARGIN)
  // RTL: align the panel's right edge with the anchor's right edge
  const left = Math.max(MARGIN, Math.min(r.right - width, vw - width - MARGIN))
  const below = vh - r.bottom - MARGIN
  const above = r.top - MARGIN
  const openUp = below < 300 && above > below
  panelStyle.value = {
    left: `${left}px`,
    width: `${width}px`,
    ...(openUp
      ? { bottom: `${vh - r.top + 4}px`, maxHeight: `${above - 4}px` }
      : { top: `${r.bottom + 4}px`, maxHeight: `${below - 4}px` }),
  }
}

function openFrom(anchor: HTMLElement | null) {
  if (!anchor) return
  placeUnder(anchor)
  // after the opening click finishes, so the outside-click handler does not see it
  void nextTick(() => (isOpen.value = true))
}

function toggleOpen() {
  if (justClosed.value) return
  if (isOpen.value) isOpen.value = false
  else openFrom(toggleButtonRef.value)
}

/** This control as a row of the toolbar's "more" menu: opens the panel under the menu's button. */
function moreMenuRow(anchor: () => HTMLElement | null): ContextMenuItem {
  return { icon: IconTextFont20Regular, label: t('bookView.fontSettings.title'), action: () => openFrom(anchor()) }
}
defineExpose({ moreMenuRow })
</script>

<template>
  <div class="font-settings-wrapper">
    <button
      ref="toggleButtonRef"
      :class="{ active: isOpen }"
      :title="$t('bookView.fontSettings.title')"
      @click="toggleOpen"
    >
      <IconTextFont20Regular />
    </button>

    <Teleport :to="hostWindow.document.body">
      <div v-if="isOpen" ref="panelRef" class="font-settings-panel" data-section :style="panelStyle">
        <div class="tabs" role="tablist">
          <button role="tab" :class="{ selected: tab === 'lines' }" :aria-selected="tab === 'lines'" @click="tab = 'lines'">
            {{ $t('bookView.fontSettings.lines') }}
          </button>
          <button role="tab" :class="{ selected: tab === 'commentary' }" :aria-selected="tab === 'commentary'" @click="tab = 'commentary'">
            {{ $t('bookView.fontSettings.commentary') }}
          </button>
        </div>
        <FontDisplaySettings
          v-if="tab === 'lines'"
          v-model:header-font="headerFont"
          v-model:text-font="textFont"
          v-model:teamim-text-font="teamimTextFont"
          v-model:font-size="fontSize"
          v-model:font-weight="fontWeight"
          v-model:line-padding="linePadding"
          v-model:fixed-line-height="fixedLineHeight"
          show-fixed-line-height
          show-teamim-font
          :default-header-font="DEFAULT_HEADER_FONT_FAMILY"
          :default-text-font="DEFAULT_TEXT_FONT_FAMILY"
          :default-teamim-font="DEFAULT_TEAMIM_FONT_FAMILY"
        />
        <SliderSetting
          v-if="tab === 'lines'"
          :label="$t('settings.book.maxWidth')"
          :hint="$t('settings.book.maxWidthHint')"
          v-model="maxWidthSlider"
          :min="500"
          :max="950"
          :step="50"
          :format-value="formatMaxWidth"
        />
        <FontDisplaySettings
          v-else
          for-commentary
          v-model:header-font="commentaryHeaderFont"
          v-model:text-font="commentaryTextFont"
          v-model:font-size="commentaryFontSize"
          v-model:font-weight="commentaryFontWeight"
          v-model:line-padding="commentaryLinePadding"
          :default-header-font="DEFAULT_HEADER_FONT_FAMILY"
          :default-text-font="DEFAULT_TEXT_FONT_FAMILY"
        />
        <div class="panel-footer">
          <button
            class="settings-btn make-default"
            :disabled="!bookFont.hasOwn.value"
            :title="$t('bookView.fontSettings.makeDefaultHint')"
            @click="bookFont.makeDefault()"
          >
            {{ $t('bookView.fontSettings.makeDefault') }}
          </button>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.font-settings-wrapper {
  position: relative;
}

/* ── Toggle button — mirrors the toolbar's button sizing ── */
.font-settings-wrapper > button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--toolbar-button-size);
  height: var(--toolbar-button-size);
  padding: 6px;
  border-radius: 4px;
  flex-shrink: 0;
}
.font-settings-wrapper > button.active {
  color: var(--accent-color);
}

/* ── Panel: the settings page's look (settingsCards.css) in a floating card:
   bold group titles over soft rounded cards of 60px rows. ── */
.font-settings-panel {
  --settings-row-inset: 0px;
  --settings-card-fill: transparent;
  position: fixed;
  margin: 0;
  overflow-y: auto;
  /* Office 2024 (Fluent) menu: one light surface, soft rounded corners, a thin edge, a layered shadow */
  background: var(--bg-primary);
  border: 1px solid color-mix(in srgb, var(--text-primary) 12%, transparent);
  border-radius: 8px;
  box-shadow: 0 8px 16px rgba(0, 0, 0, 0.14), 0 0 2px rgba(0, 0, 0, 0.12);
  z-index: 1000;
  padding: 4px 16px 10px;
  direction: rtl;
  animation: none;
  font-family: 'Segoe UI', var(--ui-font, sans-serif);
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}
/* Group headers: Office menu section labels - small, semibold, grey, over a hairline */
.font-settings-panel :deep(.settings-group-title) {
  margin-top: 6px;
  padding: 6px 0 2px;
  border-top: 1px solid color-mix(in srgb, var(--text-primary) 10%, transparent);
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
  color: var(--text-secondary);
}
.font-settings-panel :deep(.settings-group-title:first-child) {
  margin-top: 0;
  border-top: none;
}
.font-settings-panel :deep(.setting-row-item) {
  min-height: 36px;
  padding: 4px 0 !important;
  gap: 4px 12px;
  background: none !important;
  border-radius: 0 !important;
  flex-wrap: nowrap;
}
.font-settings-panel :deep(.setting-row-item .setting-label),
.font-settings-panel :deep(.card-row .setting-label) {
  font-size: 13px;
  line-height: 18px;
  color: var(--text-primary);
}
.font-settings-panel :deep(:is(.card-slider-hint, .card-row-hint, .setting-hint)) {
  display: none;
}
.font-settings-panel :deep(.card-slider-text),
.font-settings-panel :deep(.card-slider-control) {
  flex-basis: 120px;
  min-width: 0;
}
.font-settings-panel :deep(.card-slider-control) {
  gap: 6px;
}

/* Tabs: an Office pivot - plain text, the chosen one bold with an accent underline */
.tabs {
  display: flex;
  gap: 20px;
  margin: 0 0 6px;
  border-bottom: 1px solid color-mix(in srgb, var(--text-primary) 10%, transparent);
}
.tabs button {
  position: relative;
  height: 30px;
  padding: 0 4px;
  font-size: 13px;
  color: var(--text-secondary);
  border: none;
  border-radius: 0;
  background: transparent;
}
.tabs button:hover:not(.selected) {
  color: var(--text-primary);
}
.tabs button.selected {
  color: var(--text-primary);
  font-weight: 600;
}
.tabs button.selected::after {
  content: '';
  position: absolute;
  inset-inline: 0;
  bottom: -1px;
  height: 2px;
  border-radius: 1px;
  background: var(--accent-color);
}
/* Switches: the clean-text (delete) dropdown's size, 28x16 with a 12px knob. */
.font-settings-panel :deep(.fluent-switch) {
  width: 28px;
  height: 16px;
  border-radius: 8px;
}
.font-settings-panel :deep(.fluent-switch .switch-knob),
.font-settings-panel :deep(.fluent-switch:hover .switch-knob) {
  inset-inline-start: 2px;
  width: 12px;
  height: 12px;
}
.font-settings-panel :deep(.fluent-switch.on .switch-knob),
.font-settings-panel :deep(.fluent-switch.on:hover .switch-knob) {
  inset-inline-start: 14px;
}
.panel-footer {
  display: flex !important;
  justify-content: flex-end;
  margin-top: 8px;
}
/* Font pickers: an Office combo box - white field, thin outline, 4px corners, accent line on focus */
.font-settings-panel :deep(.select-box),
.font-settings-panel :deep(.select-box.card) {
  width: 180px;
  height: 26px;
  padding-inline: 10px 8px;
  gap: 6px;
  background: var(--bg-primary);
  border: 1px solid color-mix(in srgb, var(--text-primary) 18%, transparent);
  border-bottom-color: color-mix(in srgb, var(--text-primary) 40%, transparent);
  border-radius: 4px;
}
.font-settings-panel :deep(.select-box:hover) {
  background: var(--bg-primary);
  border-color: color-mix(in srgb, var(--text-primary) 30%, transparent);
}
.font-settings-panel :deep(.select-box:focus-visible) {
  outline: none;
  border-bottom: 2px solid var(--accent-color);
}
.font-settings-panel :deep(.select-box .select-display) {
  font-size: 13px;
  color: var(--text-primary);
}
.font-settings-panel :deep(.select-box .select-preview) {
  font-size: 12px;
}
.font-settings-panel :deep(.select-box .select-chevron) {
  width: 12px;
  height: 12px;
}
/* Sliders: Fluent UI v9 medium slider (useSliderStyles.styles.ts) - 4px rail in
   colorNeutralStrokeAccessible with a hard-stop brand fill, 20px brand thumb with a 4px
   inset ring in the background colour (12px brand centre) and a 1px neutral outer ring;
   hover / pressed only darken the brand colour. */
.font-settings-panel :deep(.fluent-range) {
  --slider-brand: var(--accent-color);
  height: 18px;
}
.font-settings-panel :deep(.fluent-range:hover) {
  --slider-brand: color-mix(in srgb, var(--accent-color) 88%, #000);
}
.font-settings-panel :deep(.fluent-range:active) {
  --slider-brand: color-mix(in srgb, var(--accent-color) 76%, #000);
}
.font-settings-panel :deep(.fluent-range::-webkit-slider-runnable-track) {
  height: 4px;
  border-radius: 8px;
  background: linear-gradient(
    to right,
    var(--slider-brand) var(--fill),
    color-mix(in srgb, var(--text-primary) 18%, transparent) var(--fill)
  );
}
.font-settings-panel :deep(.fluent-range:dir(rtl)::-webkit-slider-runnable-track) {
  background: linear-gradient(
    to left,
    var(--slider-brand) var(--fill),
    color-mix(in srgb, var(--text-primary) 18%, transparent) var(--fill)
  );
}
.font-settings-panel :deep(.fluent-range::-webkit-slider-thumb),
.font-settings-panel :deep(.fluent-range:hover::-webkit-slider-thumb),
.font-settings-panel :deep(.fluent-range:active::-webkit-slider-thumb) {
  box-sizing: border-box;
  width: 14px;
  height: 14px;
  margin-top: -5px;
  border-radius: 50%;
  background: var(--slider-brand);
  border: none;
  box-shadow: none;
  transform: none;
  transition: none;
}
.font-settings-panel :deep(.card-slider-value) {
  min-width: 48px;
  font-size: 13px;
  color: var(--text-primary);
}
/* No section titles in the dropdown: the captions say enough. */
.font-settings-panel :deep(.settings-group-title) {
  display: none;
}
/* Stacked rows: a small caption with its control under it, full width. */
.font-settings-panel :deep(.setting-row-item),
.font-settings-panel :deep(.card-slider) {
  flex-direction: column;
  flex-wrap: nowrap;
  align-items: stretch;
  justify-content: flex-start;
  gap: 2px;
  min-height: 0;
  padding: 3px 0 !important;
}
.font-settings-panel :deep(.setting-row-item .setting-label),
.font-settings-panel :deep(.card-row .setting-label),
.font-settings-panel :deep(.card-slider .setting-label) {
  flex: none;
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary);
}
.font-settings-panel :deep(:is(.card-row-text, .card-slider-text, .card-slider-control)) {
  flex: none;
  width: 100%;
}
.font-settings-panel :deep(.select-box),
.font-settings-panel :deep(.select-box.card) {
  width: 100%;
}
/* switches stay at the start, not stretched */
.font-settings-panel :deep(.fluent-switch) {
  align-self: flex-start;
}
/* Office standard button: outlined, 4px corners */
.panel-footer .make-default {
  min-width: 0;
  height: 26px;
  margin: 0;
  padding: 0 16px;
  font-size: 13px;
  border: 1px solid color-mix(in srgb, var(--text-primary) 18%, transparent);
  border-radius: 4px;
  background: var(--bg-primary);
}
.panel-footer .make-default:hover:not(:disabled) {
  background: color-mix(in srgb, var(--text-primary) 6%, var(--bg-primary));
}
</style>

<style>
/* The font list is teleported to <body>: while this panel is open, it is an Office menu too. */
body:has(.font-settings-panel) .select-dropdown {
  background: var(--bg-primary);
  border: 1px solid color-mix(in srgb, var(--text-primary) 12%, transparent);
  border-radius: 8px;
  box-shadow: 0 8px 16px rgba(0, 0, 0, 0.14), 0 0 2px rgba(0, 0, 0, 0.12);
  padding: 4px;
}
body:has(.font-settings-panel) .select-dropdown .select-option {
  height: 32px;
  border-radius: 4px;
}
body:has(.font-settings-panel) .select-dropdown .select-option:hover {
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
}
/* chosen font: a soft fill with an accent bar on the start side, as Office menus mark the current item */
body:has(.font-settings-panel) .select-dropdown .select-option.selected {
  position: relative;
  background: color-mix(in srgb, var(--text-primary) 9%, transparent);
  color: var(--text-primary);
}
body:has(.font-settings-panel) .select-dropdown .select-option.selected::before {
  content: '';
  position: absolute;
  inset-inline-start: 0;
  top: 6px;
  bottom: 6px;
  width: 3px;
  border-radius: 2px;
  background: var(--accent-color);
}
body:has(.font-settings-panel) .select-dropdown .select-option.selected .opt-name {
  color: var(--text-secondary);
}
body:has(.font-settings-panel) .select-dropdown .select-option.selected .opt-badge {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 12%, transparent);
}
</style>
