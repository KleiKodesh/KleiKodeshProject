import { useHostResizeObserver } from '@/composables/useHostResizeObserver'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { computed, ref, type Ref } from 'vue'

/** The panel's share of the resize area while dragged: never thinner than this, never wider than half. */
export const SIDE_PANEL_MIN_FRACTION = 0.1
export const SIDE_PANEL_MAX_FRACTION = 0.5

/**
 * The reading pages' side panel (book view, FastDocView, PDF view). It is always a dropdown
 * from its toolbar button (SidePanel's overlay), never a column beside the text, so
 * `isOverlay` is always true. The inline column with its sash (fraction, drag handlers,
 * panelStyle) is still served for the pages that bind it, unused while no page is inline.
 *
 * `pageElement`: the page root (its width is `pageWidth`). `resizeArea`: the row holding panel + sash + content, the
 * whole that the fraction is of. `fraction`: optional storage for the width (null = the
 * panel's own CSS width) - a page that persists it passes its own ref.
 */
export function useSidePanelLayout(options: {
  pageElement: Ref<HTMLElement | null>
  resizeArea: Ref<HTMLElement | null>
  fraction?: Ref<number | null>
}) {
  const hostWindow = useHostWindow()
  const pageWidth = ref(hostWindow.innerWidth)
  useHostResizeObserver(options.pageElement, ([entry]) => {
    pageWidth.value = entry!.contentRect.width
  })
  const fraction = options.fraction ?? ref<number | null>(null)
  const isInline = computed(() => false)
  const isOverlay = computed(() => !isInline.value)

  const isDragging = ref(false)

  function onDividerPointerDown(event: PointerEvent) {
    isDragging.value = true
    ;(event.target as HTMLElement).setPointerCapture(event.pointerId)
  }
  function onResizePointerMove(event: PointerEvent) {
    const area = options.resizeArea.value
    if (!isDragging.value || !area) return
    const rect = area.getBoundingClientRect()
    fraction.value = Math.min(SIDE_PANEL_MAX_FRACTION, Math.max(SIDE_PANEL_MIN_FRACTION, (rect.right - event.clientX) / rect.width))
  }
  function onResizePointerUp() {
    isDragging.value = false
  }

  /** The inline panel's width style (none until the reader drags the sash; a dragged width lifts the panel's 30% default cap). */
  const panelStyle = computed(() => (fraction.value !== null ? { width: `${fraction.value * 100}%`, maxWidth: 'none' } : undefined))

  return { pageWidth, isInline, isOverlay, fraction, isDragging, panelStyle, onDividerPointerDown, onResizePointerMove, onResizePointerUp }
}
