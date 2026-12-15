<script setup lang="ts">
/** One group file's controls in the tab's strip: nothing drawn around them, the name told to screen readers only. */
defineProps<{ label: string }>()
</script>

<template>
  <div class="fdv-ribbon-group" role="group" :aria-label="label">
    <slot />
  </div>
</template>

<style scoped>
.fdv-ribbon-group {
  display: flex;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
}
</style>
