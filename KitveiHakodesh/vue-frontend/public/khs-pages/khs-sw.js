/*
 * The service worker of one local HTML page origin, http://kitvei-pages-<n> (desktop app): one folder's pages.
 *
 * The host serves the folder at http://kitvei-localhtml-<n> (LocalFileHandler.OnServedResourceRequested: containment
 * with links resolved, detected charset, Range, 404, the pages' Content-Security-Policy). A frame inside an app window
 * gets nothing from that host directly, but this worker's fetches do - while the main view holds a client of this
 * worker (its anchor frame, htmlPageAnchors.ts). So every request of the page comes here and is passed through,
 * status and headers included, kept to this origin's own folder (khs-route.js).
 *
 * Served by the host's folder mapping of kitvei-pages-<n> (AppViewer.MapPagesOrigins); registered by khs-boot.html.
 */
importScripts('/khs-route.js')

/** For answers made here (403 / 405 / 502): nothing may load from them. */
const OWN_CSP = "default-src 'none'"

/** The host's headers a page keeps. */
const KEPT = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified',
  'content-security-policy', 'x-content-type-options']

self.addEventListener('install', () => { self.skipWaiting() })
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()) })

self.addEventListener('fetch', (event) => {
  const route = self.khsPageRoute(new URL(event.request.url), self.location.origin)
  if (!route) return
  event.respondWith(answer(event.request, route))
})

function own(status, statusText, extra) {
  const headers = new Headers(extra || {})
  headers.set('content-security-policy', OWN_CSP)
  headers.set('cache-control', 'no-store')
  return new Response('', { status, statusText, headers })
}

/** Passes one request of the page through to its folder's host (Range included), status and headers included. */
async function answer(request, route) {
  if (route.kind === 'deny') return own(403, 'Forbidden')
  if (request.method !== 'GET' && request.method !== 'HEAD') return own(405, 'Method Not Allowed', { allow: 'GET, HEAD' })
  const headers = {}
  const range = request.headers.get('range')
  if (range) headers.range = range
  let reply
  try {
    reply = await fetch(route.target, { method: request.method, headers, cache: 'no-store', credentials: 'omit', mode: 'cors', redirect: 'error' })
  } catch {
    return own(502, 'Bad Gateway')
  }
  const out = new Headers()
  for (const name of KEPT) {
    const value = reply.headers.get(name)
    if (value) out.set(name, value)
  }
  if (!out.has('content-security-policy')) out.set('content-security-policy', OWN_CSP)
  out.set('cache-control', 'no-store')
  return new Response(request.method === 'HEAD' ? null : reply.body, { status: reply.status, statusText: reply.statusText, headers: out })
}
