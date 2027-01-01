<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconArrowSync20Regular, IconDatabaseLink20Regular, IconDelete20Regular } from '@iconify-prerendered/vue-fluent'
import SettingRow from './SettingRow.vue'
import IconExtensionLibrary from '@/components/IconExtensionLibrary.vue'
import { extensionLibraryColor } from '@/utils/extensionLibrary'
import SettingsPagePathField from './SettingsPagePathField.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import LibraryDownloadProgress from '@/components/LibraryDownloadProgress.vue'
import { deleteOwnLibrary, ownLibraryInfo } from '@/webview-host/ownLibraryOffer'
import { showToast } from '@/composables/useToast'
import { logError } from '@/utils/errorLog'
import { onDbPathChanged } from '@/webview-host/seforimDb'
import {
  listAdditionalLibraries,
  addAdditionalLibrary,
  removeAdditionalLibrary,
  countAdditionalLibraryUserData,
  deleteAdditionalLibraryUserData,
  checkAdditionalLibraryUpdate,
  setAdditionalLibraryAutoUpdate,
  setAdditionalLibraryEnabled,
  setAdditionalLibraryHideDuplicates,
  renameAdditionalLibrary,
  startAdditionalLibraryUpdate,
  additionalLibraryUpdateStatus,
  type AdditionalLibraryUpdateStatus,
  type AdditionalLibrary,
  type AdditionalLibraryUpdate,
} from '@/webview-host/seforimApi'
import { useSeforimLibraryDownload } from '@/composables/useSeforimLibraryDownload'
import {
  clearDbPath,
  getDbPathInfo,
  setDbPath,
  pickDbPath as pickDbPathWithDialog,
  pickLibraryArchivePath,
  pickLocalFilePath,
  isOwnSeforimLibraryInUse,
  getTurnOffLibraryUpdates,
  checkSeforimLibraryUpdateNow,
  type SeforimLibraryUpdateCheck,
} from '@/webview-host/bridge'

// The KitveiHakodesh service owns the database path: it validates, persists (one registry
// value for every runtime) and restarts on the new DB. The page then reloads.
const { t } = useI18n()

const dbPath = ref('')
const dbExists = ref(true)
const isOwnLibrary = ref(false)
const isUpdatesOff = ref(false)

onMounted(async () => {
  const [info, own, off] = await Promise.all([getDbPathInfo(), isOwnSeforimLibraryInUse(), getTurnOffLibraryUpdates()])
  if (info) {
    dbPath.value = info.path
    dbExists.value = info.exists
  }
  isOwnLibrary.value = own
  isUpdatesOff.value = off === true
  await loadLibraries()
})

async function pickDbPath() {
  const picked = await pickDbPathWithDialog()
  if (!picked) return
  const previous = dbPath.value
  dbPath.value = picked
  await onDbPathChanged(previous, picked)
}

async function commitDbPath(newPath: string) {
  const prev = dbPath.value
  try {
    const saved = await setDbPath(newPath)
    dbPath.value = saved
    await onDbPathChanged(prev, saved)
  } catch (err) {
    console.error('[settings] setDbPath failed:', err)
    dbPath.value = prev
  }
}

async function resetDbPath() {
  const previous = dbPath.value
  const defaultPath = await clearDbPath()
  if (defaultPath !== null) {
    dbPath.value = defaultPath
    await onDbPathChanged(previous, defaultPath)
  }
}

// "Check now": only for our own copy while updates are on. The answer is one line under the button;
// a newer release then installs in the background and the download status shows its progress.
const isChecking = ref(false)
const checkResult = ref<SeforimLibraryUpdateCheck | ''>('')

async function checkNow() {
  isChecking.value = true
  checkResult.value = ''
  try {
    checkResult.value = await checkSeforimLibraryUpdateNow()
  } finally {
    isChecking.value = false
  }
}

// Download / import of this app's own copy; only offered while no library is in use.
// A library of Otzaria or Zayit is updated by those apps, not here.
const libraryDownload = useSeforimLibraryDownload()

async function importLibraryFile() {
  const path = await pickLibraryArchivePath()
  if (path) await libraryDownload.importArchive(path)
}

// Our own copy only: its download or update on its way here, and deleting it (which stops that too).
const isOwnOnTheWay = computed(() => libraryDownload.isLibraryOnTheWay.value || libraryDownload.isReplacementOnTheWay.value)
const isProgressShown = computed(
  () => isOwnOnTheWay.value || (isOwnLibrary.value && libraryDownload.isRunning.value && libraryDownload.statusText.value !== ''),
)
const deletion = ref<{ gigabytes: string; hasOther: boolean } | null>(null)
const isDeleting = ref(false)

async function askToDelete() {
  const own = await ownLibraryInfo().catch(() => null)
  deletion.value = { gigabytes: ((own?.sizeBytes ?? 0) / 1024 ** 3).toFixed(1), hasOther: own?.hasOther ?? false }
}

async function deleteLibrary() {
  deletion.value = null
  isDeleting.value = true
  let result: Awaited<ReturnType<typeof deleteOwnLibrary>> = 'inUse'
  try {
    result = await deleteOwnLibrary()
  } catch (e) {
    logError('settings: delete the library', e)
  } finally {
    isDeleting.value = false
  }
  if (result !== 'deleted') showToast(t(result === 'notes' ? 'settings.advanced.libraryDeleteFailedNotes' : 'settings.advanced.libraryDeleteFailed'), { variant: 'error' })
}

// ── More book libraries ───────────────────────────────────────────────────────
// Extra book databases (files like the main seforim.db), listed right here. The service keeps
// the list; every add / remove is saved at once.

const libraries = ref<AdditionalLibrary[]>([])
const isLibrariesLoading = ref(true)
const isLibrariesBusy = ref(false)
const librariesError = ref('')
const isLibrariesChanged = ref(false)

async function resumeRunningUpdates() {
  for (const library of libraries.value) {
    try {
      const status = await additionalLibraryUpdateStatus(library.slot)
      if (status.phase !== 'idle' && status.phase !== 'done') {
        updateStatuses.value[library.slot] = status
        updatePoll ??= setInterval(pollUpdates, 1000)
      }
    } catch (error) {
      console.error('[settings] additionalLibraryUpdateStatus failed:', error)
    }
  }
}

async function loadLibraries() {
  try {
    libraries.value = await listAdditionalLibraries()
    void resumeRunningUpdates()
  } catch (error) {
    console.error('[settings] listAdditionalLibraries failed:', error)
    librariesError.value = error instanceof Error ? error.message : t('settings.libraries.listFailed')
  } finally {
    isLibrariesLoading.value = false
  }
}

async function changeLibraries(change: () => Promise<AdditionalLibrary[]>) {
  isLibrariesBusy.value = true
  librariesError.value = ''
  try {
    libraries.value = await change()
    isLibrariesChanged.value = true
  } catch (error) {
    console.error('[settings] additional libraries change failed:', error)
    librariesError.value = error instanceof Error ? error.message : t('settings.libraries.pickFailed')
  } finally {
    isLibrariesBusy.value = false
  }
}

async function addLibrary() {
  const picked = await pickLocalFilePath({ dbOnly: true })
  if (!picked) return
  // No name given: the service picks a short tag (the library's own display name, else the file name without its version).
  await changeLibraries(() => addAdditionalLibrary(picked.filePath, ''))
}

// "Check for update" on an extra library: asks its own signed manifest; nothing is downloaded.
const updateChecks = ref<Record<number, AdditionalLibraryUpdate | 'checking'>>({})

async function checkLibraryUpdate(slot: number) {
  const run = updateStatuses.value[slot]
  if (run && (run.phase === 'done' || run.phase === 'idle')) delete updateStatuses.value[slot]
  updateChecks.value[slot] = 'checking'
  try {
    updateChecks.value[slot] = await checkAdditionalLibraryUpdate(slot)
  } catch (error) {
    console.error('[settings] checkAdditionalLibraryUpdate failed:', error)
    updateChecks.value[slot] = {
      slot, hasUpdateSource: true, installedVersion: 0, latestVersion: 0, updateAvailable: false,
      releaseNotes: '', fullDownloadBytes: 0, patchDownloadBytes: 0,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

// "Update now": the service downloads, verifies and replaces the file in the background; this polls it.
const updateStatuses = ref<Record<number, AdditionalLibraryUpdateStatus>>({})
let updatePoll: ReturnType<typeof setInterval> | null = null

async function updateLibrary(slot: number) {
  try {
    updateStatuses.value[slot] = await startAdditionalLibraryUpdate(slot)
  } catch (error) {
    console.error('[settings] startAdditionalLibraryUpdate failed:', error)
    updateStatuses.value[slot] = { slot, phase: 'idle', done: 0, total: 0, version: 0, error: error instanceof Error ? error.message : String(error), patchFallbackReason: '', movedLines: 0, unmatchedLines: 0 }
    return
  }
  updatePoll ??= setInterval(pollUpdates, 1000)
}

async function pollUpdates() {
  let running = false
  for (const slot of Object.keys(updateStatuses.value).map(Number)) {
    const before = updateStatuses.value[slot]
    if (!before) continue
    if (before.phase === 'done' || (before.phase === 'idle' && before.error)) continue
    try {
      let now = await additionalLibraryUpdateStatus(slot)
      if (now.phase === 'idle' && !now.error && before.phase !== 'idle') {
        // It was running and the service now knows nothing of it: the service restarted mid-update.
        now = { ...now, error: 'The update stopped unexpectedly (the service restarted?). The downloaded part is kept; try again.' }
      }
      if (now.patchFallbackReason && now.patchFallbackReason !== before.patchFallbackReason)
        console.warn('[settings] library update: patch not used, full download instead:', now.patchFallbackReason)
      updateStatuses.value[slot] = now
      if (now.phase === 'done') {
        delete updateChecks.value[slot]
        isLibrariesChanged.value = true
      }
      if (now.error) console.error('[settings] library update failed:', now.error)
      else if (now.phase !== 'done') running = true
    } catch (error) {
      console.error('[settings] additionalLibraryUpdateStatus failed:', error)
      running = true   // one failed call (a service restart, a pipe hiccup) must not end the polling
    }
  }
  if (!running && updatePoll) {
    clearInterval(updatePoll)
    updatePoll = null
  }
}

onBeforeUnmount(() => {
  if (updatePoll) clearInterval(updatePoll)
})

/** The one line shown while an update runs, after it, or when it failed; '' when none was started. */
function updateRunLine(slot: number): string {
  const s = updateStatuses.value[slot]
  if (!s) return ''
  if (s.error) return t('settings.libraries.updateFailed', { error: s.error.split('\n')[0] })
  const mb = (bytes: number) => Math.round(bytes / 1048576)
  const percent = (s.total > 0 ? Math.floor((s.done * 100) / s.total) : 0)
  switch (s.phase) {
    case 'checking':
      return t('settings.libraries.updating', { phase: t('settings.libraries.phaseChecking', { percent }) })
    case 'downloading-patch':
      return t('settings.libraries.updating', { phase: t('settings.libraries.phaseDownloadingPatch', { done: mb(s.done), total: mb(s.total) }) })
    case 'patching':
      return t('settings.libraries.updating', { phase: t('settings.libraries.phasePatching', { percent }) })
    case 'downloading': {
      const line = t('settings.libraries.updating', { phase: t('settings.libraries.phaseDownloading', { done: mb(s.done), total: mb(s.total) }) })
      return s.patchFallbackReason ? line + ' ' + t('settings.libraries.patchNotUsed') : line
    }
    case 'unpacking':
      return t('settings.libraries.updating', { phase: t('settings.libraries.phaseUnpacking') })
    case 'verifying':
      return t('settings.libraries.updating', { phase: t('settings.libraries.phaseVerifying') })
    case 'replacing':
      return t('settings.libraries.updating', { phase: t('settings.libraries.phaseReplacing') })
    case 'done': {
      let line = t('settings.libraries.updated', { version: s.version })
      if (s.movedLines > 0) line += ' ' + t('settings.libraries.rowsMoved', { count: s.movedLines })
      if (s.unmatchedLines > 0) line += ' ' + t('settings.libraries.rowsLeft', { count: s.unmatchedLines })
      return line
    }
    default:
      return ''
  }
}

function canUpdate(slot: number): boolean {
  const check = updateChecks.value[slot]
  const phase = updateStatuses.value[slot]?.phase
  return !!check && check !== 'checking' && check.updateAvailable && (!phase || phase === 'idle')
}

const isUpdateRunning = (slot: number) => {
  const phase = updateStatuses.value[slot]?.phase
  return !!phase && phase !== 'idle' && phase !== 'done'
}

/** The one line shown under a library after a check. */
function updateLine(slot: number): string {
  const check = updateChecks.value[slot]
  if (!check) return ''
  if (check === 'checking') return t('settings.libraries.checkingUpdate')
  if (check.error) {
    console.error('[settings] library update check:', check.error)
    return t('settings.libraries.checkFailed', { error: check.error })
  }
  if (!check.hasUpdateSource) return t('settings.libraries.noUpdateSource')
  if (!check.updateAvailable) return t('settings.libraries.upToDate', { version: check.installedVersion })
  const bytes = check.patchDownloadBytes || check.fullDownloadBytes
  return t('settings.libraries.updateAvailable', {
    latest: check.latestVersion, installed: check.installedVersion, size: Math.max(1, Math.round(bytes / 1048576)),
  })
}

// The tag shown after the books of a library: click the name to rename it.
const renamingSlot = ref<number | null>(null)
const renameText = ref('')

function startRename(library: AdditionalLibrary) {
  renamingSlot.value = library.slot
  renameText.value = library.label
}

async function commitRename() {
  const slot = renamingSlot.value
  renamingSlot.value = null
  if (slot === null) return
  const current = libraries.value.find((l) => l.slot === slot)
  if (!current || renameText.value.trim() === '' || renameText.value.trim() === current.label) return
  await changeLibraries(() => renameAdditionalLibrary(slot, renameText.value.trim()))
}

// Automatic updates: only offered for a library that provides an update address; off until turned on here.
const autoUpdateBusy = ref(false)

async function setAutoUpdate(slot: number, box: HTMLInputElement) {
  autoUpdateBusy.value = true
  try {
    libraries.value = await setAdditionalLibraryAutoUpdate(slot, box.checked)
  } catch (error) {
    console.error('[settings] setAdditionalLibraryAutoUpdate failed:', error)
    librariesError.value = error instanceof Error ? error.message : String(error)
    box.checked = libraries.value.find((l) => l.slot === slot)?.autoUpdate ?? false   // the box shows what is really set
  } finally {
    autoUpdateBusy.value = false
  }
}

// Switched off (its books hidden everywhere, nothing deleted) and "hide books the main library has" (#439).
async function setLibraryOption(slot: number, option: 'enabled' | 'hideDuplicates', box: HTMLInputElement) {
  await changeLibraries(() =>
    option === 'enabled' ? setAdditionalLibraryEnabled(slot, box.checked) : setAdditionalLibraryHideDuplicates(slot, box.checked),
  )
  box.checked = libraries.value.find((l) => l.slot === slot)?.[option] ?? box.checked   // the box shows what is really set
}

// Removing a library: when the user has highlights, notes, bookmarks or added editions on its books, ask whether
// they go too (Enter keeps them - the safe answer).
const pendingRemoval = ref<{ slot: number; count: number } | null>(null)

async function removeLibrary(slot: number) {
  try {
    const c = await countAdditionalLibraryUserData(slot)
    const count = c.highlights + c.notes + c.bookmarks + c.editions
    if (count > 0) pendingRemoval.value = { slot, count }
    else await changeLibraries(() => removeAdditionalLibrary(slot))
  } catch (error) {
    console.error('[settings] removing a library failed:', error)
    librariesError.value = error instanceof Error ? error.message : String(error)
  }
}

async function finishRemoval(deleteData: boolean) {
  const pending = pendingRemoval.value
  pendingRemoval.value = null
  if (!pending) return
  await changeLibraries(async () => {
    const left = await removeAdditionalLibrary(pending.slot)
    if (deleteData) await deleteAdditionalLibraryUserData(pending.slot)
    return left
  })
}
</script>

<template>
  <div data-section="section-library" :data-section-label="$t('settings.advanced.librarySection')">
    <div id="section-library" class="section-label">{{ $t('settings.advanced.librarySection') }}</div>

    <SettingRow
      v-if="!dbExists"
      :label="$t('settings.advanced.libraryMissing')"
      :hint="$t('settings.advanced.libraryMissingHint')"
    >
      <button class="settings-btn" :disabled="libraryDownload.isRunning.value" @click="libraryDownload.start()">
        {{ $t('settings.db.downloadLibrary') }}
      </button>
      <button class="settings-btn" :disabled="libraryDownload.isRunning.value" @click="importLibraryFile">
        {{ $t('settings.db.importLibrary') }}
      </button>
      <button v-if="isOwnOnTheWay" class="settings-btn library-delete" :disabled="isDeleting" @click="askToDelete">
        {{ $t('settings.advanced.libraryCancelDownload') }}
      </button>
    </SettingRow>

    <SettingRow
      v-else
      :label="isOwnLibrary ? $t('settings.advanced.libraryOwn') : $t('settings.advanced.libraryOther')"
      :hint="isOwnLibrary && isUpdatesOff ? $t('settings.advanced.libraryUpdatesOff') : ''"
    >
      <template v-if="isOwnLibrary && !isUpdatesOff">
        <button class="settings-btn" :disabled="isChecking || libraryDownload.isRunning.value" @click="checkNow">
          {{ isChecking ? $t('settings.advanced.libraryChecking') : $t('settings.advanced.libraryCheckNow') }}
        </button>
        <span v-if="checkResult && !isProgressShown" class="library-check-result">{{ $t(`settings.advanced.libraryCheck${checkResult}`) }}</span>
      </template>
      <button v-if="isOwnLibrary || isOwnOnTheWay" class="settings-btn library-delete" :disabled="isDeleting" @click="askToDelete">
        {{ isDeleting ? $t('settings.advanced.libraryDeleting') : isOwnLibrary ? $t('settings.advanced.libraryDelete') : $t('settings.advanced.libraryCancelDownload') }}
      </button>
    </SettingRow>

    <div v-if="isProgressShown" class="setting-row-item"><LibraryDownloadProgress strip /></div>

    <ConfirmDialog
      v-if="deletion"
      :title="isOwnLibrary ? $t('settings.advanced.libraryDeleteTitle') : $t('settings.advanced.libraryCancelTitle')"
      :desc="isOwnLibrary ? $t(deletion.hasOther ? 'settings.advanced.libraryDeleteDescOther' : 'settings.advanced.libraryDeleteDesc', { size: deletion.gigabytes }) : $t('settings.advanced.libraryCancelDesc')"
      :confirm-label="isOwnLibrary ? $t('settings.advanced.libraryDeleteConfirm') : $t('settings.advanced.libraryCancelDownload')"
      @confirm="deleteLibrary"
      @cancel="deletion = null"
    />

    <SettingRow :label="$t('settings.advanced.dbPath')" :title="$t('settings.advanced.dbPathHint')">
      <SettingsPagePathField
        :value="dbPath"
        :placeholder="$t('settings.advanced.noPath')"
        :clearable="true"
        :editable="true"
        @pick="pickDbPath"
        @clear="resetDbPath"
        @commit="commitDbPath"
      />
    </SettingRow>

    <div class="settings-group-title" :title="$t('settings.libraries.desc')">{{ $t('settings.libraries.title') }}</div>
    <div class="libraries">
        <p v-if="!isLibrariesLoading && libraries.length === 0" class="libraries-empty">{{ $t('settings.libraries.empty') }}</p>
        <div v-for="library in libraries" :key="library.slot" class="libraries-item" :class="{ 'libraries-off': !library.enabled }">
          <!-- The same mark its books carry everywhere: the book with this library's colour. -->
          <IconExtensionLibrary class="libraries-icon" :badge-color="extensionLibraryColor(library.slot)" />
          <div class="libraries-text">
            <input
              v-if="renamingSlot === library.slot"
              v-model="renameText"
              class="libraries-rename"
              :aria-label="$t('settings.libraries.rename')"
              @keydown.enter.prevent="commitRename"
              @keydown.esc.prevent="renamingSlot = null"
              @blur="commitRename"
            />
            <span
              v-else
              class="libraries-label libraries-label-edit"
              :title="$t('settings.libraries.rename')"
              @click="startRename(library)"
            >{{ library.label }}</span>
            <span class="libraries-path">{{ library.path }}</span>
            <span v-if="library.problem" class="libraries-problem">{{ library.problem }}</span>
            <span v-else-if="updateRunLine(library.slot)" class="libraries-update">{{ updateRunLine(library.slot) }}</span>
            <span v-else-if="updateLine(library.slot)" class="libraries-update">{{ updateLine(library.slot) }}</span>
            <label v-if="library.hasUpdateSource || library.autoUpdate" class="libraries-auto" :title="$t('settings.libraries.autoUpdateHint')">
              <input
                type="checkbox"
                :checked="library.autoUpdate"
                :disabled="autoUpdateBusy"
                @change="setAutoUpdate(library.slot, $event.target as HTMLInputElement)"
              />
              <span>{{ $t('settings.libraries.autoUpdate') }}</span>
            </label>
            <span class="libraries-options">
              <label class="libraries-auto" :title="$t('settings.libraries.enabledHint')">
                <input
                  type="checkbox"
                  :checked="library.enabled"
                  :disabled="isLibrariesBusy"
                  @change="setLibraryOption(library.slot, 'enabled', $event.target as HTMLInputElement)"
                />
                <span>{{ $t('settings.libraries.enabled') }}</span>
              </label>
              <label class="libraries-auto" :title="$t('settings.libraries.hideDuplicatesHint')">
                <input
                  type="checkbox"
                  :checked="library.hideDuplicates"
                  :disabled="isLibrariesBusy || !library.enabled"
                  @change="setLibraryOption(library.slot, 'hideDuplicates', $event.target as HTMLInputElement)"
                />
                <span>{{ $t('settings.libraries.hideDuplicates') }}</span>
              </label>
            </span>
          </div>
          <!-- A span, not a div: settingsCards.css lays out every div that holds a .settings-btn as a button grid. -->
          <span class="libraries-actions">
            <button
              v-if="canUpdate(library.slot)"
              class="settings-btn libraries-update-now"
              :disabled="isLibrariesBusy || isUpdateRunning(library.slot)"
              @click="updateLibrary(library.slot)"
            >
              {{ $t('settings.libraries.updateNow') }}
            </button>
            <button
              class="libraries-remove libraries-check"
              :title="$t('settings.libraries.checkUpdate')"
              :disabled="isLibrariesBusy || updateChecks[library.slot] === 'checking'"
              @click="checkLibraryUpdate(library.slot)"
            >
              <IconArrowSync20Regular />
            </button>
            <button
              class="libraries-remove"
              :title="$t('settings.libraries.remove')"
              :disabled="isLibrariesBusy"
              @click="removeLibrary(library.slot)"
            >
              <IconDelete20Regular />
            </button>
          </span>
        </div>

        <button class="libraries-item libraries-add" :disabled="isLibrariesBusy" @click="addLibrary">
          <IconDatabaseLink20Regular />
          <span>{{ $t('settings.libraries.add') }}</span>
        </button>

        <MessageBanner v-if="librariesError" :message="librariesError" @dismiss="librariesError = ''" />
        <p v-if="isLibrariesChanged" class="libraries-note">{{ $t('settings.libraries.restartHint') }}</p>
    </div>

    <ConfirmDialog
      v-if="pendingRemoval"
      :title="$t('settings.libraries.removeDataTitle')"
      :desc="$t('settings.libraries.removeDataDesc', { count: pendingRemoval.count })"
      :confirm-label="$t('settings.libraries.removeDelete')"
      :extra-label="$t('settings.libraries.removeKeep')"
      enter-action="extra"
      @confirm="finishRemoval(true)"
      @extra="finishRemoval(false)"
      @cancel="pendingRemoval = null"
    />
  </div>
</template>

<style scoped>
.library-delete {
  color: var(--status-danger);
}
.library-check-result {
  display: block;
  margin-top: 8px;
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary);
}
/* Edge "site permissions" style list: rows with hairline dividers inside the card. */
.libraries {
  width: 100%;
  box-sizing: border-box;
  /* same inset as the setting rows above it */
  padding-inline: var(--settings-row-inset, 0);
}
.libraries-empty,
.libraries-note {
  margin: 0;
  padding: 8px 0;
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary);
}
/* One grid per row - icon | text | actions - with fixed icon and action tracks, so every
   library's text and buttons start at the same place. */
.libraries-item {
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) auto;
  grid-auto-flow: column;
  align-items: center;
  column-gap: 12px;
  min-height: 48px;
  padding: 8px 0;
  box-sizing: border-box;
  font-size: 14px;
  color: var(--text-primary);
  border-block-end: 1px solid color-mix(in srgb, var(--text-primary) 7%, transparent);
}
.libraries-text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.libraries-label-edit {
  cursor: text;
}
/* Soft text input: page colour on the card tint, accent edge on focus. */
.libraries-rename {
  width: 100%;
  height: 32px;
  box-sizing: border-box;
  padding: 0 8px;
  font: inherit;
  font-size: 14px;
  color: var(--text-primary);
  /* text field (derived): sunken a shade below the card, hairline outline like the search box */
  background: color-mix(in srgb, var(--text-primary) 9%, transparent);
  border: 1px solid transparent;
  border-radius: 8px;
  outline: none;
}
.libraries-rename:focus {
  border-color: var(--accent-color);
}
.libraries-label {
  font-size: 14px;
  line-height: 20px;
  color: var(--text-primary);
}
.libraries-path {
  direction: ltr;
  text-align: end;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary);
}
.libraries-update-now {
  flex: none;
  min-width: 0;
}
.libraries-auto {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  font-size: 13px;
  color: var(--text-primary);
  cursor: pointer;
}
.libraries-auto input {
  accent-color: var(--accent-color);
}
.libraries-update {
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary);
}
.libraries-problem {
  font-size: 12px;
  line-height: 16px;
  color: var(--status-danger);
}
/* Fluent subtle icon button. */
/* A switched-off library: dimmed, its checkboxes still usable. */
.libraries-off .libraries-icon,
.libraries-off .libraries-label,
.libraries-off .libraries-path {
  opacity: 0.5;
}

.libraries-options {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
}

.libraries-remove {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
}
.libraries-remove:hover:not(:disabled) {
  background: color-mix(in srgb, var(--text-primary) 5%, transparent);
}
.libraries-remove:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
/* theme.css pins `svg { color: var(--text-secondary) }`; re-point the icons. */
.libraries-remove svg {
  width: 20px;
  height: 20px;
  color: var(--text-secondary);
}
.libraries-remove:not(.libraries-check):hover:not(:disabled) svg {
  color: var(--status-danger);
}
.libraries-icon {
  width: 20px;
  height: 20px;
  color: #B5451B; /* the book colour (documentIcons 'book') */
}
/* Buttons after the text share the last track, side by side. */
.libraries-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}
.libraries-add {
  display: flex;
  gap: 12px;
  width: 100%;
  border: none;
  background: transparent;
  cursor: pointer;
  text-align: start;
  font: inherit;
  font-size: 14px;
  color: var(--accent-color);
}
.libraries-add:hover:not(:disabled) span {
  text-decoration: underline;
}
.libraries-add:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.libraries-add svg {
  width: 20px;
  height: 20px;
  color: inherit;
}
</style>
