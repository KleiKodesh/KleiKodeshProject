using System;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace KitveiHakodeshLib
{
    /// <summary>The installed WebView2 is missing or older than the app can run on.</summary>
    internal sealed class WebView2TooOldException : Exception
    {
        /// <summary>The installed version, or null when there is none.</summary>
        public string InstalledVersion { get; }

        public WebView2TooOldException(string installedVersion)
            : base("WebView2 " + (installedVersion ?? "not installed") + ", needs " + WebView2Requirement.MinimumMajor)
        {
            InstalledVersion = installedVersion;
        }
    }

    /// <summary>
    /// The oldest WebView2 the app runs on, and what the user is told on an older one. 125: website and HTML tabs are
    /// placed with CSS anchors (HtmlFrameLayer.vue, SiteFrameLayer.vue); the host itself needs 123 (the page-drawn title
    /// bar, IsNonClientRegionSupportEnabled). What PDF.js needs beyond 125 is filled in by olderWebView2.js.
    /// The installer checks the same number (Build/installer-rs/src/install/prereqs.rs, WEBVIEW2_MINIMUM), and
    /// release.yml (oldest-webview2) runs the page on that version: change all three together.
    /// </summary>
    internal static class WebView2Requirement
    {
        internal const int MinimumMajor = 125;

        // Microsoft's small online setup, and its full setup for a computer without internet (one per Windows type).
        private const string OnlineSetup = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";
        private static string OfflineSetup =>
            "go.microsoft.com/fwlink/?linkid=" + (Environment.Is64BitOperatingSystem ? "2124701" : "2099617");

        /// <summary>Throws <see cref="WebView2TooOldException"/> when the installed WebView2 is missing or too old.</summary>
        internal static void Check()
        {
            string version;
            try { version = CoreWebView2Environment.GetAvailableBrowserVersionString(); }
            catch (WebView2RuntimeNotFoundException) { version = null; }
            if (IsTooOld(version)) throw new WebView2TooOldException(version);
        }

        /// <summary>"124.0.2478.51" or "124.0.2478.51 beta". A version that can't be read is let through.</summary>
        internal static bool IsTooOld(string version)
        {
            if (string.IsNullOrEmpty(version)) return true;
            return int.TryParse(version.Split('.')[0], out int major) && major < MinimumMajor;
        }

        /// <summary>
        /// Says what is wrong, with a link to the update and an address to copy for a computer without internet.
        /// <paramref name="ownWindow"/> (the desktop app): the message stays on top with a taskbar button of its own. The
        /// form it belongs to is the hidden page host, and a second launch brings the startup picture to the front
        /// (Program.Docking.cs, DispatchToPageWindows): the message would be lost behind it and the app look frozen.
        /// </summary>
        internal static void ShowMessage(Form owner, string installedVersion, bool ownWindow)
        {
            using (var form = new Form())
            using (var icon = SystemIcons.Warning.ToBitmap())
            {
                form.SuspendLayout();
                form.AutoScaleDimensions = new SizeF(96F, 96F);
                form.AutoScaleMode = AutoScaleMode.Dpi;
                form.Font = SystemFonts.MessageBoxFont;
                form.Text = HostText.ErrorBoxTitle;
                form.FormBorderStyle = FormBorderStyle.FixedDialog;
                form.MaximizeBox = form.MinimizeBox = false;
                form.ShowInTaskbar = form.TopMost = ownWindow;
                if (owner?.Icon != null) form.Icon = owner.Icon;
                form.StartPosition = FormStartPosition.CenterScreen;
                form.RightToLeft = HostText.English ? RightToLeft.No : RightToLeft.Yes;
                form.RightToLeftLayout = !HostText.English;
                form.AutoSize = true;
                form.AutoSizeMode = AutoSizeMode.GrowAndShrink;

                var rows = new TableLayoutPanel { AutoSize = true, ColumnCount = 2, Padding = new Padding(16), Dock = DockStyle.Fill };
                rows.Controls.Add(new PictureBox { Image = icon, SizeMode = PictureBoxSizeMode.AutoSize, Margin = new Padding(0, 0, 12, 0) }, 0, 0);
                rows.Controls.Add(TextRow(HostText.WebView2TooOld(installedVersion, MinimumMajor)), 1, 0);
                rows.Controls.Add(LinkRow(HostText.WebView2Download, OnlineSetup), 1, 1);
                rows.Controls.Add(TextRow(HostText.WebView2Offline), 1, 2);
                LinkLabel offline = LinkRow(OfflineSetup, "https://" + OfflineSetup);
                offline.RightToLeft = RightToLeft.No;
                rows.Controls.Add(offline, 1, 3);
                var close = new Button { Text = HostText.Close, AutoSize = true, DialogResult = DialogResult.OK, Margin = new Padding(0, 8, 0, 0) };
                rows.Controls.Add(close, 1, 4);

                form.Controls.Add(rows);
                form.AcceptButton = form.CancelButton = close;
                form.ResumeLayout(true);
                if (ownWindow) form.ShowDialog();
                else form.ShowDialog(owner);
            }
        }

        private static Label TextRow(string text) =>
            new Label { Text = text, AutoSize = true, MaximumSize = new Size(420, 0), Margin = new Padding(0, 0, 0, 10) };

        private static LinkLabel LinkRow(string text, string address)
        {
            var link = new LinkLabel { Text = text, AutoSize = true, Margin = new Padding(0, 0, 0, 14) };
            link.LinkClicked += (s, e) =>
            {
                try { Process.Start(new ProcessStartInfo(address) { UseShellExecute = true }); }
                catch (Exception ex) { MessageBox.Show(link.FindForm(), address + "\n\n" + ex.Message, HostText.ErrorBoxTitle); }
            };
            return link;
        }
    }
}
