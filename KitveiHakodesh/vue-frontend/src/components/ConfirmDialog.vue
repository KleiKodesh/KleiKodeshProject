<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useEventListener } from '@vueuse/core'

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
}>()

const emit = defineEmits<{
  confirm: []
  cancel: []
  extra: []
}>()

useEventListener(hostWindow, 'keydown', (e: KeyboardEvent) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    const answer = props.enterAction ?? 'confirm'
    if (answer === 'extra' && props.extraLabel) emit('extra')
    else if (answer === 'cancel') emit('cancel')
    else if (!props.noConfirm) emit('confirm')
  }
  if (e.key === 'Escape') {
    e.preventDefault()
    emit('cancel')
  }
})
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div class="confirm-backdrop" @click.self="emit('cancel')">
      <div class="confirm-dialog">
        <p class="confirm-title">{{ title }}</p>
        <p v-if="desc" class="confirm-desc">{{ desc }}</p>
        <div class="confirm-actions">
          <button v-if="extraLabel" class="confirm-extra-btn" @click="emit('extra')">{{ extraLabel }}</button>
          <button v-if="!noConfirm" class="confirm-ok-btn" @click="emit('confirm')">{{ confirmLabel ?? $t('components.ok') }}</button>
          <button class="confirm-cancel-btn" @click="emit('cancel')">{{ cancelLabel ?? $t('components.cancel') }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.confirm-backdrop {
  position: fixed;
  inset: 0;
  background: var(--backdrop-dialog);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
}

.confirm-dialog {
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 20px 22px 14px;
  width: 360px;
  max-width: calc(100vw - 32px);
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.confirm-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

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

.confirm-actions {
  display: flex;
  flex-direction: row-reverse;
  flex-wrap: wrap;
  justify-content: flex-start;
  gap: 8px;
  padding-top: 10px;
  margin-top: 2px;
  border-top: 1px solid var(--border-color);
}

.confirm-cancel-btn {
  height: 30px;
  padding: 0 14px;
  font-size: 12px;
  border: 1px solid var(--border-color);
  background: var(--control-bg);
  color: var(--text-primary);
  border-radius: 4px;
}
.confirm-cancel-btn:hover {
  background: var(--control-bg-hover);
}

.confirm-ok-btn {
  height: 30px;
  padding: 0 14px;
  font-size: 12px;
  color: var(--status-danger);
  border: 1px solid color-mix(in srgb, var(--status-danger) 40%, transparent);
  background: color-mix(in srgb, var(--status-danger) 8%, transparent);
  border-radius: 4px;
}
/* The optional third action (e.g. "שמירה בשם...") — accent-styled: it is the
   SAFE choice, unlike the danger-styled confirm. */
.confirm-extra-btn {
  height: 30px;
  padding: 0 14px;
  font-size: 12px;
  color: var(--accent-color, #3478f6);
  border: 1px solid color-mix(in srgb, var(--accent-color, #3478f6) 40%, transparent);
  background: color-mix(in srgb, var(--accent-color, #3478f6) 8%, transparent);
  border-radius: 4px;
}
.confirm-extra-btn:hover {
  background: color-mix(in srgb, var(--accent-color, #3478f6) 16%, transparent);
}
.confirm-ok-btn:hover {
  background: color-mix(in srgb, var(--status-danger) 16%, transparent);
}
</style>
