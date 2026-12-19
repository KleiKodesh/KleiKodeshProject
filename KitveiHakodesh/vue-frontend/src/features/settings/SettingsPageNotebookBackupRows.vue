<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import SettingRow from './SettingRow.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import AlertDialog from '@/components/AlertDialog.vue'
import { useSettingsStore } from '@/stores/settingsStore'
import { useNotebookBackup } from '@/features/notebooks/useNotebookBackup'
import { notebookBackupComputers, notebookBackupRestore } from '@/webview-host/notebookBackupApi'

const { t, locale } = useI18n()
const { notebooksFolder } = storeToRefs(useSettingsStore())
const backup = useNotebookBackup()
const status = backup.status

onMounted(backup.refresh)

/** The last pass in one line: when, and what it did or why it failed. */
const lastRunText = computed(() => {
  const s = status.value
  if (!s) return ''
  if (s.running) return t('settings.notebookBackup.running')
  if (!s.lastRun || !s.lastRunAt) return ''
  const when = new Date(s.lastRunAt).toLocaleString(locale.value, { dateStyle: 'short', timeStyle: 'short' })
  const run = s.lastRun
  if (run.failure) return t('settings.notebookBackup.lastFailed', { when, error: run.failure })
  const sent = run.uploaded + run.updated
  let text = sent ? t('settings.notebookBackup.lastSent', { when, count: sent }) : t('settings.notebookBackup.lastNothing', { when })
  if (run.skipped.length) text += ' ' + t('settings.notebookBackup.lastSkipped', { count: run.skipped.length })
  if (run.errors.length) text += ' ' + t('settings.notebookBackup.lastErrors', { count: run.errors.length })
  return text
})

const computers = ref<string[] | null>(null)
const loadingComputers = ref(false)
const restoreFrom = ref('')
const restoring = ref(false)
const message = ref('')

async function showComputers() {
  loadingComputers.value = true
  try { computers.value = await notebookBackupComputers() }
  catch (e) {
    console.error('[NotebookBackup] listing the backups failed', e)
    message.value = t('settings.notebookBackup.restoreFailed', { error: e instanceof Error ? e.message : String(e) })
  } finally { loadingComputers.value = false }
}

async function restore() {
  const computer = restoreFrom.value
  restoreFrom.value = ''
  restoring.value = true
  try {
    const r = await notebookBackupRestore(notebooksFolder.value, computer)
    message.value = t('settings.notebookBackup.restoreDone', { restored: r.restored, beside: r.savedBeside, same: r.same })
      + (r.errors.length ? '\n' + t('settings.notebookBackup.lastErrors', { count: r.errors.length }) : '')
    if (r.errors.length) console.error('[NotebookBackup] restore errors', r.errors)
  } catch (e) {
    console.error('[NotebookBackup] restore failed', computer, e)
    message.value = t('settings.notebookBackup.restoreFailed', { error: e instanceof Error ? e.message : String(e) })
  } finally { restoring.value = false }
}
</script>

<template>
  <template v-if="status?.available">
    <SettingRow :label="$t('settings.notebookBackup.label')" :hint="$t('settings.notebookBackup.hint')">
      <template v-if="!status.signedIn">
        <button class="settings-btn" :disabled="status.signingIn" @click="backup.connect()">
          {{ status.signingIn ? $t('settings.notebookBackup.waitingForBrowser') : $t('settings.notebookBackup.connect') }}
        </button>
        <span v-if="status.signInError && !status.signingIn" class="backup-note">
          {{ status.signInError === 'denied' ? $t('settings.notebookBackup.denied') : $t('settings.notebookBackup.signInFailed', { error: status.signInError }) }}
        </span>
      </template>
      <template v-else>
        <button class="settings-btn" :disabled="status.running || !notebooksFolder" @click="backup.runNow()">
          {{ $t('settings.notebookBackup.runNow') }}
        </button>
        <button class="settings-btn" :disabled="status.running" @click="backup.disconnect()">
          {{ $t('settings.notebookBackup.disconnect') }}
        </button>
      </template>
    </SettingRow>
    <SettingRow v-if="status.signedIn && lastRunText" :hint="lastRunText" />

    <SettingRow v-if="status.signedIn && notebooksFolder" :label="$t('settings.notebookBackup.restoreLabel')" :hint="$t('settings.notebookBackup.restoreHint')">
      <button v-if="computers === null" class="settings-btn" :disabled="loadingComputers || restoring" @click="showComputers">
        {{ $t('settings.notebookBackup.showBackups') }}
      </button>
      <span v-else-if="!computers.length" class="backup-note">{{ $t('settings.notebookBackup.noBackups') }}</span>
      <button
        v-for="computer in computers ?? []"
        :key="computer"
        class="settings-btn"
        :disabled="restoring"
        @click="restoreFrom = computer"
      >
        {{ computer === status.thisComputer ? $t('settings.notebookBackup.restoreThis', { computer }) : $t('settings.notebookBackup.restoreFrom', { computer }) }}
      </button>
    </SettingRow>

    <ConfirmDialog
      v-if="restoreFrom"
      safe
      take-focus
      enter-action="confirm"
      :title="$t('settings.notebookBackup.restoreTitle')"
      :desc="$t('settings.notebookBackup.restoreDesc', { computer: restoreFrom, folder: notebooksFolder })"
      :confirm-label="$t('settings.notebookBackup.restoreConfirm')"
      @confirm="restore"
      @cancel="restoreFrom = ''"
    />
    <AlertDialog v-if="message" :message="message" @close="message = ''" />
  </template>
</template>

<style scoped>
.backup-note {
  color: var(--text-secondary);
  font-size: 0.9em;
}
</style>
