/**
 * The pictures in the tab strip's hover card, as Chromium keeps them (thumbnail_tab_helper.cc): one small
 * picture a tab, in memory only, gone with the tab or once it shows another page.
 *
 * Chromium copies a tab's picture as it goes to the background (CaptureThumbnailOnTabBackgrounded). Here the
 * page itself is what switches, and by the time the host could copy the window the next tab is already drawn;
 * waiting for the copy would hold up the switch. So the tab in front is pictured shortly BEFORE it can be left:
 * when the pointer enters the strip, and once the page rests after it was used.
 */
import { onScopeDispose, shallowReactive, watch, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import type { HostWindow } from '@/composables/detachedWindow/hostWindow'
import { useTabStore, type Tab } from '@/stores/tabStore'
import { captureTabPreview } from '@/webview-host/bridge'
import { logged } from '@/utils/errorLog'

export interface TabPreview {
  image: string
  /** Width / height of what was pictured. */
  ratio: number
  /** What the tab showed (pageOf): another page has no picture yet. */
  page: string
}

const previews = shallowReactive(new Map<string, TabPreview>())

/** tab_style.cc GetPreviewImageSize (the card's picture), and thumbnail_tab_helper.cc GetMinimumThumbnailSize / kMinThumbnailScaleFactor. */
export const PREVIEW_WIDTH = 256
export const PREVIEW_HEIGHT = 144
const MIN_HEIGHT = 175
const MIN_SCALE = 1.5
/** The page rests: this long after the last key, press, wheel or scroll in it. */
const REST_MS = 1000

function pageOf(tab: Tab): string {
  return [tab.route, tab.bookId, tab.localFilePath, tab.localFileHbBookId, tab.webUrl, tab.widgetId, tab.searchQuery].join('|')
}

/** The size to keep: the smallest that fills the card, never enlarged (GetInitialCaptureInfo). */
export function previewSize(width: number, height: number, pixelRatio: number): { width: number; height: number } {
  const scale = Math.max(pixelRatio, MIN_SCALE)
  const shrink = Math.max(1, Math.min((width * pixelRatio) / (PREVIEW_WIDTH * scale), (height * pixelRatio) / (MIN_HEIGHT * scale)))
  return { width: Math.ceil((width * pixelRatio) / shrink), height: Math.ceil((height * pixelRatio) / shrink) }
}

export function useTabPreviewCapture(options: {
  windowKey: string
  hostWindow: HostWindow
  stripEl: Ref<HTMLElement | null>
  /** The hover card, a menu or the tab list lies over the page: no picture until it is gone. */
  covered: () => boolean
}) {
  const { windowKey, hostWindow, stripEl, covered } = options
  const tabStore = useTabStore()
  let restTimer = 0
  let capturing = false
  /** A picture was due while something covered the page. */
  let due = false

  function activeTab(): Tab | undefined {
    const id = tabStore.activeIdIn(windowKey)
    return tabStore.tabs.find((tab) => tab.id === id)
  }

  function capture() {
    const tab = activeTab()
    const content = stripEl.value?.parentElement?.querySelector('.app-shell-content')
    if (covered()) {
      due = true
      return
    }
    if (!tab || !content || capturing || hostWindow.document.visibilityState !== 'visible') return
    const box = content.getBoundingClientRect()
    if (box.width < 1 || box.height < 1) return
    const { innerWidth, innerHeight } = hostWindow
    const area = { x: box.left / innerWidth, y: box.top / innerHeight, w: box.width / innerWidth, h: box.height / innerHeight }
    const size = previewSize(box.width, box.height, hostWindow.devicePixelRatio)
    const page = pageOf(tab)
    capturing = true
    captureTabPreview(windowKey, area, size.width, size.height)
      .then((image) => {
        // Switched, navigated or covered meanwhile: the picture may show something else.
        const now = activeTab()
        if (now?.id !== tab.id || pageOf(now) !== page) return
        if (covered()) due = true
        else if (image) previews.set(tab.id, { image, ratio: box.width / box.height, page })
      })
      .catch(logged('tabPreviews: capture'))
      .finally(() => { capturing = false })
  }

  function used() {
    window.clearTimeout(restTimer)
    restTimer = window.setTimeout(capture, REST_MS)
  }
  watch(covered, (now) => {
    if (now || !due) return
    due = false
    used()
  })
  useEventListener(hostWindow, ['keyup', 'pointerup', 'wheel', 'scroll'], used, { capture: true, passive: true })
  watch(() => { const tab = activeTab(); return tab && `${tab.id}|${pageOf(tab)}` }, used, { immediate: true })

  // A closed tab's picture goes with it.
  watch(() => tabStore.tabs.map((tab) => tab.id).join('|'), () => {
    const open = new Set(tabStore.tabs.map((tab) => tab.id))
    for (const id of previews.keys()) if (!open.has(id)) previews.delete(id)
  })
  onScopeDispose(() => window.clearTimeout(restTimer))

  return {
    capture,
    of(tab: Tab): TabPreview | undefined {
      const preview = previews.get(tab.id)
      return preview?.page === pageOf(tab) ? preview : undefined
    },
  }
}
