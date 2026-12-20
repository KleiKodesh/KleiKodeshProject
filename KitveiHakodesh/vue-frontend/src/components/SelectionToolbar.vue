<script setup lang="ts">
/**
 * A small "more" button on the corner where the text selection starts (like Grammarly's icon: it stays
 * until the selection goes). The pointer resting on it, a click or a tap opens the place's right-click
 * ContextMenu right there (its icon row at the bottom). On touch, a tap inside the selection opens it too.
 * Logic: useSelectionToolbar. Look: ContextMenu's background and border.
 */
import { ref, computed, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconMoreHorizontal16Regular } from '@iconify-prerendered/vue-fluent'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useSelectionToolbar } from '@/composables/useSelectionToolbar'
import type ContextMenu from '@/components/ContextMenu.vue'

const props = defineProps<{
  /** The element whose selections this button serves. */
  container?: HTMLElement | null
  /** The app-wide fallback: any selection outside the containers that have their own button. */
  fallback?: boolean
  /** The place's right-click menu, opened by the button. */
  menu: InstanceType<typeof ContextMenu> | null
  isBlocked?: () => boolean
  prepare?: () => void
}>()

const { t } = useI18n()
const hostWindow = useHostWindow()
const dotRef = ref<HTMLElement | null>(null)

const toolbar = useSelectionToolbar({
  container: props.fallback ? null : computed(() => props.container ?? null),
  toolbar: dotRef,
  isBlocked: () => props.isBlocked?.() ?? false,
  prepare: () => props.prepare?.(),
  onSelectionTap: (x, y) => {
    stopTimers()
    toolbar.hide()
    props.prepare?.()
    void props.menu?.showAtPosition(x, y)
  },
})

// The pointer must rest on the button: passing over it opens nothing.
const HOVER_OPEN_MS = 120
let hoverTimer: number | undefined

function stopTimers(): void {
  hostWindow.clearTimeout(hoverTimer)
}

onBeforeUnmount(stopTimers)

/** Opened by hover, the menu closes when the pointer leaves it and the button comes back. */
function openMenu(byHover: boolean): void {
  const rect = dotRef.value?.getBoundingClientRect()
  if (!rect) return
  stopTimers()
  toolbar.restoreSelection()
  toolbar.hide()
  void props.menu?.showAtPosition(rect.left, rect.top, rect.right, { bottom: rect.bottom, onLeave: byHover ? () => void toolbar.show() : undefined })
}

function onPointerEnter(event: PointerEvent): void {
  // Touch has no hover: its tap arrives as a click.
  if (event.pointerType === 'touch') return
  stopTimers()
  hoverTimer = hostWindow.setTimeout(() => openMenu(true), HOVER_OPEN_MS)
}

defineExpose({ hide: toolbar.hide })
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <button
      v-if="toolbar.visible.value && menu"
      ref="dotRef"
      type="button"
      class="selection-dot"
      :aria-label="t('components.selectionToolbar.label')"
      :title="t('components.selectionToolbar.label')"
      aria-haspopup="menu"
      :style="toolbar.style.value"
      @pointerenter="onPointerEnter"
      @pointerleave="stopTimers"
      @mousedown.prevent
      @click.stop="openMenu(false)"
    >
      <IconMoreHorizontal16Regular />
    </button>
  </Teleport>
</template>

<style scoped>
.selection-dot {
  position: fixed;
  z-index: 9998;
  width: 16px;
  height: 16px;
  font-size: 12px;
  box-sizing: border-box;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-primary);
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 50%;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.15);
  cursor: pointer;
  opacity: 0.8;
  transition: opacity 0.15s;
}
.selection-dot:hover {
  color: var(--text-primary);
  opacity: 1;
}
/* A few px around the button count as on it: easy to hit. */
.selection-dot::before {
  content: '';
  position: absolute;
  inset: -4px;
}
/* Touch: a finger needs ~44px, the button keeps its look. */
@media (pointer: coarse) {
  .selection-dot::before {
    inset: -14px;
  }
}
</style>
