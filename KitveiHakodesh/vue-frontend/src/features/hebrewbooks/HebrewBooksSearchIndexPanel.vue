<script setup lang="ts">
import { ref } from 'vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import FolderIndexLocationRow from '@/features/user-space/FolderIndexLocationRow.vue'
import type { FolderIndexState } from '@/webview-host/bridge'

/**
 * The HebrewBooks search page's "index" tab in the options panel: the HebrewBooks folder's full-text index - its state (books
 * indexed, PDFs whose text is still being read, failures) or, when there is none, the button that builds it; where the index is
 * kept (changeable at any time), and stopping / deleting it.
 */
defineProps<{
  folder: string
  index: FolderIndexState | null
  building: boolean
  /** The index is the HebrewBooks folder's own (not one of a folder above it): it can be stopped / deleted here. */
  own: boolean
}>()
const emit = defineEmits<{ build: []; delete: [] }>()
const confirming = ref(false)

const isBuilding = (s: FolderIndexState) => s.phase === 'opening' || s.phase === 'queued' || s.phase === 'building'
</script>

<template>
  <div class="hb-index-panel">
    <div class="hb-index-folder" :title="folder"><bdi dir="ltr">{{ folder }}</bdi></div>
    <template v-if="index">
      <div class="hb-index-line">
        <template v-if="isBuilding(index) && index.lastPassUtcMs === 0">
          {{ index.filesToCheck < 0 ? $t('hebrewBooks.fts.listing') : $t('hebrewBooks.fts.building', { done: index.filesChecked, total: index.filesToCheck }) }}
        </template>
        <template v-else>{{ $t('hebrewBooks.fts.booksIndexed', { n: index.documents.toLocaleString() }) }}</template>
        <template v-if="index.pdfsWaitingForText"> · {{ $t('hebrewBooks.fts.pdfsWaiting', { n: index.pdfsWaitingForText.toLocaleString() }) }}</template>
      </div>
      <p class="hb-index-hint">{{ $t('hebrewBooks.fts.autoUpdate') }}</p>
      <MessageBanner v-if="index.error" :message="$t('userSpace.folderIndex.error')" :details="index.error" severity="error" :dismissible="false" />
      <MessageBanner v-if="index.pdfFailures" :message="$t('userSpace.folderIndex.pdfsFailedDetails', { n: index.pdfsFailed })" :details="index.pdfFailures" severity="warning" :dismissible="false" />
      <p v-if="!own" class="hb-index-hint">{{ $t('hebrewBooks.fts.coveredBy', { folder: index.folder }) }}</p>
      <button v-if="own" type="button" class="hb-index-delete" @click="confirming = true">
        {{ isBuilding(index) ? $t('hebrewBooks.fts.cancelBuild') : $t('hebrewBooks.fts.deleteIndex') }}
      </button>
    </template>
    <template v-else>
      <p class="hb-index-hint">{{ $t('hebrewBooks.fts.noIndex') }}</p>
      <button type="button" class="hb-index-build" :disabled="building" @click="emit('build')">{{ $t('hebrewBooks.fts.build') }}</button>
    </template>
    <FolderIndexLocationRow v-if="!index || own" location="hebrewBooks" />
    <ConfirmDialog
      v-if="confirming"
      :title="$t('hebrewBooks.fts.deleteConfirm')"
      :desc="$t('hebrewBooks.fts.deleteConfirmDesc')"
      @confirm="confirming = false; emit('delete')"
      @cancel="confirming = false"
    />
  </div>
</template>

<style scoped>
.hb-index-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 4px 0;
  font-size: 13px;
}
.hb-index-folder {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: start;
  font-size: 12px;
  color: var(--text-secondary);
}
.hb-index-line {
  color: var(--text-primary);
}
.hb-index-hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
}
.hb-index-build {
  align-self: flex-start;
  padding: 6px 14px;
  border: 1px solid var(--accent-color);
  border-radius: 4px;
  background: var(--accent-color);
  color: #fff;
  font: inherit;
  cursor: pointer;
}
.hb-index-delete {
  align-self: flex-start;
  padding: 4px 10px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.hb-index-delete:hover {
  border-color: var(--accent-color);
}
.hb-index-build:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
