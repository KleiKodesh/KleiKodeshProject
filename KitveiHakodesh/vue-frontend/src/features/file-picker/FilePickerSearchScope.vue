<script setup lang="ts">
/** Where the search looks: the whole computer, or the open folder only. */
defineProps<{ path: string; folderName?: string }>()
const folderOnly = defineModel<boolean>({ required: true })
</script>

<template>
  <div class="scope" data-testid="search-scope" @mousedown.prevent>
    <button :class="{ on: !folderOnly }" :aria-pressed="!folderOnly" @click="folderOnly = false">{{ $t('filePicker.searchIn.computer') }}</button>
    <button :class="{ on: folderOnly }" :aria-pressed="folderOnly" :title="path" @click="folderOnly = true">{{ $t('filePicker.searchIn.folder', { name: `\u2068${folderName}\u2069` }) }}</button>
  </div>
</template>

<style scoped>
.scope {
  display: flex;
  flex-shrink: 0;
  gap: 4px;
  padding: 3px 8px;
  border-bottom: 1px solid var(--border-color);
}
.scope button {
  height: 20px;
  min-width: 0;
  padding: 0 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-radius: 4px;
  font-size: 12px;
  color: var(--text-secondary);
}
.scope button:hover {
  background: var(--hover-bg);
}
.scope button.on {
  background: var(--active-bg);
  color: var(--text-primary);
}
</style>
