<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconDelete20Regular, IconFolderAdd20Regular } from '@iconify-prerendered/vue-fluent'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import FullTextSearchIndexingOverlay from '@/features/full-text-search/FullTextSearchIndexingOverlay.vue'
import type { IndexingState } from '@/features/full-text-search/useFullTextSearchIndexingStatus'
import { pickFolder, type FolderIndexState } from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'
import { useFolderIndexes } from './useFolderIndexes'
import { isSameOrUnder } from './folderSearchScope'

/**
 * The user-space search page's "quick search / index management" tab: the folders with a full-text index (Core
 * UserSpaceFolderIndexes). Add one - a UserSpace computer root or any folder picked on the computer - see each one's live
 * build (the status stream: files, documents, failures, PDFs waiting for their text), and remove one.
 */
const props = defineProps<{
  /** The UserSpace computer roots, offered as one-click adds. */
  computerRoots: string[]
}>()

const { t } = useI18n()
const { indexes, add, remove, isBuilding: building } = useFolderIndexes()

const notice = ref<{ message: string; details?: string; severity: 'error' | 'warning' | 'info' } | null>(null)

/** Roots not already inside an indexed folder. */
const offeredRoots = computed(() => props.computerRoots.filter((root) => !indexes.value.some((s) => isSameOrUnder(root, s.folder))))

function errorText(e: unknown): string {
  return e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e)
}

async function addFolder(folder: string) {
  notice.value = null
  try {
    const added = await add(folder)
    if (!added.created) notice.value = { message: t('userSpace.folderIndex.alreadyIndexed', { folder: added.folder }), severity: 'info' }
  } catch (e) {
    logError(`folder indexes: add ${folder}`, e)
    notice.value = { message: t('userSpace.folderIndex.addFailed', { folder }), details: errorText(e), severity: 'error' }
  }
}
async function browse() {
  const folder = await pickFolder(t('userSpace.folderIndex.add'))
  if (folder) await addFolder(folder)
}

const removing = ref<string | null>(null)
async function confirmRemove() {
  const folder = removing.value
  removing.value = null
  if (!folder) return
  notice.value = null
  try {
    const result = await remove(folder)
    if (result.deleteError) notice.value = { message: t('userSpace.folderIndex.deleteLeft', { directory: result.directory }), details: result.deleteError, severity: 'warning' }
  } catch (e) {
    logError(`folder indexes: remove ${folder}`, e)
    notice.value = { message: t('userSpace.folderIndex.removeFailed', { folder }), details: errorText(e), severity: 'error' }
  }
}

/** The library index's progress bar, fed by a folder's build: files checked of the files to check (sliding while it lists them). */
function barState(s: FolderIndexState): IndexingState {
  const listing = s.filesToCheck < 0
  const percentage = listing || s.filesToCheck === 0 ? 0 : Math.min(100, (s.filesChecked / s.filesToCheck) * 100)
  return {
    isReady: s.lastPassUtcMs > 0, isIndexing: true, percentage, processedChunks: s.filesChecked, totalChunks: Math.max(0, s.filesToCheck),
    dbNotFound: false, buildFailed: false, isMerging: listing || s.phase !== 'building', mergePassesDone: 0, mergePassesExpected: 0, bookOrder: 'catalogOrder',
  }
}

function lastPass(s: FolderIndexState): string {
  return s.lastPassUtcMs > 0 ? new Date(s.lastPassUtcMs).toLocaleString() : ''
}
</script>

<template>
  <div class="folder-index-panel">
    <section class="fi-add">
      <div class="fi-add-title">{{ $t('userSpace.folderIndex.add') }}</div>
      <div class="fi-add-row">
        <button
          v-for="root in offeredRoots"
          :key="root"
          type="button"
          class="fi-chip"
          :title="root"
          @click="addFolder(root)"
        >{{ root }}</button>
        <button type="button" class="fi-chip fi-browse" @click="browse">
          <IconFolderAdd20Regular />
          {{ $t('userSpace.folderIndex.browse') }}
        </button>
      </div>
    </section>

    <MessageBanner v-if="notice" :message="notice.message" :details="notice.details" :severity="notice.severity" @dismiss="notice = null" />

    <p v-if="!indexes.length" class="fi-empty">{{ $t('userSpace.folderIndex.empty') }}</p>

    <ul class="fi-list">
      <li v-for="s in indexes" :key="s.folder" class="fi-item">
        <div class="fi-head">
          <span class="fi-folder" :title="s.folder">{{ s.folder }}</span>
          <span class="fi-phase">{{ $t(`userSpace.folderIndex.phase.${s.phase}`) }}</span>
          <button type="button" class="bar-btn" :title="$t('userSpace.folderIndex.remove')" @click="removing = s.folder">
            <IconDelete20Regular />
          </button>
        </div>
        <FullTextSearchIndexingOverlay v-if="building(s)" :state="barState(s)">
          <template #message>{{ s.filesToCheck < 0 ? $t('userSpace.folderIndex.listing') : $t('userSpace.folderIndex.building') }}</template>
          <template #count>{{ s.filesToCheck < 0 ? s.filesChecked : `${s.filesChecked} / ${s.filesToCheck}` }}</template>
        </FullTextSearchIndexingOverlay>
        <div class="fi-counts">
          <span>{{ $t('userSpace.folderIndex.counts', { files: s.filesIndexed, documents: s.documents }) }}</span>
          <span v-if="s.filesFailed" class="fi-failed">{{ $t('userSpace.folderIndex.failed', { n: s.filesFailed }) }}</span>
          <span v-if="s.pdfsWaitingForText">{{ $t('userSpace.folderIndex.pdfsWaiting', { n: s.pdfsWaitingForText }) }}</span>
          <span v-if="s.pdfsFailed" class="fi-failed">{{ $t('userSpace.folderIndex.pdfsFailed', { n: s.pdfsFailed }) }}</span>
          <span v-if="lastPass(s)">{{ $t('userSpace.folderIndex.lastPass', { time: lastPass(s) }) }}</span>
        </div>
        <MessageBanner v-if="s.error" :message="$t('userSpace.folderIndex.error')" :details="s.error" severity="error" :dismissible="false" />
        <MessageBanner v-if="s.pdfFailures" :message="$t('userSpace.folderIndex.pdfsFailedDetails', { n: s.pdfsFailed })" :details="s.pdfFailures" severity="warning" :dismissible="false" />
        <MessageBanner v-if="s.fmSidecarProblem" :message="$t('userSpace.folderIndex.sidecarProblem')" :details="s.fmSidecarProblem" severity="warning" :dismissible="false" />
      </li>
    </ul>

    <ConfirmDialog
      v-if="removing"
      :title="$t('userSpace.folderIndex.removeConfirm', { folder: removing })"
      :desc="$t('userSpace.folderIndex.removeConfirmDesc')"
      @confirm="confirmRemove"
      @cancel="removing = null"
    />
  </div>
</template>

<style scoped>
.folder-index-panel {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 16px;
}
.fi-add-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  margin-bottom: 6px;
}
.fi-add-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.fi-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 4px 10px;
  border: 1px solid var(--border-color);
  border-radius: 14px;
  color: var(--text-primary);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  direction: ltr;
}
.fi-chip:hover {
  background: var(--hover-bg);
}
.fi-browse {
  direction: inherit;
}
.fi-browse svg {
  width: 16px;
  height: 16px;
}
.fi-empty {
  color: var(--text-secondary);
  font-size: 13px;
}
.fi-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.fi-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
}
.fi-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.fi-folder {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: ltr;
  text-align: end;
  font-size: 13px;
  color: var(--text-primary);
}
.fi-phase {
  font-size: 12px;
  color: var(--text-secondary);
}
.fi-counts {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  font-size: 12px;
  color: var(--text-secondary);
}
.fi-failed {
  color: var(--status-danger);
}
</style>
