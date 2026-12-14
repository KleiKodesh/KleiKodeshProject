<script lang="ts">
import { reactive } from 'vue'
/** Tabs whose .docx is open for editing (Word's "Enable Editing"); kept while the app runs, a reload opens it for reading. */
const editingTabs = reactive(new Set<string>())
</script>

<script setup lang="ts">
/**
 * The '/fast-doc-view' route: a file opened for reading (FastDocViewPage). A .docx gets Word's Protected View bar; its
 * "Enable editing" shows the same file in the notebook editor (NotebookFastDocView with the file's path: edited in place).
 * Dev build only, like notebooks, until the editor is released.
 */
import { computed, onBeforeUnmount } from 'vue'
import { IconEdit20Regular, IconDismiss20Regular } from '@iconify-prerendered/vue-fluent'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabStore } from '@/stores/tabStore'
import FastDocViewPage from './FastDocViewPage.vue'
import NotebookFastDocView from '@/features/notebooks/NotebookFastDocView.vue'
import type { NotebookLocation } from '@/features/notebooks/useNotebookDocument'

const paneNavigation = usePaneNavigation()
const tabId = paneNavigation.activeTabId
// Read once: AppPageView keys this page by tab and file, so another file remounts it.
const filePath = paneNavigation.activeTab.localFilePath ?? null
const canEdit = import.meta.env.DEV && !!filePath && /\.docx$/i.test(filePath)
const editing = computed(() => canEdit && editingTabs.has(tabId))
const location: NotebookLocation | null = filePath
  ? { folder: '', categoryPath: [], title: filePath.replace(/^.*[\\/]/, '').replace(/\.docx$/i, ''), filePath }
  : null

// a closed tab's id leaves the set (the page unmounts when its tab closes)
const tabStore = useTabStore()
onBeforeUnmount(() => { if (!tabStore.tabs.some((tab) => tab.id === tabId)) editingTabs.delete(tabId) })

function setEditing(on: boolean) {
  if (on) editingTabs.add(tabId)
  else editingTabs.delete(tabId)
}
</script>

<template>
  <div class="fast-doc-view-route">
    <div v-if="canEdit" class="edit-file-bar" :class="{ editing }" data-test="edit-file-bar">
      <template v-if="!editing">
        <span class="edit-file-notice">{{ $t('fastDocView.editFile.notice') }}</span>
        <button class="edit-file-button" data-test="edit-file-enable" @click="setEditing(true)"><IconEdit20Regular />{{ $t('fastDocView.editFile.enable') }}</button>
      </template>
      <button v-else class="edit-file-button" data-test="edit-file-stop" @click="setEditing(false)"><IconDismiss20Regular />{{ $t('fastDocView.editFile.stop') }}</button>
    </div>
    <NotebookFastDocView v-if="editing && location" class="fast-doc-view-route-body" :location="location" />
    <FastDocViewPage v-else class="fast-doc-view-route-body" />
  </div>
</template>

<style scoped>
.fast-doc-view-route { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
.fast-doc-view-route-body { flex: 1 1 auto; min-height: 0; }
/* Word's Protected View message bar: pale yellow, one line, the action button at its side */
.edit-file-bar {
  display: flex; align-items: center; gap: 12px; flex: 0 0 auto;
  padding: 4px 12px; font-size: 13px;
  background: color-mix(in srgb, var(--status-warning) 18%, var(--bg-primary));
  color: var(--text-primary); border-bottom: 1px solid color-mix(in srgb, var(--status-warning) 40%, var(--bg-primary));
}
.edit-file-bar.editing { background: transparent; border-bottom-color: transparent; justify-content: flex-end; padding: 2px 8px; }
.edit-file-notice { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.edit-file-button {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 2px 10px; border: 1px solid var(--border-color); border-radius: 2px;
  background: var(--bg-primary); color: inherit; font: inherit; cursor: pointer;
}
.edit-file-button:hover { background: var(--bg-secondary); }
</style>
