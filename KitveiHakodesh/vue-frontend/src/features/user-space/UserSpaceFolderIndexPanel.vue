<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconDelete20Regular, IconFolder20Regular, IconFolderAdd20Regular, IconFolderSearch20Regular } from '@iconify-prerendered/vue-fluent'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import { pickFolder, type FolderIndexState } from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUserSpaceIndexes } from './useUserSpaceIndexes'
import FolderIndexLocationChoice from './FolderIndexLocationChoice.vue'
import FolderIndexLocationRow from './FolderIndexLocationRow.vue'

/**
 * The user-space search page's "quick search / index management" tab: the folders with a full-text index (Core
 * UserSpaceFolderIndexes; the HebrewBooks folder's is on its own page). Adding one puts the folder in the catalog too. Add one - a UserSpace computer root or any folder picked on the computer - see each one's live
 * build (the status stream: files, documents, failures, PDFs waiting for their text), and remove one.
 */
const props = defineProps<{
  /** The UserSpace computer roots, offered as one-click adds. */
  computerRoots: string[]
}>()

const { t } = useI18n()
const { userIndexes: indexes, loaded, isIndexed, indexFolder, removeIndex, isBuilding: building } = useUserSpaceIndexes()
const { userSpaceIndexLocationAsked } = storeToRefs(useSettingsStore())
/** Before the first index: where are the indexes kept? (asked once; changeable below at any time) */
const askLocation = computed(() => loaded.value && !indexes.value.length && !userSpaceIndexLocationAsked.value)

const notice = ref<{ message: string; details?: string; severity: 'error' | 'warning' | 'info' } | null>(null)

/** Roots not already inside an indexed folder. */
const offeredRoots = computed(() => props.computerRoots.filter((root) => !isIndexed(root)))

function errorText(e: unknown): string {
  return e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e)
}

async function addFolder(folder: string) {
  notice.value = null
  try {
    const added = await indexFolder(folder)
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
    const result = await removeIndex(folder)
    if (result.deleteError) notice.value = { message: t('userSpace.folderIndex.deleteLeft', { directory: result.directory }), details: result.deleteError, severity: 'warning' }
  } catch (e) {
    logError(`folder indexes: remove ${folder}`, e)
    notice.value = { message: t('userSpace.folderIndex.removeFailed', { folder }), details: errorText(e), severity: 'error' }
  }
}

/** The library index's progress bar, fed by a folder's build: files checked of the files to check (sliding while it lists them). */
function progressPercent(s: FolderIndexState): number {
  return s.filesToCheck > 0 ? Math.min(100, (s.filesChecked / s.filesToCheck) * 100) : 0
}

</script>

<template>
  <!-- data-loaded: the indexes were read (before that the place question cannot show yet); the live test waits on it -->
  <div class="folder-index-panel" :data-loaded="loaded || undefined">
    <FolderIndexLocationChoice v-if="askLocation" location="userSpace" class="fi-location-choice" @chosen="userSpaceIndexLocationAsked = true" />
    <template v-else>
    <FolderIndexLocationRow location="userSpace" />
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
        ><IconFolder20Regular class="fi-icon" /><span class="fi-chip-text" :title="root"><bdi dir="ltr">{{ root }}</bdi></span></button>
        <button type="button" class="fi-chip fi-browse" @click="browse">
          <IconFolderAdd20Regular />
          {{ $t('userSpace.folderIndex.browse') }}
        </button>
      </div>
    </section>

    <MessageBanner v-if="notice" :message="notice.message" :details="notice.details" :severity="notice.severity" @dismiss="notice = null" />

    <p v-if="!indexes.length" class="fi-empty">{{ $t('userSpace.folderIndex.empty') }}</p>

    <div v-if="indexes.length" class="fi-add-title">{{ $t('userSpace.folderIndex.indexedFolders') }}</div>
    <ul class="fi-list">
      <li v-for="s in indexes" :key="s.folder" class="fi-item">
        <div class="fi-head">
          <IconFolderSearch20Regular class="fi-icon" />
          <span class="fi-folder" :title="s.folder"><bdi dir="ltr">{{ s.folder }}</bdi></span>
        </div>
        <div class="fi-sub">
          <span class="fi-status">
            <template v-if="building(s)">{{ s.filesToCheck < 0 ? $t('userSpace.folderIndex.listing') : `${s.filesChecked} / ${s.filesToCheck}` }}</template>
            <template v-else>{{ $t('userSpace.folderIndex.filesCount', { n: s.filesIndexed }) }}</template>
            <template v-if="s.connected === false"> · {{ $t('userSpace.folderIndex.notConnected') }}</template>
            <template v-if="s.pdfsWaitingForText"> · {{ $t('userSpace.folderIndex.pdfsWaiting', { n: s.pdfsWaitingForText }) }}</template>
            <span v-if="s.filesFailed + s.pdfsFailed" class="fi-failed"> · {{ $t('userSpace.folderIndex.failed', { n: s.filesFailed + s.pdfsFailed }) }}</span>
          </span>
          <button type="button" class="bar-btn" :title="$t('userSpace.folderIndex.remove')" @click="removing = s.folder">
            <IconDelete20Regular />
          </button>
        </div>
        <div v-if="building(s)" class="fi-progress" :class="{ indeterminate: s.filesToCheck <= 0 }">
          <div class="fi-progress-fill" :style="{ width: `${progressPercent(s)}%` }" />
        </div>
        <MessageBanner v-if="s.error" :message="$t('userSpace.folderIndex.error')" :details="s.error" severity="error" :dismissible="false" />
        <MessageBanner v-if="s.pdfFailures" :message="$t('userSpace.folderIndex.pdfsFailedDetails', { n: s.pdfsFailed })" :details="s.pdfFailures" severity="warning" :dismissible="false" />
        <MessageBanner v-if="s.fmSidecarProblem" :message="$t('userSpace.folderIndex.sidecarProblem')" :details="s.fmSidecarProblem" severity="warning" :dismissible="false" />
      </li>
    </ul>

    </template>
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
  width: 100%;
  box-sizing: border-box;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 4px 0;
}
.fi-location-choice {
  margin-top: 16px;
}
.fi-add-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  margin-bottom: 6px;
}
.fi-add-row {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
}
.fi-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  padding: 4px 8px;
  border-radius: 4px;
  color: var(--text-primary);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.fi-chip:hover {
  background: var(--hover-bg);
}
.fi-chip-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  /* RTL box: a long path is cut at its start ("…/Parent/Folder"), so the folder's own name stays visible;
     the <bdi dir="ltr"> keeps the path itself reading left to right. */
  direction: rtl;
  text-align: start;
  white-space: nowrap;
}
.fi-browse svg,
.fi-icon {
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  color: var(--text-secondary);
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
}
.fi-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 8px;
  border-top: 1px solid var(--border-color);
}
.fi-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 24px;
}
.fi-folder {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: start;
  font-size: 13px;
  color: var(--text-primary);
}
.fi-sub {
  display: flex;
  align-items: center;
  gap: 8px;
  /* Under the path, starting where the path starts (after the icon). */
  padding-inline-start: 26px;
}
.fi-status {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.fi-progress {
  height: 2px;
  border-radius: 1px;
  background: color-mix(in srgb, var(--text-secondary) 20%, transparent);
  overflow: hidden;
}
.fi-progress-fill {
  height: 100%;
  background: var(--accent-color);
  transition: width 0.3s ease;
}
.fi-progress.indeterminate .fi-progress-fill {
  width: 30% !important;
  animation: fi-slide 1.2s ease-in-out infinite;
}
@keyframes fi-slide {
  from { margin-inline-start: -30%; }
  to { margin-inline-start: 100%; }
}
.fi-failed {
  color: var(--status-danger);
}
</style>
