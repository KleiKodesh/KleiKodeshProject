<script setup lang="ts">
/**
 * A thin indeterminate loading bar along the top edge of its positioned parent - the look
 * of the PDF viewer's load bar. It never takes space and never blocks input, and it
 * appears only after `delayMs`, so a fast load (the usual case) shows nothing at all
 * instead of a flash. Mount it with `v-if` while something is loading.
 */
withDefaults(defineProps<{
  /** Accessible name of the bar. */
  label: string
  /** How long a load must last before the bar shows: a load that finishes sooner feels instant and shows nothing. */
  delayMs?: number
}>(), { delayMs: 250 })
</script>

<template>
  <div class="top-progress" role="progressbar" :aria-label="label" :style="{ '--top-progress-delay': `${delayMs}ms` }">
    <div class="top-progress-fill" />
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
  width: 30%;
  background: var(--accent-color, #0078d4);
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
