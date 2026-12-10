<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useEventListener } from '@vueuse/core'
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

// Escape and a click beside the card cancel through DialogShell; Enter answers here.
useEventListener(hostWindow, 'keydown', (e: KeyboardEvent) => {
  if (e.key === 'Enter') {
    e.preventDefault()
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
      <!-- Cancel first, then the extra (safe, accent) choice, then the destructive confirm. -->
      <div class="dlg-actions">
        <button class="dlg-btn" @click="emit('cancel')">{{ cancelLabel ?? $t('components.cancel') }}</button>
        <button v-if="extraLabel" class="dlg-btn primary" @click="emit('extra')">{{ extraLabel }}</button>
        <button v-if="!noConfirm" class="dlg-btn" :class="safe ? 'primary' : 'danger'" @click="emit('confirm')">{{ confirmLabel ?? $t('components.ok') }}</button>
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
