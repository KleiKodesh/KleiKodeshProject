<script setup lang="ts">
/** One ribbon group, as Word's: its controls in a row, its label under them, a line after it. */
defineProps<{ label: string }>()
</script>

<template>
  <div class="fdv-ribbon-group" role="group" :aria-label="label">
    <div class="fdv-ribbon-group-body"><slot /></div>
    <div class="fdv-ribbon-group-label">{{ label }}</div>
  </div>
</template>

<style scoped>
.fdv-ribbon-group {
  display: flex;
  flex-direction: column;
  align-items: center;
  flex-shrink: 0;
  padding-inline: 4px 8px;
  margin-inline-end: 6px;
  border-inline-end: 1px solid var(--border-color);
}
.fdv-ribbon-group-body {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: 1;
}
.fdv-ribbon-group-label {
  font-size: 10.5px;
  line-height: 14px;
  opacity: 0.7;
  white-space: nowrap;
}
</style>
