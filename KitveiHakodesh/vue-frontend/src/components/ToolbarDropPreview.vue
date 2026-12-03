<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

/** The band shown while a reading toolbar is dragged (useToolbarDrag): drawn in the window the toolbar is in. */
defineProps<{ active: boolean; styleObj: Record<string, string | undefined> }>()
const hostWindow = useHostWindow()
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div v-if="active" class="toolbar-drop-preview" :style="styleObj" />
  </Teleport>
</template>
