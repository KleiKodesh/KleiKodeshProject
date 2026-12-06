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
}
.switch-list-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 60px;
}
.switch-list-label {
  font-size: 14px;
  color: var(--text-primary);
}
</style>
