// ALL of the Word add-in's update logic lives in this one file. The add-in updates itself,
// without the KitveiHakodesh service (which is not installed when Kitvei Hakodesh is not): one
// background check when a fresh side pane opens (at most weekly), what is ready read straight
// from disk and the registry, and shows an "Update available" ribbon button
// (plus the settings view's "Updates" section). Other files only make one-line calls into here:
//   TaskpaneManager.OnPaneCreated   -> AddinUpdateState.PaneOpened()
//   KeliKodeshRibbon                -> AddinUpdateRibbon
//   AddinCommands "Update"          -> AddinUpdateInstall.PromptAndInstall()
//   RibbonSettingsView              -> AddinUpdateSettingsSection
using KitveiHakodesh.Core.Settings;
using KitveiHakodesh.Core.Updates;
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Office = Microsoft.Office.Core;
using Wpf = System.Windows.Controls;
using WinForms = System.Windows.Forms;

namespace KleiKodesh.Helpers.AddinUpdate
{
    // ======================================================================================
    // The add-in's own update check (no service)
    // ======================================================================================

    /// <summary>What is known about the update: a downloaded installer waiting, and the installed version.</summary>
    internal sealed class AddinUpdateStatus
    {
        /// <summary>A downloaded installer newer than the installed version is waiting.</summary>
        public bool Ready;
        /// <summary>Its version ("v1.2.3"); "" when nothing is ready.</summary>
        public string ReadyVersion = "";
        /// <summary>The installed copy's version; "" when unknown or not an installed copy.</summary>
        public string InstalledVersion = "";
        /// <summary>Check-now only: why the check could not run or failed; "" when it ran.</summary>
        public string CheckError = "";
    }

    /// <summary>
    /// The add-in updates itself, in Word's process: GitHub's latest release, its installer
    /// downloaded, the installer started on request. It does not use the Kitvei Hakodesh
    /// service, so the add-in also updates when Kitvei Hakodesh is not installed (then there
    /// is no service at all).
    ///
    /// It shares everything on disk with the service's updater (KitveiHakodeshService
    /// Updater.cs), so the two never clash: the same "updates" folder
    /// (install folder\KitveiHakodeshService\updates), the same file names
    /// (KleiKodeshSetup-TAG.exe, ".part" while downloading), the same installed-version
    /// stamp, and the same lock file (download.lock, held exclusively for a whole pass). When
    /// the other one holds the lock, a background pass is skipped and one the user asked for waits,
    /// showing the other's progress; a finished download of either is
    /// picked up by both, because what is ready is always read from disk.
    /// </summary>
    internal static class AddinUpdateClient
    {
        private static readonly Lazy<HttpClient> Http = new Lazy<HttpClient>(() =>
        {
            // .NET Framework does not offer TLS 1.2 by default everywhere; GitHub requires it.
            System.Net.ServicePointManager.SecurityProtocol |= System.Net.SecurityProtocolType.Tls12;
            var client = new HttpClient { Timeout = TimeSpan.FromMinutes(2) };
            client.DefaultRequestHeaders.UserAgent.ParseAdd("KleiKodesh-WordAddin");
            return client;
        });

        /// <summary>Where installers are downloaded (the install folder holds the add-in's DLLs); the service's updater uses the same folder.</summary>
        public static string DownloadFolder =>
            Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "KitveiHakodeshService", "updates");

        /// <summary>The installer's own stamp; "" when this is not an installed copy.</summary>
        public static string InstalledVersion() => UpdateInstallers.InstalledVersion(UserProfile.Hive) ?? "";

        /// <summary>
        /// Checks GitHub now and downloads a newer installer, so this can take minutes. Never
        /// throws: a failure comes back in <see cref="AddinUpdateStatus.CheckError"/>.
        /// While another check runs (the app's service): fails, or with <paramref name="waitForOther"/> waits
        /// for it (the user asked). <paramref name="progress"/> hears the download, ours or the one waited
        /// for: version ("" while only checking), bytes so far, full size (0: unknown). Any thread.
        /// </summary>
        public static async Task<AddinUpdateStatus> CheckNow(CancellationToken ct, bool waitForOther = false,
            Action<string, long, long> progress = null)
        {
            string installed = InstalledVersion();
            // Only an installed copy updates: a dev checkout or an unzipped copy must never start an installer.
            if (installed.Length == 0)
                return new AddinUpdateStatus { CheckError = "updates are checked only by the installed version" };

            string error = "";
            try { await FindOrDownloadAsync(installed, waitForOther, progress, ct).ConfigureAwait(false); }
            catch (Exception ex) { error = ex.Message; }

            var ready = UpdateInstallers.ReadyInstaller(DownloadFolder, installed);
            return new AddinUpdateStatus
            {
                Ready = ready != null,
                ReadyVersion = ready?.Version ?? "",
                InstalledVersion = installed,
                CheckError = error,
            };
        }

        /// <summary>
        /// Checks for an even newer release first (and downloads it, so this can take minutes), then
        /// starts the newest downloaded installer. A failed check (offline) starts the one already
        /// here; so does <paramref name="withoutWaiting"/>, at once. Cancelling <paramref name="ct"/>
        /// starts nothing. Returns null on success, the reason otherwise.
        /// </summary>
        public static async Task<string> Install(Action<string, long, long> progress, CancellationToken withoutWaiting, CancellationToken ct)
        {
            string installed = InstalledVersion();
            if (installed.Length == 0) return "updates are installed only by the installed version";
            using (var check = CancellationTokenSource.CreateLinkedTokenSource(withoutWaiting, ct))
                await CheckNow(check.Token, waitForOther: true, progress: progress).ConfigureAwait(false);
            ct.ThrowIfCancellationRequested();
            var ready = UpdateInstallers.ReadyInstaller(DownloadFolder, installed);
            if (ready == null) return "no update is ready";
            // No arguments, ever: the installer is a release of its own. It asks to close Word itself.
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(ready.Value.Path) { UseShellExecute = true });
            return null;
        }

        private static async Task FindOrDownloadAsync(string installed, bool waitForOther,
            Action<string, long, long> progress, CancellationToken ct)
        {
            FileStream gate = waitForOther
                ? await UpdateInstallers.WaitForDownloadLockAsync(DownloadFolder, TimeSpan.FromMinutes(15), progress, ct).ConfigureAwait(false)
                : UpdateInstallers.TryTakeDownloadLock(DownloadFolder);
            // The service (or another Word) is checking right now; its download lands in the same
            // folder. Reported as not run, so the weekly stamp is not written and the next pass retries.
            if (gate == null) throw new InvalidOperationException(AddinUiLanguage.T("בדיקה אחרת כבר רצה, נסו שוב בעוד כמה דקות", "another check is already running, try again in a few minutes"));
            using (gate)
            {
                progress?.Invoke("", 0, 0);
                UpdateInstallers.DeletePartials(DownloadFolder);
                DeleteInstallers(f => UpdateInstallers.CompareVersions(UpdateInstallers.TagOf(f), installed) <= 0);

                // Tag from the github.com redirect, the installer checked against the release's
                // SHA256SUMS; the GitHub API (its sha256 digests) only as fallback. Core's OurReleaseFiles.
                OurRelease release = await OurReleaseFiles.ReadAsync(Http.Value, null, null, ct).ConfigureAwait(false);
                if (release == null) throw new HttpRequestException("no published release (404)");
                if (release.Tag.Length == 0 || UpdateInstallers.CompareVersions(release.Tag, installed) <= 0) return;
                // One installer since 2026-10-11: AnyCPU, no platform suffix.
                OurReleaseFile asset = await OurReleaseFiles.FileWithSizeAsync(Http.Value, release, "KleiKodeshSetup-" + release.Tag + ".exe", ct).ConfigureAwait(false);
                if (asset == null) return;

                string target = Path.Combine(DownloadFolder, asset.Name);
                // Already downloaded (by either updater): reused only when its sha256 is the published one.
                if (OurReleaseFiles.FileMatches(target, asset))
                {
                    DeleteInstallers(f => !string.Equals(f, target, StringComparison.OrdinalIgnoreCase));
                    return;
                }

                string partial = UpdateInstallers.PartialPath(target, asset.Size);
                long lastReport = 0;
                try
                {
                    using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct))
                    {
                        // A stalled connection must not hang the pass.
                        timeout.CancelAfter(TimeSpan.FromMinutes(60));
                        // Size and sha256 checked; throws on any mismatch.
                        await OurReleaseFiles.DownloadCheckedAsync(Http.Value, asset, partial, (received, total) =>
                        {
                            // At most every 250 ms, not per buffer.
                            long now = System.Diagnostics.Stopwatch.GetTimestamp();
                            if (progress == null || received > 0 && now - lastReport < System.Diagnostics.Stopwatch.Frequency / 4) return;
                            lastReport = now;
                            progress(release.Tag, received, Math.Max(total, 0));
                        }, timeout.Token).ConfigureAwait(false);
                    }
                    if (File.Exists(target)) File.Delete(target);
                    File.Move(partial, target);
                    // Only now: a failed download must leave the older ready installer installable.
                    DeleteInstallers(f => !string.Equals(f, target, StringComparison.OrdinalIgnoreCase));
                }
                finally
                {
                    try { if (File.Exists(partial)) File.Delete(partial); } catch { /* next pass retries */ }
                }
            }
        }

        private static void DeleteInstallers(Func<string, bool> which)
        {
            foreach (string file in Directory.EnumerateFiles(DownloadFolder, "KleiKodeshSetup-*.exe"))
                if (which(file))
                    try { File.Delete(file); } catch { /* locked by a running installer - next pass */ }
        }
    }

    // ======================================================================================
    // What is ready, and the weekly check
    // ======================================================================================

    /// <summary>How urgent the waiting update looks, the same ladder as the Kitvei Hakodesh sidebar button.</summary>
    internal enum AddinUpdateTone
    {
        /// <summary>Nothing is ready: no button.</summary>
        None,
        /// <summary>Just downloaded (blue).</summary>
        Ready,
        /// <summary>Waiting 2+ days (orange).</summary>
        Aging,
        /// <summary>Waiting 7+ days (red).</summary>
        Overdue,
    }

    /// <summary>
    /// What the add-in knows about the update.
    ///
    /// WHAT IS READY is never kept: it is read from disk when the ribbon asks (a few seconds'
    /// cache, no timer) with the same rule the service uses (Core's UpdateInstallers: a complete
    /// installer in the shared "updates" folder that is newer than the version the installer
    /// stamped in the registry). So a download the service finished shows up too. A stale button (installed from the app, say) is caught when the
    /// user clicks it: the click re-reads, tells the user, and the item drops out.
    ///
    /// GETTING it downloaded is the add-in's own job (AddinUpdateClient, in Word's process; no
    /// service is started). Nothing runs at Word's startup. When the user opens a FRESH side
    /// pane (the first one in a window, or another one beside it - not when an existing pane
    /// is merely shown again) <see cref="PaneOpened"/> runs: at most once per Word session, and
    /// only when a week has passed (stamp UpdateChecker/LastCheckUtc), it checks GitHub in the
    /// background and downloads a newer installer. No timer, no heartbeat. Between checks
    /// nothing runs.
    ///
    /// The tone ages like the app's button: the moment a version was first seen ready is saved
    /// (UpdateChecker/ReadySeen*), so it survives a Word restart.
    /// </summary>
    internal static class AddinUpdateState
    {
        private const string Section = "UpdateChecker";
        // Lets the pane that just opened finish its own start first.
        private static readonly TimeSpan StartDelay = TimeSpan.FromSeconds(5);
        private static readonly TimeSpan CheckEvery = TimeSpan.FromDays(7);
        private static readonly TimeSpan CheckTimeout = TimeSpan.FromMinutes(15);
        private static readonly TimeSpan CacheFor = TimeSpan.FromSeconds(5);
        private static readonly TimeSpan AgingAfter = TimeSpan.FromDays(2);
        private static readonly TimeSpan OverdueAfter = TimeSpan.FromDays(7);

        private static readonly object Sync = new object();
        private static SynchronizationContext _ui;
        // True once this Word session has looked at whether a check is due. Touched on the UI thread only.
        private static bool _checkTried;
        private static string _readyVersion = "";
        private static string _installedVersion = "";
        private static DateTime _readAtUtc = DateTime.MinValue;
        // When the ready version was first seen (registry, read together with the disk, never per ribbon callback).
        private static DateTime _readySinceUtc = DateTime.UtcNow;

        /// <summary>Raised on Word's UI thread whenever the ready update changed.</summary>
        public static event Action Changed;

        /// <summary>The version of the downloaded installer waiting to run; "" when none (or updates are turned off).</summary>
        public static string ReadyVersion { get { ReadIfStale(); lock (Sync) return _readyVersion; } }

        /// <summary>The installed version the installer stamped; "" when unknown (not an installed copy).</summary>
        public static string InstalledVersion { get { ReadIfStale(); lock (Sync) return _installedVersion; } }

        public static bool AutomaticUpdatesTurnedOff =>
            SettingsManager.GetBool(Section, "TurnOffUpdates", false);

        public static AddinUpdateTone Tone
        {
            get
            {
                if (ReadyVersion.Length == 0) return AddinUpdateTone.None;
                DateTime since;
                lock (Sync) since = _readySinceUtc;
                TimeSpan age = DateTime.UtcNow - since;
                if (age >= OverdueAfter) return AddinUpdateTone.Overdue;
                if (age >= AgingAfter) return AddinUpdateTone.Aging;
                return AddinUpdateTone.Ready;
            }
        }

        /// <summary>
        /// Call on the UI thread each time a NEW side pane is created. Returns at once; the
        /// check (when one is due) runs on a background thread.
        /// </summary>
        public static void PaneOpened()
        {
            if (_checkTried) return;
            _checkTried = true;
            CaptureUi();
            Task.Run(CheckIfDue);
        }

        /// <summary>Remembers the calling (UI) thread, which <see cref="Changed"/> is raised on.</summary>
        public static void CaptureUi()
        {
            if (_ui == null)
                _ui = SynchronizationContext.Current ?? new System.Windows.Forms.WindowsFormsSynchronizationContext();
        }

        /// <summary>Reads what is ready again now (after a check, a click, the switch being flipped) and tells listeners if it moved.</summary>
        public static void Reload()
        {
            string before;
            lock (Sync) before = _readyVersion;
            Read();
            string after;
            lock (Sync) after = _readyVersion;
            if (before != after) RaiseChanged();
        }

        // Off the UI thread (the settings and registry reads included): is a check due, and if so run it.
        private static async Task CheckIfDue()
        {
            try
            {
                if (AutomaticUpdatesTurnedOff || !IsCheckDue()) return;
                // Lets the pane that just opened finish its own start first.
                await Task.Delay(StartDelay).ConfigureAwait(false);
                using (var timeout = new CancellationTokenSource(CheckTimeout))
                {
                    // Checks, downloads, answers.
                    AddinUpdateStatus status = await AddinUpdateClient.CheckNow(timeout.Token).ConfigureAwait(false);
                    // Stamped only when the check ran, so a failed one retries at the next Word session.
                    if (status.CheckError.Length == 0)
                        SettingsManager.Save(Section, "LastCheckUtc", DateTime.UtcNow.ToString("o"));
                }
            }
            catch
            {
                // Unexpected; the settings page's check-now says why when asked.
            }
            Reload();
        }

        private static bool IsCheckDue() =>
            !DateTime.TryParse(SettingsManager.Get(Section, "LastCheckUtc", ""), null,
                System.Globalization.DateTimeStyles.RoundtripKind, out DateTime last)
            || DateTime.UtcNow - last.ToUniversalTime() >= CheckEvery;

        private static void ReadIfStale()
        {
            bool stale;
            lock (Sync) stale = DateTime.UtcNow - _readAtUtc > CacheFor;
            if (stale) Read();
        }

        // Disk + registry only; never touches the service.
        private static void Read()
        {
            string installed = "";
            string ready = "";
            DateTime since = DateTime.UtcNow;
            try
            {
                installed = UpdateInstallers.InstalledVersion(UserProfile.Hive) ?? "";
                if (!AutomaticUpdatesTurnedOff && installed.Length > 0)
                {
                    // The folder both updaters (the add-in's and the service's) download into.
                    ready = UpdateInstallers.ReadyInstaller(AddinUpdateClient.DownloadFolder, installed)?.Version ?? "";
                    if (ready.Length > 0) since = FirstSeenUtc(ready);
                }
            }
            catch { /* unreadable right now: no button rather than a wrong one */ }

            lock (Sync)
            {
                _installedVersion = installed;
                _readyVersion = ready;
                _readySinceUtc = since;
                _readAtUtc = DateTime.UtcNow;
            }
        }

        /// <summary>Runs <paramref name="action"/> on Word's UI thread (the thread captured by <see cref="CaptureUi"/>).</summary>
        public static void PostToUi(Action action)
        {
            if (_ui != null) _ui.Post(_ => action(), null);
        }

        private static void RaiseChanged()
        {
            Action handler = Changed;
            if (handler == null || _ui == null) return;
            _ui.Post(_ => handler(), null);
        }

        // The moment this version was first seen ready (saved, so it survives a Word restart; a new version starts now).
        private static DateTime FirstSeenUtc(string version)
        {
            if (SettingsManager.Get(Section, "ReadySeenVersion", "") == version
                && DateTime.TryParse(SettingsManager.Get(Section, "ReadySeenAtUtc", ""), null,
                       System.Globalization.DateTimeStyles.RoundtripKind, out DateTime seen))
                return seen.ToUniversalTime();

            DateTime now = DateTime.UtcNow;
            SettingsManager.Save(Section, "ReadySeenVersion", version);
            SettingsManager.Save(Section, "ReadySeenAtUtc", now.ToString("o"));
            return now;
        }
    }

    // ======================================================================================
    // The pictures
    // ======================================================================================

    /// <summary>
    /// The update item's picture. A ribbon item cannot be tinted, so its colour is drawn into
    /// the image: a coloured disc with a white "download" arrow. Colours match the Kitvei
    /// Hakodesh sidebar button.
    /// </summary>
    internal static class AddinUpdateIcons
    {
        public static Color ColorOf(AddinUpdateTone tone)
        {
            switch (tone)
            {
                case AddinUpdateTone.Aging:   return Color.FromArgb(0xE8, 0x87, 0x1E);
                case AddinUpdateTone.Overdue: return Color.FromArgb(0xD1, 0x34, 0x38);
                default:                      return Color.FromArgb(0x00, 0x78, 0xD4);
            }
        }

        // Each picture is drawn once per tone (at most 3 small masters per process). Office is
        // only ever handed a COPY, so it can neither dispose nor change the master; a copy nobody
        // references is reclaimed by its finalizer, like every other ribbon image in this add-in.
        private static readonly Dictionary<AddinUpdateTone, Bitmap> Arrows = new Dictionary<AddinUpdateTone, Bitmap>();

        /// <summary>A coloured disc holding a white down arrow, 256x256 (a copy of the per-tone master).</summary>
        public static Bitmap Arrow(AddinUpdateTone tone)
        {
            lock (Arrows)
            {
                if (!Arrows.TryGetValue(tone, out Bitmap master)) Arrows[tone] = master = DrawArrow(tone);
                return (Bitmap)master.Clone();
            }
        }

        // Drawn large, like every other ribbon picture in this add-in (their PNGs are 256 px or
        // more): Word scales a picture DOWN smoothly for the screen's DPI, but a 32 px one is
        // scaled up and looks pixelated. Coordinates below are on a 32-unit grid, scaled to Size.
        private const int Size = 256;

        private static Bitmap DrawArrow(AddinUpdateTone tone)
        {
            float k = Size / 32f;
            var bitmap = new Bitmap(Size, Size);
            using (Graphics g = Graphics.FromImage(bitmap))
            using (var disc = new SolidBrush(ColorOf(tone)))
            using (var white = new SolidBrush(Color.White))
            using (var whitePen = new Pen(Color.White, 3f * k))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.FillEllipse(disc, 1 * k, 1 * k, 30 * k, 30 * k);
                g.FillRectangle(white, 14 * k, 7 * k, 4 * k, 10 * k);
                g.FillPolygon(white, new[]
                {
                    new PointF(9 * k, 15 * k), new PointF(23 * k, 15 * k), new PointF(16 * k, 23 * k),
                });
                g.DrawLine(whitePen, 9 * k, 26 * k, 23 * k, 26 * k);
            }
            return bitmap;
        }

    }

    // ======================================================================================
    // The texts
    // ======================================================================================

    /// <summary>Every update text the user sees (ribbon button, install prompt, settings section), Hebrew and English.</summary>
    internal static class AddinUpdateText
    {
        public static string Label(string version) => AddinUiLanguage.T(
            "עדכון זמין - גרסה " + version,
            "Update available - version " + version);

        public static string InstallPrompt(string version) => AddinUiLanguage.T(
            "גרסה " + version + " מוכנה להתקנה.\nהתוכנית תבקש לסגור את וורד כדי להתקין. להתקין עכשיו?",
            "Version " + version + " is ready to install.\nThe installer will ask to close Word. Install now?");

        // ── progress window ──
        public static string CheckingForNewer => AddinUiLanguage.T(
            "בודק אם יש גרסה חדשה עוד יותר...", "Checking for an even newer version...");

        public static string Downloading(string version, int percent) => AddinUiLanguage.T(
            "מוריד את גרסה " + version + (percent >= 0 ? "\u200F - " + percent + "%" : "\u200F..."),
            "Downloading version " + version + (percent >= 0 ? "... " + percent + "%" : "..."));

        public static string OpeningInstaller => AddinUiLanguage.T("פותח את המתקין...", "Opening the installer...");

        public static string InstallWithoutWaiting(string version) => AddinUiLanguage.T(
            "התקן את גרסה " + version + " בלי לחכות", "Install version " + version + " without waiting");

        public static string Cancel => AddinUiLanguage.T("ביטול", "Cancel");

        public static string NoLongerAvailable => AddinUiLanguage.T(
            "העדכון כבר הותקן או שאינו זמין יותר.",
            "This update was already installed or is no longer available.");

        public static string InstallFailed(string reason) => AddinUiLanguage.T(
            "לא ניתן היה להפעיל את ההתקנה: " + reason,
            "The installer could not be started: " + reason);

        // ── settings section ──
        public static string Header => AddinUiLanguage.T("עדכונים", "Updates");
        public static string CheckNow => AddinUiLanguage.T("בדוק עדכונים עכשיו", "Check for updates now");
        public static string Checking => AddinUiLanguage.T("בודק...", "Checking...");
        public static string InstallNow => AddinUiLanguage.T("התקן עדכון", "Install update");
        public static string TurnOff => AddinUiLanguage.T("כבה בדיקת עדכונים אוטומטית", "Turn off automatic update checks");

        public static string Installed(string version) => AddinUiLanguage.T(
            "גרסה מותקנת: " + version, "Installed version: " + version);

        public static string Ready(string version) => AddinUiLanguage.T(
            "גרסה " + version + " הורדה ומוכנה להתקנה", "Version " + version + " is downloaded and ready to install");

        public static string UpToDate => AddinUiLanguage.T("התוכנה מעודכנת", "You are up to date");
        public static string Idle => AddinUiLanguage.T("העדכונים נבדקים אוטומטית פעם בשבוע", "Updates are checked automatically once a week");
        public static string TurnedOff => AddinUiLanguage.T("בדיקת העדכונים האוטומטית כבויה", "Automatic update checks are turned off");

        public static string Failed(string reason) => AddinUiLanguage.T(
            "בדיקת העדכונים נכשלה" + Suffix(reason), "The update check failed" + Suffix(reason));

        private static string Suffix(string reason) => string.IsNullOrEmpty(reason) ? "" : " (" + reason + ")";
    }

    // ======================================================================================
    // The install click
    // ======================================================================================

    /// <summary>
    /// The ribbon update button's click: re-read what is ready (the button may be stale),
    /// ask the user, check for an even newer release (downloading it first), and start the
    /// installer (which itself asks to close Word).
    /// </summary>
    internal static class AddinUpdateInstall
    {
        // Open while the check / download before an install runs. Touched on the UI thread only.
        private static AddinUpdateProgressWindow _progress;

        public static void PromptAndInstall()
        {
            if (_progress != null)
            {
                _progress.Activate();
                return;
            }

            // The item was drawn from a cached read. Read again: an update installed from the
            // app, or one that is not newer than the installed version, is no longer offered
            // (and the same re-read drops the ribbon item).
            AddinUpdateState.Reload();
            string version = AddinUpdateState.ReadyVersion;
            if (version.Length == 0)
            {
                Show(AddinUpdateText.NoLongerAvailable, WinForms.MessageBoxButtons.OK, WinForms.MessageBoxIcon.Information);
                return;
            }

            if (Show(AddinUpdateText.InstallPrompt(version), WinForms.MessageBoxButtons.YesNo, WinForms.MessageBoxIcon.Question)
                != WinForms.DialogResult.Yes)
                return;

            var window = new AddinUpdateProgressWindow(version);
            _progress = window;
            // Cancelled: the next click starts afresh, also while the old check is still ending.
            window.FormClosed += (_, __) => { if (_progress == window) _progress = null; };
            window.ShowOverWord();
            // Off the UI thread, so Word never waits on the network or the disk. Only the failure message comes back to the UI thread.
            Task.Run(async () =>
            {
                string error;
                try
                {
                    error = await AddinUpdateClient.Install(
                        (v, received, total) => AddinUpdateState.PostToUi(() => window.ShowDownload(v, received, total)),
                        window.WithoutWaiting, window.Cancelled).ConfigureAwait(false);
                }
                catch (OperationCanceledException) when (window.Cancelled.IsCancellationRequested) { error = null; }
                catch (Exception ex) { error = ex.Message; }

                AddinUpdateState.PostToUi(() =>
                {
                    window.Finish();
                    AddinUpdateState.Reload();
                    if (error != null)
                        Show(AddinUpdateText.InstallFailed(error), WinForms.MessageBoxButtons.OK, WinForms.MessageBoxIcon.Warning);
                });
            });
        }

        private static WinForms.DialogResult Show(string text, WinForms.MessageBoxButtons buttons, WinForms.MessageBoxIcon icon) =>
            WinForms.MessageBox.Show(text, KleiKodesh.Ribbon.AddinText.Label("Update"), buttons, icon,
                WinForms.MessageBoxDefaultButton.Button1,
                AddinUiLanguage.IsEnglish ? 0 : WinForms.MessageBoxOptions.RtlReading | WinForms.MessageBoxOptions.RightAlign);
    }

    /// <summary>
    /// The small window over Word from "install" until the installer opens: what is happening now, the
    /// download's percentage, "install the downloaded version without waiting", and cancel (closing the
    /// window is the same). Word stays usable. It has its own taskbar button and no owner: owned by a
    /// document's window it would vanish with that document while the install goes on. UI thread only.
    /// </summary>
    internal sealed class AddinUpdateProgressWindow : WinForms.Form
    {
        private readonly WinForms.Label _text;
        private readonly WinForms.ProgressBar _bar;
        private readonly WinForms.Button _withoutWaiting, _cancel;
        private readonly CancellationTokenSource _withoutWaitingSource = new CancellationTokenSource();
        private readonly CancellationTokenSource _cancelSource = new CancellationTokenSource();
        private bool _isFinished, _isOpening;

        public CancellationToken WithoutWaiting { get; }
        public CancellationToken Cancelled { get; }

        public AddinUpdateProgressWindow(string readyVersion)
        {
            WithoutWaiting = _withoutWaitingSource.Token;
            Cancelled = _cancelSource.Token;

            bool rtl = !AddinUiLanguage.IsEnglish;
            Text = KleiKodesh.Ribbon.AddinText.Label("Update");
            RightToLeft = rtl ? WinForms.RightToLeft.Yes : WinForms.RightToLeft.No;
            RightToLeftLayout = rtl;
            Font = new Font("Segoe UI", 9f);
            FormBorderStyle = WinForms.FormBorderStyle.FixedDialog;
            MinimizeBox = MaximizeBox = false;
            float k;
            using (Graphics g = CreateGraphics()) k = g.DpiX / 96f;
            int S(int px) => (int)Math.Round(px * k);

            _text = new WinForms.Label { AutoSize = true, MinimumSize = new Size(S(360), 0), Margin = new WinForms.Padding(0, 0, 0, S(10)) };
            _bar = new WinForms.ProgressBar { Dock = WinForms.DockStyle.Fill, Height = S(14), RightToLeftLayout = rtl, MarqueeAnimationSpeed = 30, Margin = new WinForms.Padding(0, 0, 0, S(14)) };
            _withoutWaiting = NewButton(AddinUpdateText.InstallWithoutWaiting(readyVersion), S(84), S(8));
            _cancel = NewButton(AddinUpdateText.Cancel, S(84), 0);
            _withoutWaiting.Click += (_, __) =>
            {
                _isOpening = true;
                ShowState(AddinUpdateText.OpeningInstaller, -1);
                _withoutWaiting.Enabled = _cancel.Enabled = false;
                // On the pool: what a cancel sets off runs inside it, never on Word's thread.
                Task.Run(() => _withoutWaitingSource.Cancel());
            };
            _cancel.Click += (_, __) => Close();

            var buttons = new WinForms.FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = new WinForms.Padding(0), Anchor = WinForms.AnchorStyles.Right };
            buttons.Controls.Add(_withoutWaiting);
            buttons.Controls.Add(_cancel);
            var layout = new WinForms.TableLayoutPanel { AutoSize = true, AutoSizeMode = WinForms.AutoSizeMode.GrowAndShrink, ColumnCount = 1, RowCount = 3, Padding = new WinForms.Padding(S(16)) };
            layout.Controls.Add(_text, 0, 0);
            layout.Controls.Add(_bar, 0, 1);
            layout.Controls.Add(buttons, 0, 2);
            Controls.Add(layout);
            AutoSize = true;
            AutoSizeMode = WinForms.AutoSizeMode.GrowAndShrink;

            ShowState(AddinUpdateText.CheckingForNewer, -1);
        }

        private static WinForms.Button NewButton(string text, int minWidth, int gap) => new WinForms.Button
        {
            Text = text, AutoSize = true, MinimumSize = new Size(minWidth, 0), FlatStyle = WinForms.FlatStyle.System,
            Margin = new WinForms.Padding(0, 0, gap, 0),
        };

        /// <summary>Opens over Word's window, without blocking Word.</summary>
        public void ShowOverWord()
        {
            StartPosition = WinForms.FormStartPosition.CenterScreen;
            try
            {
                Rectangle word = WordBounds(new IntPtr(Globals.ThisAddIn.Application.ActiveWindow.Hwnd));
                Location = new Point(word.Left + (word.Width - PreferredSize.Width) / 2, word.Top + (word.Height - PreferredSize.Height) / 2);
                StartPosition = WinForms.FormStartPosition.Manual;
            }
            catch { /* no document window: the middle of the screen */ }
            Show();
            Activate();
        }

        private static Rectangle WordBounds(IntPtr window) =>
            GetWindowRect(window, out Rect r) && r.Right > r.Left
                ? Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom)
                : WinForms.Screen.FromHandle(window).WorkingArea;

        [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
        private struct Rect { public int Left, Top, Right, Bottom; }

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr window, out Rect rect);

        /// <summary>The download so far; version "" = still only checking.</summary>
        public void ShowDownload(string version, long received, long total)
        {
            if (_isFinished || _isOpening || IsDisposed) return;
            if (version.Length == 0) { ShowState(AddinUpdateText.CheckingForNewer, -1); return; }
            int percent = total > 0 ? (int)Math.Min(100, received * 100 / total) : -1;
            ShowState(AddinUpdateText.Downloading(version, percent), percent);
        }

        // percent -1 = unknown: a moving bar.
        private void ShowState(string text, int percent)
        {
            _text.Text = text;
            _bar.Style = percent < 0 ? WinForms.ProgressBarStyle.Marquee : WinForms.ProgressBarStyle.Continuous;
            if (percent >= 0) _bar.Value = percent;
        }

        /// <summary>The installer was started, or starting it failed: the window goes away.</summary>
        public void Finish()
        {
            _isFinished = true;
            if (!IsDisposed) Close();
        }

        protected override void OnFormClosed(WinForms.FormClosedEventArgs e)
        {
            base.OnFormClosed(e);
            // Closed by the user: no installer, and the download stops.
            if (!_isFinished) Task.Run(() => _cancelSource.Cancel());
        }
    }

    // ======================================================================================
    // The ribbon's part
    // ======================================================================================

    /// <summary>
    /// The update's part of the ribbon: the "Update available" menu item (visible only while an
    /// update is ready, drawn in the tone's colour). That item is the only signal: the main
    /// button is left alone. The ribbon callbacks (KeliKodeshRibbon) are one-line calls into here.
    /// </summary>
    internal static class AddinUpdateRibbon
    {
        /// <summary>Redraws the ribbon whenever the ready update changes.</summary>
        public static void Attach(Office.IRibbonUI ribbon)
        {
            AddinUpdateState.CaptureUi();
            AddinUpdateState.Changed += () =>
            {
                try { ribbon?.Invalidate(); } catch { }
            };
        }

        /// <summary>The "Update available" item's picture: an arrow in the colour of how long the update has waited.</summary>
        public static Image Image()
        {
            AddinUpdateTone tone = AddinUpdateState.Tone;
            return AddinUpdateIcons.Arrow(tone == AddinUpdateTone.None ? AddinUpdateTone.Ready : tone);
        }

        public static bool IsVisible() => AddinUpdateState.Tone != AddinUpdateTone.None;

        public static string Label() => AddinUpdateText.Label(AddinUpdateState.ReadyVersion);
    }

    // ======================================================================================
    // The settings view's "Updates" section
    // ======================================================================================

    /// <summary>
    /// The "Updates" section of the settings view: installed version, status line, "Check for
    /// updates now", "Install update" (only while one is ready) and the turn-off checkbox. The
    /// view only creates it with its controls and calls <see cref="ApplyTexts"/> on a language switch.
    /// </summary>
    internal sealed class AddinUpdateSettingsSection
    {
        private readonly Wpf.TextBlock _header, _installedText, _statusText;
        private readonly Wpf.Button _installButton, _checkButton;
        private readonly Wpf.CheckBox _turnOff;

        private bool _isChecking;
        // What the last check-now said (error or "up to date"); "" before any check.
        private string _checkResultText = "";
        // The running check-now's own line (checking, or the download's percentage).
        private string _checkingText = "";

        public AddinUpdateSettingsSection(Wpf.TextBlock header, Wpf.TextBlock installedText, Wpf.TextBlock statusText, Wpf.Button installButton,
            Wpf.Button checkButton, Wpf.CheckBox turnOff)
        {
            _header = header; _installedText = installedText; _statusText = statusText;
            _installButton = installButton; _checkButton = checkButton; _turnOff = turnOff;

            // The checkbox is the same registry value the service's updater reads.
            _turnOff.IsChecked = AddinUpdateState.AutomaticUpdatesTurnedOff;
            _turnOff.Checked   += (_, __) => SetTurnedOff(true);
            _turnOff.Unchecked += (_, __) => SetTurnedOff(false);

            _checkButton.Click += async (_, __) => await CheckNow();
            _installButton.Click += (_, __) =>
            {
                AddinUpdateInstall.PromptAndInstall();
                ShowStatus();
            };
            ApplyTexts();
        }

        /// <summary>Sets every text in the current UI language and refreshes the status.</summary>
        public void ApplyTexts()
        {
            _header.Text = AddinUpdateText.Header;
            _turnOff.Content = AddinUpdateText.TurnOff;
            _installButton.Content = AddinUpdateText.InstallNow;
            _checkButton.Content = _isChecking ? AddinUpdateText.Checking : AddinUpdateText.CheckNow;
            ShowStatus();
        }

        private void SetTurnedOff(bool turnedOff)
        {
            SettingsManager.Save("UpdateChecker", "TurnOffUpdates", turnedOff);
            AddinUpdateState.Reload();
            ShowStatus();
        }

        // Can take minutes: a newer release is downloaded before this returns.
        private async Task CheckNow()
        {
            if (_isChecking) return;
            _isChecking = true;
            _checkResultText = "";
            _checkButton.IsEnabled = false;
            _checkButton.Content = AddinUpdateText.Checking;
            ShowProgress("", 0, 0);
            try
            {
                // A stalled connection must not leave the button stuck on "Checking..."
                AddinUpdateStatus status;
                using (var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(15)))
                    status = await Task.Run(() => AddinUpdateClient.CheckNow(timeout.Token, waitForOther: true,
                        progress: (v, received, total) => AddinUpdateState.PostToUi(() => ShowProgress(v, received, total))));
                AddinUpdateState.Reload();
                _checkResultText = status.CheckError.Length > 0
                    ? AddinUpdateText.Failed(status.CheckError)
                    : AddinUpdateState.ReadyVersion.Length > 0 ? "" : AddinUpdateText.UpToDate;
            }
            catch
            {
                _checkResultText = AddinUpdateText.Failed("");
            }
            _isChecking = false;
            _checkButton.Content = AddinUpdateText.CheckNow;
            ShowStatus();
        }

        private void ShowProgress(string version, long received, long total)
        {
            if (!_isChecking) return;
            _checkingText = version.Length == 0 ? AddinUpdateText.Checking
                : AddinUpdateText.Downloading(version, total > 0 ? (int)Math.Min(100, received * 100 / total) : -1);
            _statusText.Text = _checkingText; // only the line: no disk read per frame
        }

        private void ShowStatus()
        {
            string installed = AddinUpdateState.InstalledVersion;
            _installedText.Text = AddinUpdateText.Installed(installed.Length > 0 ? installed : "-");

            string ready = AddinUpdateState.ReadyVersion;
            _installButton.Visibility = ready.Length > 0 ? System.Windows.Visibility.Visible : System.Windows.Visibility.Collapsed;
            // A check is refused while updates are turned off.
            bool off = _turnOff.IsChecked == true;
            _checkButton.IsEnabled = !_isChecking && !off;

            _statusText.Text =
                _isChecking ? _checkingText
                : ready.Length > 0 ? AddinUpdateText.Ready(ready)
                : off ? AddinUpdateText.TurnedOff
                : _checkResultText.Length > 0 ? _checkResultText
                : AddinUpdateText.Idle;
        }
    }
}
