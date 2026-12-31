<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import SettingRow from './SettingRow.vue'
import SettingsPagePathField from './SettingsPagePathField.vue'
import SettingsFolderIndexLocationRow from './SettingsFolderIndexLocationRow.vue'
import SettingsIndexResetRow from './SettingsIndexResetRow.vue'
import SettingsFolderIndexResetRows from './SettingsFolderIndexResetRows.vue'
import SettingsFolderIndexImportRow from './SettingsFolderIndexImportRow.vue'
import { useSettings } from './useSettingsPage'
import { showToast } from '@/composables/useToast'
import {
  pickFolder,
  getFtsIndexFolder,
  setFtsIndexFolder,
  waitForServiceRestart,
  type FtsIndexFolderInfo,
} from '@/webview-host/bridge'

const { t } = useI18n()
const { resetSearchIndex } = useSettings()

const info = ref<FtsIndexFolderInfo | null>(null)
const busy = ref(false)

async function refresh() {
  info.value = await getFtsIndexFolder()
}

/** Saves the folder ('' = the default), then waits for the restarted service and reloads, so
 *  every page talks to the instance that now builds the index there. */
async function move(path: string) {
  if (busy.value) return
  busy.value = true
  try {
    const res = await setFtsIndexFolder(path)
    if (res.error) {
      showToast(t('settings.advanced.indexFolderNotUsable'), { variant: 'error' })
      info.value = res
      return
    }
    await waitForServiceRestart()
    window.location.reload()
  } catch (err) {
    console.error('[settings] moving the search index folder failed:', err)
    showToast(t('settings.advanced.indexFolderNotUsable'), { variant: 'error' })
  } finally {
    busy.value = false
  }
}

async function pick() {
  const picked = await pickFolder(t('settings.advanced.indexFolder'))
  if (picked) await move(picked)
}

onMounted(refresh)
</script>

<template>
  <div data-section="section-search-index" :data-section-label="$t('settings.advanced.indexSection')">
    <div id="section-search-index" class="section-label">{{ $t('settings.advanced.indexSection') }}</div>

    <SettingRow
      :label="$t('settings.advanced.indexFolder')"
      :hint="$t('settings.advanced.indexFolderHint')"
    >
      <SettingsPagePathField
        :value="info?.isCustom ? info.folder : ''"
        :placeholder="$t('settings.advanced.indexFolderDefault')"
        :clearable="true"
        :disabled="busy"
        @pick="pick"
        @clear="move('')"
      />
      <p v-if="info && !info.reachable" class="index-folder-warning" role="alert" data-search-ignore>
        {{ $t('settings.advanced.indexFolderUnreachable', { folder: info.folder }) }}
      </p>
      <p v-if="info?.leftoverFolder" class="index-folder-warning" role="alert" data-search-ignore>
        {{ $t('settings.advanced.indexMoveFailed', { folder: info.leftoverFolder, reason: info.moveError }) }}
      </p>
      <p v-else-if="info?.moveError" class="index-folder-warning" role="alert" data-search-ignore>
        {{ info.moveError }}
      </p>
    </SettingRow>

    <SettingsIndexResetRow
      :label="$t('composables.index.rebuildFullTextSearch')"
      :desc="$t('settings.reset.searchIndexDesc')"
      :confirm-desc="$t('settings.reset.searchIndexConfirm')"
      :success-message="$t('settings.reset.searchIndexDone')"
      :action="resetSearchIndex"
    />

    <div class="settings-group-title">{{ $t('settings.group.hebrewBooksIndex') }}</div>
    <SettingsFolderIndexLocationRow location="hebrewBooks" :label="$t('settings.advanced.hebrewBooksIndexFolder')" />
    <SettingsFolderIndexResetRows location="hebrewBooks" />

    <div class="settings-group-title">{{ $t('settings.group.userSpaceIndex') }}</div>
    <SettingsFolderIndexLocationRow location="userSpace" :label="$t('settings.advanced.userSpaceIndexFolder')" />
    <SettingsFolderIndexResetRows location="userSpace" />

    <div class="settings-group-title">{{ $t('settings.indexImport.title') }}</div>
    <SettingsFolderIndexImportRow />
  </div>
</template>

<style scoped>
/* Fluent MessageBar (error): subtle tinted background, hairline border. */
.index-folder-warning {
  margin: 8px 0 0;
  padding: 8px 12px;
  border: 1px solid color-mix(in srgb, var(--status-danger) 30%, transparent);
  border-radius: 4px;
  background: color-mix(in srgb, var(--status-danger) 8%, transparent);
  font-size: 13px;
  line-height: 18px;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
</style>
