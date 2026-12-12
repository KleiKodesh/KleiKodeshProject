<script setup lang="ts">
/**
 * A colour palette inside a ContextMenu row (the formatting bar's text colour and highlight): a first row for
 * "Automatic" / "No highlight", then a grid of swatches, the current one ringed. Keeps the focus in the text
 * (mousedown.prevent, as ContextMenu's own rows); emits close after a pick (ContextMenu hides on it).
 */
export interface SwatchChoice {
  value: string
  /** CSS colour; null = the "none / automatic" row. */
  css: string | null
  label: string
}
defineProps<{
  choices: SwatchChoice[]
  current: string | null
  onPick: (value: string) => void
}>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <div class="swatch-grid-menu" @mousedown.prevent>
    <template v-for="choice in choices" :key="choice.value">
      <button
        v-if="choice.css === null"
        class="swatch-none"
        :class="{ current: current === choice.value }"
        @click="onPick(choice.value); emit('close')"
      >
        <span class="swatch-none-chip" />
        <span>{{ choice.label }}</span>
      </button>
    </template>
    <div class="swatch-grid" role="listbox">
      <button
        v-for="choice in choices.filter((c) => c.css !== null)"
        :key="choice.value"
        class="swatch"
        role="option"
        :aria-selected="current === choice.value"
        :class="{ current: current === choice.value }"
        :style="{ background: choice.css! }"
        :title="choice.label"
        :aria-label="choice.label"
        @click="onPick(choice.value); emit('close')"
      />
    </div>
  </div>
</template>

<style scoped>
.swatch-grid-menu {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 4px var(--context-menu-row-padding-inline, 8px) 6px;
}
.swatch-none {
  display: flex;
  align-items: center;
  gap: 8px;
  height: var(--context-menu-row-height, 28px);
  padding: 0 6px;
  border-radius: 4px;
  font-size: 12px;
  color: var(--text-primary);
}
.swatch-none.current {
  background: color-mix(in srgb, var(--accent-color) 14%, transparent);
}
.swatch-none-chip {
  width: 16px;
  height: 16px;
  border-radius: 3px;
  border: 1px solid var(--border-color);
  background: linear-gradient(to top left, transparent calc(50% - 1px), #d13438 50%, transparent calc(50% + 1px));
}
.swatch-grid {
  display: grid;
  grid-template-columns: repeat(6, 20px);
  gap: 4px;
}
.swatch {
  width: 20px;
  height: 20px;
  padding: 0;
  border-radius: 3px;
  border: 1px solid color-mix(in srgb, var(--text-primary) 18%, transparent);
  transition: transform 120ms;
}
.swatch:hover {
  transform: scale(1.12);
}
.swatch.current {
  outline: 2px solid var(--accent-color);
  outline-offset: 1px;
}
</style>
