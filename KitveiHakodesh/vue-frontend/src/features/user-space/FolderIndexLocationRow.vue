<script setup lang="ts">
// The index tab's "saved in" line: where a place's indexes are kept, and a change at any time.
import MessageBanner from '@/components/MessageBanner.vue'
import type { FolderIndexLocationKind } from '@/webview-host/bridge'
import { useFolderIndexLocation } from './useFolderIndexLocation'

const props = defineProps<{ location: FolderIndexLocationKind }>()
const { current, moving, notice, move } = useFolderIndexLocation(props.location)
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
