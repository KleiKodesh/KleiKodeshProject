import { nextTick, onScopeDispose, ref, watch, type Ref } from 'vue'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { useTabStore, type Tab } from '@/stores/tabStore'
import { hasNativeChromeTabs, reportStripLayout, reportTabDrag } from '@/webview-host/bridge'
import type { HostWindow } from '@/composables/detachedWindow/hostWindow'

/** How far the pointer travels before a press becomes a drag (CSS px). */
const DRAG_START = 5
/** How far above / below the strip the tab may go before it leaves the strip (CSS px). */
const DETACH = 36

/**
 * Dragging the page strip's tabs:
 *   along the strip      -> the tab moves among this window's tabs, live (tabStore.reorderTab)
 *   off the strip        -> the host floats it and places it on release (ScreenDocking: another
 *                           window's strip, beside a window, a screen half, a new window), every
 *                           step reported through reportTabDrag; Escape gives it up
 *   back onto the strip  -> it moves along the strip again
 * The pointer is captured by the strip itself (`stripEl`), never the tab: the tabs move in the
 * DOM while reordering and a moved element loses its capture.
 *
 * It also keeps the host told where this strip's tabs are (reportStripLayout), for a tab
 * dropped onto it from another window.
 */
export function useStripTabDrag(options: {
  windowKey: string
  hostWindow: HostWindow
  stripEl: Ref<HTMLElement | null>
  tabsEl: Ref<HTMLElement | null>
  tabs: Ref<Tab[]>
}) {
  const { windowKey, hostWindow, stripEl, tabsEl, tabs } = options
  const tabStore = useTabStore()

  let pointerId = -1
  let tabId = ''
  let startX = 0
  let startY = 0
  let dragging = false
  let outside = false
  let movedFrame = 0
  /** The dragged tab's layout position (offsetLeft) when the drag began. */
  let startLeft = 0
  let lastClientX = 0
  let startScroll = 0

  /** The tab being dragged ('' when none): the strip lets it follow the pointer. */
  const draggingId = ref('')
  /** How far the dragged tab is drawn from its slot (CSS px, physical x). */
  const dragX = ref(0)

  function tabElement(id: string): HTMLElement | undefined {
    return tabElements().find((el) => el.dataset.tabId === id)
  }

  /** Keeps the dragged tab under the pointer, measured from its current slot, inside the strip. */
  function followPointer() {
    const el = tabElement(tabId)
    const box = tabsEl.value
    if (!el || !box || !draggingId.value) return
    const slot = el.offsetLeft
    // Bounds = the tabs' own extent (an overflowing RTL strip has negative offsets); a scroll
    // during the drag moves the slots under the pointer, so it counts too.
    const all = tabElements()
    const lo = Math.min(...all.map((t) => t.offsetLeft))
    const hi = Math.max(...all.map((t) => t.offsetLeft + t.offsetWidth)) - el.offsetWidth
    const left = Math.min(Math.max(startLeft + (lastClientX - startX) + (box.scrollLeft - startScroll), lo), hi)
    dragX.value = left - slot
  }

  function isRtl(): boolean {
    return !!tabsEl.value && hostWindow.getComputedStyle(tabsEl.value).direction === 'rtl'
  }

  function tabElements(): HTMLElement[] {
    // A closed tab stays in the DOM while it shrinks away: not a tab any more.
    return tabsEl.value ? [...tabsEl.value.querySelectorAll<HTMLElement>('[data-tab-id]:not(.app-tab-leave-active)')] : []
  }

  /** Called from a tab's pointerdown (left button). */
  function begin(event: PointerEvent, tab: Tab) {
    if (event.button !== 0 || !stripEl.value) return
    pointerId = event.pointerId
    tabId = tab.id
    startX = event.clientX
    startY = event.clientY
    dragging = false
    outside = false
    startLeft = tabElement(tab.id)?.offsetLeft ?? 0
    startScroll = tabsEl.value?.scrollLeft ?? 0
    stripEl.value.setPointerCapture(pointerId)
  }

  function isOffStrip(event: PointerEvent): boolean {
    // No other window to carry the tab to: it only moves along the strip.
    if (!hasNativeChromeTabs) return false
    const strip = stripEl.value?.getBoundingClientRect()
    if (!strip) return false
    return event.clientY < strip.top - DETACH || event.clientY > strip.bottom + DETACH
      || event.clientX < 0 || event.clientX >= hostWindow.innerWidth
  }

  /** Where among this window's tabs the pointer is: the number of other tabs it has passed. */
  function positionAt(clientX: number): number {
    const rtl = isRtl()
    let passed = 0
    for (const el of tabElements()) {
      if (el.dataset.tabId === tabId) continue
      const r = el.getBoundingClientRect()
      const mid = r.left + r.width / 2
      if (rtl ? clientX < mid : clientX > mid) passed++
    }
    return passed
  }

  function onMove(event: PointerEvent) {
    if (event.pointerId !== pointerId) return
    if (!dragging) {
      if (Math.abs(event.clientX - startX) < DRAG_START && Math.abs(event.clientY - startY) < DRAG_START) return
      dragging = true
      draggingId.value = tabId
    }
    lastClientX = event.clientX
    if (isOffStrip(event)) {
      if (!outside) {
        outside = true
        reportTabDrag(windowKey, tabId, 'started')
      } else if (!movedFrame) {
        // One step per frame is all the floating tab can show.
        movedFrame = hostWindow.requestAnimationFrame(() => {
          movedFrame = 0
          if (outside) reportTabDrag(windowKey, tabId, 'moved')
        })
      }
      return
    }
    if (outside) {
      outside = false
      reportTabDrag(windowKey, tabId, 'returned')
    }
    tabStore.reorderTab(tabId, positionAt(event.clientX))
    followPointer()
    // The slot moves when the reorder renders: measure again then.
    void nextTick(followPointer)
  }

  function finish(phase: 'dropped' | 'cancelled' | null) {
    if (pointerId < 0) return
    if (outside && phase) reportTabDrag(windowKey, tabId, phase)
    if (movedFrame) hostWindow.cancelAnimationFrame(movedFrame)
    movedFrame = 0
    const id = pointerId
    // Cleared first: releasing the capture raises lostpointercapture, which must find no drag.
    pointerId = -1
    const el = stripEl.value
    if (el?.hasPointerCapture(id)) el.releasePointerCapture(id)
    dragging = false
    outside = false
    // Dropped: the tab glides from where it is drawn into its slot (the strip's transition).
    draggingId.value = ''
    dragX.value = 0
  }

  useEventListener(stripEl, 'pointermove', onMove)
  useEventListener(stripEl, 'pointerup', (e: PointerEvent) => { if (e.pointerId === pointerId) finish('dropped') })
  useEventListener(stripEl, 'pointercancel', (e: PointerEvent) => { if (e.pointerId === pointerId) finish('cancelled') })
  useEventListener(stripEl, 'lostpointercapture', (e: PointerEvent) => { if (e.pointerId === pointerId) finish('cancelled') })
  useEventListener(hostWindow, 'keydown', (e: KeyboardEvent) => {
    if (pointerId >= 0 && outside && e.code === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      finish('cancelled')
    }
  }, { capture: true })
  onScopeDispose(() => finish('cancelled'))

  // ── Where this strip's tabs are, for tabs dropped onto it ──────────────────────

  let layoutFrame = 0
  function sendLayout() {
    if (layoutFrame) return
    layoutFrame = hostWindow.requestAnimationFrame(() => {
      layoutFrame = 0
      const mids = tabElements().map((el) => {
        const r = el.getBoundingClientRect()
        // Device pixels: what the host compares with, whatever the zoom and screen scale.
        return Math.round((r.left + r.width / 2) * (hostWindow.devicePixelRatio || 1))
      })
      reportStripLayout(windowKey, mids, isRtl())
    })
  }
  watch(tabs, sendLayout, { flush: 'post', immediate: true })
  useResizeObserver(tabsEl, sendLayout)
  useEventListener(tabsEl, 'scroll', sendLayout, { passive: true })
  // A zoom, another screen's scale or a new window width moves the tabs without resizing their row.
  useEventListener(hostWindow, 'resize', sendLayout)
  onScopeDispose(() => { if (layoutFrame) hostWindow.cancelAnimationFrame(layoutFrame) })

  return { begin, draggingId, dragX, sendLayout }
}
