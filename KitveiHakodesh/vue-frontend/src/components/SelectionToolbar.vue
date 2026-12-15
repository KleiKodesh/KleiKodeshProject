<script setup lang="ts">
/**
 * A small dot on the corner where the text selection starts. The pointer resting on it, a click or a
 * tap opens the place's right-click ContextMenu right there (its icon row at the bottom).
 * Logic: useSelectionToolbar. Look: ContextMenu's background and border.
 */
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useSelectionToolbar } from '@/composables/useSelectionToolbar'
import type ContextMenu from '@/components/ContextMenu.vue'

const props = defineProps<{
  /** The element whose selections this dot serves. */
  container?: HTMLElement | null
  /** The app-wide fallback: any selection outside the containers that have their own dot. */
  fallback?: boolean
  /** The place's right-click menu, opened by the dot. */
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
})

// Unused for a while: the dot fades out and closes.
const IDLE_CLOSE_MS = 2000
// The pointer must rest on the dot: passing over it opens nothing.
const HOVER_OPEN_MS = 120
const fading = ref(false)
let idleTimer: number | undefined
let hoverTimer: number | undefined

function stopTimers(): void {
  hostWindow.clearTimeout(idleTimer)
  hostWindow.clearTimeout(hoverTimer)
  fading.value = false
}

function startIdleTimer(): void {
  stopTimers()
  if (toolbar.visible.value) idleTimer = hostWindow.setTimeout(() => { fading.value = true }, IDLE_CLOSE_MS)
}

function onFadeEnd(): void {
  if (!fading.value) return
  fading.value = false
  toolbar.hide()
}

watch([toolbar.visible, toolbar.style], startIdleTimer)
onBeforeUnmount(stopTimers)

/** Opened by hover, the menu closes when the pointer leaves it and the dot comes back. */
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
      :class="{ fading }"
      :aria-label="t('components.selectionToolbar.label')"
      aria-haspopup="menu"
      :style="toolbar.style.value"
      @pointerenter="onPointerEnter"
      @pointerleave="startIdleTimer"
      @transitionend="onFadeEnd"
      @mousedown.prevent
      @click.stop="openMenu(false)"
    />
  </Teleport>
</template>

<style scoped>
.selection-dot {
  position: fixed;
  z-index: 9998;
  width: 12px;
  height: 12px;
  box-sizing: border-box;
  padding: 0;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 50%;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.1);
  cursor: pointer;
}
/* A few px around the dot count as on it: easy to hit. */
.selection-dot::before {
  content: '';
  position: absolute;
  inset: -5px;
}
/* Idle close: a slow fade, then the dot hides (transitionend). */
.selection-dot.fading {
  opacity: 0;
  transition: opacity 0.4s;
}
</style>
