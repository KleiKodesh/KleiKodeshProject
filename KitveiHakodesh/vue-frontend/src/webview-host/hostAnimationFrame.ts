import { activeHostWindow, allHostWindows } from '@/composables/detachedWindow/hostWindow'

/**
 * The desktop app's main window only hosts the page and is always hidden; the page draws every window
 * the user sees (AppViewer.IsPageHost). A hidden page gets no animation frames, but PDF.js schedules each
 * slice of drawing a page on `window.requestAnimationFrame` of the window its code runs in, so a page
 * is painted at most once and never finishes ('pagerendered' never fires, the reader stays 'loading').
 *
 * While the page's own window is hidden, a frame is asked of a visible host window instead (the active
 * one first). The id handed back is negative, so cancelAnimationFrame can tell it from a native one.
 * A visible own window, or no visible host window, keeps the native behaviour.
 */
export function installHostAnimationFrame(): void {
  const ownRequest = window.requestAnimationFrame.bind(window)
  const ownCancel = window.cancelAnimationFrame.bind(window)
  const routed = new Map<number, { target: Window; frame: number }>()
  let nextId = -1

  const visibleHostWindow = (): Window | null => {
    const active = activeHostWindow()
    if (active !== window && !active.closed && active.document.visibilityState === 'visible') return active
    for (const candidate of allHostWindows()) {
      if (candidate !== window && !candidate.closed && candidate.document.visibilityState === 'visible') return candidate
    }
    return null
  }

  window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    if (document.visibilityState === 'visible') return ownRequest(callback)
    const target = visibleHostWindow()
    if (!target) return ownRequest(callback)
    const id = nextId--
    const frame = target.requestAnimationFrame((time) => {
      routed.delete(id)
      callback(time)
    })
    routed.set(id, { target, frame })
    return id
  }

  window.cancelAnimationFrame = (id: number): void => {
    const entry = routed.get(id)
    if (!entry) return ownCancel(id)
    routed.delete(id)
    try { entry.target.cancelAnimationFrame(entry.frame) } catch { /* the window closed: nothing left to cancel */ }
  }
}
