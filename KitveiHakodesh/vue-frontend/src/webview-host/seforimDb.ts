import { ref } from 'vue'

/**
 * True when the C# host's bridge channel is present — i.e. we are running inside WebView2 and
 * KitveiHakodeshLib is available to serve data and drive native features.
 *
 * THIS is the real hosted/dev distinction, and the only one worth branching on. It replaced an
 * `isHosted` that could never be false (`__webviewDbReady !== undefined || import.meta.env.DEV`
 * — DEV in dev, and the host always injects __webviewDbReady, true OR false, in hosted), so
 * every `if (!isHosted)` guard was dead code and every `isHosted ? hosted : dev` branch silently
 * took the hosted path in dev. That produced real bugs three times over (paste into Word,
 * export to Word, font detection).
 *
 * Both runtimes read their data from the KitveiHakodesh service (serviceClient.ts); what
 * this flag selects is who hosts the page: WebView2 with its native features, or a browser.
 */
export const hasHostBridge = typeof window.__webviewAction === 'function'

/**
 * Whether the seforim DB is available. Optimistically true at startup so first paint is
 * not held back by a round-trip; `probeDbReady` (called from main.ts) asks the service
 * whether the resolved file actually exists on disk and corrects it.
 */
export const dbReady = ref(true)

/** Ask the service whether the resolved seforim DB exists; updates `dbReady`. */
export async function probeDbReady(): Promise<boolean> {
  // Shared with any other caller asking at the same moment (getDbPathInfo).
  const { getDbPathInfo } = await import('./bridge')
  const info = await getDbPathInfo()
  // null = service unreachable: leave the optimistic value; the data calls will report it.
  if (info) dbReady.value = !!info.exists
  // Found on another library than the stored tabs and recent books are of.
  if (info?.exists) void import('./knownLibrary').then((m) => m.startCleanOnAnotherLibrary(info))
  return dbReady.value
}

/** True once detected; false means the column doesn't exist or detection hasn't run yet. */
export let categoryHasOrderIndex = false

/**
 * Column that flags a link as a DECLARED base-text relationship. The two seforim-DB
 * schemas spell the same idea differently: Zayit's own DB has `isDeclaredBase` (0/1),
 * the newer otzaria build has `baseProvenance` (0=none, 1=inferred, 2=declared). Both
 * mean "> 0 = the data asserts this", so only the name varies. Zayit's is the safe
 * default because that schema is the baseline; the probe upgrades it when present.
 */
export let declaredBaseColumn = 'isDeclaredBase'

/**
 * True when line text lives in the `line_content` sidecar and `line` itself has no
 * `content` column - SeforimLibrary schema 6 and later.
 *
 * This decides the SHAPE of every query that reads line text, not merely how a value is
 * read: on such a database `SELECT content FROM line` fails outright with "no such
 * column". The queries in queries.sql.ts take this flag and join the sidecar instead.
 *
 * False by default, which is the older layout, and the probe below upgrades it.
 */
export let hasSplitLineContent = false

let _schemaDetected = false
let _schemaDetecting: Promise<void> | null = null


/**
 * After the service accepted a new seforim DB path (pick, typed, or reset to default).
 *
 * A DIFFERENT library means every stored book id now points somewhere else, so the recent
 * books and the rest of the book-id-keyed state are dropped before the reload — see
 * webview-host/dbSwitchCleanup. Compared against the path being left, so first-ever setup
 * (no previous path) and re-picking the same folder both keep the reader's history.
 *
 * The service restarts itself on the new DB; the reload makes every store refetch from
 * it. The reload waits for the NEW instance to answer (bridge.waitForServiceRestart): the
 * old one keeps serving the old library for a few seconds after accepting the change, and
 * a reload landing on it showed the old catalog until the next app launch.
 *
 * Leaving the library this app downloaded itself offers to delete it (it is gigabytes). The
 * question comes first, while the page is alive; the delete waits for the restart, because
 * until then the service still has that file open.
 *
 * `byItself`: nobody did it just now (a download ended): the reload waits for unsaved PDF and .docx edits.
 */
export async function onDbPathChanged(previousPath: string, newPath: string, byItself = false) {
  dbReady.value = true
  const switched = !!previousPath && previousPath !== newPath
  ;(await import('./knownLibrary')).libraryIsSwitching()
  const ownLibrary = await import('./ownLibraryOffer')
  const freeOwnLibrary = switched && (await ownLibrary.askToFreeOwnLibrary(previousPath, newPath))
  // Awaited, not fire-and-forget: reloading mid-wipe would leave stale data behind.
  let wiped = true
  if (switched) {
    const { clearStaleBookData, holdDbSwitch } = await import('./dbSwitchCleanup')
    await holdDbSwitch()
    try { await clearStaleBookData() } catch (e) { wiped = false; console.error('[seforimDb] wipe after a library switch failed, left to the reload:', e) }
  }
  const { waitForServiceRestart } = await import('./bridge')
  try { await waitForServiceRestart() } finally {
    if (switched) (await import('./dbSwitchCleanup')).finishDbSwitch(wiped)
  }
  if (freeOwnLibrary) await ownLibrary.freeOwnLibrary()
  if (byItself) (await import('./wipesInOtherPages')).reloadWhenSafe()
  else window.location.reload()
}

// ── Push event bus ────────────────────────────────────────────────────────────
type EventListener = (msg: Record<string, unknown>) => void
const _listeners: EventListener[] = []

export function onWebviewEvent(fn: EventListener): () => void {
  _listeners.push(fn)
  return () => {
    const i = _listeners.indexOf(fn)
    if (i !== -1) _listeners.splice(i, 1)
  }
}

/**
 * Dispatch a push event to all listeners locally. In hosted mode C# owns this channel
 * (window.__onWebviewEvent); in DEV there is no C# push side, so bridge functions that
 * replicate a hosted push-based flow (e.g. the HebrewBooks download, which the hosted app
 * finishes with an hbPdfReady/hbPdfCancelled push) call this after their service round-trip
 * so the existing store listeners fire unchanged. No-op semantics are identical to a C# push.
 */
/** Every listener of the moment gets the event: over a copy, so one that unsubscribes while handling it (a print
 *  frame removed on 'printPreviewClosed') does not make the next listener be skipped. */
function dispatchWebviewEvent(msg: Record<string, unknown>): void {
  for (const fn of [..._listeners]) fn(msg)
}

export function emitWebviewEvent(msg: Record<string, unknown>): void {
  dispatchWebviewEvent(msg)
}

// Only the C# host pushes events into this channel; in dev the bridge functions call
// emitWebviewEvent directly after their service round-trip.
if (hasHostBridge) {
  window.__onWebviewEvent = (msg) => dispatchWebviewEvent(msg)
}
