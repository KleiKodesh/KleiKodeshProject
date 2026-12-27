using KitveiHakodeshLib.AppWindow;
using KitveiHakodeshLib;
using System.Windows.Forms;

namespace KitveiHakodeshDesktopApp
{
    /// <summary>
    /// An extra app window drawn by another window's page (the VS Code model: one page, one
    /// renderer, many windows). Its tab strip shows that page's tabs for this window; the
    /// page itself (a popup of the main page) fills <see cref="Content"/>.
    /// </summary>
    internal sealed class PageWindowForm : FluentChromeTabsForm
    {
        /// <summary>The control the window's page fills (AppViewer adds the popup's WebView2 here).</summary>
        internal Panel Content { get; }

        /// <summary>The window whose page draws this one.</summary>
        internal MainForm PageOwner { get; }

        /// <summary>Its strip glue; null while it is the startup window, not yet the page's.</summary>
        internal ChromeTabsMirror TabsMirror { get; private set; }

        /// <summary>The page's key for this window (its tabs carry it); null while it is the startup window.</summary>
        internal string WindowKey { get; private set; }

        // The startup picture, until the window's page draws.
        private Control _splash;

        /// <summary>The startup picture while it is up; null once the page has drawn.</summary>
        internal Control StartupPicture => _splash == null || _splash.IsDisposed ? null : _splash;

        /// <summary>True while the startup picture still covers the page.</summary>
        internal bool ShowsStartupPicture => StartupPicture != null;

        /// <summary>
        /// Set when the page itself closes the window (its last tab left, or the reader's
        /// close went through the page), or when the owner window goes: the close goes ahead.
        /// </summary>
        internal bool ClosingByPage { get; set; }

        // The reader's close goes through the page: it closes the window's tabs (asking about
        // unsaved work first) and then the window. Its tabs are gone for good.
        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            bool last = !PageOwner.IsDisposed && Program.IsLastOpenWindow(this);
            PdfOpenLog.Log("close", "page window " + (WindowKey ?? "(startup)") + " FormClosing: reason " + e.CloseReason +
                ", ClosingByPage " + ClosingByPage + ", last open window " + last + ", cancel so far " + e.Cancel);
            if (!ClosingByPage && e.CloseReason == CloseReason.UserClosing && !PageOwner.IsDisposed
                && (WindowKey != null || Program.IsLastOpenWindow(this)))
            {
                e.Cancel = true;
                // The last window of the app: closing it is quitting, and quitting keeps the
                // tabs for the next start - the page's window closes, and this one with it.
                PdfOpenLog.Log("close", "page window " + WindowKey + ": close cancelled, " + (last ? "the host form is asked to close" : "the page is asked to close the window"));
                SaveLookThenClose();
                return;
            }
            base.OnFormClosing(e);
            if (!e.Cancel) DropStartupPicture("close");
            PdfOpenLog.Log("close", "page window " + (WindowKey ?? "(startup)") + " FormClosing goes on: cancel " + e.Cancel);
        }

        // The reader's close of the last window (quitting) is the one moment it is still on screen and
        // drawn before it hides: its picture for the next start is taken now, for at most
        // Program.SnapshotCaptureTimeoutMs, then the close goes on as before.
        private bool _savingLook;

        private async void SaveLookThenClose()
        {
            if (_savingLook) return;
            // Only quitting needs the picture: a window closed while others stay does not come back at
            // the next start, so it hides at once as before.
            if (!Program.IsLastOpenWindow(this)) { CloseWhenAnotherWindowStays(); return; }
            _savingLook = true;
            try { await Program.SaveStartupSnapshotAsync(this); }
            catch (System.Exception ex) { PdfOpenLog.Log("close", "page window " + WindowKey + ": snapshot failed: " + ex.Message); }
            finally { _savingLook = false; }
            if (IsDisposed || PageOwner.IsDisposed) return;
            if (!Program.IsLastOpenWindow(this)) { CloseWhenAnotherWindowStays(); return; }
            // The host takes the page's view with it a moment before this window goes: in that moment
            // whatever is behind the view shows, so a startup picture left there (and its animation) goes first.
            // The window itself stays up: the host's close can still be cancelled (an unsaved PDF).
            DropStartupPicture("quit");
            PageOwner.Close();
        }

        // A startup picture still up when the window closes: the page never drew this window (or the
        // removal was missed). Logged, so a leak shows, and gone before the page's view goes.
        private void DropStartupPicture(string when)
        {
            Control splash = StartupPicture;
            if (splash == null) return;
            PdfOpenLog.Log("startup", "page window " + (WindowKey ?? "(startup)") + ": startup picture still up at " + when + ", removed now");
            splash.Parent?.Controls.Remove(splash);
            splash.Dispose();
            _splash = null;
        }

        // Closed in the same moment as the others (all windows at once, or the app killed): the
        // page must not close this window's tabs, or the saved session is emptied. The window goes
        // from the screen at once; only when another one is still open after the grace period is
        // this a window closed for good (the page closes its tabs). Otherwise the app quits.
        private bool _closeRequested;

        private async void CloseWhenAnotherWindowStays()
        {
            if (_closeRequested) return;
            _closeRequested = true;
            try
            {
                Hide();
                Program.PageWindowsClosing.Add(this);
                await System.Threading.Tasks.Task.Delay(1000);
                if (IsDisposed || PageOwner.IsDisposed) return;
                if (Program.AnotherPageWindowStays(this))
                {
                    ClosingByPage = true;
                    PageOwner.Viewer.CloseAppWindow(WindowKey);
                }
                else PageOwner.Close();
            }
            catch (System.Exception ex)
            {
                PdfOpenLog.Log("close", "page window " + WindowKey + ": delayed close failed: " + ex);
            }
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            Program.PageWindowsClosing.Remove(this);
            // Who closed it: the call stack of the Close() that got here (a message-loop frame only, for a user's X).
            PdfOpenLog.Log("close", "page window " + (WindowKey ?? "(startup)") + " CLOSED: reason " + e.CloseReason +
                ", ClosingByPage " + ClosingByPage + System.Environment.NewLine + new System.Diagnostics.StackTrace(true));
            base.OnFormClosed(e);
        }


        /// <summary>
        /// A window of <paramref name="pageOwner"/>'s page. Without a key it is the startup
        /// window: shown at once with the startup picture, before the page is up; the page's
        /// first window takes it over (<see cref="BecomeWindow"/>).
        /// </summary>
        internal PageWindowForm(MainForm pageOwner, string windowKey)
        {
            PageOwner = pageOwner;
            Text = pageOwner.Text;
            Icon = pageOwner.Icon;
            RightToLeftLayout = true;
            RightToLeft = RightToLeft.Yes;
            // The startup window shows before its strip glue exists: the saved look now, not the default.
            ChromeTabsMirror.ApplySavedLookTo(this);

            Content = new Panel { Dock = DockStyle.Fill };
            Controls.Add(Content);
            // The page's view arrives after the window is shown and active: give it focus, so
            // the page's focused element (the home page search box) takes the keyboard.
            Content.ControlAdded += (s, e) =>
            {
                if (e.Control is Microsoft.Web.WebView2.WinForms.WebView2 view && ActiveForm == this) view.Focus();
            };
            if (windowKey != null) BecomeWindow(windowKey);
            else
            {
                // The tab strip's row stays the strip's, as the page draws it once it is up.
                _splash = AppViewer.CreateStartupSplash(KitveiHakodesh.Core.Settings.AppSettingsRegistry.GetDarkMode(),
                    PageStripHeightPx, StripBackColor);
                Content.Controls.Add(_splash);
                // The real DPI is known only once the window exists (and changes across screens).
                HandleCreated += (s, e) => AppViewer.SetSplashStripRow(_splash, PageStripHeightPx, StripBackColor);
                DpiChanged += (s, e) => AppViewer.SetSplashStripRow(_splash, PageStripHeightPx, StripBackColor);
            }
            // The page's view arrives: the startup picture goes once the page has drawn it.
            Content.ControlAdded += (s, e) =>
            {
                if (_splash == null || _splash.IsDisposed || !(e.Control is Microsoft.Web.WebView2.WinForms.WebView2 view)) return;
                PageOwner.Viewer.RemoveSplashWhenDrawn(_splash, view);
            };
        }

        /// <summary>The page's window <paramref name="windowKey"/> takes this one over.</summary>
        internal void BecomeWindow(string windowKey)
        {
            WindowKey = windowKey;
            TabsMirror = new ChromeTabsMirror(this, PageOwner.Viewer, windowKey);
            // The mirror gave the window the page's zoom: the startup picture's strip row follows it.
            AppViewer.SetSplashStripRow(_splash, PageStripHeightPx, StripBackColor);
        }

    }
}
