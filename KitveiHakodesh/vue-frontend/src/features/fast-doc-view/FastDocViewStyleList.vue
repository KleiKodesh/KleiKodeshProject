<script setup lang="ts">
/**
 * The formatting bar's paragraph-style menu inside a ContextMenu row: each style drawn in its own size and weight
 * (as Word's style gallery), with its keys at the row's end; the current style marked. Keeps the focus in the text.
 */
import type { FastDocViewParagraphStyleId } from '@/webview-host/notebooksApi'

export interface StyleChoice {
  value: FastDocViewParagraphStyleId
  label: string
  keys: string
}
defineProps<{
  choices: StyleChoice[]
  current: FastDocViewParagraphStyleId
  onPick: (value: FastDocViewParagraphStyleId) => void
}>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <div class="style-list" role="listbox" @mousedown.prevent>
    <button
      v-for="choice in choices"
      :key="choice.value"
      class="style-row"
      role="option"
      :aria-selected="current === choice.value"
      :class="[`style-${choice.value}`, { current: current === choice.value }]"
      @click="onPick(choice.value); emit('close')"
    >
      <span class="style-label">{{ choice.label }}</span>
      <span v-if="choice.keys" class="style-keys">{{ choice.keys }}</span>
    </button>
  </div>
</template>

<style scoped>
.style-list {
  display: flex;
  flex-direction: column;
  min-width: 220px;
  padding: 2px 4px;
}
.style-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 32px;
  padding: 4px 10px;
  border-radius: 4px;
  border-inline-start: 3px solid transparent;
  color: var(--text-primary);
  text-align: start;
}
.style-row.current {
  background: color-mix(in srgb, var(--accent-color) 14%, transparent);
  border-inline-start-color: var(--accent-color);
}
.style-label {
  line-height: 1.2;
}
.style-Normal .style-label { font-size: 13px; }
.style-Heading1 .style-label { font-size: 20px; font-weight: 700; }
.style-Heading2 .style-label { font-size: 17px; font-weight: 700; }
.style-Heading3 .style-label { font-size: 15px; font-weight: 600; }
.style-keys {
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
}
</style>
