<script setup lang="ts">
// The third row of the HebrewBooks search page's first-visit question: search through the user's DT search (hbsearch.exe of the
// HebrewBooks plugin for Otzaria) instead of building our own index. Same look as the question's other rows (FolderIndexLocationChoice);
// the choice can be changed at any time in the page's index tab.
import { IconSearch20Regular, IconChevronLeft20Regular } from '@iconify-prerendered/vue-fluent'

const emit = defineEmits<{ chosen: [] }>()
</script>

<template>
  <button type="button" class="option" @click="emit('chosen')">
    <IconSearch20Regular class="option-icon" />
    <span class="option-text">
      <span class="option-title">{{ $t('hebrewBooks.fts.dt.useTitle') }}</span>
      <span class="option-desc">{{ $t('hebrewBooks.fts.dt.useDesc') }}</span>
    </span>
    <IconChevronLeft20Regular class="option-chevron" />
  </button>
</template>

<style scoped>
.option {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-secondary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
  color: var(--text-primary);
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.option:hover,
.option:focus-visible {
  border-color: var(--accent-color);
  background: var(--hover-bg);
  outline: none;
}
.option:active {
  transform: translateY(1px);
}
.option-icon {
  flex: none;
  font-size: 20px;
  color: var(--accent-color);
}
.option-text {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.option-chevron {
  flex: none;
  color: var(--text-secondary);
}
:dir(ltr) .option-chevron {
  transform: scaleX(-1);
}
.option-title {
  font-size: 14px;
}
.option-desc {
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
