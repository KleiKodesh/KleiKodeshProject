/**
 * Where a local HTML page is shown (desktop app).
 *
 * ONE ORIGIN PER FOLDER: the host gives each opened folder its own origin, http://kitvei-pages-<n> (a fixed pool,
 * kept per folder across runs: HtmlPageHostPool in Core), and returns the page's address there. That origin's
 * service worker (public/khs-pages/khs-sw.js) serves the folder's files - only that folder's - so localStorage,
 * IndexedDB, cookies and the frame itself are the browser's own and apart per folder, and apart from the app.
 * Before a page frame of an origin is made, the origin's anchor must be ready (htmlPageAnchors.ts).
 */
const HOSTED_PAGE = /^(http:\/\/kitvei-pages-(?:0|[1-9]\d{0,3}))\/./i

/** The page origin of a hosted page address (http://kitvei-pages-<n>), or null (dev server, other files). */
export function hostedPageOrigin(fileUrl: string | null | undefined): string | null {
  const match = fileUrl ? HOSTED_PAGE.exec(fileUrl) : null
  return match ? match[1]!.toLowerCase() : null
}

/**
 * The frame's sandbox. Never allow-top-navigation or allow-popups-to-escape-sandbox.
 * - allow-same-origin: the page keeps ITS folder's origin (never the app's): the service worker that serves it
 *   needs it, and the page's storage is that origin's own. Cross-origin to the app and to every other folder.
 * - allow-scripts / allow-forms: pages run their own scripts and forms.
 * - allow-modals: alert / confirm / print.
 * - allow-downloads: a link to one of its files saves it.
 * - allow-popups: a target=_blank link; the host opens web addresses in the system browser and nothing else
 *   (AppViewerPopup.OnNewWindowRequested, for nested frames too).
 */
export const HTML_PAGE_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads'
