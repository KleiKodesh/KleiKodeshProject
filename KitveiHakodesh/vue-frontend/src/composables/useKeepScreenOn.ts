import { isFromWebsiteFrame } from '@/features/websites/websiteFrameSource'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { activeHostWindow, allHostWindows, onDetachedWindowOpened, type HostWindow } from '@/composables/detachedWindow/hostWindow'
import { useIntervalFn } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import { isWindowFullscreen } from '@/utils/isWindowFullscreen'
import { logged } from '@/utils/errorLog'

/** Tabs that count as "reading" for the 'reading' mode. */
const READING_ROUTES = new Set(['/book-view', '/fast-doc-view', '/pdf-view', '/html-view'])

/** What counts as the reader still being there. */
const ACTIVITY_EVENTS = ['keydown', 'pointerdown', 'wheel', 'scroll'] as const

/** How often idleness is re-checked and a refused lock is retried. */
const CHECK_INTERVAL_MS = 30_000

/**
 * Holds the screen awake (Screen Wake Lock API) per the keep-screen-on settings.
 * Mounted once, in App.vue.
 *
 * The desktop app's own window is a hidden page host: its document is never visible (the browser refuses
 * a wake lock for it) and never sees the reader. So visibility, size, fullscreen and the lock itself come
 * from the window the reader works in (activeHostWindow), and activity is listened for in every host window.
 *
 * The lock is held exactly while `wanted` is true AND the page is visible: the browser
 * drops it by itself when the page is hidden and refuses a request made while hidden, so
 * every change of either one goes through `syncWakeLock`, which asks again or lets go.
 */
export function useKeepScreenOn() {
  const settings = useSettingsStore()
  const { keepScreenOnMode, keepScreenOnIdleMinutes, keepScreenOnUntil } = storeToRefs(settings)
  const tabStore = useTabStore()
  const bookViewStore = useBookViewStore()

  // The window the reader works in, and what is read from it. Re-read (resync) when a window gains
  // focus, resizes (F11 changes the size, nothing else tells us), changes visibility, opens, or on
  // the periodic check - a closed window sends nothing.
  let activeWindow: HostWindow = activeHostWindow()
  const visibility = ref<DocumentVisibilityState>(activeWindow.document.visibilityState)
  // Live: the host's full-screen report (desktop app) can land after the resize that ran resync().
  const isFullscreen = computed(() => isWindowFullscreen(tabStore.focusedWindow))
  watch(isFullscreen, () => void syncWakeLock())
  function resync() {
    activeWindow = activeHostWindow()
    visibility.value = activeWindow.document.visibilityState
    void syncWakeLock()
  }

  const isReading = computed(() => {
    return READING_ROUTES.has(tabStore.activeTab.route)
  })

  // Idle limit. The last-activity time is a plain variable on purpose: it is written on
  // every scroll and wheel event, and nothing may re-run per event. Only the idle flag
  // is reactive, and it flips at most once per idle period.
  let lastActivityAt = Date.now()
  const isIdle = ref(false)
  function markActive() {
    lastActivityAt = Date.now()
    if (isIdle.value) isIdle.value = false
  }
  function checkIdle() {
    const minutes = keepScreenOnIdleMinutes.value
    isIdle.value = minutes > 0 && Date.now() - lastActivityAt > minutes * 60_000
  }
  // PDFs and HTML files live in iframes, and events inside an iframe never reach this
  // window. A frame we can reach (the PDF viewer) gets the same listeners when it loads -
  // they die with its document, so there is nothing to remove. A frame we cannot reach
  // reports its scrolling and keys by message (the host's injected frame script).
  function onFrameLoad(e: Event) {
    if (!(e.target instanceof HTMLIFrameElement)) return
    let frameDocument: Document | null = null
    try { frameDocument = e.target.contentDocument } catch { /* cross-origin */ }
    if (!frameDocument) return
    for (const type of ACTIVITY_EVENTS)
      frameDocument.addEventListener(type, markActive, { capture: true, passive: true })
  }
  function onFrameMessage(e: MessageEvent) {
    // A Torah website's frame cannot keep the screen awake by posting messages.
    if (isFromWebsiteFrame(e.source)) return
    const type = e.data?.type
    if (type === 'htmlViewScroll' || type === 'iframeKeydown') markActive()
  }

  // Every host window: the app's own, every extra app window / pop-out open now and those opened later.
  // Their listeners die with their window, and the app's own lives as long as the app.
  function listenIn(host: HostWindow) {
    for (const type of ACTIVITY_EVENTS)
      host.addEventListener(type, markActive, { capture: true, passive: true })
    host.document.addEventListener('load', onFrameLoad, { capture: true })
    host.addEventListener('message', onFrameMessage)
    for (const type of ['focus', 'resize'] as const) host.addEventListener(type, resync)
    host.document.addEventListener('visibilitychange', resync)
  }
  for (const host of allHostWindows()) listenIn(host)
  onScopeDispose(onDetachedWindowOpened((detached) => {
    listenIn(detached)
    resync()
  }))

  /** The "for N minutes" time is up: the usual mode takes over (up to one check interval late). */
  function checkUntil() {
    if (keepScreenOnUntil.value !== null && Date.now() >= keepScreenOnUntil.value) keepScreenOnUntil.value = null
  }

  const wanted = computed(() => {
    // "Right now" goes over the mode and the idle limit.
    if (keepScreenOnUntil.value !== null) return true
    if (isIdle.value) return false
    switch (keepScreenOnMode.value) {
      case 'always': return true
      case 'reading': return isReading.value
      case 'fullscreen': return isFullscreen.value
      default: return false
    }
  })

  let heldLock: WakeLockSentinel | null = null
  let heldIn: HostWindow | null = null
  let isRequesting = false
  const shouldHold = () => wanted.value && visibility.value === 'visible'

  async function syncWakeLock() {
    if (!('wakeLock' in activeWindow.navigator)) return
    // The reader moved to another window: a lock belongs to the window that asked for it.
    if (heldLock && heldIn !== activeWindow) {
      const old = heldLock
      heldLock = null
      if (!old.released) await old.release().catch(logged('useKeepScreenOn: old.release'))
    }
    if (!shouldHold()) {
      const lock = heldLock
      heldLock = null
      if (lock && !lock.released) await lock.release().catch(logged('useKeepScreenOn: lock.release'))
      return
    }
    if (heldLock || isRequesting) return
    isRequesting = true
    const requestWindow = activeWindow
    try {
      const lock = await requestWindow.navigator.wakeLock.request('screen')
      // The browser lets go by itself when the page is hidden.
      lock.addEventListener('release', () => { if (heldLock === lock) heldLock = null })
      heldLock = lock
      heldIn = requestWindow
    } catch {
      // Refused (page not visible yet, battery saver). The next check asks again.
    } finally {
      isRequesting = false
    }
    // The answer may have changed while the request was in flight.
    if (!shouldHold()) void syncWakeLock()
  }

  watch([wanted, visibility], syncWakeLock, { immediate: true })
  // The reader moved to another app window (tabStore knows before the window's focus event arrives).
  watch(() => tabStore.focusedWindow, resync)
  watch(keepScreenOnIdleMinutes, checkIdle)
  useIntervalFn(() => {
    checkIdle()
    checkUntil()
    resync()
  }, CHECK_INTERVAL_MS)
}
