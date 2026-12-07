<script setup lang="ts">
/**
 * The second pane's own address bar (the title bar itself, in its pane form: Back/Forward,
 * home, address field, a close button) above its own page - the same components the tab's
 * first pane uses, scoped to this pane by useAppShellPane.
 */
import AppTitleBar from './AppTitleBar.vue'
import AppPageView from './AppPageView.vue'
import { useAppShellPane } from '@/composables/useAppShellPane'
import { providePaneNavigation } from '@/composables/usePaneNavigation'
import { computed, ref } from 'vue'
import { useTabStore } from '@/stores/tabStore'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { pageZoomForWidth } from '@/composables/usePageWidthZoom'
import { isNavPageRoute } from './useNavSidePanel'

const pane = useAppShellPane()
providePaneNavigation(pane)
const tabStore = useTabStore()

// A navigation page zooms out as this pane narrows, as in the first pane (AppShell).
// The zoom sits on an inner wrapper: the measured element must not be zoomed (jitter).
const contentEl = ref<HTMLElement | null>(null)
const { width } = useHostElementSize(contentEl)
const zoomStyle = computed(() =>
  isNavPageRoute(pane.activeTab.value.route) ? { zoom: pageZoomForWidth(width.value) } : undefined,
)

/** A click or focus in this pane (its bar too) puts the page keys here (tabStore setKeyPane). */
function onEnter() {
  tabStore.setKeyPane(pane.activeTabId.value)
}
</script>

<template>
  <div class="tab-split-pane" @pointerdown.capture="onEnter" @focusin="onEnter">
    <AppTitleBar split-pane />
    <div ref="contentEl" class="tab-split-pane-content">
      <div class="tab-split-pane-zoom" :style="zoomStyle">
        <AppPageView />
      </div>
    </div>
  </div>
</template>

<style scoped>
.tab-split-pane {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  background: var(--bg-secondary);
}
.tab-split-pane-content {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  /* Pages size their padding off the `app-shell` container: here, this pane's width. */
  container: app-shell / inline-size;
  background: var(--bg-primary);
}
.tab-split-pane-zoom {
  width: 100%;
  height: 100%;
}
</style>
