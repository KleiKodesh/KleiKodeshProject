<script setup lang="ts">
import { ref } from 'vue'
import { IconChevronDown16Regular } from '@iconify-prerendered/vue-fluent'
import FilePickerField from './FilePickerField.vue'

/** The file name, with the names offered over it (useFileNameField.ts). */
defineProps<{ id: string; suggestions: string[]; /** The suggestion the arrows are on. */ pointed: number }>()
const emit = defineEmits<{ typed: []; keys: [KeyboardEvent]; left: []; recent: []; take: [string] }>()
const name = defineModel<string>({ required: true })
const field = ref<HTMLInputElement | null>(null)
const focus = () => field.value?.focus()
defineExpose({ focus })
</script>

<template>
  <FilePickerField>
    <input :id="id" ref="field" v-model="name" type="text" dir="auto" spellcheck="false" autocomplete="off" @input="emit('typed')" @keydown="emit('keys', $event)" @blur="emit('left')" />
    <button class="in-field" tabindex="-1" :title="$t('filePicker.dialog.recentFiles')" @mousedown.prevent="focus" @click="emit('recent')"><IconChevronDown16Regular /></button>
    <div v-if="suggestions.length" class="suggestions" @mousedown.prevent>
      <div v-for="(one, i) in suggestions" :key="one" class="suggestion" :class="{ pointed: i === pointed }" :title="one" @click="emit('take', one)"><bdi>{{ one }}</bdi></div>
    </div>
  </FilePickerField>
</template>

<style scoped>
.suggestions {
  position: absolute;
  z-index: 3;
  inset-inline: -1px;
  bottom: calc(100% + 2px);
  max-height: 230px;
  overflow-y: auto;
  scrollbar-width: thin;
  padding: 3px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.25);
}
.suggestion {
  padding: 4px 8px;
  border-radius: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: default;
}
.suggestion:hover,
.suggestion.pointed {
  background: var(--hover-bg);
}
</style>
