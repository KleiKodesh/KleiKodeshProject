<script setup lang="ts">
import AppTitleBar from './AppTitleBar.vue'
import AppTabStrip from './AppTabStrip.vue'
import { hasNativeChromeTabs } from '@/webview-host/bridge'
import AppNavSidebar from './AppNavSidebar.vue'
import AppNavSidePanel from './AppNavSidePanel.vue'
import { isNavPageRoute, isNavSidePanelAvailable } from './useNavSidePanel'
import AppPageView from './AppPageView.vue'
import { computed, onBeforeUnmount, onMounted, provide, ref } from 'vue'
import { SPLIT_PANE_BAR_SLOT_KEY } from './splitPaneBarSlot'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { pageZoomForWidth } from '@/composables/usePageWidthZoom'
import { useAppShellPane } from '@/composables/useAppShellPane'
import { useAppWindowKey } from '@/composables/appWindow'
import { serviceBannerRows } from '@/webview-host/serviceBannerState'
import { useAppOverlayArea } from './useAppOverlayArea'
import { useTabStore } from '@/stores/tabStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { providePaneNavigation } from '@/composables/usePaneNavigation'
import SplitPane from '@/components/SplitPane.vue'
import TabSplitPane from './TabSplitPane.vue'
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
// Dimming overlays cover only the main row minus the rail, never the tab strip / title bar / rail.
const mainEl = ref<HTMLElement | null>(null)
const railEl = ref<InstanceType<typeof AppNavSidebar> | null>(null)
useAppOverlayArea(mainEl, railEl, contentEl)
const { width: contentWidth } = useHostElementSize(contentEl)
// The service banner's own row in this window (ServiceUnavailableBanner.vue draws itself in it).
const bannerRowEl = ref<HTMLElement | null>(null)
const windowKey = useAppWindowKey()
onMounted(() => { serviceBannerRows.set(windowKey, bannerRowEl.value!) })
onBeforeUnmount(() => { if (serviceBannerRows.get(windowKey) === bannerRowEl.value) serviceBannerRows.delete(windowKey) })
// Split side by side, the first pane has only its share of the width (the second pane zooms its own page).
const firstPaneWidth = computed(() =>
  splitPane.value && splitPlace.value === 'left' ? contentWidth.value * splitRatio.value : contentWidth.value,
)
const contentStyle = computed(() =>
  isNavPageRoute(pane.activeTab.value.route) ? { zoom: pageZoomForWidth(firstPaneWidth.value) } : undefined,
)
const sidePanelShown = computed(
  () => settingsStore.getNavSidebarVisible() && isNavSidePanelAvailable && settingsStore.navSidePanelOpen,
)



/** Every component inside this shell can inject PANE_NAVIGATION_KEY to get
 *  pane-scoped tab operations without importing useTabStore directly. */
providePaneNavigation(pane)

// Split view: the active tab's second pane, drawn beside its page (TabSplitPane).
const tabStore = useTabStore()
const splitPane = computed(() => tabStore.splitPaneOf(pane.activeTabId.value))
const splitRatio = computed({
  get: () => pane.activeTab.value.splitRatio ?? 0.5,
  set: (ratio: number) => tabStore.setSplitRatio(pane.activeTabId.value, ratio),
})
// Narrow area (VSTO pane, small window): two side-by-side halves would be unreadable,
// so the panes stack, the second one below. Wider: side by side.
const SPLIT_STACK_BELOW_WIDTH = 700
const splitPlace = computed(() =>
  contentWidth.value > 0 && contentWidth.value < SPLIT_STACK_BELOW_WIDTH ? 'bottom' : 'left',
)
// Side by side, the second pane's bar moves up into the title bar row (TabSplitPaneBody teleports it).
const splitBarsLevel = computed(() => !!splitPane.value && splitPlace.value === 'left')
const secondPaneWidth = computed(() => Math.max(0, contentWidth.value * (1 - splitRatio.value)))
const splitBarSlotEl = ref<HTMLElement | null>(null)
provide(SPLIT_PANE_BAR_SLOT_KEY, splitBarSlotEl)
function onFirstPaneEnter() {
  if (splitPane.value) tabStore.setKeyPane(pane.activeTabId.value)
}
</script>

<template>
  <div class="app-shell">
    <!-- Title bar (address bar) spans the full width on top; the nav rail sits below it,
         beside the content. One rail per pane: a pane here is a whole shell. -->
    <!-- Desktop: the page draws the tab strip; the window keeps only its caption buttons. -->
    <AppTabStrip v-if="hasNativeChromeTabs" />
    <!-- A click in the first pane's bar also puts the page keys on the first pane. -->
    <!-- Split side by side: the second pane's bar (teleported from TabSplitPaneBody) sits in this
         row on the physical left, as wide as that pane, level with the first pane's bar. -->
    <div class="app-shell-bar-row">
      <div
        v-if="splitBarsLevel"
        ref="splitBarSlotEl"
        class="app-shell-split-bar"
        :style="{ width: `${secondPaneWidth}px` }"
      />
      <div class="app-shell-bar" @pointerdown.capture="onFirstPaneEnter"><AppTitleBar /></div>
    </div>
    <div ref="bannerRowEl" />
    <div ref="mainEl" class="app-shell-main">
      <AppNavSidebar v-if="settingsStore.getNavSidebarVisible()" ref="railEl" />
      <!-- The rail, expanded: a destination page beside the main area. Goes with the rail. -->
      <AppNavSidePanel v-if="sidePanelShown" />
      <main ref="contentEl" class="app-shell-content" :class="{ 'app-shell-content--inset': settingsStore.getNavSidebarVisible() }">
        <!-- The zoom sits on this wrapper, never on <main>: <main> is what is measured, and a
             zoomed element reports a zoom-dependent size, which fed back into the zoom (jitter). -->
        <!-- Always inside SplitPane, so opening or closing the second pane never remounts this page.
             The second pane sits on the physical left (the reading side after the first, RTL),
             or below the first when the area is narrow (splitPlace). -->
        <SplitPane v-model="splitRatio" :bottom-visible="!!splitPane" :second-place="splitPlace" class="app-shell-split">
          <template #top>
            <!-- A click or focus here puts the page keys on the first pane (tabStore setKeyPane). -->
            <div class="app-shell-zoom" :style="contentStyle" @pointerdown.capture="onFirstPaneEnter" @focusin="onFirstPaneEnter">
              <AppPageView />
            </div>
          </template>
          <template #bottom>
            <TabSplitPane v-if="splitPane" :key="splitPane.id" :pane-tab-id="splitPane.id" />
          </template>
        </SplitPane>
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
/* Physical order (LTR): the second pane's bar on the left, the first pane's bar filling the rest. */
.app-shell-bar-row {
  display: flex;
  direction: ltr;
  min-width: 0;
}
.app-shell-bar {
  flex: 1;
  min-width: 0;
  direction: rtl;
}
.app-shell-split-bar {
  flex-shrink: 0;
  min-width: 0;
  direction: rtl;
  /* the same 1px line as the sash below it, continued up through the bar row */
  border-right: 1px solid var(--border-color);
  box-sizing: border-box;
}
.app-shell-split {
  height: 100%;
}
/* SplitPane lays its row out LTR (physical sides); the pages inside read in the app's direction. */
.app-shell-split > :deep(.pane) {
  direction: rtl;
}
/* English UI: left to right (main.ts sets the page's dir) - the rows above are LTR for their physical sides only. */
:root[dir='ltr'] .app-shell-bar,
:root[dir='ltr'] .app-shell-split-bar,
:root[dir='ltr'] .app-shell-split > :deep(.pane) {
  direction: ltr;
}
/* Stacked: the sash is the only line between the panes, exactly as between the book text and
   its bottom commentary - the second pane's bar drops its own top border. */
.app-shell-split:not(.split-pane--beside) :deep(.title-bar--split-pane) {
  border-top: none;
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
