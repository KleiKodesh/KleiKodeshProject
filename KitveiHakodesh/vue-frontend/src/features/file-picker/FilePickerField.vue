<script setup lang="ts">
/** The frame of a field, as Windows draws it: a text field with a button in it (`.in-field`), or a button that looks so. */
withDefaults(defineProps<{ as?: 'div' | 'button' }>(), { as: 'div' })
</script>

<template>
  <component :is="as" class="field"><slot /></component>
</template>

<style scoped>
.field {
  position: relative;
  display: flex;
  align-items: center;
  height: 24px;
  box-sizing: border-box;
  min-width: 0;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--input-bg);
}
.field:focus-within {
  border-color: var(--item-selected-border);
  background: var(--input-bg-focus);
}
.field :slotted(input) {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0 6px;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12px;
  text-align: -webkit-match-parent;
}
:slotted(.in-field) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 100%;
  flex-shrink: 0;
  color: var(--text-secondary);
}
:slotted(.in-field:hover) {
  background: var(--hover-bg);
}
</style>
