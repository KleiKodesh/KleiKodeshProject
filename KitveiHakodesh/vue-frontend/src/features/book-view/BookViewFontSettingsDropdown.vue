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
import { ref, nextTick } from 'vue'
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

const PANEL_WIDTH = 380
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
      <div v-if="isOpen" ref="panelRef" class="font-settings-panel" :style="panelStyle">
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
            class="make-default"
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

/* ── Panel: soft rounded card, no outline (full-text search options look) ── */
.font-settings-panel {
  position: fixed;
  overflow-y: auto;
  background: var(--bg-secondary);
  border: none;
  border-radius: 12px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.18);
  z-index: 1000;
  padding: 10px 12px 12px;
  direction: rtl;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}

/* Tabs: equal soft grey chips, the chosen one solid accent with white text. */
.tabs {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 4px;
  margin-bottom: 8px;
}
.tabs button {
  height: 30px;
  font-size: 13px;
  color: var(--text-primary);
  border: none;
  border-radius: 8px;
  background: color-mix(in srgb, var(--text-primary) 9%, transparent);
}
.tabs button:hover:not(.selected) {
  background: color-mix(in srgb, var(--text-primary) 14%, transparent);
}
.tabs button.selected {
  background: var(--accent-color);
  color: #fff;
}
.panel-footer {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
}
.make-default {
  height: 30px;
  padding: 0 14px;
  font-size: 13px;
  border: none;
  border-radius: 8px;
  background: color-mix(in srgb, var(--text-primary) 9%, transparent);
}
.make-default:not(:disabled):hover {
  background: color-mix(in srgb, var(--text-primary) 14%, transparent);
}
.make-default:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
