<script setup lang="ts">
import AppShell from '@/layout/AppShell.vue'
import GlobalContextMenu from '@/components/GlobalContextMenu.vue'
import ToastBanner from '@/components/ToastBanner.vue'
import ErrorReportThanksDialog from '@/features/book-view/errorReport/ErrorReportThanksDialog.vue'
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
import { useNotebookBackup } from '@/features/notebooks/useNotebookBackup'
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
useNotebookBackup().start()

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
  if (bookViewStore.unsavedTabIds().length > 0 || bookViewStore.replacingTabIds().length > 0) {
    e.preventDefault()
    e.returnValue = ''
  }
})
</script>

<template>
  <!-- The pinned date bar is the WINDOW's status bar, so it lives here and not in AppShell. -->
  <div class="app-frame" :class="{ 'app-frame--vsto': isVsto }">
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
    <ErrorReportThanksDialog />
  </div>
</template>

<style scoped>
.app-frame {
  display: flex;
  flex-direction: column;
  height: 100%;
}
/* Word pane only: a sunken frame in the app's own theme, setting it apart from Office's title strip.
   Darker top/start edges, lighter bottom/end ones, plus a soft inner shade at the top. */
.app-frame--vsto {
  position: relative;
  /* Own stacking layer: the frame stays above the app but below menus/dialogs teleported to body. */
  isolation: isolate;
}
.app-frame--vsto::after {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 10000;
  /* Classic sunken edge: shade on the top/left, light on the bottom/right, two rings deep. */
  border-top: 1px solid color-mix(in srgb, var(--text-primary) 35%, transparent);
  border-left: 1px solid color-mix(in srgb, var(--text-primary) 35%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--bg-primary) 70%, white);
  border-right: 1px solid color-mix(in srgb, var(--bg-primary) 70%, white);
  box-shadow:
    inset 1px 1px 0 color-mix(in srgb, var(--text-primary) 18%, transparent),
    inset -1px -1px 0 color-mix(in srgb, var(--text-primary) 6%, transparent),
    inset 0 3px 4px -2px color-mix(in srgb, var(--text-primary) 20%, transparent);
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
