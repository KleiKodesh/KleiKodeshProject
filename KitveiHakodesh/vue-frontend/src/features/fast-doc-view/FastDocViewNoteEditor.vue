<script setup lang="ts">
/**
 * Editing mode's note editor: a footnote's text as plain lines (one note paragraph per line), in the app's dialog frame
 * (DialogShell: teleported to the window it is drawn in). Opened on a note just inserted (doc.insertFootnote) and by a
 * click on a reference mark. Save (or Ctrl+Enter) sends the lines; Escape / Cancel leaves the note as it is.
 */
import { nextTick, onMounted, ref } from 'vue'
import DialogShell from '@/components/DialogShell.vue'

const props = defineProps<{
  /** The note's number as shown (0: not known). */
  number: number
  /** The note's text, one line per paragraph. */
  lines: string[]
}>()
const emit = defineEmits<{ save: [lines: string[]]; close: [] }>()

const text = ref(props.lines.join('\n'))
const field = ref<HTMLTextAreaElement | null>(null)
onMounted(() => nextTick(() => {
  field.value?.focus()
  field.value?.setSelectionRange(text.value.length, text.value.length)
}))

function save() {
  emit('save', text.value.replace(/\r\n?/g, '\n').split('\n'))
}
function onKeyDown(event: KeyboardEvent) {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    save()
  }
}
</script>

<template>
  <DialogShell width="440px" :aria-label="number > 0 ? $t('fastDocView.noteEditor.title', { number }) : $t('fastDocView.noteEditor.titleNew')" @close="emit('close')">
    <template #title>
      <h2 class="dlg-title">{{ number > 0 ? $t('fastDocView.noteEditor.title', { number }) : $t('fastDocView.noteEditor.titleNew') }}</h2>
    </template>
    <textarea
      ref="field"
      v-model="text"
      class="note-editor-text"
      dir="auto"
      rows="6"
      :placeholder="$t('fastDocView.noteEditor.placeholder')"
      @keydown="onKeyDown"
    />
    <p class="dlg-text note-editor-hint">{{ $t('fastDocView.noteEditor.hint') }}</p>
    <template #actions>
      <div class="dlg-actions">
        <button type="button" class="dlg-btn" @click="emit('close')">{{ $t('fastDocView.noteEditor.cancel') }}</button>
        <button type="button" class="dlg-btn primary" @click="save">{{ $t('fastDocView.noteEditor.save') }}</button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.note-editor-text {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  font: inherit;
  font-size: 14px;
  padding: 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
  scrollbar-width: thin;
}
.note-editor-hint {
  opacity: 0.7;
}
</style>
