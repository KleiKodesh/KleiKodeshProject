<script setup lang="ts">
/** A sheet of paper (folded corner) filled with the app theme's colour, or with white: the Pages view's paper choice. */
defineProps<{ white?: boolean }>()
</script>

<template>
  <svg viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true">
    <!-- inline style: a toolbar / menu rule that sets `fill: currentColor` on icons must not repaint the sheet -->
    <path
      d="M4 1.5h5.5L13 5v9a.5.5 0 0 1-.5.5h-8.5a.5.5 0 0 1-.5-.5v-12a.5.5 0 0 1 .5-.5z"
      :style="{ fill: white ? '#fff' : 'var(--bg-primary)', stroke: 'currentColor', strokeWidth: 1, strokeLinejoin: 'round' }"
    />
    <path d="M9.5 1.5V5H13" :style="{ fill: 'none', stroke: 'currentColor', strokeWidth: 1, strokeLinejoin: 'round' }" />
  </svg>
</template>
