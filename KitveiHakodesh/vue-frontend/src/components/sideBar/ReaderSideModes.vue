<script setup lang="ts" generic="Id extends string">
import type { ReaderSideMode } from './readerSideBarTypes'

/**
 * A reader side bar's tab switch (PDF view, book view, FastDocView): a row of the toolbar's
 * icon buttons above the panel's content.
 */
defineProps<{ modes: readonly ReaderSideMode<Id>[] }>()
const mode = defineModel<Id>({ required: true })

/** "Label (Key)" - the book view's tooltip form; a label that already names its key is left as is. */
const withKey = (label: string, key?: string) => (!key || label.includes(`(${key})`) ? label : `${label} (${key})`)
</script>

<template>
  <div class="side-modes" role="tablist">
    <button
      v-for="m in modes"
      :key="m.id"
      type="button"
      role="tab"
      class="side-mode"
      :class="{ selected: mode === m.id }"
      :aria-selected="mode === m.id"
      :title="withKey($t(m.label), m.shortcut)"
      :aria-label="$t(m.label)"
      @click="mode = m.id"
    >
      <component :is="m.icon" :class="m.iconClass" />
    </button>
  </div>
</template>

<style scoped>
.side-modes {
  display: flex;
  /* at the start edge (right in Hebrew) */
  justify-content: flex-start;
  gap: 2px;
  flex-shrink: 0;
  padding: 4px;
  border-bottom: 1px solid var(--border-color);
}
.side-mode {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--toolbar-button-size, 28px);
  height: var(--toolbar-button-size, 28px);
  padding: 6px;
  border-radius: 4px;
  color: var(--text-secondary);
}
.side-mode:hover {
  color: var(--text-primary);
}
.side-mode.selected {
  color: var(--accent-color);
  background: var(--hover-bg);
}
</style>
