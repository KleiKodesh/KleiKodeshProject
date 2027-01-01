<script setup lang="ts">
import { EDGES, type Edge } from './usePickerFrame'

/** The dialog's edges and corners, to size it by. Mostly outside the frame, as in Windows, so that they do not lie over the scrollbars. */
const emit = defineEmits<{ grab: [Edge, PointerEvent] }>()
</script>

<template>
  <div class="edges">
    <i v-for="edge in EDGES" :key="edge" :class="edge" @pointerdown.prevent="emit('grab', edge, $event)" @contextmenu.prevent.stop />
  </div>
</template>

<style scoped>
.edges {
  position: fixed;
  z-index: 901;
  pointer-events: none;
}
.edges i {
  position: absolute;
  inset: -6px;
  pointer-events: auto;
  touch-action: none;
  app-region: no-drag;
}
.edges .n,
.edges .s {
  height: 8px;
  cursor: ns-resize;
}
.edges .w,
.edges .e {
  width: 8px;
  cursor: ew-resize;
}
.edges :is(.nw, .ne, .sw, .se) {
  width: 11px;
  height: 11px;
}
.edges :is(.nw, .se) {
  cursor: nwse-resize;
}
.edges :is(.ne, .sw) {
  cursor: nesw-resize;
}
.edges :is(.s, .sw, .se) {
  top: auto;
}
.edges :is(.e, .ne, .se) {
  left: auto;
}
.edges :is(.n, .nw, .ne) {
  bottom: auto;
}
.edges :is(.w, .nw, .sw) {
  right: auto;
}
</style>
