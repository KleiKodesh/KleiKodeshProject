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
import '@/features/settings/officeControls.css'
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

const PANEL_WIDTH = 300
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
      <div v-if="isOpen" ref="panelRef" class="font-settings-panel office-controls" data-section :style="panelStyle">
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
        >
          <template #before-line-height>
            <SliderSetting
              :label="$t('settings.book.maxWidth')"
              :hint="$t('settings.book.maxWidthHint')"
              v-model="maxWidthSlider"
              :min="500"
              :max="950"
              :step="50"
              :format-value="formatMaxWidth"
            />
          </template>
        </FontDisplaySettings>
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
            :title="$t('bookView.fontSettings.resetHint')"
            @click="bookFont.reset()"
          >
            {{ $t('bookView.fontSettings.reset') }}
          </button>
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
  background: var(--bg-secondary);
  border: 1px solid color-mix(in srgb, var(--text-primary) 12%, transparent);
  border-radius: 8px;
  box-shadow: 0 8px 16px rgba(0, 0, 0, 0.14), 0 0 2px rgba(0, 0, 0, 0.12);
  z-index: 1000;
  padding: 2px 10px 6px;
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
  height: 27px;
  padding: 0 4px;
  font-size: 12px;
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
/* Font pickers: the caption goes inside the picker ("גופן גוף הספר"), the chosen font greyed after it. */
.font-settings-panel :deep(.setting-row-item:has(.select-box) :is(.card-row-text, .setting-label)) {
  display: none;
}
.font-settings-panel :deep(.select-box)::before {
  content: attr(data-label);
  flex-shrink: 0;
  font-size: 13px;
  color: var(--text-primary);
}
.font-settings-panel :deep(.select-box .select-display) {
  color: var(--text-secondary) !important;
  font-size: 12px !important;
  /* the font name sits at the far end, right beside the chevron */
  text-align: end;
}
.font-settings-panel :deep(.select-box .select-preview) {
  display: none;
}
.panel-footer {
  display: flex !important;
  justify-content: flex-end;
  gap: 6px;
  margin-top: 4px;
  padding-top: 4px;
  border-top: 1px solid color-mix(in srgb, var(--text-primary) 12%, transparent);
}
/* No section titles in the dropdown: each section starts with a thin separator line instead. */
.font-settings-panel :deep(.settings-group-title) {
  height: 0;
  margin: 3px 0 !important;
  padding: 0 !important;
  overflow: hidden;
  font-size: 0;
  border-top: 1px solid color-mix(in srgb, var(--text-primary) 12%, transparent) !important;
}
.font-settings-panel :deep(.settings-group-title:first-child) {
  display: none;
}

.font-settings-panel :deep(.setting-row-item),
.font-settings-panel :deep(.card-slider) {
  padding: 2px 0 !important;
}
/* Office standard button: outlined, 4px corners */
.panel-footer .make-default {
  min-width: 0;
  height: 27px;
  margin: 0;
  padding: 0 10px;
  font-size: 12px;
  border: none;
  border-radius: 4px;
  background: transparent;
}
.panel-footer .make-default:hover:not(:disabled) {
  background: color-mix(in srgb, var(--text-primary) 6%, var(--bg-secondary));
}
</style>
