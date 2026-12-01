<script setup lang="ts">
import { ref, onMounted } from 'vue'
import SettingRow from './SettingRow.vue'
import SettingsPagePathField from './SettingsPagePathField.vue'
import { onDbPathChanged } from '@/webview-host/seforimDb'
import { useSeforimLibraryDownload } from '@/composables/useSeforimLibraryDownload'
import {
  clearDbPath,
  getDbPathInfo,
  setDbPath,
  pickDbPath as pickDbPathWithDialog,
  pickLibraryArchivePath,
  isOwnSeforimLibraryInUse,
  getTurnOffLibraryUpdates,
  checkSeforimLibraryUpdateNow,
  type SeforimLibraryUpdateCheck,
} from '@/webview-host/bridge'

// The KitveiHakodesh service owns the database path: it validates, persists (one registry
// value for every runtime) and restarts on the new DB. The page then reloads.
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
    await setDbPath(newPath)
    dbPath.value = newPath
    await onDbPathChanged(prev, newPath)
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
        {{ libraryDownload.statusText.value || $t('settings.db.downloadLibrary') }}
      </button>
      <button class="settings-btn" :disabled="libraryDownload.isRunning.value" @click="importLibraryFile">
        {{ $t('settings.db.importLibrary') }}
      </button>
    </SettingRow>

    <SettingRow
      v-else
      :label="isOwnLibrary ? $t('settings.advanced.libraryOwn') : $t('settings.advanced.libraryOther')"
      :hint="isOwnLibrary ? (isUpdatesOff ? $t('settings.advanced.libraryUpdatesOff') : $t('settings.advanced.libraryOwnHint')) : ''"
    >
      <template v-if="isOwnLibrary && !isUpdatesOff">
        <button class="settings-btn" :disabled="isChecking || libraryDownload.isRunning.value" @click="checkNow">
          {{ isChecking ? $t('settings.advanced.libraryChecking') : $t('settings.advanced.libraryCheckNow') }}
        </button>
        <span v-if="libraryDownload.isRunning.value && libraryDownload.statusText.value" class="library-check-result">{{ libraryDownload.statusText.value }}</span>
        <span v-else-if="checkResult" class="library-check-result">{{ $t(`settings.advanced.libraryCheck${checkResult}`) }}</span>
      </template>
    </SettingRow>

    <SettingRow
      :label="$t('settings.advanced.dbPath')"
      :hint="$t('settings.advanced.dbPathHint')"
    >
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
  </div>
</template>

<style scoped>
.library-check-result {
  display: block;
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
