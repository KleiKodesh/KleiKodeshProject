<script setup lang="ts">
/**
 * The "custom paper colour" row at the foot of the paper dropdowns (Pages view and PDF toolbar):
 * a colour swatch input with its label. `pick` fires as the colour changes (live).
 */
defineProps<{ color: string; label: string; active?: boolean }>()
const emit = defineEmits<{ pick: [color: string] }>()
</script>

<template>
  <label class="paper-color-row" :class="{ active }">
    <input class="paper-color-input" type="color" :value="color" @input="emit('pick', ($event.target as HTMLInputElement).value)" />
    <span>{{ label }}</span>
  </label>
</template>

<style scoped>
.paper-color-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  cursor: pointer;
  font-size: 13px;
  color: var(--text-primary);
  white-space: nowrap;
}
.paper-color-row:hover,
.paper-color-row.active {
  background: var(--hover-bg);
}
.paper-color-input {
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: none;
  cursor: pointer;
}
</style>
