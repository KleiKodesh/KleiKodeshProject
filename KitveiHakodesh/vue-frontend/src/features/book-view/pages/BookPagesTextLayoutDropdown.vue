<script setup lang="ts">
/** The book Pages view's text layout dropdown (toolbar): two columns, headings across them, centred last line, opening word. */
import { ref } from 'vue'
import ContextMenu from '@/components/ContextMenu.vue'
import { usePagesTextLayoutChoices } from './usePagesTextLayoutChoices'

const { menuTitle, buttonIcon, items } = usePagesTextLayoutChoices()
const menuRef = ref<InstanceType<typeof ContextMenu> | null>(null)
function open(event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  // a hair below the toolbar (3px), as the toolbar's other dropdowns (PdfIconDropdown)
  void menuRef.value?.showAtPosition(rect.left, rect.bottom + 3, rect.right)
}
</script>

<template>
  <button :title="menuTitle" @mousedown.prevent @click="open">
    <component :is="buttonIcon" />
  </button>
  <ContextMenu ref="menuRef" :items="items" />
</template>

<style scoped>
/* The toolbar's button size and shape (two roots, so the toolbar's scoped styles don't reach this button). */
button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--toolbar-button-size);
  height: var(--toolbar-button-size);
  padding: 6px;
  border-radius: 4px;
  flex-shrink: 0;
}
button svg {
  width: 16px;
  height: 16px;
}
</style>
