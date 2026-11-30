/**
 * The browser window a component is rendered in.
 *
 * Normally that is the app's own window. A component rendered inside a detached
 * window (see DetachedWindow.vue) lives in a popup that shares this page's script
 * but has its own `window` and `document`. The globals `window` / `document` always
 * name the MAIN window, so anything rendered there that reads the selection, listens
 * on the document, measures the viewport, observes sizes or teleports to the body
 * must use the window from here instead.
 *
 * A component is created for one window and never moves to another (detaching
 * re-creates it), so reading this once in setup is enough.
 */
import { hasInjectionContext, inject, provide, type InjectionKey } from 'vue'
import { provideScrollerHostWindow } from 'vue-windowed-scroller'

export type HostWindow = Window & typeof globalThis

const HOST_WINDOW: InjectionKey<HostWindow> = Symbol('hostWindow')

/** Everything rendered below the caller lives in `hostWindow`. */
export function provideHostWindow(hostWindow: HostWindow): void {
  provide(HOST_WINDOW, hostWindow)
  // The windowed scrollers below listen, measure and observe in it too.
  provideScrollerHostWindow(hostWindow)
}

/** The window this component is rendered in. Call during setup. */
export function useHostWindow(): HostWindow {
  return hasInjectionContext() ? inject(HOST_WINDOW, window) : window
}

/** The detached windows open now; app-wide UI (the toast) shows in the one in use. */
const openDetachedWindows = new Set<HostWindow>()

/** Called with each detached window as it opens (app-wide code that also listens there). */
const detachedWindowOpenedCallbacks = new Set<(detached: HostWindow) => void>()

export function registerDetachedWindow(detached: HostWindow): () => void {
  openDetachedWindows.add(detached)
  for (const callback of detachedWindowOpenedCallbacks) callback(detached)
  return () => openDetachedWindows.delete(detached)
}

/** Runs `callback` for every detached window opened from now on; returns the unsubscribe. */
export function onDetachedWindowOpened(callback: (detached: HostWindow) => void): () => void {
  detachedWindowOpenedCallbacks.add(callback)
  return () => { detachedWindowOpenedCallbacks.delete(callback) }
}

/**
 * The page's own window - in the desktop app the hidden page host (AppViewer.IsPageHost, the main view), never a
 * window the reader sees. Only for what must live in the main view itself (htmlPageAnchors.ts); UI uses
 * useHostWindow() / activeHostWindow().
 */
export function pageHostWindow(): HostWindow {
  return window
}

/** The app's own window and every detached window open now. */
export function allHostWindows(): HostWindow[] {
  return [window, ...[...openDetachedWindows].filter((detached) => !detached.closed)]
}

/**
 * The window the reader is working in: a detached one that has focus, else the app's own. The desktop
 * app's own window is a hidden page host (never visible, no focus, no frames): there the answer is a
 * detached window the reader can see - the first one when none has focus yet.
 */
export function activeHostWindow(): HostWindow {
  let firstOpen: HostWindow | null = null
  for (const detached of openDetachedWindows) {
    if (detached.closed) continue
    if (detached.document.hasFocus()) return detached
    firstOpen ??= detached
  }
  return window.__khsPageHost && firstOpen ? firstOpen : window
}

/**
 * Runs `callback` on the next animation frame of a window the user can see. In the desktop app the page's
 * own window is hidden and gets no frames at all (AppViewer.IsPageHost), so the global requestAnimationFrame
 * would never call back. With no visible window (all minimized) a frame has no meaning: a short timer runs it.
 */
export function onNextHostFrame(callback: () => void): void {
  const active = activeHostWindow()
  const target = [active, ...allHostWindows()].find((w) => !w.closed && w.document.visibilityState === 'visible')
  if (target) target.requestAnimationFrame(() => callback())
  else window.setTimeout(callback, 16)
}

/** True inside a detached window. Call during setup. */
export function useIsInDetachedWindow(): boolean {
  return useHostWindow() !== window
}
