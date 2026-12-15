<script setup lang="ts">
import { computed } from 'vue'
import { fileActions } from './fileActions'
import type { LocalFileItem } from './bookCatalogTree'

// A computer file's actions on its tile: a column in the tile's corner, on hover or keyboard highlight.
// Spans, not buttons: the tile itself is a <button>, and buttons cannot nest. The tile carries `file-row`.
const props = defineProps<{ file: LocalFileItem; active: boolean }>()
const actions = computed(() => fileActions(props.file.path))
</script>

<template>
  <span class="tile-actions" :class="{ 'is-active': active }">
    <span
      v-for="action in actions"
      :key="action.key"
      class="tile-action"
      role="button"
      :title="action.title"
      @mousedown.prevent.stop
      @auxclick.stop
      @click.stop="action.run()"
    >
      <component :is="action.icon" />
    </span>
  </span>
</template>

<style scoped>
.tile-actions {
  position: absolute;
  top: 0;
  inset-inline-end: -2px;
  z-index: 3;
  display: flex;
  flex-direction: column;
  gap: 2px;
  opacity: 0;
  pointer-events: none;
}
.file-row:hover .tile-actions,
.tile-actions.is-active {
  opacity: 1;
  pointer-events: auto;
}
.tile-action {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1px solid var(--border-color);
  background: var(--bg-primary);
  color: var(--text-secondary);
  font-size: 12px;
}
/* The theme pins svg colour, so inherit the button's. */
.tile-action svg {
  color: inherit;
}
.tile-action:hover {
  color: var(--accent-color);
}
</style>
