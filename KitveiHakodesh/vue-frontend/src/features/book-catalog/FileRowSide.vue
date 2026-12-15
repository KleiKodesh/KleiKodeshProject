<script setup lang="ts">
import { computed } from 'vue'
import { formatHebrewDay } from '@/utils/hebrewDateTime'
import { fileActions } from './fileActions'
import type { LocalFileItem } from './bookCatalogTree'

// The end of a computer file's row: its modified date (Hebrew), and on hover or keyboard highlight
// the file actions in the date's place, so the title keeps its width in a narrow pane.
// The row sets `active` for its keyboard highlight and carries the `file-row` class for the hover.
const props = defineProps<{ file: LocalFileItem; active: boolean }>()
const actions = computed(() => fileActions(props.file.path))
const date = computed(() => formatHebrewDay(props.file.modifiedDate))
</script>

<template>
  <span class="file-side" :class="{ 'is-active': active }">
    <span v-if="date" class="file-date">{{ date }}</span>
    <span class="file-actions">
      <button
        v-for="action in actions"
        :key="action.key"
        type="button"
        class="file-action"
        tabindex="-1"
        :title="action.title"
        @mousedown.prevent.stop
        @auxclick.stop
        @click.stop="action.run()"
      >
        <component :is="action.icon" />
      </button>
    </span>
  </span>
</template>

<style scoped>
/* Date and actions share one cell: the wider of the two sets the width, so nothing moves on hover. */
.file-side {
  display: grid;
  align-items: center;
  justify-items: end;
  flex-shrink: 0;
  margin-inline-start: auto;
}
.file-date,
.file-actions {
  grid-area: 1 / 1;
}
.file-date {
  font-size: 10px;
  line-height: 1.5;
  color: var(--text-secondary);
  background: color-mix(in srgb, var(--bg-secondary) 90%, transparent);
  border: 1px solid var(--border-color);
  border-radius: 999px;
  padding: 0 6px;
  white-space: nowrap;
}
.file-actions {
  display: flex;
  opacity: 0;
  pointer-events: none;
}
.file-row:hover .file-actions,
.is-active .file-actions {
  opacity: 1;
  pointer-events: auto;
}
.file-row:hover .file-date,
.is-active .file-date {
  visibility: hidden;
}
.file-action {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: 4px;
  color: var(--text-secondary);
}
.file-action svg {
  width: 16px;
  height: 16px;
  color: inherit;
}
.file-action:hover {
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
  color: var(--accent-color);
}
</style>
