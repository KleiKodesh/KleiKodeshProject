import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { useTabStore } from './tabStore'
import type { Tab, TabRoute } from './tabStore'
import { useBookViewStore } from './bookViewStore'
import {
  openLocalFile,
  raiseAppWindow,
  restoreHbPdf,
  getHbDownloadProgress,
  // Aliased: the store's own cancelHbDownload (the hbPdfCancelled handler below) would otherwise
  // SHADOW this import inside the defineStore scope — silently turning the service abort into a
  // no-op (legal JS, no TS error). Keep the distinct name.
  cancelHbDownload as cancelHbDownloadInService,
  cancelLocalFileConversion,
  pendingPickOpenInNewTab,
} from '@/webview-host/bridge'
import { onWebviewEvent } from '@/webview-host/seforimDb'
import { getHebrewBooksEditions } from '@/webview-host/seforimApi'
import { serviceCall } from '@/webview-host/serviceClient'
import { useSeforimLibraryDownload, SeforimLibraryDownloadPhase } from '@/composables/useSeforimLibraryDownload'
import { useSettingsStore } from './settingsStore'
import { t } from '@/i18n'
import { logged } from '@/utils/errorLog'
import { opensInFastDocView } from '@/utils/fastDocViewFiles'

function stripFileExtension(fileName: string): string {
  const lastDot = fileName.lastIndexOf('.')
  return lastDot > 0 ? fileName.substring(0, lastDot) : fileName
}

/** How long the service may stay idle (not running, no scan yet) before the Talmud scans' download is asked again. */
const TALMUD_IDLE_RESTART_MS = 5000
/** Talmud download starts asked at most: a start finding another run busy is a no-op, so it is asked again once that run ends. */
const TALMUD_MAX_STARTS = 4

/** A tab leaving its file: every field of the file it showed, so nothing of it is taken for the next one. */
export const NO_FILE = {
  localFileName: undefined,
  localFilePath: undefined,
  localFileHbBookId: undefined,
  localFileHbBookTitle: undefined,
  localFileVirtualUrl: undefined,
  localFileHbPath: undefined,
  localFileConverting: false,
  localFileLoadingType: undefined,
  localFileDownloadProgress: undefined,
} as const satisfies Partial<Tab>

export const useLocalFileStore = defineStore('localFile', () => {
  const tabStore = useTabStore()

  // ── Navigation for C# push events ─────────────────────────────────────────
  /** Open a new tab; returns its id. */
  function openInTargetPane(fields: Omit<Tab, 'id'>): string {
    return tabStore.openTab(fields).id
  }
  /**
   * Navigate the target pane in place; returns its id. In a split tab that is the pane the
   * reader is in (keyTabOf), so a file picked from the second pane opens there, not in the first.
   */
  function updateActiveInTargetPane(fields: Partial<Omit<Tab, 'id'>>): string {
    const id = tabStore.keyTabOf(tabStore.activeTabId)
    tabStore.updateTab(id, fields)
    return id
  }
  /**
   * True when the target pane holds nothing but a home tab — the one the store
   * auto-creates for a session with no saved tabs (see DEFAULT_TAB in tabStore).
   * An "Open With" launch lands exactly here: its push event asks for a new tab,
   * and honouring that would leave the untouched home tab behind as a redundant
   * first tab, so the file takes that tab over instead. Mirrors the same "unless
   * the current tab is home" rule navigateToDestination uses.
   */
  function targetPaneHasOnlyHomeTab(): boolean {
    const paneTabs = tabStore.reachableTabs().filter((t) => !t.splitOf)
    if (paneTabs.length !== 1 || paneTabs[0]!.route !== '/') return false
    // In-place navigation patches the ACTIVE tab — only claim the home tab
    // when that is what it will hit, otherwise the file would land on nothing.
    return paneTabs[0]!.id === tabStore.keyTabOf(tabStore.activeTabId)
  }

  /**
   * Resolve the new-tab intent for a push event: the in-flight user pick's intent
   * (frontend-owned, since the C# events don't carry it), falling back to the
   * event's own flag for "Open With" launches. A user pick's intent is absolute —
   * a Ctrl-click gets its own tab even from the home page — but the "Open With"
   * flag yields to a lone home tab, which the file replaces rather than doubling.
   */
  function resolveOpenInNewTab(eventFlag: unknown): boolean {
    const pickIntent = pendingPickOpenInNewTab()
    if (pickIntent !== null) return pickIntent
    return !!eventFlag && !targetPaneHasOnlyHomeTab()
  }

  const virtualUrl = computed(() => tabStore.activeTab.localFileVirtualUrl ?? null)
  const fileName = computed(() => tabStore.activeTab.localFileName ?? null)
  const converting = computed(() => tabStore.activeTab.localFileConverting ?? false)
  const loadingType = computed(() => tabStore.activeTab.localFileLoadingType ?? 'converting')

  // Shown in the HebrewBooks page when a download fails (book not found on server).
  const downloadErrorMessage = ref<string | null>(null)

  // Set of tabIds currently converting — used to ignore results after cancel/navigate/close
  const _converting = new Set<string>()
  // The file a tab is being given an address for now (restoreTab): a second ask meanwhile registers nothing more
  const _serving = new Map<string, string>()

  // Active HB download progress pollers, keyed by tabId (dev only — the C# service streams the
  // download and we poll its byte progress to update the loading text under the spinner).
  const _hbProgressTimers = new Map<string, ReturnType<typeof setInterval>>()

  function stopHbProgressPoll(tabId: string) {
    const t = _hbProgressTimers.get(tabId)
    if (t) { clearInterval(t); _hbProgressTimers.delete(tabId) }
  }

  /** Poll the live download progress and update the tab's loading text (keeps the spinner ring;
   *  only the sub-text changes). Works in both modes — the service streams the PDF in dev, C#
   *  streams it over HttpClient when hosted, and both report real bytes. */
  function startHbProgressPoll(tabId: string, bookId: string) {
    stopHbProgressPoll(tabId)
    const fmtMb = (b: number) => (b / (1024 * 1024)).toFixed(1)
    // Only shown, never judged here: the service gives up a silent source and tries the next one itself.
    const timer = setInterval(async () => {
      // Stop if the tab is no longer downloading (finished / cancelled / navigated away).
      if (!_converting.has(tabId)) { stopHbProgressPoll(tabId); return }
      const p = await getHbDownloadProgress(bookId)
      if (!_converting.has(tabId)) return
      if (!p || !p.active) return // not started yet, or briefly between poll and completion
      const text = p.total > 0
        ? `${fmtMb(p.received)} / ${fmtMb(p.total)} MB · ${Math.floor((p.received / p.total) * 100)}%`
        : `${fmtMb(p.received)} MB`
      tabStore.updateTab(tabId, { localFileDownloadProgress: text })
    }, 300)
    _hbProgressTimers.set(tabId, timer)
  }

  /**
   * A PDF opened from outside at a page (a link or a launch argument, PdfLink.cs): the tab that shows the file
   * already goes to the page (PdfReaderPage takes pdfInitialPage), else it opens in a tab of its own.
   */
  function openPdfAtPage(filePath: string, page: number | undefined) {
    // Windows paths: letter case does not matter.
    const wanted = filePath.toLowerCase()
    const shown = tabStore.reachableTabs().filter((tab) => tab.route === '/pdf-view' && tab.localFilePath?.toLowerCase() === wanted)
    const open = shown.find((tab) => tab.id === tabStore.keyTabOf(tabStore.activeTabId)) ?? shown[0]
    if (open) {
      if (page) tabStore.updateTabWithoutHistory(open.id, { pdfInitialPage: page })
      const raised = tabStore.focusedWindow
      tabStore.switchTab(open.id)
      tabStore.setKeyPane(open.id)
      // The host raised the window used last; the tab may be in another.
      if (tabStore.focusedWindow !== raised) raiseAppWindow(tabStore.focusedWindow).catch(logged('openPdfAtPage: raiseAppWindow'))
      // Not loaded yet, or the file was missing then (a drive not connected).
      if (!open.localFileVirtualUrl && !open.localFileConverting) void restoreTab(open.id)
      return
    }
    const fileName = filePath.substring(filePath.lastIndexOf('\\') + 1)
    const fields = {
      ...NO_FILE, route: '/pdf-view' as TabRoute, title: stripFileExtension(fileName), localFileName: fileName, localFilePath: filePath,
      isOtzariaAddin: false, pdfInitialPage: page,
    }
    void restoreTab(targetPaneHasOnlyHomeTab() ? updateActiveInTargetPane(fields) : openInTargetPane(fields))
  }

  // Listen for C# push events
  onWebviewEvent((msg: any) => {
    if (msg.event === 'localFileConversionStarted') {
      startLocalFileConversion(
        msg.fileName as string,
        msg.filePath as string,
        resolveOpenInNewTab(msg.openInNewTab),
      )
    }
    if (msg.event === 'localFileTxtReady') {
      // .txt and the Word family open in FastDocView — no virtual URL, just the file path for restore.
      const tabFields = {
        route: '/fast-doc-view' as TabRoute,
        title: stripFileExtension(msg.fileName as string),
        localFileName: msg.fileName as string,
        localFilePath: msg.filePath as string,
        localFileConverting: false,
        isOtzariaAddin: false,
        // Cleared explicitly (merge semantics) — a leftover HebrewBooks id would
        // let a stale hbPdfReady stamp its book over this document later.
        localFileHbBookId: undefined,
        localFileHbBookTitle: undefined,
      }
      const tabId = resolveOpenInNewTab(msg.openInNewTab)
        ? openInTargetPane(tabFields)
        : updateActiveInTargetPane(tabFields)
      _converting.delete(tabId)
    }
    if (msg.event === 'localFileReady') {
      // HTML and PDF files — served via virtual host URL.
      // isOtzariaAddin is set by C#/dev-service when it detects a manifest.json
      // next to the HTML file — HtmlViewPage checks this flag to activate the bridge.
      const path = (msg.filePath as string) ?? ''
      const extension = path.substring(path.lastIndexOf('.')).toLowerCase()
      const isHtmlLike = extension === '.htm' || extension === '.html'
      const route: TabRoute = isHtmlLike ? '/html-view' : '/pdf-view'
      const tabFields = {
        route,
        title: stripFileExtension(msg.fileName as string),
        localFileName: msg.fileName as string,
        localFilePath: msg.filePath as string,
        localFileVirtualUrl: msg.url as string,
        localFileConverting: false,
        // Written unconditionally: these fields are MERGED onto the tab, so spreading
        // the key in only when true would leave a previous addin's flag on a tab that
        // is now showing an unrelated HTML file — and the bridge would inject into it.
        isOtzariaAddin: isHtmlLike && !!msg.isOtzariaAddin,
        // Same merge rule for the HebrewBooks identity — a leftover id would let a
        // stale hbPdfReady stamp its book over this document later.
        localFileHbBookId: undefined,
        localFileHbBookTitle: undefined,
      }
      const tabId = resolveOpenInNewTab(msg.openInNewTab)
        ? openInTargetPane(tabFields)
        : updateActiveInTargetPane(tabFields)
      // Ensure the tab is tracked so finishLocalFileConversion no-ops if called again
      _converting.delete(tabId)
    }
    if (msg.event === 'localFileConversionReady') {
      // Find the tab that started this conversion — it's the one still in _converting
      // with pdfLoadingType 'converting'. Only one Word conversion runs at a time.
      const convertingTabId = Array.from(_converting).find((tid) => {
        const t = tabStore.tabs.find((x) => x.id === tid)
        return t?.localFileLoadingType === 'converting'
      })
      if (convertingTabId) {
        finishLocalFileConversion(convertingTabId, {
          url: msg.url as string,
          fileName: msg.fileName as string,
          filePath: msg.filePath as string,
        })
      }
    }
    if (msg.event === 'hostOpenPdf') openPdfAtPage(msg.filePath as string, (msg.page as number | null) ?? undefined)
    if (msg.event === 'localFileError') {
      // Conversion failed while a Word file was being opened via "Open With".
      // If the active tab is still showing the converting placeholder, reset it to home.
      const filePath = msg.filePath as string | undefined
      const convertingTabId = filePath
        ? Array.from(_converting).find((tid) => {
            const tab = tabStore.tabs.find((x) => x.id === tid)
            return tab?.localFilePath === filePath
          })
        : undefined
      if (convertingTabId) {
        finishLocalFileConversion(convertingTabId, null)
      }
      window.alert(msg.message as string)
    }
    if (msg.event === 'hbPdfReady') {
      finishHbDownload(
        msg.tabId as string,
        msg.url as string,
        msg.bookTitle as string,
        msg.bookId as string,
        msg.path as string | undefined,
      )
    }
    if (msg.event === 'hbPdfCancelled') {
      // The tab moved on to another book (or away): this late answer is not about what it shows now.
      if (tabStore.tabs.find((x) => x.id === msg.tabId)?.localFileHbBookId !== msg.bookId) return
      cancelHbDownload(
        msg.tabId as string,
        !!(msg.notFound as boolean),
        !!(msg.noInternet as boolean),
        !!(msg.cancelled as boolean),
        msg.error as string | undefined,
        !!(msg.stalled as boolean),
      )
    }
  })

  // Watch for tabs being closed or navigated away — cancel any in-progress conversion/download.
  // No deep:true needed — the mapped array of primitives already produces a new reference
  // on any tab id/route change, so Vue detects it without deep traversal.
  watch(
    () => tabStore.tabs.map((t) => ({ id: t.id, route: t.route })),
    (current) => {
      const currentIds = new Set(current.map((t) => t.id))
      for (const tabId of Array.from(_converting)) {
        const wasRemoved = !currentIds.has(tabId)
        const route = current.find((t) => t.id === tabId)?.route
        const navigatedAway = route !== '/pdf-view' && route !== '/html-view'
        if (wasRemoved || navigatedAway) { _converting.delete(tabId); stopHbProgressPoll(tabId) }
      }
    },
  )

  /** Another document takes this tab over: the download or conversion it waited for no longer reports to it, nor does its failure. */
  function releaseTabFile(tabId: string) {
    _converting.delete(tabId)
    stopHbProgressPoll(tabId)
    clearDownloadFailure(tabId)
  }

  /** Navigate the active tab to /pdf-view immediately, showing the converting placeholder. */
  function startLocalFileConversion(fileName: string, filePath: string, openInNewTab = false) {
    const route: TabRoute = '/pdf-view'
    const tabFields = {
      route,
      title: stripFileExtension(fileName),
      localFileName: fileName,
      localFilePath: filePath,
      localFileConverting: true,
      localFileLoadingType: 'converting' as const,
      localFileVirtualUrl: undefined,
      // Cleared explicitly (updateTab merges): a leftover HebrewBooks id from a
      // previous download on this tab would let that download's late hbPdfReady
      // pass finishHbDownload's identity check and stamp over this conversion.
      localFileHbBookId: undefined,
      localFileHbBookTitle: undefined,
    }
    const tabId = openInNewTab
      ? openInTargetPane(tabFields)
      : updateActiveInTargetPane(tabFields)
    _converting.add(tabId)
  }

  /** Called when conversion finishes — ignored if the tab was cancelled/closed/navigated away. */
  function finishLocalFileConversion(
    tabId: string,
    result: { url: string; fileName: string; filePath: string } | null,
  ) {
    const tab = tabStore.tabs.find((t) => t.id === tabId)
    if (!tab) return

    // Bail if already finished (e.g. conversionReady fired before the RPC reply)
    if (!tab.localFileConverting) return

    // For Word conversions, check the cancellation set
    if (!_converting.has(tabId)) return

    _converting.delete(tabId)
    if (result) {
      // Route by what was actually produced: hosted conversions are always PDF, but the dev
      // service may render Word docs to HTML (Office-free fallback) — the served name says.
      const isHtml = /\.html?$/i.test(result.fileName)
      tabStore.updateTab(tabId, {
        route: isHtml ? '/html-view' : '/pdf-view',
        title: stripFileExtension(result.fileName),
        localFileVirtualUrl: result.url,
        localFileName: result.fileName,
        localFilePath: result.filePath,
        localFileConverting: false,
      })
    } else {
      // Conversion failed: the tab leaves its file, and its registration (if any) is given back by the
      // tab ledger (tabFileRegistrations.ts) - once.
      tabStore.updateTab(tabId, {
        route: '/',
        title: t('stores.tabTitle.home'),
        localFileVirtualUrl: undefined,
        localFileName: undefined,
        localFilePath: undefined,
        localFileConverting: false,
      })
    }
  }

  /**
   * Finalize a Word conversion that was started by a user-initiated pick, using the
   * pickFile RPC reply. Cached conversions produce no localFileConversionReady push
   * (no FileSystemWatcher is set up when the cache file already exists), so without this
   * the placeholder tab would stay converting forever. Idempotent: a no-op when the
   * conversionReady push already finalized the tab, or when the pick was a plain
   * PDF/HTML/TXT file (no tab is left in the converting state).
   */
  function finalizeConvertingFromReply(result: { url: string; fileName: string; filePath: string }) {
    const convertingTabId = Array.from(_converting).find((tid) => {
      const t = tabStore.tabs.find((x) => x.id === tid)
      return t?.localFileLoadingType === 'converting'
    })
    if (convertingTabId) finishLocalFileConversion(convertingTabId, result)
  }

  /** Cancel an in-progress conversion or HB download — aborts the work in the service
   *  (real cancellation + cleanup, not just a UI dismiss) and resets the tab to home. */
  function cancelConversion(tabId: string) {
    clearDownloadFailure(tabId)
    _converting.delete(tabId)
    // The Talmud scans' download keeps running in the service (other tractates' tabs may wait on it): only this tab stops waiting.
    if (leaveTalmudScan(tabId)) return
    const tab = tabStore.tabs.find((t) => t.id === tabId)
    // HebrewBooks download in flight → tell the service to abort it (deletes the partial file).
    if (tab?.localFileHbBookId) {
      stopHbProgressPoll(tabId)
      cancelHbDownloadInService(tab.localFileHbBookId)
    }
    // Word/document conversion in flight → tell the service to abort it (kills Word, deletes partial).
    else if (tab?.localFilePath) {
      cancelLocalFileConversion(tab.localFilePath)
      // Its registration (if any) is given back by the tab ledger as the tab leaves the file below.
    }
    tabStore.updateTab(tabId, {
      route: '/',
      title: t('stores.tabTitle.home'),
      localFileVirtualUrl: undefined,
      localFileName: undefined,
      localFilePath: undefined,
      localFileHbBookId: undefined,
      localFileConverting: false,
      localFileDownloadProgress: undefined,
    })
  }

  /** Navigate a tab to /pdf-view placeholder while a HebrewBooks download is in progress.
   *  When a bookId is given (dev), start polling the service for live download progress so the
   *  loading text under the spinner shows MB / %. */
  /**
   * `placeholder`: the tab already shows this download's /pdf-view placeholder (its own history entry, made by
   * useBookEditionOpen): stamped without a second entry, so Back returns to where the reader was in one step.
   */
  function startHbDownload(bookTitle: string, tabId: string, bookId?: string, placeholder = false) {
    clearDownloadFailure(tabId)
    _converting.add(tabId)
    ;(placeholder ? tabStore.stampPlaceholderFile : tabStore.updateTab)(tabId, {
      route: '/pdf-view',
      title: bookTitle,
      localFileName: bookTitle,
      // Stamp the book id NOW (not only on success) so ביטול mid-download can identify this as a
      // HB download and abort it in the service. Without this the cancel branch is skipped and the
      // download runs to completion in the background.
      localFileHbBookId: bookId,
      localFileHbBookTitle: bookTitle,
      localFileConverting: true,
      localFileLoadingType: 'downloading',
      localFileDownloadProgress: undefined,
      localFileVirtualUrl: undefined,
      localFileHbPath: undefined,
    })
    if (bookId) startHbProgressPoll(tabId, bookId)
  }

  /** Called when hbPdfReady fires — ignored if tab was closed/navigated away. */
  function finishHbDownload(tabId: string, url: string, bookTitle: string, bookId: string, path?: string) {
    // The push event carries a tab id from when the download STARTED — the tab may
    // since have been retargeted (a second quick pick, a Word conversion). Stamp the
    // result only while the tab still shows this download: either the same book id,
    // or a book-id-less HB download (some callers start without one) that is still
    // in the downloading state. A mismatch means a successor flow owns the poller
    // and the converting flag now, so leave both alone.
    const liveTab = tabStore.tabs.find((t) => t.id === tabId)
    if (!liveTab) {
      // Tab closed mid-download — nothing to stamp, and nobody else owns the state.
      stopHbProgressPoll(tabId)
      _converting.delete(tabId)
      return
    }
    const showsThisDownload =
      liveTab.localFileHbBookId === bookId ||
      (!liveTab.localFileHbBookId && liveTab.localFileLoadingType === 'downloading')
    if (!showsThisDownload) {
      console.warn('[hb-download] ready but tab moved on — result dropped', { tabId, bookId, tabBookId: liveTab.localFileHbBookId })
      return
    }
    stopHbProgressPoll(tabId)
    if (!_converting.has(tabId)) {
      console.warn('[hb-download] ready but tab no longer downloading — result dropped', { tabId, bookId })
      return
    }
    _converting.delete(tabId)
    // Completes the navigation startHbDownload already recorded (same route + book id) —
    // a second history frame would make Back land on the download placeholder.
    tabStore.updateTabWithoutHistory(tabId, {
      route: '/pdf-view',
      title: bookTitle,
      localFileVirtualUrl: url,
      localFileHbPath: path,
      localFileName: bookTitle,
      localFileHbBookId: bookId,
      localFileHbBookTitle: bookTitle,
      localFileConverting: false,
      localFileDownloadProgress: undefined,
    })
  }

  /**
   * Called on hbPdfCancelled. A user cancel leaves the tab alone; every failure navigates the
   * tab back to the HebrewBooks page and shows the reason in its banner — the tab is never
   * closed, so the user sees why nothing opened. `error` is the service's reason for failures
   * that are neither "not found" nor "offline" (HTTP status, disk error, invalid id).
   */
  function cancelHbDownload(
    tabId: string,
    notFound = false,
    noInternet = false,
    cancelled = false,
    error?: string,
    stalled = false,
  ) {
    stopHbProgressPoll(tabId)
    _converting.delete(tabId)
    // The user pressed ביטול, which already set the tab: the abort's own event must not change it again.
    if (cancelled) return
    failHbDownload(tabId,
      noInternet ? t('stores.noInternet')
        : stalled ? t('stores.downloadStalled')
        : notFound ? t('stores.bookNotDownloadable')
          : error ? t('stores.downloadFailedWith', { error }) : t('stores.downloadFailed'))
  }

  /** Why the download of each tab failed: the PDF page shows it in a popup (Try again / Close). */
  const downloadFailures = ref<Record<string, string>>({})

  /** A failed download stays on its PDF page, which shows why; nothing navigates away. */
  function failHbDownload(tabId: string, reason: string) {
    stopHbProgressPoll(tabId)
    _converting.delete(tabId)
    if (!tabStore.tabs.some((x) => x.id === tabId)) return
    tabStore.updateTab(tabId, { localFileConverting: false, localFileDownloadProgress: undefined })
    downloadFailures.value = { ...downloadFailures.value, [tabId]: reason }
  }

  function clearDownloadFailure(tabId: string) {
    if (!(tabId in downloadFailures.value)) return
    const { [tabId]: _, ...rest } = downloadFailures.value
    downloadFailures.value = rest
  }

  /** Try again: the same book in the same tab (restoreTab: folder, cache, then a download). */
  function retryHbDownload(tabId: string) {
    clearDownloadFailure(tabId)
    const tab = tabStore.tabs.find((x) => x.id === tabId)
    if (tab && isTalmudScanWait(tab)) {
      startTalmudScanDownload(tabId, tab.pdfSourceBookId!, tab.title ?? '')
      return
    }
    void restoreTab(tabId, true)
  }

  /** Close the popup: the tab goes back to the HebrewBooks page (a Talmud scan's: to its book). */
  function closeFailedDownload(tabId: string) {
    clearDownloadFailure(tabId)
    if (leaveTalmudScan(tabId)) return
    tabStore.updateTab(tabId, {
      route: '/hebrewbooks',
      title: t('stores.tabTitle.hebrewbooks'),
      localFileConverting: false,
      localFileVirtualUrl: undefined,
      localFileName: undefined,
    })
  }

  // ── Otzaria's Talmud Bavli scans: downloaded (the library came without them), then the tractate opens in its tab ──
  const libraryDownload = useSeforimLibraryDownload()
  /**
   * A tab waiting for its tractate's scan: a PDF tab of a text book (pdfSourceBookId) with no file of its own yet -
   * no path, no HebrewBooks book (every other PDF tab has one of them from its first patch). Read off the tab, so a
   * restart mid-download resumes it (restoreTab) and a tab that moved on is never taken for one.
   */
  function isTalmudScanWait(tab: Tab): boolean {
    return tab.route === '/pdf-view' && tab.pdfSourceBookId != null && !tab.localFilePath && !tab.localFileHbBookId
  }

  /** The tab stops waiting for a Talmud scan and goes back to its book's text. False when it was not waiting for one. */
  function leaveTalmudScan(tabId: string): boolean {
    const tab = tabStore.tabs.find((x) => x.id === tabId)
    if (!tab || !isTalmudScanWait(tab)) return false
    tabStore.updateTab(tabId, {
      ...NO_FILE,
      route: '/book-view',
      title: '',
      bookId: tab.pdfSourceBookId,
      openTocLineIndex: tab.pdfSourceLineIndex,
    })
    return true
  }

  /**
   * The tab (already its /pdf-view placeholder, opened from the book by useBookEditionOpen) shows the download, then
   * the tractate's scan - its path saved in the tab, so a restore never downloads again.
   */
  function startTalmudScanDownload(tabId: string, bookId: number, title: string) {
    clearDownloadFailure(tabId)
    _converting.add(tabId)
    tabStore.stampPlaceholderFile(tabId, {
      title,
      localFileName: title,
      localFileConverting: true,
      localFileLoadingType: 'downloading',
      localFileDownloadProgress: undefined,
      localFileVirtualUrl: undefined,
    }, false)
    void downloadTalmudScan(tabId, bookId)
  }

  /**
   * Polls, never waits on one frame: the stream's last frame may be an older run's (a stale Failed),
   * a start may come while another run is busy (a no-op), and a short run may pass between frames.
   * So: until the scan is on disk, a failure seen after our run ran, or too many starts.
   */
  async function downloadTalmudScan(tabId: string, bookId: number) {
    const waiting = () => {
      const tab = tabStore.tabs.find((x) => x.id === tabId)
      return _converting.has(tabId) && !!tab && isTalmudScanWait(tab) && tab.pdfSourceBookId === bookId
    }
    const talmudPath = async () => (await getHebrewBooksEditions(bookId)).talmudPdfPath
    let path: string | null = null
    try {
      path = await talmudPath()
      let starts = 0
      let sawRunning = false
      let idleSince = 0
      while (!path && waiting()) {
        if (Date.now() - idleSince > TALMUD_IDLE_RESTART_MS) {
          if (starts >= TALMUD_MAX_STARTS) break
          await serviceCall('startTalmudPdfDownload', {})
          starts++
          sawRunning = false
          idleSince = Date.now()
        }
        await new Promise<void>((done) => setTimeout(done, 1000))
        if (!waiting()) return
        const frame = libraryDownload.frame.value
        if (frame?.running) {
          sawRunning = true
          idleSince = Date.now()
          const percent = frame.phase === SeforimLibraryDownloadPhase.DownloadingTalmudPdfs && frame.total > 0
            ? Math.min(100, (frame.received / frame.total) * 100) : NaN
          tabStore.updateTabWithoutHistory(tabId, {
            localFileDownloadProgress: Number.isNaN(percent) ? libraryDownload.statusText.value || undefined : `${percent.toFixed(0)}%`,
          })
          continue
        }
        path = await talmudPath()
        if (sawRunning && frame?.phase === SeforimLibraryDownloadPhase.Failed) break
      }
    } catch (error) {
      console.error('[talmud-scan] downloading the Talmud scans failed', { tabId, bookId, error })
    }
    if (!waiting()) return
    if (!path) {
      console.error('[talmud-scan] the Talmud scan is still missing after the download', { bookId, frame: libraryDownload.frame.value })
      failHbDownload(tabId, t('bookView.toolbar.scanDownloadFailed'))
      return
    }
    _converting.delete(tabId)
    // Named after the scan, the tractate: the book may be Rashi or Tosafot on it.
    const title = path.slice(path.lastIndexOf('\\') + 1).replace(/\.pdf$/i, '')
    tabStore.stampPlaceholderFile(tabId, { title, localFileName: title, localFilePath: path, localFileConverting: false, localFileLoadingType: undefined, localFileDownloadProgress: undefined })
    void restoreTab(tabId, true)
  }

  /** Open a HebrewBooks PDF directly (used by session restore). */
  function openHbBook(url: string, bookTitle: string, bookId: string) {
    tabStore.updateActiveTab({
      route: '/pdf-view',
      title: bookTitle,
      localFileVirtualUrl: url,
      localFileHbPath: undefined,
      localFileName: bookTitle,
      localFileHbBookId: bookId,
      localFileHbBookTitle: bookTitle,
    })
  }

  /**
   * Called on app init for every restored /pdf-view or /html-view tab, and by the
   * address-bar recents path after it navigates a tab to a file location.
   *
   * On a HebrewBooks restore failure the two callers want opposite things: an
   * app-init tab is a leftover from a dead session and should close, but a LIVE tab
   * the user just navigated must survive — closing it would also discard its
   * back-history. `keepTabOpenOnFailure` navigates it home instead (same recovery
   * as openFromHistory).
   */
  async function restoreTab(tabId: string, keepTabOpenOnFailure = false) {
    const tab = tabStore.tabs.find((t) => t.id === tabId)
    if (!tab || (tab.route !== '/pdf-view' && tab.route !== '/html-view')) return

    if (tab.localFileHbBookId) {
      const hbBookId = tab.localFileHbBookId
      const localFolder = useSettingsStore().hebrewBooksLocalFolder || undefined
      tabStore.updateTab(tabId, { localFileConverting: true, localFileLoadingType: 'downloading' })
      _converting.add(tabId)
      // If restore misses and re-downloads, show live progress under the spinner (dev).
      startHbProgressPoll(tabId, hbBookId)
      const res = await restoreHbPdf(hbBookId, tab.localFileHbBookTitle ?? '', tabId, localFolder)
      // The tab may have navigated elsewhere during the await (a second quick pick
      // targets the same tab) — a late result must not stamp the OLD document onto
      // it. Any conversion still running on the tab (another HB book, a book-id-less
      // HB download, a Word conversion) owns the poller and converting flag now, so
      // clean them up only when the tab is not converting at all.
      const liveTab = tabStore.tabs.find((t) => t.id === tabId)
      if (liveTab?.localFileHbBookId !== hbBookId) {
        if (!liveTab || (!liveTab.localFileHbBookId && !liveTab.localFileConverting)) {
          stopHbProgressPoll(tabId)
          _converting.delete(tabId)
        }
        return
      }
      if (!res) {
        stopHbProgressPoll(tabId)
        _converting.delete(tabId)
        if (tabStore.keepsTabForLater(tabId)) {
          tabStore.updateTabWithoutHistory(tabId, { localFileConverting: false, localFileLoadingType: undefined })
        } else if (keepTabOpenOnFailure) {
          tabStore.updateTab(tabId, { route: '/', title: t('stores.tabTitle.home'), localFileConverting: false, localFileLoadingType: undefined })
        } else {
          tabStore.closeTab(tabId)
        }
      } else if ('url' in res) {
        stopHbProgressPoll(tabId) // local/cache hit — no download happened
        _converting.delete(tabId)
        tabStore.updateTab(tabId, {
          localFileVirtualUrl: res.url,
          localFileHbPath: res.path,
          localFileConverting: false,
          localFileLoadingType: undefined,
        })
      }
      // redownload: true — stays in _converting, poller runs, hbPdfReady push event will finish it
    } else if (isTalmudScanWait(tab)) {
      // Closed mid-download: the download goes on.
      startTalmudScanDownload(tabId, tab.pdfSourceBookId!, tab.title ?? '')
    } else if (tab.localFilePath) {
      const ext = tab.localFilePath.substring(tab.localFilePath.lastIndexOf('.')).toLowerCase()
      if (ext === '.txt') {
        // .txt tabs restore directly — FastDocView reads the file itself
        tabStore.updateTab(tabId, { route: '/fast-doc-view' })
      } else {
        const filePath = tab.localFilePath
        if (_serving.get(tabId) === filePath) return
        _serving.set(tabId, filePath)
        const res = await openLocalFile(filePath).finally(() => { if (_serving.get(tabId) === filePath) _serving.delete(tabId) })
        // A second quick pick can retarget this tab during the await — a late
        // result for the OLD file must not overwrite the new document's URL.
        const liveTab = tabStore.tabs.find((t) => t.id === tabId)
        if (res && liveTab?.localFilePath === filePath) {
          // Route by what is actually served: dev Word docs may come back as HTML
          // (Office-free fallback) — res.kind reports it. Fall back to the extension.
          const isHtmlLike = res.kind === 'html' || (!res.kind && (ext === '.htm' || ext === '.html'))
          const route = isHtmlLike ? '/html-view' : '/pdf-view'
          // Without history: this completes the navigation the tab already
          // recorded — recording the arriving route again would add a second
          // frame at the same location and make Back need two presses.
          tabStore.updateTabWithoutHistory(tabId, { localFileVirtualUrl: res.url, route })
        }
      }
    }
  }

  /**
   * A library book that is a file of the user's (BookInfo.sourceFilePath) opens in the file's own viewer. A type the
   * app has no viewer for (EPUB, Markdown, .text, .wbk, .xhtml) goes to FastDocView: its page says so, and its toolbar offers the default program.
   */
  function showBookFile(tabId: string, filePath: string, title: string) {
    const ext = filePath.substring(filePath.lastIndexOf('.')).toLowerCase()
    const route = ext === '.pdf' ? '/pdf-view' : ext === '.htm' || ext === '.html' ? '/html-view' : '/fast-doc-view'
    // Nothing of a document the tab showed before the book stays on it (the catalog's own patch leaves its file fields).
    releaseTabFile(tabId)
    tabStore.turnBookIntoFile(tabId, {
      ...NO_FILE, isOtzariaAddin: false,
      pdfInitialOutlineTarget: undefined, pdfInitialPage: undefined, pdfInitialSearch: undefined, fastDocViewInitialHit: undefined,
      route, title, localFilePath: filePath, localFileName: filePath.substring(filePath.search(/[^\\/]*$/)),
    })
    void restoreTab(tabId, true)
  }

  /**
   * Opens a document from the recently opened history.
   * Re-registers the virtual host for PDF/HTML files (the previous session's URL is gone),
   * re-downloads HebrewBooks PDFs if needed, and navigates the active tab
   * to the result. Follow-up patches after awaits go by tabId, not "whatever is active now".
   */
  async function openFromHistory(
    entry: import('@/stores/recentLocations').RecentLocation,
    openInNewTab = false,
  ): Promise<void> {
    const { route, title, localFilePath, localFileHbBookId, localFileHbBookTitle } = entry

    // For a Ctrl/⌘-click, open a fresh tab in the target pane; otherwise navigate
    // the active tab in place. Both return the id so post-await patches target it.
    const placeTab = (fields: Omit<Tab, 'id' | 'pane'>): string =>
      openInNewTab ? openInTargetPane(fields) : updateActiveInTargetPane(fields)

    if (localFileHbBookId) {
      const localFolder = useSettingsStore().hebrewBooksLocalFolder || undefined
      const tabId = placeTab({
        route: '/pdf-view',
        title,
        localFileName: title,
        localFileHbBookId,
        localFileHbBookTitle,
        localFileConverting: true,
        localFileLoadingType: 'downloading',
        localFileVirtualUrl: undefined,
        localFileHbPath: undefined,
      })
      _converting.add(tabId)
      startHbProgressPoll(tabId, localFileHbBookId)
      const res = await restoreHbPdf(localFileHbBookId, localFileHbBookTitle ?? '', tabId, localFolder)
      // Same supersede guard as restoreTab: a second quick pick retargets this tab
      // during the await, and a late result must not stamp the old book onto it. Any
      // conversion still running on the tab owns the poller and converting flag, so
      // clean them up only when the tab is not converting at all.
      const liveTab = tabStore.tabs.find((t) => t.id === tabId)
      if (liveTab?.localFileHbBookId !== localFileHbBookId) {
        if (!liveTab || (!liveTab.localFileHbBookId && !liveTab.localFileConverting)) {
          stopHbProgressPoll(tabId)
          _converting.delete(tabId)
        }
        return
      }
      if (!res) {
        stopHbProgressPoll(tabId)
        _converting.delete(tabId)
        tabStore.updateTab(tabId, { route: '/', title: t('stores.tabTitle.home'), localFileConverting: false })
      } else if ('url' in res) {
        stopHbProgressPoll(tabId)
        _converting.delete(tabId)
        tabStore.updateTab(tabId, { localFileVirtualUrl: res.url, localFileHbPath: res.path, localFileConverting: false, localFileLoadingType: undefined })
      }
      // redownload: true — poller runs, hbPdfReady push event will finish it
      return
    }

    if (localFilePath) {
      const ext = localFilePath.substring(localFilePath.lastIndexOf('.')).toLowerCase()
      // Resume where the reader stopped, as a book's row does.
      const openFilePlace = tabStore.locationPatch(entry.id)?.openFilePlace
      // A type with no viewer was left on FastDocView's page, which says so (showBookFile).
      if (route === '/fast-doc-view' || opensInFastDocView(localFilePath)) {
        placeTab({ route: '/fast-doc-view', title, localFileName: entry.localFileName ?? title, localFilePath, openFilePlace })
        return
      }
      const isHtmlLike = ext === '.htm' || ext === '.html'
      const fileRoute: import('@/stores/tabStore').TabRoute = isHtmlLike ? '/html-view' : '/pdf-view'
      const tabId = placeTab({ route: fileRoute, title, localFileName: entry.localFileName ?? title, localFilePath, openFilePlace, localFileVirtualUrl: undefined, localFileConverting: false })
      const res = await openLocalFile(localFilePath)
      // Supersede guard + no history frame — same reasons as in restoreTab: a late
      // result must not overwrite a newer pick's document, and this patch completes
      // the navigation placeTab already recorded rather than making a new one.
      const liveTab = tabStore.tabs.find((t) => t.id === tabId)
      if (res && liveTab?.localFilePath === localFilePath) {
        // Dev may serve a Word doc as HTML (Office-free fallback) — follow the served kind.
        const route = res.kind === 'html' ? '/html-view' : res.kind === 'pdf' ? '/pdf-view' : fileRoute
        tabStore.updateTabWithoutHistory(tabId, { localFileVirtualUrl: res.url, route })
      }
      return
    }

    // No stored path — an older recents entry saved before local files carried one. Nothing can
    // be re-served, so open the tab empty and let the user re-open the file. Not a dev/hosted
    // distinction: both modes serve real paths now (hosted via its virtual host, dev via the
    // service's capability-gated /khs-file proxy).
    placeTab({ route, title, localFileName: entry.localFileName ?? title })
  }

  return {
    virtualUrl,
    fileName,
    converting,
    loadingType,
    downloadErrorMessage,
    downloadFailures,
    startTalmudScanDownload,
    retryHbDownload,
    closeFailedDownload,
    startLocalFileConversion,
    finishLocalFileConversion,
    finalizeConvertingFromReply,
    cancelConversion,
    startHbDownload,
    finishHbDownload,
    cancelHbDownload,
    releaseTabFile,
    openHbBook,
    restoreTab,
    showBookFile,
    openFromHistory,
  }
})
