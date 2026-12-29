import { computed, ref, watch } from 'vue'
import { useUpdateDownloadProgress } from './useUpdateDownloadProgress'
import {
  getUpdateStatus,
  checkForUpdateNow as runUpdateCheckNow,
  installReadyUpdate,
  installUpdateWithoutWaiting,
  getTurnOffUpdates,
  setTurnOffUpdates,
  type UpdateStatus,
} from '@/webview-host/bridge'

/** Only a longer check or download offers to skip it - and never so soon that a double-click on "install" does. */
const OFFER_SKIP_AFTER_MS = 2000

// One install for the whole app, whichever button started it: the settings page and the nav
// surfaces show the same state.
const isInstalling = ref(false)
const isInstallSlow = ref(false)
const isInstallingWithoutWaiting = ref(false)
const hasInstallFailed = ref(false)
const hasInstallerStarted = ref(false)

/**
 * The app's self-update, used by useUpdateNavState (the nav surfaces' shared instance) and the
 * settings page's updates section: read the status, run a check now, install a downloaded update, and read or
 * change the turn-off-automatic-updates flag. Each caller gets its own state, except the install
 * (isInstalling, canInstallWithoutWaiting, hasInstallFailed, hasInstallerStarted): one for the app.
 *
 * readyVersion — the version of the downloaded installer waiting to run, or null. Also set the
 *   moment the service finishes a download (pushed, useUpdateDownloadProgress).
 * installedVersion — the installed copy's version ('' when unknown / not an installed copy).
 * isUpdateStatusUnavailable — the last status read failed (service unreachable).
 * canInstallWithoutWaiting — the install is still checking for or downloading an even newer release
 *   while a downloaded one is ready: installWithoutWaiting opens that one now.
 * hasInstallerStarted — the installer was launched. The update is not installed yet
 *   (the user may still cancel it), so readyVersion stays.
 * hasCheckedForUpdate — a check-now has finished in this view (with or without a result).
 * isAutomaticUpdateTurnedOff — the TurnOffUpdates registry value shared with the Word add-in,
 *   read and written through the service, never the settings store. Only callers that show
 *   the toggle load it (loadAutomaticUpdateTurnedOff).
 */
export function useSelfUpdate() {
  const readyVersion = ref<string | null>(null)
  const installedVersion = ref('')
  const isUpdateStatusUnavailable = ref(false)
  const isCheckingForUpdate = ref(false)
  const hasCheckedForUpdate = ref(false)
  const hasCheckFailed = ref(false)
  const isAutomaticUpdateTurnedOff = ref(false)

  // Keeps the last known answer when the service cannot reply; a ready version does not
  // vanish because one read failed.
  function applyUpdateStatus(status: UpdateStatus | null) {
    isUpdateStatusUnavailable.value = status === null
    if (status === null) return
    readyVersion.value = status.readyVersion || null
    installedVersion.value = status.installedVersion
  }

  // The service pushes a finished download at once; take it without waiting for a status read.
  const { progress } = useUpdateDownloadProgress()
  watch(
    () => progress.value.readyVersion,
    (version) => {
      if (version) readyVersion.value = version
    },
  )

  const canInstallWithoutWaiting = computed(
    () =>
      isInstalling.value &&
      !isInstallingWithoutWaiting.value &&
      readyVersion.value !== null &&
      isInstallSlow.value,
  )

  async function loadUpdateStatus() {
    applyUpdateStatus(await getUpdateStatus())
  }

  // Can take minutes: a newer release is downloaded before the reply comes back.
  async function checkForUpdateNow() {
    if (isCheckingForUpdate.value) return
    isCheckingForUpdate.value = true
    hasCheckFailed.value = false
    hasInstallFailed.value = false
    hasInstallerStarted.value = false
    const status = await runUpdateCheckNow()
    applyUpdateStatus(status)
    hasCheckFailed.value = status === null || status.checkError !== ''
    hasCheckedForUpdate.value = true
    isCheckingForUpdate.value = false
  }

  // Can take minutes: the service first checks for an even newer release and downloads it.
  async function installUpdate() {
    if (isInstalling.value) return
    isInstalling.value = true
    hasInstallFailed.value = false
    hasInstallerStarted.value = false
    isInstallSlow.value = false
    isInstallingWithoutWaiting.value = false
    const slow = setTimeout(() => (isInstallSlow.value = true), OFFER_SKIP_AFTER_MS)
    const isStarted = await installReadyUpdate()
    clearTimeout(slow)
    hasInstallerStarted.value = isStarted
    hasInstallFailed.value = !isStarted
    isInstalling.value = false
  }

  async function installWithoutWaiting() {
    if (!canInstallWithoutWaiting.value) return
    isInstallingWithoutWaiting.value = true
    // Not delivered: the install goes on, and the user may ask again.
    if (!(await installUpdateWithoutWaiting())) isInstallingWithoutWaiting.value = false
  }

  // Left unchanged when the service cannot answer.
  async function loadAutomaticUpdateTurnedOff() {
    const value = await getTurnOffUpdates()
    if (value !== null) isAutomaticUpdateTurnedOff.value = value
  }

  // The service reports no ready update while updates are turned off, so the status is
  // read again after every change.
  async function applyAutomaticUpdateTurnedOff(value: boolean) {
    isAutomaticUpdateTurnedOff.value = value
    await setTurnOffUpdates(value)
    await loadUpdateStatus()
  }

  return {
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
  }
}
