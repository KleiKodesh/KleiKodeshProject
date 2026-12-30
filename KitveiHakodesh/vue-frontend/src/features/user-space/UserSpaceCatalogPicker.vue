<script setup lang="ts">
/**
 * The user space's add-from-catalog dropdown: the catalog in a small list (MiniCatalog, the
 * same one a commentary panel's book tab shows), folders only. The footer adds the
 * picked folder (greyed out until one is), or the whole catalog. A user-space root is a folder, never a book.
 */
import { computed, ref } from 'vue'
import { useElementBounding, useEventListener, useWindowSize } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useDropdownClose } from '@/composables/useDropdownClose'
import MiniCatalog from '@/features/book-catalog/MiniCatalog.vue'
import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'

const props = defineProps<{
  /** The button that opened it: the dropdown hangs under it, and a click on it closes it. */
  anchor: HTMLElement | null
}>()
const emit = defineEmits<{ pick: [CategoryNode]; pickAll: []; cancel: [] }>()

const hostWindow = useHostWindow()
const popupRef = ref<HTMLElement | null>(null)
const catalog = ref<{ path: CategoryNode[] } | null>(null)
// The path starts with the catalog's own root, which is not a folder to add.
const current = computed(() => catalog.value?.path.slice(1).at(-1) ?? null)

useDropdownClose(popupRef, () => emit('cancel'), {
  toggleButton: computed(() => props.anchor),
  // The catalog's breadcrumb menus are teleported out of the popup.
  ignore: ['.chevron-dropdown'],
  // The catalog's keyboard lives in its (read-only) field; a frame taking focus must not close it.
  closeOnBlur: false,
})

// Hangs under the button from its right edge (the page is RTL), and follows it: the button's
// box and the window's size are live, so a resize or a moved bar moves the dropdown with it.
const GAP = 4
const MARGIN = 8
const anchorBox = useElementBounding(() => props.anchor)
// useElementBounding listens to the global window; this picker may be drawn in another one.
useEventListener(hostWindow, 'resize', () => anchorBox.update())
useEventListener(hostWindow, 'scroll', () => anchorBox.update(), { capture: true, passive: true })
const windowSize = useWindowSize({ window: hostWindow })
const place = computed(() => {
  const winW = windowSize.width.value
  const top = anchorBox.bottom.value + GAP
  const right = Math.min(winW - MARGIN, anchorBox.right.value)
  return {
    top: `${top}px`,
    right: `${winW - right}px`,
    maxWidth: `${right - MARGIN}px`,
    maxHeight: `${Math.min(480, windowSize.height.value - top - MARGIN)}px`,
  }
})

useEventListener(hostWindow, 'keydown', (e: KeyboardEvent) => {
  if (e.key === 'Escape') emit('cancel')
})
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div ref="popupRef" class="catalog-picker" dir="rtl" :style="place">
      <MiniCatalog ref="catalog" folder-picker />
      <div class="picker-footer">
        <button class="add-btn c-pointer hover-bg" :disabled="!current" @click="current && emit('pick', current)">
          {{ $t('userSpace.picker.addThis', { title: current?.title ?? '' }) }}
        </button>
        <button class="add-btn c-pointer hover-bg" @click="emit('pickAll')">
          {{ $t('userSpace.picker.addWholeCatalog') }}
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* The app's floating-panel chrome, as the commentary panel's dropdown (CommentaryPanelHost .filter-popup). */
.catalog-picker {
  position: fixed;
  z-index: 1000;
  display: flex;
  flex-direction: column;
  width: max-content;
  --mini-catalog-min-width: 220px;
  --tree-sticky-bg: var(--bg-secondary);
  overflow: hidden;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 16px rgb(0 0 0 / 24%);
}
/* As tall as its rows, up to the popup's max height; then the tree scrolls. Flex all the way
   down, since a percentage height has nothing to resolve against here. */
.catalog-picker :deep(.mini-catalog) {
  flex: 0 1 auto;
  height: auto;
}
.catalog-picker :deep(.books-content) {
  display: flex;
  flex-direction: column;
  flex: 0 1 auto;
  min-height: 0;
}
.catalog-picker :deep(.scroller) {
  flex: 0 1 auto;
  height: auto;
  min-height: 0;
}
.picker-footer {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  gap: 4px;
  /* A long folder name is cut short; it does not widen the popup. */
  contain: inline-size;
  padding: 4px;
  border-top: 1px solid var(--border-color);
}
.add-btn {
  flex: none;
  min-width: 0;
  padding: 4px 8px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.add-btn:disabled {
  opacity: 0.45;
  pointer-events: none;
}
</style>
