<script setup lang="ts">
/**
 * The '/fast-doc-view' route: a file opened for reading (FastDocViewPage). Its edit toggle (fastDocViewFileEditing.ts) shows a
 * .docx in the notebook editor (NotebookFastDocView with the file's path: edited in place, saved by hand unless AutoSave is
 * on). Only a .docx is ever edited: for any other file the toggle offers to convert it to one.
 * The toggle is in the dev build only (and the hosted rig's), like notebooks, until the editor is released.
 */
import { computed, ref } from 'vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useSettingsStore } from '@/stores/settingsStore'
import FastDocViewPage from './FastDocViewPage.vue'
import { isEditingFile, isFileModeKnown, keepFileMode, provideFileEditing, setEditingFile, wasLastEdited } from './fastDocViewFileEditing'
import { useFastDocViewDocxConversion } from './useFastDocViewDocxConversion'
import NotebookFastDocView from '@/features/notebooks/NotebookFastDocView.vue'
import { heldFile, type NotebookLocation } from '@/features/notebooks/useNotebookDocument'

const paneNavigation = usePaneNavigation()
const tabId = paneNavigation.activeTabId
// Read once: AppPageView keys this page by tab and file, so another file remounts it.
const filePath = paneNavigation.activeTab.localFilePath ?? null
const canToggle = (import.meta.env.DEV || import.meta.env.VITE_KH_TEST_HOOKS === '1') && !!filePath
const title = filePath?.replace(/^.*[\\/]/, '').replace(/\.docx$/i, '') ?? ''
/** The .docx to edit; null for any other file. */
const location: NotebookLocation | null = canToggle && /\.docx$/i.test(filePath!) ? { folder: '', categoryPath: [], title, filePath: filePath! } : null
const editing = computed(() => !!location && isEditingFile(tabId, filePath!))

/** Nothing is drawn until it is known how the file was last left. */
const ready = ref(!location || isFileModeKnown(tabId, filePath!))
if (!ready.value) {
  wasLastEdited(filePath!)
    .then((edited) => keepFileMode(tabId, filePath!, edited))
    .catch((error) => console.error('[FastDocView] reading the last editing mode failed', error))
    .finally(() => { ready.value = true })
}
// Edits not saved stay held when the tab shows another page or goes back to reading; closing the tab or the app asks about them.
if (location) useBookViewStore().registerDocumentGuard(tabId, { key: filePath!, title, ...heldFile(location) })

const settings = useSettingsStore()
const conversion = canToggle && !location ? useFastDocViewDocxConversion(tabId, filePath!) : null
const askingConvert = ref(false)
if (canToggle) provideFileEditing({
  state: computed(() => conversion?.state.value ?? 'idle'),
  start: () => {
    if (!location) { askingConvert.value = true; return }
    setEditingFile(tabId, filePath!, true)
    showToast(t(settings.fastDocViewAutoSave ? 'fastDocView.editFile.startedAutoSave' : 'fastDocView.editFile.started'), { duration: 5000 })
  },
  stop: () => setEditingFile(tabId, filePath!, false),
  cancel: () => conversion?.cancel(),
})
function convert() {
  askingConvert.value = false
  void conversion?.convert()
}
</script>

<template>
  <div class="fast-doc-view-route">
    <template v-if="ready">
      <NotebookFastDocView v-if="editing && location" class="fast-doc-view-route-body" :location="location" :tab-id="tabId" @open-failed="setEditingFile(tabId, location.filePath!, false)" />
      <FastDocViewPage v-else class="fast-doc-view-route-body" />
    </template>
    <ConfirmDialog
      v-if="askingConvert" :title="$t('fastDocView.editFile.convertTitle')" :desc="$t('fastDocView.editFile.convertText')"
      :confirm-label="$t('fastDocView.editFile.convert')" safe @confirm="convert" @cancel="askingConvert = false"
    />
  </div>
</template>

<style scoped>
.fast-doc-view-route { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }
.fast-doc-view-route-body { flex: 1 1 auto; min-height: 0; }
</style>
