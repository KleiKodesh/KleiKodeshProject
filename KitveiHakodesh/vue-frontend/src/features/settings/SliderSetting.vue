<script setup lang="ts">
import { computed, ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import HintIcon from '@/components/HintIcon.vue'
import { useSettingsCardStyle } from './settingsCardStyle'

const props = defineProps<{
  label: string
  modelValue: number
  min: number
  max: number
  step: number
  suffix?: string
  hint?: string
  formatValue?: (value: number) => string
  /**
   * For a slider whose value re-lays-out the page under it (the app zoom): while dragging,
   * the control lifts into a floating copy outside #app that undoes the page zoom, so it stays
   * put and the same size on screen while the page resizes behind it.
   */
  floatWhileDragging?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [number] }>()

// Settings page: Edge-style row (text | slider + value). Setup wizard: stacked.
const cardStyle = useSettingsCardStyle()

const display = computed(() => {
  if (props.formatValue) return props.formatValue(props.modelValue)
  return props.suffix ? `${props.modelValue}${props.suffix}` : props.modelValue
})

// Filled part of the Fluent track, as a percentage for the CSS gradient.
const fill = computed(() => {
  const span = props.max - props.min
  return span > 0 ? ((props.modelValue - props.min) / span) * 100 : 0
})

function onInput(e: Event) {
  emit('update:modelValue', Number((e.target as HTMLInputElement).value))
}

// ── Floating while dragging ──────────────────────────────────────────────────
const hostWindow = useHostWindow()
const controlRef = ref<HTMLElement | null>(null)
const floatRangeRef = ref<HTMLInputElement | null>(null)
/** Screen rect of the control when the drag began; null when not dragging. */
const floatRect = ref<{ top: number; left: number; width: number; height: number } | null>(null)
let rtl = false
// Dragging changes the page zoom, and with it the size of a CSS pixel: the drag is measured in device
// pixels against the track as it was when it began, so the zoom never feeds back into the value.
const pixelRatio = () => hostWindow.devicePixelRatio || 1
let startRatio = 1
let track: { left: number; width: number } | null = null
/** Undoes the zoom made since the drag began. */
const floatZoom = ref(1)
useEventListener(hostWindow, 'resize', () => {
  if (floatRect.value) floatZoom.value = startRatio / pixelRatio()
})

function valueAt(pointerX: number): number {
  if (!track || track.width === 0) return props.modelValue
  const thumb = 20 * startRatio // the thumb's width: its centre travels the track minus one thumb
  let ratio = (pointerX - track.left - thumb / 2) / (track.width - thumb)
  ratio = Math.min(1, Math.max(0, ratio))
  if (rtl) ratio = 1 - ratio
  const raw = props.min + ratio * (props.max - props.min)
  const stepped = Math.round((raw - props.min) / props.step) * props.step + props.min
  // Round away float noise (0.1 + 0.05 ...) to the step's decimals.
  const decimals = (String(props.step).split('.')[1] ?? '').length
  return Number(Math.min(props.max, Math.max(props.min, stepped)).toFixed(decimals))
}

function onPointerDown(e: PointerEvent) {
  if (!props.floatWhileDragging || props.disabled || e.button !== 0) return
  const control = controlRef.value
  if (!control) return
  e.preventDefault()
  startRatio = pixelRatio()
  floatZoom.value = 1
  track = null
  // Viewport rect: the floating copy, outside #app, sits exactly here.
  const r = control.getBoundingClientRect()
  floatRect.value = { top: r.top, left: r.left, width: r.width, height: r.height }
  rtl = hostWindow.getComputedStyle(control).direction === 'rtl'
  // The copy renders on the next frame; measure its track then.
  hostWindow.requestAnimationFrame(() => {
    const box = floatRangeRef.value?.getBoundingClientRect()
    if (!box) return
    track = { left: box.left * startRatio, width: box.width * startRatio }
    const v = valueAt(e.clientX * startRatio)
    if (v !== props.modelValue) emit('update:modelValue', v)
  })
}

useEventListener(hostWindow, 'pointermove', (e: PointerEvent) => {
  if (!floatRect.value) return
  const v = valueAt(e.clientX * pixelRatio())
  if (v !== props.modelValue) emit('update:modelValue', v)
})
function endFloat() {
  floatRect.value = null
}
useEventListener(hostWindow, 'pointerup', endFloat)
useEventListener(hostWindow, 'pointercancel', endFloat)
useEventListener(hostWindow, 'blur', endFloat)
</script>

<template>
  <div v-if="cardStyle" class="setting-row-item card-slider" :class="{ 'is-disabled': disabled }">
    <div class="card-slider-text">
      <label class="setting-label">{{ label }}</label>
      <span v-if="hint" class="card-slider-hint">{{ hint }}</span>
    </div>
    <div
      ref="controlRef"
      class="card-slider-control"
      :class="{ lifted: floatRect }"
      @pointerdown="onPointerDown"
    >
      <input
        type="range"
        class="fluent-range"
        :name="label" :aria-label="label"
        :value="modelValue"
        :min="min"
        :max="max"
        :step="step"
        :disabled="disabled"
        :style="{ '--fill': `${fill}%` }"
        @input="onInput"
      />
      <span class="card-slider-value">{{ display }}</span>
    </div>
    <Teleport v-if="floatRect" :to="hostWindow.document.body">
      <!-- Light scrim over the whole app while dragging: the page still shows through
           so the new size can be judged, and stray clicks cannot reach it. -->
      <div class="floating-slider-scrim app-overlay-area" />
      <div
        class="card-slider-control floating-slider"
        :style="{
          top: `${floatRect.top}px`,
          left: `${floatRect.left}px`,
          width: `${floatRect.width}px`,
          height: `${floatRect.height}px`,
          zoom: floatZoom,
        }"
      >
        <input
          ref="floatRangeRef"
          type="range"
          class="fluent-range dragging"
          tabindex="-1"
          :value="modelValue"
          :min="min"
          :max="max"
          :step="step"
          :style="{ '--fill': `${fill}%` }"
        />
        <span class="card-slider-value">{{ display }}</span>
      </div>
    </Teleport>
  </div>

  <div v-else class="setting-row setting-row-item" :class="{ 'is-disabled': disabled }">
    <div class="setting-header">
      <label class="setting-label">{{ label }}<HintIcon v-if="hint" :hint="hint" /></label>
      <span class="value">{{ display }}</span>
    </div>
    <input
      type="range"
      :name="label" :aria-label="label"
      :value="modelValue"
      :min="min"
      :max="max"
      :step="step"
      :disabled="disabled"
      @input="onInput"
    />
  </div>
</template>

<style scoped>
.is-disabled {
  opacity: 0.4;
}
.is-disabled input {
  pointer-events: none;
}

/* ── Settings page ── */
.card-slider {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 24px;
}
.card-slider-text {
  /* beside the slider the text takes the spare room; once the slider wraps under it,
     the slider (flex-grow 1) fills the whole width */
  flex: 999 1 240px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.card-slider .setting-label {
  font-size: 14px;
  line-height: 20px;
  color: var(--text-primary);
}
.card-slider-hint {
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary);
}
.card-slider-control {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1 1 280px;
  min-width: 200px;
}
/* While dragging, the in-page control keeps its space but is hidden; the floating copy
   (teleported to <body>, outside #app) is what the user sees and drags. */
.card-slider-control.lifted {
  visibility: hidden;
}
.floating-slider-scrim {
  z-index: 9999;
  background: rgba(0, 0, 0, 0.28);
  cursor: grabbing;
  animation: floating-slider-scrim-in 150ms ease;
}
@keyframes floating-slider-scrim-in {
  from { opacity: 0; }
}
.floating-slider {
  position: fixed;
  z-index: 10000;
  box-sizing: border-box;
  padding-inline: 8px;
  margin-inline: -8px;
  border-radius: 8px;
  background: var(--bg-secondary);
  box-shadow: 0 8px 16px rgba(0, 0, 0, 0.14), 0 0 2px rgba(0, 0, 0, 0.12);
  cursor: grabbing;
  user-select: none;
}
.floating-slider .fluent-range {
  pointer-events: none;
}
.floating-slider .fluent-range::-webkit-slider-thumb {
  transform: scale(0.94);
}
.card-slider-value {
  min-width: 44px;
  font-size: 13px;
  color: var(--text-secondary);
  text-align: end;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

/* Soft slider: a thick rounded track in the chips' soft grey, a pale accent fill up to the
   thumb, and a flat accent thumb (no ring, no shadow). Direction-aware: fills from the start side. */
.fluent-range {
  flex: 1;
  min-width: 0;
  height: 20px;
  margin: 0;
  background: transparent;
  appearance: none;
  cursor: pointer;
}
.fluent-range::-webkit-slider-runnable-track {
  height: 6px;
  border-radius: 3px;
  background: linear-gradient(
    to right,
    color-mix(in srgb, var(--accent-color) 45%, transparent) var(--fill),
    color-mix(in srgb, var(--text-primary) 12%, transparent) var(--fill)
  );
}
.fluent-range:dir(rtl)::-webkit-slider-runnable-track {
  background: linear-gradient(
    to left,
    color-mix(in srgb, var(--accent-color) 45%, transparent) var(--fill),
    color-mix(in srgb, var(--text-primary) 12%, transparent) var(--fill)
  );
}
.fluent-range::-webkit-slider-thumb {
  appearance: none;
  width: 16px;
  height: 16px;
  margin-top: -5px;
  border-radius: 50%;
  background: var(--accent-color);
  border: none;
  box-shadow: none;
  transition: transform 100ms ease;
}
.fluent-range:hover::-webkit-slider-thumb {
  transform: scale(1.12);
}
.fluent-range:active::-webkit-slider-thumb {
  transform: scale(0.94);
}
.fluent-range:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: 2px;
  border-radius: 4px;
}

/* ── Setup wizard ── */
.setting-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 10px;
}
.setting-header {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}
:where(.setting-row .setting-label) {
  font-size: 11px;
  color: var(--text-secondary);
}
.setting-row .setting-label {
  display: flex;
  align-items: center;
  gap: 4px;
}
.value {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.setting-row input[type='range'] {
  width: 100%;
  accent-color: var(--accent-color);
}
</style>
