<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import SettingRow from './SettingRow.vue'
import SettingsPagePathField from './SettingsPagePathField.vue'
import SettingsPageNotebookBackupRows from './SettingsPageNotebookBackupRows.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import AlertDialog from '@/components/AlertDialog.vue'
import { useSettingsStore } from '@/stores/settingsStore'
import { pickFolder } from '@/webview-host/bridge'
import { moveNotebooks } from '@/webview-host/notebooksApi'

const { t } = useI18n()
const { notebooksFolder } = storeToRefs(useSettingsStore())

/** The folder just chosen, while the user is asked whether the notebooks go along. */
const pending = ref('')
const moving = ref(false)
const message = ref('')

async function pick() {
  const folder = await pickFolder(t('notebooks.chooseFolderTitle'))
  if (folder) choose(folder)
}

function choose(folder: string) {
  folder = folder.trim()
  if (!folder || folder === notebooksFolder.value) return
  // nothing to move yet: the folder is simply set
  if (!notebooksFolder.value) { notebooksFolder.value = folder; return }
  pending.value = folder
}

async function moveAlong() {
  const from = notebooksFolder.value, to = pending.value
  pending.value = ''
  moving.value = true
  try {
    const r = await moveNotebooks(from, to)
    notebooksFolder.value = to
    if (r.skipped > 0) message.value = t('settings.notebooks.moveSkipped', { moved: r.moved, skipped: r.skipped, from })
  } catch (e) {
    console.error('[Notebooks] moving the notebooks failed', from, to, e)
    message.value = t('settings.notebooks.moveFailed', { error: e instanceof Error ? e.message : String(e) })
  } finally {
    moving.value = false
  }
}

function keepThere() {
  notebooksFolder.value = pending.value
  pending.value = ''
}
</script>

<template>
  <div data-section="section-notebooks" :data-section-label="$t('settings.notebooks.section')">
    <div id="section-notebooks" class="section-label">{{ $t('settings.notebooks.section') }}</div>

    <SettingRow :label="$t('settings.notebooks.folder')" :hint="$t('settings.notebooks.folderHint')">
      <SettingsPagePathField
        :value="notebooksFolder"
        :placeholder="$t('settings.advanced.noFolder')"
        :disabled="moving"
        :editable="!moving"
        @pick="pick"
        @commit="choose"
      />
    </SettingRow>
    <SettingsPageNotebookBackupRows />

    <ConfirmDialog
      v-if="pending"
      safe
      take-focus
      enter-action="confirm"
      :title="$t('settings.notebooks.moveTitle')"
      :desc="$t('settings.notebooks.moveDesc', { from: notebooksFolder, to: pending })"
      :confirm-label="$t('settings.notebooks.moveConfirm')"
      :extra-label="$t('settings.notebooks.moveKeep')"
      @confirm="moveAlong"
      @extra="keepThere"
      @cancel="pending = ''"
    />
    <AlertDialog v-if="message" :message="message" @close="message = ''" />
  </div>
</template>
