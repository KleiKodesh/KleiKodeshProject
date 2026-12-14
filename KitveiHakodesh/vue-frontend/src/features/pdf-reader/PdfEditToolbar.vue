<script setup lang="ts">
import {
  IconTextAdd20Regular,
  IconHighlight20Regular,
  IconCommentAdd20Regular,
  IconSettings20Regular,
  IconCheckmark20Regular,
  IconPen20Regular,
  IconImage20Regular,
  IconSignature20Regular,
  IconAdd16Regular,
  IconArrowUndo20Regular,
  IconArrowRedo20Regular,
  IconDelete20Regular,
  IconCrop20Regular,
  IconDrop20Regular,
  IconEraser20Regular,
  IconImageAltText20Regular,
  IconTextDescription20Regular,
} from '@iconify-prerendered/vue-fluent'
import { IconReOrderDotsVertical20Regular } from '@iconify-prerendered/vue-fluent'
import { computed, nextTick, ref, watch, type Component } from 'vue'
import { useFloatingBar } from './useFloatingBar'
import type { PdfRegionTools } from './usePdfRegionTools'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { AnnotationEditorType, HIGHLIGHT_COLORS, type PdfEditing } from './usePdfEditing'
import { PDF_KEYS, withKey } from './usePdfReaderShortcuts'

/**
 * The floating editing bar over the pages. All the tools; picking one switches the bar to that
 * tool's section (its icon on / off, settings, eraser, undo / redo / delete / comment) until OK.
 * A settings panel opens inside the bar, under its buttons. Dragged by its grip or background.
 */
const props = defineProps<{ editing: PdfEditing; regions: PdfRegionTools }>()
const T = AnnotationEditorType
const e = props.editing

// Drag: anywhere in the app window (shared with the OCR bar: useFloatingBar).
const bar = ref<HTMLElement | null>(null)
const anchor = ref<HTMLElement | null>(null)
// It opens under the toolbar's edit button, as a dropdown (collapsed into "more": the pages' corner).
const editButton = () =>
  anchor.value?.closest('.pdf-reader')?.querySelector<HTMLElement>('[data-pdf-edit-button]')?.getBoundingClientRect() ?? null
const { hostWindow, pos, dragHandlers } = useFloatingBar(bar, anchor, undefined, editButton)

// PDF.js's editor order: highlight, text, draw, image.
const TOOLS: { mode: number; icon: Component; title: string; key: string }[] = [
  { mode: T.HIGHLIGHT, icon: IconHighlight20Regular, title: 'pdfReader.edit.highlight', key: PDF_KEYS.editTool.highlight },
  { mode: T.FREETEXT, icon: IconTextAdd20Regular, title: 'pdfReader.edit.text', key: PDF_KEYS.editTool.text },
  { mode: T.INK, icon: IconPen20Regular, title: 'pdfReader.edit.draw', key: PDF_KEYS.editTool.draw },
  { mode: T.STAMP, icon: IconImage20Regular, title: 'pdfReader.edit.addImage', key: PDF_KEYS.editTool.image },
  { mode: T.SIGNATURE, icon: IconSignature20Regular, title: 'pdfReader.edit.signature.tool', key: PDF_KEYS.editTool.signature },
]
type Active = number | 'eraser' | 'blur' | 'crop' | null
/** The tool that is on right now. */
const liveTool = computed<Active>(() => {
  if (e.erasing.value) return 'eraser'
  if (e.regionTool.value) return e.regionTool.value
  return TOOLS.some((t) => t.mode === e.mode.value) ? e.mode.value : null
})
/** The section the bar is switched to (picked in the bar; OK leaves it): the tool stays its section while turned off or while erasing in it. */
const section = ref<Active>(null)
/** The section shown: the picked one, else a tool turned on elsewhere (a shortcut). */
const active = computed<Active>(() => section.value ?? liveTool.value)
/** Whether the section's own tool is on (its icon's background). */
const toolOn = computed(() => liveTool.value === active.value)
function turnOn(a: Active) {
  if (a === 'eraser') { if (!e.erasing.value) e.toggleEraser() }
  else if (a === 'blur' || a === 'crop') { if (e.regionTool.value !== a) e.toggleRegionTool(a) }
  else if (typeof a === 'number' && (e.mode.value !== a || e.erasing.value)) e.setMode(a)
}
function turnOff(a: Active) {
  if (e.erasing.value) e.toggleEraser()
  if ((a === 'blur' || a === 'crop') && e.regionTool.value === a) e.toggleRegionTool(a)
  else if (typeof a === 'number' && e.mode.value === a) e.setMode(a)
}
/** The section's icon: its tool off / on again (the section stays: OK leaves it). */
function toggleActiveTool() {
  const a = active.value
  section.value = a
  if (toolOn.value) turnOff(a)
  else turnOn(a)
}
/** The eraser inside a section: on / off on its own (never both on: turning one on turns the other off; off does not bring the tool back). */
function toggleSectionEraser() {
  section.value = active.value
  e.toggleEraser()
}
const activeTool = computed(() => TOOLS.find((t) => t.mode === active.value))
/** Tools with a settings dropdown (opened by its toggle, closed by default). */
const hasPanel = computed(() => active.value === 'blur' || [T.HIGHLIGHT, T.FREETEXT, T.INK].includes(active.value as number))
/** The signature section has no settings: its icon opens the saved / new signatures list. */
const hasList = computed(() => active.value === T.SIGNATURE)
/** The settings button's underline: the tool's current colour (none for tools without one). */
const activeColor = computed(() =>
  active.value === T.HIGHLIGHT ? e.params.highlightColor : active.value === T.FREETEXT ? e.params.freeTextColor : active.value === T.INK ? e.params.inkColor : '',
)
const isEditor = computed(() => typeof active.value === 'number')
const panelOpen = ref(false)
function pickTool(mode: number) {
  panelOpen.value = false
  section.value = mode
  // The image tool picks a picture and places it straight away.
  if (mode === T.STAMP) return e.addImage()
  // The signature tool is its panel (new / saved signatures): it opens with it.
  if (mode === T.SIGNATURE) {
    void e.managers.loadSignatures()
    panelOpen.value = true
  }
  turnOn(mode)
}
function pickEraser() {
  panelOpen.value = false
  section.value = 'eraser'
  turnOn('eraser')
}
// Crop and the blur overlay: drag on a page (usePdfRegionTools).
function pickRegionTool(kind: 'crop' | 'blur') {
  panelOpen.value = false
  section.value = kind
  turnOn(kind)
}
/** OK: leave the section, back to all the tools. */
function exitMode() {
  panelOpen.value = false
  const a = active.value
  section.value = null
  turnOff(a)
}

/** Esc: one step back - the open panel, then the section (back to all the tools). False on the main tools: the bar closes. A selected item is PDF.js's (Esc unselects it). */
function back(): boolean {
  if (e.states.hasSelectedEditor) return false
  if (panelOpen.value) {
    panelOpen.value = false
    return true
  }
  if (active.value === null) return false
  exitMode()
  return true
}
defineExpose({ back })

// The panel grows under the buttons; with no room below the window's edge it grows above them,
// the buttons staying where they are.
const panelAbove = ref(0)
async function fitPanel() {
  panelAbove.value = 0
  if (!panelOpen.value) return
  await nextTick()
  const el = bar.value
  if (!el) return
  const r = el.getBoundingClientRect()
  const row = el.querySelector('.bar-row')?.getBoundingClientRect()
  if (!row || r.bottom <= hostWindow.innerHeight) return
  const extra = r.height - row.height
  if (r.top - extra >= 0) panelAbove.value = extra
}
watch([panelOpen, active, pos], fitPanel, { deep: true })

// The panel is part of the bar (it grows under the buttons): clicks outside close it.
useDropdownClose(bar, () => (panelOpen.value = false), { enabled: panelOpen, fitToViewport: false })
watch(active, () => (panelOpen.value = panelOpen.value && (hasPanel.value || hasList.value)))

const num = (ev: Event) => Number((ev.target as HTMLInputElement).value)
const str = (ev: Event) => (ev.target as HTMLInputElement).value

</script>

<template>
  <span ref="anchor" class="edit-anchor" />
  <Teleport :to="hostWindow.document.body">
  <div
    ref="bar"
    class="pdf-edit-toolbar"
    :class="{ 'panel-above': panelAbove > 0 }"
    dir="rtl"
    :style="{ left: `${pos.x}px`, top: `${pos.y - panelAbove}px` }"
    v-on="dragHandlers"
  >
    <div class="bar-row">
    <span class="grip" :title="$t('bookView.toolbar.dragHint')"><IconReOrderDotsVertical20Regular /></span>
    <!-- All the tools; picking one switches the bar to that tool's section. -->
    <template v-if="active === null">
      <button v-for="tool in TOOLS" :key="tool.mode" :title="withKey($t(tool.title), tool.key)" @click="pickTool(tool.mode)">
        <component :is="tool.icon" />
      </button>
      <button :title="$t('pdfReader.edit.blurOverlay')" @click="pickRegionTool('blur')"><IconDrop20Regular /></button>
      <button :title="$t('pdfReader.edit.crop')" @click="pickRegionTool('crop')"><IconCrop20Regular /></button>
      <button :title="$t('pdfReader.edit.eraser')" @click="pickEraser"><IconEraser20Regular /></button>
      <button :disabled="!e.states.hasSomethingToUndo" :title="$t('pdfReader.edit.undo')" @click="e.undo"><IconArrowUndo20Regular /></button>
      <button :disabled="!e.states.hasSomethingToRedo" :title="$t('pdfReader.edit.redo')" @click="e.redo"><IconArrowRedo20Regular /></button>
    </template>
    <!-- One tool's section: OK, its settings dropdown, its actions (PDF.js's popup over an annotation is hidden: pdfReaderTheme.css). -->
    <template v-else>
      <button class="active" :title="$t('components.ok')" @click="exitMode"><IconCheckmark20Regular /></button>
      <!-- the section's tool: its icon (on / off), then its settings gear -->
      <button v-if="hasPanel && activeTool" :class="{ active: toolOn, on: toolOn }" :aria-pressed="toolOn" :title="$t(activeTool.title)" @click="toggleActiveTool"><component :is="activeTool.icon" /></button>
      <button v-else-if="active === 'blur'" :class="{ active: toolOn, on: toolOn }" :aria-pressed="toolOn" :title="$t('pdfReader.edit.blurOverlay')" @click="toggleActiveTool"><IconDrop20Regular /></button>
      <span v-if="hasPanel" class="tool">
        <button
          class="dropdown-toggle"
          :class="{ active: panelOpen }"
          :aria-expanded="panelOpen"
          :title="$t('pdfReader.more')"
          @click="panelOpen = !panelOpen"
        >
          <IconSettings20Regular />
          <span v-if="activeColor" class="color-line" :style="{ background: activeColor }" />
        </button>
      </span>
      <!-- image: its icon adds another picture -->
      <button v-else-if="active === T.STAMP" :title="$t('pdfReader.edit.addImage')" @click="e.addImage"><IconImage20Regular /></button>
      <button v-else-if="hasList && activeTool" :class="{ active: panelOpen, on: panelOpen }" :aria-expanded="panelOpen" :title="$t(activeTool.title)" @click="panelOpen = !panelOpen"><component :is="activeTool.icon" /></button>
      <button v-else-if="active === 'eraser'" :class="{ active: toolOn, on: toolOn }" :aria-pressed="toolOn" :title="$t('pdfReader.edit.eraser')" @click="toggleActiveTool"><IconEraser20Regular /></button>
      <button v-else-if="active === 'crop'" :class="{ active: toolOn, on: toolOn }" :aria-pressed="toolOn" :title="$t('pdfReader.edit.crop')" @click="toggleActiveTool"><IconCrop20Regular /></button>
      <template v-if="regions.pending.value">
      <button class="text-btn" :title="$t('pdfReader.edit.cropThisPage')" @click="regions.applyCrop(false)">{{ $t('pdfReader.edit.cropThisPageShort') }}</button>
      <button class="text-btn" :title="$t('pdfReader.edit.cropAllPages')" @click="regions.applyCrop(true)">{{ $t('pdfReader.edit.cropAllPagesShort') }}</button>
      </template>
      <button v-if="active !== 'eraser' && active !== 'crop' && active !== T.SIGNATURE" :class="{ active: e.erasing.value, on: e.erasing.value }" :aria-pressed="e.erasing.value" :title="$t('pdfReader.edit.eraser')" @click="toggleSectionEraser"><IconEraser20Regular /></button>
      <button :disabled="!e.states.hasSomethingToUndo" :title="$t('pdfReader.edit.undo')" @click="e.undo"><IconArrowUndo20Regular /></button>
      <button :disabled="!e.states.hasSomethingToRedo" :title="$t('pdfReader.edit.redo')" @click="e.redo"><IconArrowRedo20Regular /></button>
      <button :disabled="!e.states.hasSelectedEditor" :title="$t('pdfReader.edit.delete')" @click="e.deleteSelected"><IconDelete20Regular /></button>
      <!-- what PDF.js's popup over a picture / signature had: its alt text / description -->
      <button v-if="active === T.STAMP" :disabled="!e.states.hasSelectedEditor" :title="$t('pdfReader.edit.altText')" @click="e.managers.describeSelected"><IconImageAltText20Regular /></button>
      <button v-if="active === T.SIGNATURE" :disabled="!e.states.hasSelectedEditor" :title="$t('pdfReader.edit.signature.editDescription')" @click="e.managers.describeSelected"><IconTextDescription20Regular /></button>
      <button v-if="isEditor" :disabled="!e.states.hasSelectedEditor" :title="$t('pdfReader.edit.comment.title')" @click="e.commentSelected"><IconCommentAdd20Regular /></button>
    </template>
    </div>
      <div v-if="panelOpen && (hasPanel || hasList)" class="params-panel" @pointerdown.stop>
        <template v-if="active === T.FREETEXT">
          <div class="param-row">
            <span class="param-label">{{ $t('pdfReader.edit.color') }}</span>
            <input type="color" class="param-color" :value="e.params.freeTextColor" @input="e.setFreeTextColor(str($event))" />
          </div>
          <div class="param-row">
            <span class="param-label">{{ $t('pdfReader.edit.size') }}</span>
            <input type="range" min="5" max="100" step="1" :value="e.params.freeTextSize" @input="e.setFreeTextSize(num($event))" />
          </div>
        </template>
        <template v-else-if="active === T.HIGHLIGHT">
          <div class="param-row">
            <span class="param-label">{{ $t('pdfReader.edit.highlightColor') }}</span>
            <div class="swatches">
              <button
                v-for="(hex, name) in HIGHLIGHT_COLORS"
                :key="name"
                class="swatch"
                :class="{ chosen: e.params.highlightColor.toLowerCase() === hex.toLowerCase() }"
                :style="{ '--swatch': hex }"
                :title="$t(`pdfReader.edit.colors.${name}`)"
                @click="e.setHighlightColor(hex)"
              />
            </div>
          </div>
          <div class="param-row">
            <span class="param-label">{{ $t('pdfReader.edit.thickness') }}</span>
            <input type="range" min="8" max="24" step="1" :value="e.params.highlightThickness" @input="e.setHighlightThickness(num($event))" />
          </div>
          <label class="param-row param-switch">
            <span class="param-label">{{ $t('pdfReader.edit.showAll') }}</span>
            <input type="checkbox" role="switch" :checked="e.params.highlightShowAll" @change="e.setHighlightShowAll(($event.target as HTMLInputElement).checked)" />
          </label>
        </template>
        <template v-else-if="active === T.SIGNATURE">
          <!-- As PDF.js's signature panel: saved signatures to place, and a new one. -->
          <div v-if="e.managers.saved.value.length" class="param-row">
            <span class="param-label">{{ $t('pdfReader.edit.signature.saved') }}</span>
            <div v-for="sig in e.managers.saved.value" :key="sig.uuid" class="saved-sig">
              <button class="saved-sig-place" :title="sig.description" @click="e.managers.placeSignature(sig)">
                <svg :viewBox="sig.viewBox" preserveAspectRatio="xMidYMid meet" :class="{ contours: sig.lines.areContours }"><path :d="sig.path" /></svg>
                <span class="saved-sig-desc">{{ sig.description }}</span>
              </button>
              <button class="saved-sig-delete" :title="$t('pdfReader.edit.signature.deleteSaved')" @click="e.managers.deleteSignature(sig.uuid)"><IconDelete20Regular /></button>
            </div>
          </div>
          <button class="param-action new-sig" @click="e.newSignature"><IconAdd16Regular />{{ $t('pdfReader.edit.signature.new') }}</button>
        </template>
        <template v-else-if="active === T.INK">
          <div class="param-row">
            <span class="param-label">{{ $t('pdfReader.edit.color') }}</span>
            <input type="color" class="param-color" :value="e.params.inkColor" @input="e.setInkColor(str($event))" />
          </div>
          <div class="param-row">
            <span class="param-label">{{ $t('pdfReader.edit.thickness') }}</span>
            <input type="range" min="1" max="20" step="1" :value="e.params.inkThickness" @input="e.setInkThickness(num($event))" />
          </div>
          <div class="param-row">
            <span class="param-label">{{ $t('pdfReader.edit.opacity') }}</span>
            <input type="range" min="0.05" max="1" step="0.05" :value="e.params.inkOpacity" @input="e.setInkOpacity(num($event))" />
          </div>
        </template>
          <template v-if="active === 'blur'">
        <div class="param-row">
          <span class="param-label">{{ $t('pdfReader.edit.blurRadius') }}</span>
          <input type="range" min="4" max="80" step="1" :value="e.params.blurRadius" @input="e.setBlurRadius(num($event))" />
        </div>
        <div class="param-row">
          <span class="param-label">{{ $t('pdfReader.edit.blurStrength') }}</span>
          <input type="range" min="1" max="24" step="1" :value="e.params.blurStrength" @input="e.setBlurStrength(num($event))" />
        </div>
          </template>
        </div>
  </div>
  </Teleport>
</template>

<style scoped>
.edit-anchor {
  display: none;
}
.pdf-edit-toolbar {
  /* small buttons: a compact floating palette */
  --toolbar-button-size: 26px;
  position: fixed;
  z-index: 9000;
  display: flex;
  flex-direction: column;
  padding: 2px;
  background: var(--bg-toolbar);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.18);
  cursor: grab;
  touch-action: none;
  user-select: none;
}
.pdf-edit-toolbar.panel-above {
  flex-direction: column-reverse;
}
.bar-row {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 1px;
}
.grip {
  display: flex;
  align-items: center;
  height: var(--toolbar-button-size);
  opacity: 0.6;
  cursor: grab;
}
.grip svg {
  width: 14px;
  height: 14px;
}
button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--toolbar-button-size);
  height: var(--toolbar-button-size);
  padding: 4px;
  border-radius: 4px;
  flex-shrink: 0;
}
button svg {
  width: 14px;
  height: 14px;
}
button.text-btn {
  width: auto;
  padding: 4px 8px;
  font-size: 12px;
}
button.active {
  color: var(--accent-color);
}
button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
button.dropdown-toggle {
  position: relative;
}
.color-line {
  position: absolute;
  left: 5px;
  right: 5px;
  bottom: 2px;
  height: 3px;
  border-radius: 2px;
  box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.35);
}
button.dropdown-toggle.active {
  background: var(--control-bg-hover);
}
/* a section's tool icon while its mode is on */
button.on {
  background: var(--control-bg-hover);
}
.swatch {
  width: 18px;
  height: 18px;
  padding: 0;
  margin: 0 2px;
  border-radius: 50%;
  background: var(--swatch);
  border: 1px solid var(--border-color);
}
.swatch.chosen {
  outline: 2px solid var(--accent-color);
  outline-offset: 1px;
}

/* The settings panel under a tool button: PDF.js's editorParamsToolbar layout in the app's look. */
.tool {
  position: relative;
  display: flex;
  align-items: center;
}
.params-panel {
  /* part of the bar: it grows under the buttons, in the bar's own box */
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 8px 10px 10px;
  cursor: default;
  font-size: 12px;
  color: var(--text-primary);
}
.param-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.param-row input[type='range'] {
  width: 100%;
}
.param-label {
  font-weight: 600;
}
.param-color {
  width: 100%;
  height: 24px;
  padding: 0;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: none;
}
.swatches {
  display: flex;
  gap: 6px;
}
.param-switch {
  flex-direction: row;
  justify-content: space-between;
  align-items: center;
}
.param-action {
  width: 100%;
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--control-bg);
  color: var(--text-primary);
}
.new-sig {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
}
.saved-sig {
  display: flex;
  align-items: stretch;
  gap: 2px;
}
.saved-sig-place {
  flex: 1;
  width: auto;
  height: 44px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 6px;
  border: 1px solid var(--border-color);
  background: #fff;
  color: #000;
}
.saved-sig-place svg {
  width: 72px;
  height: 34px;
}
.saved-sig-place path {
  fill: none;
  stroke: #000;
  stroke-width: 1.5px;
  vector-effect: non-scaling-stroke;
}
.saved-sig-place svg.contours path {
  fill: #000;
  stroke: none;
}
.saved-sig-desc {
  max-width: 110px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
}
.saved-sig-delete {
  height: 44px;
}
.param-action:hover {
  background: var(--control-bg-hover);
}
</style>
