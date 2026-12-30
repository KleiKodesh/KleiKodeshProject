<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconDelete20Regular, IconFolderAdd20Regular, IconFolderSearch20Regular, IconLibrary20Regular, IconPause20Regular, IconPlay20Regular } from '@iconify-prerendered/vue-fluent'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import { pickFolder, type FolderIndexState } from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUserSpaceIndexes } from './useUserSpaceIndexes'
import { isSameOrUnder } from './folderSearchScope'
import { isSamePath } from './userSpaceIndexRules'
import FolderIndexLocationChoice from './FolderIndexLocationChoice.vue'
import UserSpaceCatalogPicker from './UserSpaceCatalogPicker.vue'
import { useUserSpaceStore, userSpaceRootKey } from '@/stores/userSpaceStore'
import FolderIndexLocationRow from './FolderIndexLocationRow.vue'

/**
 * The user-space search page's "quick search / index management" tab: every UserSpace computer folder, with a full-text index (Core
 * UserSpaceFolderIndexes; the HebrewBooks folder's is on its own page) or without one yet (a button builds it). Adding one puts the folder in the catalog too. Add any folder picked on the computer, see each one's live
 * build (the status stream: files, documents, failures, PDFs waiting for their text), and remove one.
 */
const props = defineProps<{
  /** The UserSpace computer folders; `offline`: the drive is not connected. */
  computerRoots: { path: string; offline: boolean }[]
}>()

const { t } = useI18n()
const { indexes: allIndexes, userIndexes: indexes, loaded, isIndexed, indexFolder, removeIndex, setPaused, isBuilding: building } = useUserSpaceIndexes()
const { userSpaceIndexLocationAsked } = storeToRefs(useSettingsStore())
/** Before the first index: where are the indexes kept? (asked once; changeable below at any time) */
const askLocation = computed(() => loaded.value && !indexes.value.length && !userSpaceIndexLocationAsked.value)

const notice = ref<{ message: string; details?: string; severity: 'error' | 'warning' | 'info' } | null>(null)

/** The UserSpace folders without an index entry of their own; `holder`: the indexed folder around it, whose index serves it. */
const otherRoots = computed(() => !loaded.value ? [] : props.computerRoots
  .filter((root) => !indexes.value.some((i) => isSamePath(i.folder, root.path)))
  .map((root) => ({ ...root, holder: isIndexed(root.path) ? holderOf(root.path) : '' })))

function errorText(e: unknown): string {
  return e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e)
}

/** The innermost indexed folder that is `folder` or around it; '' = none. */
function holderOf(folder: string): string {
  return allIndexes.value
    .map((i) => i.folder)
    .filter((f) => isSameOrUnder(folder, f))
    .reduce((a, b) => (b.length > a.length ? b : a), '')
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

// ── Catalog folders: searched in the library's own index, so adding one to UserSpace is all it takes ──
const store = useUserSpaceStore()
const catalogBtn = ref<HTMLElement | null>(null)
const isPicking = ref(false)
const catalogRoots = computed(() => store.roots.filter((root) => root.kind !== 'computer').map((root) => ({ key: userSpaceRootKey(root), title: root.title })))
function addFromCatalog(add: () => boolean) {
  isPicking.value = false
  notice.value = add() ? null : { message: t('userSpace.alreadyAdded'), severity: 'info' }
}

/** Building or still reading PDF texts: the work a pause stops. */
const hasWork = (s: FolderIndexState) => building(s) || s.pdfsWaitingForText > 0
/** The folder whose pause or resume is on its way. */
const pausing = ref<string | null>(null)
async function togglePaused(s: FolderIndexState) {
  notice.value = null
  pausing.value = s.folder
  const paused = !s.paused
  try {
    await setPaused(s.folder, paused)
  } catch (e) {
    logError(`folder indexes: ${paused ? 'pause' : 'resume'} ${s.folder}`, e)
    notice.value = { message: t(paused ? 'userSpace.folderIndex.pauseFailed' : 'userSpace.folderIndex.resumeFailed', { folder: s.folder }), details: errorText(e), severity: 'error' }
  } finally {
    pausing.value = null
  }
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
        <button type="button" class="fi-chip fi-browse" @click="browse">
          <IconFolderAdd20Regular />
          {{ $t('userSpace.folderIndex.browse') }}
        </button>
        <button ref="catalogBtn" type="button" class="fi-chip fi-browse" @click="isPicking = !isPicking">
          <IconLibrary20Regular />
          {{ $t('userSpace.addCatalogFolder') }}
        </button>
        <UserSpaceCatalogPicker
          v-if="isPicking"
          :anchor="catalogBtn"
          @pick="(folder) => addFromCatalog(() => store.addCatalogCategory(folder.id, folder.title))"
          @pick-all="addFromCatalog(() => store.addWholeCatalog($t('userSpace.wholeCatalog')))"
          @cancel="isPicking = false"
        />
      </div>
    </section>
    </template>

    <MessageBanner v-if="notice" :message="notice.message" :details="notice.details" :severity="notice.severity" @dismiss="notice = null" />

    <p v-if="!askLocation && !indexes.length && !otherRoots.length && !catalogRoots.length" class="fi-empty">{{ $t('userSpace.folderIndex.empty') }}</p>

    <div v-if="indexes.length || otherRoots.length || catalogRoots.length" class="fi-add-title">{{ $t('userSpace.folderIndex.indexedFolders') }}</div>
    <ul class="fi-list">
      <li v-for="s in indexes" :key="s.folder" class="fi-item">
        <div class="fi-head">
          <IconFolderSearch20Regular class="fi-icon" />
          <span class="fi-folder" :title="s.folder"><bdi dir="ltr">{{ s.folder }}</bdi></span>
        </div>
        <div class="fi-sub">
          <span class="fi-status">
            <template v-if="s.paused">{{ $t('userSpace.folderIndex.paused') }} · </template>
            <template v-if="building(s) && !s.paused">{{ s.filesToCheck < 0 ? $t('userSpace.folderIndex.listing') : `${s.filesChecked} / ${s.filesToCheck}` }}</template>
            <template v-else>{{ $t('userSpace.folderIndex.filesCount', { n: s.documents }) }}</template>
            <template v-if="s.connected === false"> · {{ $t('userSpace.folderIndex.notConnected') }}</template>
            <template v-if="s.pdfsWaitingForText"> · {{ $t('userSpace.folderIndex.pdfsWaiting', { n: s.pdfsWaitingForText }) }}</template>
            <span v-if="s.filesFailed + s.pdfsFailed" class="fi-failed"> · {{ $t('userSpace.folderIndex.failed', { n: s.filesFailed + s.pdfsFailed }) }}</span>
          </span>
          <button
            v-if="s.paused || hasWork(s)"
            type="button"
            class="bar-btn"
            :title="s.paused ? $t('userSpace.folderIndex.resume') : $t('userSpace.folderIndex.pause')"
            :disabled="pausing === s.folder"
            @click="togglePaused(s)"
          >
            <IconPlay20Regular v-if="s.paused" class="fi-resume" />
            <IconPause20Regular v-else />
          </button>
          <button type="button" class="bar-btn" :title="$t('userSpace.folderIndex.remove')" @click="removing = s.folder">
            <IconDelete20Regular />
          </button>
        </div>
        <div v-if="building(s) && !s.paused" class="fi-progress" :class="{ indeterminate: s.filesToCheck <= 0 }">
          <div class="fi-progress-fill" :style="{ width: `${progressPercent(s)}%` }" />
        </div>
        <MessageBanner v-if="s.error" :message="$t('userSpace.folderIndex.error')" :details="s.error" severity="error" :dismissible="false" />
        <MessageBanner v-if="s.pdfFailures" :message="$t('userSpace.folderIndex.pdfsFailedDetails', { n: s.pdfsFailed })" :details="s.pdfFailures" severity="warning" :dismissible="false" />
        <MessageBanner v-if="s.fmSidecarProblem" :message="$t('userSpace.folderIndex.sidecarProblem')" :details="s.fmSidecarProblem" severity="warning" :dismissible="false" />
      </li>
      <li v-for="root in otherRoots" :key="root.path" class="fi-item">
        <div class="fi-head">
          <IconFolderSearch20Regular class="fi-icon" />
          <span class="fi-folder" :title="root.path"><bdi dir="ltr">{{ root.path }}</bdi></span>
        </div>
        <div class="fi-sub">
          <span class="fi-status" :class="{ 'fi-wrap': root.holder }">
            {{ root.holder ? $t('userSpace.folderIndex.alreadyIndexed', { folder: root.holder }) : $t('userSpace.folderIndex.noIndex') }}
            <template v-if="root.offline"> · {{ $t('userSpace.folderIndex.notConnected') }}</template>
          </span>
          <!-- the place question above comes before the first index -->
          <button
            v-if="!root.holder && !root.offline && !askLocation"
            type="button"
            class="bar-btn"
            :title="$t('userSpace.folderIndex.activate')"
            @click="addFolder(root.path)"
          >
            <IconFolderAdd20Regular />
          </button>
        </div>
      </li>
      <li v-for="root in catalogRoots" :key="root.key" class="fi-item">
        <div class="fi-head">
          <IconLibrary20Regular class="fi-icon" />
          <span class="fi-folder" :title="root.title">{{ root.title }}</span>
        </div>
        <div class="fi-sub"><span class="fi-status">{{ $t('userSpace.folderIndex.inLibraryIndex') }}</span></div>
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
  /* RTL box: a long path is cut at its start ("…/Parent/Folder"), so the folder's own name stays visible;
     the <bdi dir="ltr"> keeps the path itself reading left to right. */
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
.fi-wrap {
  white-space: normal;
  overflow-wrap: anywhere;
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
[dir='rtl'] .fi-resume {
  transform: scaleX(-1);
}
.fi-failed {
  color: var(--status-danger);
}
</style>
