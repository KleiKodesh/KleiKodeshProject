using KitveiHakodesh.Core.LocalFiles;
using System.Threading.Tasks;
using KitveiHakodeshLib.Bridge;
using KitveiHakodesh.Core.Settings;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace KitveiHakodeshLib
{
    /// <summary>
    /// window.open popups (e.g. Hameshiv): WebView2's default popup ignores the requested
    /// size, so we host it in our own small Form sized from the features string and owned
    /// by the app's top-level window — it stays above it, minimizes and closes with it.
    /// </summary>
    /// <summary>
    /// The page opened an extra app window of itself (the VS Code model: one page draws many
    /// windows). The host supplies the window and the control its page fills.
    /// </summary>
    public sealed class AppWindowRequestedEventArgs : EventArgs
    {
        public AppWindowRequestedEventArgs(string windowKey) { WindowKey = windowKey; }

        /// <summary>The page's key for the window (the tabs it shows carry it).</summary>
        public string WindowKey { get; }

        /// <summary>Set by the host: the window. Left null, the page gets a plain pop-out.</summary>
        public Form Window { get; set; }

        /// <summary>Set by the host: the control the window's page fills.</summary>
        public Control ContentHost { get; set; }

        /// <summary>Set by the host: runs just before the page closes the window itself.</summary>
        public Action ClosingByPage { get; set; }

        /// <summary>
        /// Set by the host when <see cref="Window"/> is already on screen (the window shown at
        /// startup, before the page could open it): it keeps its place and size.
        /// </summary>
        public bool KeepsPlace { get; set; }
    }

    /// <summary>A tool window (widget or commentary pop-out) of the page opened.</summary>
    public sealed class ToolWindowOpenedEventArgs : EventArgs
    {
        public ToolWindowOpenedEventArgs(Form window) { Window = window; }

        public Form Window { get; }
    }

    public partial class AppViewer
    {
        /// <summary>
        /// Raised when the page opens an extra app window of itself (window name
        /// "appwindow-&lt;key&gt;", AppWindow.vue). A host with tab strips makes it a full app
        /// window; without a handler it opens as a plain pop-out.
        /// </summary>
        public event EventHandler<AppWindowRequestedEventArgs> AppWindowRequested;

        /// <summary>
        /// Set by the host: a window it already shows for a popup of this name (shown at startup
        /// with the startup picture, before the page could open it), or null. The popup takes it
        /// over where it is; the picture goes once the page has drawn. Its splash is the window's
        /// control of type returned by <see cref="CreateStartupSplash"/>.
        /// </summary>
        public Func<string, Form> TakeWaitingPopupWindow { get; set; }

        private const string AppWindowPrefix = "appwindow-";

        // Views made ahead in a window the host shows at startup (PrewarmView), by the control they sit in.
        private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<Control, Task<WebView2>> PrewarmedViews
            = new System.Runtime.CompilerServices.ConditionalWeakTable<Control, Task<WebView2>>();

        /// <summary>
        /// A window the host shows at startup, before the page asks for it: its view is made now (in the
        /// shared browser environment, while the page loads), so the page's window.open does not wait for
        /// a new WebView2 to come up (~200 ms on the page's own thread). <paramref name="host"/> is the
        /// control the page's view goes in (the window's content panel, or the window). UI thread.
        /// Needs <see cref="StartSharedEnvironment"/> called first; without it, nothing is made ahead.
        /// </summary>
        public static void PrewarmView(Control host)
        {
            if (host == null || _sharedEnvTask == null || PrewarmedViews.TryGetValue(host, out _)) return;
            var view = new WebView2 { Dock = DockStyle.Fill };
            host.Controls.Add(view);
            PrewarmedViews.Add(host, CreatePrewarmed(view));
        }

        private static async Task<WebView2> CreatePrewarmed(WebView2 view)
        {
            try
            {
                await view.EnsureCoreWebView2Async(await _sharedEnvTask);
                return view;
            }
            catch (Exception ex)
            {
                PdfOpenLog.Log("popup", "prewarmed view failed, a new one is made on open: " + ex.Message);
                if (!view.IsDisposed) { view.Parent?.Controls.Remove(view); view.Dispose(); }
                return null;
            }
        }

        // The view made ahead in host (taken: used once), or null.
        private static async Task<WebView2> TakePrewarmedView(Control host)
        {
            if (!PrewarmedViews.TryGetValue(host, out Task<WebView2> task)) return null;
            PrewarmedViews.Remove(host);
            WebView2 view = await task;
            return view == null || view.IsDisposed || view.CoreWebView2 == null ? null : view;
        }

        /// <summary>
        /// A web link opened as a new window, the Word add-in's Websites pane way: a whitelisted site
        /// (websites.json sites / allowedDomains) opens as an app tab, any other web address in the system browser.
        /// False for a non-web address.
        /// </summary>
        private bool OpenWebLinkLikeWebsitesPane(string url, string sourceFrameName)
        {
            if (!Uri.TryCreate(url, UriKind.Absolute, out Uri target)
                || (target.Scheme != Uri.UriSchemeHttps && target.Scheme != Uri.UriSchemeHttp)
                || target.Host.StartsWith("kitvei", StringComparison.OrdinalIgnoreCase)
                || target.Host.Equals("kiwix-app", StringComparison.OrdinalIgnoreCase))
                return false;
            if (_webSites != null && _webSites.IsWebsiteAddress(target.AbsoluteUri))
                _bridge?.PushEvent(new { @event = "siteOpenInNewTab", url = target.AbsoluteUri, frame = sourceFrameName ?? "" });
            else
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo { FileName = target.AbsoluteUri, UseShellExecute = true });
            return true;
        }

        private async void OnNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            // A library-app link opened as a new window (target=_blank): open the book here.
            HostLink bookLink = HostLink.TryParse(e.Uri);
            if (bookLink != null)
            {
                e.Handled = true;
                OpenBookFromHost(bookLink);
                return;
            }
            // From a local HTML page, or any frame inside one (http://kitvei-pages-<n>, sandboxed with allow-popups):
            // never a window over the app. A web address opens like in the Websites pane (OpenWebLinkLikeWebsitesPane);
            // anything else (its own files, script popups, other app hosts) opens nowhere. Which sources count: IsFromLocalHtmlPage.
            if (IsFromLocalHtmlPage(e.OriginalSourceFrameInfo?.Source)
                || (sender != _webView?.CoreWebView2 && IsAppWindowDocument(e.OriginalSourceFrameInfo?.Source)))
            {
                e.Handled = true;
                bool web = OpenWebLinkLikeWebsitesPane(e.Uri, e.OriginalSourceFrameInfo?.Name);
                PdfOpenLog.Log("html", "page popup " + (web ? "-> app tab / system browser " : "dropped ") + e.Uri);
                return;
            }
            var features = e.WindowFeatures;
            // A plain new-window link inside a Torah website: a whitelisted address opens as an app
            // tab, anything else in the system browser - never a bare browser window over the app.
            if (!features.HasSize && _webSites != null && _webSites.IsWebsiteAddress(e.OriginalSourceFrameInfo?.Source))
            {
                e.Handled = true;
                OpenWebLinkLikeWebsitesPane(e.Uri, e.OriginalSourceFrameInfo?.Name);
                return;
            }
            // A plain new-window web link anywhere else in the app (a book's link): the same, never a bare browser window.
            if (!features.HasSize && OpenWebLinkLikeWebsitesPane(e.Uri, e.OriginalSourceFrameInfo?.Name))
            {
                e.Handled = true;
                return;
            }
            // Only sized popups are ours; other plain _blank links keep WebView2's default.
            if (!features.HasSize) return;

            var deferral = e.GetDeferral();
            Form form = null;
            try
            {
                // Where the window opens: the last bounds the user left, else the page's
                // requested size, centred on the app's screen. A page that keeps those bounds
                // itself (the app's detached windows - its saved settings, so a settings reset
                // clears them) names the window "name@x,y,w,h", or "name@" for none saved yet;
                // the host then reports the new bounds back (popupBounds) instead of storing
                // them. Any other named popup keeps its bounds in the registry.
                string name = e.Name ?? "";
                bool pageKeepsBounds = name.IndexOf('@') >= 0;
                var (x, y, width, height) = (-1, -1, (int)features.Width, (int)features.Height);
                if (pageKeepsBounds)
                {
                    string pageBounds = name.Substring(name.IndexOf('@') + 1);
                    name = name.Substring(0, name.IndexOf('@'));
                    var parts = pageBounds.Split(',');
                    if (parts.Length == 4 && int.TryParse(parts[0], out int sx) && int.TryParse(parts[1], out int sy)
                        && int.TryParse(parts[2], out int sw) && int.TryParse(parts[3], out int sh) && sw > 0 && sh > 0)
                        (x, y, width, height) = (sx, sy, sw, sh);
                }
                else if (name.Length > 0)
                    (x, y, width, height) = AppSettingsRegistry.GetPopupBounds(name, (int)features.Width, (int)features.Height);

                // An extra app window of this page: the host makes the window (with its strip).
                Control contentHost = null;
                bool isAppWindow = false;
                Action closingByPage = null;
                bool keepsPlace = false;
                if (name.StartsWith(AppWindowPrefix, StringComparison.Ordinal) && AppWindowRequested != null)
                {
                    var request = new AppWindowRequestedEventArgs(name.Substring(AppWindowPrefix.Length));
                    AppWindowRequested(this, request);
                    if (request.Window != null && request.ContentHost != null)
                    {
                        form = request.Window;
                        contentHost = request.ContentHost;
                        isAppWindow = true;
                        closingByPage = request.ClosingByPage;
                        keepsPlace = request.KeepsPlace;
                        form.StartPosition = FormStartPosition.Manual;
                        if (keepsPlace) { }
                        else if (pageKeepsBounds && x != -1) form.ClientSize = new Size(width, height);
                        else form.Size = OwnNormalBounds()?.Size ?? form.Size;
                    }
                }
                Control waitingSplash = null;
                if (form == null && TakeWaitingPopupWindow?.Invoke(name) is Form waiting && !waiting.IsDisposed)
                {
                    form = waiting;
                    keepsPlace = true;
                    foreach (Control c in form.Controls) if (c is SplashOverlay) waitingSplash = c;
                }
                bool hostTitleBar = false;   // the host's own title bar (Word): themed by the host, not here
                if (form == null && CreatePopupWindow?.Invoke() is Control hostContent && hostContent.FindForm() is Form hostWindow)
                {
                    form = hostWindow;
                    contentHost = hostContent;
                    hostTitleBar = true;
                    form.StartPosition = FormStartPosition.Manual;
                    form.ClientSize = new Size(width, height);
                }
                if (form == null)
                {
                    // The app's own title bar in its chrome colour (no dark-mode library).
                    var themed = new KitveiHakodeshLib.TitleBar.ThemedPopupWindow(rightToLeft: true)
                    {
                        ShowInTaskbar = false,
                        StartPosition = FormStartPosition.Manual,
                        ClientSize = new Size(width, height),
                        Icon = FindForm()?.Icon ?? AddinIcon(),
                    };
                    form = themed;
                    contentHost = themed.Content;
                }
                // The page's left/top are CSS pixels, not ours — only the saved spot counts.
                var saved = new Rectangle(new Point(x, y), form.Size);
                if (!keepsPlace)
                form.Location = x != -1 && y != -1 && IsOnScreen(saved)
                    ? saved.Location
                    : isAppWindow ? CascadeFrom(form.Size) : CenterOnScreen(form.Size);
                if (!isAppWindow && !hostTitleBar) ApplyPopupTheme(form);

                // A window shown at startup has its view made ahead (PrewarmView); else a new one.
                var popupView = await TakePrewarmedView(contentHost ?? form);
                // Closed by the reader while its view was still coming up: no window at all.
                if (form.IsDisposed) { e.Handled = true; return; }
                if (popupView == null)
                {
                    popupView = new WebView2 { Dock = DockStyle.Fill };
                    (contentHost ?? form).Controls.Add(popupView);
                }
                RemoveSplashWhenDrawn(waitingSplash, popupView);

                var owner = GetAncestor(Handle, GA_ROOT);
                Action show = () =>
                {
                    if (form.Visible) { } // already on screen (the host showed it at startup)
                    else if (isAppWindow) form.Show(); // a window of its own, like the main one
                    else if (SetPopupOwner != null)
                    {
                        SetPopupOwner(form.Handle); // VSTO: owned by the Word window
                        form.Show();
                    }
                    else if (HostWindowHidden)
                    {
                        // Its owner would be hidden: a window of its own, on the taskbar.
                        form.ShowInTaskbar = true;
                        form.Show();
                    }
                    else if (owner != IntPtr.Zero) form.Show(new OwnerWindow(owner));
                    else form.Show();
                };
                // Left snapped: snapped again. Not in Word, whose popups belong to the Word window, nor a
                // window the host is placing itself (a dropped tab's: still unseen).
                if (!keepsPlace && !hostTitleBar && SetPopupOwner == null && form.Opacity > 0 && name.Length > 0 && x != -1 && y != -1
                    && TryGetPopupSnap(name, out Rectangle snappedPlace, out Rectangle freePlace))
                    AppWindow.ScreenDocking.ShowSnapped(form, snappedPlace, freePlace, show);
                else show();

                if (popupView.CoreWebView2 == null)
                    await popupView.EnsureCoreWebView2Async(_webView.CoreWebView2.Environment);
                FollowPageZoom(popupView);
                if (isAppWindow) ConfigureAppWindowView(popupView.CoreWebView2, form);
                popupView.CoreWebView2.DocumentTitleChanged += (s, _) =>
                    form.Text = popupView.CoreWebView2.DocumentTitle;
                popupView.CoreWebView2.WindowCloseRequested += (s, _) =>
                {
                    PdfOpenLog.Log("close", "popup '" + name + "': the PAGE asked to close it (window.close), no guard on this path");
                    closingByPage?.Invoke();
                    form.Close();
                };
                popupView.CoreWebView2.LaunchingExternalUriScheme += OnLaunchingExternalUriScheme;
                form.FormClosing += (s, _) =>
                {
                    if (name.Length == 0) return;
                    bool normal = form.WindowState == FormWindowState.Normal;
                    Rectangle snapped = Rectangle.Empty, place = form.Bounds;
                    bool isSnapped = SetPopupOwner == null && !hostTitleBar && AppWindow.ScreenDocking.TryGetSnap(form, out snapped, out place);
                    AppSettingsRegistry.SetPopupSnap(name, isSnapped ? PlacesText(place, snapped) : "");
                    if (!isSnapped && !normal) return;
                    if (!isSnapped) place = form.Bounds;
                    // The free place, with the size inside its frame (a minimized window has none to measure).
                    Size size = normal ? place.Size - (form.Size - form.ClientSize) : place.Size;
                    if (pageKeepsBounds)
                        _bridge?.PushEvent(new { @event = "popupBounds", name, x = place.Left, y = place.Top, width = size.Width, height = size.Height });
                    // With the page's bounds too, where the host can read it before the page is up: the window
                    // it shows at startup goes there (TakeWaitingPopupWindow).
                    AppSettingsRegistry.SetPopupBounds(name, place.Left, place.Top, size.Width, size.Height);
                };
                form.FormClosed += (s, _) => popupView.Dispose();
                // A widget's or a commentary panel's window docks like the app's other windows
                // (the host's screen docking); let go on a tab strip it becomes a tab there.
                bool isWidget = name.StartsWith(WidgetWindowPrefix, StringComparison.Ordinal);
                bool isCommentary = name.StartsWith(CommentaryWindowPrefix, StringComparison.Ordinal);
                if (isWidget || isCommentary)
                {
                    Form toolWindow = form;
                    _toolWindowWidgets[toolWindow] = isWidget ? name.Substring(WidgetWindowPrefix.Length) : null;
                    toolWindow.FormClosed += (s, _) => _toolWindowWidgets.Remove(toolWindow);
                    ToolWindowOpened?.Invoke(this, new ToolWindowOpenedEventArgs(toolWindow));
                }

                e.NewWindow = popupView.CoreWebView2;
                e.Handled = true;
            }
            catch
            {
                // Fall back to WebView2's default popup — don't leave an empty window behind.
                form?.Dispose();
            }
            finally
            {
                deferral.Complete();
            }
        }

        /// <summary>The name HtmlViewPage.vue gives a local HTML page's frame (read once, as the frame is created).</summary>
        private const string LocalHtmlPageFrameName = "khs-page";

        /// <summary>
        /// A local HTML page's frame (named <see cref="LocalHtmlPageFrameName"/>) may show only its own origin: the
        /// first kitvei-pages-&lt;n&gt; address it loads fixes n. Any other navigation of the frame - the app
        /// (http://kitveihakodesh-app would run the real app inside the page frame), another folder's origin, any
        /// kitvei-* host - is cancelled; a web address opens in the system browser instead. Its nested frames are held
        /// by the page's CSP (frame-src 'self'). True when the frame is a page frame.
        /// </summary>
        private bool WatchLocalHtmlPageFrame(string name, CoreWebView2Frame frame)
        {
            if (!name.Equals(LocalHtmlPageFrameName, StringComparison.Ordinal)) return false;
            string ownHost = null;
            frame.NavigationStarting += (s, e) =>
            {
                Uri.TryCreate(e.Uri, UriKind.Absolute, out Uri uri);
                if (uri != null && uri.Scheme == "about" && uri.AbsolutePath.Equals("blank", StringComparison.OrdinalIgnoreCase)) return;
                bool page = uri != null && uri.Scheme == Uri.UriSchemeHttp && uri.IsDefaultPort
                    && LocalHtmlPages.SlotOf(uri.Host, LocalHtmlPages.PagesHostPrefix, HtmlPageHostCount) >= 0;
                if (page && ownHost == null) ownHost = uri.Host.ToLowerInvariant();
                if (page && uri.Host.Equals(ownHost, StringComparison.OrdinalIgnoreCase)) return;
                e.Cancel = true;
                bool web = uri != null && (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp)
                    && !uri.Host.StartsWith("kitvei", StringComparison.OrdinalIgnoreCase)
                    && !uri.Host.Equals("kiwix-app", StringComparison.OrdinalIgnoreCase);
                if (web)
                {
                    try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo { FileName = uri.AbsoluteUri, UseShellExecute = true }); }
                    catch (Exception ex) { Log("page frame: could not open " + uri + " externally: " + ex.Message); }
                }
                PdfOpenLog.Log("html", "page frame navigation " + (web ? "-> system browser " : "blocked ") + e.Uri + " (frame of " + (ownHost ?? "?") + ")");
            };
            return true;
        }

        /// <summary>
        /// The frame that opens a popup is a local HTML page or a frame inside one (see OnNewWindowRequested).
        /// - A kitvei-pages-&lt;n&gt; document: a page, or one of its nested frames (its CSP lets it frame only its own files).
        /// - about:srcdoc: only a page makes those (the app has none).
        /// - about:blank: a page's script-made child frame. (An app window's own document is no longer about:blank: the page
        ///   rewrites it as a standards-mode document, which gives it the page's address - see IsAppWindowDocument.)
        /// blob: and data: sources are NOT pages: a page's CSP (frame-src 'self') never lets it frame them, so they
        /// can only be the app's own frames (PDF viewer, downloads), which keep the usual handling.
        /// </summary>
        internal static bool IsFromLocalHtmlPage(string source)
        {
            if (string.IsNullOrEmpty(source)) return false;
            if (source.Equals("about:srcdoc", StringComparison.OrdinalIgnoreCase) || source.StartsWith("about:blank", StringComparison.OrdinalIgnoreCase)) return true;
            return Uri.TryCreate(source, UriKind.Absolute, out Uri uri)
                && LocalHtmlPages.SlotOf(uri.Host, LocalHtmlPages.PagesHostPrefix, HtmlPageHostCount) >= 0;
        }

        /// <summary>
        /// An app window's own document (asked only for a request from an app window's view, never the main view's): the page
        /// opens its windows as about:blank popups and rewrites each as a standards-mode document (openDetachedWindow.ts), which
        /// gives it the page's address, http://kitveihakodesh-app/. The app opens only web addresses from those (About page
        /// links), so they get the local-page handling, as when the window's address was about:blank.
        /// </summary>
        internal static bool IsAppWindowDocument(string source) =>
            Uri.TryCreate(source, UriKind.Absolute, out Uri uri)
            && uri.Host.Equals("kitveihakodesh-app", StringComparison.OrdinalIgnoreCase);

        /// <summary>
        /// An extra app window's view gets what the main view has for the frames inside it:
        /// the app's own folder, files opened in tabs, the Torah websites (frame headers,
        /// navigation, activity), the frame scripts, and no browser context menu.
        /// </summary>
        private void ConfigureAppWindowView(CoreWebView2 core, Form window)
        {
            core.Settings.AreDefaultContextMenusEnabled = false;
            // The page draws this window's title bar: CSS app-region: drag moves the window.
            core.Settings.IsNonClientRegionSupportEnabled = true;
            core.SetVirtualHostNameToFolderMapping("kitveihakodesh-app", AppDir, CoreWebView2HostResourceAccessKind.Allow);
            MapPagesOrigins(core);
            MapKiwixIfInstalled(core);
            _ = core.AddScriptToExecuteOnDocumentCreatedAsync(JsBridge.IframeScrollScript + "\n" + JsBridge.OtzariaAddinBridgeStubScript);
            _ = core.AddScriptToExecuteOnDocumentCreatedAsync(SiteFrameActivityScript);
            KitveiHakodeshLib.WebSites.WebSitesFrameHeaderStripper.Attach(core, AppDir);
            core.FrameCreated += OnAppChildFrameCreated;
            // New-window links inside a site there: a tab, or the system browser (as in the main view).
            core.NewWindowRequested += OnNewWindowRequested;
            _localFile?.AddCore(core);
            window.FormClosed += (s, e) => _localFile?.RemoveCore(core);
        }

        // The page names a widget's window "widget-<id>" (WidgetWindow.vue) and a commentary
        // panel's "commentary-<n>-<slot>" (BookViewPage.vue).
        private const string WidgetWindowPrefix = "widget-";
        private const string CommentaryWindowPrefix = "commentary-";

        /// <summary>
        /// Raised when a tool window (a widget's or a commentary panel's pop-out) opens: a host
        /// with screen docking lets it dock and tile like its other windows.
        /// </summary>
        public event EventHandler<ToolWindowOpenedEventArgs> ToolWindowOpened;

        // The widget each open widget window shows (null: a commentary pop-out).
        private readonly System.Collections.Generic.Dictionary<Form, string> _toolWindowWidgets = new System.Collections.Generic.Dictionary<Form, string>();

        /// <summary>
        /// A tool window of this viewer's page let go on a tab strip (or with no place left on its
        /// screen): a widget opens as a tab of <paramref name="target"/>'s page and its window closes;
        /// a commentary pop-out closes, which docks the panel back into its book - only into this
        /// viewer's own window, where its book is. False when the window stays.
        /// </summary>
        public bool MergeToolWindowIntoTabs(Form toolWindow, AppViewer target)
        {
            if (toolWindow == null || toolWindow.IsDisposed || target == null) return false;
            if (!_toolWindowWidgets.TryGetValue(toolWindow, out string widgetId)) return false;
            if (widgetId != null) target.OpenWidgetAsTab(widgetId);
            else if (target != this) return false;
            toolWindow.Close();
            return true;
        }

        /// <summary>Opens a widget (by its id) as a tab of this viewer's page: a widget window was dropped on its strip.</summary>
        public void OpenWidgetAsTab(string widgetId)
            => _bridge?.PushEvent(new { @event = "openWidgetAsTab", widgetId });

        // Reachable if a reasonable part of its title bar is on some screen.
        private static bool IsOnScreen(Rectangle bounds)
        {
            var titleBar = new Rectangle(bounds.X, bounds.Y, bounds.Width, 32);
            foreach (var screen in Screen.AllScreens)
                if (screen.WorkingArea.IntersectsWith(titleBar))
                    return true;
            return false;
        }

        // Open popups, so a live dark/light toggle (HandleSetTheme) repaints their title bars.
        private readonly System.Collections.Generic.List<Form> _popupForms = new System.Collections.Generic.List<Form>();

        private void ApplyPopupTheme(Form form)
        {
            SetPopupTheme(form, AppSettingsRegistry.GetDarkMode(), AppSettingsRegistry.GetChromeColor());
            _popupForms.Add(form);
            form.FormClosed += (_, __) => _popupForms.Remove(form);
        }

        private void ApplyThemeToPopups(bool isDark, string chromeColor)
        {
            foreach (var form in _popupForms) SetPopupTheme(form, isDark, chromeColor);
        }

        // Standalone hosts only: in Word the popup has the add-in's own title bar (CreatePopupWindow).
        private static void SetPopupTheme(Form form, bool isDark, string chromeColor)
        {
            try
            {
                if (form is KitveiHakodeshLib.TitleBar.ThemedPopupWindow themed) themed.ApplyTheme(isDark, chromeColor);
                else if (form.IsHandleCreated) SetFrameDarkMode(form, isDark);   // a plain window (calendar shortcut's startup window)
                else form.HandleCreated += (s, e) => SetFrameDarkMode(form, AppSettingsRegistry.GetDarkMode());
            }
            catch { /* best-effort */ }
        }

        // VSTO task pane has no host Form to borrow an icon from — the add-in's own icon file.
        private static Icon _addinIcon;

        private static Icon AddinIcon()
        {
            if (_addinIcon != null) return _addinIcon;
            var path = System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "KleiKodesh_Main.ico");
            return _addinIcon = System.IO.File.Exists(path) ? new Icon(path) : null;
        }

        private static string PlacesText(Rectangle free, Rectangle snapped) => string.Join(",",
            free.X, free.Y, free.Width, free.Height, snapped.X, snapped.Y, snapped.Width, snapped.Height);

        /// <summary>The popup was left snapped: where, and its free place apart from that (as Form.Bounds).</summary>
        public static bool TryGetPopupSnap(string name, out Rectangle snapped, out Rectangle free)
        {
            snapped = free = Rectangle.Empty;
            string[] parts = AppSettingsRegistry.GetPopupSnap(name).Split(',');
            var n = new int[8];
            if (parts.Length != 8) return false;
            for (int i = 0; i < 8; i++) if (!int.TryParse(parts[i], out n[i])) return false;
            free = new Rectangle(n[0], n[1], n[2], n[3]);
            snapped = new Rectangle(n[4], n[5], n[6], n[7]);
            return free.Width > 0 && free.Height > 0 && snapped.Width > 0 && snapped.Height > 0 && IsOnScreen(free);
        }

        // A new app window with nothing saved: a little down and across from this one.
        private Point CascadeFrom(Size size)
        {
            Rectangle? mine = OwnNormalBounds();
            if (mine == null) return CenterOnScreen(size);
            var area = Screen.FromRectangle(mine.Value).WorkingArea;
            var place = new Point(mine.Value.Left + 32, mine.Value.Top + 32);
            if (place.X + size.Width > area.Right || place.Y + size.Height > area.Bottom) return CenterOnScreen(size);
            return place;
        }

        // This viewer's window as it is when neither minimized nor maximized: a minimized
        // window sits off screen at a caption's size, which a new window must not copy.
        private Rectangle? OwnNormalBounds()
        {
            Form mine = FindForm();
            if (mine == null) return null;
            return mine.WindowState == FormWindowState.Normal ? mine.Bounds : mine.RestoreBounds;
        }

        private Point CenterOnScreen(Size size)
        {
            var area = Screen.FromControl(this).WorkingArea;
            return new Point(area.Left + (area.Width - size.Width) / 2,
                             area.Top + (area.Height - size.Height) / 2);
        }

        private sealed class OwnerWindow : IWin32Window
        {
            public OwnerWindow(IntPtr handle) { Handle = handle; }
            public IntPtr Handle { get; }
        }

        private const uint GA_ROOT = 2;

        [DllImport("user32.dll")]
        private static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    }
}
