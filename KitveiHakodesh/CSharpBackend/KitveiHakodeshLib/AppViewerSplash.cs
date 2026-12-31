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
    // Owns: _splash field, _InitSplash, _HideSplash, _SyncSplashBackColor, ApplySplashTheme.
    public partial class AppViewer
    {
        private SplashOverlay _splash;

        private static readonly Color _darkBg  = Color.FromArgb(0x1a, 0x1a, 0x1a);
        private static readonly Color _lightBg = SystemColors.Control;

        private void _InitSplash()
        {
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
            byte[] png = await CaptureViewPngAsync(host, 1500);
            return png == null ? null : Image.FromStream(new MemoryStream(png));   // the stream lives as long as the image (GDI+ reads from it)
        }

        /// <summary>
        /// The view inside <paramref name="host"/> as PNG bytes, with its pixel size; null when there is
        /// no view or the capture took longer than <paramref name="timeoutMs"/>.
        /// </summary>
        public static async Task<byte[]> CaptureViewPngAsync(Control host, int timeoutMs)
        {
            WebView2 view = null;
            foreach (Control child in host.Controls) if (child is WebView2 w) { view = w; break; }
            return await CaptureViewAsync(view, CoreWebView2CapturePreviewImageFormat.Png, timeoutMs);
        }

        /// <summary>What a view shows now, encoded; null when it is not up or the capture took longer than <paramref name="timeoutMs"/>.</summary>
        private static async Task<byte[]> CaptureViewAsync(WebView2 view, CoreWebView2CapturePreviewImageFormat format, int timeoutMs)
        {
            if (view?.CoreWebView2 == null || view.Width <= 0) return null;
            try
            {
                var stream = new MemoryStream();
                Task capture = view.CoreWebView2.CapturePreviewAsync(format, stream);
                if (await Task.WhenAny(capture, Task.Delay(timeoutMs)) != capture) return null;
                await capture;
                return stream.ToArray();
            }
            catch (Exception) { return null; }
        }

        /// <summary>A startup picture will get the app's last look (<see cref="SetSplashSnapshot"/>): its book waits for it.</summary>
        public static void ExpectSplashSnapshot(Control splash)
        {
            if (splash is SplashOverlay overlay && !overlay.IsDisposed) overlay.ExpectSnapshot();
        }

        /// <summary>
        /// The app's last look, already faded over the splash's BackColor, for a startup picture;
        /// null = none (the book shows). The splash owns the image.
        /// </summary>
        public static void SetSplashSnapshot(Control splash, Image faded)
        {
            if (splash is SplashOverlay overlay && !overlay.IsDisposed) overlay.SetSnapshot(faded);
            else faded?.Dispose();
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

        /// <summary>As <see cref="ContentReady"/>, for every load of the page: again after each reload.</summary>
        public event EventHandler PageDrawn;

        /// <summary>True once <see cref="ContentReady"/> was raised.</summary>
        public bool IsContentReady { get; private set; }

        // From the start of a navigation until the new page's 'appReady'.
        private bool _pageStarting;

        private void OnContentReady()
        {
            // Sent by the page that is going away (a workspace switched to right after the start): the new one
            // has drawn nothing yet, and the places kept for its windows (PageDrawn) are still needed.
            if (_pageStarting) return;
            PageDrawn?.Invoke(this, EventArgs.Empty);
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
                splash.Dispose();   // its animation thread ends with it (SplashOverlay.Dispose closes the stage)
                PdfOpenLog.Log("startup", "startup picture removed: the page drew its window");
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
