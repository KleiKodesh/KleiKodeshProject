<script setup lang="ts">
/**
 * The app's modal dialog frame: teleported to the window it is drawn in, a dimmed backdrop, the card, and
 * Escape / a click on the backdrop asking to close (`close`). The caller supplies the content in the default
 * slot and decides what closing means. The dialog classes below (`dlg-title`, `dlg-text`, `dlg-actions`,
 * `dlg-btn`) are the shared look of a title, a paragraph, the button row and its buttons - global, so any
 * dialog content can use them. The look follows the settings page: buttons as its choice chips (soft grey, the
 * main one `primary`, solid accent), option rows in DialogCard.vue (the settings page's cards).
 *
 * Slots: `title` (stays on top), the default (the content; it scrolls when the window is short), `actions`
 * (the button row; stays in view under the content). Without `title` / `actions` the default slot is the whole card.
 */
import { computed, onBeforeUnmount, onMounted, useSlots } from 'vue'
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
const slots = useSlots()
/** Title / actions given: the card itself does not scroll, only the content between them. */
const isFramed = computed(() => !!slots.actions || !!slots.title)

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
    <div class="dlg-backdrop app-overlay-area" :style="{ zIndex }" @click.self="closeOnBackdrop && emit('close')">
      <div class="dlg-card" :class="{ 'dlg-framed': isFramed }" :role="role" aria-modal="true" :aria-label="ariaLabel" :style="{ width, ...cardStyle }">
        <template v-if="isFramed">
          <slot name="title" />
          <div class="dlg-body"><slot /></div>
          <slot name="actions" />
        </template>
        <slot v-else />
      </div>
    </div>
  </Teleport>
</template>

<style>
/* Unscoped: the dialogs' own content (teleported, slotted) uses these classes. */
.dlg-backdrop {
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
  /* never past the area an overlay may cover (app-overlay-area), which a very short window makes smaller than these */
  max-height: min(80vh, calc(100vh - 32px), 100%);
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
  padding-top: 6px;
}
/* Title / content / actions: the content scrolls, the title and the button row stay in view. Its scrollbar sits in
   the card's padding (an 8px bar, the gutter always kept), so the content stays flush with the buttons, scrollbar or not. */
.dlg-card.dlg-framed {
  overflow: hidden;
}
.dlg-framed > .dlg-title,
.dlg-framed > .dlg-actions {
  flex-shrink: 0;
}
.dlg-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
  margin-inline-end: -16px;
  padding-inline-end: 8px;
}
.dlg-body > * {
  flex-shrink: 0;
}
.dlg-body::-webkit-scrollbar { width: 8px; }
.dlg-body::-webkit-scrollbar-thumb { border-radius: 4px; background: color-mix(in srgb, var(--text-primary) 25%, transparent); }
.dlg-body::-webkit-scrollbar-track { background: transparent; }
/* The buttons as the settings page's choice chips (ToggleGroup segments): soft grey, the main one solid accent. */
.dlg-btn {
  height: 30px;
  padding: 0 16px;
  font-size: 13px;
  border: none;
  border-radius: 8px;
  background: color-mix(in srgb, var(--text-primary) 9%, transparent);
  color: var(--text-primary);
  cursor: pointer;
  transition: background-color 120ms ease;
}
.dlg-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--text-primary) 14%, transparent);
}
.dlg-btn:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: 1px;
}
.dlg-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.dlg-btn.primary {
  background: var(--accent-color);
  color: #fff;
}
.dlg-btn.primary:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent-color) 88%, #000);
}
.dlg-btn.danger {
  background: var(--danger-color, #c42b1c);
  color: #fff;
}
</style>
