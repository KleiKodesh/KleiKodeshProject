<script setup lang="ts">
import { ref, onMounted } from 'vue'
import SettingRow from './SettingRow.vue'
import SettingsExcludedFoldersDialog from './SettingsExcludedFoldersDialog.vue'
import { getServiceInstallOffer, installService } from '@/webview-host/bridge'

// Service install: offered only when the host runs without the Windows service (file search is off).
// The install raises the admin prompt once; on success the page reloads onto the service.
const serviceInstallOffer = ref(false)
const installing = ref(false)

onMounted(async () => {
  serviceInstallOffer.value = await getServiceInstallOffer()
})

async function runInstallService() {
  installing.value = true
  try {
    if (await installService()) location.reload()
  } finally {
    installing.value = false
  }
}

// One Vue dialog in both runtimes; the service persists the list beside its file-search index.
const isExcludedFoldersDialogOpen = ref(false)
</script>

<template>
  <div data-section="section-localfiles" :data-section-label="$t('settings.advanced.localFilesSection')">
    <div id="section-localfiles" class="section-label">{{ $t('settings.advanced.localFilesSection') }}</div>

    <SettingRow
      v-if="serviceInstallOffer"
      :label="$t('settings.advanced.service')"
      :hint="$t('settings.advanced.serviceHint')"
    >
      <button class="settings-btn" :disabled="installing" @click="runInstallService">
        {{ installing ? $t('settings.advanced.installing') : $t('settings.advanced.install') }}
      </button>
    </SettingRow>

    <SettingRow
      :label="$t('settings.advanced.excluded')"
      :hint="$t('settings.advanced.excludedHint')"
    >
      <button class="settings-btn" @click="isExcludedFoldersDialogOpen = true">{{ $t('settings.advanced.manageExcluded') }}</button>
    </SettingRow>

    <SettingsExcludedFoldersDialog
      v-if="isExcludedFoldersDialogOpen"
      @close="isExcludedFoldersDialogOpen = false"
    />
  </div>
</template>
