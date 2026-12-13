<script setup lang="ts" generic="T extends string">
// Edge-style list of on/off choices under a heading row: one indented row per item,
// its name on the start side and a switch on the end side. Used for every
// "pick any of these" group on the settings page (title-bar buttons, other names).
import ToggleGroup from './ToggleGroup.vue'

defineProps<{
  items: readonly { value: T; label: string }[]
  isOn: (value: T) => boolean
}>()
const emit = defineEmits<{ toggle: [T] }>()
</script>

<template>
  <div class="switch-list">
    <div v-for="item in items" :key="item.value" class="switch-list-row">
      <span class="switch-list-label">{{ item.label }}</span>
      <ToggleGroup
        :model-value="isOn(item.value)"
        :options="[
          { label: $t('settings.yes'), value: true },
          { label: $t('settings.no'), value: false },
        ]"
        @update:model-value="emit('toggle', item.value)"
      />
    </div>
  </div>
</template>

<style scoped>
/* The group's items are plain rows of the card: no inner panel, no dividers
   (the settings page gives the list the card fill and padding). */
.switch-list {
  margin: 0;
  /* One shared grid: every label sits in the same column, so every row's
     control starts and ends at the same place (rows stay symmetric). */
  display: grid;
  grid-template-columns: minmax(0, max-content) 1fr;
  column-gap: 16px;
}
.switch-list-row {
  display: contents;
}
.switch-list-row > * {
  align-self: center;
}
.switch-list-label {
  min-height: 60px;
  display: flex;
  align-items: center;
  font-size: 14px;
  color: var(--text-primary);
}
/* The yes/no pair fills the rest of the row; a single switch keeps its size at the end. */
.switch-list-row > .toggle-group {
  width: 100%;
}
.switch-list-row > .fluent-switch,
.switch-list-row > .segmented {
  justify-self: end;
}
</style>
