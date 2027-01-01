using System;
using System.Globalization;
using System.IO;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.Settings;
using KitveiHakodesh.Core.TalmudPdf;

namespace KitveiHakodesh.Core.SeforimLibraryDownload
{
    /// <summary>
    /// Gets Otzaria's library onto this machine when the user asks for it, and keeps the copy it
    /// downloaded up to date. The entry point every host uses; the jobs themselves are
    /// <see cref="SeforimLibraryFullDownload"/> and <see cref="SeforimLibraryPatchUpdate"/>.
    ///
    /// INSTALL. <see cref="StartAsync"/> when the user asks. The request is persisted in
    /// <see cref="SeforimLibraryDownloadPendingFlag"/>, so a download cut short by a shutdown
    /// carries on from its bytes on disk the next time any host runs
    /// (<see cref="WatchPendingFlagAsync"/>). Another library in use (Otzaria's, Zayit's, a picked
    /// file) stays in use until the download is whole; then ours becomes the user's choice.
    ///
    /// UPDATE. <see cref="UpdateIfDueAsync"/>, at most once a day, and only for the library
    /// this app downloaded and is using — never Otzaria's or Zayit's own copy, which their apps
    /// update. Patches apply in place; when no patch route exists the whole library downloads
    /// to a staged file that <see cref="SeforimLibraryStagedDatabase"/> swaps in at the next start.
    ///
    /// TALMUD SCANS. When no Talmud Bavli scans are found (Otzaria's, beside its library, are used
    /// wherever that library is) the reader asks for them (<see cref="StartTalmudPdfsAsync"/>, from
    /// the book view), they download beside the app, and once there <see cref="UpdateIfDueAsync"/>
    /// keeps that copy up to date once a day (<see cref="TalmudBavliPdfDownload"/>).
    ///
    /// One run at a time per process.
    /// </summary>
    public sealed class SeforimLibraryDownloader : IDisposable
    {
        private static readonly TimeSpan UpdateCheckInterval = TimeSpan.FromDays(1);

        private readonly SeforimLibraryFullDownload _fullDownload;
        private readonly SeforimLibraryPatchUpdate _patchUpdate;
        private readonly TalmudBavliPdfDownload _talmudPdfs;
        private readonly SeforimLibraryDownloadProgressReporter _progress = new SeforimLibraryDownloadProgressReporter();
        private readonly object _gate = new object();

        private CancellationTokenSource? _running;
        private RegistryValueWatcher? _pendingFlagWatcher;

        public SeforimLibraryDownloader(HttpClient http)
        {
            _fullDownload = new SeforimLibraryFullDownload(http);
            _patchUpdate = new SeforimLibraryPatchUpdate(http);
            _talmudPdfs = new TalmudBavliPdfDownload(http);
            _progress.Changed += () => Changed?.Invoke(Progress);
        }

        /// <summary>Raised on every phase change and, throttled, as bytes move. Handlers must be quick.</summary>
        public event Action<SeforimLibraryDownloadProgress>? Changed;

        /// <summary>
        /// Raised when a new library file is in place or staged. The host must re-resolve the
        /// library — the service restarts, which also swaps in a staged file. Not raised for a
        /// patch: that changes the open database in place, and the index watcher picks it up.
        /// </summary>
        public event Action? Completed;

        /// <summary>Raised when the user's notes could not be copied into the downloaded library. The switch goes on; the old file keeps them.</summary>
        public event Action<Exception>? CarryOverFailed;

        /// <summary>A copy of the current state.</summary>
        public SeforimLibraryDownloadProgress Progress
        {
            get
            {
                var snapshot = _progress.Snapshot();
                snapshot.Pending = SeforimLibraryDownloadPendingFlag.IsSet;
                snapshot.Running = IsBusy;
                return snapshot;
            }
        }

        /// <summary>True while a run is executing — a host must not shut down under it.</summary>
        public bool IsBusy { get { lock (_gate) return _running != null; } }

        // ── Install ─────────────────────────────────────────────────────────────────

        /// <summary>Records the user's request and runs it. Returns at once when a run is already going.</summary>
        public Task StartAsync(CancellationToken hostStopping)
        {
            // Ours is already the one in use: it has its own updates, and downloading it again would
            // end by moving a file over one that is open.
            if (IsOwnLibraryInUse)
            {
                SeforimLibraryDownloadPendingFlag.Clear();
                return Task.CompletedTask;
            }
            SeforimLibraryDownloadPendingFlag.Set();
            return RunExclusiveAsync(InstallAsync, hostStopping, isInstall: true);
        }

        /// <summary>
        /// Resumes now if a download is pending, and again whenever the pending flag is set
        /// from outside this process — the installer's checkbox, written while the service is
        /// already running. The flag shares the Database registry key with the DB path; that
        /// watcher compares resolved paths, so setting the flag never restarts anything.
        /// </summary>
        public Task WatchPendingFlagAsync(CancellationToken hostStopping)
        {
            _pendingFlagWatcher ??= new RegistryValueWatcher(
                SeforimDbPathResolver.RegistryKeyPath,
                () => _ = ResumeIfPendingAsync(hostStopping),
                "khs-library-download-watch");
            _pendingFlagWatcher.Start();
            return ResumeIfPendingAsync(hostStopping);
        }

        private Task ResumeIfPendingAsync(CancellationToken hostStopping)
        {
            if (!SeforimLibraryDownloadPendingFlag.IsSet) return Task.CompletedTask;
            if (IsOwnLibraryInUse)
            {
                // Finished last time but stopped before clearing the flag.
                SeforimLibraryDownloadPendingFlag.Clear();
                return Task.CompletedTask;
            }
            return RunExclusiveAsync(InstallAsync, hostStopping, isInstall: true);
        }

        /// <summary>How long the apps have to hear that the library is there before the switch to it restarts the service.</summary>
        private static readonly TimeSpan SwitchNotice = TimeSpan.FromSeconds(1);

        private async Task InstallAsync(CancellationToken cancellationToken)
        {
            string ours = SeforimLibraryDownloadLocations.DatabasePath;
            OwnSeforimLibrary.ForgetMissingChoice();
            _progress.SetReplacedPath(SeforimDbPathResolver.Resolve().Path ?? "");
            // Ours can be on disk already while another library is in use (downloaded earlier, or the service stopped
            // just before the switch): only whole files get that name, and its daily update brings it up to date.
            if (File.Exists(ours) || await _fullDownload.RunAsync(ours, _progress, cancellationToken).ConfigureAwait(false))
            {
                // Asked again: another library can have come, or gone, during the download.
                bool replaces = !IsOwnLibraryInUse;
                _progress.SetReplacedPath(replaces ? SeforimDbPathResolver.Resolve().Path ?? "" : "");
                _progress.Phase(SeforimLibraryDownloadPhase.Completed);
                if (replaces)
                {
                    // Saving the choice restarts the service at once (the registry watcher): the apps hear of it first.
                    // Another library chosen meanwhile cancels this run, and then it stays the choice.
                    await Task.Delay(SwitchNotice, cancellationToken).ConfigureAwait(false);
                    SeforimDbLibrarySwitcher.SwitchTo(ours, onCarryOverFailed: ex => CarryOverFailed?.Invoke(ex), cancel: cancellationToken);
                }
                // After the switch: a stop before it leaves the request, and the next start finishes it.
                SeforimLibraryDownloadPendingFlag.Clear();
                Completed?.Invoke();
                return;
            }
            // A failure retrying cannot fix (no release, no space, bad bytes) drops the request:
            // otherwise every service start — and every write to the Database registry key the
            // flag watcher sees — would silently fetch gigabytes again. The user asks again.
            SeforimLibraryDownloadPendingFlag.Clear();
        }

        // -- Import ---------------------------------------------------------------------

        /// <summary>
        /// Installs a library the user downloaded by hand (<see cref="SeforimLibraryArchiveImport"/>):
        /// any file of it - the .zst, one of its parts, or the parts' manifest. Progress and the
        /// end are reported exactly like a download. Over our own copy while it is open, the new
        /// file is staged and swapped in at the next start. Returns at once when a run is going.
        /// </summary>
        public Task ImportAsync(string pickedPath, CancellationToken hostStopping) =>
            RunExclusiveAsync(async ct =>
            {
                string destination = IsOwnLibraryInUse ? SeforimLibraryDownloadLocations.StagedPath : SeforimLibraryDownloadLocations.DatabasePath;
                if (!await SeforimLibraryArchiveImport.RunAsync(pickedPath, destination, _progress, ct).ConfigureAwait(false)) return;
                SeforimLibraryDownloadPendingFlag.Clear(); // a pending download is answered
                _progress.Phase(SeforimLibraryDownloadPhase.Completed);
                Completed?.Invoke();
            }, hostStopping);

        /// <summary>
        /// Stops the run and drops the request. The bytes already fetched stay on disk, so asking
        /// again later resumes rather than restarts.
        /// </summary>
        public bool Cancel()
        {
            SeforimLibraryDownloadPendingFlag.Clear();
            lock (_gate)
            {
                if (_running == null) return false;
                try { _running.Cancel(); } catch (ObjectDisposedException) { }
                return true;
            }
        }

        /// <summary>Our library was deleted: how its last download ended says nothing any more.</summary>
        public void ForgetLastRun()
        {
            if (IsBusy) return;
            _progress.SetReplacedPath("");
            _progress.Phase(SeforimLibraryDownloadPhase.Idle);
        }

        // ── Update ──────────────────────────────────────────────────────────────────

        /// <summary>Updates the library this app downloaded, when it is the one in use and a day
        /// has passed since the last check; then the Talmud scans this app downloaded beside
        /// itself, on their own daily check. A no-op otherwise, and while another run is going.</summary>
        public Task UpdateIfDueAsync(CancellationToken hostStopping)
        {
            if (AppSettingsRegistry.GetTurnOffLibraryUpdates()) return Task.CompletedTask;
            string? inUse = SeforimDbPathResolver.Resolve().Path;
            bool own = IsOwnLibraryInUse;
            string ours = SeforimLibraryDownloadLocations.DatabasePath;
            bool updateDue = own
                && !SeforimLibraryStagedDatabase.Exists // a newer one is already waiting
                && DateTime.UtcNow - LastUpdateCheck() >= UpdateCheckInterval;
            bool talmudDue = Directory.Exists(TalmudBavliPdfDownload.AppFolder)
                && DateTime.UtcNow - LastStamp(TalmudPdfsCheckedValue) >= UpdateCheckInterval;
            if (!updateDue && !talmudDue) return Task.CompletedTask;
            return RunExclusiveAsync(async ct =>
            {
                if (updateDue)
                {
                    await UpdateAsync(ours, ct).ConfigureAwait(false);
                    // A new library makes the page restart the service: the scans wait for that start.
                    if (_progress.Snapshot().Phase == SeforimLibraryDownloadPhase.Completed) return;
                }
                if (talmudDue)
                {
                    await FetchTalmudPdfsAsync(ct).ConfigureAwait(false);
                    Stamp(TalmudPdfsCheckedValue);
                }
            }, hostStopping);
        }

        /// <summary>How long "check now" waits for the update to decide before answering Updating.</summary>
        private static readonly TimeSpan DecisionWait = TimeSpan.FromSeconds(10);

        /// <summary>
        /// The user's "check now": same update as <see cref="UpdateIfDueAsync"/> but without the daily
        /// interval and the turned-off switch. Returns once the check has decided; a whole-library
        /// download that follows keeps running in the background and reports on the progress stream.
        /// </summary>
        public async Task<SeforimLibraryUpdateCheck> CheckForUpdateNowAsync(CancellationToken hostStopping)
        {
            if (!IsOwnLibraryInUse) return SeforimLibraryUpdateCheck.NotOwnLibrary;
            if (SeforimLibraryStagedDatabase.Exists) return SeforimLibraryUpdateCheck.WaitingForRestart;

            var decided = new TaskCompletionSource<SeforimLibraryUpdateOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
            bool started = false;
            Task run = RunExclusiveAsync(ct =>
            {
                started = true;
                return UpdateAsync(SeforimLibraryDownloadLocations.DatabasePath, ct, decided);
            }, hostStopping);

            // Patches download and apply before the outcome is known; past this wait the update is
            // evidently working, and the progress stream carries the rest.
            Task first = await Task.WhenAny(decided.Task, run, Task.Delay(DecisionWait, CancellationToken.None)).ConfigureAwait(false);
            if (decided.Task.IsCompleted) return Map(decided.Task.Result);
            if (first == run) return started ? SeforimLibraryUpdateCheck.Failed : SeforimLibraryUpdateCheck.Busy;
            return SeforimLibraryUpdateCheck.Updating;

            static SeforimLibraryUpdateCheck Map(SeforimLibraryUpdateOutcome outcome) => outcome switch
            {
                SeforimLibraryUpdateOutcome.UpToDate => SeforimLibraryUpdateCheck.UpToDate,
                SeforimLibraryUpdateOutcome.Unversioned => SeforimLibraryUpdateCheck.Unversioned,
                _ => SeforimLibraryUpdateCheck.Updating,
            };
        }

        /// <summary>True when the library in use is the copy this app downloaded (not Otzaria's or Zayit's).</summary>
        public static bool IsOwnLibraryInUse
        {
            get
            {
                string? inUse = SeforimDbPathResolver.Resolve().Path;
                return inUse != null && string.Equals(Path.GetFullPath(inUse), SeforimLibraryDownloadLocations.DatabasePath, StringComparison.OrdinalIgnoreCase);
            }
        }

        private async Task UpdateAsync(string dbPath, CancellationToken cancellationToken, TaskCompletionSource<SeforimLibraryUpdateOutcome>? decided = null)
        {
            var outcome = await _patchUpdate.RunAsync(dbPath, _progress, cancellationToken).ConfigureAwait(false);
            decided?.TrySetResult(outcome);
            if (outcome == SeforimLibraryUpdateOutcome.NeedsFullDownload)
            {
                if (!await _fullDownload.RunAsync(SeforimLibraryDownloadLocations.StagedPath, _progress, cancellationToken).ConfigureAwait(false))
                    return;
                RecordUpdateCheck();
                _progress.Phase(SeforimLibraryDownloadPhase.Completed);
                Completed?.Invoke();
                return;
            }
            RecordUpdateCheck();
            if (outcome == SeforimLibraryUpdateOutcome.Patched)
            {
                // Patched in place: the host's open connections and caches still hold the old
                // release, so it re-resolves exactly as after a new file.
                _progress.Phase(SeforimLibraryDownloadPhase.Completed);
                Completed?.Invoke();
                return;
            }
            _progress.Phase(SeforimLibraryDownloadPhase.Idle);
        }

        // -- Talmud scans ---------------------------------------------------------------

        /// <summary>The scans beside the app (<see cref="TalmudBavliPdfDownload.AppFolder"/>), never in the run that completes a library
        /// (the service restarts then): their failure is reported as its own (the library stays in use) and retried next day.
        /// Ends Idle when anything ran: Completed again would make the page restart the service twice.</summary>
        private async Task FetchTalmudPdfsAsync(CancellationToken cancellationToken)
        {
            try
            {
                if (await _talmudPdfs.RunAsync(_progress, cancellationToken).ConfigureAwait(false))
                    _progress.Phase(SeforimLibraryDownloadPhase.Idle);
            }
            catch (OperationCanceledException) { throw; }
            catch (Exception ex)
            {
                _progress.Fail(SeforimLibraryDownloadFailure.TalmudPdfs, ex.ToString());
            }
        }

        /// <summary>The reader asked for the Talmud scans (a tractate with none on disk): they download
        /// beside the app, on the progress stream. A no-op while another run is going.</summary>
        public Task StartTalmudPdfsAsync(CancellationToken hostStopping)
        {
            return RunExclusiveAsync(async ct =>
            {
                await FetchTalmudPdfsAsync(ct).ConfigureAwait(false);
                Stamp(TalmudPdfsCheckedValue);
            }, hostStopping);
        }

        private const string TalmudPdfsCheckedValue = "TalmudPdfsCheckedUtc";

        private static DateTime LastUpdateCheck() => LastStamp("LibraryUpdateCheckedUtc");

        private static void RecordUpdateCheck() => Stamp("LibraryUpdateCheckedUtc");

        private static DateTime LastStamp(string valueName)
        {
            string stamp = AppSettingsRegistry.Get("KitveiHakodesh", "Database", valueName, "");
            return DateTime.TryParse(stamp, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var when)
                ? when
                : DateTime.MinValue;
        }

        private static void Stamp(string valueName) =>
            AppSettingsRegistry.Set("KitveiHakodesh", "Database", valueName, DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture));

        // ── One run at a time ───────────────────────────────────────────────────────

        /// <summary>Any other run than an install looks, when it ends, whether the library was asked for meanwhile.</summary>
        private async Task RunExclusiveAsync(Func<CancellationToken, Task> run, CancellationToken hostStopping, bool isInstall = false)
        {
            CancellationTokenSource cancellation;
            lock (_gate)
            {
                if (_running != null) return;
                cancellation = _running = CancellationTokenSource.CreateLinkedTokenSource(hostStopping);
            }

            _progress.SetReplacedPath(""); // an earlier install's: this run may be another kind
            try
            {
                await run(cancellation.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (hostStopping.IsCancellationRequested)
            {
                // The host is stopping; the pending flag stays and the next start resumes.
            }
            catch (OperationCanceledException)
            {
                _progress.Fail(SeforimLibraryDownloadFailure.Cancelled, null);
            }
            catch (HttpRequestException ex)
            {
                _progress.Fail(SeforimLibraryDownloadFailure.Network, ex.ToString());
            }
            catch (Exception ex) when (ex is InvalidDataException or SeforimLibraryArchiveException)
            {
                _progress.Fail(SeforimLibraryDownloadFailure.CorruptArchive, ex.ToString());
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or Microsoft.Data.Sqlite.SqliteException)
            {
                _progress.Fail(SeforimLibraryDownloadFailure.DiskError, ex.ToString());
            }
            catch (Exception ex)
            {
                // Anything else (a proxy's HTML for JSON, a malformed resume record) must end
                // this run, not escape: the host awaits some runs directly, and an exception
                // out of a hosted service stops the whole host.
                _progress.Fail(SeforimLibraryDownloadFailure.Unexpected, ex.ToString());
            }
            finally
            {
                lock (_gate) _running = null;
                cancellation.Dispose();
                _progress.Notify();
            }
            if (!isInstall && !hostStopping.IsCancellationRequested) _ = ResumeIfPendingAsync(hostStopping);
        }

        public void Dispose() => _pendingFlagWatcher?.Dispose();
    }
}
