<script setup lang="ts">
/** One icon button of the context menu's pinned row. */
defineProps<{
  icon: import('vue').Component
  label: string
  /** Tooltip; the label when not given. */
  tooltip?: string
  /** Its panel is open. */
  open?: boolean
  disabled?: boolean
}>()
</script>

<template>
  <button type="button" class="selection-bar-button" :class="{ open }" :title="tooltip ?? label" :aria-label="label" :disabled="disabled">
    <component :is="icon" />
  </button>
</template>

<style scoped>
.selection-bar-button {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
}
.selection-bar-button svg {
  width: 14px;
  height: 14px;
}
/* ContextMenu's row hover/press tints. */
.selection-bar-button:hover,
.selection-bar-button.open {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
.selection-bar-button:active {
  background: color-mix(in srgb, var(--text-primary) 13%, transparent);
}
.selection-bar-button:disabled {
  opacity: 0.45;
  cursor: default;
  background: none;
}
</style>
