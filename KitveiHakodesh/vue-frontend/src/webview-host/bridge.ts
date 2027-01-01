/**
 * Bridge to C# host for file operations.
 * All functions are no-ops / dev fallbacks when running outside the WebView2 host.
 *
 * In hosted mode, calls go via window.__webviewAction (injected by JsBridge.cs).
 * Push events from C# arrive via window.__onWebviewEvent (registered in db.ts).
 */

import { openServiceSetupFailure, type OpenServiceSetupResult } from './openServiceSetupResult'
import { hasHostBridge, emitWebviewEvent } from './seforimDb'
import { opensInFastDocView } from '@/utils/fastDocViewFiles'
import { serviceCall, serviceCallVoid, serviceStream, type ServiceCallOptions } from './serviceClient'
import { ServiceUnavailableError, isPersistentReason } from './serviceAvailability'
import { showToast } from '@/composables/useToast'
import { hostDiagLog } from './hostDiagLog'
import { t } from '@/i18n'
import { logged } from '@/utils/errorLog'

declare global {
  interface Window {
    __webviewAction?: (action: string, args?: object) => Promise<unknown>
    __webviewIsVsto?: boolean
    /** The Kiwix reader's address, when the Word add-in's Kiwix.js is installed beside the app (AppViewerKiwix.cs). */
    __webviewKiwixUrl?: string
    __onWebviewEvent?: ((msg: Record<string, unknown>) => void) | null
  }
}

/**
 * True only when running inside the Word task-pane host (C# injects
 * window.__webviewIsVsto = true there).
 * Use this to conditionally hide features that don't make sense in the narrow
 * task-pane environment.
 */
export const isVstoEnvironment = window.__webviewIsVsto === true

/**
 * Dev browser only, off by default: `?tabs` in the address (localhost:5173/?tabs) gives the page the desktop app's
 * tab strip, so tab switches can be tried without the desktop app. What only the app's window can do (docking a
 * dragged tab, the caption buttons) is not there.
 */
export const hasDevTabs = import.meta.env.DEV && !hasHostBridge && new URLSearchParams(window.location.search).has('tabs')

/**
 * True where a destination page must take over the current tab instead of opening
 * its own: the VSTO task pane (one tab visible, nowhere for a new one to go) and
 * the dev browser, which mirrors that behaviour so the task-pane path is what we
 * exercise day to day.
 */
export const navigatesDestinationsInPlace = isVstoEnvironment || (!hasHostBridge && !hasDevTabs)

/**
 * True only when a native chrome tab strip (FluentChromeTabsForm) is actually
 * present to mirror the tabs — i.e. the standalone/demo WebView2 host, not the
 * VSTO task pane and not the dev browser. This is the exact condition under which
 * initTabMirror() wires up the strip, so UI that delegates to the native strip
 * (e.g. the Ctrl+Shift+A tab list) can gate on the same flag.
 *
 * The dev browser has no strip, so it must behave like VSTO (Vue-owned tab list) — which
 * hasHostBridge already excludes, since dev has no bridge channel. The exception is `?tabs` (hasDevTabs).
 */
export const hasNativeChromeTabs = (hasHostBridge && !isVstoEnvironment) || hasDevTabs

function action<T>(name: string, args?: object): Promise<T> {
  if (typeof window.__webviewAction !== 'function')
    return Promise.reject(new Error('bridge not available'))
  return window.__webviewAction(name, args) as Promise<T>
}

/**
 * An op that needs the user's desktop (Word, the shell): the desktop app does it itself; in the
 * dev browser the KitveiHakodesh service (running as the user) does. Same op name and args on
 * both sides, so callers never branch on the mode.
 */
export function desktopOp<T>(name: string, args: object = {}, signal?: AbortSignal, options?: ServiceCallOptions): Promise<T> {
  return typeof window.__webviewAction === 'function' ? action<T>(name, args) : serviceCall<T>(name, args, signal, options)
}

// ── Types ─────────────────────────────────────────────────────────────────────

export interface LocalFileResult {
  /** Ready-to-use URL served via virtual host */
  url: string
  fileName: string
  /** Absolute path on disk — persisted for session restore */
  filePath: string
}

export interface LocalFileOpenResult {
  url: string
  /** What is served: a Word-family doc comes back as 'pdf' (Word conversion) or, in dev, as
   *  'html' (Office-free fallback) - the caller routes /html-view for 'html'. */
  kind?: 'pdf' | 'html'
}

// ── Hosted actions ────────────────────────────────────────────────────────────

/**
 * The "open in a new tab" intent of an in-flight user-initiated file pick.
 * Set while pickLocalFile() awaits the hosted `pickFile` RPC, cleared afterwards.
 * localFileStore reads it so the push-event handlers can honour the frontend's
 * new-tab intent (the C# events don't carry it) and can tell a user pick apart
 * from an "Open With" launch (null → no pick in flight). See pendingPickOpenInNewTab().
 */
let _pendingPickOpenInNewTab: boolean | null = null

/** The in-flight user pick's new-tab intent, or null when no user pick is in flight. */
export function pendingPickOpenInNewTab(): boolean | null {
  return _pendingPickOpenInNewTab
}

/**
 * Open native file picker (PDF, Word, HTML formats).
 * For Word files, C# pushes a `localFileConversionStarted` event before replying,
 * so the tab can show a converting placeholder while waiting.
 *
 * In hosted mode, navigation is driven entirely by the C# push events (handled in
 * localFileStore, which targets the pane that initiated the pick). The returned
 * result is used only to finalize a cached Word conversion (which has no
 * localFileConversionReady push). Returns null if the user cancels.
 *
 * `initialDir` opens the dialog in that folder (used by the home page's frequent-folder
 * tiles). An empty string, or a folder that no longer exists, leaves the dialog at the
 * system default rather than failing the pick.
 */
export async function pickLocalFile(
  openInNewTab = false,
  initialDir = '',
): Promise<LocalFileResult | null> {
  if (typeof window.__webviewAction !== 'function') {
    // Dev: the SERVICE's native C# open-file dialog replaces the browser <input type=file>.
    // The browser picker only yields a blob (no absolute path), so picked files could never
    // persist across reloads; the native dialog returns the real PATH, which we then authorize
    // via openLocalFile (capability handle) exactly like a search-opened file — same-origin
    // /khs-file streaming, Word→PDF/HTML conversion, and reload persistence all apply.
    // Navigation reuses the store's hosted push-event handlers by replaying the same events
    // (emitWebviewEvent), so pane-targeting/placeholder/new-tab behavior stays identical.
    _pendingPickOpenInNewTab = openInNewTab
    try {
      const picked = await serviceCall<{ path?: string; fileName?: string; cancelled?: boolean }>(
        'pickLocalFile',
        { value: initialDir },
      )
      if (!picked?.path || picked.cancelled) return null
      const filePath = picked.path
      const fileName =
        picked.fileName || filePath.substring(Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/')) + 1)
      const ext = fileName.substring(fileName.lastIndexOf('.')).toLowerCase()

      if (opensInFastDocView(filePath)) {
        // .txt and the Word family open in FastDocView straight off the path; the store routes the event.
        emitWebviewEvent({ event: 'localFileTxtReady', fileName, filePath, openInNewTab })
        return { url: '', fileName, filePath }
      }

      const isDirect = ext === '.pdf' || ext === '.htm' || ext === '.html'
      // Word-family docs convert in the service (~4s cold Word) — show the converting
      // placeholder first, exactly as the hosted localFileConversionStarted push does.
      if (!isDirect) emitWebviewEvent({ event: 'localFileConversionStarted', fileName, filePath, openInNewTab })

      const r = await openLocalFileOp(filePath)
      if (!r?.url) {
        if (r?.cancelled) return null // the user stopped the conversion - tab already reset, stay quiet
        console.error('[bridge] openLocalFile returned no address', { filePath, reply: r })
        if (!isDirect)
          emitWebviewEvent({ event: 'localFileError', filePath, message: r?.error || t('webviewHost.fileOpenFailed') })
        return null
      }
      // The service reports what it actually serves (docx -> .pdf via Word, or .html via the
      // Office-free fallback); the served name drives the viewer route.
      const servedName = r.fileName || fileName
      const isHtmlFile = r.kind === 'html'
      const url = r.url

      if (isDirect) {
        emitWebviewEvent({
          event: 'localFileReady',
          url,
          fileName,
          filePath,
          openInNewTab,
          ...(isHtmlFile && r.isOtzariaAddin ? { isOtzariaAddin: true } : {}),
        })
        return { url, fileName, filePath }
      }
      // Converted: the caller finalizes the placeholder from this reply
      // (finalizeConvertingFromReply), mirroring the hosted cached-conversion path.
      return { url, fileName: servedName, filePath }
    } catch (err) {
      console.error('[bridge] pickLocalFile failed', err)
      return null
    } finally {
      _pendingPickOpenInNewTab = null
    }
  }
  _pendingPickOpenInNewTab = openInNewTab
  try {
    const res = await action<{
      cancelled?: boolean
      url?: string
      fileName?: string
      filePath?: string
    }>('pickFile', { initialDir })
    if (res.cancelled || !res.url) return null
    return { url: res.url, fileName: res.fileName!, filePath: res.filePath! }
  } catch (err) {
    // A host failure REJECTS (JsBridge.cs prints it in full as "[host] pickFile failed");
    // the caller treats null as "nothing to do", so it must not throw. Cancel stays silent.
    console.error('[bridge] pickFile failed', err)
    return null
  } finally {
    _pendingPickOpenInNewTab = null
  }
}

/**
 * Shows the open-file dialog (PDF files only with `pdfOnly`, database files first with `dbOnly`) and returns the
 * chosen PATH - nothing opens and nothing is saved. Null on cancel or failure. Used where the caller stores the
 * path and opens it itself.
 */
export async function pickLocalFilePath(options: { pdfOnly?: boolean; dbOnly?: boolean } = {}): Promise<{ filePath: string; fileName: string } | null> {
  try {
    const devOp = options.dbOnly ? 'pickDatabaseFile' : options.pdfOnly ? 'pickLocalPdf' : 'pickLocalFile'
    const res = typeof window.__webviewAction !== 'function'
      ? await serviceCall<{ path?: string; fileName?: string; cancelled?: boolean }>(devOp, options.pdfOnly || options.dbOnly ? {} : { value: '' })
          .then((r) => ({ filePath: r?.path, fileName: r?.fileName, cancelled: r?.cancelled }))
      : options.dbOnly
        // The host's database dialog (.db / .sqlite first); pickDbPath only PICKS - the page saves.
        // A host failure rejects (JsBridge.cs) and lands in the catch below.
        ? await action<{ path?: string; cancelled?: boolean }>('pickDbPath')
            .then((r) => ({ filePath: r?.path, fileName: undefined as string | undefined, cancelled: r?.cancelled }))
        : await action<{ filePath?: string; fileName?: string; cancelled?: boolean }>('pickFile', { pickOnly: true, pdfOnly: !!options.pdfOnly })
    if (!res.filePath || res.cancelled) return null
    const fileName = res.fileName || res.filePath.substring(Math.max(res.filePath.lastIndexOf('\\'), res.filePath.lastIndexOf('/')) + 1)
    return { filePath: res.filePath, fileName }
  } catch (err) {
    console.error('[bridge] pickLocalFilePath failed', err)
    return null
  }
}

/** The reply of the `openLocalFile` op, the same in the app and the service. */
type OpenLocalFileReply = {
  url?: string
  kind?: 'pdf' | 'html'
  fileName?: string
  /** Dev only: an HTML file whose folder holds manifest.json (Otzaria addin). */
  isOtzariaAddin?: boolean
  /** The user stopped a Word conversion (the tab is already reset). */
  cancelled?: boolean
  error?: string
}

/** One op for "serve this file": the app (its own hosts, a Word file converted to PDF) or, in dev,
 *  the service (a capability on the /khs-file proxy). Each call is one host registration. */
function openLocalFileOp(filePath: string): Promise<OpenLocalFileReply> {
  return desktopOp<OpenLocalFileReply>('openLocalFile', { filePath })
}

/**
 * Restore/open a local file tab from a file PATH: the address to load and the viewer
 * (`kind`: a Word file is served as a PDF, or in dev possibly as HTML). Null on failure.
 * The PATH is persisted, not the URL, so reloads and recents work across restarts.
 */
export async function openLocalFile(filePath: string): Promise<LocalFileOpenResult | null> {
  hostDiagLog('open', `openLocalFile asked: ${filePath}`)
  try {
    const r = await openLocalFileOp(filePath)
    hostDiagLog('open', `openLocalFile answered: ${r?.error ? `error ${r.error}` : r?.url}`)
    if (!r?.url) {
      console.error('[bridge] openLocalFile: no address', { filePath, reply: r })
      return null
    }
    return { url: r.url, kind: r.kind }
  } catch (err) {
    console.error('[bridge] openLocalFile failed', { filePath }, err)
    return null
  }
}

/**
 * Open a local file in the system's default program for its type (Word for .docx,
 * Acrobat/Reader for .pdf, the browser for .html, …) — the equivalent of double-clicking
 * the file in Explorer. Any file type is allowed (unlike the in-app viewer's allow-list):
 * the user is deliberately handing the file off to whatever program the OS associates with it.
 *
 * Op `openInDefaultApp` (desktopOp: the app in the desktop app, the service in dev).
 * Returns true when the launch was requested, false on any error/unavailable bridge.
 */
export async function openFileInDefaultApp(filePath: string): Promise<boolean> {
  try {
    return !!(await desktopOp<{ ok?: boolean; error?: string }>('openInDefaultApp', { filePath }))?.ok
  } catch {
    return false
  }
}

/**
 * Show a local file in Explorer with it selected ("Open file location").
 * Op `revealInFolder` (desktopOp). Returns true when requested, false on any error/unavailable bridge.
 */
export async function revealFileInFolder(filePath: string): Promise<boolean> {
  try {
    return !!(await desktopOp<{ ok?: boolean; error?: string }>('revealInFolder', { filePath }))?.ok
  } catch {
    return false
  }
}

/**
 * Where to write a .docx (Save As, a file converted to .docx): the host's Save dialog, opened on `filePath` (C# `pickDocxSavePath`; only asks, writes nothing).
 * Null when cancelled. Dev has no host dialog: the path is typed.
 */
export async function pickDocxSavePath(filePath: string): Promise<string | null> {
  if (typeof window.__webviewAction !== 'function') return import.meta.env.DEV ? window.prompt('Save as', filePath) : null
  const reply = await action<{ filePath?: string; error?: string }>('pickDocxSavePath', { filePath })
  if (reply?.error) throw new Error(reply.error)
  return reply?.filePath || null
}

/**
 * Deletes a notebook's .docx (under the notebooks `folder`): to the Recycle Bin, or for good. Op `deleteNotebookFile`
 * (desktopOp: the user's own Recycle Bin). Null when deleted, else 'busy' (open in Word), 'noRecycleBin', 'cancelled' or a message.
 */
export async function deleteNotebookFile(folder: string, filePath: string, permanent: boolean): Promise<string | null> {
  const reply = await desktopOp<{ ok?: boolean; error?: string }>('deleteNotebookFile', { folder, filePath, permanent })
  return reply?.ok ? null : reply?.error || 'no reply'
}

/**
 * Write a whole PDF over a file the app has open (PDF viewer Save, page organizer save).
 * Atomic on the C# side: a temp file beside the target, then swapped in (Core PdfFileWriter).
 * Hosted: the C# host (`writePdfFile`, base64). Dev: the service op of the same name.
 * Returns an error message, or null when written.
 */
/**
 * PDF viewer Save in place: write PDF.js's update section (`tail`) into the PDF at `offset`, the
 * file cut right after it. `anchor` = the loaded bytes just before `offset`; the write is refused
 * when they no longer match the disk, or the file is no longer exactly `length` bytes (the loaded
 * length: another tool's later append is never cut off). Rules: Core PdfIncrementalSaveWriter.
 * Hosted: the C# host writes (`writePdfTail`, bytes as base64). Dev: the service op.
 * Returns an error message, or null when written.
 */
export async function writePdfTail(filePath: string, offset: number, tail: Uint8Array, anchor: Uint8Array, length: number, clearReadOnly = false): Promise<string | null> {
  try {
    const r =
      typeof window.__webviewAction !== 'function'
        ? await serviceCall<{ ok?: boolean; error?: string }>('writePdfTail', {
            path: filePath,
            offset,
            tail: new Uint8Array(tail),
            anchor: new Uint8Array(anchor),
            length,
            clearReadOnly,
          })
        : await action<{ ok?: boolean; error?: string }>('writePdfTail', {
            filePath,
            offset,
            tail: bytesToBase64(tail),
            anchor: bytesToBase64(anchor),
            length,
            clearReadOnly,
          })
    return r?.ok ? null : r?.error || 'write failed'
  } catch (e) {
    return e instanceof Error ? e.message : String(e) // the app's bridge throws the host's error: callers compare its text
  }
}

/** The error of writePdfTail / writePdfFile for a file marked read-only in Windows (Core PdfReadOnlyMark):
 *  nothing was written. `clearReadOnly` = the reader agreed to take the mark off. */
export const PDF_READ_ONLY = 'read-only'

export async function writePdfFile(filePath: string, bytes: Uint8Array, clearReadOnly = false): Promise<string | null> {
  try {
    const r =
      typeof window.__webviewAction !== 'function'
        ? await serviceCall<{ ok?: boolean; error?: string }>('writePdfFile', { path: filePath, bytes: new Uint8Array(bytes), clearReadOnly })
        : await action<{ ok?: boolean; error?: string }>('writePdfFile', { filePath, bytes: bytesToBase64(bytes), clearReadOnly })
    return r?.ok ? null : r?.error || 'write failed'
  } catch (e) {
    return e instanceof Error ? e.message : String(e) // the app's bridge throws the host's error: callers compare its text
  }
}

export type SavePdfAsResult =
  | { kind: 'saved'; filePath: string; fileName: string }
  | { kind: 'cancelled' }
  | { kind: 'error'; error: string }
  /** No host Save As dialog here (dev browser): the caller uses the browser's own save. */
  | { kind: 'unsupported' }

/** What Save As writes: whole bytes, or the open file copied on disk by the host plus PDF.js's
 *  update section (no `tail` = an unchanged copy) - the file's bytes never cross the bridge. */
export type SavePdfAsContent =
  | { bytes: Uint8Array }
  | { sourcePath: string; tail?: { offset: number; data: Uint8Array; anchor: Uint8Array; length: number } }

/**
 * PDF viewer Save As: the host shows its Save dialog and writes the PDF where the user picked
 * (C# `savePdfAs`). Dev has no host dialog: 'unsupported'.
 */
export async function savePdfAs(content: SavePdfAsContent, suggestedName: string, initialDir?: string): Promise<SavePdfAsResult> {
  if (typeof window.__webviewAction !== 'function') return { kind: 'unsupported' }
  try {
    const body =
      'bytes' in content
        ? { bytes: bytesToBase64(content.bytes) }
        : {
            sourcePath: content.sourcePath,
            ...(content.tail
              ? { offset: content.tail.offset, tail: bytesToBase64(content.tail.data), anchor: bytesToBase64(content.tail.anchor), length: content.tail.length }
              : {}),
          }
    const r = await action<{ filePath?: string; fileName?: string; cancelled?: boolean; error?: string }>('savePdfAs', {
      suggestedName,
      initialDir: initialDir ?? '',
      ...body,
    })
    if (r?.cancelled) return { kind: 'cancelled' }
    if (r?.filePath) return { kind: 'saved', filePath: r.filePath, fileName: r.fileName || r.filePath.replace(/^.*[\\/]/, '') }
    return { kind: 'error', error: r?.error || 'write failed' }
  } catch (e) {
    return { kind: 'error', error: String(e) }
  }
}

export type PrintPdfResult = 'printed' | 'cancelled' | 'unsupported' | { error: string; code?: string }

/**
 * PDF viewer Print: the host shows the system print dialog and prints the file from disk (or a
 * downloaded document from its http(s) address) in its own PDF engine - the page never sends
 * the bytes (C# `printPdfFile`). Dev has no host: 'unsupported'.
 */
export async function printPdfFile(target: { filePath: string } | { url: string }, pageCount: number, password?: string | null): Promise<PrintPdfResult> {
  if (typeof window.__webviewAction !== 'function') return 'unsupported'
  try {
    const r = await action<{ ok?: boolean; cancelled?: boolean; error?: string; code?: string }>('printPdfFile', { ...target, pageCount, password: password ?? undefined })
    if (r?.cancelled) return 'cancelled'
    return r?.ok ? 'printed' : { error: r?.error || 'print failed', code: r?.code }
  } catch (e) {
    return { error: String(e) }
  }
}

/** Ends a print that is still preparing its document (the pending printPdfFile resolves 'cancelled'). */
export async function cancelPrintPdfFile(): Promise<void> {
  if (typeof window.__webviewAction !== 'function') return
  try {
    await action('cancelPrintPdfFile', {})
  } catch {
    // nothing to cancel
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

/**
 * Open an http/https address in the user's default browser, or a mailto: address in the
 * default mail app.
 *
 * Hosted: the C# host shell-executes the URL (`openUrlInSystemBrowser`) - a plain
 * window.open inside WebView2 would open a WebView popup, not the system browser.
 * Dev: the page already runs in the system browser, so a new tab is the same thing.
 */
export async function openUrlInSystemBrowser(url: string): Promise<boolean> {
  if (!/^(?:https?:\/\/|mailto:)/i.test(url)) return false
  if (typeof window.__webviewAction !== 'function') {
    window.open(url, '_blank', 'noopener,noreferrer')
    return true
  }
  try {
    const res = await action<{ ok?: boolean; error?: string }>('openUrlInSystemBrowser', { url })
    return !!res?.ok
  } catch {
    return false
  }
}

/**
 * "Create log file" (settings, report a problem): the host asks where to save, then writes one text file with
 * the versions and the recent logs, the page's console errors among them. Null when the user cancelled.
 */
export async function saveProblemLog(appVersion?: string): Promise<string | null> {
  if (typeof window.__webviewAction !== 'function') throw new Error('The logs are saved by the desktop app; the dev browser has no host')
  const res = await action<{ filePath?: string; cancelled?: boolean }>('saveProblemLog', { appVersion })
  return res.filePath ?? null
}

/**
 * A served PDF result from the service (`triggerHbDownload` / `restoreHbPdf`): the URL the
 * viewer can load. Dev loads it through the same-origin `/khs-file` proxy by capability
 * handle; the hosted page has no HTTP host, so the C# host serves the file's PATH from a
 * WebView2 virtual host instead (the same `openLocalFile` op every local file uses).
 */
async function servedPdfUrl(r: { handle?: string; path?: string }): Promise<string | null> {
  if (!r.handle) return null
  if (typeof window.__webviewAction !== 'function') return `/khs-file/${r.handle}`
  if (!r.path) return null
  const hosted = await openLocalFileOp(r.path)
  if (!hosted?.url) console.error('[hb-download] host could not serve the PDF', { path: r.path, reply: hosted })
  return hosted?.url || null
}

/**
 * Restore a HebrewBooks PDF tab from a persisted book ID.
 * The service checks the local folder first, then its cache (no download). A miss returns
 * redownload — and, like the download flow, the re-download is kicked off here and finishes
 * through the hbPdfReady / hbPdfCancelled events so the store's converting tab is resolved.
 * Returns null on failure.
 */
export async function restoreHbPdf(
  bookId: string,
  bookTitle: string,
  tabId: string,
  localFolder?: string,
): Promise<{ url: string; path?: string } | { redownload: true } | null> {
  try {
    const r = await serviceCall<{ handle?: string; path?: string; redownload?: boolean; error?: string }>(
      'restoreHbPdf',
      { bookId, localFolder: localFolder || '' },
    )
    const url = await servedPdfUrl(r)
    if (url) return { url, path: r?.path || undefined }
    if (r?.redownload) {
      triggerHbDownload(bookId, bookTitle, tabId, localFolder, navigator.onLine)
      return { redownload: true }
    }
    console.error('[hb-download] restoreHbPdf: no PDF and no redownload', { bookId, reply: r })
    return null
  } catch (err) {
    console.error('[hb-download] restoreHbPdf failed', { bookId }, err)
    return null
  }
}

/**
 * Notify C# that a local file tab was closed so it can decrement the virtual host ref count.
 * Only relevant for local files (not cache-based files).
 */
export function disposeLocalFileHost(filePath: string): void {
  if (!hasHostBridge || !filePath) return
  action('disposeLocalFileHost', { filePath }).catch(logged('bridge: action'))
}

/**
 * True when the host serves this page origin (http://kitvei-pages-<n>) by a plain folder mapping: no service worker
 * to wait for, so no anchor (htmlPageAnchors.ts). False for the service-worker route, or without a host.
 */
export async function htmlPageIsNative(origin: string): Promise<boolean> {
  if (!hasHostBridge) return false
  const reply = (await action('htmlPageMode', { origin })) as { native?: boolean } | null
  return !!reply?.native
}

/**
 * Toggle the host user control visibility — pops the viewer out into a floating window
 * or returns it to the VSTO task pane / host form.
 */
/**
 * Tells the host whether a Torah website's iframe has keyboard focus: while it does, the host
 * takes the app's shortcut keys from it (AppViewerSiteShortcuts.cs). No-op without a host.
 */
export function reportSiteFrameFocus(focused: boolean): void {
  if (typeof window.__webviewAction !== 'function') return
  void action('siteFrameFocus', { focused }).catch(logged('bridge: action'))
}

/**
 * Private memory (MB) of each website iframe's process, by frame name ("site-<tab id>"),
 * measured by the host from WebView2's process list. Null without a host (dev).
 */
export async function measureSiteFrameMemory(): Promise<Record<string, number> | null> {
  if (typeof window.__webviewAction !== 'function') return null
  try {
    const reply = await action<{ frames?: Record<string, number> }>('siteFrameMemory')
    return reply?.frames ?? null
  } catch {
    return null
  }
}

/** Ceiling for a single hosted reset step. Generous: the FTS wipe legitimately blocks
 *  until an in-flight index merge drains, which is slow but finite. */
const RESET_STEP_TIMEOUT_MS = 30_000

/**
 * Full app reset — deletes the FTS index, resets C# settings, then reloads.
 * Called by resetEverything() in features/settings/appResetState.ts, which wipes
 * the local databases first — do not call this directly.
 */
/** What "Reset the app" does only when the user ticks it in the confirm dialog. */
export interface AppResetChoices {
  /** Delete the user's highlights, notes, bookmarks and added editions. */
  deleteNotes: boolean
  /** Remove the added libraries from the list (their files stay on disk). */
  removeLibraries: boolean
  /** Delete every search index (library, catalog, files, UserSpace, HebrewBooks) and build it again. */
  deleteIndexes: boolean
  /** Put the search indexes back in their default folder beside the app. */
  defaultIndexFolder: boolean
}

/**
 * The chosen extras of the app reset. Runs before clearSeforimDbPath, which restarts the
 * service. Each step is on its own so one failing does not skip the others.
 */
async function applyAppResetChoices(choices: AppResetChoices): Promise<void> {
  // Each step has its own timeout, so a slow one cannot still be running when the reset
  // goes on to restart the service.
  if (choices.deleteNotes) {
    await withTimeout(serviceCall('deleteAllUserData').catch(logged('bridge: deleteAllUserData')), RESET_STEP_TIMEOUT_MS)
  }
  if (choices.removeLibraries) {
    const listed = await serviceCall<{ rows?: { slot: number }[] }>('listAdditionalLibraries')
      .catch(logged('bridge: listAdditionalLibraries', null))
    for (const library of listed?.rows ?? []) {
      await withTimeout(
        serviceCall('removeAdditionalLibrary', { slot: library.slot }).catch(logged('bridge: removeAdditionalLibrary')),
        RESET_STEP_TIMEOUT_MS,
      )
    }
  }
  if (choices.defaultIndexFolder) {
    for (const location of ['userSpace', 'hebrewBooks'] as const) {
      // No timeout: a move to another drive takes long, and the service restart below would cut it off for good
      const moved = await folderIndexSetLocation(location, '').catch(logged('bridge: folderIndexSetLocation', null))
      if (moved?.moveError) console.error(`[bridge] reset: moving the ${location} indexes:`, moved.moveError)
    }
  }
  // Last: it restarts the service too (the index moves to the default folder at its start).
  if (choices.defaultIndexFolder) {
    await withTimeout(serviceCall('setFtsIndexFolder', { path: '' }).catch(logged('bridge: setFtsIndexFolder')), RESET_STEP_TIMEOUT_MS)
  }
}

export async function resetHostApp(choices: AppResetChoices): Promise<void> {
  // The catalog TOC index is reset the same way in both modes now that the hosted app has its
  // own handler for it. It used to be an unguarded serviceCall sitting above this branch, on
  // the claim that "serviceCall reaches the service in both modes" — it does not: serviceClient
  // discovers the service through the DEV SERVER's /khs-endpoint route, which does not exist in
  // the hosted app. Discovery then retries the full 82 attempts before giving up (backoff caps
  // at 1s, so ~77s), and postRpc re-enters discovery on each of its own 6 attempts — minutes,
  // not seconds. As the first awaited step here, that one line stalled the entire reset and
  // then failed, with nothing shown — the "reset does nothing" report.
  if (choices.deleteIndexes) {
    await withTimeout(resetCatalogTocIndex(), RESET_STEP_TIMEOUT_MS)
    for (const location of ['userSpace', 'hebrewBooks'] as const) {
      // No timeout: it returns once the old indexes are deleted, which the service restart below must not cut off
      const error = await folderIndexReset(location).catch(logged('bridge: folderIndexReset', null))
      if (error) console.error(`[bridge] reset: the ${location} indexes:`, error)
    }
  }

  if (typeof window.__webviewAction !== 'function') {
    // Dev: the C# host doesn't exist, so reset the indexes through the service, then reload.
    // Browser storage is NOT touched here — resetEverything() has already wiped every database
    // and the whole kitvei-hakodesh.* localStorage namespace before calling this. A raw
    // localStorage.clear() used to sit here, which both duplicated that work and reached
    // outside the app's namespace.
    if (choices.deleteIndexes) {
      await serviceCall('ftsResetIndex').catch(logged('bridge: serviceCall'))
      await serviceCall('resetDocumentLocatorIndex').catch(logged('bridge: serviceCall'))
    }
    // The excluded folders live in a file beside the file index, which no index wipe touches.
    // Before clearSeforimDbPath: that call restarts the service.
    await setExcludedFolders([]).catch(logged('bridge: setExcludedFolders'))
    await applyAppResetChoices(choices)
    // Forget the saved database path, exactly as the hosted 'resetSettings' step below does
    // by deleting the whole settings subtree. Without this, dev kept the registry value and
    // the resolver's first step (saved choice, file still present) short-circuited before it
    // could probe — so a reset on a machine with both libraries installed stayed on whichever
    // one had been chosen instead of returning to the Otzaria-first default.
    // Warn rather than swallow silently. The two calls above fail visibly — a stale index
    // rebuilds itself — but this one failing leaves the saved path in place permanently and
    // the reset looks like it worked, which is the exact bug this call was added to fix.
    await serviceCall('clearSeforimDbPath').catch((e) => {
      console.warn('[bridge] reset could not clear the saved database path:', e)
    })
    // Hosted 'resetSettings' below deletes the WHOLE KitveiHakodesh subtree, so dev has to
    // clear the other shared settings by hand or the same button leaves different state
    // behind depending on the mode. This is the only one dev can observe and act on; the rest
    // of the subtree (window geometry, title-bar colours) is hosted-only and meaningless here,
    // and HebrewBooks/CsvLastUpdated has no dev-reachable clear — it only re-downloads a CSV.
    await clearHbLocalFolder().catch(logged('bridge: clearHbLocalFolder'))
    window.location.reload()
    return
  }

  // Each hosted step replies as soon as its work is QUEUED, not when it completes — the wipes
  // have to drain in-flight index builds first, which takes tens of seconds on a large index
  // and is exactly what made the reset look frozen. The timeouts are therefore a safety net
  // against a lost reply, not the normal path.
  //
  // The three wipes run concurrently with each other and with the reloaded page's startup;
  // only DeleteFtsIndex has an ordering guarantee, and it is the one that needs it. Its
  // handler posts to a single-consumer actor that the reloaded page's OnDbReady also posts
  // to, so the rebuild cannot overtake the wipe. The other two each own their own index
  // directory and gate readers behind their own readiness check, so nothing they race with
  // can observe a half-wiped state. Do not add a fourth step here assuming a shared queue.
  // The service owns every index and data setting in both runtimes; only the host-side
  // window and theme settings are still the WebView2 host's to reset.
  if (choices.deleteIndexes) {
    await withTimeout(serviceCall('ftsResetIndex'), RESET_STEP_TIMEOUT_MS)
    await withTimeout(serviceCall('resetDocumentLocatorIndex'), RESET_STEP_TIMEOUT_MS)
  }
  // The excluded folders live in a file beside the file index, which no index wipe touches.
  // Before clearSeforimDbPath: that call restarts the service.
  await withTimeout(setExcludedFolders([]), RESET_STEP_TIMEOUT_MS)
  await applyAppResetChoices(choices)
  await withTimeout(serviceCall('clearSeforimDbPath'), RESET_STEP_TIMEOUT_MS)
  await withTimeout(clearHbLocalFolder(), RESET_STEP_TIMEOUT_MS)
  await withTimeout(action('resetSettings'), RESET_STEP_TIMEOUT_MS)
  // clearBrowsingData is set ONLY here. The same action is sent by seforimDb.onDbReady after
  // a DB-path change, where clearing would wipe tabs and last-read positions the user never
  // asked to lose. Safe on this path: resetEverything() has already dropped that storage.
  action('reload', { clearBrowsingData: true }).catch(() => window.location.reload())
}

/**
 * Resolve when `p` settles or the timeout elapses, whichever comes first — never rejects.
 *
 * Every step of the reset is best-effort by design: the reload at the end is what the user
 * actually needs, and no individual failure should be able to prevent it.
 */
function withTimeout(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    p.then(
      () => {
        clearTimeout(timer)
        resolve()
      },
      () => {
        clearTimeout(timer)
        resolve()
      },
    )
  })
}

/** One catalog TOC hit as it comes off the wire, from either transport. */
export type CatalogTocHit = {
  bookId: number
  /** -1 = no resolved line. */
  lineIndex: number
  /** " / "-joined TOC segments WITHOUT the book title (prefixed client-side); "" for a title hit. */
  tocPath: string
  /** 0 = book-title hit, 1+ = TOC depth. */
  level: number
  treeOrder: number
}

export type CatalogTocSearchResult = {
  /** False while no index is available yet (first build) — the caller retries. */
  ready: boolean
  results: CatalogTocHit[]
  /** True when a newer search superseded this one — discard and retry. */
  superseded?: boolean
  error?: string | null
  /** With ready = false: the seforim DB is missing — the index can never become ready. */
  dbMissing?: boolean
  /** Build progress while not ready. */
  builtBooks?: number
  totalBooks?: number
  /** With ready = false: the last build failed and none is running — stop retrying. */
  buildFailure?: string | null
  /** The last build failed and an automatic retry is running now. */
  retryingAfterBuildFailure?: boolean
  /** Not built yet; a timed retry is pending (DB mid-update, index locked). Transient. */
  waiting?: boolean
  /** A build is running; with ready = true the results are partial. */
  indexing?: boolean
}

/** Where the catalog TOC index stands (catalogTocStatus wire shape, camelCased). */
export type CatalogTocIndexStatus = {
  ready: boolean
  indexing: boolean
  builtBooks: number
  totalBooks: number
  dbMissing: boolean
  buildFailure?: string | null
  retryingAfterBuildFailure?: boolean
  waiting?: boolean
}

/** Catalog TOC index status. Polled only while a build is known to run. */
export function catalogTocIndexStatus(): Promise<CatalogTocIndexStatus | null> {
  return serviceCall<CatalogTocIndexStatus>('catalogTocStatus').catch(logged('bridge: catalogTocIndexStatus', null))
}

/**
 * Search the catalog TOC index (search engine) — book titles and full TOC paths in one query.
 * The KitveiHakodesh service owns the index in both runtimes; serviceClient delivers
 * camelCase keys, so the result needs no per-mode normalisation.
 */
export async function catalogTocSearch(query: string): Promise<CatalogTocSearchResult> {
  return serviceCall<CatalogTocSearchResult>('catalogTocSearch', { query })
}

/** Segments of the quick search's list: bit n of a mask = segment n (Core GlobalQuickSearchSegment). */
export const GLOBAL_SEARCH_SEGMENT = { catalog: 0, hebrewBooks: 1, files: 2, addins: 3 } as const

/** One row of the quick search's list: only the fields of its `kind` (a segment) are filled. */
export type GlobalSearchRow = {
  kind: number
  bookId: number
  /** -1 = no resolved line. */
  lineIndex: number
  /** " / "-joined TOC segments WITHOUT the book title; "" for a book. */
  tocPath: string
  level: number
  treeOrder: number
  /** Catalog: the query is exactly this entry's address (issue #440). */
  exact?: boolean
  hebrewBook?: import('@/features/hebrewbooks/hebrewBooksCatalog').HebrewBook | null
  file?: FileSystemSearchHit | null
}

/** The quick search's one answer (Core GlobalQuickSearch): counts, the first window, and an id to read the rest by range. */
export type GlobalSearchResponse = {
  /** The catalog index's status fields (totalMatches = its full match count); its rows are not here. */
  catalog: CatalogTocSearchResult & { totalMatches?: number }
  searchId: string
  /** Rows per segment, indexed by GLOBAL_SEARCH_SEGMENT. */
  counts: number[]
  firstRows: GlobalSearchRow[]
  /** The file index is still being built: no file rows because of that, not because nothing matched. */
  filesNotReady?: boolean
  /** Estimated build progress 0-100 with filesNotReady; -1 = unknown. */
  filesProgressPercent?: number
  /** The file search failed (diagnostic text). */
  filesError?: string | null
  /** Service-side ms per source [catalog, hebrewBooks, files], -1 = unfinished (diagnostics). */
  sourceMs?: number[]
}

/**
 * The home bar's and address bar's quick search: catalog, HebrewBooks and computer files in ONE
 * service call. `query` has its source prefix already removed; `fileQuery` is the same query as the
 * file index spells it; `segmentOrder` lists the four segments in display order and `segmentMask`
 * picks the ones shown (0 = all); `sources` (same bits, 0 = all) says which sources this call runs.
 * Nothing is capped: read rows by range with `globalSearchRows`.
 */
export async function globalSearch(
  query: string, fileQuery: string, localFolder: string | undefined, segmentOrder: number[], segmentMask: number,
  sources = 0,
): Promise<GlobalSearchResponse> {
  return serviceCall<GlobalSearchResponse>('globalSearch', {
    query, fileQuery, localFolder: localFolder ?? '', segmentOrder, segmentMask, sources,
  })
}

/** The book catalog page's own search: the catalog only, optionally narrowed to some shelves. Rows are read by range with `globalSearchRows`. */
/** booksOnly: book titles only, no table-of-contents entries (the notebooks catalog). */
export async function catalogSearch(query: string, categoryIds: number[], firstRows = 0, booksOnly = false): Promise<GlobalSearchResponse> {
  return serviceCall<GlobalSearchResponse>('catalogSearch', { query, categoryIds, firstRows, booksOnly })
}

/** Rows [from, to) of an open quick search over the segments in `mask`; found = false once newer searches replaced it. */
export async function globalSearchRows(searchId: string, mask: number, from: number, to: number): Promise<{ found: boolean; rows: GlobalSearchRow[] }> {
  return serviceCall<{ found: boolean; rows: GlobalSearchRow[] }>('globalSearchRows', { searchId, mask, from, to })
}

/** One UserSpace root as the search sees it: a catalog category OR a computer folder. */
/** A user-space folder kept by its drive's identity (any drive but the system drive): found whatever letter the drive has now. */
export type UserSpaceVolumeRef = { volumeId: string; volumeSerial: number; volumeLabel: string; relativePath: string }

export type UserSpaceSearchRoot = { categoryId?: number; folder?: string; volume?: UserSpaceVolumeRef }

/** Gives the service user-space folders kept by drive identity: it indexes them per drive while connected. Only adds. */
export async function addUserSpaceVolumeFolders(folders: UserSpaceVolumeRef[]): Promise<void> {
  await serviceCall('addUserSpaceVolumeFolders', { folders })
}

/** The user removed a folder kept by drive identity: the service drops it from that drive's index (the last one, the index). */
export async function removeUserSpaceVolumeFolder(folder: UserSpaceVolumeRef): Promise<void> {
  await serviceCall('removeUserSpaceVolumeFolder', folder)
}

/** Each folder kept by drive identity under its drive's current letter; "" while the drive is not connected. */
export async function resolveUserSpaceVolumeFolders(folders: UserSpaceVolumeRef[]): Promise<string[]> {
  if (!folders.length) return []
  const r = await serviceCall<{ paths?: string[] }>('resolveUserSpaceVolumeFolders', { folders })
  return folders.map((_, i) => r?.paths?.[i] ?? '')
}

/** A frame at once and one each time drives come or go (plugged in, pulled, given another letter). Abort `signal` to stop. */
export function userSpaceVolumesStream(signal?: AbortSignal): AsyncGenerator<{ version: number }, void, void> {
  return serviceStream<{ version: number }>('userSpaceVolumesStream', {}, signal)
}

/** One `userSpaceSearch` hit: a catalog hit (bookId > 0, tocPath "" for a book title) or a file (filePath). */
export type UserSpaceSearchHit = { bookId: number; lineIndex: number; tocPath: string; filePath: string; title?: string; displayFolder?: string; /** A file hit: last modified, Unix ms; 0 = unknown. */ modifiedDate?: number }

/** Result of `userSpaceSearch`. The not-ready fields mean what they mean on CatalogTocSearchResult. */
export type UserSpaceSearchResult = Omit<CatalogTocSearchResult, 'results'> & { hits: UserSpaceSearchHit[] }

/**
 * Search under the UserSpace roots only: the catalog index filtered to the root categories and
 * the file index filtered to the root folders, merged into ONE list ranked by the catalog
 * search's own rules (Core UserSpaceSearch). Roots go in the user's order - the last tiebreak.
 */
export async function userSpaceSearch(query: string, roots: UserSpaceSearchRoot[]): Promise<UserSpaceSearchResult> {
  return serviceCall<UserSpaceSearchResult>('userSpaceSearch', { query, roots })
}

/** A folder search's hits as the service packs them (Core UserSpaceFolderTextSearchChunk): columns of numbers and one block of UTF-8 text; see folderSearchResults.ts. */
export type FolderTextSearchChunk = import('@/features/user-space/folderSearchResults').FolderSearchWireChunk

/** A folder search's hits found after file `fromFile` (packed), the file the next poll asks from, and how far it got (filesTotal -1 = still listing). */
export type FolderTextSearchProgress = {
  chunks: FolderTextSearchChunk[]
  nextFile: number
  filesSearched: number
  filesTotal: number
  filesFailed: number
  done: boolean
  /** Files of the listing, from its start, searched with their hits delivered: a later search of the same listing continues from here. */
  donePrefix: number
  /** The listing's file at index donePrefix - 1: a continuing search checks it still stands there. */
  prefixPath: string
  found: boolean
}

/**
 * Full-text search of computer folders WITHOUT an index (Core UserSpaceFolderTextSearch): every file
 * FastDocView reads under `folders` (minus `skipped`) is searched with FastDocView's own search, in the
 * background. Returns the search id; poll it with folderTextSearchPoll, stop it with folderTextSearchCancel.
 */
/** A scope a folder search covered: its folders (or single files) less what was skipped under them. */
export type FolderTextSearchScope = { folders: string[]; skipped: string[] }

/** `searched`: scopes this query already read (a widened filter) - their files are left out. */
export async function folderTextSearchStart(
  query: string, folders: string[], skipped: string[], matchCase = false, searched: FolderTextSearchScope[] = [], maxWordDistance?: number,
  requireOrdered = false, skipFiles = 0, onlyFiles?: string[], skipAfterPath?: string,
): Promise<string> {
  return (await serviceCall<{ value: string }>('userSpaceFolderTextSearchStart', {
    query, folders, skipped, matchCase, searched, maxWordDistance, requireOrdered, skipFiles, onlyFiles, skipAfterPath,
  })).value
}

/** "The moment the files were read" (Core UserSpaceFolderChangeMarker): journal positions where the journal can be read, and the time.
 *  The journal numbers are decimal text (64-bit). textVersion: how the service read the files' text (missing in a marker stored before). */
export type FolderChangeMarker = { cursors: { drive: string; journalId: string; nextUsn: string }[]; utcMs: number; textVersion?: number }
/** What changed under the folders since a marker (Core UserSpaceFolderChanges), and the marker to scan from next. */
export type FolderChanges = { changed: string[]; deleted: string[]; marker: FolderChangeMarker; usedJournal: boolean }

/** Taken BEFORE a search starts, so a file written while it runs is found again by the next scan. */
export async function folderChangeMarker(folders: string[]): Promise<FolderChangeMarker> {
  return serviceCall<FolderChangeMarker>('userSpaceFolderChangeMarker', { folders })
}

/** The files under `folders` written, created or removed since `marker`; `knownPaths` = the files the stored results have hits in. */
export async function folderChangeScan(folders: string[], skipped: string[], marker: FolderChangeMarker, knownPaths: string[]): Promise<FolderChanges> {
  return serviceCall<FolderChanges>('userSpaceFolderChangeScan', { folders, skipped, marker, knownPaths })
}

export async function folderTextSearchPoll(searchId: string, fromFile: number): Promise<FolderTextSearchProgress> {
  return serviceCall<FolderTextSearchProgress>('userSpaceFolderTextSearchPoll', { searchId, fromFile })
}

export async function folderTextSearchCancel(searchId: string): Promise<void> {
  await serviceCall('userSpaceFolderTextSearchCancel', { searchId })
}

// ── Indexed folder search (Core UserSpaceFolderIndexes): one engine index per added folder, searched together ──

/** Where one folder index stands (Core UserSpaceFolderIndexState). */
export type FolderIndexState = {
  folder: string
  phase: 'opening' | 'queued' | 'building' | 'ready' | 'failed'
  filesChecked: number
  /** -1 while the folder is still being listed. */
  filesToCheck: number
  filesIndexed: number
  filesFailed: number
  documents: number
  /** PDFs whose page texts the service has not extracted yet (pdf.js in the background). */
  pdfsWaitingForText: number
  /** PDFs pdf.js could not read since the service started; indexed without text until the file changes. */
  pdfsFailed: number
  /** The latest PDF failures in full (path, then the error), newest first; "" when none. */
  pdfFailures: string
  /** Unix ms of the last complete pass; 0 = the first build has not finished. */
  lastPassUtcMs: number
  error: string
  fmSidecarProblem: string
  /** False while the folder's drive is not connected: its files are hidden, not deleted. */
  connected?: boolean
  /** The HebrewBooks folder's own index: that page's, not one of the user space's. */
  isHebrewBooks?: boolean
  /** The user paused this index: no building until resumed. */
  paused?: boolean
}
export type FolderIndexStatus = { indexes: FolderIndexState[] }

/** The library full-text search's options (Core UserSpaceFolderIndexSearchOptions). */
export type FolderIndexSearchOptions = { query: string; maxWordDistance?: number; requireOrdered?: boolean; ocrVariants?: boolean; contextWords?: number }

/** One frame of `userSpaceFolderIndexSearchStream`: hits packed as the folder search packs them, with noteIndexes / scores / wordDistances filled. */
export type FolderIndexSearchFrame = {
  chunks: FolderTextSearchChunk[]
  hitsDelivered: number
  hitCount: number
  done: boolean
  /** First frame only: requested folders no index covers. */
  notIndexedFolders: string[]
  notices: string[]
  unreadableHits: number
  /** First frame: the search's id, for its hits' snippets (`folderIndexSnippets`). */
  searchId?: number
  /** First frame: what the searched folders' indexes held (`folderIndexStamp` gives the same text while nothing in them changed). */
  indexStamp?: string
}

/** What the folder indexes hold now under `folders`, as one text ("" = no connected index holds them): kept results are current while
 *  it equals their search's `indexStamp`. */
export async function folderIndexStamp(folders: string[]): Promise<string> {
  return (await serviceCall<{ stamp: string }>('userSpaceFolderIndexStamp', { folders })).stamp
}

/** The index holding `path` takes in its changed files; resolves when that is over, whether or not the file could be read. */
export async function folderIndexUpdateFile(path: string, signal: AbortSignal): Promise<void> {
  await serviceCall('userSpaceFolderIndexUpdateFile', { path }, signal, { background: true })
}

/**
 * The snippets of an indexed search's hits the page shows (sent pending: path and relevance only), by their place in the search's
 * order and their line ids. A stale `searchId` (a restored tab) makes the service search `options` over `folders` again; the answer
 * names the id to ask with next. The chunk holds the hits in the order asked (an unreadable one: empty text; one whose file changed since the search: flag bit 4). A PDF hit's page is
 * read again by the service (PDFium) for its snippet.
 */
export async function folderIndexSnippets(request: {
  searchId: number; options: FolderIndexSearchOptions; folders: string[]; hitIndexes: number[]; lineIdHighs: number[]; lineIdLows: number[]
}): Promise<{ searchId: number; chunk: FolderTextSearchChunk }> {
  return serviceCall('userSpaceFolderIndexSnippets', request)
}

/** Strips of PDF pages drawn by the service (PDFium) `widthPx` wide: strip i of page `pages[i]`, centred on `words[i]` (found in the
 *  page's text; else around `centers[i]`, a fraction of the page's height). Per strip a grayscale PNG (empty: not drawable) and
 *  its word boxes (4 numbers each: x of the width, y of the strip; `markEnds`). `wholePages[i]`: the whole page instead. */
// `positions`: per strip, the hit's matched word positions from the index (those exact words are boxed; empty = `words`)
export async function pdfPageImages(request: { path: string; pages: number[]; words: string[][]; centers: number[]; wholePages?: boolean[]; positions?: number[][]; pageTops?: boolean[]; widthPx: number }): Promise<{ pngs: Uint8Array[]; markEnds: number[]; marks: number[] }> {
  return serviceCall('pdfPageImages', request)
}

/** The places of indexed-search PDF hits (by engine line id halves), read without their text: pages (-1 = not a PDF page) and the
 *  matched word positions of each (a run per hit, `positionEnds`; empty when the search is gone). */
export async function folderIndexHitPlaces(request: { searchId: number; lineIdHighs: number[]; lineIdLows: number[] }): Promise<{ pages: number[]; positionEnds: number[]; positions: number[] }> {
  return serviceCall('userSpaceFolderIndexHitPlaces', request)
}

/** The TOC paths (outline entries from the top down) of pages of a PDF; an empty path = none over that page. */
export async function pdfTocPaths(request: { path: string; pages: number[] }): Promise<{ paths: string[][] }> {
  return serviceCall('pdfTocPaths', request)
}

/** The TOC paths (headings over each hit's block, top level first) of indexed files' hits in FastDocView formats; null = the
 *  file could not be read now (ask again later), [] = no heading over the block. */
export async function folderIndexTocPaths(request: { paths: string[]; blocks: number[] }): Promise<{ paths: (string[] | null)[] }> {
  return serviceCall('userSpaceFolderIndexTocPaths', request)
}

/** A range of a result file's blocks and the file's block count (-1 = cannot be read now). `indexed` false: read from the file itself. */
export async function folderIndexBlocks(request: { path: string; from: number; count: number; indexed: boolean }): Promise<{ texts: string[]; blockCount: number }> {
  return serviceCall('userSpaceFolderIndexBlocks', request)
}

/** Indexes a folder: a new index built in the background, or the indexed folder that already holds it (`created` false). */
export async function folderIndexAdd(folder: string, location?: FolderIndexLocationKind): Promise<{ folder: string; indexFolder: string; created: boolean }> {
  return serviceCall('userSpaceFolderIndexAdd', { folder, location })
}

/** Removes a folder's index and deletes its directory; `deleteError` names files left behind ("" when none). */
export async function folderIndexRemove(folder: string): Promise<{ removed: boolean; deleteError: string; directory: string }> {
  return serviceCall('userSpaceFolderIndexRemove', { folder })
}

/** Pauses or resumes a folder's index (kept across restarts); false when no index holds the folder. */
export async function folderIndexSetPaused(folder: string, paused: boolean): Promise<boolean> {
  return serviceCall('userSpaceFolderIndexSetPaused', { folder, paused })
}

/** The two places folder indexes are kept (Core UserSpaceFolderIndexLocations): the HebrewBooks folder's index, and every other. */
export type FolderIndexLocationKind = 'userSpace' | 'hebrewBooks'

/** Where a place's indexes are kept (Core UserSpaceFolderIndexLocationResult). */
export type FolderIndexLocation = {
  location: FolderIndexLocationKind
  /** The folder the user chose; '' = beside the app. */
  folder: string
  /** The directory the indexes are in now. */
  directory: string
  defaultDirectory: string
  /** After a move: the indexes that could not be moved (they stay where they were); '' = all moved. */
  moveError: string
}

export async function folderIndexGetLocation(location: FolderIndexLocationKind): Promise<FolderIndexLocation> {
  return serviceCall('userSpaceFolderIndexGetLocation', { location })
}

/** Keeps the place's indexes in `folder` ('' = beside the app) and moves the existing ones there now (their build goes on). */
export async function folderIndexSetLocation(location: FolderIndexLocationKind, folder: string): Promise<FolderIndexLocation> {
  return serviceCall('userSpaceFolderIndexSetLocation', { location, folder })
}

/** Deletes the place's indexes and builds them again in the background; '' or what went wrong, one line per index. */
export async function folderIndexReset(location: FolderIndexLocationKind): Promise<string> {
  return serviceCall('userSpaceFolderIndexReset', { location })
}

/** An index of another installation or computer (Core UserSpaceFolderIndexFound). */
export type ImportableFolderIndex = {
  directory: string
  /** The folder it indexes, as it was called there. */
  folder: string
  isHebrewBooks: boolean
  sizeBytes: number
  /** The folder here that holds the same files; '' = not found by that path. */
  targetFolder: string
}

/** The indexes in a folder the user picked (an index folder, or another installation's folder), without the ones in use here. */
export async function folderIndexFindImportable(folder: string): Promise<ImportableFolderIndex[]> {
  return (await serviceCall<{ indexes: ImportableFolderIndex[] }>('userSpaceFolderIndexFindImportable', { folder })).indexes
}

/** Copies the index in `source` here as the index of `folder` (the same files on this computer). 'exists': the folder has an index and
 *  `replace` was not given; 'inside': the indexed `folder` answered is around it; 'olderLayout': an older version's, not readable now. */
export async function folderIndexImport(source: string, folder: string, replace: boolean): Promise<{ outcome: 'imported' | 'exists' | 'inside' | 'olderLayout'; folder: string }> {
  return serviceCall('userSpaceFolderIndexImport', { source, folder, replace })
}

export async function folderIndexStatus(): Promise<FolderIndexStatus> {
  return serviceCall<FolderIndexStatus>('userSpaceFolderIndexStatus', {})
}

/** The files under `folder` a search does not find (Core UserSpaceFolderIndexUnsearchableFiles): indexed with no text, or text not read yet. */
export async function folderIndexUnsearchableFiles(folder: string): Promise<{ noText: string[]; textPending: string[] }> {
  return serviceCall('userSpaceFolderIndexUnsearchableFiles', { folder })
}

/** Status snapshots while any index is queued or building; ends on its own. Abort `signal` to stop listening. */
export function folderIndexStatusStream(signal?: AbortSignal): AsyncGenerator<FolderIndexStatus, void, void> {
  return serviceStream<FolderIndexStatus>('userSpaceFolderIndexStatusStream', {}, signal)
}

/** Searches the indexes holding `folders` as ONE search (global counts), hits in arrival order until a frame with done. Abort `signal` to cancel. */
export function folderIndexSearchStream(options: FolderIndexSearchOptions, folders: string[], signal?: AbortSignal): AsyncGenerator<FolderIndexSearchFrame, void, void> {
  return serviceStream<FolderIndexSearchFrame>('userSpaceFolderIndexSearchStream', { options, folders }, signal)
}

/** The user's DT search (hbsearch.exe, Core HebrewBooksDtSearchHost): exe ("" = the installed service's) and library ("" = found by hbsearch). */
export type HebrewBooksDtSearchConfig = { exePath: string; dataRoot: string }
/** hbsearch's switches, each for the whole query (Core HebrewBooksDtSearchSwitches). */
export type HebrewBooksDtSearchSwitches = {
  spelling: boolean
  gematria: boolean
  numberGender: boolean
  aramaic: boolean
  abbreviations: boolean
  skipPersonal: boolean
  sort: 'hitcount' | 'bookname' | 'author' | 'place' | 'year' | 'id'
}
/** A DT search: where, its switches, and the same search in our own query language (for the opened book). */
export type HebrewBooksDtSearchRequest = HebrewBooksDtSearchConfig & {
  switches: HebrewBooksDtSearchSwitches
  bookQuery: string
  bookDistance: number
}
export type HebrewBooksDtSearchStatus = {
  installedExePath: string
  exePath: string
  usesInstalledService: boolean
  running: boolean
  searchable: boolean
  warmingUp: boolean
  reason: string
  dataRoot: string
  /** This hbsearch waits for a one-time Windows permission (`hebrewBooksDtSearchAllowPort`). */
  needsPortPermission: boolean
  error: string
}

/** The DT search's state; `start`: start hbsearch when nothing answers. Never rejects for hbsearch's own failures (they are in `error`). */
export async function hebrewBooksDtSearchStatus(config: HebrewBooksDtSearchConfig, start: boolean): Promise<HebrewBooksDtSearchStatus> {
  return serviceCall('hebrewBooksDtSearchStatus', { config, start })
}

/** Asks Windows, once, for the port HebrewBooks' own hbsearch needs (an administrator's consent); false = declined. */
export async function hebrewBooksDtSearchAllowPort(): Promise<boolean> {
  return !(await serviceCall<{ cancelled: boolean }>('hebrewBooksDtSearchAllowPort', {})).cancelled
}

/** Stops our own copy of hbsearch.exe (the installed service is never touched). */
export async function hebrewBooksDtSearchStop(): Promise<void> {
  await serviceCall('hebrewBooksDtSearchStop', {})
}

/** The HebrewBooks search through the DT search: frames shaped as `folderIndexSearchStream`'s (a PDF page hit per book, its page 0:
 *  `hebrewBooksDtSearchHitPage` tells it). */
export function hebrewBooksDtSearchStream(request: HebrewBooksDtSearchRequest, options: FolderIndexSearchOptions, signal?: AbortSignal): AsyncGenerator<FolderIndexSearchFrame, void, void> {
  return serviceStream<FolderIndexSearchFrame>('hebrewBooksDtSearchStream', dtSearchArgs(request, options), signal)
}
const dtSearchArgs = ({ exePath, dataRoot, switches }: HebrewBooksDtSearchRequest, options: FolderIndexSearchOptions) =>
  ({ config: { exePath, dataRoot }, switches, options })

/** The page of a found book's first hit (1-based; 0 = not known) and the hit's word positions on it. hbsearch answers one book at a time. */
export async function hebrewBooksDtSearchHitPage(request: HebrewBooksDtSearchRequest, options: FolderIndexSearchOptions, path: string, signal?: AbortSignal): Promise<{ page: number; positions: number[] }> {
  return serviceCall('hebrewBooksDtSearchHitPage', { search: dtSearchArgs(request, options), path, bookQuery: request.bookQuery, bookDistance: request.bookDistance }, signal)
}

/** The user picks hbsearch.exe (only picks: the page saves it); null = cancelled. */
export async function pickHbsearchExe(): Promise<string | null> {
  try {
    const picked = typeof window.__webviewAction === 'function'
      ? await action<{ path?: string; cancelled?: boolean; error?: string }>('pickHbsearchExe')
      : await serviceCall<{ path?: string; cancelled?: boolean }>('pickHbsearchExe', {})
    if (picked && 'error' in picked && picked.error) console.error('[bridge] pickHbsearchExe failed in the host: ' + picked.error)
    if (!picked || picked.cancelled || !picked.path) return null
    return picked.path
  } catch (err) {
    console.error('[bridge] pickHbsearchExe failed:', err)
    return null
  }
}

/** Why a computer folder cannot be a UserSpace root yet ("" when it can). */
export type UserSpaceFolderReason = '' | 'notFound' | 'notIndexedDrive' | 'excluded' | 'systemFolder'

/**
 * Computer folders UserSpace has by default (the Torat Emet books, when installed), as found by the service (Core
 * UserSpaceDefaultFolders). It keeps no state: the user-space store remembers which it already added.
 */
export async function claimDefaultUserSpaceFolders(): Promise<string[]> {
  try {
    const r = await serviceCall<{ folders?: string[] }>('claimDefaultUserSpaceFolders', {}, undefined, { background: true })
    return r?.folders ?? []
  } catch {
    return []
  }
}

/**
 * The Hebrew names of the default roots (the Torat Emet folders) among the given computer folders, parallel to them, "" for
 * any other folder. Core decides (UserSpaceDefaultFolders.Titles). Throws when the service is unreachable (the caller asks again later).
 */
export async function userSpaceRootTitles(folders: string[]): Promise<string[]> {
  if (!folders.length) return []
  const r = await serviceCall<{ titles?: string[] }>('userSpaceRootTitles', { values: folders })
  return folders.map((_, i) => r?.titles?.[i] ?? '')
}

/** Whether file search covers a folder - UserSpace only accepts folders its search can reach. */
export async function checkUserSpaceFolder(folderPath: string): Promise<{ covered: boolean; reason: UserSpaceFolderReason; volume: UserSpaceVolumeRef | null }> {
  const r = await serviceCall<{ covered?: boolean; reason?: UserSpaceFolderReason; volume?: UserSpaceVolumeRef | null }>('checkUserSpaceFolder', { value: folderPath })
  return { covered: !!r?.covered, reason: r?.reason ?? '', volume: r?.volume ?? null }
}

/** Result of a book-title search (catalogTitleSearch wire shape, camelCased). The not-ready
 *  fields mean what they mean on CatalogTocSearchResult. */
export type CatalogTitleSearchResult = {
  ready: boolean
  /** Matching book ids, best first. Uncapped. */
  bookIds: number[]
  /** The index was reset under this search — discard and retry. */
  superseded?: boolean
  error?: string | null
  dbMissing?: boolean
  builtBooks?: number
  totalBooks?: number
  buildFailure?: string | null
  retryingAfterBuildFailure?: boolean
  waiting?: boolean
}

/**
 * Search book titles (with catalog path and authors) in the catalog index — level-0 docs
 * only, the last word also matched as a prefix. Same index and transport as catalogTocSearch.
 */
export async function catalogTitleSearch(query: string): Promise<CatalogTitleSearchResult> {
  return serviceCall<CatalogTitleSearchResult>('catalogTitleSearch', { query })
}

/**
 * Wipe the catalog TOC index (search engine) so it is rebuilt from the seforim DB.
 *
 * Normally self-healing — the index carries a DB content stamp and rebuilds whenever the
 * seforim DB or the index format version changes — so this exists for the case a stamp
 * cannot catch: an index corrupted in place.
 */
export async function resetCatalogTocIndex(): Promise<void> {
  await serviceCall('catalogTocResetIndex').catch(logged('bridge: serviceCall'))
}

/**
 * Trigger a full DocumentLocator index rebuild on the C# side.
 * The service wipes its files index and re-crawls the NTFS MFT from scratch.
 * Returns as soon as the rebuild has been kicked off — the rebuild itself runs in the
 * background and pushes no events. While it runs, searches wait for the new index and
 * localFileIndexStatus() reports that a build is in progress.
 */
export async function resetDocumentLocatorIndex(): Promise<void> {
  await serviceCall('resetDocumentLocatorIndex').catch(logged('bridge: serviceCall'))
}

/**
 * Read/write the excluded folders list. The service persists it to excluded_folders.json
 * beside the file-search index and applies it at search time, so a change takes effect
 * immediately with no reindex. Listed inline in SettingsPageLocalFileSearchSection, saved on each change.
 */
export async function getExcludedFolders(): Promise<string[]> {
  try {
    const result = await serviceCall<{ folders?: string[] }>('getExcludedFolders')
    return result?.folders ?? []
  } catch {
    return []
  }
}

/** Persist the full replacement list. Returns the list as it stands on disk afterwards. */
export async function setExcludedFolders(folders: string[]): Promise<string[]> {
  const result = await serviceCall<{ folders?: string[]; error?: string }>('setExcludedFolders', {
    folders,
  })
  if (result?.error) throw new Error(result.error)
  return result?.folders ?? []
}

/**
 * Wipe the FTS index so the service rebuilds it from the seforim DB.
 */
export async function resetSearchIndex(): Promise<void> {
  await serviceCall('ftsResetIndex').catch(logged('bridge: serviceCall'))
}

/**
 * Collect environment diagnostics from the C# host.
 * Returns a flat key/value map with process bitness, OS bitness, Office bitness,
 * SQLite.Interop.dll presence/bitness, and assembly paths.
 * Used to diagnose the 0x8007000B SQLite bitness mismatch error.
 */
export async function getDiagnostics(): Promise<Record<string, string> | null> {
  if (typeof window.__webviewAction !== 'function') return null
  try {
    const res = await action<{ diagnostics?: Record<string, string>; error?: string }>(
      'getDiagnostics',
    )
    return res.diagnostics ?? null
  } catch {
    return null
  }
}

/**
 * Toggle fullscreen mode on the host window.
 * Sets FormBorderStyle.None and WindowState.Maximized when entering fullscreen,
 * restores normal state when exiting.
 */
export async function toggleFullscreen(): Promise<void> {
  if (!hasHostBridge) return
  await action('toggleFullscreen').catch(logged('bridge: action'))
}

/**
 * Search the Hebrew Books catalog via the C# database backend.
 * If localFolder is provided, C# stamps hasLocalFile on each result.
 * Returns books as plain objects — caller casts to HebrewBook[].
 */
export function hbSearch(
  query: string,
  localFolder?: string,
  limit?: number,
): Promise<{ books?: unknown[]; superseded?: boolean; error?: string }> {
  const args = { query, localFolder: localFolder || '', ...(limit !== undefined ? { limit } : {}) }
  return serviceCall<{ books: unknown[]; superseded?: boolean }>('hbSearch', args).catch((err) => ({
    error: err instanceof Error ? err.message : 'Search error',
  }))
}

/**
 * Notify C# to warm up the DocumentLocator service in the background.
 * Fire-and-forget — no reply is needed. By the time the user types a query
 * the service will likely already be running and the index ready.
 */
export function fileSystemSearchWarmup(): void {
  serviceCallVoid('locateDocumentsWarmup')
}

export interface FileSystemSearchHit {
  fileName: string
  path: string
  modifiedDate?: number
  /** Non-empty only for Otzaria addin entry points. Value is "תוסף אוצריא: {name}". */
  addinName?: string
  /** Hebrew name to show instead of the file name (Torat Emet books); empty = the file name. */
  displayName?: string
  /** The folder line with Hebrew folder names (Torat Emet books); empty = show `path`. */
  displayFolder?: string
}

/**
 * Search the file system using the DocumentLocator service.
 * Starts the service on demand if it has stopped and waits until the index is ready before returning results.
 * Vue's loading animation covers the wait. Returns up to `max` results (default 200); a negative `max` returns every match.
 * `offset` > 0 asks a further window of the same query and `sort` (the service keeps its ordered matches).
 */
export function fileSystemSearch(
  query: string,
  max = 200,
  offset = 0,
  sort?: string,
  /** Only files with these extensions ('.pdf'); none = all. */
  types?: string[],
  /** Only files anywhere under this folder; none = all. */
  folder?: string,
): Promise<{
  results?: FileSystemSearchHit[]
  total?: number
  error?: string
}> {
  // The service owns the file index (DocumentLocator in-process) and the result shaping.
  return serviceCall<{
    results: FileSystemSearchHit[]
    total: number
  }>('locateDocuments', { query, max, offset, sort, types, folder }).catch((err) => ({
    error: err instanceof Error ? err.message : 'Search error',
  }))
}

/**
 * Whether the file index is currently being built.
 *
 * A search waits for the index, and a first-time crawl can take minutes — long enough
 * that a spinner saying "searching" reads as a hang. The page polls this while a search
 * is outstanding so it can say "building the index" instead.
 *
 * Reports the state as of right now and never prompts. It is not entirely passive on the
 * hosted side — it may start the service — so only poll it while a search is already
 * waiting. Any failure is reported as not-building, because the search call itself is
 * what surfaces real errors.
 */
export type LocalFileIndexStatus = {
  isBuilding: boolean
  message?: string
  /** Why the last build failed, when none is running. */
  buildFailure?: string | null
  /** Estimated build progress 0-100 (Core estimates it); -1 when unknown. */
  progressPercent?: number
  /** Set only by this wrapper: the call itself failed, so nothing is known. */
  unreachable?: boolean
}

export function localFileIndexStatus(): Promise<LocalFileIndexStatus> {
  return serviceCall<LocalFileIndexStatus>('localFileIndexStatus').catch(
    () => ({ isBuilding: false, unreachable: true }),
  )
}

/**
 * Export book content as HTML to a new Word document. Word opens (or a running instance is
 * reused) with the HTML as the document content.
 *
 * Hosted: the WebView2 host drives Word through the Office PIA (WordExporter.ExportCore).
 * Dev: the KitveiHakodesh service drives Word over raw COM/IDispatch instead (the PIA and
 * `dynamic` are unavailable under native AOT) — see AotWordConverter.ExportHtml.
 *
 * Which side does it: see desktopOp.
 */
export async function exportToWord(
  html: string,
  title: string = '',
  requestId?: string,
): Promise<{ ok?: boolean; error?: string; cancelled?: boolean }> {
  // A failure comes back as { error } for the caller to inspect, never as a rejection.
  try {
    const r = await desktopOp<{ ok?: boolean; error?: string; cancelled?: boolean }>('exportToWord', { html, title, requestId })
    return { ok: !!r?.ok, error: r?.error, cancelled: !!r?.cancelled }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * Stop the running exportToWord started with the same `requestId`: its exportToWord call then
 * resolves at once with `{ cancelled: true }`. A Word instance that export started is ended; a Word
 * the user already had open is never closed - only the export's own document is closed (unsaved)
 * once Word finishes opening it. Resolves true when an export was running, false otherwise.
 */
export async function cancelWordExport(requestId: string): Promise<boolean> {
  try {
    return !!(await desktopOp<{ ok?: boolean }>('cancelWordExport', { requestId }))?.ok
  } catch {
    return false
  }
}

/**
 * Paste into Word at the current cursor position by reading from the Windows clipboard.
 * The caller must have already set the clipboard via execCopyHtml / copyToClipboard
 * before calling this — the C# side pastes whatever is on the clipboard, so no HTML
 * needs to be sent over the bridge.
 *
 * Hosted: the WebView2 host drives Word through the Office PIA (WordExporter).
 * Dev: the KitveiHakodesh service drives Word over raw COM/IDispatch instead (the PIA
 * and `dynamic` are both unavailable under native AOT) — see AotWordConverter.PasteAtCursor.
 * The service runs on the same machine as the dev browser and shares its clipboard, so
 * the already-copied HTML is exactly what gets pasted.
 *
 * Which side does it: see desktopOp.
 */
export async function pasteIntoWord(requestId?: string): Promise<{ ok?: boolean; error?: string; cancelled?: boolean }> {
  const result = await runPasteIntoWord(requestId)
  // Reported HERE rather than at the call sites: all five of them fire this as
  // `pasteIntoWord().catch(logged('bridge: pasteIntoWord'))` from inside a copy event, where there is no
  // sensible place to await an answer. Surfacing the failure centrally is what turns
  // "the button does nothing" into a message naming the reason — the C# side now
  // returns one instead of swallowing it into a Release-mode no-op.
  if (result.error) showToast(result.error, { variant: 'error' })
  return result
}

async function runPasteIntoWord(requestId?: string): Promise<{ ok?: boolean; error?: string; cancelled?: boolean }> {
  try {
    const r = await desktopOp<{ ok?: boolean; error?: string; cancelled?: boolean }>('pasteIntoWord', { requestId })
    return { ok: !!r?.ok, error: r?.error, cancelled: !!r?.cancelled }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * Place a PNG image on the Windows clipboard via the C# host (hosted only).
 *
 * Needed because the host serves the app from http://kitveihakodesh-app/ — plain http on a
 * non-localhost hostname, which Chromium treats as an INSECURE context, so navigator.clipboard
 * is not exposed there and C# must do it with System.Windows.Forms.Clipboard instead.
 *
 * There is deliberately no dev equivalent: dev is served from http://localhost, a secure context
 * where navigator.clipboard.write() works, so callers use the browser API directly rather than
 * calling this and having it reject.
 *
 * `dataUrl` must be a PNG data: URL (canvas.toDataURL('image/png')).
 */
export function copyImageToClipboard(dataUrl: string): Promise<{ ok?: boolean; error?: string }> {
  return action<{ ok?: boolean; error?: string }>('copyImageToClipboard', { dataUrl })
}

/**
 * Word's thesaurus synonyms of a word (the desktop app drives Word for it). [] in the dev
 * browser, which has no Word bridge, and on any failure.
 */
export async function getWordSynonyms(word: string): Promise<string[]> {
  if (typeof window.__webviewAction !== 'function') return []
  try {
    const res = await action<{ groups?: string[][] }>('getWordSynonyms', { word })
    return Array.isArray(res?.groups) ? res.groups.flat() : []
  } catch {
    return []
  }
}

/**
 * Notify the C# host that the Vue theme has changed.
 * The host persists the preference and updates the WinForms title bar via DarkNet.
 * chromeColor is the theme's title-bar background (hex) — the native chrome tab
 * strip derives its full palette from it so it matches the Vue theme exactly.
 * accentColor drives the active-tab indicator in the native tab-list dropdown.
 * uiLanguage ('he' | 'en') switches the native chrome's direction (RTL/LTR) and texts.
 * followHost: the user chose to match the host's theme, so the host starts its own chrome in that.
 * Fire-and-forget — no meaningful return value.
 */
export function setTheme(
  isDark: boolean,
  chromeColor?: string,
  accentColor?: string,
  borderColor?: string,
  uiLanguage?: string,
  backgroundColor?: string,
  followHost = false,
): void {
  if (typeof window.__webviewAction !== 'function') return
  action('setTheme', {
    isDark,
    followHost,
    ...(backgroundColor ? { backgroundColor } : {}),
    ...(uiLanguage ? { uiLanguage } : {}),
    ...(chromeColor ? { chromeColor } : {}),
    ...(accentColor ? { accentColor } : {}),
    ...(borderColor ? { borderColor } : {}),
  }).catch(logged('bridge: setTheme'))
}

/** The host can zoom the page (desktop app, Word pane). A plain browser has no app zoom: only its own Ctrl+Plus. */
export const hasAppZoom = hasHostBridge

/** The app zoom, for the host to set as the browser's own page zoom on every window of this page (AppViewerZoom.cs). */
export function setPageZoom(zoom: number): void {
  if (hasAppZoom) action('setPageZoom', { zoom }).catch(logged('bridge: setPageZoom'))
}

// ── Native chrome tabs mirror ────────────────────────────────────────────────

export interface MirroredTab {
  id: string
  title: string
  /** Which favicon to draw — a key into the set sent by notifyTabIcons. */
  iconKey: string
}

/** Full snapshot of the Vue tab store for the native chrome tab strip. */
export interface TabsSnapshot {
  /** The app window these tabs belong to ('' = main, else an extra window this page draws). */
  windowKey?: string
  tabs: MirroredTab[]
}

/**
 * Push a full snapshot of the Vue tab store to the C# host so the native chrome
 * tab strip can mirror it (membership, titles, icons).
 * Fire-and-forget.
 */
export function notifyTabsChanged(snapshot: TabsSnapshot): void {
  if (typeof window.__webviewAction !== 'function') return
  action('tabsChanged', { ...snapshot }).catch(logged('bridge: action'))
}

/**
 * A tab dragged off the page-drawn strip: each step goes to the window's host, which floats the
 * tab and places it on release (ScreenDocking - another window's strip, beside a window, a screen
 * half, a new window). Fire-and-forget.
 */
export function reportTabDrag(windowKey: string, tabId: string, phase: 'started' | 'moved' | 'returned' | 'cancelled' | 'dropped'): void {
  if (!hasNativeChromeTabs || hasDevTabs) return
  action('tabDrag', { windowKey, tabId, phase }).catch(logged('bridge: tabDrag'))
}

/** The strip's tab midpoints (device px from the page's left edge, strip order), for tabs dropped onto it from elsewhere. */
export function reportStripLayout(windowKey: string, midpoints: number[], rtl: boolean): void {
  if (!hasNativeChromeTabs || hasDevTabs) return
  action('stripLayout', { windowKey, midpoints, rtl }).catch(logged('bridge: stripLayout'))
}

/** One app window's caption-button corner (CSS px), for the page-drawn tab strip. */
export interface CaptionArea {
  windowKey: string
  width: number
  height: number
  maximized: boolean
  /** The buttons sit at the window's left (a mirrored, right-to-left window), else at its right. */
  onLeft: boolean
}

/**
 * The desktop app, before a reload into another workspace: gives it the layout that workspace's windows were
 * left in (null: none saved), and returns the layout of the windows open now (AppViewer.SwapWindowLayout).
 */
export async function swapWindowLayout(next: string | null): Promise<string> {
  return (await action<{ current?: string }>('swapWindowLayout', { next })).current ?? ''
}

/**
 * The desktop app, started into another workspace than it was closed in: its waiting windows become those of `next`
 * (null: none saved, one window stays), and the layout it was closed with is returned (AppViewer.SwapStartupLayout).
 */
export async function swapStartupLayout(next: string | null): Promise<string> {
  return (await action<{ current?: string }>('swapStartupLayout', { next })).current ?? ''
}

/** The desktop app brings this app window to the front (AppViewer.RaiseAppWindow); nothing elsewhere. */
export async function raiseAppWindow(windowKey: string): Promise<void> {
  if (window.__khsPageHost) await action('raiseAppWindow', { windowKey })
}

/** Every app window's caption-button corner the host knows (a page that loads late asks once). */
export async function getCaptionAreas(): Promise<CaptionArea[]> {
  if (!hasNativeChromeTabs) return []
  // A browser window has no caption buttons of its own in the page: no corner to leave free.
  if (hasDevTabs) return [{ windowKey: '', width: 0, height: 32, maximized: false, onLeft: false }]
  const reply = (await action('captionAreas', {})) as { areas?: CaptionArea[] } | null
  return reply?.areas ?? []
}

/**
 * A small picture of part of an app window as it is drawn now, for the tab strip's hover card: `area` in
 * fractions of the page, `width` x `height` the picture's own pixels. Null when the window cannot be captured.
 */
export async function captureTabPreview(
  windowKey: string,
  area: { x: number; y: number; w: number; h: number },
  width: number,
  height: number,
): Promise<string | null> {
  if (!hasNativeChromeTabs) return null
  const reply = (await action('captureTabPreview', { windowKey, ...area, width, height })) as { image?: string } | null
  return reply?.image || null
}

/**
 * Push the rasterized favicon set to the C# host, keyed by icon name. Sent once at
 * startup and again whenever the device pixel ratio changes, so the bitmaps match
 * the size the strip draws them at. Tab snapshots reference these by `iconKey`,
 * which keeps the per-snapshot payload unchanged. Fire-and-forget.
 */
export function notifyTabIcons(icons: { key: string; png: string }[]): void {
  if (typeof window.__webviewAction !== 'function') return
  action('tabIcons', { icons }).catch(logged('bridge: action'))
}

/** One item of the taskbar jump list (desktop app): a home page history entry or a workspace. */
export interface TaskbarJumpListItem {
  id: string
  title: string
  description: string
  /** Its tab strip icon key; the host shows the matching .ico from its icon folder. */
  iconKey: string
}

/**
 * Sends the taskbar jump list to the host. The reply names the icon keys the host has no
 * saved .ico for yet - only those need drawing (sendTaskbarJumpListIcons).
 */
export async function sendTaskbarJumpList(items: TaskbarJumpListItem[], workspaces: TaskbarJumpListItem[]): Promise<string[]> {
  if (typeof window.__webviewAction !== 'function') return []
  const reply = (await action('taskbarJumpList', { items, workspaces })) as { missingIcons?: string[] } | null
  return reply?.missingIcons ?? []
}

/** Icons the host asked for: one PNG per size (16 and 32 px), saved there as one .ico each. */
export function sendTaskbarJumpListIcons(icons: { key: string; pngs: string[] }[]): void {
  if (typeof window.__webviewAction !== 'function' || !icons.length) return
  action('taskbarJumpListIcons', { icons }).catch(logged('bridge: taskbarJumpListIcons'))
}

/** How fetching a HebrewBooks PDF ended - `url` when it can be shown, else the reason. */
export type HbPdfFetchResult =
  | { url: string; /** The PDF on disk (the service's copy), when it has one. */ path?: string; cancelled?: undefined; notFound?: undefined; noInternet?: undefined; stalled?: undefined; error?: undefined }
  | { url?: undefined; cancelled: true; notFound?: undefined; noInternet?: undefined; stalled?: undefined; error?: undefined }
  | { url?: undefined; cancelled?: undefined; notFound: boolean; noInternet: boolean; stalled?: boolean; error?: string }

/**
 * Fetches a HebrewBooks PDF (local folder, then cache, then download) and resolves to a URL
 * the PDF.js viewer can load - ONE implementation shared by the tab download flow
 * (`triggerHbDownload`, which turns the result into hbPdfReady / hbPdfCancelled events) and
 * callers that show the PDF without a tab, like the book view's side-by-side edition.
 */
export async function fetchHbPdfUrl(
  bookId: string,
  localFolder?: string,
  isOnline?: boolean,
): Promise<HbPdfFetchResult> {
  try {
    const r = await serviceCall<{
      handle?: string
      path?: string
      notFound?: boolean
      noInternet?: boolean
      stalled?: boolean
      cancelled?: boolean
      error?: string
      detail?: string
    }>('triggerHbDownload', { bookId, localFolder: localFolder || '', isOnline: isOnline !== false })
    const url = await servedPdfUrl(r)
    if (url) return { url, path: r?.path || undefined }
    // The user aborted the download; nothing to show.
    if (r?.cancelled) return { cancelled: true }
    console.error(`[hb-download] book ${bookId} failed:
${r?.detail || r?.error || JSON.stringify(r)}`)
    // Anything else carries the service's reason (HTTP status, disk error with the folder,
    // invalid id) so the caller can show it instead of failing silently.
    return { notFound: !!r?.notFound, noInternet: !!r?.noInternet, stalled: !!r?.stalled, error: r?.error || undefined }
  } catch (e) {
    console.error(`[hb-download] book ${bookId} threw:`, e)
    const noInternet = !navigator.onLine
    return {
      notFound: false,
      noInternet,
      error: noInternet ? undefined : e instanceof Error ? e.message : String(e),
    }
  }
}

/**
 * Trigger a HebrewBooks PDF download, then open it. The service checks {localFolder}\{bookId}.pdf
 * and its cache first, otherwise downloads the PDF ENTIRELY in C# (HttpClient) and answers
 * once it is on disk. The store's tab is finished through the hbPdfReady / hbPdfCancelled
 * events (emitWebviewEvent), so the listeners in localFileStore run the same way whatever
 * started the download.
 * The service builds the download URL from the book id.
 */
export function triggerHbDownload(
  bookId: string,
  bookTitle: string,
  tabId: string,
  localFolder?: string,
  isOnline?: boolean,
): Promise<{ ok?: boolean }> {
  ;(async () => {
    const result = await fetchHbPdfUrl(bookId, localFolder, isOnline)
    if (result.url) {
      emitWebviewEvent({ event: 'hbPdfReady', url: result.url, path: result.path, bookId, bookTitle, tabId })
    } else if (result.cancelled) {
      // The tab was already reset, nothing to show.
      emitWebviewEvent({ event: 'hbPdfCancelled', tabId, bookId, cancelled: true })
    } else {
      emitWebviewEvent({
        event: 'hbPdfCancelled',
        tabId,
        bookId,
        notFound: result.notFound,
        noInternet: result.noInternet,
        stalled: result.stalled,
        error: result.error,
      })
    }
  })()
  return Promise.resolve({ ok: true })
}

/**
 * Poll the live byte progress of an in-flight HebrewBooks download. Returns { active, received,
 * total } where total 0 means the server sent no Content-Length (show MB, not %), or null when
 * nothing is downloading. Both modes stream the PDF themselves — the service in dev, C# over
 * HttpClient when hosted — so both can report real bytes.
 */
export async function getHbDownloadProgress(
  bookId: string,
): Promise<{ active: boolean; received: number; total: number } | null> {
  if (!bookId) return null
  try {
    const r = await serviceCall<{ active?: boolean; received?: number; total?: number }>(
      'hbDownloadProgress',
      { bookId },
    )
    if (!r) return null
    return { active: !!r.active, received: r.received || 0, total: r.total || 0 }
  } catch {
    return null
  }
}

/**
 * Abort an in-flight HebrewBooks download (the ביטול button) — trips the per-book cancellation
 * so the streamed copy stops and its partial file is cleaned up, in both modes. Fire-and-forget.
 */
export function cancelHbDownload(bookId: string): void {
  if (!bookId) return
  serviceCallVoid('cancelHbDownload', { bookId })
}

/**
 * Abort an in-flight Word/document conversion (the cancel button). Both legs end only the Word
 * instance the converter itself started and delete the partial output: op `cancelLocalFileConversion`
 * (desktopOp: the app's WordToPdfConverter, or the service in dev). Fire-and-forget.
 */
export function cancelLocalFileConversion(sourcePath: string): void {
  if (!sourcePath) return
  void desktopOp('cancelLocalFileConversion', { filePath: sourcePath }).catch(logged('bridge: desktopOp'))
}

/**
 * Converts a Word-readable file to a .docx at `targetPath` through Word (op `convertFileToDocx`, desktopOp: the app's
 * WordToPdfConverter, or the service in dev); its steps and cancel are the PDF conversion's. Throws when it was not written.
 */
export async function convertFileToDocx(filePath: string, targetPath: string): Promise<void> {
  const reply = await desktopOp<{ ok?: boolean; error?: string }>('convertFileToDocx', { filePath, targetPath })
  if (!reply?.ok) throw new Error(reply?.error || 'no reply')
}

/**
 * The step the running Word -> PDF conversion of `sourcePath` is at: 1 starting Word, 2 opening the
 * document, 3 preparing it, 4 writing the PDF; 0 when none runs. Word reports no percent of its own.
 */
export async function getLocalFileConversionStage(sourcePath: string): Promise<number> {
  try {
    return (await desktopOp<{ stage?: number }>('localFileConversionProgress', { filePath: sourcePath }))?.stage ?? 0
  } catch {
    return 0
  }
}

/**
 * Check which of the supplied book IDs have a {bookId}.pdf in the local folder.
 * Returns the subset of IDs that exist on disk. Batch call — send all visible IDs at once.
 */
export function checkHbLocalFiles(
  bookIds: string[],
  localFolder: string,
): Promise<{ existingIds?: string[]; error?: string }> {
  return serviceCall<{ existingIds?: string[]; error?: string }>('checkHbLocalFiles', {
    bookIds,
    localFolder,
  }).catch(() => ({ existingIds: [] }))
}

/**
 * Open Windows Explorer with the book's local PDF file selected and highlighted.
 * Equivalent to VS Code's "Reveal in File Explorer" — explorer.exe /select,"path".
 * Returns { ok: true } on success, { notFound: true } if the file is missing,
 * or { error: "..." } on failure.
 */
export function revealHbLocalFile(
  bookId: string,
  localFolder: string,
): Promise<{ ok?: boolean; notFound?: boolean; error?: string }> {
  if (typeof window.__webviewAction !== 'function') {
    // Dev: the service's revealInFolder (explorer /select) does the same as the host's action.
    const sep = localFolder.endsWith('\\') || localFolder.endsWith('/') ? '' : '\\'
    return serviceCall<{ ok?: boolean; error?: string }>('revealInFolder', {
      filePath: `${localFolder}${sep}${bookId}.pdf`,
    }).catch(() => ({ error: 'failed' }))
  }
  return action<{ ok?: boolean; notFound?: boolean; error?: string }>('revealHbLocalFile', {
    bookId,
    localFolder,
  })
}

/**
 * Get/set the HebrewBooks local download folder. The service persists it in the SHARED
 * registry value (HKCU\...\KitveiHakodesh\HebrewBooks\LocalFolder) for both runtimes.
 */
export async function getHbLocalFolderFromRegistry(): Promise<string> {
  try {
    const r = await serviceCall<{ value?: string }>('getHbLocalFolder', {}, undefined, { background: true })
    return r?.value || ''
  } catch {
    return ''
  }
}

export function setHbLocalFolderInRegistry(path: string): void {
  serviceCallVoid('setHbLocalFolder', { value: path })
}

/**
 * Download a book through the native Save As dialog. Resolves only when the save ends -
 * saved, cancelled, failed or book not found - so the caller can show progress meanwhile.
 */
export async function triggerHbSaveAs(
  bookId: string,
  bookTitle: string,
  url: string,
): Promise<{ ok?: boolean; cancelled?: boolean; notFound?: boolean; error?: string }> {
  if (typeof window.__webviewAction !== 'function') {
    // Dev: no native Save As dialog. Fetch the book into the configured local folder (or the
    // app cache) via the same in-service download, then reveal it so the user can find/move it.
    try {
      const r = await serviceCall<{ handle?: string }>('triggerHbDownload', {
        bookId,
        localFolder: '',
        isOnline: navigator.onLine,
      })
      if (r?.handle) window.open(`/khs-file/${r.handle}`, '_blank')
      return { ok: true }
    } catch {
      return { ok: false } // dev convenience only
    }
  }
  return action('triggerHbSaveAs', { bookId, bookTitle, url })
}

/**
 * Open a native folder picker dialog.
 * Returns the selected folder path, or null if the user cancels.
 * Only available in hosted mode; returns null in dev mode.
 */
export async function pickFolder(title?: string): Promise<string | null> {
  if (typeof window.__webviewAction !== 'function') {
    // Dev: the browser's own directory picker can't hand back an absolute filesystem path
    // (only a handle + display name), so the service shows the real native shell dialog on
    // its desktop and returns the chosen path.
    try {
      const result = await serviceCall<{ path?: string; cancelled?: boolean }>('pickFolder', {
        value: title ?? '',
      })
      if (result.cancelled || !result.path) return null
      return result.path
    } catch {
      return null
    }
  }
  try {
    const result = await action<{ folderPath?: string; cancelled?: boolean }>('pickFolder')
    if (result?.cancelled || !result?.folderPath) return null
    return result.folderPath
  } catch (err) {
    // A host failure REJECTS (JsBridge.cs prints it in full); callers treat null as "nothing picked".
    console.error('[bridge] pickFolder failed', err)
    return null
  }
}

export interface LocalFolderListing {
  /** Subfolder names. */
  folders: string[]
  /** Names of the files the app can open; everything else is left out. */
  files: string[]
  /** Hebrew names parallel to folders / files ("" = show the name): Torat Emet folders (Core ToratEmetNames). */
  folderTitles: string[]
  fileTitles: string[]
  /** Last modified times parallel to files, Unix ms. */
  fileDates: number[]
  /** Set when the folder could not be read (missing, no access). */
  error?: string
}

/**
 * One level of a folder on disk - UserSpace's tree asks for each folder as the
 * user opens it. The service does the listing in both runtimes (Core LocalFolderListing).
 */
export async function listLocalFolder(folderPath: string): Promise<LocalFolderListing> {
  try {
    const r = await serviceCall<Partial<LocalFolderListing>>('listLocalFolder', { value: folderPath })
    return { folders: r?.folders ?? [], files: r?.files ?? [], folderTitles: r?.folderTitles ?? [], fileTitles: r?.fileTitles ?? [], fileDates: r?.fileDates ?? [], error: r?.error ?? undefined }
  } catch (err) {
    return { folders: [], files: [], folderTitles: [], fileTitles: [], fileDates: [], error: err instanceof Error ? err.message : String(err) }
  }
}

// ── Seforim DB path (settings page + setup wizard) ─────────────────────────────
// The KitveiHakodesh service owns the setting in both runtimes (registry value
// KitveiHakodesh\Database\Path) and restarts itself on every change so the DB, the user
// settings and the search indexes all re-resolve. The page reloads afterwards; the
// service client rides out the restart.

export interface DbPathInfo {
  path: string
  isCustom: boolean
  exists: boolean
  /** An Otzaria update of the DB stopped half-way (hot journal left behind); no book loads
   *  until Otzaria finishes it. */
  updateInterrupted?: boolean
  /** The database answers a query; false with `exists` true = the file cannot be read. */
  readable?: boolean
  /** With readable = false: the failure is transient (DB busy/locked by a writer). */
  readBusy?: boolean
  /** The library this app downloaded itself. */
  isOwn?: boolean
  /** The user's choice is on a drive that is not connected; this library is read meanwhile. */
  choiceAway?: boolean
  /** Which service instance answered. Changes when the service restarts after a path change. */
  instanceId?: string
}

/** The id of the instance that accepted the last path change — it is the one going DOWN.
 *  Null until a change has been made, or when the service predates the field. */
let switchedFromInstanceId: string | null = null

/**
 * Resolves once a NEW service instance answers after a path change (set / pick / clear).
 *
 * The instance that accepts the change keeps serving the OLD database for a few seconds
 * after it replied "restarting" (measured 0.5–3.7 s on the installed service), so reloading
 * on a fixed timer loaded the old library's catalog and then lost the connection mid-way.
 * Polls until the answering id differs from the one that accepted the change; a service
 * without the field (no id known) falls back to a short fixed wait. Bounded so a service
 * that never comes back still lets the page reload and show its unavailable banner.
 */
export async function waitForServiceRestart(timeoutMs = 30_000): Promise<void> {
  const old = switchedFromInstanceId
  switchedFromInstanceId = null
  if (!old) {
    await new Promise((r) => setTimeout(r, 800))
    return
  }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const info = await serviceCall<DbPathInfo>('getSeforimDbPath')
      if (info?.instanceId && info.instanceId !== old) return
    } catch (err) {
      // The service going down mid-restart is the expected case; the client flags it
      // unavailable until the next answer clears it. A reason that will not fix itself
      // (install declined, will not start) means no new instance is coming: reload now.
      if (err instanceof ServiceUnavailableError && isPersistentReason(err.reason)) return
    }
    await new Promise((r) => setTimeout(r, 250))
  }
}

/** The service is about to restart by itself: waitForServiceRestart then waits for another one than the one answering now. */
export async function expectServiceRestart(): Promise<void> {
  switchedFromInstanceId = (await getDbPathInfo())?.instanceId ?? null
}

/** Current seforim DB path (+ whether user-set and whether the file exists). */
export function getDbPathInfo(): Promise<DbPathInfo | null> {
  // Callers that ask at the same moment (at startup: probeDbReady and the service banner's
  // first check) share one call; the next ask after it answers makes a fresh one.
  dbPathInfoInFlight ??= serviceCall<DbPathInfo>('getSeforimDbPath')
    .catch(() => null)
    .finally(() => { dbPathInfoInFlight = null })
  return dbPathInfoInFlight
}
let dbPathInfoInFlight: Promise<DbPathInfo | null> | null = null

/**
 * Hosted only: whether the product's Windows service is NOT the one serving right now (a
 * console copy is), so the settings page can offer to install it. Dev: never.
 */
export async function getServiceInstallOffer(): Promise<boolean> {
  return (await getServiceStatus()).canInstall
}

/** Hosted only: whether the installed setup copy exists, so the page may offer "open setup". Dev: never. */
export async function getServiceSetupAvailable(): Promise<boolean> {
  return (await getServiceStatus()).setupAvailable
}

async function getServiceStatus(): Promise<{ canInstall: boolean; setupAvailable: boolean }> {
  if (typeof window.__webviewAction !== 'function') return { canInstall: false, setupAvailable: false }
  try {
    const reply = await action<{ canInstall?: boolean; setupAvailable?: boolean }>('getServiceStatus')
    return { canInstall: reply?.canInstall ?? false, setupAvailable: reply?.setupAvailable ?? false }
  } catch (error) {
    console.error('[service] getServiceStatus failed:', error)
    return { canInstall: false, setupAvailable: false }
  }
}

/**
 * Hosted only: open the installed setup's Modify / Repair screen, which installs or repairs the
 * Windows service (the app itself never asks for admin rights). error: SetupMissing,
 * SetupAlreadyOpen, SetupDeclined or SetupFailed; detail: the host's full reason (path, exception).
 */
export async function openServiceSetup(): Promise<OpenServiceSetupResult> {
  try {
    await action<{ ok?: boolean }>('openServiceSetup')
    return { ok: true }
  } catch (error) {
    console.error('[service] openServiceSetup failed:', error)
    return openServiceSetupFailure(error)
  }
}

/** Where the full-text index lives (Core SeforimDbFtsIndexFolder, saved in the registry). */
export interface FtsIndexFolderInfo {
  folder: string
  defaultFolder: string
  /** The user chose the folder (false = the default beside the app). */
  isCustom: boolean
  /** The folder exists or can be created; false = a removed drive or disconnected share. */
  reachable: boolean
  restarting?: boolean
  instanceId?: string
  /** The old index could not be moved and is still in this folder ('' = nothing left behind). */
  leftoverFolder?: string
  /** Why the move failed ('' = it did not). */
  moveError?: string
  error?: string
}

export async function getFtsIndexFolder(): Promise<FtsIndexFolderInfo | null> {
  try {
    return await serviceCall<FtsIndexFolderInfo>('getFtsIndexFolder')
  } catch (err) {
    console.error('[bridge] getFtsIndexFolder failed:', err)
    return null
  }
}

/**
 * Move the full-text index to `path` (empty = the default folder beside the app). The service
 * restarts and carries the existing index over to the new folder; resolves with the reply,
 * whose `error` is set when the folder cannot be reached. A move that fails is reported by
 * `getFtsIndexFolder` (`leftoverFolder`, `moveError`).
 */
export async function setFtsIndexFolder(path: string): Promise<FtsIndexFolderInfo> {
  const res = await serviceCall<FtsIndexFolderInfo>('setFtsIndexFolder', { path })
  if (!res.error) switchedFromInstanceId = res.instanceId ?? null
  return res
}

/**
 * Show the native open-file dialog for the seforim DB and persist the choice. Returns the
 * chosen path, or null when the user cancelled or it failed.
 *
 * Hosted: the WebView2 host owns the dialog (an installed service may run in a session with
 * no desktop to show one on), then the path goes to the service like a typed one. Dev: the
 * service shows the dialog on its own desktop and persists in one step.
 *
 * `throwSaveErrors`: a path was chosen but could not be saved (file not found, service down
 * past the brief retry) → throw instead of returning null, so the caller can tell the user.
 */
export async function pickDbPath(options: { throwSaveErrors?: boolean } = {}): Promise<string | null> {
  try {
    if (typeof window.__webviewAction === 'function') {
      // A host dialog failure REJECTS (JsBridge.cs prints it in full): log it and return null -
      // only SAVE errors may throw (throwSaveErrors).
      const picked = await action<{ path?: string; cancelled?: boolean }>('pickDbPath').catch((err: unknown) => {
        console.error('[bridge] pickDbPath dialog failed:', err)
        return null
      })
      if (picked?.cancelled || !picked?.path) return null
      await setDbPathRetryingWhileUnavailable(picked.path)
      return picked.path
    }
    const result = await serviceCall<{ path?: string; cancelled?: boolean; error?: string; instanceId?: string }>(
      'pickSeforimDbPath',
    )
    if (result?.cancelled || !result?.path) {
      if (result?.error) throw new Error(result.error)
      return null
    }
    if (result.error) throw new Error(result.error)
    switchedFromInstanceId = result.instanceId ?? null
    return result.path
  } catch (err) {
    console.error('[bridge] pickDbPath failed:', err)
    if (options.throwSaveErrors) throw err
    return null
  }
}

/**
 * Show the open-file dialog for a book library the user downloaded by hand (the .zst, one of
 * its parts, or the parts' manifest) and return the chosen path - nothing is installed yet.
 * Null on cancel or failure. Hosted: the window's own dialog; dev: the service shows it.
 */
export async function pickLibraryArchivePath(): Promise<string | null> {
  try {
    const picked = typeof window.__webviewAction === 'function'
      // Hosted: a host failure REJECTS (JsBridge.cs) and lands in the catch below.
      ? await action<{ path?: string; cancelled?: boolean; error?: undefined }>('pickLibraryArchive')
      : await serviceCall<{ path?: string; cancelled?: boolean; error?: string }>('pickSeforimLibraryArchive', {})
    if (picked?.error) console.error('[bridge] pickSeforimLibraryArchive failed in the service: ' + picked.error)
    if (!picked || picked.cancelled || !picked.path) return null
    return picked.path
  } catch (err) {
    console.error('[bridge] pickLibraryArchivePath failed:', err)
    return null
  }
}

/** setDbPath, retried for a few seconds while the service is unreachable (e.g. restarting).
 *  A real error (file not found, ...) is thrown at once. */
async function setDbPathRetryingWhileUnavailable(path: string): Promise<void> {
  const deadline = Date.now() + 8000
  for (;;) {
    try {
      await setDbPath(path)
      return
    } catch (err) {
      if (!(err instanceof ServiceUnavailableError) || Date.now() >= deadline) throw err
      await new Promise((r) => setTimeout(r, 500))
    }
  }
}

/**
 * Persist a typed seforim DB path. The service writes the registry value and restarts
 * itself; throws when the file doesn't exist.
 */
export async function setDbPath(path: string): Promise<string> {
  const res = await serviceCall<{ path: string; error?: string; instanceId?: string }>('setSeforimDbPath', { path })
  if (res.error) throw new Error(res.error)
  switchedFromInstanceId = res.instanceId ?? null
  return res.path
}

/** Saves the library in use as the user's own choice; nothing restarts. */
export async function keepDbPath(): Promise<void> {
  try {
    await serviceCall('keepSeforimDbPath')
  } catch (err) {
    console.error('[bridge] keepDbPath failed:', err)
  }
}

/** A library found on this computer (Core SeforimDbFoundLibraries). */
export interface FoundSeforimLibrary {
  app: 'otzaria' | 'zayit' | 'pardes' | 'own'
  path: string
  /** The library in use now. */
  current: boolean
}

/** The libraries found on this computer; empty when the service cannot say. */
export async function listSeforimLibraries(): Promise<FoundSeforimLibrary[]> {
  try {
    return (await serviceCall<{ libraries?: FoundSeforimLibrary[] }>('listSeforimLibraries')).libraries ?? []
  } catch (err) {
    console.error('[bridge] listSeforimLibraries failed:', err)
    return []
  }
}

/**
 * Reset the database path to the auto-resolved default (Zayit / Otzaria). The service
 * clears the registry value and restarts. Returns the resolved default path so the
 * frontend can update its display.
 */
export async function clearDbPath(): Promise<string | null> {
  try {
    const res = await serviceCall<{ path: string; instanceId?: string }>('clearSeforimDbPath')
    switchedFromInstanceId = res.instanceId ?? null
    return res.path ?? null
  } catch {
    return null
  }
}

/**
 * Clear the persisted HebrewBooks local folder setting (saves an empty string to the registry).
 */
export async function clearHbLocalFolder(): Promise<void> {
  setHbLocalFolderInRegistry('')
}

/**
 * Read whether the automatic update check is turned off. Backed by the SAME registry
 * key the KleiKodesh Word add-in uses (HKCU\...\KleiKodesh\UpdateChecker\TurnOffUpdates),
 * so one toggle governs both apps. Returns null when the service cannot answer.
 */
export async function getTurnOffUpdates(): Promise<boolean | null> {
  try {
    const res = await serviceCall<{ value?: boolean }>('getTurnOffUpdates')
    return res?.value ?? false
  } catch {
    return null
  }
}

/** True when the library in use is the copy this app downloaded. False when the service cannot answer. */
/** Full path of THIRD-PARTY-NOTICES.txt shipped with the app; '' when the service cannot find it. */
export async function getThirdPartyNoticesPath(): Promise<string> {
  try {
    const res = await serviceCall<{ value?: string }>('thirdPartyNoticesPath')
    return res?.value ?? ''
  } catch {
    return ''
  }
}

export async function isOwnSeforimLibraryInUse(): Promise<boolean> {
  try {
    const res = await serviceCall<{ value?: boolean }>('isOwnSeforimLibraryInUse')
    return res?.value ?? false
  } catch {
    return false
  }
}

/** Core's SeforimLibraryUpdateCheck, by name. */
export type SeforimLibraryUpdateCheck =
  | 'UpToDate'
  | 'Updating'
  | 'Busy'
  | 'NotOwnLibrary'
  | 'WaitingForRestart'
  | 'Unversioned'
  | 'Failed'

/** The user's "check for a library update now". A newer release installs in the background (progress: seforimLibraryDownloadStream). */
export async function checkSeforimLibraryUpdateNow(): Promise<SeforimLibraryUpdateCheck> {
  try {
    const res = await serviceCall<{ value?: string }>('checkSeforimLibraryUpdateNow')
    return (res?.value as SeforimLibraryUpdateCheck) ?? 'Failed'
  } catch (error) {
    console.error('[settings] checkSeforimLibraryUpdateNow failed:', error)
    return 'Failed'
  }
}

/** Whether automatic updates of the downloaded library are turned off. Null when the service cannot answer. */
export async function getTurnOffLibraryUpdates(): Promise<boolean | null> {
  try {
    const res = await serviceCall<{ value?: boolean }>('getTurnOffLibraryUpdates')
    return res?.value ?? false
  } catch {
    return null
  }
}

export async function setTurnOffLibraryUpdates(value: boolean): Promise<void> {
  try {
    await serviceCall('setTurnOffLibraryUpdates', { value })
  } catch {
    /* the service banner covers an unreachable service */
  }
}

/**
 * Persist the "turn off automatic updates" flag to the shared VSTO registry key.
 */
export async function setTurnOffUpdates(value: boolean): Promise<void> {
  // Awaited, not fire-and-forget: the settings page re-reads the update status right after.
  try {
    await serviceCall('setTurnOffUpdates', { value })
  } catch {
    /* the service banner covers an unreachable service */
  }
}

/**
 * The self-update state the service reports. Every field is '' when it does not apply:
 * readyVersion — a newer installer already downloaded and ready to run;
 * installedVersion — the installed copy's version ('' when this is not an installed copy);
 * checkError — why the last check could not run or failed ('' when it ran).
 */
export interface UpdateStatus {
  readyVersion: string
  installedVersion: string
  checkError: string
}

interface UpdateStatusReply {
  ready?: boolean
  version?: string
  installedVersion?: string
  checkError?: string
}

function toUpdateStatus(reply: UpdateStatusReply | undefined): UpdateStatus {
  return {
    readyVersion: reply?.ready ? reply.version ?? '' : '',
    installedVersion: reply?.installedVersion ?? '',
    checkError: reply?.checkError ?? '',
  }
}

/**
 * Ask the service whether a newer installer is already downloaded and ready. The service
 * checks once a week and downloads in the background; it never installs on its own.
 * readyVersion is '' while updates are turned off. Returns null when the service cannot answer.
 */
export async function getUpdateStatus(): Promise<UpdateStatus | null> {
  try {
    return toUpdateStatus(await serviceCall<UpdateStatusReply>('getUpdateStatus'))
  } catch {
    return null
  }
}

/**
 * Run the service's update check (and download, ~100 MB when a newer release exists) right
 * now instead of waiting for the weekly one. Can take MINUTES. A non-empty checkError means
 * the check could not run (dev/console instance) or failed (offline etc.). Returns null when
 * the service cannot answer.
 */
export async function checkForUpdateNow(): Promise<UpdateStatus | null> {
  try {
    return toUpdateStatus(await serviceCall<UpdateStatusReply>('checkForUpdateNow'))
  } catch {
    return null
  }
}

/**
 * Ask the service to check for an even newer release (downloading it first, so this can take
 * MINUTES) and then start the newest downloaded installer (as the user, no arguments). The
 * installer itself asks to close Word and the app. Returns false when it could not start.
 */
export async function installReadyUpdate(): Promise<boolean> {
  try {
    const reply = await serviceCall<{ ok?: boolean }>('installUpdate')
    return reply?.ok === true
  } catch {
    return false
  }
}

/**
 * While `installReadyUpdate` still checks for or downloads an even newer release: stop waiting and
 * open the installer already downloaded. That call then answers. Nothing when none runs.
 * False when the service could not be asked (the install goes on waiting).
 */
export async function installUpdateWithoutWaiting(): Promise<boolean> {
  try {
    await serviceCall('installUpdateWithoutWaiting')
    return true
  } catch {
    return false
  }
}

/**
 * Hebrew title and path line of recent files / folders, parallel to the asked paths ("" = show the stored value): Torat Emet
 * books and folders, and the Books / MyBooks root names (Core LocalPathDisplay). One round trip; display only. Throws when
 * the service is unreachable (the caller asks again later).
 */
export async function displayLocalPaths(items: { path: string; isFolder: boolean }[]): Promise<{ title: string; path: string }[]> {
  if (!items.length) return []
  const r = await serviceCall<{ titles?: string[]; paths?: string[] }>('displayLocalPaths', {
    paths: items.map((i) => i.path),
    isFolder: items.map((i) => i.isFolder),
  })
  return items.map((_, i) => ({ title: r?.titles?.[i] ?? '', path: r?.paths?.[i] ?? '' }))
}
