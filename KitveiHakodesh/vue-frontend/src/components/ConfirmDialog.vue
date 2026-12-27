<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useEventListener } from '@vueuse/core'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import DialogShell from '@/components/DialogShell.vue'

const hostWindow = useHostWindow()

const props = defineProps<{
  title: string
  /** Several short lines are fine: a line break in the text is kept. */
  desc?: string
  /** Override the אישור button's label (e.g. "סגירה ללא שמירה"). */
  confirmLabel?: string
  /** When set, renders a third action button before אישור (e.g. "שמירה בשם..."). */
  extraLabel?: string
  /** Override the ביטול button's label (e.g. "אחר כך" when cancelling only postpones). */
  cancelLabel?: string
  /**
   * What the Enter key answers. 'confirm' (the default) is the red button; a dialog about losing work asks for
   * 'extra' (its safe, blue action) so a stray Enter never throws the work away.
   */
  enterAction?: 'confirm' | 'extra' | 'cancel'
  /** The extra button first, then the confirm, Cancel last: the order of VS Code's question about unsaved files (dialogMainUtils.ts: the first button is the default, Cancel the last). */
  extraFirst?: boolean
  /** The button Enter answers gets the focus (Tab then goes on from it), given back at the end: no key reaches what had it. */
  takeFocus?: boolean
  /** No red אישור button: a message with only the extra and cancel actions (e.g. "נסה שוב" / "סגירה"). */
  noConfirm?: boolean
  /** The confirm is a welcome choice (a download, not a loss): the blue accent button, not the red one. */
  safe?: boolean
}>()

const emit = defineEmits<{
  confirm: []
  cancel: []
  extra: []
}>()

const actions = ref<HTMLElement | null>(null)
let focusedBefore: HTMLElement | null = null
onMounted(() => {
  if (!props.takeFocus) return
  focusedBefore = hostWindow.document.activeElement as HTMLElement | null
  actions.value?.querySelector<HTMLElement>(`[data-answer="${props.enterAction ?? 'confirm'}"]`)?.focus()
})
onBeforeUnmount(() => { if (focusedBefore?.isConnected) focusedBefore.focus({ preventScroll: true }) })

// Escape and a click beside the card cancel through DialogShell; Enter answers here.
useEventListener(hostWindow, 'keydown', (e: KeyboardEvent) => {
  if (e.key === 'Enter') {
    // a button of this dialog has the focus (Tab): Enter presses that one
    if (!e.repeat && actions.value?.contains(hostWindow.document.activeElement)) return
    e.preventDefault()
    if (e.repeat) return      // the key still held from the press that opened the dialog
    const answer = props.enterAction ?? 'confirm'
    if (answer === 'extra' && props.extraLabel) emit('extra')
    else if (answer === 'cancel') emit('cancel')
    else if (!props.noConfirm) emit('confirm')
  }
})
</script>

<template>
  <DialogShell width="360px" @close="emit('cancel')">
    <template #title><p class="dlg-title">{{ title }}</p></template>
    <p v-if="desc" class="confirm-desc">{{ desc }}</p>
    <!-- Extra choices the answer carries (e.g. the app reset's "also delete" boxes). -->
    <slot />
    <template #actions>
      <!-- Cancel first, then the extra (safe, accent) choice, then the confirm; `extraFirst`: extra, confirm, Cancel. -->
      <div ref="actions" class="dlg-actions">
        <button v-if="extraFirst && extraLabel" class="dlg-btn primary" data-answer="extra" @click="emit('extra')">{{ extraLabel }}</button>
        <button v-if="!noConfirm && extraFirst" class="dlg-btn" data-answer="confirm" :class="safe ? 'primary' : 'danger'" @click="emit('confirm')">{{ confirmLabel ?? $t('components.ok') }}</button>
        <button class="dlg-btn" data-answer="cancel" @click="emit('cancel')">{{ cancelLabel ?? $t('components.cancel') }}</button>
        <button v-if="extraLabel && !extraFirst" class="dlg-btn primary" data-answer="extra" @click="emit('extra')">{{ extraLabel }}</button>
        <button v-if="!noConfirm && !extraFirst" class="dlg-btn" data-answer="confirm" :class="safe ? 'primary' : 'danger'" @click="emit('confirm')">{{ confirmLabel ?? $t('components.ok') }}</button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.confirm-desc {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.7;
  /* One short line per thought (the text's own line breaks), not a justified block. */
  white-space: pre-line;
  text-align: start;
  overflow-wrap: anywhere;
}
</style>
