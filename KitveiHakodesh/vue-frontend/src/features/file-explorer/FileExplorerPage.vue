<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import FileExplorerDialog from './FileExplorerDialog.vue'

/** The open-file dialog as a page of its own: the reader's choice, by the button in its command line. */
const pane = usePaneNavigation()
const request = { pane, newTab: false, folder: pane.activeTab.explorerPath ?? '', hostWindow: useHostWindow() }
</script>

<template>
  <FileExplorerDialog :request="request" page />
</template>
