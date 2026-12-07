<script setup lang="ts">
/**
 * Split view: a tab's second pane (tabStore `splitOf`). Names the pane's tab for everything
 * below it (provideSplitPaneTab), so the address bar and the page inside act on this pane.
 * The body is a child component because a component cannot inject what it provides itself.
 */
import { provideSplitPaneTab } from '@/composables/useAppShellPane'
import TabSplitPaneBody from './TabSplitPaneBody.vue'

const props = defineProps<{ paneTabId: string }>()
provideSplitPaneTab(props.paneTabId)
</script>

<template>
  <TabSplitPaneBody />
</template>
