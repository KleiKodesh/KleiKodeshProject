// Before everything: PDF.js needs functions the oldest supported WebView2 lacks
import './polyfills/olderWebView2.js'
import { forwardConsoleToFile } from './devConsoleToFile'
// dev: the page's console also goes to logs/page-console.log (read without DevTools)
if (import.meta.env.DEV) forwardConsoleToFile()
import { createApp } from 'vue'
import { installUnsavedQuitGuard } from './webview-host/unsavedQuitGuard'
import { installPdfSaveJournalNotice } from './webview-host/pdfSaveJournalNotice'
import { installTaskbarJumpList } from './features/home/taskbarJumpList'
import { isVstoEnvironment } from './webview-host/bridge'
import { VueWindowedScroller } from 'vue-windowed-scroller'
import { createPinia } from 'pinia'
import App from './App.vue'
import LoadingAnimation from './components/LoadingAnimation.vue'
import { revealScrollbarOnHover } from './composables/useUiChromeVisibility'
import { i18n, uiLanguage } from './i18n'
import './assets/styles/main.css'
import './assets/styles/readingColumn.css'
import './assets/styles/readingToolbar.css'
import { useWorkspaceStore } from './stores/workspaceStore'
import { startInLaunchWorkspace } from './stores/switchWorkspaceAndReload'
import { useTabStore } from './stores/tabStore'
import { useBookViewStore } from './stores/bookViewStore'
import { useSettingsStore } from './stores/settingsStore'
import { useThemeStore } from './theme/themeStore'
import { dbReady, emitWebviewEvent, hasHostBridge, probeDbReady } from './webview-host/seforimDb'
import { initTabMirror } from './webview-host/tabMirror'
import { getCategoryContents } from './webview-host/seforimApi'
import { restoreLocalFileTabsLazily } from './stores/localFileTabLazyRestore'
import { useLocalFileStore } from './stores/localFileStore'
import { useHostSearchStore } from './stores/hostSearchStore'
import { checkAndExecPendingReset } from './features/settings/appResetState'
import { checkAndExecPendingDbSwitchCleanup } from './webview-host/dbSwitchCleanup'
import { followWipesInOtherPages } from './webview-host/wipesInOtherPages'
import { installBrowserPersistenceFlush, installHostPersistenceFlush } from './webview-host/persistenceFlush'
import { whenStartupContentDrawn } from './webview-host/serviceIdle'
import { startupCalls, stopStartupCallLog } from './webview-host/serviceClient'
import { installTabMoveHost, markLocalFileRestoreReady } from './webview-host/tabMove'
import { onDetachedWindowOpened, onNextHostFrame } from './composables/detachedWindow/hostWindow'
import { hostDiagLog } from './webview-host/hostDiagLog'
import { registerFileStreamWorker } from './webview-host/fileStreamWorker'
import { installErrorConsole, installVueErrorConsole } from './utils/errorLog'
import { installAppZoomGestures } from './utils/appZoomGestures'

// Startup stages for the speed rig (e2e-hosted/speed-audit.mjs): the bundle has run up to here.
performance.mark('kh:main')

// First thing: every error reaches the console with full details - this window's and every
// app window opened later (uncaught errors, unhandled rejections, Vue's own errors below).
installErrorConsole(window)
onDetachedWindowOpened(installErrorConsole)

// Zoom gestures no view handled zoom the whole app (the settings page's zoom), never the browser's own (a plain browser: its own).
installAppZoomGestures(window)
onDetachedWindowOpened(installAppZoomGestures)

// Synchronous localStorage check — zero cost on normal boots.
// Only opens IDB if a reset was scheduled (rare safety net).
await checkAndExecPendingReset()

// Same shape, for a library switch that died between the wipe and the reload. MUST
// stay above the store init below: it finishes the wipe in place, so the stores then
// read the cleaned state on this boot rather than needing another reload.
await checkAndExecPendingDbSwitchCleanup()

// A reset or library switch done in the other page (Word pane / desktop app): stop saving, then start clean.
followWipesInOtherPages()

// Before any store or view exists: hide / reload / close flush every pending
// persistence write from here, position captures first (persistenceFlush.ts).
installBrowserPersistenceFlush()

const pinia = createPinia()
// Hebrew UI is RTL; English UI chrome is LTR. Content (book text, results, TOC,
// dictionary) carries its own dir="rtl" so it stays RTL in both.
document.documentElement.lang = uiLanguage
document.documentElement.dir = uiLanguage === 'en' ? 'ltr' : 'rtl'
const app = createApp(App).use(pinia).use(i18n)
installVueErrorConsole(app)
// Every windowed scroller: its drawn bar follows the hidden-scrollbars mode (shown while
// hovered), and a scroller opening deep in a slow list shows the app's loading dots.
app.use(VueWindowedScroller, { onBarHover: revealScrollbarOnHover, openingIndicator: LoadingAnimation })

useWorkspaceStore().init()
await startInLaunchWorkspace()
// All synchronous — reads from localStorage
useSettingsStore().init()
useBookViewStore().init()
useThemeStore().init()
useTabStore().init()

// Mirror the tab store to the native chrome tab strip (no-op in dev / VSTO).
initTabMirror()

// The files the host was launched with arrive as their open events in a one-shot
// document-created script (AppViewer.InjectStartupOpenEventsAsync), not pushed after
// 'appReady': applied here, before the first render, the opened file is the active tab
// that mounts, and the restored session's view does not render ahead of it.
const startupEvents = (window as { __webviewStartupEvents?: Record<string, unknown>[] }).__webviewStartupEvents
if (Array.isArray(startupEvents)) {
  useLocalFileStore()
  for (const msg of startupEvents) emitWebviewEvent(msg)
}

app.mount('#app')
performance.mark('kh:mounted')

// Warm the service as early as possible: the first read pays the one-time cold costs (SQLite
// native lib, first connection to the multi-GB DB, JIT of the read paths). The page holds no
// catalog any more (folders load one at a time), so the warm-up is the cheapest real read the
// catalog makes first anyway - its top level. One cold pass, kicked off right after first paint.
//
// requestAnimationFrame yields one frame so the initial render (and any restored
// book-view tab's own line fetch) isn't blocked.
function warmServiceInBackground() {
  if (!dbReady.value) return
  onNextHostFrame(() => {
    void getCategoryContents(null).catch(() => { /* the page that needs it reports the error */ })
  })
}
// The service says whether the resolved DB exists; the catalog warm-up waits for that
// answer so a missing library does not fire queries that can only fail.
// A launch file is what the user waits for: the startup snapshot stays up until the
// service goes idle (whenStartupContentDrawn), so the catalog load would hold it back.
// Warm the catalog only once the file is drawn.
const launchedWithFile = Array.isArray(startupEvents) && startupEvents.length > 0
void probeDbReady().then(() => {
  if (launchedWithFile) void whenStartupContentDrawn().then(warmServiceInBackground)
  else warmServiceInBackground()
  // The app may have moved to Otzaria's or Zayit's library on its own since our copy was
  // downloaded; if so, offer to free the space (asked once).
  if (dbReady.value) void import('./webview-host/ownLibraryOffer').then((m) => m.offerToFreeOwnLibraryAtStart())
})

// Register the host-search listener before 'appReady' is posted below, so any search
// request queued C#-side (context menu clicked before Vue mounted) is delivered.
useHostSearchStore()
// Restore persisted local file tabs after mount so the UI paints immediately: only the
// active tab per pane now, the rest when first shown (see localFileTabLazyRestore).
restoreLocalFileTabsLazily()
markLocalFileRestoreReady()

// Signal C# that the Vue app has fully mounted and all event listeners are registered.
// C# uses this to dispatch any pending file path from an "Open With" launch — this
// replaces the unreliable fixed 1500ms delay that would drop the event on slow machines.
if (hasHostBridge) {
  // The host closes its window without firing pagehide/beforeunload; this is how it
  // asks for every pending persistence write first (AppViewer.FlushPersistenceAsync).
  installHostPersistenceFlush(() => useWorkspaceStore().discardWindowData())
  // Tabs dragged between the desktop app's windows travel through these (tabMove.ts).
  installTabMoveHost()
  installUnsavedQuitGuard()
  installPdfSaveJournalNotice()
  // The home page history in the taskbar button's menu (the host ignores it outside the desktop app).
  if (!isVstoEnvironment) installTaskbarJumpList()
  // A same-origin address for opened PDFs, so the page can print them through a frame (public/khs-file-sw.js).
  registerFileStreamWorker()
  // The page host's window is hidden; whether its document counts as visible (frames, transitions) is worth a line in the log.
  setTimeout(() => {
    let frames = 'no frame in 2 s'
    const asked = performance.now()
    requestAnimationFrame(() => { frames = 'frame after ' + Math.round(performance.now() - asked) + ' ms' })
    setTimeout(() => hostDiagLog('host', 'page window: visibilityState ' + document.visibilityState + ', ' + frames), 2000)
  }, 8000)
  window.chrome?.webview?.postMessage({ id: '0', action: 'appReady' })
  // The desktop host keeps its last-session snapshot up until this: hiding it on
  // 'appReady' would show the restored view empty while its content is still loading.
  void whenStartupContentDrawn().then(() => {
    performance.mark('kh:contentReady')
    stopStartupCallLog()
    // The speed rig reads the calls the startup waited on (e2e-hosted/speed-audit.mjs).
    ;(window as { __khStartupCalls?: typeof startupCalls }).__khStartupCalls = startupCalls
    window.chrome?.webview?.postMessage({ id: '0', action: 'contentReady' })
  })
}

// DEV-only test hook: lets the Playwright rigs open a local file and inspect
// tab/PDF-edit state without UI scraping. Stripped from production builds by
// the import.meta.env.DEV guard (dead-code eliminated). The hosted e2e rig
// (e2e-hosted/) builds with VITE_KH_TEST_HOOKS=1 to keep it in its own private build.
if (import.meta.env.DEV || import.meta.env.VITE_KH_TEST_HOOKS === '1') {
  void import('./devTestHook').then((m) => m.installDevTestHook())
}
