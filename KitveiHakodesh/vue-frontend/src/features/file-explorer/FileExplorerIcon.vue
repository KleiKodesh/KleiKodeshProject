<script setup lang="ts">
import { computed } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import CopiedIcon from './CopiedIcon.vue'
import { iconFor } from './useFileIcons'

/** A file's or folder's icon: the computer's own, and the app's until it arrives or when there is none. */
const props = withDefaults(defineProps<{ path: string; isFolder: boolean; size?: number }>(), { size: 16 })
const hostWindow = useHostWindow()
const icon = computed(() => iconFor(props.path, props.isFolder, Math.round(props.size * (hostWindow.devicePixelRatio || 1))))
</script>

<template>
  <span class="explorer-icon" :style="{ width: `${size}px`, height: `${size}px` }">
    <img v-if="icon.kind === 'windows'" :src="icon.url" :width="size" :height="size" alt="" draggable="false" />
    <CopiedIcon v-else :icon="icon.icon.icon20" :style="{ color: icon.icon.color }" />
  </span>
</template>

<style scoped>
.explorer-icon {
  display: inline-flex;
  flex-shrink: 0;
}
.explorer-icon :deep(svg) {
  width: 100%;
  height: 100%;
}
</style>
