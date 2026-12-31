<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import SettingRow from './SettingRow.vue'
import SettingsPageReportProblemRow from './SettingsPageReportProblemRow.vue'
import SettingsPageErrorReportsRow from './SettingsPageErrorReportsRow.vue'
import ToggleGroup from './ToggleGroup.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import { useSelfUpdate } from '@/composables/useSelfUpdate'
import { useUpdateDownloadProgress } from '@/composables/useUpdateDownloadProgress'
import { useI18n } from 'vue-i18n'
import { isOwnSeforimLibraryInUse, getTurnOffLibraryUpdates, setTurnOffLibraryUpdates } from '@/webview-host/bridge'
import {
  updatePromptBody,
  UPDATE_INSTALL_LABEL,
  UPDATE_INSTALL_FAILED,
} from '@/components/updateAvailableTexts'

// The KitveiHakodesh service checks for updates (every app start, and weekly) and downloads them
// in the background; it never installs on its own. This section shows the installed version,
// a live progress bar while the service downloads (pushed, useUpdateDownloadProgress), whether
// a downloaded update is ready, runs a check on demand, installs through the same path
// as the nav update row (useSelfUpdate), and holds the "turn off automatic updates" toggle.
// The nav row (appNavUpdateItem) is the quiet, always-there signal; this section is the
// detailed view.

const {
  readyVersion,
  installedVersion,
  isUpdateStatusUnavailable,
  isCheckingForUpdate,
  hasCheckedForUpdate,
  hasCheckFailed,
  isInstalling,
  isInstallingWithoutWaiting,
  canInstallWithoutWaiting,
  hasInstallFailed,
  hasInstallerStarted,
  isAutomaticUpdateTurnedOff,
  loadUpdateStatus,
  checkForUpdateNow,
  installUpdate,
  installWithoutWaiting,
  loadAutomaticUpdateTurnedOff,
  applyAutomaticUpdateTurnedOff,
} = useSelfUpdate()

const { progress: downloadProgress } = useUpdateDownloadProgress()
const isDownloading = computed(() => downloadProgress.value.downloadingVersion !== '')

const isUpdateStatusLoaded = ref(false)

// Library auto-update toggle: shown only when the library in use is the copy this app downloaded.
const isOwnLibraryInUse = ref(false)
const isLibraryUpdateTurnedOff = ref(false)

async function loadLibraryUpdateSetting() {
  const [own, off] = await Promise.all([isOwnSeforimLibraryInUse(), getTurnOffLibraryUpdates()])
  isOwnLibraryInUse.value = own
  if (off !== null) isLibraryUpdateTurnedOff.value = off
}

async function applyLibraryUpdateTurnedOff(value: boolean) {
  isLibraryUpdateTurnedOff.value = value
  await setTurnOffLibraryUpdates(value)
}

onMounted(async () => {
  // Said once, not again every time the page opens: the user may have cancelled the installer.
  if (!isInstalling.value) hasInstallerStarted.value = false
  await Promise.all([loadAutomaticUpdateTurnedOff(), loadUpdateStatus(), loadLibraryUpdateSetting()])
  isUpdateStatusLoaded.value = true
})

const { t } = useI18n()

// ── Update status line ────────────────────────────────────────────────────────

const updateStatusText = computed(() => {
  if (!isUpdateStatusLoaded.value) return t('settings.updates.loading')
  if (isInstallingWithoutWaiting.value && isInstalling.value) return t('settings.updates.openingInstaller')
  // Before a download's line: the progress of the install just done may still be on its way.
  if (hasInstallerStarted.value && !isInstalling.value) return t('settings.updates.installerStarted')
  if (isDownloading.value)
    return t('settings.updates.downloading', {
      version: downloadProgress.value.downloadingVersion,
      percent: downloadProgress.value.percent,
    })
  // Installing checks for an even newer version first.
  if (isCheckingForUpdate.value || isInstalling.value) return t('settings.updates.checking')
  if (isUpdateStatusUnavailable.value) return t('settings.updates.unavailable')
  if (hasCheckFailed.value) return t('settings.updates.failed')
  if (readyVersion.value) return updatePromptBody(readyVersion.value)
  if (hasCheckedForUpdate.value) return t('settings.updates.upToDate')
  if (isAutomaticUpdateTurnedOff.value) return t('settings.updates.off')
  return t('settings.updates.idle')
})
</script>

<template>
  <!-- ── עדכונים ── -->
  <div data-section="section-updates" :data-section-label="$t('settings.updates.section')">
    <div id="section-updates" class="section-label">{{ $t('settings.updates.section') }}</div>

    <SettingRow :label="$t('settings.updates.status')">
      <div class="updates-status">
        <span v-if="installedVersion" class="updates-status-text">{{ $t('settings.updates.installed', { version: installedVersion }) }}</span>
        <span class="updates-status-text">{{ updateStatusText }}</span>
        <div
          v-if="isDownloading"
          class="updates-progress-track"
          role="progressbar"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="downloadProgress.percent"
        >
          <div class="updates-progress-fill" :style="{ width: downloadProgress.percent + '%' }" />
        </div>
        <MessageBanner v-if="hasInstallFailed" :message="UPDATE_INSTALL_FAILED" :dismissible="false" />
        <span v-if="isInstalling && !isInstallingWithoutWaiting" class="updates-status-text">{{ $t('settings.updates.waitInstaller') }}</span>
        <!-- Check now is always there: also with an update ready, and while automatic updates are off. -->
        <div v-if="isUpdateStatusLoaded" class="updates-buttons">
          <button
            v-if="canInstallWithoutWaiting"
            class="settings-btn updates-install-button"
            @click="installWithoutWaiting"
          >
            {{ $t('settings.updates.withoutWaiting', { version: readyVersion }) }}
          </button>
          <button
            v-else-if="readyVersion"
            class="settings-btn updates-install-button"
            :disabled="isInstalling || isCheckingForUpdate"
            @click="installUpdate"
          >
            {{ UPDATE_INSTALL_LABEL }}
          </button>
          <button class="settings-btn" :disabled="isCheckingForUpdate || isInstalling" @click="checkForUpdateNow">
            {{ isCheckingForUpdate ? $t('settings.updates.checkingShort') : $t('settings.updates.checkNow') }}
          </button>
        </div>
      </div>
    </SettingRow>

    <SettingRow
      id="nav-turn-off-updates"
      :data-nav-label="$t('settings.updates.disableNav')"
      :label="$t('settings.updates.disable')"
      :hint="$t('settings.updates.disableHint')"
    >
      <ToggleGroup
        :model-value="isAutomaticUpdateTurnedOff"
        :options="[
          { label: $t('settings.yes'), value: true },
          { label: $t('settings.no'), value: false },
        ]"
        @update:model-value="applyAutomaticUpdateTurnedOff"
      />
    </SettingRow>

    <SettingRow
      v-if="isOwnLibraryInUse"
      id="nav-turn-off-library-updates"
      :data-nav-label="$t('settings.updates.disableLibraryNav')"
      :label="$t('settings.updates.disableLibrary')"
      :hint="$t('settings.updates.disableLibraryHint')"
    >
      <ToggleGroup
        :model-value="isLibraryUpdateTurnedOff"
        :options="[
          { label: $t('settings.yes'), value: true },
          { label: $t('settings.no'), value: false },
        ]"
        @update:model-value="applyLibraryUpdateTurnedOff"
      />
    </SettingRow>

    <!-- Mistakes in the text of the library's books: not the same as a problem with the app, below. -->
    <div class="settings-group-title">{{ $t('settings.errorReports.group') }}</div>
    <SettingsPageErrorReportsRow />

    <div class="settings-group-title">{{ $t('settings.reportProblem.group') }}</div>
    <SettingsPageReportProblemRow />
  </div>
</template>

<style scoped>
.updates-status {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.updates-status-text {
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary);
}
.updates-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.updates-progress-track {
  height: 4px;
  margin-block: 8px;
  border-radius: 2px;
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
  overflow: hidden;
}
.updates-progress-fill {
  height: 100%;
  border-radius: 2px;
  background: var(--accent-color);
  transition: width 0.25s ease;
}
/* Primary action: Fluent accent button. */
.updates-install-button {
  color: var(--text-on-accent, #fff);
  background: var(--accent-color);
  border-color: var(--accent-color);
}
.updates-install-button:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent-color) 90%, #000);
  border-color: color-mix(in srgb, var(--accent-color) 90%, #000);
}
</style>
