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
  /** What must not be missed: a later banner waits until it was closed or had its time; an error is shown at once and this one comes back after it. */
  stays?: boolean
  /** The banner is over: closed by the user or shown its whole time (`isTold`), or gone before that (its window closed). */
  onEnd?: (isTold: boolean) => void
}

type Banner = { id: number; text: string; options: ToastOptions; window: Window }

// Shared singleton state — a single bottom banner rendered once at the app root
// (see ToastBanner.vue) and driven from anywhere via showToast().
const message = ref<string | null>(null)
const variant = ref<ToastVariant>('info')
const progress = ref<number | null>(null)
const onClick = shallowRef<(() => void) | null>(null)
/** The window the banner shows in: the one the reader is working in when it is raised. */
const targetWindow = shallowRef<Window>(window)

/** The banner on screen; one that was closed or replaced is never updated or closed by its old owner. */
let shown: Banner | null = null
/** Behind the banner on screen: those that stay, and the last of the rest (one replaces another, as on the screen) - no error, which is shown at once. */
let waiting: Banner[] = []
let lastId = 0
let timer: ReturnType<typeof setTimeout> | null = null

function clearTimer() {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
}

function show(banner: Banner) {
  const { duration = 3500, variant: v = 'info' } = banner.options
  clearTimer()
  shown = banner
  targetWindow.value = banner.window
  message.value = banner.text
  variant.value = v
  progress.value = banner.options.progress ?? null
  onClick.value = banner.options.onClick ?? null
  if (duration > 0) timer = setTimeout(() => end(true), duration)
}

function end(isTold: boolean) {
  const ended = shown
  clearTimer()
  shown = null
  message.value = null
  ended?.options.onEnd?.(isTold)
  const next = shown ? undefined : waiting.shift()
  if (next) show(next)
}

const isPassingError = (banner: Banner) => banner.options.variant === 'error' && !banner.options.stays

/** Show the global bottom banner. Replaces the one currently visible, unless that one stays. Returns its id, for updateToast / dismissToast. */
export function showToast(text: string, options: ToastOptions = {}): number {
  const banner: Banner = { id: ++lastId, text, options, window: activeHostWindow() }
  if (shown?.options.stays) {
    // told already, or about to be
    const same = options.stays && !options.onEnd ? [shown, ...waiting].find((other) => other.options.stays && other.text === text && other.window === banner.window) : undefined
    if (same) return same.id
    if (shown.window === banner.window && !isPassingError(banner)) {
      if (!options.stays) waiting = waiting.filter((other) => other.options.stays)
      waiting.push(banner)
      return banner.id
    }
    waiting.unshift(shown)      // an error does not wait, nor what another window's would hold up; it comes back after this one
  } else if (shown && isPassingError(shown) && options.stays && shown.window === banner.window) {
    waiting.push(banner)      // the error was not read yet
    return banner.id
  }
  show(banner)
  return banner.id
}

/** New text and percent for banner `id`, in place; nothing when it was closed or replaced meanwhile. */
export function updateToast(id: number, text: string, percent: number) {
  if (id === shown?.id) {
    message.value = text
    progress.value = percent
  }
  const later = waiting.find((banner) => banner.id === id)
  if (later) Object.assign(later, { text, options: { ...later.options, progress: percent } })
}

/** Hide the banner immediately; with an id, only that banner. Without one, the last that does not stay. */
export function dismissToast(id?: number) {
  const isMeant = (banner: Banner) => id === undefined ? !banner.options.stays : banner.id === id
  if (waiting.some(isMeant)) waiting = waiting.filter((banner) => !isMeant(banner))
  else if (shown && isMeant(shown)) end(false)
}

/** The user closes the banner on screen. */
export function closeToast() {
  end(true)
}

/** A window closes: its banners go with it. */
export function dropToastsOf(closing: Window) {
  const gone = waiting.filter((banner) => banner.window === closing)
  waiting = waiting.filter((banner) => banner.window !== closing)
  for (const banner of gone) banner.options.onEnd?.(false)
  if (shown?.window === closing) end(false)
}

/**
 * Composable accessor for the global toast banner.
 * `message`/`variant` are read by ToastBanner.vue; callers typically only need
 * `showToast` / `dismissToast`.
 */
export function useToast() {
  return { message, variant, progress, onClick, targetWindow, showToast, dismissToast, closeToast, dropToastsOf }
}
