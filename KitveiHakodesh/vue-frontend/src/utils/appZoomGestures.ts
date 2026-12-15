import { getActivePinia } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import { hasAppZoom } from '@/webview-host/bridge'

/** The settings page's app zoom range and step (SettingsPageThemeAndApplicationSection's slider). */
const APP_ZOOM_MIN = 0.5
const APP_ZOOM_MAX = 1.5
const APP_ZOOM_STEP = 0.05
/** App zoom per wheel pixel: a mouse notch (100 px) is one step, a trackpad pinch moves smoothly. */
const APP_ZOOM_PER_WHEEL_PIXEL = APP_ZOOM_STEP / 100

function setAppZoom(next: number): void {
  const settings = useSettingsStore()
  settings.appZoom = Math.round(Math.max(APP_ZOOM_MIN, Math.min(APP_ZOOM_MAX, next)) * 1000) / 1000
}

/**
 * Zoom gestures (Ctrl+wheel, trackpad pinch, Ctrl+±/0) that no view handled itself - book view, search
 * results, PDF and the like zoom their own content and cancel the event - change the app zoom from
 * the settings page, so the browser never zooms the page on its own. Views listen on their element
 * or document, which runs before this window-level listener. A plain browser has no app zoom: its own zoom is left to work.
 */
export function installAppZoomGestures(host: Window): void {
  if (!hasAppZoom) return
  host.addEventListener('wheel', (event) => {
    if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || !getActivePinia()) return
    event.preventDefault()
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1)
    const delta = Math.max(-APP_ZOOM_STEP, Math.min(APP_ZOOM_STEP, -pixels * APP_ZOOM_PER_WHEEL_PIXEL))
    setAppZoom(useSettingsStore().appZoom + delta)
  }, { passive: false })

  host.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || !getActivePinia()) return
    const current = useSettingsStore().appZoom
    if (event.code === 'Equal' || event.code === 'NumpadAdd') setAppZoom(current + APP_ZOOM_STEP)
    else if (event.code === 'Minus' || event.code === 'NumpadSubtract') setAppZoom(current - APP_ZOOM_STEP)
    else if (event.code === 'Digit0' || event.code === 'Numpad0') setAppZoom(1)
    else return
    event.preventDefault()
  })
}
