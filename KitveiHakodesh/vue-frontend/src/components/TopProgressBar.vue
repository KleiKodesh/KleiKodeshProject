<script setup lang="ts">
import { computed } from 'vue'

/**
 * A thin loading bar along the top edge of its positioned parent. It never takes space and
 * never blocks input. Without `percent` it slides (indeterminate); with one it fills.
 * It appears only after `delayMs`, so a fast load (the usual case) shows nothing at all
 * instead of a flash. Mount it with `v-if` while something is loading. In right-to-left
 * mode the indeterminate bar runs from the right edge to the left.
 */
const props = withDefaults(defineProps<{
  /** Accessible name of the bar. */
  label: string
  /** How long a load must last before the bar shows: a load that finishes sooner feels instant and shows nothing. */
  delayMs?: number
  /** 0-100 when the progress is known; omit (or NaN) while it is not. */
  percent?: number
  /** Hover text. */
  title?: string
}>(), { delayMs: 250 })

const isDeterminate = computed(() => props.percent != null && !Number.isNaN(props.percent))
/** The known progress, held to 0-100. */
const clampedPercent = computed(() => Math.min(100, Math.max(0, props.percent ?? 0)))
</script>

<template>
  <div
    class="top-progress"
    :class="{ indeterminate: !isDeterminate }"
    role="progressbar"
    :aria-label="label"
    :aria-valuemin="isDeterminate ? 0 : undefined"
    :aria-valuemax="isDeterminate ? 100 : undefined"
    :aria-valuenow="isDeterminate ? Math.round(clampedPercent) : undefined"
    :title="title"
    :style="{ '--top-progress-delay': `${delayMs}ms` }"
  >
    <div class="top-progress-fill" :style="isDeterminate ? { width: `${clampedPercent}%` } : undefined" />
  </div>
</template>

<style scoped>
.top-progress {
  position: absolute;
  top: 0;
  inset-inline: 0;
  height: 3px;
  overflow: hidden;
  z-index: 5;
  pointer-events: none;
  /* Hidden until the delay has passed (pure CSS: nothing to time in script). */
  opacity: 0;
  animation: top-progress-appear 0s linear var(--top-progress-delay) forwards;
}
.top-progress:dir(rtl) {
  --slide-dir: -1; /* the bar runs from the right edge to the left */
}
.top-progress-fill {
  height: 100%;
  width: 0;
  background: var(--accent-color, #0078d4);
  transition: width 150ms linear;
}
.top-progress.indeterminate .top-progress-fill {
  width: 30%;
  transition: none;
  animation: top-progress-slide 1.2s ease-in-out infinite;
}
@keyframes top-progress-appear {
  to { opacity: 1; }
}
@keyframes top-progress-slide {
  from { transform: translateX(calc(var(--slide-dir, 1) * -100%)); }
  to { transform: translateX(calc(var(--slide-dir, 1) * 340%)); }
}
</style>
