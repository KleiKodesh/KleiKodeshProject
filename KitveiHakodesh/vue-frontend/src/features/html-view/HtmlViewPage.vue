<script setup lang="ts">
import { isFromWebsiteFrame } from '@/features/websites/websiteFrameSource'
import { useI18n } from 'vue-i18n'
const { t } = useI18n()
import { ref, computed, watch, onMounted, onBeforeUnmount, onScopeDispose, nextTick } from 'vue'
import { useLocalFileStore } from '@/stores/localFileStore'
import { useTabStore } from '@/stores/tabStore'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { isDarkTheme } from '@/theme/themes'
import { TAB_SWIPE_EVENT, createWheelSwipeHandler, type TabSwipeGestureEventDetail } from '@/composables/useTabSwipeNavigation'
import { useSwipe } from '@vueuse/core'
import { shallowRef } from 'vue'
import { useOtzariaAddinBridge } from './useOtzariaAddinBridge'
import { useIframeScrollbarsHidden } from '@/composables/useUiChromeVisibility'
import MessageBanner from '@/components/MessageBanner.vue'
import { HTML_PAGE_SANDBOX, hostedPageOrigin } from './htmlPageAddress'
import { acquirePageAnchor, releasePageAnchor } from './htmlPageAnchors'
import { claimHtmlFrame, htmlFrameAnchorName, htmlFrames, onHtmlFrameLoad, releaseHtmlFrame, setHtmlFrameOrigin } from './htmlFrames'
import { htmlPageIsNative } from '@/webview-host/bridge'
import { registerPositionCapture } from '@/webview-host/persistenceFlush'
import { peekTabViewState, type TabState } from '@/stores/tabStatePersistence'
import { isSavedForFile } from '@/features/fast-doc-view/fastDocViewFileKey'

const localFileStore = useLocalFileStore()
const tabStore = useTabStore()
const paneNavigation = usePaneNavigation()
// The window this page is in: a widget's page is in a window of its own, and its
// iframe posts its messages to that window.
const hostWindow = useHostWindow()

const src = computed(() => paneNavigation.activeTab.localFileVirtualUrl ?? null)

const tabId = paneNavigation.activeTabId
const owner = Symbol('html-view-page')

// The page's iframe does NOT live here: it lives in HtmlFrameLayer for as long as the tab, so switching tabs keeps
// it alive (htmlFrames.ts). This page is the placeholder the layer positions it over, and claims the tab's frame
// while shown. iframeRef follows the layer's element.
const iframeRef = shallowRef<HTMLIFrameElement | null>(null)
watch(() => htmlFrames.get(tabId)?.el ?? null, (el) => { iframeRef.value = el }, { immediate: true, flush: 'sync' })
const loaded = ref(false)
const error = ref<string | null>(null)
const loading = ref(false)

// What the frame shows. Desktop app: the page on its folder's own origin (http://kitvei-pages-<n>/<name>, see
// htmlPageAddress.ts), cross-origin to the app and to every other folder, sandboxed (HTML_PAGE_SANDBOX): it cannot
// reach this page's DOM, the app's storage, files or host bridge; its storage is the browser's own, per folder.
// A folder on the service-worker route waits for its origin's anchor (htmlPageAnchors.ts); a mapped one does not.
// Dev server: the same-origin /khs-file proxy, as is.
const frameSrc = computed(() => htmlFrames.get(tabId)?.src ?? null)

let unmounted = false
/** The page moved on while an await was pending: another address, the tab switched away or closed. */
const stale = (url: string) => unmounted || src.value !== url || !tabStore.tabs.some((tab) => tab.id === tabId)

async function showFrame(url: string | null) {
  if (!url) return
  const origin = hostedPageOrigin(url)
  const sandbox = origin ? HTML_PAGE_SANDBOX : undefined
  const existing = htmlFrames.get(tabId)
  // Back on a tab whose page is alive: show it again, no new frame, no new anchor.
  if (existing && existing.src === url) { claimHtmlFrame(tabId, owner, url, sandbox); return }
  if (!origin) { claimHtmlFrame(tabId, owner, url, sandbox); setHtmlFrameOrigin(tabId, null); return }
  // A folder the host serves by a plain mapping needs no worker, so no anchor (its page may register its own worker).
  if (await htmlPageIsNative(origin).catch(() => false)) {
    if (stale(url)) return
    claimHtmlFrame(tabId, owner, url, sandbox)
    setHtmlFrameOrigin(tabId, null)
    return
  }
  try {
    await acquirePageAnchor(origin)
  } catch (failure) {
    // A failed anchor is gone already (htmlPageAnchors.ts): nothing is held.
    if (stale(url)) return
    loading.value = false
    error.value = t('htmlView.notLoaded') + ' (' + (failure instanceof Error ? failure.message : String(failure)) + ')'
    return
  }
  if (stale(url)) { releasePageAnchor(origin); return }
  const frame = claimHtmlFrame(tabId, owner, url, sandbox)
  // The frame already holds this origin (another page of the same folder): give the extra hold back.
  if (frame.heldOrigin === origin) releasePageAnchor(origin)
  else setHtmlFrameOrigin(tabId, origin)
}
watch(src, showFrame, { immediate: true })
let scrollSaveTimer: number | null = null
/** The scroll not saved yet, with the file it was read in (the tab may show another one by the time it is saved). */
let unsavedScroll: { file: string | undefined; scrollTop: number } | null = null
/** The tab's stored view state, the base of the first save this session; null until it is read (no save goes over it before). */
let storedState: TabState | null = null
void tabStore.getTabViewState(tabId).then((state) => { storedState = state ?? {} })
/** The tab's kept frame has loaded the page the tab shows now (it may still hold the page before). */
function frameShowsPage(): boolean {
  const frame = htmlFrames.get(tabId)
  return !!frame?.loaded && frame.src === src.value
}

// When isOtzariaAddin is set on the tab, activate the bridge after iframe load.
// The addin id used to scope IDB storage is derived from localFilePath (the folder
// name is unique enough) since we don't parse the manifest on the Vue side.
const isOtzariaAddin = computed(() => !!(paneNavigation.activeTab as any).isOtzariaAddin)
const addinIdRef = computed(() => {
  const filePath = (paneNavigation.activeTab as any).localFilePath as string | undefined
  if (!filePath) return ''
  // Use the parent folder name as the storage key — simple and stable.
  const sep = filePath.includes('\\') ? '\\' : '/'
  const parts = filePath.split(sep)
  return parts[parts.length - 2] ?? parts[parts.length - 1] ?? ''
})

const bridge = useOtzariaAddinBridge(iframeRef, addinIdRef, isOtzariaAddin)
const iframeScrollbars = useIframeScrollbarsHidden(() => iframeRef.value)

// ── Load handling ─────────────────────────────────────────────────────────────

// Loading ends with the frame's own load event, which fires for every outcome (the page, a 404 / 502 answer, a
// file the frame cannot show); a hosted origin that cannot serve says so through its anchor (above).
watch(src, (url) => {
  loaded.value = false
  error.value = null
  loading.value = !!url
})

function onIframeLoad(remount = false) {
  loaded.value = true
  loading.value = false
  error.value = null
  // Direct access to the frame's window only when it is really the same origin (browser dev
  // mode). Hosted, the page is on its folder's own kitvei-pages-<n> origin: wheel, swipe and title
  // come from the injected IframeScrollScript as messages (onWindowMessage).
  const sameOrigin = frameIsSameOrigin()
  iframeContentWindow.value = sameOrigin ? (iframeRef.value?.contentWindow ?? null) : null
  if (sameOrigin) attachIframeWheelRelay()
  sendThemeToIframe()
  iframeScrollbars.apply()
  // Back on a live tab (remount): the page kept its own scroll and its addin bridge is already set up.
  if (!remount) void restoreScrollPosition()
  else takeFilePlace()
  if (isOtzariaAddin.value && !remount) bridge.onIframeLoaded()

  // Use the HTML page's <title> as the tab title — this is meaningful for multi-file
  // HTML pages (exported documents) where the entry point is always index.html and the
  // file name itself carries no useful information.
  //
  // Addins are the exception: the manifest's name is authoritative — it is the name
  // Otzaria itself shows, and the search result was already presented under it — while
  // an entry point's <title> is usually a placeholder. Letting it win here would undo
  // the addin title a moment after the user sees it.
  const pageTitle = isOtzariaAddin.value
    ? undefined
    : (sameOrigin ? iframeRef.value?.contentDocument?.title?.trim() : undefined)
  if (pageTitle) applyPageTitle(pageTitle)
}

function applyPageTitle(pageTitle: string) {
  tabStore.updateTab(tabId, { title: pageTitle })
  // The recents entry (address bar dropdown + home page cards) shows the page title
  // rather than the file name. A widget's stand-in tab is not something the user opened.
  const tab = paneNavigation.activeTab
  if (tab.localFilePath && !tabId.startsWith('widget:')) tabStore.renameLocation(tab, pageTitle)
}

// contentDocument is null (or throws, depending on the engine) for a cross-origin frame.
function frameIsSameOrigin(): boolean {
  try {
    return !!iframeRef.value?.contentDocument
  } catch {
    return false
  }
}

async function retry() {
  error.value = null
  loading.value = true
  await localFileStore.restoreTab(tabId)
  // The same address again (an origin whose anchor failed): try it once more.
  if (frameSrc.value !== src.value) await showFrame(src.value)
}

// ── Scroll persistence via postMessage ────────────────────────────────────────
// The local file iframe is cross-origin (kitvei-localfile-N vs kitveihakodesh-app)
// so contentWindow.scrollY is inaccessible from Vue. Instead, a script injected
// by C# via AddScriptToExecuteOnDocumentCreatedAsync (JsBridge.IframeScrollScript)
// runs inside the iframe and posts { type: 'htmlViewScroll', scrollTop } messages
// to window.top. This component listens for those and persists the position via
// tabStore. On iframe load it posts a { type: 'htmlViewScrollTo' } command back
// into the iframe to restore the saved position.

function onWindowMessage(event: MessageEvent) {
  // A Torah website's frame (WebViewPage) must not be able to post app messages.
  if (isFromWebsiteFrame(event.source)) return
  if (!event.data) return
  const type = event.data.type
  const fromFrame = !!iframeRef.value && event.source === iframeRef.value.contentWindow
  if (fromFrame && type === 'htmlViewWheel') {
    frameWheelHandler({ deltaX: Number(event.data.deltaX) || 0, deltaY: Number(event.data.deltaY) || 0, deltaMode: Number(event.data.deltaMode) || 0, target: null } as unknown as WheelEvent)
    return
  }
  if (fromFrame && type === 'htmlViewSwipe') {
    if (event.data.direction === 'right') fireSwipe('next')
    else if (event.data.direction === 'left') fireSwipe('previous')
    return
  }
  if (fromFrame && type === 'htmlViewTitle') {
    const title = String(event.data.title ?? '').trim()
    if (title && !isOtzariaAddin.value) applyPageTitle(title)
    return
  }
  // Only this tab's own page, once loaded: a split view's other pane posts to this window too.
  if (type !== 'htmlViewScroll' || !fromFrame || !frameShowsPage()) return
  unsavedScroll = { file: paneNavigation.activeTab.localFilePath, scrollTop: event.data.scrollTop as number }
  if (scrollSaveTimer !== null) clearTimeout(scrollSaveTimer)
  scrollSaveTimer = window.setTimeout(saveScrollPosition, 400)
}

/** Synchronous: leaving the page saves through here too (registerPositionCapture), inside the navigation itself. */
function saveScrollPosition() {
  if (scrollSaveTimer !== null) clearTimeout(scrollSaveTimer)
  scrollSaveTimer = null
  if (!unsavedScroll) return
  const base = peekTabViewState(tabId) ?? storedState
  if (!base) { if (!unmounted) scrollSaveTimer = window.setTimeout(saveScrollPosition, 400); return }
  const { file, scrollTop } = unsavedScroll
  unsavedScroll = null
  void tabStore.setTabViewState(tabId, { ...base, htmlViewScrollTop: scrollTop, htmlViewFile: file })
}
onScopeDispose(registerPositionCapture(saveScrollPosition, tabId))

/** The place a return to this file (Back, a recents row) opens it at, taken once. */
function takeFilePlace(): number | undefined {
  const place = paneNavigation.activeTab.openFilePlace
  if (place) tabStore.updateTabWithoutHistory(tabId, { openFilePlace: undefined })
  return place?.htmlViewScrollTop
}

async function restoreScrollPosition() {
  const url = src.value
  const file = paneNavigation.activeTab.localFilePath ?? null
  const place = takeFilePlace()
  const state = await tabStore.getTabViewState(tabId)
  const scrollTop = place ?? (isSavedForFile(state?.htmlViewFile, file) ? state?.htmlViewScrollTop : undefined)
  if (!scrollTop) return
  await nextTick()
  if (stale(url ?? '')) return
  iframeRef.value?.contentWindow?.postMessage({ type: 'htmlViewScrollTo', scrollTop }, '*')
}

// ── Gesture relay ────────────────────────────────────────────────────────────
// The HTML iframe captures pointer focus, so touch and wheel events fire on the
// iframe's contentWindow and never bubble to the parent document. iframeContentWindow
// is set after load so useSwipe (VueUse) attaches its listeners there directly.

const RELAY_TOUCH_THRESHOLD_PX = 60

const iframeContentWindow = shallowRef<Window | null>(null)

// To this page's own window, where its swipe handler listens (useTabSwipeNavigation).
function fireSwipe(direction: 'next' | 'previous') {
  hostWindow.dispatchEvent(
    new CustomEvent<TabSwipeGestureEventDetail>(TAB_SWIPE_EVENT, {
      detail: { direction },
    }),
  )
}

useSwipe(iframeContentWindow, {
  threshold: RELAY_TOUCH_THRESHOLD_PX,
  onSwipeEnd(_event, direction) {
    if (direction === 'right') fireSwipe('next')
    else if (direction === 'left') fireSwipe('previous')
  },
})

// Trackpad horizontal scroll — wheel events also stay inside the iframe.
// useSwipe only handles touch, so we still need a wheel relay. The shared handler
// carries the RTL direction convention and one-switch-per-gesture debounce.
// Wheel events a cross-origin frame forwards (htmlViewWheel); same handler as the direct path.
const frameWheelHandler = createWheelSwipeHandler(fireSwipe)

let iframeWheelCleanup: (() => void) | null = null

function attachIframeWheelRelay() {
  detachIframeWheelRelay()
  const contentWindow = iframeRef.value?.contentWindow
  if (!contentWindow) return

  const onWheel = createWheelSwipeHandler(fireSwipe)
  contentWindow.addEventListener('wheel', onWheel, { passive: true })
  iframeWheelCleanup = () => contentWindow.removeEventListener('wheel', onWheel)
}

function detachIframeWheelRelay() {
  iframeWheelCleanup?.()
  iframeWheelCleanup = null
}

onMounted(() => {
  hostWindow.addEventListener('message', onWindowMessage)
  startThemeObserver()
  onHtmlFrameLoad(tabId, () => onIframeLoad())
  // Back on a tab whose page is already loaded: it does not load again, so do what a load does.
  if (frameShowsPage()) onIframeLoad(true)
  else if (src.value) loading.value = true
})

onBeforeUnmount(() => {
  unmounted = true
  hostWindow.removeEventListener('message', onWindowMessage)
  iframeContentWindow.value = null
  detachIframeWheelRelay()
  themeObserver?.disconnect()
  onHtmlFrameLoad(tabId, null)
  releaseHtmlFrame(tabId, owner)
  saveScrollPosition()
})

// ── Theme sync ────────────────────────────────────────────────────────────────
// Reads current theme colors from the app's root CSS custom properties and posts
// them into the iframe via postMessage. The injected IframeScrollScript applies
// them to the document body so txt (and html) files use the app's color scheme.

function getThemeColors(): Record<string, string> {
  const style = document.documentElement.style
  return {
    bgPrimary: style.getPropertyValue('--bg-primary-custom').trim(),
    textPrimary: style.getPropertyValue('--text-primary-custom').trim(),
    textSecondary: style.getPropertyValue('--text-secondary-custom').trim(),
  }
}

function sendThemeToIframe() {
  if (!iframeRef.value?.contentWindow) return
  // isDark drives the frame document's color-scheme, so natively drawn UI
  // inside it (scrollbars, form-control popups) matches the app theme.
  iframeRef.value.contentWindow.postMessage(
    { type: 'htmlViewTheme', colors: getThemeColors(), isDark: isDarkTheme() },
    '*',
  )
}

// Watch for theme changes (the data-theme-preset attribute changes on root when
// the user switches theme) and push the new colors into the iframe.
let themeObserver: MutationObserver | null = null

function startThemeObserver() {
  themeObserver?.disconnect()
  themeObserver = new MutationObserver(sendThemeToIframe)
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme-preset', 'style'],
  })
}
</script>

<template>
  <div class="html-view-page">
    <div v-if="!src" class="html-state-message">
      <span>{{ $t('htmlView.noFileOpen') }}</span>
    </div>
    <div v-else style="position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column;">
      <!-- The page's iframe is drawn over this by HtmlFrameLayer (CSS anchor). -->
      <div class="html-frame-anchor" :style="`anchor-name: ${htmlFrameAnchorName(tabId)}`" />
      <div v-if="loading" class="html-overlay">
        <span>{{ $t('htmlView.loading') }}</span>
      </div>
      <div v-if="error" class="html-overlay html-overlay--error">
        <MessageBanner class="html-overlay-message" :message="error" :dismissible="false" />
        <button @click="retry">{{ $t('htmlView.retry') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.html-view-page {
  height: 100%;
  display: flex;
  flex-direction: column;
}
.html-frame-anchor {
  flex: 1;
  width: 100%;
}
.html-state-message {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-secondary);
  font-size: 14px;
}
.html-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  font-size: 14px;
  color: var(--text-secondary);
  background: color-mix(in srgb, var(--bg-primary) 85%, transparent);
}
.html-overlay--error {
  color: var(--text-primary);
}
.html-overlay-message {
  width: min(100% - 32px, 480px);
}
</style>
