<script setup lang="ts">
/**
 * One page drawn in the rail's side panel, on its own stand-in tab (navSidePanelTabs). Keyed by
 * that tab (AppNavSidePanel), so a page stays bound to its own stand-in: a late save of a page
 * just switched away from never lands on the next page's.
 */
import { computed, provide } from 'vue'
import { PANE_NAVIGATION_KEY, type PaneNavigation } from '@/composables/usePaneNavigation'
import { useAppShellPane } from '@/composables/useAppShellPane'
import type { Tab } from '@/stores/tabStore'
import { APP_PAGES } from './appPages'

const props = defineProps<{ tab: Tab }>()
const panelTab = props.tab
const pane = useAppShellPane()

// Desktop app: anything opened from the panel (a search hit, a catalog book, a user-space
// file, a website...) gets its own tab, never replaces the tab the reader is on. The VSTO
// pane and the dev browser keep their one-tab, in-place behaviour.
const opensNewTabs = !!window.__khsPageHost

const navigation: PaneNavigation = {
  // A patch that keeps the page is the page saving its own state: the stand-in takes it.
  // One that changes the route opens something else (home's search box opening a book),
  // and that belongs in the main area.
  updateActiveTab: (patch) => {
    if (patch.route && patch.route !== panelTab.route) {
      if (opensNewTabs) pane.openTab(patch as Omit<Tab, 'id'>)
      else pane.updateActiveTab(patch)
    } else Object.assign(panelTab, patch, { route: panelTab.route })
  },
  openTab: pane.openTab,
  openOrUpdateActiveTab: (patch, openInNewTab) => pane.openOrUpdateActiveTab(patch, opensNewTabs || openInNewTab),
  openBookTarget: (patch) => (opensNewTabs ? pane.openTab(patch) : pane.openBookTarget(patch)),
  navigateToDestination: (route, openInNewTab) => pane.navigateToDestination(route, opensNewTabs || openInNewTab),
  switchTab: pane.switchTab,
  get activeTabId() { return panelTab.id },
  get openTargetTabId() { return pane.activeTabId.value },
  opensNewTabs,
  get activeTab() { return panelTab },
  // The stand-in is listed too: pages look their own tab up in this list (the search page
  // reads its saved query that way) - a tab missing from it reads as closed.
  get tabs() { return [...pane.tabs.value, panelTab] },
}
provide(PANE_NAVIGATION_KEY, navigation)

const page = computed(() => APP_PAGES[panelTab.route])
</script>

<template>
  <component :is="page" />
</template>
