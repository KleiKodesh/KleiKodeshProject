<script lang="ts">
import { ref } from 'vue'
import type { ImportableFolderIndex } from '@/webview-host/bridge'

type Row = ImportableFolderIndex & { state: 'idle' | 'copying' | 'copied' }

// Kept while the settings page is away: a copy goes on, and coming back shows it.
const rows = ref<Row[]>([])
const isOpen = ref(false)
const isSearching = ref(false)
/** One at a time: an index can be many gigabytes. */
const isCopying = ref(false)
const replacing = ref<Row | null>(null)
const notice = ref<{ message: string; details?: string } | null>(null)
const isShown = ref(false)
</script>

<script setup lang="ts">
/**
 * Copies a folder index (UserSpace, HebrewBooks) that another installation or computer built, instead of building it here (issue #504):
 * the user picks the folder it is in, and for each index found, the folder here that holds the same files. The dialog may be closed
 * while an index is copied: the copy goes on and a toast tells how it ended.
 */
import { onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import SettingRow from './SettingRow.vue'
import SettingsPagePathField from './SettingsPagePathField.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import DialogShell from '@/components/DialogShell.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import { showToast } from '@/composables/useToast'
import { useFolderIndexes } from '@/features/user-space/useFolderIndexes'
import { folderIndexFindImportable, folderIndexImport, pickFolder } from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'

const { t } = useI18n()
const { refresh } = useFolderIndexes()
onMounted(() => { isShown.value = true })
onUnmounted(() => { isShown.value = isOpen.value = false })

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
/** A path inside a Hebrew sentence keeps its own direction. */
const pathText = (path: string) => `\u2066${path}\u2069`
const sizeText = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`)

async function start() {
  // a copy still runs: its dialog again
  if (isCopying.value) { isOpen.value = true; return }
  const folder = await pickFolder(t('settings.indexImport.pickTitle'))
  if (!folder) return
  isSearching.value = true
  notice.value = null
  try {
    rows.value = (await folderIndexFindImportable(folder)).map((index) => ({ ...index, state: 'idle' }))
    isOpen.value = true
  } catch (e) {
    logError(`folder index import: search ${folder}`, e)
    showToast(t('settings.indexImport.findFailed'), { variant: 'error' })
  } finally {
    isSearching.value = false
  }
}

async function pickTarget(row: Row) {
  row.targetFolder = (await pickFolder(t('settings.indexImport.target'))) ?? row.targetFolder
}

function report(message: string, details?: string) {
  if (isOpen.value) notice.value = { message, details }
  else showToast(message, { variant: 'error' })
}

async function copy(row: Row, replace: boolean) {
  if (isCopying.value || !row.targetFolder) return
  replacing.value = null
  notice.value = null
  isCopying.value = true
  row.state = 'copying'
  try {
    const { outcome, folder } = await folderIndexImport(row.directory, row.targetFolder, replace)
    if (outcome === 'imported') {
      row.state = 'copied'
      showToast(t('settings.indexImport.done', { folder: pathText(folder) }), { variant: 'success' })
      void refresh()
    } else if (outcome === 'exists') {
      if (isShown.value) replacing.value = row
      else report(t('settings.indexImport.replaceDesc', { folder: pathText(row.targetFolder) }))
    } else report(t(`settings.indexImport.${outcome}`, { folder: pathText(folder) }))
  } catch (e) {
    logError(`folder index import: ${row.directory} for ${row.targetFolder}`, e)
    report(t('settings.indexImport.failed'), errorText(e))
  } finally {
    if (row.state === 'copying') row.state = 'idle'
    isCopying.value = false
  }
}
</script>

<template>
  <SettingRow :label="$t('settings.indexImport.label')" :hint="$t('settings.indexImport.hint')">
    <button class="settings-btn" type="button" :disabled="isSearching" @click="start">
      {{ isSearching ? $t('settings.indexImport.searching') : isCopying ? $t('settings.indexImport.running') : $t('settings.indexImport.pick') }}
    </button>
  </SettingRow>

  <DialogShell v-if="isOpen" width="520px" :aria-label="$t('settings.indexImport.title')" @close="isOpen = false">
    <template #title><p class="dlg-title">{{ $t('settings.indexImport.title') }}</p></template>
    <p class="dlg-text">{{ rows.length ? $t('settings.indexImport.intro') : $t('settings.indexImport.none') }}</p>
    <MessageBanner v-if="notice" :message="notice.message" :details="notice.details" @dismiss="notice = null" />
    <section v-for="row in rows" :key="row.directory" class="import-index">
      <div class="import-kind">
        {{ row.isHebrewBooks ? $t('settings.indexImport.hebrewBooks') : $t('settings.indexImport.userSpace') }}
        <span class="import-size" dir="ltr">{{ sizeText(row.sizeBytes) }}</span>
      </div>
      <div class="import-line">{{ $t('settings.indexImport.from') }}: <bdi dir="ltr">{{ row.folder }}</bdi></div>
      <div class="import-line">{{ $t('settings.indexImport.target') }}:</div>
      <div class="import-target">
        <SettingsPagePathField
          :value="row.targetFolder"
          :placeholder="$t('settings.indexImport.noTarget')"
          :disabled="row.state !== 'idle'"
          @pick="pickTarget(row)"
        />
        <button type="button" class="dlg-btn primary" :disabled="isCopying || row.state === 'copied' || !row.targetFolder" @click="copy(row, false)">
          {{ row.state === 'copied' ? $t('settings.indexImport.copied') : row.state === 'copying' ? $t('settings.indexImport.running') : $t('settings.indexImport.copy') }}
        </button>
      </div>
    </section>
    <template #actions>
      <div class="dlg-actions">
        <button type="button" class="dlg-btn" @click="isOpen = false">{{ $t('settings.indexImport.close') }}</button>
      </div>
    </template>
  </DialogShell>

  <ConfirmDialog
    v-if="replacing"
    :title="$t('settings.indexImport.replaceTitle')"
    :desc="$t('settings.indexImport.replaceDesc', { folder: pathText(replacing.targetFolder) })"
    :confirm-label="$t('settings.indexImport.replace')"
    enter-action="cancel"
    @confirm="copy(replacing, true)"
    @cancel="replacing = null"
  />
</template>

<style scoped>
.import-index {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
}
.import-kind {
  display: flex;
  justify-content: space-between;
  font-size: 14px;
}
.import-size,
.import-line {
  font-size: 12px;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
.import-target {
  display: flex;
  align-items: center;
  gap: 8px;
}
.import-target > :first-child {
  flex: 1;
  min-width: 0;
}
.import-target .dlg-btn {
  flex: none;
}
</style>
