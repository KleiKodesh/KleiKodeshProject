using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using KitveiHakodesh.Core.Settings;
using KitveiHakodeshLib;

namespace KitveiHakodeshDesktopApp
{
    // The app as it last looked: when the reader closes an app window, a picture of its page is kept
    // beside the app (KitveiHakodesh\snapshots\<key>@<dpi>-<d|l>.png); the next cold start shows it faded in that
    // window's startup picture, so the app looks loaded and only finishing up. A picture taken at
    // another DPI or theme, or of another window size, is not shown (the book shows, as before).
    internal static partial class Program
    {
        // How much of the picture shows through the background: enough to read as the app, faded enough to read as "not ready yet".
        private const float SnapshotOpacity = 0.55f;
        // At close the window waits for its picture before it hides: never longer than this (skipped then).
        // Must stay well under PageWindowForm's close-all grace period (1000 ms), or windows closed in the
        // same moment would see this one still open and close their tabs for good.
        private const int SnapshotCaptureTimeoutMs = 300;

        // Beside the app, as the host's other files (AppViewer.AppDir, the word cache): the host does not reference Core's AppFileLocator.
        private static string SnapshotDir => Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "KitveiHakodesh", "snapshots");

        private static string SnapshotKey(string windowKey)
        {
            char[] bad = Path.GetInvalidFileNameChars();
            return new string(windowKey.Select(c => bad.Contains(c) || c == '@' ? '_' : c).ToArray());
        }

        /// <summary>
        /// Keeps a picture of <paramref name="window"/>'s page for its next startup picture. Called while the
        /// window is still on screen, as the reader closes it (PageWindowForm.OnFormClosing); the file is written
        /// off the UI thread.
        /// </summary>
        internal static async Task SaveStartupSnapshotAsync(PageWindowForm window)
        {
            if (window.WindowKey == null || window.ShowsStartupPicture || !window.Visible
                || window.WindowState == System.Windows.Forms.FormWindowState.Minimized) return;
            byte[] png = await AppViewer.CaptureViewPngAsync(window.Content, SnapshotCaptureTimeoutMs);
            if (png == null) return;
            string key = SnapshotKey(window.WindowKey);
            string name = string.Format(CultureInfo.InvariantCulture, "{0}@{1}-{2}.png", key, window.DeviceDpi, AppSettingsRegistry.GetDarkMode() ? "d" : "l");
            // Awaited: this is the quit path, and the process may end right after the close goes on
            // (thread-pool threads are background threads), which would cut the write off.
            await Task.Run(() =>
            {
                try
                {
                    string dir = SnapshotDir;
                    Directory.CreateDirectory(dir);
                    string file = Path.Combine(dir, name), temp = file + ".tmp";
                    File.WriteAllBytes(temp, png);
                    // Only the window captured now keeps a picture: the others (closed in the same moment,
                    // from the taskbar) were not captured, and an older picture of theirs would show a past
                    // session. They show the book.
                    foreach (string old in Directory.GetFiles(dir))
                        if (!string.Equals(old, file, StringComparison.OrdinalIgnoreCase) && !string.Equals(old, temp, StringComparison.OrdinalIgnoreCase)) File.Delete(old);
                    if (File.Exists(file)) File.Replace(temp, file, null);
                    else File.Move(temp, file);
                }
                catch (Exception) { /* app folder read-only or busy: the next start shows the book */ }
            });
        }

        /// <summary>Pictures of windows that will not come back at the next start go (RememberStartupWindows).</summary>
        private static void DeleteForgottenSnapshots(IEnumerable<string> windowKeys)
        {
            var keep = new HashSet<string>(windowKeys.Select(SnapshotKey), StringComparer.OrdinalIgnoreCase);
            Task.Run(() =>
            {
                try
                {
                    string dir = SnapshotDir;
                    if (!Directory.Exists(dir)) return;
                    foreach (string file in Directory.GetFiles(dir))
                    {
                        string fileName = Path.GetFileName(file);
                        int at = fileName.LastIndexOf('@');
                        if (at <= 0 || !keep.Contains(fileName.Substring(0, at))) File.Delete(file);
                    }
                }
                catch (Exception) { /* a file in use: it goes next time */ }
            });
        }

        /// <summary>
        /// The startup picture of <paramref name="window"/> (the waiting window for app window
        /// <paramref name="windowKey"/>) shows that window's last look, when one fits. Read and faded off
        /// the UI thread; the book waits for the answer so it never flashes over the picture.
        /// </summary>
        private static async void ShowStartupSnapshot(PageWindowForm window, string windowKey)
        {
            System.Windows.Forms.Control splash = window.StartupPicture;
            if (splash == null) return;
            string key = SnapshotKey(windowKey);
            bool dark = AppSettingsRegistry.GetDarkMode();
            string file;
            try
            {
                string dir = SnapshotDir;
                file = Directory.Exists(dir) ? Directory.GetFiles(dir, key + "@*-" + (dark ? "d" : "l") + ".png").FirstOrDefault() : null;
            }
            catch (Exception) { file = null; }
            if (file == null) return;   // nothing kept: the book shows at once

            AppViewer.ExpectSplashSnapshot(splash);
            Color back = splash.BackColor;
            Bitmap faded = await Task.Run(() => LoadFaded(file, back));
            if (faded != null && window.IsHandleCreated && SnapshotDpi(file) != window.DeviceDpi) { faded.Dispose(); faded = null; }
            if (faded != null && !window.IsHandleCreated)
            {
                // Its DPI is known only once the window exists.
                Bitmap pending = faded;
                EventHandler onCreated = null;
                onCreated = (s, e) =>
                {
                    window.HandleCreated -= onCreated;
                    if (SnapshotDpi(file) != window.DeviceDpi) { pending.Dispose(); pending = null; }
                    AppViewer.SetSplashSnapshot(splash, pending);
                };
                window.HandleCreated += onCreated;
                return;
            }
            AppViewer.SetSplashSnapshot(splash, faded);
        }

        private static int SnapshotDpi(string file)
        {
            string fileName = Path.GetFileNameWithoutExtension(file);
            int at = fileName.LastIndexOf('@'), dash = fileName.LastIndexOf('-');
            return at > 0 && dash > at && int.TryParse(fileName.Substring(at + 1, dash - at - 1), NumberStyles.Integer, CultureInfo.InvariantCulture, out int dpi) ? dpi : -1;
        }

        // The picture blended once over the background, so every paint of the startup picture is a plain copy.
        private static Bitmap LoadFaded(string file, Color back)
        {
            try
            {
                using (var stream = new MemoryStream(File.ReadAllBytes(file)))
                using (var picture = Image.FromStream(stream))
                {
                    var faded = new Bitmap(picture.Width, picture.Height, PixelFormat.Format32bppPArgb);
                    using (var g = Graphics.FromImage(faded))
                    using (var attributes = new ImageAttributes())
                    {
                        g.Clear(back);
                        attributes.SetColorMatrix(new ColorMatrix { Matrix33 = SnapshotOpacity });
                        g.DrawImage(picture, new Rectangle(0, 0, picture.Width, picture.Height), 0, 0, picture.Width, picture.Height, GraphicsUnit.Pixel, attributes);
                    }
                    return faded;
                }
            }
            catch (Exception) { return null; }
        }
    }
}
