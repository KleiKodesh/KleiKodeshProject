import { activeHostWindow } from '@/composables/detachedWindow/hostWindow'
import { hasNativeChromeTabs } from '@/webview-host/bridge'
import { isCaptionHidden } from '@/webview-host/captionArea'
/**
 * True while the host window is in full screen (F11). The tab strip is hidden
 * then, so destinations take over the current tab like in the VSTO task pane.
 * Desktop app: the window's own full-screen state (its title bar is hidden), keyed by
 * the app window. A maximized window under an auto-hidden taskbar fills the screen too
 * and is NOT full screen. Other hosts (browser, task pane): the page fills the screen
 * exactly in both directions (1 px of rounding allowed); a window merely taller than a
 * small screen (a CI runner's) is not full screen.
 */
export function isWindowFullscreen(windowKey: string): boolean {
  return isFullscreenWindow(activeHostWindow(), windowKey)
}

/** {@link isWindowFullscreen} for a given window (a component's own host window and app window key). */
export function isFullscreenWindow(host: Window, windowKey: string): boolean {
  if (hasNativeChromeTabs) return isCaptionHidden(windowKey)
  return Math.abs(host.innerHeight - host.screen.height) <= 1 && Math.abs(host.innerWidth - host.screen.width) <= 1
}
