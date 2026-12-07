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

const pane = useAppShellPane()
providePaneNavigation(pane)
</script>

<template>
  <div class="tab-split-pane">
    <AppTitleBar split-pane />
    <div class="tab-split-pane-content">
      <AppPageView />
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
</style>
