import { activeHostWindow } from '@/composables/detachedWindow/hostWindow'
/**
 * True while the host window fills the whole screen (F11). The tab strip is hidden
 * then, so destinations take over the current tab like in the VSTO task pane.
 * Same check ClockWidget uses. Full screen = the page fills the screen exactly in both
 * directions (1 px of rounding allowed); a window merely taller than a small screen
 * (a CI runner's) is not full screen.
 */
export function isWindowFullscreen(): boolean {
  return isFullscreenWindow(activeHostWindow())
}

/** {@link isWindowFullscreen} for a given window (a component's own host window). */
export function isFullscreenWindow(host: Window): boolean {
  return Math.abs(host.innerHeight - host.screen.height) <= 1 && Math.abs(host.innerWidth - host.screen.width) <= 1
}
