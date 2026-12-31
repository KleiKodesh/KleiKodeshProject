using KitveiHakodeshLib.Bridge;
using KitveiHakodeshLib.Diagnostics;
using KitveiHakodeshLib.Dictionary;
using KitveiHakodeshLib.HebrewBooks;
using KitveiHakodeshLib.LocalFile;
using KitveiHakodesh.Core.LocalFiles;
using KitveiHakodesh.Core.Settings;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace KitveiHakodeshLib
{
    // Core AppViewer partial — WebView2 environment setup, initialisation, suspension,
    // and public API surface.
    //
    // Split across partial classes by concern:
    //   AppViewerSplash.cs          — splash screen show/hide
    //   AppViewerTheme.cs           — title-bar theme wiring and setTheme handler
    //   AppViewerNavigation.cs      — navigation guard (allowlist) and reload logic
    //   AppViewerMessageHandlers.cs — bridge message dispatch and all Handle* methods
    public partial class AppViewer : UserControl
    {
        private static readonly string AppDir =
            Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "KitveiHakodesh");

        // Shared across all AppViewer instances in this process — one browser process,
        // one localStorage origin. The folder name is fixed per process (set via
        // WebCacheFolder before the first instance initialises).
        private static Task<CoreWebView2Environment> _sharedEnvTask;

        /// <summary>
        /// Starts the shared browser environment for <paramref name="webCacheFolder"/> now,
        /// before any AppViewer exists. The browser process takes over a second to come up;
        /// a host that calls this first thing in Main gets that second in parallel with its own
        /// startup (assembly loads, the form) instead of after it. Call on the UI thread, with
        /// the same folder the AppViewer will be given; the AppViewer then reuses this one.
        /// </summary>
        public static void StartSharedEnvironment(string webCacheFolder)
            => GetSharedEnv(UserDataFolderFor(webCacheFolder));

        // Test mode (HostTestMode): the rig's own profile folder, never the user's.
        private static string UserDataFolderFor(string webCacheFolder)
        {
            // The local HTML page origins' pool is kept per browser profile (HtmlPageHostPool.ForApp).
            HtmlPagesProfile = webCacheFolder;
            // The app root, not this exe's folder: the Word add-in runs from Office's folder or a shadow copy, and the
            // desktop app and the Word pane share one profile (same folder, same options - GetSharedEnv - or WebView2
            // refuses the second one). A portable copy's root is its own folder (AppRootFolder).
            return Path.Combine(HostTestMode.ProfileDir ?? Path.Combine(KitveiHakodesh.Core.Common.AppRootFolder.Path, "KitveiHakodesh"), webCacheFolder);
        }

        /// <summary>The browser profile's name (the WebView2 user data folder's), for the page origins' pool.</summary>
        internal static string HtmlPagesProfile { get; private set; } = "";

        private static Task<CoreWebView2Environment> GetSharedEnv(string userDataFolder)
        {
            if (_sharedEnvTask == null)
            {
                var options = new CoreWebView2EnvironmentOptions
                {
                    // Disable background features that are irrelevant for a local book reader
                    // and consume memory/CPU unnecessarily.
                    //
                    // --disable-background-networking   — no background sync, prefetch, or
                    //                                     safe-browsing pings
                    // --disable-client-side-phishing-detection — no ML phishing model loaded
                    // --disable-default-apps            — no default app installation checks
                    // --disable-extensions              — no browser extension support
                    // --disable-sync                    — no Edge/Chrome profile sync
                    // --disable-translate               — no translation bar or model download
                    // --no-first-run                    — skip first-run experience dialogs
                    // --no-default-browser-check        — skip default browser prompt
                    //
                    // V8 heap limits:
                    // --js-flags=--max_old_space_size=512
                    //   Caps the V8 old-generation (long-lived objects) heap at 512 MB.
                    //   Default is ~4 GB on 64-bit. A book reader does not need gigabytes
                    //   of JS heap; capping it forces V8 to run GC more aggressively and
                    //   prevents runaway memory growth from accumulated closures, caches,
                    //   and PDF.js decoded page data.
                    // --js-flags=--max_semi_space_size=4
                    //   Caps the young-generation (short-lived objects) semi-space at 4 MB.
                    //   Default is ~8 MB. Smaller semi-space = more frequent minor GCs,
                    //   which keeps short-lived allocations (render frames, event objects)
                    //   from accumulating before collection.
                    //
                    // --disable-features=CalculateNativeWinOcclusion
                    //   Disables Windows occlusion tracking (detecting when the window is
                    //   covered by another window). We handle our own suspension via
                    //   TrySuspendAsync on VisibleChanged; the native occlusion tracker
                    //   adds background thread overhead with no benefit here.
                    AdditionalBrowserArguments =
                        "--disable-background-networking " +
                        "--disable-client-side-phishing-detection " +
                        "--disable-default-apps " +
                        "--disable-extensions " +
                        "--disable-sync " +
                        "--disable-translate " +
                        "--no-first-run " +
                        "--no-default-browser-check " +
                        "--js-flags=\"--max_old_space_size=512 --max_semi_space_size=4\" " +
                        // The page's own window is always hidden (IsPageHost): Chromium would hold every timer of
                        // the page to about one second (a 50 ms debounce took 1 s; measured), and after five
                        // minutes to one wake-up a minute. All page code - search debounces, toasts, saves,
                        // retries - runs on those timers, so the throttling is off. One --disable-features list:
                        // a second flag would replace this one.
                        "--disable-background-timer-throttling " +
                        "--disable-renderer-backgrounding " +
                        "--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling " +
                        // The app page is served from http://kitveihakodesh-app, which Chromium does
                        // not count as a secure context, and a frame inside a non-secure page never
                        // is one either - so the Kiwix reader (Websites page, https://kiwix-app) lost
                        // navigator.serviceWorker and fell back to its restricted mode. Treating the
                        // app's own local origin as secure restores it; nothing on the web is affected.
                        // http://kitvei-pages-<n>: local HTML pages' origins, one per folder - a service worker serves
                        // them and needs a secure origin. Exact hosts only: the flag takes no wildcards (measured).
                        "--unsafely-treat-insecure-origin-as-secure=http://kitveihakodesh-app," + PagesOriginList() +
                        // Hosted e2e rig only (HostTestMode, off unless KH_TEST_CDP_PORT is set).
                        (HostTestMode.IsOn ? " --remote-debugging-port=" + HostTestMode.CdpPort : ""),

                    // Disable tracking prevention — all content is local or from a single
                    // trusted domain; the feature adds overhead with no benefit here.
                    EnableTrackingPrevention = false,
                };

                // Keep the webcache alongside the other cache folders under the app's
                // install directory (AppDomain.CurrentDomain.BaseDirectory), consistent
                // with LocalFileHandler and HebrewBooksHandler.
                _sharedEnvTask = CoreWebView2Environment.CreateAsync(
                    browserExecutableFolder: null,
                    userDataFolder: userDataFolder,
                    options: options);
            }
            return _sharedEnvTask;
        }

        /// <summary>
        /// Local HTML pages' origins, one per folder: http://kitvei-pages-0 .. -(n-1) (LocalHtmlPages, HtmlPageHostPool).
        /// Each one's folder mapping holds only the app's khs-pages folder (the boot page, the service worker and its
        /// route script); the pages themselves come from the host's served folders through that worker
        /// (LocalFileHandler, vue-frontend/public/khs-pages/). Fixed at startup: the secure-origin list is a browser
        /// argument, and a mapping must exist on a view before its frames use the host.
        /// </summary>
        internal static readonly int HtmlPageHostCount = HostTestMode.HtmlPageHosts ?? HtmlPageHostPool.DefaultSize;

        private static string PagesOriginList()
        {
            var list = new System.Text.StringBuilder();
            for (int i = 0; i < HtmlPageHostCount; i++) list.Append(i == 0 ? "" : ",").Append(LocalHtmlPages.PagesOrigin(i));
            return list.ToString();
        }

        /// <summary>Every page origin mapped on <paramref name="core"/> (the main view and each app window's view).</summary>
        /// <summary>The app's own pages folder every page origin is mapped to until a folder takes the origin.</summary>
        internal static string PagesAppFolder => Path.Combine(AppDir, "khs-pages");

        private void MapPagesOrigins(CoreWebView2 core)
        {
            var timer = System.Diagnostics.Stopwatch.StartNew();
            string folder = Path.Combine(AppDir, "khs-pages");
            for (int i = 0; i < HtmlPageHostCount; i++)
                core.SetVirtualHostNameToFolderMapping(LocalHtmlPages.PagesHost(i), folder, CoreWebView2HostResourceAccessKind.DenyCors);
            PdfOpenLog.Log("html", HtmlPageHostCount + " page origins mapped in " + timer.ElapsedMilliseconds + " ms");
        }

        // ── Fields ──────────────────────────────────────────────────────────────────

        private readonly WebView2 _webView = new WebView2 { Dock = DockStyle.Fill };
        private WebBridge _bridge;
        // Seforim and dictionary data: the page calls the KitveiHakodesh service itself through
        // this relay (serviceClient.ts -> http://kitvei-service -> the service pipe). Nothing in
        // this process answers a data op any more.
        private ServiceRpcRelay _serviceRelay;
        // Installs, repairs or starts the service when it is not there (see the launcher).
        private KitveiHakodeshLib.Service.KitveiHakodeshServiceLauncher _serviceLauncher;
        private LocalFileHandler _localFile;
        private FileExplorerHandler _fileExplorer;
        private HebrewBooksHandler _hb;
        private KitveiHakodeshLib.WebSites.WebSitesFrameHeaderStripper _webSites;
        private string _dbInjectionScriptId;
        // The one-shot script carrying the launch files' open events and workspace (InjectStartupOpenEventsAsync).
        private string _startupEventsScriptId;

        // File paths queued before the Vue app has finished mounting.
        // Dispatched when Vue sends the 'appReady' message, guaranteeing that all
        // event listeners (localFileStore) are live before the push event fires.
        // A list, not one slot: Explorer opens a multi-file selection as one launch
        // per file, so several can arrive before the app is ready.
        private readonly System.Collections.Generic.List<string> _pendingFilePaths = new System.Collections.Generic.List<string>();
        // A search request queued before the Vue app has finished mounting, dispatched
        // on 'appReady' just like _pendingFilePaths. Only the last request is kept.
        private (string text, string target)? _pendingSearch;
        // An open-book (deep link) request queued before the Vue app is ready. Same
        // dispatch-on-'appReady' pattern; only the last request is kept.
        private HostLink _pendingOpenBook;
        // A daily-learning link (standalone calendar) waiting for 'appReady'; only the last is kept.
        private DailyLearningLink _pendingDailyLearning;
        // A taskbar jump list item (a home page history entry) waiting for 'appReady'; only the last is kept.
        private RecentLocationLink _pendingRecentLocation;
        // A PDF to open at a page, waiting for 'appReady'; only the last is kept.
        private PdfLink _pendingPdf;
        // A taskbar jump list workspace waiting for the page's start script or, later, 'appReady'; only the last is kept.
        private WorkspaceLink _pendingWorkspace;
        // A "--calendar" launch (the installer's calendar shortcut) waiting for 'appReady'.
        private bool _pendingCalendarWindow;
        // True once Vue has sent 'appReady' — prevents re-queueing after first mount.
        private bool _appReady;
        // Completed by the page's 'persistenceFlushed' message while FlushPersistenceAsync
        // is waiting for it; null the rest of the time.
        private TaskCompletionSource<bool> _persistenceFlushAck;
        // CloseAfterPersistenceFlush has already run for the host form: the next close
        // goes straight through.
        private bool _hostCloseFlushDone;


        // ── Public API ──────────────────────────────────────────────────────────────

        /// <summary>
        /// True when hosted in the Word task pane. Tells the page (window.__webviewIsVsto) that it runs in
        /// the add-in - split view is disabled there. Must be set before the WebView2 finishes initialising
        /// (i.e. before <see cref="InitAsyncCore"/> injects the startup script).
        /// </summary>
        public bool IsVstoHost { get; set; } = false;

        /// <summary>
        /// Which desktop-app window this viewer fills: "" for the first window, "word" for the Word
        /// panes (they share the app's browser profile), else a short id. The page keeps each window's tabs under its own storage keys
        /// (window.__webviewWindowId, vue-frontend/src/stores/windowScope.ts). Set before the
        /// WebView2 finishes initialising, like <see cref="IsVstoHost"/>.
        /// </summary>
        public string WindowId { get; set; } = "";

        /// <summary>
        /// Set before the viewer starts: this window starts hidden (the calendar launched on its
        /// own). The page then reopens no other window; their tabs wait in this one.
        /// </summary>
        public bool StartHidden { get; set; }

        /// <summary>True once the WebView2 exists (its controller is created).</summary>
        public bool IsCoreInitialized { get; private set; }

        /// <summary>Raised once the WebView2 exists. A page host hides its window only after this (Program.Docking).</summary>
        public event EventHandler CoreInitialized;

        /// <summary>
        /// Set before the viewer starts: this viewer's window is only the page's host and stays
        /// hidden; every window the reader sees is one the page opened (the desktop app).
        /// </summary>
        public bool IsPageHost { get; set; }

        /// <summary>
        /// True while this viewer's window is hidden with the page still running for other windows:
        /// tool windows (widgets) then open as windows of their own, with a taskbar button, since
        /// a window owned by a hidden one would have none. Set by the host.
        /// </summary>
        public bool HostWindowHidden { get; set; }

        /// <summary>
        /// A page host with no window on screen (the calendar launched on its own) is asked for
        /// one: the page opens a window with the tabs waiting in it (a home tab if none wait).
        /// </summary>
        public void OpenWindowForWaitingTabs() => _bridge?.PushEvent(new { @event = "openWindowForWaitingTabs" });

        /// <summary>
        /// Set by a host whose pane is not a window (the Word task pane): asked to put this viewer into a
        /// full-screen window when the page requests fullscreen. Once in a window, fullscreen toggles that window.
        /// </summary>
        public Action RequestFullscreenWindow { get; set; }

        /// <summary>
        /// Called by TaskPaneManager via reflection: makes a window.open popup an owned
        /// window of Word. Null in standalone hosts, which own it by the app's root window.
        /// </summary>
        public Action<IntPtr> SetPopupOwner { get; private set; }

        public void SetPopupOwnerAction(Action<IntPtr> action)
        {
            SetPopupOwner = action;
        }

        /// <summary>
        /// Set by the Word add-in (TaskPaneManager, via reflection): makes a window.open popup's window - one with the
        /// add-in's own title bar in the Office colours - and returns the control its content goes in (the window is
        /// that control's form). Null elsewhere: a plain Form themed by the app's dark-mode setting.
        /// </summary>
        public Func<Control> CreatePopupWindow { get; private set; }

        public void SetPopupWindowFactory(Func<Control> factory)
        {
            CreatePopupWindow = factory;
        }

        /// <summary>
        /// Opens a file by path, as if the user had picked it via the file picker.
        /// Safe to call immediately after construction — if the Vue app is not yet
        /// ready the path is queued and opened as soon as 'appReady' is received.
        /// </summary>
        public void OpenFileFromPath(string filePath)
        {
            if (!_appReady)
            {
                // Vue event listeners not live yet — queue until appReady fires.
                _pendingFilePaths.Add(filePath);
            }
            else
            {
                _ = _localFile.OpenFileFromPathAsync(filePath);
            }
        }

        // Intra-word marks that sit ON or BETWEEN letters and must be DELETED (no
        // space), otherwise the surrounding word splits apart:
        //   • gershayim/geresh + straight/typographic quotes ("'׳״‘’“”) — Hebrew
        //     acronym/abbreviation marks, e.g. רשב"א → רשבא (not רשב א)
        //   • Hebrew niqqud + cantillation (U+0591–U+05C7), e.g. שְׁמוֹת֙ → שמות
        //     (the FTS/catalog indexes are unpointed, so pointed text must match them)
        private static readonly Regex _intraWordMarks =
            new Regex("[\"'׳״‘’“”֑-ׇ]", RegexOptions.Compiled);

        // Anything else outside the keep-set (Hebrew letters, Latin letters, digits) —
        // remaining punctuation, whitespace, newlines — collapses to a single space so
        // real word boundaries are preserved.
        private static readonly Regex _nonWordRun =
            new Regex(@"[^א-תa-zA-Z0-9]+", RegexOptions.Compiled);

        /// <summary>
        /// Strips a Word selection down to searchable words. Hebrew acronym marks and
        /// quotes are removed in place (רשב"א → רשבא); every other non-word run
        /// (punctuation, niqqud/cantillation, newlines, whitespace) collapses to a
        /// single space. Returns null/empty when nothing searchable remains.
        /// </summary>
        private static string StripToSearchText(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return null;
            // Delete intra-word marks FIRST (no space), then collapse the rest to spaces.
            string cleaned = _intraWordMarks.Replace(raw, "");
            cleaned = _nonWordRun.Replace(cleaned, " ").Trim();
            return cleaned.Length == 0 ? null : cleaned;
        }

        /// <summary>
        /// Runs a search inside the app from the VSTO host (right-click context menu).
        /// <paramref name="target"/> is "fts" (full-text search page) or "catalog"
        /// (book catalog page). The selection text is stripped of all non-word
        /// characters before being pushed to Vue. Safe to call immediately after the
        /// pane is shown — if Vue is not yet mounted the request is queued and fired
        /// on 'appReady', mirroring <see cref="OpenFileFromPath"/>.
        /// </summary>
        public void SearchFromHost(string text, string target)
        {
            string cleaned = StripToSearchText(text);
            if (cleaned == null) return;

            if (!_appReady)
                _pendingSearch = (cleaned, target);
            else
                _bridge.PushEvent(new { @event = "hostSearch", target, text = cleaned });
        }

        /// <summary>
        /// The text currently selected inside the web app, read live from the browser
        /// at the moment of the call. A browser keeps its selection when the window
        /// loses focus (it just greys out), so this works from a Word context-menu
        /// click while the pane is unfocused. Returns "" when nothing is selected or
        /// the view is not ready.
        /// </summary>
        public async Task<string> GetSelectedTextAsync()
        {
            if (IsDisposed || _webView.IsDisposed || _webView.CoreWebView2 == null)
                return string.Empty;

            // ExecuteScriptAsync returns the result JSON-encoded (a quoted, escaped
            // string for a string result), so it round-trips newlines and quotes in
            // the selection safely.
            string json = await _webView.CoreWebView2.ExecuteScriptAsync(
                "window.getSelection().toString()");
            // Reader only: the serializer's metadata machinery is not loaded for one string.
            using (var doc = JsonDocument.Parse(json))
                return doc.RootElement.ValueKind == JsonValueKind.String ? doc.RootElement.GetString() ?? string.Empty : string.Empty;
        }

        /// <summary>
        /// Asks the page to write out everything it still owes to storage (coalesced tab
        /// list and recents writes, the open book's reading position) and waits for its
        /// ack. Call before disposing the control: closing a WinForms window fires none
        /// of the page's unload events, so a write still sitting in its trailing timer
        /// would be lost. Bounded by <paramref name="timeoutMs"/>; normally a few ms.
        /// Never throws; returns at once when the page is gone or not loaded.
        /// UI thread only (ExecuteScriptAsync).
        /// </summary>
        public Task FlushPersistenceAsync(int timeoutMs = 500)
            => RunPersistenceScriptAsync("__khsFlushPersistence", timeoutMs);

        private bool _unsavedCheckRunning;
        private bool _unsavedQuitApproved;
        private Form _unsavedQuitForm;
        // The page pushes this whenever it changes ('unsavedPdfState'), so the host always holds
        // the current truth: a clean app closes at once, with no round trip to the page.
        private volatile bool _pageHasUnsavedPdf;
        // The page's renderer crashed or exited: nothing can answer for it any more.
        private volatile bool _pageGone;

        private void OnPageProcessFailed(object sender, CoreWebView2ProcessFailedEventArgs e)
        {
            // A page that cannot answer is treated as "may hold unsaved edits": the user is asked natively.
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited
                || e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited
                || e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)
                _pageGone = true;
        }

        /// <summary>The host's own Yes / No question (no page needed). Default = No: the window stays.</summary>
        private bool AskNativeCloseAnyway(Form form)
        {
            var options = HostText.English ? (MessageBoxOptions)0 : MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign;
            return MessageBox.Show(form, HostText.UnsavedPdfQuitQuestion, HostText.AppTitle,
                MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2, options) == DialogResult.Yes;
        }

        private enum QuitAnswer { Clean, PageAsked, NoAnswer }

        /// <summary>
        /// Asks the page to show its Save / Close without saving / Cancel dialog for the unsaved PDFs.
        /// PageAsked: the dialog is up, the close waits for its answer. Clean: nothing was unsaved
        /// after all. NoAnswer: the page did not respond or is gone - the caller asks natively.
        /// No clock ever decides to close: the wait only decides when to ask the user instead.
        /// </summary>
        private Task<QuitAnswer> PageAskedAboutUnsavedPdfAsync() => PageAskedAsync(_webView, "__khsAskUnsavedBeforeQuit");

        /// <summary>The same for one window the page shows, asked by its own function (a popup: '__khsAskBeforeClose').</summary>
        private async Task<QuitAnswer> PageAskedAsync(WebView2 view, string pageFunction)
        {
            if (_pageGone || IsDisposed || view.IsDisposed || view.CoreWebView2 == null) return QuitAnswer.NoAnswer;
            try
            {
                // A page that wakes up after the time no longer asks: the host did by then.
                const int answerMs = 3000;
                long until = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + answerMs;
                Task<string> script = view.CoreWebView2.ExecuteScriptAsync(
                    "Date.now()<" + until + "&&typeof window." + pageFunction + "==='function'?window." + pageFunction + "():'none'");
                Task first = await Task.WhenAny(script, Task.Delay(answerMs));
                if (first != script || script.Status != TaskStatus.RanToCompletion) return QuitAnswer.NoAnswer;
                string result = script.Result;
                if (result == "\"asked\"") return QuitAnswer.PageAsked;
                // 'clean': nothing unsaved. 'none': the page has no guard (not loaded / navigated away): same as clean.
                return QuitAnswer.Clean;
            }
            catch (Exception) { return QuitAnswer.NoAnswer; }
        }

        /// <summary>The user chose to close without saving (or saved): the held close goes through.</summary>
        private void UnsavedQuitConfirmed()
        {
            Form form = _unsavedQuitForm;
            _unsavedQuitForm = null;
            if (form == null || form.IsDisposed) return;
            _unsavedQuitApproved = true;
            try { form.BeginInvoke(new Action(() => { if (!form.IsDisposed) form.Close(); })); }
            catch { /* the form went away */ }
        }

        /// <summary>
        /// Like <see cref="FlushPersistenceAsync"/>, but for a desktop window closing while
        /// other windows stay open: the page deletes everything this window saved (its tabs,
        /// per-tab state and recents) instead of writing it out. Bounded the same way; the
        /// deletes are IndexedDB prefix scans, hence the longer default.
        /// </summary>
        public Task DiscardWindowDataAsync(int timeoutMs = 2000)
            => RunPersistenceScriptAsync("__khsDiscardWindowData", timeoutMs);

        private async Task RunPersistenceScriptAsync(string pageFunction, int timeoutMs)
        {
            if (IsDisposed || _webView.IsDisposed || _webView.CoreWebView2 == null) return;

            var ack = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            _persistenceFlushAck = ack;
            try
            {
                var deadline = Task.Delay(timeoutMs);
                // The page answers 'pending' synchronously and posts 'persistenceFlushed'
                // once its IndexedDB puts have landed. Anything else (no such function:
                // a page that never mounted, or a navigation away from the app) means
                // there is nothing to wait for.
                Task<string> script = _webView.CoreWebView2.ExecuteScriptAsync(
                    "typeof window." + pageFunction + "==='function'?window." + pageFunction + "():'none'");
                Task first = await Task.WhenAny(script, ack.Task, deadline);
                if (first == script && script.Status == TaskStatus.RanToCompletion && script.Result == "\"pending\"")
                    await Task.WhenAny(ack.Task, deadline);
            }
            catch { /* WebView2 torn down mid-flight: nothing left to flush */ }
            finally
            {
                _persistenceFlushAck = null;
            }
        }

        /// <summary>
        /// Call from the host form's FormClosing (after any other work the handler does).
        /// The first close is cancelled, <see cref="FlushPersistenceAsync"/> runs, and the
        /// form is closed again once the page has acked (or the bound has passed); that
        /// second close goes straight through. No message pumping: the wait is an ordinary
        /// await on the UI thread, so the close is delayed by the ack and nothing else.
        /// A Windows shutdown is never held - the flush is fired and the close proceeds.
        /// </summary>
        /// <param name="discardWindowData">
        /// Asked once the close is under way: true when this window closes for good while
        /// others stay open, so its saved data is deleted (<see cref="DiscardWindowDataAsync"/>)
        /// rather than flushed. Null = always flush (the only window, the Word task pane).
        /// </param>
        public async void CloseAfterPersistenceFlush(Form form, FormClosingEventArgs e, Func<Task<bool>> discardWindowData = null)
        {
            if (form == null || e == null || e.Cancel || _hostCloseFlushDone) return;
            if (e.CloseReason == CloseReason.WindowsShutDown)
            {
                _hostCloseFlushDone = true;
                _ = FlushPersistenceAsync();
                return;
            }

            e.Cancel = true;
            PdfOpenLog.Log("close", "host close: reason " + e.CloseReason + ", page has unsaved PDF " + _pageHasUnsavedPdf +
                ", page gone " + _pageGone + ", already approved " + _unsavedQuitApproved + ", check running " + _unsavedCheckRunning);
            // Unsaved PDF edits: the page asks (Save / Close without saving / Cancel) and the
            // window stays open; the user's answer closes it again (UnsavedQuitConfirmed).
            // Never for a forced end (task manager / app exit): nothing may hold those.
            if (!_unsavedQuitApproved && !_unsavedCheckRunning
                && e.CloseReason != CloseReason.TaskManagerClosing && e.CloseReason != CloseReason.ApplicationExitCall
                && (_pageHasUnsavedPdf || _pageGone))
            {
                _unsavedCheckRunning = true;
                QuitAnswer answer;
                try { answer = await PageAskedAboutUnsavedPdfAsync(); }
                finally { _unsavedCheckRunning = false; }
                PdfOpenLog.Log("close", "host close: the page answered " + answer);
                if (answer == QuitAnswer.PageAsked)
                {
                    _unsavedQuitForm = form;
                    return;
                }
                if (answer == QuitAnswer.NoAnswer)
                {
                    // The page is slow, hung or gone: the host asks itself. Closing only on "Yes".
                    _unsavedCheckRunning = true;
                    bool closeAnyway;
                    try { closeAnyway = !form.IsDisposed && AskNativeCloseAnyway(form); }
                    finally { _unsavedCheckRunning = false; }
                    if (!closeAnyway) return;
                    _unsavedQuitApproved = true;
                }
            }
            else if (_unsavedCheckRunning) return;
            _hostCloseFlushDone = true;
            if (discardWindowData != null && await discardWindowData())
                await DiscardWindowDataAsync();
            else
                await FlushPersistenceAsync();
            try
            {
                // Closed by the user again while we waited: nothing left to do.
                if (!form.IsDisposed) form.Close();
            }
            catch { /* the form went away during the wait */ }
        }

        /// <summary>
        /// Opens a book at a specific line inside the app from the VSTO host — driven
        /// by an otzaria://, kitveihakodeshapp:// or zayit:// deep link found in the Word
        /// selection's hyperlinks (see <see cref="HostLink"/>). Otzaria and this app's own
        /// links carry a positional line index that the frontend uses directly; Zayit
        /// links carry a DB line row-id the frontend converts to an index. Queued and
        /// flushed on 'appReady' if Vue is not yet mounted, mirroring
        /// <see cref="OpenFileFromPath"/>.
        /// </summary>
        public void OpenBookFromHost(HostLink link)
        {
            if (link == null) return;

            if (!_appReady)
                _pendingOpenBook = link;
            else
                PushOpenBook(link);
        }

        /// <summary>
        /// Opens one daily-learning cycle's reading (a link from the standalone calendar, see
        /// <see cref="DailyLearningLink"/>); the frontend finds the book and place. Queued until
        /// 'appReady' like <see cref="OpenBookFromHost"/>.
        /// </summary>
        public void OpenDailyLearningFromHost(DailyLearningLink link)
        {
            if (link == null) return;
            if (!_appReady)
                _pendingDailyLearning = link;
            else
                PushOpenDailyLearning(link);
        }

        /// <summary>
        /// The calendar as a widget window (the installer's calendar shortcut launches the app
        /// with --calendar): the page opens it, or brings an open one to the front. Held until the
        /// page is ready on a cold start.
        /// </summary>
        public void OpenCalendarAppWindow()
        {
            if (!_appReady)
                _pendingCalendarWindow = true;
            else
                _bridge.PushEvent(new { @event = "openCalendarAppWindow" });
        }

        /// <summary>
        /// Opens a PDF at a page (see <see cref="PdfLink"/>): in the tab that shows the file already, else in a new
        /// one (the page's localFileStore). Queued until 'appReady' like <see cref="OpenBookFromHost"/>.
        /// </summary>
        public void OpenPdfFromHost(PdfLink link)
        {
            if (link == null) return;
            if (!_appReady)
                _pendingPdf = link;
            else
                PushOpenPdf(link);
        }

        private void PushOpenPdf(PdfLink link)
        {
            if (!System.IO.File.Exists(link.FilePath))
                _bridge.PushEvent(new { @event = "localFileError", message = HostText.FileNotFound + ": " + link.FilePath, filePath = link.FilePath });
            else
                _bridge.PushEvent(new { @event = "hostOpenPdf", filePath = link.FilePath, page = link.Page });
        }

        /// <summary>
        /// Opens one home page history entry (a taskbar jump list item, see <see cref="TaskbarJumpList"/>);
        /// the page opens it as a click on its home card does. Queued until 'appReady' like
        /// <see cref="OpenBookFromHost"/>.
        /// </summary>
        public void OpenRecentLocationFromHost(RecentLocationLink link)
        {
            if (link == null) return;
            if (!_appReady)
                _pendingRecentLocation = link;
            else
                PushOpenRecentLocation(link);
        }

        private void PushOpenRecentLocation(RecentLocationLink link)
        {
            _bridge.PushEvent(new { @event = "hostOpenRecentLocation", id = link.LocationId });
        }

        /// <summary>
        /// Switches to a workspace (a taskbar jump list task, see <see cref="TaskbarJumpList"/>) as a
        /// click in the page's workspaces menu does. On a cold start the page starts in it
        /// (InjectStartupOpenEventsAsync); one that comes while the page loads waits for 'appReady'.
        /// </summary>
        public void SwitchWorkspaceFromHost(WorkspaceLink link)
        {
            if (link == null) return;
            if (!_appReady)
                _pendingWorkspace = link;
            else
                PushSwitchWorkspace(link);
        }

        private void PushSwitchWorkspace(WorkspaceLink link)
        {
            _bridge.PushEvent(new { @event = "hostSwitchWorkspace", id = link.WorkspaceId });
        }

        private void PushOpenDailyLearning(DailyLearningLink link)
        {
            _bridge.PushEvent(new { @event = "hostOpenDailyLearning", cycle = link.Cycle, date = link.Date });
        }

        private void PushOpenBook(HostLink link)
        {
            // Switch, not a ternary: a `x == Zayit ? "zayit" : "otzaria"` shape silently
            // mislabels every scheme added later as "otzaria".
            string scheme;
            switch (link.Scheme)
            {
                case HostLink.LinkScheme.Zayit: scheme = "zayit"; break;
                case HostLink.LinkScheme.KitveiHakodesh: scheme = HostLink.AppScheme; break;
                default: scheme = "otzaria"; break;
            }

            _bridge.PushEvent(new
            {
                @event = "hostOpenBook",
                scheme,
                bookId = link.BookId,    // null when the link names the book by title or by a line id
                title = link.Title,      // Otzaria book:// / inline-link: the book's title (null when by id)
                headings = link.Headings, // book://title#heading: a TOC path to open at (null when absent)
                index = link.Index,      // positional line index (null when absent)
                from = link.From,        // this app's links to exact text: from here in line index...
                endIndex = link.EndIndex, // ...to line endIndex (null = the same line)
                to = link.To,            // ...up to here (null when absent)
                lineId = link.LineId,    // Zayit DB line row-id (null otherwise)
                otherLibrary = link.OtherLibrary, // Otzaria ?source=user|db: - not a book of this library
                mark = link.Mark,        // highlight the whole line
                markText = link.MarkText // highlight a specific span (null when absent)
            });
        }

        // ── Constructor ─────────────────────────────────────────────────────────────

        // Subfolder name under KitveiHakodesh\ used as the WebView2 user-data folder.
        // Stored as a readonly field so it is captured before InitAsync runs.
        private readonly string _webCacheFolder;

        /// <param name="inWord">The Word add-in's side pane (sets <see cref="IsVstoHost"/>).</param>
        public AppViewer(string webCacheFolder = "webcache", bool inWord = false)
        {
            _webCacheFolder = webCacheFolder;
            IsVstoHost = inWord;
            RightToLeft = RightToLeft.No;
            AutoScaleMode = AutoScaleMode.None;
            BackColorChanged += (_, __) => _SyncSplashBackColor();
            VisibleChanged += OnVisibleChanged;
            ParentChanged += OnParentChanged;
            // In Word the add-in tells when Word's theme changed (AddinCommands.ShowKitveiHakodesh).
            if (!inWord) Microsoft.Win32.SystemEvents.UserPreferenceChanged += OnWindowsSettingsChanged;
            Controls.Add(_webView);
            _InitSplash();
            _ = InitAsync();
        }

        // ── Visibility / suspension ─────────────────────────────────────────────────

        // Suspend the WebView2 renderer when the control is hidden (e.g. the host
        // task pane is collapsed or the window is minimised) to free CPU and allow
        // the OS to reclaim the renderer's memory pages.
        // WebView2 resumes automatically when Visible becomes true again, so we
        // only need to handle the hide direction explicitly.
        private bool _focusedOnFirstShow;

        private async void OnVisibleChanged(object sender, EventArgs e)
        {
            if (Visible)
            {
                // Restore the inner WebView2 control visibility so the resumed
                // renderer can paint. WebView2 auto-resumes internally when its
                // control becomes visible, but we hid _webView explicitly on
                // suspend so we must un-hide it here.
                _webView.Visible = true;

                // Restore normal memory target so the renderer can use full resources
                // now that the app is active again.
                if (_webView.CoreWebView2 != null)
                    _webView.CoreWebView2.MemoryUsageTargetLevel =
                        CoreWebView2MemoryUsageTargetLevel.Normal;
                NotifyHostThemeChanged();   // it may have changed while the page slept
                // Its FIRST show after the page loaded gets focus:
                // FocusLoadedContent on NavigationCompleted skipped it while hidden. Only once, or
                // every pane re-show would take the keyboard from the document.
                if (!_focusedOnFirstShow && _webView.CoreWebView2 != null)
                {
                    _focusedOnFirstShow = true;
                    FocusLoadedContent();
                }
                return;
            }

            // A page host's window is always hidden, and its page draws every window on screen.
            if (IsPageHost) return;
            if (_webView.CoreWebView2 == null) return;    // not yet initialised
            if (_webView.CoreWebView2.IsSuspended) return; // already suspended

            // Signal the browser engine to drop cached data and swap memory to disk
            // before suspending. This is the two-step pattern recommended by the
            // WebView2 performance article: set Low first, then TrySuspendAsync.
            _webView.CoreWebView2.MemoryUsageTargetLevel =
                CoreWebView2MemoryUsageTargetLevel.Low;

            // The API requires the WebView2 control's own Visible to be false.
            // Our _webView fills the UserControl (Dock = Fill), so hiding the
            // UserControl also hides _webView — but we set it explicitly to be safe.
            _webView.Visible = false;
            try
            {
                await _webView.CoreWebView2.TrySuspendAsync();
                // Shown again while that was running (a quick switch away and back): the show branch above ran
                // before the suspend finished, so undo it here or the view stays blank.
                if (Visible && !IsDisposed)
                {
                    _webView.Visible = true;
                    if (_webView.CoreWebView2 != null)
                    {
                        if (_webView.CoreWebView2.IsSuspended) _webView.CoreWebView2.Resume();
                        _webView.CoreWebView2.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Normal;
                    }
                }
            }
            catch (Exception ex)
            {
                // Non-fatal — suspension is best-effort. Log and continue.
                System.Diagnostics.Debug.WriteLine("[AppViewer] TrySuspendAsync failed: " + ex.Message);
            }
        }

        // ── Initialisation ──────────────────────────────────────────────────────────

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            _handleReady.TrySetResult(true);
            // Title bar theme is applied via OnHostFormHandleCreated (host Form's
            // HandleCreated event), before the form is visible. Nothing to do here.
        }

        // Completed once this control has its window; InitAsyncCore waits on it.
        private readonly TaskCompletionSource<bool> _handleReady = new TaskCompletionSource<bool>();

        /// <summary>
        /// Creates the WebView2's window as a child of this control's window, in this
        /// window's DPI awareness context. Creating it any earlier puts it on WinForms'
        /// hidden parking window instead, and Windows then refuses to move it under a
        /// parent of a different DPI context (SetParent fails with ERROR_INVALID_STATE,
        /// 5023): Word hosts a task pane in a system-DPI window, while a macro-launched
        /// command runs under the thread's per-monitor context. The pane was then
        /// shown with the page loaded, but the browser sat invisible on the parking
        /// window (issue #331, the white pane).
        /// </summary>
        private void CreateWebViewWindowUnderThis()
        {
            if (_webView.IsHandleCreated) return;
            IntPtr previous = IntPtr.Zero;
            try { previous = SetThreadDpiAwarenessContext(GetWindowDpiAwarenessContext(Handle)); }
            catch (EntryPointNotFoundException) { /* before Windows 10 1607: one context per process */ }
            try { var _ = _webView.Handle; }
            finally { if (previous != IntPtr.Zero) SetThreadDpiAwarenessContext(previous); }
        }

        [System.Runtime.InteropServices.DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr ctx);
        [System.Runtime.InteropServices.DllImport("user32.dll")] private static extern IntPtr GetWindowDpiAwarenessContext(IntPtr h);

        private async Task InitAsync()
        {
            try
            {
                await InitAsyncCore();
            }
            catch (Exception ex)
            {
                // InitAsync is fire-and-forget — swallowed exceptions leave the splash up forever.
                // Hide the splash and surface the error so the user isn't stuck on a blank screen.
                _HideSplash();
                if (ex is WebView2TooOldException old)
                {
                    // Found before the first await, so still inside the constructor: the message waits for the window.
                    if (!IsHandleCreated) await _handleReady.Task;
                    BeginInvoke(new Action(() => ShowWebView2TooOld(old.InstalledVersion)));
                }
                else if (InvokeRequired) Invoke(new Action(() => ShowInitError(ex)));
                else ShowInitError(ex);
            }
        }

        private static bool _webView2MessageOpen;

        /// <summary>
        /// Nothing works without a new enough WebView2: the app ends after the message, a Word pane stays empty. One
        /// message for all windows. The process just ends: no page ever loaded, so there is nothing to save, and an
        /// ordinary close would count the saved windows as closed by the user.
        /// </summary>
        private void ShowWebView2TooOld(string installedVersion)
        {
            if (_webView2MessageOpen) return;
            _webView2MessageOpen = true;
            try { WebView2Requirement.ShowMessage(FindForm(), installedVersion, ownWindow: !IsVstoHost); }
            finally { _webView2MessageOpen = false; }
            if (!IsVstoHost) Environment.Exit(0);
        }

        private void ShowInitError(Exception ex)
        {
            // This Word is the elevated one and the host can reopen the document in a
            // normal Word, where the pane works: offer that instead of a dead end.
            if (IsElevationClash(ex) && _reopenUnelevated != null && ProcessIsElevated())
            {
                var answer = MessageBox.Show(
                    HostText.ThisWordIsAdminReopen, HostText.ErrorBoxTitle,
                    MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
                if (answer == DialogResult.Yes && _reopenUnelevated()) return;
                if (answer == DialogResult.Yes)
                    MessageBox.Show(HostText.OtherWordDifferentElevation, HostText.ErrorBoxTitle,
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            MessageBox.Show(BuildErrorMessage(ex), HostText.ErrorBoxTitle,
                MessageBoxButtons.OK, MessageBoxIcon.Error);
        }

        // Set by the Word host: reopens the pane's document in a normal (non-admin) Word
        // and closes it here. Returns false when it could not (no saved file, user
        // cancelled Word's save prompt).
        private Func<bool> _reopenUnelevated;
        public void SetReopenUnelevatedAction(Func<bool> reopen) => _reopenUnelevated = reopen;

        /// <summary>
        /// 0x8007139F (ERROR_INVALID_STATE) anywhere in the exception chain. WebView2
        /// refuses a data folder already in use by a process of different elevation; the
        /// code can arrive wrapped (AggregateException / TargetInvocation), and checking
        /// only the outer exception showed users the raw error instead of the explanation.
        /// </summary>
        private static bool IsElevationClash(Exception ex)
        {
            const int ErrorInvalidState = unchecked((int)0x8007139F);
            for (var e = ex; e != null; e = e.InnerException)
            {
                if (e.HResult == ErrorInvalidState) return true;
                if (e is AggregateException agg)
                    foreach (var inner in agg.InnerExceptions)
                        if (IsElevationClash(inner)) return true;
            }
            return false;
        }

        private static bool ProcessIsElevated()
        {
            try
            {
                using (var id = System.Security.Principal.WindowsIdentity.GetCurrent())
                    return new System.Security.Principal.WindowsPrincipal(id)
                        .IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
            }
            catch { return false; }
        }

        /// <summary>
        /// Builds the error message for InitAsync failures.
        /// For SQLite interop errors, appends environment diagnostics so users
        /// can include the full context in a bug report.
        /// </summary>
        private static string BuildErrorMessage(Exception ex)
        {
            // 0x8007139F (ERROR_INVALID_STATE): another host (Word or the desktop app) already holds the
            // shared WebView2 data folder with different options - elevation or DPI awareness.
            if (IsElevationClash(ex))
                return HostText.OtherWordDifferentElevation;

            string baseMessage = HostText.InitFailed + "\n" + ex.Message;

            // Detect SQLite native interop failures — these are the hardest to
            // diagnose remotely because they depend on process bitness, Word bitness,
            // and what other SQLite copies exist on the machine.
            bool isSqliteError =
                ex is System.EntryPointNotFoundException ||
                ex is System.DllNotFoundException ||
                ex is System.BadImageFormatException ||
                (ex.Message != null && ex.Message.IndexOf("SQLite", StringComparison.OrdinalIgnoreCase) >= 0) ||
                (ex.Message != null && ex.Message.IndexOf("Interop", StringComparison.OrdinalIgnoreCase) >= 0);

            if (!isSqliteError) return baseMessage;

            try
            {
                var diagnostics = EnvironmentDiagnostics.Collect();
                var sb = new StringBuilder();
                sb.AppendLine(baseMessage);
                sb.AppendLine();
                sb.AppendLine(HostText.EnvironmentDetails);

                // The most relevant fields for this error class.
                var keys = new[]
                {
                    "process.bitness",
                    "process.executable",
                    "office.wordBitness",
                    "office.installType",
                    "office.winwordPeBitness",
                    "sqlite.baseDir.assembly",
                    "sqlite.baseDir.appDomain",
                    "sqlite.baseDir.envVar",
                    "sqlite.interop.appDomain.x86.present",
                    "sqlite.interop.appDomain.x86.path",
                    "sqlite.interop.appDomain.x86.peMachine",
                    "sqlite.interop.appDomain.x64.present",
                    "sqlite.interop.appDomain.x64.path",
                    "sqlite.interop.appDomain.x64.peMachine",
                    "sqlite.interop.appDomain.flat.present",
                    "sqlite.interop.assembly.x86.present",
                    "sqlite.interop.assembly.x64.present",
                    "sqlite.managed.appDomain.present",
                    "sqlite.managed.appDomain.version",
                    "assembly.appDomainBase",
                    "assembly.executingLocation",
                };

                foreach (string key in keys)
                {
                    if (diagnostics.TryGetValue(key, out string val))
                        sb.AppendLine($"  {key}: {val}");
                }

                return sb.ToString();
            }
            catch
            {
                // Diagnostics collection failed — just return the base message.
                return baseMessage;
            }
        }

        private async Task InitAsyncCore()
        {
            // The Word pane has no launcher process that started the service before it (the desktop
            // app's Program does): start it now, beside the browser, not after it.
            if (IsVstoHost) KitveiHakodeshLib.Service.KitveiHakodeshServiceLauncher.StartEarly();
            WebView2Requirement.Check();
            var env = await GetSharedEnv(UserDataFolderFor(_webCacheFolder));
            PdfOpenLog.Startup("browser environment ready");

            // The browser window must be born under ours - see CreateWebViewWindowUnderThis.
            if (!IsHandleCreated) await _handleReady.Task;
            CreateWebViewWindowUnderThis();

            await _webView.EnsureCoreWebView2Async(env);
            PdfOpenLog.Startup("webview ready");
            IsCoreInitialized = true;
            CoreInitialized?.Invoke(this, EventArgs.Empty);

            // ── Disable WebView2 features the app does not use ────────────────────────
            // These are set once after EnsureCoreWebView2Async and before the first
            // navigation so they take effect for the entire session.
            var settings = _webView.CoreWebView2.Settings;

            // Browser-DRAWN UI (context menus, autofill/datalist popups) follows the
            // profile color scheme, not the page's CSS color-scheme; its default is
            // the Windows app-mode setting, which can contradict the app theme
            // (light app, dark datalist popups). Seed from the persisted preference;
            // live theme toggles update it in HandleSetTheme (AppViewerTheme.cs).
            ApplyBrowserUiColorScheme(AppSettingsRegistry.GetDarkMode());

            // The app has its own zoom controls (Ctrl+±, pinch) — block the browser's
            // built-in zoom so the two systems don't fight each other.
            settings.IsZoomControlEnabled = false;

            // No swipe-to-navigate — the app is a single-page reader, not a browser.
            settings.IsSwipeNavigationEnabled = false;

            // No autofill or password saving — the app has no login forms.
            settings.IsPasswordAutosaveEnabled = false;

            // No status bar — the hover-URL tooltip at the bottom left is irrelevant
            // in a native app and wastes a few pixels.
            settings.IsStatusBarEnabled = false;

            // Disable SmartScreen reputation checks — all content is served from local
            // virtual hosts or trusted origins (HebrewBooks download). SmartScreen adds
            // network round-trips and is meaningless for a local book reader.
            //
            // This property lives on ICoreWebView2Settings8 (Runtime 1.0.1587.40+).
            // The wrapper QIs the live runtime for that interface on the property
            // setter, so on an older installed Runtime the assignment throws and takes
            // the whole startup down. It is a pure optimization — skipping it costs
            // nothing but a SmartScreen round-trip — so swallow the version mismatch.
            try
            {
                settings.IsReputationCheckingRequired = false;
            }
            catch (InvalidCastException) { }      // interface missing from this Runtime
            catch (NotImplementedException) { }   // some Runtime builds report it this way

            // Disable the default right-click context menu — the app provides its own
            // context menus where needed. The browser menu exposes irrelevant items
            // (Save image, Inspect, etc.) and is confusing in a native app context.
            settings.AreDefaultContextMenusEnabled = false;

            // The page draws the title bar: CSS app-region: drag marks where it moves the window.
            settings.IsNonClientRegionSupportEnabled = true;

            // Disable DevTools in production — users cannot open the inspector via
            // F12 or right-click. This also prevents accidental exposure of internals.
            // Remove this line (or set to true) during development if needed.
            //settings.AreDevToolsEnabled = false;

            // The browser's accelerator keys (Ctrl+F, Ctrl+P, Ctrl+R, F5, F12...) stay ON: the line
            // below is off. The page gets each key first and cancels the ones the app uses
            // (useAppTitleBarShortcuts.ts; measured by browser-keys-check.yml).
            //settings.AreBrowserAcceleratorKeysEnabled = false;

            // Show a blank page on navigation failure instead of the browser's styled
            // error page. The app is a local reader — navigation errors are internal
            // bugs, not user-facing web errors, so the browser error page is noise.
            //settings.IsBuiltInErrorPageEnabled = false;

            _webView.CoreWebView2.SetVirtualHostNameToFolderMapping(
                "kitveihakodesh-app", AppDir, CoreWebView2HostResourceAccessKind.Allow);
            MapPagesOrigins(_webView.CoreWebView2);
            MapKiwixIfInstalled();

            // Merge both scripts into one AddScriptToExecuteOnDocumentCreatedAsync call —
            // each call is a browser-process round-trip, so one call is faster than two.
            // Only HOST facts are injected; the database path and folder settings are the
            // service's and the page asks it for them.
            // Both registrations are started together and awaited together (each is a
            // browser-process round-trip); both are in place before navigation.
            Task<string> bridgeScript = _webView.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                JsBridge.ForAppFramesOnly(JsBridge.Script + "\n" + HostFactsScript()));

            // IframeScrollScript runs in every frame including local file iframes.
            // It is registered separately because it must not share the same document-created
            // slot as the bridge script — the bridge script references window.chrome.webview
            // which is only available in the top frame.
            //
            // OtzariaAddinBridgeStubScript shares this call (one browser round-trip): it
            // no-ops everywhere except child frames on kitvei-localhtml-* hosts, where the
            // window.Otzaria stub must exist BEFORE the addin's own scripts run. Those
            // frames are cross-origin from the Vue app, so the Vue side cannot inject it —
            // document-created injection is the only path that reaches them.
            Task<string> frameScript = _webView.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                JsBridge.IframeScrollScript + "\n" + JsBridge.OtzariaAddinBridgeStubScript);
            await Task.WhenAll(bridgeScript, frameScript);
            _dbInjectionScriptId = bridgeScript.Result;

            _bridge = new WebBridge(_webView, this);
            HostErrorLog.Attach(_bridge); // the app's background errors print in this page's console
            // The service is a hard dependency: the channel starts it when no instance is
            // listening (KitveiHakodeshServiceLauncher) and retries the call once. A short
            // connect timeout: when the pipe is absent, net48's Connect spins for the whole
            // timeout before failing, and the page's client retries several times.
            _serviceLauncher = new KitveiHakodeshLib.Service.KitveiHakodeshServiceLauncher();
            var serviceLauncher = _serviceLauncher;
            _serviceRelay = new ServiceRpcRelay(
                _webView.CoreWebView2, _bridge,
                new KitveiHakodeshLib.Service.KitveiHakodeshServiceSelfStartingChannel(
                    new KitveiHakodeshLib.Service.KitveiHakodeshServicePipeChannel(connectTimeoutMilliseconds: 1500),
                    serviceLauncher));
            // The first thing this window does: bring the service up, so the page's first requests
            // find it listening instead of paying the start on the hot path. Every window, every
            // time - the service stops itself when nobody uses it, so "already running" is never
            // assumed; a second Word pane finds it listening and returns at once. Never an admin
            // prompt: only the installer installs or repairs the service.
            // A console instance of the service (dev, portable) lives as long as some program uses
            // it: this window counts until it closes (Service/KitveiHakodeshServiceOwnership). The
            // plain pipe channel, not the self-starting one: a heartbeat must not revive a
            // service nobody is using.
            KitveiHakodeshLib.Service.KitveiHakodeshServiceOwnership.WindowOpened(
                new KitveiHakodeshLib.Service.KitveiHakodeshServicePipeChannel(connectTimeoutMilliseconds: 1500));
            _ = Task.Run(async () =>
            {
                try
                {
                    await serviceLauncher.EnsureRunningAsync(System.Threading.CancellationToken.None);
                    KitveiHakodeshLib.Service.KitveiHakodeshServiceOwnership.RegisterNow();
                }
                catch { /* the page's first request reports it */ }
            });

            _localFile = new LocalFileHandler(_bridge, _webView);
            _fileExplorer = new FileExplorerHandler(_bridge);
            _hb = new HebrewBooksHandler(_bridge, _webView, this);
            await InjectStartupOpenEventsAsync();

            PdfOpenLog.Begin();
            PdfOpenLog.WatchPage(_webView.CoreWebView2);
            PrintPreviewWatch.Start(_webView.CoreWebView2, _bridge);
            _webView.CoreWebView2.WebMessageReceived += OnMessageReceived;
            _webView.CoreWebView2.ProcessFailed += OnPageProcessFailed;
            _webView.CoreWebView2.DownloadStarting += OnDownloadStarting;
            _webView.CoreWebView2.NavigationCompleted += OnNavigationCompleted;
            _webView.CoreWebView2.NavigationStarting += OnNavigationStarting;
            _webView.CoreWebView2.NewWindowRequested += OnNewWindowRequested;
            _webView.CoreWebView2.LaunchingExternalUriScheme += OnLaunchingExternalUriScheme;

            PdfOpenLog.Startup("navigate");
            _webView.Source = new Uri("http://kitveihakodesh-app/index.html");

            // Website frame support (~0.3 s) is set up while the page loads. It runs on this
            // (UI) thread with no await before it, so no browser event is handled until it is
            // in place - no frame of the page can exist yet. Its calls are COM, UI thread only.
            _webSites = KitveiHakodeshLib.WebSites.WebSitesFrameHeaderStripper.Attach(_webView.CoreWebView2, AppDir);
            AttachSiteFrameShortcuts();
            AttachSiteFrameNavigation();

            // Safety net: if NavigationCompleted never fires (e.g. WebView2 runtime issue),
            // hide the splash after 8 seconds so the user isn't stuck on a blank screen.
            _ = Task.Delay(8000).ContinueWith(_ => _HideSplash());
        }

        /// <summary>
        /// Hands the files the host was launched with to the page AT BOOT, as the open events it
        /// would otherwise get pushed after 'appReady': main.ts applies them before the app
        /// mounts, so the file's tab is the one drawn first and the restored session's view
        /// never renders ahead of it. A one-shot script - HandleAppReady removes it, so a later
        /// reload does not open the files again. A file this cannot prepare stays queued for
        /// the normal open on 'appReady', which reports the error.
        /// The workspace the host was launched with goes the same way, so the page starts in it.
        /// </summary>
        private async Task InjectStartupOpenEventsAsync()
        {
            var events = new System.Collections.Generic.List<object>();
            for (int i = 0; i < _pendingFilePaths.Count;)
            {
                object openEvent = _localFile.StartupOpenEvent(_pendingFilePaths[i]);
                if (openEvent == null) { i++; continue; }
                events.Add(openEvent);
                _pendingFilePaths.RemoveAt(i);
            }
            string script = "";
            if (events.Count > 0)
                script += "window.__webviewStartupEvents=" + KitveiHakodeshLib.Bridge.JsonPayloadWriter.ToJson(events) + ";";
            if (_pendingWorkspace != null)
            {
                script += "window.__khsStartWorkspace=" + KitveiHakodeshLib.Bridge.JsonPayloadWriter.ToJson(_pendingWorkspace.WorkspaceId) + ";";
                _pendingWorkspace = null;
            }
            if (script.Length == 0) return;
            _startupEventsScriptId = await _webView.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                "if(window===window.top){" + script + "}");
        }

        /// <summary>
        /// The facts only the host knows, injected before the page loads: whether it runs in the
        /// Word task pane (VSTO), and whether the host (Windows, or Word) is dark, for a
        /// page set to match it.
        /// </summary>
        private string HostFactsScript() =>
            "window.__webviewIsVsto=" + (IsVstoHost ? "true" : "false") + ";" +
            (string.IsNullOrEmpty(WindowId) ? "" : "window.__webviewWindowId=" + KitveiHakodeshLib.Bridge.JsonPayloadWriter.ToJson(WindowId) + ";") +
            "window.__webviewHostIsDark=" + (AppSettingsRegistry.HostIsDark() ? "true" : "false") + ";" +
            (StartHidden ? "window.__khsStartHidden=true;" : "") +
            (IsPageHost ? "window.__khsPageHost=true;" : "") +
            KiwixHostFact();

        // ── Dispose ─────────────────────────────────────────────────────────────────

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                Microsoft.Win32.SystemEvents.UserPreferenceChanged -= OnWindowsSettingsChanged;
                if (_bridge != null) HostErrorLog.Detach(_bridge);
                UninstallHorizontalWheelFilter();

                // Unsubscribe all CoreWebView2 event handlers before the control is
                // torn down. Leaving them attached creates reference cycles that prevent
                // the renderer process from being released (per the WebView2 performance
                // article: "Remove native event handlers before disposing WebView2 objects").
                if (_webView.CoreWebView2 != null)
                {
                    _webView.CoreWebView2.WebMessageReceived -= OnMessageReceived;
                    _webView.CoreWebView2.ProcessFailed -= OnPageProcessFailed;
                    // Must be OUR OnDownloadStarting, not _hb's: `-=` matches on delegate
                    // target, and we subscribed this class's method (which forwards to _hb).
                    // Unsubscribing _hb's was a silent no-op that left the handler attached.
                    _webView.CoreWebView2.DownloadStarting -= OnDownloadStarting;
                    _webView.CoreWebView2.NavigationStarting -= OnNavigationStarting;
                    _webView.CoreWebView2.NewWindowRequested -= OnNewWindowRequested;
                    _webView.CoreWebView2.LaunchingExternalUriScheme -= OnLaunchingExternalUriScheme;
                    // OnNavigationCompleted stays subscribed for the WebView2's whole lifetime —
                    // it is what restores the app shell when a navigation off it fails — so this
                    // is the only place it comes off.
                    _webView.CoreWebView2.NavigationCompleted -= OnNavigationCompleted;
                }

                // Release all virtual host mappings so WebView2 does not hold folder
                // handles after the process exits.
                _localFile?.DisposeAllHosts();
                _serviceRelay?.Detach();
                _webSites?.Detach();
                StopWatchingLowMemory();
                if (_serviceRelay != null) KitveiHakodeshLib.Service.KitveiHakodeshServiceOwnership.WindowClosed();

            }
            base.Dispose(disposing);
        }
    }
}
