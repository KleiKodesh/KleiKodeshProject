<script setup lang="ts">
/** The inside of an extra app window: the app shell for that window's tabs. */
import { useEventListener } from '@vueuse/core'
import AppShell from '@/layout/AppShell.vue'
import SiteFrameLayer from '@/features/websites/SiteFrameLayer.vue'
import HtmlFrameLayer from '@/features/html-view/HtmlFrameLayer.vue'
import GlobalContextMenu from '@/components/GlobalContextMenu.vue'
import WindowOverlays from './WindowOverlays.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useTabStore } from '@/stores/tabStore'
import { useTabSwipeNavigation } from '@/composables/useTabSwipeNavigation'

const props = defineProps<{ windowKey: string }>()
const tabStore = useTabStore()

// This window got the focus: the reader works here now (shortcuts, new tabs).
useEventListener(useHostWindow(), 'focus', () => tabStore.focusWindow(props.windowKey))
// Swipes in this window move through this window's tab's history.
useTabSwipeNavigation(useHostWindow(), props.windowKey)
</script>

<template>
  <div class="app-window-shell">
    <AppShell />
    <!-- This window's website frames (after the shell: their CSS anchors come first) and right-click menu. -->
    <SiteFrameLayer />
    <HtmlFrameLayer />
    <GlobalContextMenu />
    <WindowOverlays />
  </div>
</template>

<style scoped>
.app-window-shell {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
</style>
