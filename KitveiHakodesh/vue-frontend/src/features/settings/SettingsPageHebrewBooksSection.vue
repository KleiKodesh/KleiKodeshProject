<script setup lang="ts">
import { storeToRefs } from 'pinia'
import SettingRow from './SettingRow.vue'
import SettingsPagePathField from './SettingsPagePathField.vue'
import { useSettingsStore } from '@/stores/settingsStore'
import { pickFolder, clearHbLocalFolder } from '@/webview-host/bridge'

const { hebrewBooksLocalFolder } = storeToRefs(useSettingsStore())

async function pickHebrewBooksFolder() {
  const result = await pickFolder()
  if (result) hebrewBooksLocalFolder.value = result
}

function commitHebrewBooksFolder(newPath: string) {
  hebrewBooksLocalFolder.value = newPath
}

async function resetHebrewBooksFolder() {
  await clearHbLocalFolder()
  hebrewBooksLocalFolder.value = ''
}
</script>

<template>
  <div data-section="section-hebrewbooks" :data-section-label="$t('settings.advanced.hebrewBooksSection')">
    <div id="section-hebrewbooks" class="section-label">{{ $t('settings.advanced.hebrewBooksSection') }}</div>

    <SettingRow
      :label="$t('settings.advanced.hbFolder')"
      :hint="$t('settings.advanced.hbFolderHint')"
    >
      <SettingsPagePathField
        :value="hebrewBooksLocalFolder"
        :placeholder="$t('settings.advanced.noFolder')"
        :clearable="true"
        :editable="true"
        @pick="pickHebrewBooksFolder"
        @clear="resetHebrewBooksFolder"
        @commit="commitHebrewBooksFolder"
      />
    </SettingRow>
  </div>
</template>
