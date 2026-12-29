using KitveiHakodesh.Core.Settings;
using KitveiHakodeshService.Ipc;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.Updates;

namespace KitveiHakodeshService.KitveiHakodesh;

/// <summary>
/// One update pass: is a newer release on GitHub, and if so, its installer on disk -
/// downloaded now, or reused when that exact file is already here. Launching it and the
/// weekly rhythm are <see cref="UpdaterService"/>'s.
///
/// The rules are the ones UpdateCheckerLib applied inside the hosts until the service took
/// this over: the installed version is the installer's own stamp (HKCU\SOFTWARE\KleiKodesh
/// Version - read through <see cref="UserProfile"/>, because this runs as SYSTEM serving the
/// logged-on user), the single AnyCPU installer asset, and the
/// "longer version string wins" comparison.
/// </summary>
public sealed class Updater(HttpClient http, ILogger<Updater> logger)
{
    /// <summary>One pass at a time: the weekly pass and a "check now" from the settings page
    /// must not download the same installer side by side.</summary>
    private readonly SemaphoreSlim passGate = new(1, 1);

    /// <summary>Set when an app registers with the service; <see cref="UpdaterService"/> then
    /// checks at once, besides its weekly pass. At most one request is pending.</summary>
    internal SemaphoreSlim CheckRequested { get; } = new(0, 1);

    public void RequestCheck()
    {
        try { CheckRequested.Release(); }
        catch (SemaphoreFullException) { /* one is already pending */ }
    }

    /// <summary>A check/download pass is running; the service must not stop under it
    /// (Http/OwnerWatcher).</summary>
    public bool IsBusy => passGate.CurrentCount == 0;

    // ── Download progress, pushed to the apps (updateProgressStream) ──────────────────────

    /// <summary>The release being downloaded now ("" when none) and its bytes so far.</summary>
    private string downloadingVersion = "";
    private long downloadReceived;
    private long downloadTotal;

    /// <summary>One wake-up channel per open stream; a change drops into each (at most one
    /// pending, so a slow client only ever skips to the latest snapshot).</summary>
    private readonly List<System.Threading.Channels.Channel<bool>> progressSubs = [];

    private UpdateProgressFrame ProgressSnapshot()
    {
        var ready = ReadyInstaller();
        return new UpdateProgressFrame
        {
            DownloadingVersion = Volatile.Read(ref downloadingVersion),
            Received = Interlocked.Read(ref downloadReceived),
            Total = Interlocked.Read(ref downloadTotal),
            ReadyVersion = ready?.Version ?? "",
        };
    }

    private void NotifyProgress()
    {
        lock (progressSubs)
            foreach (var ch in progressSubs) ch.Writer.TryWrite(true);
    }

    /// <summary>
    /// Pushes a snapshot now and on every change - download start, progress, finish (the update
    /// is then ready) - until the client leaves. Never ends on its own: an app keeps one open
    /// for its whole session, so a download the service starts later reaches it at once.
    /// </summary>
    public async Task StreamProgressAsync(Func<UpdateProgressFrame, Task> emit, CancellationToken ct)
    {
        var ch = System.Threading.Channels.Channel.CreateBounded<bool>(
            new System.Threading.Channels.BoundedChannelOptions(1)
            {
                FullMode = System.Threading.Channels.BoundedChannelFullMode.DropWrite,
            });
        lock (progressSubs) progressSubs.Add(ch);
        try
        {
            await emit(ProgressSnapshot());
            while (true)
            {
                await ch.Reader.ReadAsync(ct);
                await emit(ProgressSnapshot());
            }
        }
        catch (OperationCanceledException) { /* client left */ }
        catch (IOException) { /* client disconnected mid-stream */ }
        catch (ObjectDisposedException) { /* connection torn down under us */ }
        finally
        {
            lock (progressSubs) progressSubs.Remove(ch);
        }
    }

    /// <summary>Where installers are downloaded: beside the service, which the installer
    /// leaves alone on update.</summary>
    public static string DownloadFolder => Path.Combine(global::KitveiHakodesh.Core.Common.AppFileLocator.DataRoot, "updates");

    /// <summary>
    /// The downloaded installer of the newest release that is newer than the installed version,
    /// or null. Read from disk every time (downloads land complete - a partial one stays
    /// ".part"), so it survives service restarts and needs no state. Null while automatic
    /// updates are turned off, so a user who turned them off is not asked - unless the user
    /// asked for it (check now / install): <paramref name="userAsked"/>.
    /// </summary>
    public static (string Path, string Version)? ReadyInstaller(bool userAsked = false)
    {
        if (!userAsked && AppSettingsRegistry.GetTurnOffUpdates()) return null;
        return global::KitveiHakodesh.Core.Updates.UpdateInstallers.ReadyInstaller(DownloadFolder, InstalledVersion());
    }

    /// <summary>How long an install waits for the Word add-in's own check or download (its limit is the same).</summary>
    private static readonly TimeSpan AddinWaitLimit = TimeSpan.FromMinutes(15);

    private readonly Lock installGate = new();
    private Task<string?>? runningInstall;
    /// <summary>The apps still there waiting for <see cref="runningInstall"/>.</summary>
    private int waitingClients;
    /// <summary>Cancelled when the user would not wait for the check or download of <see cref="runningInstall"/>.</summary>
    private CancellationTokenSource? installWithoutWaiting;

    /// <summary>
    /// "Install the downloaded version now": the running install stops looking for (or downloading) an
    /// even newer release and starts the installer that is already here. Nothing when none runs.
    /// </summary>
    public void InstallWithoutWaiting()
    {
        // CancelAsync: what the cancel sets off (the installer starting) must not run inside the lock.
        lock (installGate) _ = installWithoutWaiting?.CancelAsync();
    }

    /// <summary>
    /// The user's "install now": checks for an even newer release first (downloading it, so this can
    /// take minutes), then starts the newest installer on disk. A failed check (offline) starts the one
    /// already here. Null on success, the reason otherwise. A second click, from any button or
    /// window, joins the install that is running, so the installer opens once.
    /// <paramref name="clientGone"/> completes when the asking app is gone (null: not known). With
    /// every asking app gone the download still finishes, ready for next time, but no installer opens.
    /// </summary>
    public async Task<string?> InstallAsync(Func<CancellationToken, Task>? clientGone, CancellationToken ct)
    {
        Task<string?> install;
        lock (installGate)
        {
            waitingClients++;
            if (runningInstall is null || runningInstall.IsCompleted) runningInstall = CheckAndLaunchAsync(ct);
            install = runningInstall;
        }

        bool left = false;
        void Leave()
        {
            lock (installGate)
            {
                if (left) return;
                left = true;
                waitingClients--;
            }
        }
        using var answered = CancellationTokenSource.CreateLinkedTokenSource(ct);
        async Task LeaveWhenGoneAsync()
        {
            if (clientGone is null) return;
            await clientGone(answered.Token);
            if (!answered.IsCancellationRequested) Leave();
        }
        Task watch = LeaveWhenGoneAsync();
        try { return await install; }
        finally
        {
            answered.Cancel();
            await watch;
            Leave();
        }
    }

    private async Task<string?> CheckAndLaunchAsync(CancellationToken ct)
    {
        using (var noWait = CancellationTokenSource.CreateLinkedTokenSource(ct))
        {
            lock (installGate) installWithoutWaiting = noWait;
            try { await FindOrDownloadNewerInstallerAsync(noWait.Token, waitForAddin: true); }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                if (noWait.IsCancellationRequested) logger.LogInformation("Installing the downloaded version without waiting for a newer one");
                else logger.LogWarning(ex, "Update check before installing failed");
            }
            finally { lock (installGate) installWithoutWaiting = null; }
        }
        ct.ThrowIfCancellationRequested();
        lock (installGate)
        {
            if (waitingClients == 0)
            {
                runningInstall = null; // a click from here on starts afresh
                logger.LogInformation("Installer not started: the app that asked for it was closed");
                return "the app was closed before the installer could start";
            }
        }
        var ready = ReadyInstaller(userAsked: true);
        if (ready is null) return "no update is ready";
        // No arguments, ever: the installer is a release of its own (a flag it does not
        // know has wedged updates before). It asks to close Word and the app itself.
        Hosting.UserSessionProcess.Launch(ready.Value.Path);
        return null;
    }

    /// <summary>The installer's own stamp; null when this is not an installed copy.</summary>
    public static string? InstalledVersion() =>
        global::KitveiHakodesh.Core.Updates.UpdateInstallers.InstalledVersion(UserProfile.Hive);

    /// <summary>
    /// The installer of a release newer than the installed one, on disk and complete; null
    /// when there is nothing newer (or no usable asset). Throws when GitHub or the download
    /// fails - the caller logs it and tries again next week. While the Word add-in checks or
    /// downloads: throws, or with <paramref name="waitForAddin"/> waits for it, showing its
    /// progress as ours (the user asked: an install, a check now).
    /// </summary>
    public async Task<string?> FindOrDownloadNewerInstallerAsync(CancellationToken ct, bool waitForAddin = false)
    {
        await passGate.WaitAsync(ct);
        // The lock across processes: the Word add-in has its own updater writing to the same
        // folder (it updates also without this service). While it holds the lock, skip (or wait); its
        // download lands here too and ReadyInstaller picks it up.
        FileStream? crossProcess = null;
        try
        {
            crossProcess = waitForAddin
                ? await UpdateInstallers.WaitForDownloadLockAsync(DownloadFolder, AddinWaitLimit, ShowDownload, ct)
                : UpdateInstallers.TryTakeDownloadLock(DownloadFolder);
            if (crossProcess is null)
                throw new IOException("the Word add-in is checking for updates right now");
            ShowDownload("", 0, 0); // the add-in's download, if one was shown, is over
            UpdateInstallers.DeletePartials(DownloadFolder);
            return await FindOrDownloadNewerInstallerUnguardedAsync(ct);
        }
        finally
        {
            crossProcess?.Dispose();
            ShowDownload("", 0, 0, notify: false);
            passGate.Release();
            // Download over (or reused / nothing newer / failed): the apps see the ready
            // update, or the bar disappear, right now.
            NotifyProgress();
        }
    }

    /// <summary>Sets what the apps show as downloading ("" for nothing) and pushes it when it changed.</summary>
    private void ShowDownload(string version, long received, long total) => ShowDownload(version, received, total, notify: true);

    private void ShowDownload(string version, long received, long total, bool notify)
    {
        bool changed = Volatile.Read(ref downloadingVersion) != version || Interlocked.Read(ref downloadReceived) != received;
        Interlocked.Exchange(ref downloadTotal, Math.Max(total, 0));
        Interlocked.Exchange(ref downloadReceived, received);
        Volatile.Write(ref downloadingVersion, version);
        if (notify && changed) NotifyProgress();
    }

    private async Task<string?> FindOrDownloadNewerInstallerUnguardedAsync(CancellationToken ct)
    {
        string? installed = InstalledVersion();
        if (string.IsNullOrEmpty(installed)) return null;
        DeleteInstallersNotNewerThan(installed);

        // Tag from the github.com redirect, files checked against the release's SHA256SUMS;
        // the GitHub API only as fallback (Core's OurReleaseFiles).
        OurRelease release = await OurReleaseFiles.ReadAsync(http, null, m => logger.LogInformation("Update check: {Path}", m), ct)
            ?? throw new HttpRequestException("no published release (404)");
        if (string.IsNullOrEmpty(release.Tag) || CompareVersions(release.Tag, installed) <= 0)
        {
            logger.LogInformation("Update check: {Latest} is not newer than installed {Installed}", release.Tag, installed);
            return null;
        }

        // One installer since 2026-10-11: AnyCPU, no platform suffix.
        string assetName = "KleiKodeshSetup-" + release.Tag + ".exe";
        OurReleaseFile? asset = await OurReleaseFiles.FileWithSizeAsync(http, release, assetName, ct);
        if (asset is null)
        {
            logger.LogWarning("Update {Version}: no installer with a known sha256 in the release", release.Tag);
            return null;
        }

        Directory.CreateDirectory(DownloadFolder);
        string target = Path.Combine(DownloadFolder, asset.Name);

        // Already downloaded on an earlier pass (e.g. the user closed the installer last week):
        // reused only when its sha256 is the published one.
        if (OurReleaseFiles.FileMatches(target, asset))
        {
            logger.LogInformation("Update {Version}: installer already downloaded (sha256 checked)", release.Tag);
            DeleteOtherInstallers(keep: target);
            return target;
        }

        logger.LogInformation("Update {Version}: downloading {Asset} ({Size} bytes)", release.Tag, asset.Name, asset.Size);
        string partial = UpdateInstallers.PartialPath(target, asset.Size);
        // The client's timeout only covers the headers once the body is streamed; a stalled
        // connection must not hang the pass until the service stops.
        using var downloadTimeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        downloadTimeout.CancelAfter(TimeSpan.FromMinutes(60));
        ct = downloadTimeout.Token;
        try
        {
            Volatile.Write(ref downloadingVersion, release.Tag);
            long lastNotify = 0;
            await OurReleaseFiles.DownloadCheckedAsync(http, asset, partial, (received, total) =>
            {
                Interlocked.Exchange(ref downloadTotal, Math.Max(total, 0));
                Interlocked.Exchange(ref downloadReceived, received);
                long now = Environment.TickCount64;
                // At most every 250 ms - a frame per buffer would flood the apps.
                if (received == 0 || now - lastNotify >= 250)
                {
                    lastNotify = now;
                    NotifyProgress();
                }
            }, ct);
            logger.LogInformation("Update {Version}: downloaded, size and sha256 checked", release.Tag);
            File.Move(partial, target, overwrite: true);
            // Only now: a failed download must leave the older ready installer installable.
            DeleteOtherInstallers(keep: target);
            return target;
        }
        finally
        {
            try { if (File.Exists(partial)) File.Delete(partial); } catch { /* next pass retries */ }
        }
    }

    /// <summary>Installers of the version already installed (or older) are done with:
    /// about 100 MB each, they would otherwise sit here until the next release.</summary>
    private static void DeleteInstallersNotNewerThan(string installed)
    {
        if (!Directory.Exists(DownloadFolder)) return;
        foreach (string file in Directory.EnumerateFiles(DownloadFolder, "KleiKodeshSetup-*.exe"))
        {
            // "KleiKodeshSetup-v8.7.3.exe" -> "v8.7.3" (an older "-x64" / "-x86" suffix is cut too)
            string tag = Path.GetFileNameWithoutExtension(file).Substring("KleiKodeshSetup-".Length);
            int variantDash = tag.IndexOf('-');
            if (variantDash > 0) tag = tag.Substring(0, variantDash);
            if (CompareVersions(tag, installed) > 0) continue;
            try { File.Delete(file); } catch { /* locked by a running installer - next pass */ }
        }
    }

    /// <summary>Old downloads are dead weight once a newer release exists.</summary>
    private static void DeleteOtherInstallers(string keep)
    {
        foreach (string file in Directory.EnumerateFiles(DownloadFolder, "KleiKodeshSetup-*.exe"))
        {
            if (string.Equals(file, keep, StringComparison.OrdinalIgnoreCase)) continue;
            try { File.Delete(file); } catch { /* locked by a running installer - next pass */ }
        }
    }

    /// <summary>Orders two version strings (the rule lives in Core, shared with the Word add-in).</summary>
    public static int CompareVersions(string? candidate, string? installed) =>
        global::KitveiHakodesh.Core.Updates.UpdateInstallers.CompareVersions(candidate, installed);
}
