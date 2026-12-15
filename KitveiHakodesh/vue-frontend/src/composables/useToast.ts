import { ref, shallowRef } from 'vue'
import { activeHostWindow } from '@/composables/detachedWindow/hostWindow'

export type ToastVariant = 'info' | 'success' | 'error'

export type ToastOptions = {
  /** Milliseconds before the banner auto-dismisses. Pass 0 to keep it until dismissed manually. */
  duration?: number
  /** Accent style of the banner. */
  variant?: ToastVariant
  /** Percent done (0-100): the banner shows a progress bar and the number. Moved on by updateToast. */
  progress?: number
  /** What a click on the banner does (it closes too). Such a banner has its own close button. */
  onClick?: () => void
}

// Shared singleton state — a single bottom banner rendered once at the app root
// (see ToastBanner.vue) and driven from anywhere via showToast().
const message = ref<string | null>(null)
const variant = ref<ToastVariant>('info')
const progress = ref<number | null>(null)
const onClick = shallowRef<(() => void) | null>(null)
/** The banner on screen; a banner that was closed or replaced is never updated or closed by its old owner. */
let currentToastId = 0
/** The window the banner shows in: the one the reader is working in when it is raised. */
const targetWindow = shallowRef<Window>(window)

let timer: ReturnType<typeof setTimeout> | null = null

function clearTimer() {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
}

/** Show the global bottom banner. Replaces any banner currently visible. Returns its id, for updateToast / dismissToast. */
export function showToast(text: string, options: ToastOptions = {}): number {
  const { duration = 3500, variant: v = 'info' } = options
  clearTimer()
  targetWindow.value = activeHostWindow()
  message.value = text
  variant.value = v
  progress.value = options.progress ?? null
  onClick.value = options.onClick ?? null
  if (duration > 0) {
    timer = setTimeout(() => {
      message.value = null
    }, duration)
  }
  return ++currentToastId
}

/** New text and percent for banner `id`, in place; nothing when it was closed or replaced meanwhile. */
export function updateToast(id: number, text: string, percent: number) {
  if (id !== currentToastId || message.value === null) return
  message.value = text
  progress.value = percent
}

/** Hide the banner immediately; with an id, only when that banner is the one on screen. */
export function dismissToast(id?: number) {
  if (id !== undefined && id !== currentToastId) return
  clearTimer()
  message.value = null
}

/**
 * Composable accessor for the global toast banner.
 * `message`/`variant` are read by ToastBanner.vue; callers typically only need
 * `showToast` / `dismissToast`.
 */
export function useToast() {
  return { message, variant, progress, onClick, targetWindow, showToast, dismissToast }
}
