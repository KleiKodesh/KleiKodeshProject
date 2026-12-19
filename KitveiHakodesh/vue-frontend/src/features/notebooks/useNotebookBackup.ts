import { ref, watch } from 'vue'
import { createGlobalState, useIntervalFn, useTimeoutFn } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import { openUrlInSystemBrowser } from '@/webview-host/bridge'
import {
  notebookBackupRun, notebookBackupSignIn, notebookBackupSignOut, notebookBackupStatus, type NotebookBackupStatus,
} from '@/webview-host/notebookBackupApi'

/** A pass every 10 minutes: it reads only notebooks whose size or time changed, and sends only changed content. */
const PASS_EVERY_MS = 10 * 60_000
/** The first pass waits for the app to settle after start. */
const FIRST_PASS_AFTER_MS = 30_000

/**
 * The notebook backup to Google Drive, app-wide (one state for every window). Started once from App.vue: while
 * connected, a pass runs 30 s after start, every 10 minutes and when the notebooks folder changes - so edits made in
 * Word are backed up as well as the app's own saves. The settings rows read and drive the same state.
 */
export const useNotebookBackup = createGlobalState(() => {
  const { notebooksFolder } = storeToRefs(useSettingsStore())
  const status = ref<NotebookBackupStatus | null>(null)

  async function refresh() {
    try { status.value = await notebookBackupStatus() }
    catch (e) { console.error('[NotebookBackup] status failed', e) }
  }

  async function runNow() {
    if (!status.value?.signedIn || !notebooksFolder.value || status.value.running) return
    status.value = { ...status.value, running: true }
    try { status.value = await notebookBackupRun(notebooksFolder.value) }
    catch (e) { console.error('[NotebookBackup] backup pass failed', e); await refresh() }
  }

  // While a sign-in waits for the browser, ask every 2 s whether it finished.
  const signInPoll = useIntervalFn(async () => {
    await refresh()
    if (!status.value?.signingIn) {
      signInPoll.pause()
      if (status.value?.signedIn) await runNow()
    }
  }, 2000, { immediate: false })

  async function connect() {
    try {
      const url = await notebookBackupSignIn()
      await refresh()
      signInPoll.resume()
      if (!(await openUrlInSystemBrowser(url))) console.error('[NotebookBackup] the browser did not open the sign-in page', url)
    } catch (e) {
      console.error('[NotebookBackup] sign-in failed to start', e)
      await refresh()
    }
  }

  async function disconnect() {
    signInPoll.pause()
    try { status.value = await notebookBackupSignOut() }
    catch (e) { console.error('[NotebookBackup] sign-out failed', e); await refresh() }
  }

  /** Called once by App.vue: the schedule. */
  function start() {
    void refresh()   // the settings rows show the state at once; the first pass still waits for the app to settle
    useTimeoutFn(async () => { await refresh(); await runNow() }, FIRST_PASS_AFTER_MS)
    useIntervalFn(runNow, PASS_EVERY_MS)
    watch(notebooksFolder, folder => { if (folder) void runNow() })
  }

  return { status, refresh, runNow, connect, disconnect, start }
})
