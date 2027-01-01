<script setup lang="ts">
import { IconDismiss20Regular, IconFullScreenMaximize20Regular } from '@iconify-prerendered/vue-fluent'
import appIconUrl from '@/assets/icons/KitveiHakodesh.svg'

/** The dialog's title, which it is moved by, and its buttons. */
const emit = defineEmits<{ grab: [PointerEvent]; switchPlace: []; close: [] }>()
</script>

<template>
  <div class="title-row" @pointerdown.self="emit('grab', $event)">
    <img :src="appIconUrl" alt="" /><span>{{ $t('filePicker.dialog.title') }}</span>
    <button class="caption" data-testid="place-toggle" :title="$t('filePicker.dialog.asPage')" @click="emit('switchPlace')"><IconFullScreenMaximize20Regular /></button>
    <button class="caption close" :title="$t('filePicker.dialog.close')" @click="emit('close')"><IconDismiss20Regular /></button>
  </div>
</template>

<style scoped>
.title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  flex-shrink: 0;
  padding-inline-start: 8px;
  background: var(--bg-secondary);
  user-select: none;
}
.title-row > :is(img, span) {
  pointer-events: none;
}
.title-row img {
  width: 16px;
  height: 16px;
}
.caption {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 100%;
  border-radius: 0;
  color: var(--text-primary);
}
.title-row > span + .caption {
  margin-inline-start: auto;
}
/* The buttons touch, as in Windows. */
.close {
  margin-inline-start: -6px;
}
.caption:hover {
  background: var(--hover-bg);
}
.close:hover {
  background: #e81123;
  color: #fff;
}
</style>
