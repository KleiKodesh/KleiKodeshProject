<script setup lang="ts">
import AppShell from '@/layout/AppShell.vue'
import GlobalContextMenu from '@/components/GlobalContextMenu.vue'
import ToastBanner from '@/components/ToastBanner.vue'
import SiteFrameLayer from '@/features/websites/SiteFrameLayer.vue'
import HtmlFrameLayer from '@/features/html-view/HtmlFrameLayer.vue'
import WidgetWindowLayer from '@/features/widgets/WidgetWindowLayer.vue'
import AppWindowLayer from '@/layout/appWindows/AppWindowLayer.vue'
import WindowOverlays from '@/layout/appWindows/WindowOverlays.vue'
import { onMounted } from 'vue'
import { useResizeObserver, useEventListener } from '@vueuse/core'
import { useUserSpaceStore } from '@/stores/userSpaceStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useTabSwipeNavigation } from '@/composables/useTabSwipeNavigation'
import { useIndexBuildReasonLog } from '@/composables/useIndexBuildReasonLog'
import { useKeepScreenOn } from '@/composables/useKeepScreenOn'
import { isVstoEnvironment as isVsto, hasNativeChromeTabs } from '@/webview-host/bridge'
import { startErrorReportRetries } from '@/features/book-view/errorReport/errorReportService'
import { detectAvailableFonts } from '@/webview-host/fontsApi'

// Prewarm the per-session font list at launch so the settings font dropdowns open instantly.
void detectAvailableFonts()

useTabSwipeNavigation()
// Error reports that could not go out (offline, no endpoint yet) are retried from
// here — once for the whole app, not once per book pane.
startErrorReportRetries()
// Why each service index last rebuilt, to the console (diagnostics).
useIndexBuildReasonLog()
useKeepScreenOn()

// The desktop app's own window only hosts the page (tabStore isPageHost): nobody sees what it draws.
const isPageHost = hasNativeChromeTabs && !!window.__khsPageHost

const bookViewStore = useBookViewStore()

// The default UserSpace folders (Torat Emet books, when installed) are added once at app start, off the render path.
const userSpaceStore = useUserSpaceStore()
onMounted(() => { void userSpaceStore.claimDefaultFolders() })

// ── Unsaved PDF edits guard ──────────────────────────────────────────────────
// (The Save / Don't save / Cancel prompt itself is drawn by WindowOverlays, in a visible window.)

// App close / reload / workspace switch (workspace switching ends in
// window.location.reload()): the browser prompt is the only interception
// point at window level. Any live-dirty viewer or parked dirty snapshot
// blocks a silent exit. NOTE: covers browser/dev contexts; the WinForms
// WebView2 host closing its window does not run beforeunload — that needs a
// FormClosing hook on the C# side (documented follow-up).
useEventListener(window, 'beforeunload', (e: BeforeUnloadEvent) => {
  if (bookViewStore.hasAnyUnsavedPdfChanges()) {
    e.preventDefault()
    e.returnValue = ''
  }
})
</script>

<template>
  <!-- The pinned date bar is the WINDOW's status bar, so it lives here and not in AppShell. -->
  <div class="app-frame">
    <div class="app-layout">
      <AppShell />
    </div>
    <!-- Website iframes: after the panes (their CSS anchors must come first), never moved. -->
    <SiteFrameLayer />
    <HtmlFrameLayer />
    <!-- Date bar, clock, close prompt, wizard, banner, library offer: drawn here only when this window is
         visible; the desktop app's page host is hidden, its visible windows draw them (AppWindowShell). -->
    <WindowOverlays v-if="!isPageHost" />

    <!-- Widgets & tools: floating tool windows over the page. -->
    <WidgetWindowLayer />
    <!-- The extra app windows this page draws (tabs dragged out of the strip). -->
    <AppWindowLayer v-if="hasNativeChromeTabs" />
    <GlobalContextMenu />
    <ToastBanner />
  </div>
</template>

<style scoped>
.app-frame {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.app-layout {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.app-status-bar {
  flex-shrink: 0;
}

.app-layout.split-active {
  display: grid;
  flex-direction: unset;
}

</style>
