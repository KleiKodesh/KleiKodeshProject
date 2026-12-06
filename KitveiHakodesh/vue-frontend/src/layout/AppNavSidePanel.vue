<script setup lang="ts">
/**
 * The rail, expanded: one destination page (catalog, search, settings...) drawn beside the
 * main area. The rail's toggle opens and closes it; the rail's buttons pick its page
 * (useNavSidePanel).
 *
 * The pages were written as tab pages: they read "their" tab and write its title and saved
 * state. Here each gets a private stand-in tab, like a widget window's (WidgetWindow), so it
 * never touches the reader's real tabs. Anything that opens somewhere else - a book from the
 * catalog, a search hit - goes to the real tabs, so it lands in the main area beside the panel.
 */
import { computed, provide, reactive, ref, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { PANE_NAVIGATION_KEY, type PaneNavigation } from '@/composables/usePaneNavigation'
import { useAppShellPane } from '@/composables/useAppShellPane'
import { useAppWindowKey } from '@/composables/appWindow'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useSettingsStore } from '@/stores/settingsStore'
import type { Tab } from '@/stores/tabStore'
import { APP_PAGES } from './appPages'
import { IN_NAV_SIDE_PANEL_KEY, nextPanelTabSerial, useNavSidePanel } from './useNavSidePanel'
import { provideCompactPage } from '@/composables/usePageDensity'
import { pageZoomForWidth } from '@/composables/usePageWidthZoom'

const hostWindow = useHostWindow()
const settings = useSettingsStore()
const panel = useNavSidePanel()
const pane = useAppShellPane()

// ── The stand-in tab ──────────────────────────────────────────────────────────
// A fresh one for every page the panel switches to, so one page's saved state (a search
// query, a catalog folder) never leaks into the next.
function newPanelTab(): Tab {
  return { id: `nav-side-panel:${nextPanelTabSerial()}`, title: '', route: panel.route.value }
}
const panelTab = reactive<Tab>(newPanelTab())
watch(panel.route, () => {
  for (const key of Object.keys(panelTab)) delete (panelTab as Record<string, unknown>)[key]
  Object.assign(panelTab, newPanelTab())
})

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
provide(IN_NAV_SIDE_PANEL_KEY, true)
provideCompactPage()

const page = computed(() => APP_PAGES[panelTab.route])

// The desktop app's own window only hosts the page and is never shown (AppPageView draws
// nothing there for the same reason): a panel page there would be a second, hidden copy.
const windowKey = useAppWindowKey()
const drawsNothing = computed(() => windowKey === '' && !!window.__khsPageHost && pane.tabs.value.length === 0)

// ── Width ─────────────────────────────────────────────────────────────────────
// The sash on the panel's far edge (physical left: the rail is docked on the right) drags
// it wider or narrower. Never narrower than a page can lay out in, never more than a third of
// the width; the stored width is clamped again whenever the window shrinks.
const DEFAULT_WIDTH = 300
const MIN_WIDTH = 220

const panelEl = ref<HTMLElement | null>(null)
const isDragging = ref(false)

function clampWidth(width: number): number {
  // At most a third of the room the rail leaves: the main area stays the larger part.
  const shell = panelEl.value?.parentElement
  const rail = panelEl.value?.previousElementSibling as HTMLElement | null | undefined
  const room = (shell?.clientWidth ?? hostWindow.innerWidth) - (rail?.offsetWidth ?? 0)
  const max = Math.max(MIN_WIDTH, room / 3)
  return Math.round(Math.min(max, Math.max(MIN_WIDTH, width)))
}

// Recomputed on a window resize so the clamp follows the window.
const resizeTick = ref(0)
useEventListener(hostWindow, 'resize', () => { resizeTick.value++ })
const panelWidth = computed(() => {
  void resizeTick.value
  return clampWidth(settings.navSidePanelWidth || DEFAULT_WIDTH)
})
const widthStyle = computed(() => ({ width: `${panelWidth.value}px` }))

// The page zooms out as the panel narrows (usePageWidthZoom).
const bodyStyle = computed(() => ({ zoom: pageZoomForWidth(panelWidth.value) }))

function onSashPointerDown(event: PointerEvent) {
  isDragging.value = true
  ;(event.target as HTMLElement).setPointerCapture(event.pointerId)
}
function onSashPointerMove(event: PointerEvent) {
  if (!isDragging.value || !panelEl.value) return
  const right = panelEl.value.getBoundingClientRect().right
  settings.navSidePanelWidth = clampWidth(right - event.clientX)
}
function onSashPointerUp() {
  isDragging.value = false
}
/** Double-click on the sash: back to the default width. */
function onSashDoubleClick() {
  settings.navSidePanelWidth = 0
}
</script>

<template>
  <aside ref="panelEl" class="nav-side-panel" :style="widthStyle" :class="{ dragging: isDragging }">
    <div
      class="nav-side-panel-sash"
      @pointerdown="onSashPointerDown"
      @pointermove="onSashPointerMove"
      @pointerup="onSashPointerUp"
      @pointercancel="onSashPointerUp"
      @dblclick="onSashDoubleClick"
    />
    <section class="nav-side-panel-body" :style="bodyStyle">
      <component :is="page" v-if="!drawsNothing" :key="panelTab.id" />
    </section>
  </aside>
</template>

<style scoped>
.nav-side-panel {
  position: relative;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-width: 0;
  /* Pages size their padding off the `app-shell` container (AppShell's content area);
     inside the panel they must answer to the panel's width, not the main area's. */
  container: app-shell / inline-size;
  /* VS Code's side bar: the same chrome surface as the rail and the title bar, so rail and
     panel read as one strip of the window frame and the main area stands out beside it.
     The pages inside paint their surfaces with --bg-primary; inside the panel that IS the
     chrome colour, so they sit flat on it instead of as a white sheet. */
  background: var(--bg-secondary);
  --bg-primary: var(--bg-secondary);
  /* Compact pages (usePageDensity): the shared spacing tokens, tightened. */
  --page-gutter: 6px;
  /* Search result snippets: 3 lines instead of 4 (FullTextSearchSnippet). */
  --snippet-lines: 3;
  /* The "show more" preview box (FullTextSearchResultPreview): shorter than the default 4.5 lines. */
  --preview-lines: 3;
  /* Level with the rail's first button beside it (32px, 2px from the top, AppNavSidebar):
     the 28px search pill sits centred on it. */
  --page-bar-padding: 4px 6px 6px;
  /* The filter button's margin that centres it on the pill under this padding (default bar: 6px). */
  --page-filter-btn-margin-top: -2px;
}
.nav-side-panel.dragging {
  user-select: none;
}
.nav-side-panel-body {
  flex: 1;
  min-width: 0;
  min-height: 0;
  position: relative;
  overflow: auto;
  display: flex;
  flex-direction: column;
}
.nav-side-panel-body > :deep(*) {
  flex: 1;
  min-height: 0;
}
/* PageCard frames a page by WINDOW width (@media); in a panel the frame is wasted room. */
.nav-side-panel-body :deep(.page-card-outer) {
  max-width: 100%;
  padding: 0;
}
.nav-side-panel-body :deep(.page-card) {
  border: none;
  border-radius: 0;
  background: transparent;
}
/* The full-text search bar sits in its card's slot (4px more above it, FullTextSearchLayout
   .card-bar-slot); every other page's bar (catalog, HebrewBooks, local files, websites...)
   has no card: give it the same 4px so all pills sit at one height. */
.nav-side-panel-body :deep(.top-search-bar:not(.card-bar-slot .top-search-bar)) {
  padding-top: 8px;
}
/* On the edge that faces the main area (inline-end: physical left in RTL). */
.nav-side-panel-sash {
  position: absolute;
  top: 0;
  bottom: 0;
  inset-inline-end: -3px;
  width: 6px;
  cursor: col-resize;
  z-index: 5;
  touch-action: none;
}
.nav-side-panel-sash:hover,
.nav-side-panel.dragging .nav-side-panel-sash {
  background: color-mix(in srgb, var(--accent-color) 40%, transparent);
}
</style>
