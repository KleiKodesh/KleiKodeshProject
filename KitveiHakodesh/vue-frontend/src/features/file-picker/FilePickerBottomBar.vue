<script setup lang="ts">
import { IconChevronDown12Regular, IconChevronDown16Regular } from '@iconify-prerendered/vue-fluent'
import FilePickerField from './FilePickerField.vue'
import { patternsOf, type FileKind } from './fileTypes'

/** The dialog's bottom rows, as in Windows: the file name (the slot), the kind of files, Open and Cancel, and the corner to size it by. */
defineProps<{ nameId: string; kind: FileKind }>()
const emit = defineEmits<{ kindMenu: [MouseEvent]; open: []; openMenu: [MouseEvent]; cancel: []; grab: [PointerEvent] }>()
</script>

<template>
  <div class="bottom">
    <label class="name-label" :for="nameId">{{ $t('filePicker.dialog.fileName') }}</label>
    <slot />
    <FilePickerField as="button" class="kind" :title="patternsOf(kind)" @click="emit('kindMenu', $event)"><span>{{ $t(`filePicker.kinds.${kind}`) }}</span><IconChevronDown16Regular /></FilePickerField>
    <div class="answers">
      <div class="split-button">
        <button class="open" @click="emit('open')">{{ $t('filePicker.open') }}</button>
        <button class="open-more" :title="$t('filePicker.more')" @click="emit('openMenu', $event)"><IconChevronDown12Regular /></button>
      </div>
      <button class="cancel" @click="emit('cancel')">{{ $t('components.cancel') }}</button>
    </div>
    <span class="grip" @pointerdown.prevent="emit('grab', $event)" />
  </div>
</template>

<style scoped>
.bottom {
  position: relative;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) minmax(120px, 230px);
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  padding: 7px 10px 8px;
  background: var(--bg-secondary);
  border-top: 1px solid var(--border-color);
}
.name-label {
  white-space: nowrap;
}
.kind {
  justify-content: space-between;
  gap: 4px;
  padding-inline: 8px 5px;
  font-size: 12px;
  text-align: start;
  color: var(--text-primary);
}
.kind span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.kind svg {
  flex-shrink: 0;
  color: var(--text-secondary);
}
.answers {
  grid-column: 1 / -1;
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}
.split-button {
  display: flex;
  border: 1px solid var(--item-selected-border);
  border-radius: 4px;
  overflow: hidden;
}
.answers button {
  height: 22px;
  font-size: 12px;
  border-radius: 0;
  color: var(--text-primary);
}
.answers button:hover {
  background: var(--hover-bg);
}
.answers button:focus-visible {
  outline: 2px solid var(--item-selected-border);
  outline-offset: -2px;
}
.open {
  min-width: 64px;
  padding: 0 10px;
}
.open-more {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  border-inline-start: 1px solid var(--border-color);
}
.answers .cancel {
  min-width: 86px;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
}
.grip {
  position: absolute;
  inset-block-end: 0;
  inset-inline-end: 0;
  width: 14px;
  height: 14px;
  cursor: nwse-resize;
  background: radial-gradient(circle, var(--text-secondary) 1px, transparent 1.2px) 0 0 / 4px 4px;
  clip-path: polygon(100% 0, 100% 100%, 0 100%);
  opacity: 0.7;
}
:root[dir='rtl'] .grip {
  cursor: nesw-resize;
  clip-path: polygon(0 0, 100% 100%, 0 100%);
}
</style>
