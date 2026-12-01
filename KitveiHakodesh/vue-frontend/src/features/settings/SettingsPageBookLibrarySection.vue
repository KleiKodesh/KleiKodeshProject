<script setup lang="ts">
import { ref, onMounted } from 'vue'
import SettingRow from './SettingRow.vue'
import SettingsPagePathField from './SettingsPagePathField.vue'
import SettingsAdditionalLibrariesDialog from './SettingsAdditionalLibrariesDialog.vue'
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

// Download / import of this app's own copy; only offered while no library is in use.
// A library of Otzaria or Zayit is updated by those apps, not here.
const libraryDownload = useSeforimLibraryDownload()

async function importLibraryFile() {
  const path = await pickLibraryArchivePath()
  if (path) await libraryDownload.importArchive(path)
}

// More book libraries: extra databases listed beside the main one; the service keeps the list.
const isLibrariesDialogOpen = ref(false)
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
    />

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

    <SettingRow
      :label="$t('settings.advanced.libraries')"
      :hint="$t('settings.advanced.librariesHint')"
    >
      <button class="settings-btn" @click="isLibrariesDialogOpen = true">{{ $t('settings.advanced.manageLibraries') }}</button>
    </SettingRow>

    <SettingsAdditionalLibrariesDialog
      v-if="isLibrariesDialogOpen"
      @close="isLibrariesDialogOpen = false"
    />
  </div>
</template>
