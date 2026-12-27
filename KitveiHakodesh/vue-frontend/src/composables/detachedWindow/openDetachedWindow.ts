/**
 * Opens an empty popup window that this page renders into.
 *
 * The popup is `about:blank`, so it has no script of its own: it shares this page's
 * script, stores and backend connection. The host turns a sized `window.open` into a
 * real window and remembers where the user left it, by `name` (AppViewerPopup.cs).
 */
import type { HostWindow } from './hostWindow'
import { mirrorPageStyles } from './mirrorPageStyles'
import { registerDetachedWindow } from './hostWindow'
import { lsGet, lsSet } from '@/utils/persistence'
import { onWebviewEvent } from '@/webview-host/seforimDb'

export interface DetachedWindowOptions {
  /** Stable name: the host remembers the window's size and place under it. */
  name: string
  title: string
  width: number
  height: number
  /** Never reopen narrower than this (CSS pixels), whatever width was saved. */
  minWidth?: number
}

export interface DetachedWindowHandle {
  window: HostWindow
  /** The element to render into: fills the popup. */
  mountElement: HTMLElement
  setTitle: (title: string) => void
  /** Closes the popup, asking nothing. `onClosedByUser` does not run for this. */
  close: () => void
}

/**
 * Where a window was left: its screen position and inner size. Kept with the app's own
 * saved settings (not the registry), so resetting the settings resets them too.
 * In the app these are the host's numbers (device pixels), which only the host reads.
 */
interface SavedBounds { x: number; y: number; width: number; height: number }
const boundsKey = (name: string) => `window-bounds.${name}`
const isInHost = () => typeof window.__webviewAction === 'function'

// The host reports a window's bounds when it closes (AppViewerPopup.cs).
onWebviewEvent((message) => {
  const m = message as { event?: string; name?: unknown; x?: unknown; y?: unknown; width?: unknown; height?: unknown }
  if (m.event !== 'popupBounds' || typeof m.name !== 'string') return
  if ([m.x, m.y, m.width, m.height].some((v) => typeof v !== 'number')) return
  lsSet<SavedBounds>(boundsKey(m.name), { x: m.x as number, y: m.y as number, width: m.width as number, height: m.height as number })
})

/**
 * Returns null when the popup could not open (a browser's popup blocker).
 * `onClosedByUser` runs when the user closes the popup themselves.
 */
export function openDetachedWindow(
  options: DetachedWindowOptions,
  onClosedByUser: () => void,
): DetachedWindowHandle | null {
  const saved = lsGet<SavedBounds>(boundsKey(options.name))
  if (saved && options.minWidth) {
    // The host's saved numbers are device pixels; a browser's are CSS pixels.
    const minWidth = isInHost() ? options.minWidth * window.devicePixelRatio : options.minWidth
    saved.width = Math.max(saved.width, minWidth)
  }
  // In the app the saved bounds travel in the window's name (the host reads them there);
  // in a browser they are ordinary window features.
  const popup = (isInHost()
    ? window.open(
        'about:blank',
        `${options.name}@${saved ? [saved.x, saved.y, saved.width, saved.height].map(Math.round).join(',') : ''}`,
        `popup=yes,width=${options.width},height=${options.height}`,
      )
    : window.open(
        'about:blank',
        options.name,
        saved
          ? `popup=yes,left=${saved.x},top=${saved.y},width=${saved.width},height=${saved.height}`
          : `popup=yes,width=${options.width},height=${options.height}`,
      )) as HostWindow | null
  if (!popup) return null

  const popupDocument = popup.document
  // about:blank is in quirks mode (no doctype), and quirks mode lays out text differently from the page: a line holding only
  // inline elements gets no strut, so a Word paragraph with exact line spacing (runs at line-height 0, the strut on the <p>)
  // drew all its lines on top of each other in every app window but not in a browser tab. Rewrite it as a standards-mode document.
  if (popupDocument.compatMode !== 'CSS1Compat') {
    popupDocument.open()
    popupDocument.write('<!DOCTYPE html><html><head></head><body></body></html>')
    popupDocument.close()
  }
  // A reused name hands back the same popup with whatever it held before.
  popupDocument.head.replaceChildren()
  popupDocument.body.replaceChildren()
  popupDocument.title = options.title
  // about:blank has no icon of its own (a browser shows a globe); give it the app's.
  const icon = popupDocument.createElement('link')
  icon.rel = 'icon'
  icon.href = new URL('/favicon.ico', window.location.href).href
  popupDocument.head.append(icon)

  const stopMirroring = mirrorPageStyles(document, popupDocument)
  const unregister = registerDetachedWindow(popup)

  // Created by the popup's own document so it is a plain element there.
  const mountElement = popupDocument.createElement('div')
  // The app's root in this window too: app-wide settings on #app reach it.
  mountElement.id = 'app'
  mountElement.style.cssText =
    'position:fixed;inset:0;display:flex;flex-direction:column;background:var(--bg-primary);color:var(--text-primary)'
  popupDocument.body.appendChild(mountElement)

  let closedByUs = false

  function close() {
    if (closedByUs) return
    closedByUs = true
    popup!.close()
  }

  // Closed by the app, which asked already: the "leave?" guard of what it shows, there for the reader's own X, does not ask again (the browser's question would
  // stop both windows, which share one thread). Added before anything is rendered: a window's listeners run in the order they were added.
  popup.addEventListener('beforeunload', (event) => { if (closedByUs) event.stopImmediatePropagation() })

  // The popup cannot outlive the page that renders into it.
  window.addEventListener('pagehide', close)

  popup.addEventListener(
    'pagehide',
    () => {
      // In a browser the page reads the bounds itself; in the app the host reports them.
      if (!isInHost())
        lsSet<SavedBounds>(boundsKey(options.name), {
          x: popup.screenX, y: popup.screenY, width: popup.innerWidth, height: popup.innerHeight,
        })
      stopMirroring()
      unregister()
      window.removeEventListener('pagehide', close)
      if (!closedByUs) onClosedByUser()
    },
    { once: true },
  )

  return {
    window: popup,
    mountElement,
    setTitle: (title) => {
      popupDocument.title = title
    },
    close,
  }
}
