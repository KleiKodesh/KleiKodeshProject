<script setup lang="ts">
import { ref } from 'vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import FolderIndexLocationRow from '@/features/user-space/FolderIndexLocationRow.vue'
import AppPill from '@/components/AppPill.vue'
import { folderIndexSetPaused, type FolderIndexState, type HebrewBooksDtSearchStatus } from '@/webview-host/bridge'

/**
 * The HebrewBooks search page's "index" tab in the options panel: the HebrewBooks folder's full-text index - its state (books
 * indexed, PDFs whose text is still being read, failures) or, when there is none, the button that builds it; where the index is
 * kept (changeable at any time), and stopping / deleting it.
 * On top, what the page searches with (changeable at any time): our index, or the user's DT search (hbsearch.exe) - for which it
 * shows the exe and the library in use (each changeable, or back to found by itself) and hbsearch's state.
 */
defineProps<{
  folder: string
  index: FolderIndexState | null
  building: boolean
  /** The index is the HebrewBooks folder's own (not one of a folder above it): it can be stopped / deleted here. */
  own: boolean
  engine: 'ours' | 'dt'
  dtStatus: HebrewBooksDtSearchStatus | null
  dtChecking: boolean
  /** The user's choices ("" = found by itself). */
  dtExePath: string
  dtDataRoot: string
}>()
const emit = defineEmits<{
  build: []; delete: []; setEngine: [engine: 'ours' | 'dt']
  chooseDtExe: []; chooseDtDataRoot: []; resetDtExe: []; resetDtDataRoot: []; refreshDt: []
}>()
const confirming = ref(false)

const isBuilding = (s: FolderIndexState) => s.phase === 'opening' || s.phase === 'queued' || s.phase === 'building'
/** Building or still reading PDF texts: the work a pause stops. */
const hasWork = (s: FolderIndexState) => isBuilding(s) || s.pdfsWaitingForText > 0
const pausing = ref(false)
async function setPaused(s: FolderIndexState, paused: boolean) {
  pausing.value = true
  try { await folderIndexSetPaused(s.folder, paused) }
  catch (error) { console.error('HebrewBooks index: pause/resume failed', error) }
  finally { pausing.value = false }
}
</script>

<template>
  <div class="hb-index-panel">
    <div class="hb-engine" role="radiogroup" :aria-label="$t('hebrewBooks.fts.dt.engineLabel')">
      <AppPill role="radio" :aria-checked="engine === 'ours'" :active="engine === 'ours'" @click="emit('setEngine', 'ours')">{{ $t('hebrewBooks.fts.dt.engineOurs') }}</AppPill>
      <AppPill role="radio" :aria-checked="engine === 'dt'" :active="engine === 'dt'" @click="emit('setEngine', 'dt')">{{ $t('hebrewBooks.fts.dt.engineDt') }}</AppPill>
    </div>
    <template v-if="engine === 'dt'">
      <div class="hb-index-line">
        <template v-if="!dtStatus">{{ dtChecking ? $t('hebrewBooks.fts.dt.starting') : '' }}</template>
        <template v-else-if="dtStatus.error" />
        <template v-else-if="!dtStatus.exePath">{{ $t('hebrewBooks.fts.dt.noExe') }}</template>
        <template v-else-if="dtStatus.needsPortPermission">{{ $t('hebrewBooks.fts.dt.stateNeedsPermission') }}</template>
        <template v-else-if="!dtStatus.running && dtStatus.dataRoot">{{ $t('hebrewBooks.fts.dt.stateStopped') }}</template>
        <template v-else-if="!dtStatus.searchable">{{ dtStatus.reason || $t('hebrewBooks.fts.dt.notSearchable') }}</template>
        <template v-else-if="dtStatus.warmingUp">{{ $t('hebrewBooks.fts.dt.warmingUp') }}</template>
        <template v-else>{{ $t('hebrewBooks.fts.dt.stateReady') }}</template>
      </div>
      <MessageBanner v-if="dtStatus?.error" :message="$t('hebrewBooks.fts.dt.stateError')" :details="dtStatus.error" severity="error" :dismissible="false" />
      <p v-if="dtStatus?.usesInstalledService" class="hb-index-hint">{{ $t('hebrewBooks.fts.dt.usesInstalled') }}</p>

      <div class="hb-dt-row">
        <span class="hb-dt-label">{{ $t('hebrewBooks.fts.dt.exeLabel') }}</span>
        <span class="hb-index-folder" :title="dtStatus?.exePath || dtExePath">
          <bdi dir="ltr">{{ dtStatus?.exePath || dtExePath || $t('hebrewBooks.fts.dt.notFound') }}</bdi>
        </span>
        <span class="hb-dt-actions">
          <button type="button" class="hb-index-delete" @click="emit('chooseDtExe')">{{ $t('hebrewBooks.fts.dt.change') }}</button>
          <button v-if="dtExePath" type="button" class="hb-index-delete" @click="emit('resetDtExe')">{{ $t('hebrewBooks.fts.dt.automatic') }}</button>
        </span>
      </div>
      <div class="hb-dt-row">
        <span class="hb-dt-label">{{ $t('hebrewBooks.fts.dt.libraryLabel') }}</span>
        <span class="hb-index-folder" :title="dtStatus?.dataRoot || dtDataRoot">
          <bdi dir="ltr">{{ dtStatus?.dataRoot || dtDataRoot || $t('hebrewBooks.fts.dt.libraryAuto') }}</bdi>
        </span>
        <span class="hb-dt-actions">
          <button type="button" class="hb-index-delete" @click="emit('chooseDtDataRoot')">{{ $t('hebrewBooks.fts.dt.change') }}</button>
          <button v-if="dtDataRoot" type="button" class="hb-index-delete" @click="emit('resetDtDataRoot')">{{ $t('hebrewBooks.fts.dt.automatic') }}</button>
        </span>
      </div>
      <p class="hb-index-hint">{{ $t('hebrewBooks.fts.dt.hint') }}</p>
      <button type="button" class="hb-index-delete" :disabled="dtChecking" @click="emit('refreshDt')">{{ $t('hebrewBooks.fts.dt.checkAgain') }}</button>
    </template>
    <template v-else>
    <div class="hb-index-folder" :title="folder"><bdi dir="ltr">{{ folder }}</bdi></div>
    <template v-if="index">
      <div class="hb-index-line">
        <template v-if="isBuilding(index) && index.lastPassUtcMs === 0">
          {{ index.filesToCheck < 0 ? $t('hebrewBooks.fts.listing') : $t('hebrewBooks.fts.building', { done: index.filesChecked, total: index.filesToCheck }) }}
        </template>
        <template v-else>{{ $t('hebrewBooks.fts.booksIndexed', { n: index.documents.toLocaleString() }) }}</template>
        <template v-if="index.pdfsWaitingForText"> · {{ $t('hebrewBooks.fts.pdfsWaiting', { n: index.pdfsWaitingForText.toLocaleString() }) }}</template>
      </div>
      <p v-if="index.paused" class="hb-index-hint">{{ $t('hebrewBooks.fts.paused') }}</p>
      <p v-else class="hb-index-hint">{{ $t('hebrewBooks.fts.autoUpdate') }}</p>
      <MessageBanner v-if="index.error" :message="$t('userSpace.folderIndex.error')" :details="index.error" severity="error" :dismissible="false" />
      <MessageBanner v-if="index.pdfFailures" :message="$t('userSpace.folderIndex.pdfsFailedDetails', { n: index.pdfsFailed })" :details="index.pdfFailures" severity="warning" :dismissible="false" />
      <p v-if="!own" class="hb-index-hint">{{ $t('hebrewBooks.fts.coveredBy', { folder: index.folder }) }}</p>
      <button v-if="own && (index.paused || hasWork(index))" type="button" class="hb-index-delete" :disabled="pausing" @click="setPaused(index, !index.paused)">
        {{ index.paused ? $t('hebrewBooks.fts.resume') : $t('hebrewBooks.fts.pause') }}
      </button>
      <button v-if="own" type="button" class="hb-index-delete" @click="confirming = true">
        {{ isBuilding(index) ? $t('hebrewBooks.fts.cancelBuild') : $t('hebrewBooks.fts.deleteIndex') }}
      </button>
    </template>
    <template v-else>
      <p class="hb-index-hint">{{ $t('hebrewBooks.fts.noIndex') }}</p>
      <button type="button" class="hb-index-build" :disabled="building" @click="emit('build')">{{ $t('hebrewBooks.fts.build') }}</button>
    </template>
    <FolderIndexLocationRow v-if="!index || own" location="hebrewBooks" />
    </template>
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
.hb-engine {
  display: flex;
  gap: 6px;
}
.hb-dt-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.hb-dt-label {
  font-size: 12px;
  color: var(--text-primary);
}
.hb-dt-actions {
  display: flex;
  gap: 6px;
}
.hb-index-delete:disabled,
.hb-index-build:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
