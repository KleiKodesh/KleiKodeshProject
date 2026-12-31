<script setup lang="ts">
/**
 * The reset rows of the user's own folder indexes (Core UserSpaceFolderIndexes): UserSpace and the HebrewBooks folder.
 * Each shows only while such an index exists. The reset section shows both, the search index section one per group (`location`).
 */
import { computed } from 'vue'
import SettingsIndexResetRow from './SettingsIndexResetRow.vue'
import { useFolderIndexes } from '@/features/user-space/useFolderIndexes'
import type { FolderIndexLocationKind } from '@/webview-host/bridge'

/** Only this place's row; none = both. */
const props = defineProps<{ location?: FolderIndexLocationKind }>()

const { indexes, reset } = useFolderIndexes()
const hasUserSpace = computed(() => props.location !== 'hebrewBooks' && indexes.value.some((i) => !i.isHebrewBooks))
const hasHebrewBooks = computed(() => props.location !== 'userSpace' && indexes.value.some((i) => i.isHebrewBooks))
</script>

<template>
  <SettingsIndexResetRow
    v-if="hasUserSpace"
    :label="$t('settings.reset.userSpaceIndex')"
    :desc="$t('settings.reset.folderIndexDesc')"
    :confirm-desc="$t('settings.reset.userSpaceIndexConfirm')"
    :success-message="$t('settings.reset.folderIndexDone')"
    :action="() => reset('userSpace')"
  />
  <SettingsIndexResetRow
    v-if="hasHebrewBooks"
    :label="$t('settings.reset.hebrewBooksIndex')"
    :desc="$t('settings.reset.folderIndexDesc')"
    :confirm-desc="$t('settings.reset.hebrewBooksIndexConfirm')"
    :success-message="$t('settings.reset.folderIndexDone')"
    :action="() => reset('hebrewBooks')"
  />
</template>
