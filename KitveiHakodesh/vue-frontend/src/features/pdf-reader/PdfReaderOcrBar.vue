<script setup lang="ts">
import { ref, type Ref } from 'vue'
import {
  IconDismiss20Regular,
  IconReOrderDotsVertical20Regular,
  IconScanText20Regular,
  IconSelectObject20Regular,
  IconTextAdd20Regular,
} from '@iconify-prerendered/vue-fluent'
import { usePdfOcrStore } from '@/stores/pdfOcrStore'
import type { OcrScript } from './pdfOcrTypes'
import { useFloatingBar } from './useFloatingBar'
import PdfOcrTextLayerDialog from './PdfOcrTextLayerDialog.vue'
import FontSelector from '@/features/settings/FontSelector.vue'
import type { PdfOcrTextLayer } from './usePdfOcrTextLayer'
import { PDF_KEYS, withKey } from './usePdfReaderShortcuts'

/**
 * The OCR tool window: a small floating panel (dragged by its title, anywhere in the app) with the
 * script, force, "select area" and "add text layer". The dimming overlay stays over the pages
 * while an area is being selected.
 */
const props = defineProps<{
  ocr: { isBarOpen: Ref<boolean>; isActive: Ref<boolean>; closeBar: () => void; toggleSelecting: () => void }
  textLayer: PdfOcrTextLayer
}>()
/** The "add text layer" dialog (whole document / page range). */
const layerDialog = ref(false)
/** "Add text layer": its dialog opens and the OCR window closes (the dialog is not part of the window, so it stays). */
function openLayerDialog() {
  layerDialog.value = true
  props.ocr.closeBar()
}
const pdfOcrStore = usePdfOcrStore()

const SCRIPTS: { value: OcrScript; label: string; title: string }[] = [
  { value: 'hebrew', label: 'pdfViewer.ocr.scriptHebrew', title: 'pdfViewer.ocr.scriptHebrewTitle' },
  { value: 'rashi', label: 'pdfViewer.ocr.scriptRashi', title: 'pdfViewer.ocr.scriptRashiTitle' },
  { value: 'mixed', label: 'pdfViewer.ocr.scriptMixed', title: 'pdfViewer.ocr.scriptMixedTitle' },
]

const bar = ref<HTMLElement | null>(null)
const anchor = ref<HTMLElement | null>(null)
// It opens where the editing bar does: under its toolbar button (collapsed into "more": the pages' corner).
const ocrButton = () =>
  anchor.value?.closest('.pdf-reader')?.querySelector<HTMLElement>('[data-pdf-ocr-button]')?.getBoundingClientRect() ?? null
const { hostWindow, pos, dragHandlers } = useFloatingBar(bar, anchor, undefined, ocrButton)
void props
</script>

<template>
  <!-- While an area is being selected the pages dim (the window was closed by pressing "select area"). -->
  <div v-if="ocr.isActive.value" class="ocr-overlay" />
  <span ref="anchor" class="ocr-anchor" />
  <Teleport :to="hostWindow.document.body">
    <div
      v-if="ocr.isBarOpen.value"
      ref="bar"
      class="ocr-window"
      dir="rtl"
      role="dialog"
      :aria-label="$t('pdfViewer.ocr.windowTitle')"
      :style="{ left: `${pos.x}px`, top: `${pos.y}px` }"
      v-on="dragHandlers"
    >
      <header class="win-title">
        <span class="grip" :title="$t('bookView.toolbar.dragHint')"><IconReOrderDotsVertical20Regular /></span>
        <IconScanText20Regular class="win-icon" />
        <span class="win-name">{{ $t('pdfViewer.ocr.windowTitle') }}</span>
        <button class="close-btn" :title="$t('pdfViewer.closeEsc')" @click="ocr.closeBar()">
          <IconDismiss20Regular />
        </button>
      </header>

      <div class="win-body">
        <div class="segmented" role="radiogroup">
            <button
              v-for="s in SCRIPTS"
              :key="s.value"
              role="radio"
              :aria-checked="pdfOcrStore.script === s.value"
              :class="{ active: pdfOcrStore.script === s.value }"
              :title="withKey($t(s.title), PDF_KEYS.ocrScript)"
              @click="pdfOcrStore.setScript(s.value)"
            >
              {{ $t(s.label) }}
            </button>
            <button
              role="radio"
              :aria-checked="pdfOcrStore.script === 'english'"
              :class="{ active: pdfOcrStore.script === 'english' }"
              :title="withKey('English', PDF_KEYS.ocrScript)"
              @click="pdfOcrStore.setScript('english')"
            >
              English
            </button>
        </div>

        <div class="checks">
          <label class="check" :title="withKey($t('pdfViewer.ocr.forceTitle'), PDF_KEYS.ocrForce)">
            <input type="checkbox" :checked="pdfOcrStore.skipExistingText" @change="pdfOcrStore.toggleSkipExistingText()" />
            <span>{{ $t('pdfViewer.ocr.force') }}</span>
          </label>
          <!-- The recognised text on its own, without the page images. -->
          <label class="check" :title="$t('pdfViewer.ocr.textOnlyHint')">
            <input type="checkbox" :checked="pdfOcrStore.textOnly" @change="pdfOcrStore.toggleTextOnly()" />
            <span>{{ $t('pdfViewer.ocr.textOnly') }}</span>
          </label>
        </div>
        <!-- The settings page's font picker (the same families: the app's own and the system's Hebrew fonts). -->
        <!-- NOTE (picker did not open, z-index suspected): the dropdown is teleported to <body> at z-index
             10000, above this window (9000) - keep this window below it. The cause found was the
             window's drag handler (useFloatingBar) capturing the pointer on a press on the picker's
             box (a div with tabindex), which retargeted the click away from it; the handler now
             skips [tabindex] controls. If the picker ever stops toggling again, check both. -->
        <div v-if="pdfOcrStore.textOnly" class="font-row">
            <FontSelector
              class="font-picker"
              :label="$t('pdfViewer.ocr.textFont')"
              :model-value="pdfOcrStore.textFont || $t('pdfViewer.ocr.fontDefault')"
              font-type="serif"
              @update:model-value="pdfOcrStore.setTextFont"
            />
            <button v-if="pdfOcrStore.textFont" class="font-reset" :title="$t('pdfViewer.ocr.fontDefault')" @click="pdfOcrStore.setTextFont('')">
              <IconDismiss20Regular />
            </button>
        </div>

        <div class="actions">
          <!-- Starts the area selection (one box per press); the toolbar's OCR button only opens this window. -->
          <button class="primary" :class="{ on: ocr.isActive.value }" :title="$t('pdfViewer.ocr.selectAreaTitle')" @click="ocr.toggleSelecting()">
            <IconSelectObject20Regular />
            <span>{{ $t('pdfViewer.ocr.selectArea') }}</span>
          </button>
          <button class="secondary" :title="$t('pdfViewer.ocr.layer.title')" @click="openLayerDialog">
            <IconTextAdd20Regular />
            <span>{{ $t('pdfViewer.ocr.layerButton') }}</span>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
  <PdfOcrTextLayerDialog v-if="layerDialog" :layer="textLayer" @close="layerDialog = false" />
</template>

<style scoped>
.ocr-anchor {
  display: none;
}
.ocr-overlay {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.2);
  pointer-events: none;
  z-index: 8000;
}
/* A small tool window: a title strip, then labelled controls. */
.ocr-window {
  position: fixed;
  /* Below the font picker's dropdown (z-index 10000, teleported to <body>): see the note at the picker. */
  z-index: 9000;
  width: 228px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  background: var(--bg-toolbar);
  color: var(--text-primary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.2);
  overflow: hidden;
  touch-action: none;
  user-select: none;
}
.win-title {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 2px 0 6px;
  border-bottom: 1px solid var(--border-color);
  background: color-mix(in srgb, var(--text-primary) 4%, transparent);
  cursor: grab;
}
.grip {
  display: flex;
  align-items: center;
  opacity: 0.55;
  cursor: grab;
}
.grip svg,
.win-icon {
  width: 14px;
  height: 14px;
}
.win-icon {
  color: var(--accent-color);
}
.win-name {
  flex: 1;
  font-size: 12px;
  font-weight: 600;
}
.close-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}
.close-btn:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
  color: var(--text-primary);
}
.close-btn svg {
  width: 14px;
  height: 14px;
}
.win-body {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 7px 8px 8px;
  cursor: default;
}
/* One joined control: the chosen script in the accent colour. */
.segmented {
  display: flex;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  overflow: hidden;
}
.segmented button {
  flex: 1;
  height: 22px;
  padding: 0 3px;
  font-size: 11px;
  color: var(--text-secondary);
  background: none;
  border: none;
  border-inline-start: 1px solid var(--border-color);
  cursor: pointer;
  white-space: nowrap;
}
.segmented button:first-child {
  border-inline-start: none;
}
.segmented button:hover {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 5%, transparent);
}
.segmented button.active {
  color: var(--accent-color);
  font-weight: 600;
  background: color-mix(in srgb, var(--accent-color) 14%, transparent);
}
.check {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  cursor: pointer;
}
.checks {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.font-row {
  display: flex;
  align-items: flex-end;
  gap: 4px;
}
.font-picker {
  flex: 1;
  min-width: 0;
  margin-bottom: 0;
}
.font-reset {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}
.font-reset:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
  color: var(--text-primary);
}
.font-reset svg {
  width: 14px;
  height: 14px;
}
.actions {
  display: flex;
  gap: 5px;
}
.actions button {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  padding: 0 6px;
  font-size: 11px;
  font-weight: 500;
  border-radius: 5px;
  border: 1px solid var(--border-color);
  background: none;
  color: var(--text-primary);
  cursor: pointer;
  white-space: nowrap;
}
.actions button svg {
  width: 14px;
  height: 14px;
}
.actions button:hover {
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
}
.actions .primary {
  background: var(--accent-color);
  border-color: var(--accent-color);
  color: #fff;
}
.actions .primary:hover {
  background: color-mix(in srgb, var(--accent-color) 88%, #000);
}
/* selecting: the same button, pressed in */
.actions .primary.on {
  box-shadow: inset 0 0 0 2px color-mix(in srgb, #fff 55%, transparent);
}
</style>
