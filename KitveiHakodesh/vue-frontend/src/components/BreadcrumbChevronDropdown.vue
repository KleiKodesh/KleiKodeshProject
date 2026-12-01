<script setup lang="ts">
/**
 * The chevron between a breadcrumb's crumbs: a button that opens a menu of that crumb's siblings or
 * children (the title bar's book TOC, the book catalogue's address bar). With no items it is a plain,
 * dimmed chevron. Height follows `--chevron-height` (18px unless the bar sets another).
 */
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { ref, nextTick } from 'vue'
import { IconChevronDown16Regular } from '@iconify-prerendered/vue-fluent'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { useDropdownViewportFit } from '@/composables/useDropdownViewportFit'

export interface BreadcrumbItem {
  id: number
  text: string
}

defineProps<{
  items: BreadcrumbItem[]
  /** The item shown highlighted; null = none. */
  activeId: number | null
  /** The button's tooltip while the menu is closed / open. */
  titleClosed: string
  titleOpen?: string
}>()

const emit = defineEmits<{ select: [item: BreadcrumbItem] }>()

const isOpen = ref(false)
const wrapperRef = ref<HTMLElement | null>(null)
const dropdownRef = ref<HTMLElement | null>(null)
const toggleButtonRef = ref<HTMLElement | null>(null)

// The teleported menu's place, in viewport coordinates.
const dropdownTop = ref(0)
const dropdownLeft = ref(0)

// The wrapper is always mounted, so useDropdownClose has a stable element even while the teleported
// menu is gone (v-if); the menu is `ignore`d so a click inside it is not an outside click.
const { justClosed } = useDropdownClose(wrapperRef, () => (isOpen.value = false), {
  toggleButton: toggleButtonRef,
  ignore: [dropdownRef],
  // The wrapper sits inline in the breadcrumb; only the popup is fitted.
  fitToViewport: false,
})
useDropdownViewportFit(dropdownRef)

function onToggle() {
  if (justClosed.value) return
  if (!isOpen.value) {
    // Measured before opening so the teleported menu lands under the button.
    const rect = toggleButtonRef.value?.getBoundingClientRect()
    if (rect) {
      dropdownTop.value = rect.bottom + 2
      dropdownLeft.value = rect.right
    }
  }
  isOpen.value = !isOpen.value
  if (isOpen.value) {
    nextTick(() => dropdownRef.value?.querySelector('.chevron-dropdown-item.active')?.scrollIntoView({ block: 'nearest', behavior: 'instant' }))
  }
}

function onSelectItem(item: BreadcrumbItem) {
  isOpen.value = false
  emit('select', item)
}
// The window this is drawn in: its menus and dialogs open there (hostWindow.ts).
const hostWindow = useHostWindow()
</script>

<template>
  <div v-if="items.length > 0" ref="wrapperRef" class="chevron-wrapper">
    <button
      ref="toggleButtonRef"
      class="chevron-button"
      :class="{ open: isOpen }"
      :title="isOpen ? (titleOpen ?? titleClosed) : titleClosed"
      @mousedown.prevent
      @click.stop="onToggle"
    >
      <IconChevronDown16Regular />
    </button>

    <Teleport :to="hostWindow.document.body">
      <div
        v-if="isOpen"
        ref="dropdownRef"
        class="chevron-dropdown"
        dir="rtl"
        :style="{ top: dropdownTop + 'px', left: dropdownLeft + 'px' }"
        @click.stop
      >
        <button
          v-for="item in items"
          :key="item.id"
          class="chevron-dropdown-item"
          :class="{ active: item.id === activeId }"
          @click="onSelectItem(item)"
        >
          {{ item.text }}
        </button>
      </div>
    </Teleport>
  </div>

  <span v-else class="chevron-static">
    <IconChevronDown16Regular />
  </span>
</template>

<style scoped>
.chevron-wrapper {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.chevron-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: var(--chevron-height, 18px);
  line-height: 1;
  border-radius: 4px;
  color: var(--text-secondary);
  opacity: 0.6;
  padding: 0;
  transition: opacity 100ms, color 100ms;
}

.chevron-button:hover,
.chevron-button.open {
  opacity: 1;
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}

.chevron-button svg {
  width: 12px;
  height: 12px;
  transition: transform 150ms;
  transform: rotate(90deg);
}

.chevron-button.open svg {
  transform: rotate(0deg);
}

.chevron-static {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: var(--chevron-height, 18px);
  align-self: center;
  flex-shrink: 0;
  color: var(--text-secondary);
  opacity: 0.4;
}

.chevron-static svg {
  width: 12px;
  height: 12px;
  transform: rotate(90deg);
}
</style>

<style>
/* Unscoped — the menu is teleported to <body> and lives outside this component's scope */
.chevron-dropdown {
  position: fixed;
  transform: translateX(-100%);
  min-width: 160px;
  max-width: 280px;
  max-height: 320px;
  overflow-y: auto;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3);
  z-index: 9999;
  padding: 4px 0;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}

.chevron-dropdown-item {
  display: block;
  width: 100%;
  height: 26px;
  padding: 0 10px;
  text-align: start;
  font-size: 12px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 26px;
  border-radius: 0;
  background: none;
  border: none;
  cursor: pointer;
}

.chevron-dropdown-item:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}

.chevron-dropdown-item.active {
  color: var(--accent-color);
  font-weight: 600;
}
</style>
