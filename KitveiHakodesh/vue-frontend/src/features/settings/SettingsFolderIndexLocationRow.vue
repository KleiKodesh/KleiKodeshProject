<script setup lang="ts">
/** The folder one place's indexes (UserSpace or HebrewBooks) are kept in: the same choice as in that page's index tab. */
import { storeToRefs } from 'pinia'
import SettingRow from './SettingRow.vue'
import SettingsPagePathField from './SettingsPagePathField.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import { useFolderIndexLocation } from '@/features/user-space/useFolderIndexLocation'
import { useSettingsStore } from '@/stores/settingsStore'
import type { FolderIndexLocationKind } from '@/webview-host/bridge'

const props = defineProps<{ location: FolderIndexLocationKind; label: string }>()
const { current, moving, notice, move } = useFolderIndexLocation(props.location)
const { userSpaceIndexLocationAsked } = storeToRefs(useSettingsStore())

async function change(pick: boolean) {
  // chosen here: the UserSpace page need not ask before its first index
  if ((await move(pick)) && props.location === 'userSpace') userSpaceIndexLocationAsked.value = true
}
</script>

<template>
  <SettingRow :label="label" :hint="$t('settings.advanced.folderIndexFolderHint')">
    <SettingsPagePathField
      :value="current?.folder ?? ''"
      :placeholder="moving ? $t('userSpace.folderIndex.location.moving') : $t('settings.advanced.indexFolderDefault')"
      :clearable="true"
      :disabled="moving"
      @pick="change(true)"
      @clear="change(false)"
    />
    <MessageBanner v-if="notice" :message="notice.message" :details="notice.details" severity="warning" data-search-ignore @dismiss="notice = null" />
  </SettingRow>
</template>
