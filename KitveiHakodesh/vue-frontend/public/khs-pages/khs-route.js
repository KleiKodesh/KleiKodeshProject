/*
 * Where a request of a local HTML page goes (loaded by khs-sw.js; a plain script for importScripts, no modules).
 *
 * ONE ORIGIN PER FOLDER: a folder's pages are shown on http://kitvei-pages-<n> (the host gives each folder its own
 * slot n, kept across runs: HtmlPageHostPool in Core). This worker belongs to that origin only, and it serves ONLY
 * that slot's folder, read from the host at http://kitvei-localhtml-<n> (which, in turn, answers only the Origin
 * http://kitvei-pages-<n>). No address, referrer or token picks a folder: the origin decides.
 *
 *   /khs-boot.html, /khs-check.html, /khs-sw.js,
 *   /khs-route.js                                  -> untouched (the app's own files, from the folder mapping)
 *   any other path of this origin                  -> http://kitvei-localhtml-<n><path><query>
 *   any kitvei* host, the app, kiwix-app           -> deny (403; the page's CSP blocks them too)
 *   anything else (the internet)                   -> untouched (the page's CSP decides)
 */
;(function (scope) {
  var RESERVED = { '/khs-boot.html': true, '/khs-check.html': true, '/khs-sw.js': true, '/khs-route.js': true }
  var PAGES_HOST = /^kitvei-pages-(0|[1-9]\d{0,3})$/

  function isAppHost(hostname) {
    return /^kitvei/i.test(hostname) || /^kiwix-app$/i.test(hostname)
  }

  /**
   * @param url    URL of the request
   * @param origin this worker's origin (http://kitvei-pages-<n>)
   * @returns null (untouched) | { kind: 'serve', target } | { kind: 'deny' }
   */
  scope.khsPageRoute = function (url, origin) {
    var own
    try { own = new URL(origin) } catch (e) { return { kind: 'deny' } }
    var slot = PAGES_HOST.exec(own.hostname)
    if (!slot || own.protocol !== 'http:' || own.port) return { kind: 'deny' }
    if (url.origin === own.origin) {
      if (RESERVED[url.pathname]) return null
      return { kind: 'serve', target: 'http://kitvei-localhtml-' + slot[1] + url.pathname + url.search }
    }
    if (isAppHost(url.hostname)) return { kind: 'deny' }
    return null
  }
})(typeof self !== 'undefined' ? self : globalThis)
