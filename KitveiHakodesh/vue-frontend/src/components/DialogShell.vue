<script setup lang="ts">
/**
 * The app's modal dialog frame: teleported to the window it is drawn in, a dimmed backdrop, the card, and
 * Escape / a click on the backdrop asking to close (`close`). The caller supplies the content in the default
 * slot and decides what closing means. The dialog classes below (`dlg-title`, `dlg-text`, `dlg-actions`,
 * `dlg-btn`) are the shared look of a title, a paragraph, the button row and its buttons - global, so any
 * dialog content can use them.
 */
import { onBeforeUnmount, onMounted } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

/** The open dialogs, oldest first. */
const openShells: symbol[] = []

const props = withDefaults(defineProps<{
  /** The card's width. */
  width?: string
  ariaLabel?: string
  role?: 'dialog' | 'alertdialog'
  /** Per-dialog card overrides (a fixed height, another gap). */
  cardStyle?: Record<string, string>
  /** Above the app's other overlays (a PDF dialog opens over a confirm). */
  zIndex?: number
  /** A click on the backdrop closes (off for a dialog that must be answered). */
  closeOnBackdrop?: boolean
  /** Escape closes (off when the caller owns the key). */
  closeOnEscape?: boolean
}>(), { width: '380px', role: 'dialog', zIndex: 9999, closeOnBackdrop: true, closeOnEscape: true })

const emit = defineEmits<{ close: [] }>()
const hostWindow = useHostWindow()

// Escape closes the dialog on top, not whatever is under it: every open shell listens, so only the
// one opened last answers (a stopPropagation would not stop the other shells' listeners on the same window).
const me = Symbol('dialog')
onMounted(() => openShells.push(me))
onBeforeUnmount(() => openShells.splice(openShells.indexOf(me), 1))
useEventListener(hostWindow, 'keydown', (e: KeyboardEvent) => {
  if (!props.closeOnEscape || e.code !== 'Escape' || openShells[openShells.length - 1] !== me) return
  e.preventDefault()
  e.stopPropagation()
  emit('close')
}, { capture: true })
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div class="dlg-backdrop" :style="{ zIndex }" @click.self="closeOnBackdrop && emit('close')">
      <div class="dlg-card" :role="role" aria-modal="true" :aria-label="ariaLabel" :style="{ width, ...cardStyle }">
        <slot />
      </div>
    </div>
  </Teleport>
</template>

<style>
/* Unscoped: the dialogs' own content (teleported, slotted) uses these classes. */
.dlg-backdrop {
  position: fixed;
  inset: 0;
  background: var(--backdrop-dialog);
  display: flex;
  align-items: center;
  justify-content: center;
}
.dlg-card {
  background: var(--bg-secondary);
  color: var(--text-primary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 20px 20px 14px;
  max-width: calc(100vw - 32px);
  max-height: 80vh;
  overflow: auto;
  scrollbar-width: thin;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dlg-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}
.dlg-text {
  margin: 0;
  font-size: 12px;
  color: var(--text-primary);
}
.dlg-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--border-color);
}
.dlg-btn {
  height: 30px;
  padding: 0 14px;
  font-size: 12px;
  border: 1px solid var(--border-color);
  background: var(--control-bg);
  color: var(--text-primary);
  border-radius: 4px;
}
.dlg-btn:hover:not(:disabled) {
  background: var(--control-bg-hover);
}
.dlg-btn:disabled {
  opacity: 0.5;
}
.dlg-btn.primary {
  font-weight: 600;
}
</style>
