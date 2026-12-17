<script setup lang="ts">
// The index tab's "saved in" line: where a place's indexes are kept, and a change at any time (the existing indexes move there
// at once, their build goes on).
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import MessageBanner from '@/components/MessageBanner.vue'
import { folderIndexGetLocation, folderIndexSetLocation, pickFolder, type FolderIndexLocation, type FolderIndexLocationKind } from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'
import { useFolderIndexes } from './useFolderIndexes'

const props = defineProps<{ location: FolderIndexLocationKind }>()

const { t } = useI18n()
const { refresh } = useFolderIndexes()
const current = ref<FolderIndexLocation | null>(null)
const moving = ref(false)
const notice = ref<{ message: string; details: string } | null>(null)

onMounted(async () => {
  try { current.value = await folderIndexGetLocation(props.location) } catch (e) { logError(`folder index location: read ${props.location}`, e) }
})

async function move(pick: boolean) {
  if (moving.value) return
  let folder = ''
  if (pick) {
    folder = (await pickFolder(t('userSpace.folderIndex.location.pickTitle'))) ?? ''
    if (!folder) return
  }
  moving.value = true
  notice.value = null
  try {
    current.value = await folderIndexSetLocation(props.location, folder)
    if (current.value.moveError) notice.value = { message: t('userSpace.folderIndex.location.moveFailed'), details: current.value.moveError }
    void refresh()
  } catch (e) {
    logError(`folder index location: move ${props.location} to ${folder}`, e)
    notice.value = { message: t('userSpace.folderIndex.location.changeFailed'), details: e instanceof Error ? e.message : String(e) }
  } finally {
    moving.value = false
  }
}
</script>

<template>
  <div class="fil-row">
    <div class="fil-line">
      <span class="fil-label">{{ $t('userSpace.folderIndex.location.savedIn') }}</span>
      <span class="fil-path" :title="current?.directory"><bdi dir="ltr">{{ current?.directory }}</bdi></span>
    </div>
    <div class="fil-actions">
      <span v-if="moving" class="fil-moving">{{ $t('userSpace.folderIndex.location.moving') }}</span>
      <template v-else>
        <button type="button" class="fil-btn" @click="move(true)">{{ $t('userSpace.folderIndex.location.change') }}</button>
        <button v-if="current?.folder" type="button" class="fil-btn" @click="move(false)">{{ $t('userSpace.folderIndex.location.reset') }}</button>
      </template>
    </div>
    <MessageBanner v-if="notice" :message="notice.message" :details="notice.details" severity="warning" @dismiss="notice = null" />
  </div>
</template>

<style scoped>
.fil-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}
.fil-line {
  display: flex;
  gap: 6px;
  min-width: 0;
}
.fil-label {
  flex: none;
  color: var(--text-secondary);
}
.fil-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: start;
  color: var(--text-primary);
}
.fil-actions {
  display: flex;
  gap: 8px;
}
.fil-btn {
  padding: 2px 8px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font: inherit;
  cursor: pointer;
}
.fil-btn:hover {
  border-color: var(--accent-color);
}
.fil-moving {
  color: var(--text-secondary);
}
</style>
