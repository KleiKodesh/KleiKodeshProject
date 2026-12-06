using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;
using KitveiHakodeshLib.Bridge;

namespace KitveiHakodeshLib
{
    // Splash screen show/hide logic for AppViewer.
    // Owns: _splash field, _InitSplash, _HideSplash, _SyncSplashBackColor, ApplySplashTheme,
    // and the snapshot splash (SaveSnapshotAsync / _TryInitSnapshotSplash).
    public partial class AppViewer
    {
        private SplashOverlay _splash;

        private static readonly Color _darkBg  = Color.FromArgb(0x1a, 0x1a, 0x1a);
        private static readonly Color _lightBg = SystemColors.Control;

        private readonly bool _snapshotSplash;

        // The page as it looked when the window last closed, shown in place of the logo
        // splash. In the app root's page-snapshots\ folder (the app never writes outside its
        // folder), not the exe's KitveiHakodesh\ folder: the dev build mirrors the Vue dist over
        // that folder and deletes anything extra. The hosted test rig's profile folder still wins.
        /// <summary>
        /// Where docked windows' pictures wait while minimized (the group's taskbar preview):
        /// the app root's window-pictures\ folder - beside the app, never elsewhere.
        /// </summary>
        public static string WindowPicturesFolder => KitveiHakodesh.Core.Common.AppRootFolder.Subfolder("window-pictures");

        private string SnapshotPath => Path.Combine(
            HostTestMode.ProfileDir ?? KitveiHakodesh.Core.Common.AppRootFolder.Subfolder(
                KitveiHakodesh.Core.Common.AppRootFolder.PageSnapshots),
            _webCacheFolder + "-snapshot.png");

        private void _InitSplash()
        {
            if (_snapshotSplash && _TryInitSnapshotSplash()) return;

            Image logo = null;
            using (var stream = Assembly.GetExecutingAssembly()
                .GetManifestResourceStream("KitveiHakodesh.png"))
            {
                if (stream != null)
                    logo = Image.FromStream(stream);
            }

            _splash = new SplashOverlay(logo, GetInstalledVersionText()) { Dock = DockStyle.Fill };
            Controls.Add(_splash);
            _SyncSplashBackColor();
            _splash.BringToFront();
        }

        /// <summary>
        /// The startup picture (logo and version) for a window shown before the page is up;
        /// the host removes it once the window's page draws. <paramref name="stripRowPx"/> keeps the
        /// window's tab-strip row (painted <paramref name="stripColor"/>), the picture centered below it.
        /// </summary>
        public static Control CreateStartupSplash(bool dark, int stripRowPx = 0, Color stripColor = default)
        {
            Image logo = null;
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("KitveiHakodesh.png"))
                if (stream != null) logo = Image.FromStream(stream);
            var splash = new SplashOverlay(logo, GetInstalledVersionText()) { Dock = DockStyle.Fill, BackColor = SplashBackground(dark) };
            if (stripRowPx > 0) splash.SetTopInset(stripRowPx, stripColor);
            return splash;
        }

        /// <summary>The page's saved background, so the overlay matches the page behind it; the plain theme color before the first save.</summary>
        /// <summary>Sets (or updates, after a DPI change) the tab-strip row a startup picture keeps.</summary>
        public static void SetSplashStripRow(Control splash, int stripRowPx, Color stripColor)
        {
            if (splash is SplashOverlay overlay && !overlay.IsDisposed) overlay.SetTopInset(stripRowPx, stripColor);
        }

        private static Color SplashBackground(bool isDark)
        {
            string hex = KitveiHakodesh.Core.Settings.AppSettingsRegistry.GetBackgroundColor();
            if (!string.IsNullOrWhiteSpace(hex))
            {
                try { return ColorTranslator.FromHtml(hex); }
                catch (Exception) { /* a malformed saved value: fall back to the plain color */ }
            }
            return isDark ? _darkBg : _lightBg;
        }

        private bool _TryInitSnapshotSplash()
        {
            Image snapshot;
            try
            {
                if (!File.Exists(SnapshotPath)) return false;
                // From bytes, not the path: Image.FromFile keeps the file locked, and the
                // next close overwrites it.
                snapshot = Image.FromStream(new MemoryStream(File.ReadAllBytes(SnapshotPath)));
            }
            catch { return false; }

            _splash = new SplashOverlay(snapshot, isSnapshot: true) { Dock = DockStyle.Fill };
            Controls.Add(_splash);
            _SyncSplashBackColor();
            _splash.BringToFront();
            return true;
        }

        /// <summary>
        /// A picture of what this page shows now, as it is drawn (the tab being dragged out
        /// of the window). Null when the page is not up or the capture took too long.
        /// </summary>
        public async Task<Image> CapturePagePictureAsync()
        {
            if (_webView.CoreWebView2 == null || _webView.Width <= 0) return null;
            try
            {
                var stream = new MemoryStream();
                Task capture = _webView.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
                if (await Task.WhenAny(capture, Task.Delay(1500)) != capture) return null;
                await capture;
                stream.Position = 0;
                // The stream stays open: GDI+ reads from it for as long as the image lives.
                return Image.FromStream(stream);
            }
            catch (Exception) { return null; }
        }

        /// <summary>
        /// A picture of the browser view inside <paramref name="host"/> (an extra app window's
        /// page), as it is drawn; null when there is none or the capture took too long.
        /// </summary>
        public static async Task<Image> CaptureViewPictureAsync(Control host)
        {
            WebView2 view = null;
            foreach (Control child in host.Controls) if (child is WebView2 w) { view = w; break; }
            if (view?.CoreWebView2 == null || view.Width <= 0) return null;
            try
            {
                var stream = new MemoryStream();
                Task capture = view.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
                if (await Task.WhenAny(capture, Task.Delay(1500)) != capture) return null;
                await capture;
                stream.Position = 0;
                // The stream stays open: GDI+ reads from it for as long as the image lives.
                return Image.FromStream(stream);
            }
            catch (Exception) { return null; }
        }

        /// <summary>
        /// Captures the current page for the next startup's snapshot splash. Written to a
        /// temp file first so a failed capture never leaves a truncated PNG behind.
        /// </summary>
        internal async Task SaveSnapshotAsync()
        {
            if (!_snapshotSplash || _webView.CoreWebView2 == null || _webView.Width <= 0) return;
            string temp = SnapshotPath + ".tmp";
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(SnapshotPath));
                using (var stream = File.Create(temp))
                {
                    // Bounded: this runs inside the held close (CloseAfterPersistenceFlush), and a
                    // hung renderer must not keep the window open. A late capture is just dropped.
                    Task capture = _webView.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
                    if (await Task.WhenAny(capture, Task.Delay(1500)) != capture) throw new TimeoutException();
                    await capture;
                }
                if (File.Exists(SnapshotPath)) File.Delete(SnapshotPath);
                File.Move(temp, SnapshotPath);
            }
            catch (Exception)
            {
                try { File.Delete(temp); } catch (Exception swallowed) { HostErrorLog.Report("AppViewerSplash.SaveSnapshotAsync", swallowed); }
            }
        }

        /// <summary>
        /// Installed version from the registry (written by the installer's
        /// SaveVersion) for the splash's bottom version line. Null on dev/portable
        /// runs — the splash then simply shows no version.
        /// </summary>
        private static string GetInstalledVersionText()
        {
            try
            {
                using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"SOFTWARE\KleiKodesh"))
                    return key?.GetValue("Version")?.ToString();
            }
            catch { return null; }
        }

        /// <summary>
        /// Sets the splash background to match the current theme.
        /// Light: standard window background. Dark: near-black matching the Vue dark UI.
        /// </summary>
        internal void ApplySplashTheme(bool isDark)
        {
            // Set the color directly on the splash rather than going through BackColor,
            // which would fire BackColorChanged and potentially re-trigger handle logic.
            if (_splash != null)
                _splash.BackColor = SplashBackground(isDark);
        }

        private void _SyncSplashBackColor()
        {
            if (_splash == null) return;
            _splash.BackColor = BackColor;
        }

        /// <summary>
        /// The page has restored its view and drawn it (its 'contentReady'): every window it opened at
        /// startup is up by now, and drawn. Windows shown early with the startup picture can show it.
        /// </summary>
        public event EventHandler ContentReady;

        /// <summary>True once <see cref="ContentReady"/> was raised.</summary>
        public bool IsContentReady { get; private set; }

        private void OnContentReady()
        {
            if (IsContentReady) return;
            IsContentReady = true;
            ContentReady?.Invoke(this, EventArgs.Empty);
        }

        /// <summary>
        /// A window shown before the page was up, with <paramref name="splash"/> over it: the splash goes
        /// once both the page has drawn (<see cref="ContentReady"/>) and <paramref name="view"/> has loaded.
        /// </summary>
        public void RemoveSplashWhenDrawn(Control splash, WebView2 view)
        {
            if (splash == null) return;
            splash.BringToFront();
            bool loaded = false;
            Action tryRemove = () =>
            {
                if (!loaded || !IsContentReady || splash.IsDisposed) return;
                splash.Parent?.Controls.Remove(splash);
                splash.Dispose();
            };
            EventHandler onReady = null;
            onReady = (s, e) => { ContentReady -= onReady; if (!splash.IsDisposed) splash.BeginInvoke(tryRemove); };
            if (!IsContentReady) ContentReady += onReady;
            view.CoreWebView2InitializationCompleted += (s, e) =>
            {
                if (view.CoreWebView2 == null) { loaded = true; tryRemove(); return; }
                view.CoreWebView2.NavigationCompleted += (s2, e2) => { loaded = true; tryRemove(); };
            };
            splash.Disposed += (s, e) => ContentReady -= onReady;
        }

        internal void _HideSplash()
        {
            if (_splash == null) return;
            if (InvokeRequired) { Invoke(new Action(_HideSplash)); return; }
            _splash.FadeOut();
            _splash = null;
        }
    }
}
