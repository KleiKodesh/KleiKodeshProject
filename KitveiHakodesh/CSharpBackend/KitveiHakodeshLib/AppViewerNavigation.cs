using KitveiHakodeshLib.Bridge;
using KitveiHakodesh.Core.Settings;
using Microsoft.Web.WebView2.Core;
using System;
using System.IO;
using System.Threading.Tasks;

namespace KitveiHakodeshLib
{
    // WebView2 navigation guard and reload logic for AppViewer.
    // Owns: _allowedNavigationPrefixes, OnNavigationStarting, OnNavigationCompleted, HandleReload.
    public partial class AppViewer
    {
        // Allowlist of URL origins the WebView2 may navigate to.
        // Any navigation to a URL that doesn't match one of these prefixes is cancelled.
        //
        // Allowed origins:
        //   http://kitveihakodesh-app/   — the main Vue app, the HebrewBooks PDF cache
        //                                       (/hebrewbooks-cache/), and converted Word files
        //                                       (/word-cache/) — all served from KitveiHakodesh\
        //   http://kitvei-localfile-          — hosts of LocalFileHandler: per-folder virtual hosts for
        //                                       local HTML and converted Word files, and the
        //                                       intercepted host kitvei-localfile-open that serves
        //                                       opened PDFs (HebrewBooks books too)
        //   https://download.hebrewbooks.org/ — the HebrewBooks download endpoint, for Save As ONLY:
        //                                       navigating here is what raises DownloadStarting, which
        //                                       is where the native Save dialog gets its file path.
        //                                       Opening a book to READ does not come through here — the
        //                                       service downloads it over HttpClient. The
        //                                       endpoint wants a UA header, not a real browser; it was
        //                                       navigation, not the server, that forced the old design.
        private static readonly string[] _allowedNavigationPrefixes = new[]
        {
            "http://kitveihakodesh-app/",
            "http://kitvei-localfile-",
            "https://download.hebrewbooks.org/",
        };

        private void OnNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            PageNavigationCompleted?.Invoke(this, EventArgs.Empty);
            // A Save As whose navigation failed before any download started gets no other answer.
            if (!e.IsSuccess) _hb?.NotifySaveAsNavigationFailed(e.WebErrorStatus.ToString());

            // A failed navigation off the app shell leaves this WebView2 — the one rendering the
            // whole app — sitting on the WebView error page: no tabs, no close button, no way to
            // open a window, wedged until the process is killed. Book downloads no longer
            // navigate at all, so the only thing that can still take us off the shell is a Save
            // As; this stays as the backstop that puts the app back either way.
            if (!e.IsSuccess && !IsAppShellUrl(_webView.Source))
            {
                Log("Navigation failed (" + e.WebErrorStatus + ") off the app shell — restoring " + AppShellUrl);
                _webView.CoreWebView2.Navigate(AppShellUrl);
                return;
            }

            // First successful load only: the splash and the input plumbing are one-time setup.
            if (!_firstNavigationSettled)
            {
                _firstNavigationSettled = true;
                PdfOpenLog.Startup("page loaded");
                // Hide the splash regardless of success — a failed navigation still shows the
                // WebView error page, which is more useful than an infinite splash screen.
                _HideSplash();
                // Put OS focus on the web content on first load so trackpad/keyboard gestures
                // (e.g. swipe-to-switch-tab) work immediately without the user clicking the page.
                FocusLoadedContent();
                if (Visible) _focusedOnFirstShow = true; // shown already: no second focus on a later show
                // Guarantee horizontal trackpad swipes reach the page even when WinForms (not the
                // web content) holds focus — Windows routes WM_MOUSEHWHEEL to the focused window.
                InstallHorizontalWheelFilter();
            }
        }

        /// <summary>The page itself (the app shell) starts a navigation: a reload, or its first load.</summary>
        public event EventHandler PageNavigationStarting;

        /// <summary>A navigation of the WebView2 finished (successfully or not).</summary>
        public event EventHandler PageNavigationCompleted;

        /// <summary>
        /// True while a page host's page reloads with windows open: on its way out the page closes its windows
        /// (pagehide) and opens them again after the load, so their closing must not close the host
        /// (and with it the app) - see Program.Docking.
        /// </summary>
        public bool PageReloading { get; set; }

        /// <summary>The Vue app's own URL — the one navigation must always be able to fall back to.</summary>
        internal const string AppShellUrl = "http://kitveihakodesh-app/index.html";

        /// <summary>
        /// True while the WebView2 is showing the Vue app rather than an outside page (the
        /// HebrewBooks download endpoint). A download navigation replaces the app in this same
        /// WebView2, so "are we still on the app?" is what decides whether a failure is fatal.
        /// </summary>
        private static bool IsAppShellUrl(Uri source) =>
            source != null &&
            source.ToString().StartsWith("http://kitveihakodesh-app/", StringComparison.OrdinalIgnoreCase);

        // Set once the first navigation settles, so the one-time splash/focus/input setup in
        // OnNavigationCompleted does not re-run on later navigations. The handler itself must
        // stay subscribed for the lifetime of the WebView2 — unsubscribing after the first
        // navigation is what left later failures unhandled.
        private bool _firstNavigationSettled;

        private static void Log(string msg) => System.Diagnostics.Debug.WriteLine("[AppViewer] " + msg);

        private void OnNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            string url = e.Uri ?? "";

            if (url.IndexOf("hebrewbooks.org/message.aspx", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                e.Cancel = true;
                _hb?.NotifyBookNotFound();
                return;
            }

            foreach (string prefix in _allowedNavigationPrefixes)
            {
                if (url.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                {
                    if (url.StartsWith("http://kitveihakodesh-app/", StringComparison.OrdinalIgnoreCase))
                    {
                        // A reload of the page: it loses its tabs' registrations and makes them again as it restores
                        // them (openLocalFile), so the old ones go now - else every reload left HTML folders open
                        // for good (their origins could never be freed). Not on the first load: a file the app was
                        // started with is registered just before it (StartupOpenEvent).
                        if (_firstNavigationSettled) _localFile?.ForgetServedFolders();
                        _pageStarting = true;
                        PageNavigationStarting?.Invoke(this, EventArgs.Empty);
                    }
                    return;
                }
            }
            e.Cancel = true;
            System.Diagnostics.Debug.WriteLine("[AppViewer] Blocked navigation to: " + url);
        }

        /// <summary>
        /// Clears the WebView2 profile's browsing data (cache, storage) for the live webview.
        ///
        /// This replaces the webcache folder that the app-reset cache wipe (now
        /// FtsIndexState.DeletePdfCachesInBackground) used to try to Directory.Delete.
        /// That could never work — the folder is this webview's own mounted user-data
        /// directory — so the profile API is the only route that actually clears it.
        /// Best-effort: a failure here must not block the reload that follows, because a reset
        /// that leaves a stale HTTP cache behind is still far better than one that never
        /// finishes and strands the user on a dead page.
        /// </summary>
        private async Task ClearWebViewBrowsingDataAsync()
        {
            try
            {
                var profile = _webView?.CoreWebView2?.Profile;
                if (profile != null)
                    await profile.ClearBrowsingDataAsync();
            }
            catch (Exception ex)
            {
                Console.WriteLine("[AppViewer] ClearBrowsingData failed: " + ex.Message);
            }
        }

        /// <param name="clearBrowsingData">
        /// True only for the app reset. The reload action is NOT reset-only — seforimDb.onDbReady
        /// sends the same action after a DB-path change and at the end of the setup wizard — and
        /// clearing unconditionally there would wipe open tabs, last-read positions, recents and
        /// HebrewBooks history that the user never asked to lose. The reset path is the one case
        /// where the frontend has already wiped that storage itself, so clearing is a no-op for
        /// data it cares about and only finishes the job on the HTTP cache.
        /// </param>
        private async Task HandleReload(bool clearBrowsingData = false)
        {
            // The webcache can only be cleared through the profile API while the webview is
            // live, and it must happen before the navigate below or the fresh page immediately
            // repopulates it.
            if (clearBrowsingData)
                await ClearWebViewBrowsingDataAsync();

            // Re-register the host-facts script with the current values (the persisted dark
            // mode may have changed) before navigating.
            await RegisterHostFactsAsync();

            _webView.CoreWebView2.Navigate(AppShellUrl);
        }

        /// <summary>
        /// Puts the bridge script with the current host facts in place of the registered one. The new
        /// one first: a page load in between must never find none.
        /// </summary>
        private async Task RegisterHostFactsAsync()
        {
            string old = _dbInjectionScriptId;
            _dbInjectionScriptId = await _webView.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                JsBridge.ForAppFramesOnly(JsBridge.Script + "\n" + HostFactsScript()));
            if (old != null)
                _webView.CoreWebView2.RemoveScriptToExecuteOnDocumentCreated(old);
        }
    }
}
