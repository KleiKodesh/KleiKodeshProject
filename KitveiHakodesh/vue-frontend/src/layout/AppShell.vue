<script setup lang="ts">
import AppTitleBar from './AppTitleBar.vue'
import AppTabStrip from './AppTabStrip.vue'
import { hasNativeChromeTabs } from '@/webview-host/bridge'
import AppNavSidebar from './AppNavSidebar.vue'
import AppNavSidePanel from './AppNavSidePanel.vue'
import { isNavPageRoute, isNavSidePanelAvailable } from './useNavSidePanel'
import AppPageView from './AppPageView.vue'
import { computed, provide, ref } from 'vue'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { pageZoomForWidth } from '@/composables/usePageWidthZoom'
import { useAppShellPane } from '@/composables/useAppShellPane'
import { useTabStore } from '@/stores/tabStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { PANE_NAVIGATION_KEY } from '@/composables/usePaneNavigation'
import { watchFullTextSearchIndexStatus } from '@/features/full-text-search/useFullTextSearchIndexingStatus'


const pane = useAppShellPane()
// App-wide: a failed full-text-search index build must toast even with its page closed.
// Idempotent, so a remount does not open a second stream.
watchFullTextSearchIndexStatus()
const bookViewStore = useBookViewStore()
const settingsStore = useSettingsStore()
// A navigation page in the main area zooms out as the area narrows, the same rule as in the
// side panel (usePageWidthZoom). Reading views (book, PDF...) keep their own zoom.
const contentEl = ref<HTMLElement | null>(null)
const { width: contentWidth } = useHostElementSize(contentEl)
const contentStyle = computed(() =>
  isNavPageRoute(pane.activeTab.value.route) ? { zoom: pageZoomForWidth(contentWidth.value) } : undefined,
)
const sidePanelShown = computed(
  () => settingsStore.getNavSidebarVisible() && isNavSidePanelAvailable && settingsStore.navSidePanelOpen,
)



/** Every component inside this shell can inject PANE_NAVIGATION_KEY to get
 *  pane-scoped tab operations without importing useTabStore directly. */
provide(PANE_NAVIGATION_KEY, {
  updateActiveTab: pane.updateActiveTab,
  openTab: pane.openTab,
  openOrUpdateActiveTab: pane.openOrUpdateActiveTab,
  openBookTarget: pane.openBookTarget,
  navigateToDestination: pane.navigateToDestination,
  switchTab: pane.switchTab,
  get activeTabId() { return pane.activeTabId.value },
  get openTargetTabId() { return pane.activeTabId.value },
  get activeTab() { return pane.activeTab.value },
  get tabs() { return pane.tabs.value },
})
</script>

<template>
  <div class="app-shell">
    <!-- Title bar (address bar) spans the full width on top; the nav rail sits below it,
         beside the content. One rail per pane: a pane here is a whole shell. -->
    <!-- Desktop: the page draws the tab strip; the window keeps only its caption buttons. -->
    <AppTabStrip v-if="hasNativeChromeTabs" />
    <AppTitleBar />
    <div class="app-shell-main">
      <AppNavSidebar v-if="settingsStore.getNavSidebarVisible()" />
      <!-- The rail, expanded: a destination page beside the main area. Goes with the rail. -->
      <AppNavSidePanel v-if="sidePanelShown" />
      <main ref="contentEl" class="app-shell-content" :class="{ 'app-shell-content--inset': settingsStore.getNavSidebarVisible() }">
        <!-- The zoom sits on this wrapper, never on <main>: <main> is what is measured, and a
             zoomed element reports a zoom-dependent size, which fed back into the zoom (jitter). -->
        <div class="app-shell-zoom" :style="contentStyle">
          <AppPageView />
        </div>
      </main>
    </div>
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  /* Title bar on top, then the rail-plus-content row. */
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  min-width: 0;
  /* Named container so the shell's own chrome - the nav rail, which is a sibling of the
     content and so cannot read the `app-shell` container declared below - can size itself
     off the shell's own width. The rail and side panels take part of the window, so the
     viewport is the wrong thing to ask: a narrow pane in a wide window needs the compact
     rail just as much as a narrow window does. */
  container: app-pane / inline-size;
  /* The chrome surface flows continuously from the title bar down around the
     content panel's rounded corners — no separator line between them. */
  background: var(--bg-secondary);
}
.app-shell-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: row;
  overflow: hidden;
}
.app-shell-content {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  /* Named container so page content (lines view, search results) can widen its
     side padding based on the shell's width, not the whole viewport — matters
     for a shell that is only part of the window. */
  container: app-shell / inline-size;
  background: var(--bg-primary);
}
.app-shell-zoom {
  width: 100%;
  height: 100%;
}
/* With the rail up the chrome wraps the content on two sides (title bar above, the rail -
   and the side panel when open - beside it), so the content reads as a sheet set into the frame, like
   VS Code's editor: a hairline and a rounded corner where it meets the rail and the bar.
   inline-start is the rail's side (the physical right in RTL). */
.app-shell-content--inset {
  border-start-start-radius: 8px;
  border-top: 1px solid var(--border-color);
  border-inline-start: 1px solid var(--border-color);
}
</style>
