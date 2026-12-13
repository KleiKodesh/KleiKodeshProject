import { useEventListener } from '@vueuse/core'
import type { Ref } from 'vue'

export const ZOOM_CONFIG = {
  MIN: 50,
  MAX: 400,
  DEFAULT: 100,
  /** Step used for discrete zoom inputs: toolbar buttons and keyboard Ctrl+±. */
  STEP: 2,
  WHEEL_SENSITIVITY: 1,
  PINCH_SENSITIVITY: 2,
} as const

/** The most one wheel event may change the zoom (percentage points): a mouse notch is one comfortable step. */
const WHEEL_MAX_STEP = 10

/** The lowest zoom of a paged view (whole pages, many at once): lower than the text views' (the paged view's own floor is 10 %). */
export const PAGES_ZOOM_MIN = 10

export function calculateZoom(current: number, delta: number, min: number = ZOOM_CONFIG.MIN): number {
  return Math.max(min, Math.min(ZOOM_CONFIG.MAX, current + delta))
}

export function zoomIn(currentZoom: number, min: number = ZOOM_CONFIG.MIN): number {
  return calculateZoom(currentZoom, ZOOM_CONFIG.STEP, min)
}

export function zoomOut(currentZoom: number, min: number = ZOOM_CONFIG.MIN): number {
  return calculateZoom(currentZoom, -ZOOM_CONFIG.STEP, min)
}

export function resetZoom(): number {
  return ZOOM_CONFIG.DEFAULT
}

export interface ZoomHandlerOptions {
  zoom: Ref<number>
  target?: Ref<HTMLElement | undefined | null> | HTMLElement | Document | Window
  enabled?: Ref<boolean> | boolean
  /** Set to false to skip attaching the keyboard (Ctrl+±/0) handler. Defaults to true. */
  keyboard?: boolean
  /** The lowest zoom (default ZOOM_CONFIG.MIN); a ref follows the view. */
  min?: Ref<number> | number
  /** Percentage points per wheel-delta unit (default ZOOM_CONFIG.WHEEL_SENSITIVITY). */
  wheelSensitivity?: number
}

export function useZoomHandler(options: ZoomHandlerOptions) {
  const { zoom, target = window, enabled = true, keyboard = true } = options
  const lowest = () => (options.min === undefined ? ZOOM_CONFIG.MIN : typeof options.min === 'number' ? options.min : options.min.value)

  let initialDistance = 0
  let initialZoom = 0

  function isEnabled() {
    return typeof enabled === 'boolean' ? enabled : enabled.value
  }

  function getTouchDistance(t1: Touch, t2: Touch): number {
    const dx = t1.clientX - t2.clientX
    const dy = t1.clientY - t2.clientY
    return Math.sqrt(dx * dx + dy * dy)
  }

  useEventListener(target, 'keydown', (event: KeyboardEvent) => {
    if (!keyboard || !isEnabled()) return
    const ctrl = event.ctrlKey || event.metaKey
    if (ctrl && (event.code === 'Equal' || event.code === 'NumpadAdd')) {
      event.preventDefault()
      zoom.value = zoomIn(zoom.value)
    } else if (ctrl && (event.code === 'Minus' || event.code === 'NumpadSubtract')) {
      event.preventDefault()
      zoom.value = zoomOut(zoom.value, lowest())
    } else if (ctrl && (event.code === 'Digit0' || event.code === 'Numpad0')) {
      event.preventDefault()
      zoom.value = resetZoom()
    }
  })

  useEventListener(
    target,
    'wheel',
    (event: WheelEvent) => {
      if (!isEnabled() || !(event.ctrlKey || event.metaKey)) return
      event.preventDefault()
      // A mouse-wheel notch reports deltaY 100 (a pinch only about 4), which jumped the zoom by 100 points:
      // lines/pages are converted to pixels and one event moves the zoom by at most WHEEL_MAX_STEP.
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1)
      const step = -pixels * (options.wheelSensitivity ?? ZOOM_CONFIG.WHEEL_SENSITIVITY)
      zoom.value = calculateZoom(zoom.value, Math.max(-WHEEL_MAX_STEP, Math.min(WHEEL_MAX_STEP, step)), lowest())
    },
    { passive: false },
  )

  useEventListener(
    target,
    'touchstart',
    (event: TouchEvent) => {
      if (!isEnabled() || event.touches.length !== 2) return
      event.preventDefault()
      const [t1, t2] = [event.touches[0]!, event.touches[1]!]
      initialDistance = getTouchDistance(t1, t2)
      initialZoom = zoom.value
    },
    { passive: false },
  )

  useEventListener(
    target,
    'touchmove',
    (event: TouchEvent) => {
      if (!isEnabled() || event.touches.length !== 2 || initialDistance === 0) return
      event.preventDefault()
      const [t1, t2] = [event.touches[0]!, event.touches[1]!]
      const delta = (getTouchDistance(t1, t2) - initialDistance) * ZOOM_CONFIG.PINCH_SENSITIVITY
      zoom.value = calculateZoom(initialZoom, delta, lowest())
    },
    { passive: false },
  )

  useEventListener(target, 'touchend', (event: TouchEvent) => {
    if (event.touches.length < 2) {
      initialDistance = 0
      initialZoom = 0
    }
  })
}
