import { ref, computed, nextTick, watch, type Ref } from 'vue'
import { useEventListener, unrefElement, type MaybeElementRef } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useSettingsStore } from '@/stores/settingsStore'
import { anyContextMenuOpen } from '@/composables/openContextMenus'

/** Marks a container that has its own selection toolbar; the app-wide fallback stays out of it. */
export const SELECTION_TOOLBAR_OWNER_ATTRIBUTE = 'data-selection-toolbar'

const VIEWPORT_MARGIN_PX = 4
// Touch: the selection counts as settled after this long without change.
const TOUCH_SETTLE_MS = 400
// Touch: a press that moves less than this is a tap.
const TAP_SLOP_PX = 10
const TAP_MAX_MS = 300

// Keys that end a keyboard selection (Shift+arrows, Shift+Home/End, Ctrl+A).
const SELECTION_KEYS = new Set(['Shift', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'a', 'A'])

/**
 * The dot at the text selection's starting corner (SelectionToolbar.vue): shows when a mouse or keyboard
 * selection ends inside `container`, hides when the selection collapses, on scroll, Escape,
 * a press outside the dot, or when a right-click menu opens.
 *
 * `container` null = the app-wide fallback: any page selection outside a container that has its
 * own toolbar, outside editable fields.
 */
export function useSelectionToolbar(options: {
  container: MaybeElementRef | null
  toolbar: Ref<HTMLElement | null>
  /** True = do not show now (e.g. the view is in an editing mode). */
  isBlocked?: () => boolean
  /** Runs right before the bar shows, e.g. to build items for this selection. */
  prepare?: () => void
  /** A touch tap inside the selection (client coordinates); the selection is already restored. */
  onSelectionTap?: (clientX: number, clientY: number) => void
}) {
  const hostWindow = useHostWindow()
  const settings = useSettingsStore()
  const visible = ref(false)
  const placed = ref(false)
  const left = ref(0)
  const top = ref(0)
  let savedRange: Range | null = null

  const style = computed(() => ({
    left: `${left.value}px`,
    top: `${top.value}px`,
    visibility: placed.value ? ('visible' as const) : ('hidden' as const),
  }))

  function containerElement(): HTMLElement | null {
    return options.container ? ((unrefElement(options.container) as HTMLElement | null | undefined) ?? null) : null
  }

  // A view with its own toolbar marks its container, so the fallback leaves it alone.
  if (options.container) {
    watch(containerElement, (element, previous) => {
      previous?.removeAttribute(SELECTION_TOOLBAR_OWNER_ATTRIBUTE)
      element?.setAttribute(SELECTION_TOOLBAR_OWNER_ATTRIBUTE, '')
    }, { immediate: true, flush: 'post' })
  }

  /** The current selection's range when this bar serves it, else null. */
  function servedRange(): Range | null {
    const selection = hostWindow.getSelection()
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
    if (!selection.toString().trim()) return null
    const range = selection.getRangeAt(0)
    const node = range.commonAncestorContainer
    const element = node instanceof Element ? node : node.parentElement
    if (!element) return null
    if (options.container) {
      const container = containerElement()
      return container && container.contains(node) ? range : null
    }
    if (element.closest(`[${SELECTION_TOOLBAR_OWNER_ATTRIBUTE}], input, textarea, select, [contenteditable]:not([contenteditable="false"])`)) return null
    return range
  }

  function hide(): void {
    visible.value = false
    placed.value = false
  }

  async function showForSelection(): Promise<void> {
    if (!settings.selectionToolbarEnabled || anyContextMenuOpen.value || options.isBlocked?.()) return hide()
    const range = servedRange()
    if (!range) return hide()
    const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0)
    if (rects.length === 0) return hide()
    // A selection scrolled wholly out of view gets no bar.
    if (rects.every((rect) => rect.bottom < 0 || rect.top > hostWindow.innerHeight)) return hide()
    savedRange = range.cloneRange()
    options.prepare?.()
    placed.value = false
    visible.value = true
    await nextTick()
    const bar = options.toolbar.value
    if (!bar) return
    const { width, height } = bar.getBoundingClientRect()
    // A dot on the top corner where the selection starts: the right in Hebrew, the left in English.
    const firstRect = rects.reduce((best, rect) => (rect.top < best.top ? rect : best))
    const firstLine = rects.filter((rect) => rect.top < firstRect.bottom)
    const startNode = range.startContainer
    const startElement = startNode instanceof Element ? startNode : startNode.parentElement
    const rtl = !!startElement && hostWindow.getComputedStyle(startElement).direction === 'rtl'
    const corner = rtl ? Math.max(...firstLine.map((rect) => rect.right)) : Math.min(...firstLine.map((rect) => rect.left))
    const maxLeft = hostWindow.innerWidth - VIEWPORT_MARGIN_PX - width
    const maxTop = hostWindow.innerHeight - VIEWPORT_MARGIN_PX - height
    left.value = Math.max(VIEWPORT_MARGIN_PX, Math.min(corner - width / 2, maxLeft))
    top.value = Math.max(VIEWPORT_MARGIN_PX, Math.min(firstRect.top - height * 0.75, maxTop))
    placed.value = true
  }

  function isInsideBar(target: EventTarget | null): boolean {
    return target instanceof Node && !!options.toolbar.value?.contains(target)
  }

  // The selection is final once the button is released (one frame later in every engine).
  useEventListener(hostWindow.document, 'mouseup', (event: MouseEvent) => {
    if (event.button !== 0 || isInsideBar(event.target)) return
    hostWindow.requestAnimationFrame(() => void showForSelection())
  })
  useEventListener(hostWindow.document, 'keyup', (event: KeyboardEvent) => {
    if (SELECTION_KEYS.has(event.key)) void showForSelection()
  })
  useEventListener(hostWindow.document, 'keydown', (event: KeyboardEvent) => {
    if (event.key === 'Escape' && visible.value) hide()
  })
  // Touch selects with long-press and handles: no mouseup, so the bar follows the selection once it settles.
  let lastPointerType = 'mouse'
  let touchSettleTimer: number | undefined
  useEventListener(hostWindow.document, 'selectionchange', () => {
    if (lastPointerType === 'touch') {
      hostWindow.clearTimeout(touchSettleTimer)
      touchSettleTimer = hostWindow.setTimeout(() => void showForSelection(), TOUCH_SETTLE_MS)
    }
    if (!visible.value) return
    const selection = hostWindow.getSelection()
    if (!selection || selection.isCollapsed) hide()
  })

  // A tap inside the selection opens the menu (touch has no right-click).
  let tapStart: { x: number; y: number; time: number; range: Range } | null = null
  useEventListener(hostWindow.document, 'pointerdown', (event: PointerEvent) => {
    lastPointerType = event.pointerType
    tapStart = null
    // Only the current selection this bar serves; a press on the button is the button's own.
    const range = event.pointerType === 'touch' && options.onSelectionTap && !isInsideBar(event.target) ? servedRange() : null
    const { clientX: x, clientY: y } = event
    if (range && Array.from(range.getClientRects()).some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) {
      tapStart = { x, y, time: event.timeStamp, range: range.cloneRange() }
    }
    if (visible.value && !isInsideBar(event.target)) hide()
  }, { capture: true })
  useEventListener(hostWindow.document, 'pointerup', (event: PointerEvent) => {
    const start = tapStart
    tapStart = null
    if (!start || event.pointerType !== 'touch') return
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > TAP_SLOP_PX) return
    // A long press starts a new selection or grabs a handle: not a tap.
    if (event.timeStamp - start.time > TAP_MAX_MS) return
    hostWindow.clearTimeout(touchSettleTimer)
    savedRange = start.range
    // The tap may collapse the selection one frame later: put it back, then open.
    hostWindow.requestAnimationFrame(() => {
      restoreSelection()
      options.onSelectionTap?.(event.clientX, event.clientY)
    })
  }, { capture: true })
  useEventListener(hostWindow.document, 'scroll', () => { if (visible.value) hide() }, { capture: true, passive: true })
  useEventListener(hostWindow.document, 'contextmenu', () => { if (visible.value) hide() }, { capture: true })
  // Any context menu open anywhere (right-click, keyboard, a view's own trigger) hides the bar.
  watch(anyContextMenuOpen, (open) => { if (open) hide() })

  /** Puts back the selection the bar was shown for, so an action reads exactly that text. */
  function restoreSelection(): void {
    if (!savedRange) return
    const selection = hostWindow.getSelection()
    if (!selection) return
    selection.removeAllRanges()
    selection.addRange(savedRange)
  }

  return { visible, style, show: showForSelection, hide, restoreSelection }
}
