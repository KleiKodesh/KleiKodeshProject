<script setup lang="ts">
/**
 * The "custom paper colour" row at the foot of the paper dropdowns (Pages view and PDF toolbar):
 * a colour swatch input with its label. `pick` fires as the colour changes (live).
 */
import { IconColor20Regular } from '@iconify-prerendered/vue-fluent'
defineProps<{ color: string; label: string; active?: boolean }>()
const emit = defineEmits<{ pick: [color: string] }>()
</script>

<template>
  <label class="paper-color-row" :class="{ active }">
    <IconColor20Regular class="paper-color-icon" :style="{ color }" />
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
.paper-color-row {
  position: relative;
}
.paper-color-icon {
  flex: none;
  width: 20px;
  height: 20px;
}
/* the real picker stays, invisible, over the whole row */
.paper-color-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}
</style>
