/**
 * The anchor of a local HTML page origin (desktop app): a hidden frame at http://kitvei-pages-<n>/khs-boot.html in
 * the MAIN view (the hidden page host, pageHostWindow()), one per origin that has a page open, counted.
 *
 * Why it exists (measured, WebView2 158): the origin's service worker reads the folder from the host
 * (http://kitvei-localhtml-<n>), and those requests are raised to the host only while the main view itself holds a
 * client of that worker. Page frames are all in app windows (other views), so without the anchor every page request
 * failed. The anchor also registers the worker and says when it controls the origin; only then is the page frame
 * made, so its very first request is served (no retries).
 *
 * khs-boot.html posts { type: 'khs-pages-boot', state: 'ready' | 'failed', error? }.
 */
import { pageHostWindow } from '@/composables/detachedWindow/hostWindow'

interface Anchor {
  frame: HTMLIFrameElement
  users: number
  ready: Promise<void>
}

const anchors = new Map<string, Anchor>()

function makeAnchor(origin: string): Anchor {
  const host = pageHostWindow()
  const frame = host.document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin')
  frame.setAttribute('aria-hidden', 'true')
  frame.tabIndex = -1
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden;pointer-events:none'
  const answered = new Promise<void>((resolve, reject) => {
    function onMessage(event: MessageEvent) {
      if (event.source !== frame.contentWindow || event.origin !== origin) return
      const data = event.data as { type?: string; state?: string; error?: string } | null
      if (!data || data.type !== 'khs-pages-boot') return
      if (data.state === 'ready') { host.removeEventListener('message', onMessage); resolve() }
      else if (data.state === 'failed') { host.removeEventListener('message', onMessage); reject(new Error(data.error || 'page service worker failed')) }
    }
    host.addEventListener('message', onMessage)
  })
  // The origin must be mapped in this view, or the boot page never runs and never answers. Its load event cannot
  // tell (it fires for an error page too, and before the boot page's message arrives - measured), so ask the
  // mapping first: an unmapped host fails the request itself (opaque answers are fine: mapped).
  const ready = host.fetch(`${origin}/khs-boot.html`, { mode: 'no-cors', cache: 'no-store' }).then(
    () => {
      frame.src = `${origin}/khs-boot.html`
      host.document.body.appendChild(frame)
      return answered
    },
    () => { throw new Error('page origin not available: ' + origin) },
  )
  return { frame, users: 0, ready }
}

/** Resolves when the origin's worker serves its pages; holds the anchor until releasePageAnchor. */
export function acquirePageAnchor(origin: string): Promise<void> {
  let anchor = anchors.get(origin)
  if (!anchor) {
    anchor = makeAnchor(origin)
    anchors.set(origin, anchor)
    // A failed anchor is dropped, so the next open tries again.
    anchor.ready.catch(() => {
      const failed = anchors.get(origin)
      if (failed && failed === anchor) { anchors.delete(origin); failed.frame.remove() }
    })
  }
  anchor.users++
  return anchor.ready
}

/** A page of the origin closed: the last one removes the anchor. */
export function releasePageAnchor(origin: string): void {
  const anchor = anchors.get(origin)
  if (!anchor) return
  if (--anchor.users > 0) return
  anchors.delete(origin)
  anchor.frame.remove()
}
