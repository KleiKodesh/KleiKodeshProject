<script setup lang="ts">
import { ref } from 'vue'
import { IconDismiss16Regular, IconSearch20Regular } from '@iconify-prerendered/vue-fluent'
import FilePickerField from './FilePickerField.vue'

/** The search field beside the address. */
const emit = defineEmits<{ keys: [KeyboardEvent] }>()
const query = defineModel<string>('query', { required: true })
const field = ref<HTMLInputElement | null>(null)
defineExpose({ focus: () => field.value?.focus() })
</script>

<template>
  <FilePickerField class="search">
    <input ref="field" v-model="query" type="text" :placeholder="$t('filePicker.search')" :aria-label="$t('filePicker.search')" spellcheck="false" autocomplete="off" @keydown="emit('keys', $event)" />
    <button v-if="query" class="in-field" :title="$t('filePicker.clearSearch')" @click="query = ''"><IconDismiss16Regular /></button>
    <IconSearch20Regular v-else class="search-icon" />
  </FilePickerField>
</template>

<style scoped>
.search.field {
  width: 24%;
  min-width: 110px;
}
.search-icon {
  width: 16px;
  height: 16px;
  margin-inline: 6px;
  flex-shrink: 0;
  color: var(--text-secondary);
}
</style>
