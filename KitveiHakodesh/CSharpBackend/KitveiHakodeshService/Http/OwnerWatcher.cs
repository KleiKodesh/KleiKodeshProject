using System.Collections.Concurrent;
using System.Diagnostics;
using KitveiHakodeshService.Catalog;
using KitveiHakodeshService.Hosting;
using KitveiHakodeshService.Ipc;
using KitveiHakodeshService.LocalFiles;
using KitveiHakodeshService.SeforimDb;

namespace KitveiHakodeshService.Http;

/// <summary>
/// The processes this service is running for. It lives exactly as long as someone uses it -
/// the console instance (dev, portable copy) and the installed Windows service alike. An idle
/// service with no program around is pure overhead, and every host restarts it on demand
/// (KitveiHakodeshServiceLauncher: users hold SERVICE_START), so it simply goes away:
///   • the spawner passes its PID in <c>KHS_OWNER_PID</c> (the dev server, or the first host);
///   • every host that uses this instance - including one that found it already running -
///     registers its PID (<c>registerOwner</c>) and releases it when its last window closes
///     (<c>releaseOwner</c>);
///   • <see cref="OwnerWatcher"/> checks every few seconds which owners are still alive (a host
///     that crashed never releases) and stops the service when none is left.
/// Never in the middle of long-running work - an index build (FTS, catalog, file index, user space folder indexes with their PDF page texts), an
/// update download: each would only restart from scratch on the
/// next start, so the stop waits until they are done. A service that never had an owner (started by the installer to build the
/// indexes) stops once it has been idle for <see cref="OwnerlessIdleLimit"/>. In service mode
/// stopping the data host stops the service (Hosting/UserSessionBinding); the SCM shows it
/// stopped and the next host to need it starts it again.
/// </summary>
public sealed class OwnerRegistry(
    IHostApplicationLifetime lifetime,
    FullTextSearchService fts,
    CatalogTocSearchService catalogToc,
    LocalFileIndexService localFiles,
    global::KitveiHakodesh.Core.UserSpace.UserSpaceFolderIndexes userSpaceFolderIndexes,
    KitveiHakodeshService.KitveiHakodesh.Updater updater,
    KitveiHakodeshService.SeforimDb.SeforimLibraryDownloadService libraryDownload,
    KitveiHakodeshService.SemanticSearch.SemanticSearchService semantic,
    ILogger<OwnerRegistry> logger)
{
    private static readonly TimeSpan OwnerlessIdleLimit = TimeSpan.FromMinutes(5);

    /// <summary>Just long enough for the reply to releaseOwner to go out before stopping. A host
    /// that starts afterwards simply starts the service again (user 2026-12-08: no keeping it
    /// alive for a quick reopen).</summary>
    private static readonly TimeSpan StopGrace = TimeSpan.FromSeconds(1);

    /// <summary>How often <see cref="StopIfUnowned"/> looks again while an update download runs, and how many times (about 15 minutes).</summary>
    private static readonly TimeSpan BusyRecheck = TimeSpan.FromSeconds(10);
    private const int BusyRecheckLimit = 90;

    /// <summary>pid -> process start time, so a recycled pid is not mistaken for the owner.</summary>
    private readonly ConcurrentDictionary<int, DateTime> _owners = new();
    private int _everHadOwner;

    public void Register(int pid)
    {
        if (pid <= 0) return;
        // Counted even when the process is already gone: a spawner that died before we got
        // here still means "stop when nobody is left", which the next poll then does.
        Interlocked.Exchange(ref _everHadOwner, 1);
        DateTime? started = StartTimeOf(pid);
        if (started is null) return;
        _owners[pid] = started.Value;
        Volatile.Write(ref _lastDeferral, null); // a later ownerless stretch reports its deferral afresh
        logger.LogInformation("Owner {Pid} registered ({Count} owner(s))", pid, _owners.Count);
        updater.RequestCheck();
    }

    /// <summary>The owner is going away; stops the service at once when it was the last one.</summary>
    public void Release(int pid)
    {
        _owners.TryRemove(pid, out _);
        logger.LogInformation("Owner {Pid} released ({Count} owner(s) left)", pid, _owners.Count);
        if (_owners.IsEmpty) StopSoon("the last owner released it");
    }

    /// <summary>
    /// A program that started this service only to ask it one thing (the Word add-in's weekly
    /// update check) says "I am done": stops the service when NO program owns it, even while a
    /// background index build runs. Without this such a start would leave the service up for as
    /// long as its indexes take, for a program that never uses them; an interrupted build
    /// simply restarts the next time a program really uses the service. Never while any owner is
    /// registered (a pane or another program is using it), and never while an update download
    /// runs: it looks again every <see cref="BusyRecheck"/> until the download ends (at most
    /// <see cref="BusyRecheckLimit"/> times, then the ordinary stop rules apply). Same short grace
    /// as <see cref="StopSoon"/>: a program that is just starting registers within it and keeps
    /// the service.
    /// </summary>
    public void StopIfUnowned()
    {
        if (!_owners.IsEmpty) return;
        _ = Task.Run(async () =>
        {
            try
            {
                await Task.Delay(StopGrace, lifetime.ApplicationStopping);
                for (int i = 0; i < BusyRecheckLimit && _owners.IsEmpty && updater.IsBusy; i++)
                    await Task.Delay(BusyRecheck, lifetime.ApplicationStopping);
            }
            catch (OperationCanceledException) { return; }   // the service is already stopping
            if (!_owners.IsEmpty || updater.IsBusy) return;
            logger.LogInformation("Stopping: it was started only for an update check and no program owns it");
            lifetime.StopApplication();
        });
    }

    /// <summary>Drops owners that have exited; stops the service when none is left (or, never
    /// having had one, once it has been idle long enough).</summary>
    public void PruneExited()
    {
        foreach (var (pid, started) in _owners)
        {
            DateTime? now = StartTimeOf(pid);
            if (now is null || now.Value != started)
            {
                _owners.TryRemove(pid, out _);
                logger.LogInformation("Owner {Pid} has exited", pid);
            }
        }
        if (!_owners.IsEmpty) return;
        if (Volatile.Read(ref _everHadOwner) == 1)
            StopSoon("no owner process is running any more");
        else if (WindowsServiceMode.IsWindowsService
                 && IdleMemoryTrimmer.SecondsSinceActivity >= OwnerlessIdleLimit.TotalSeconds)
            StopSoon($"no program has used it for {OwnerlessIdleLimit.TotalMinutes:N0} minutes");
    }

    /// <summary>The first background job a stop would cut short, or null. While one runs the
    /// stop is deferred; the watcher's next poll tries again.</summary>
    private string? BusyWith() =>
        fts.IsBusy ? "full-text index"
        : catalogToc.IsBusy ? "catalog index"
        : localFiles.IsBusy ? "local-file index"
        : userSpaceFolderIndexes.IsBusy ? "user space folder index"
        : updater.IsBusy ? "update check"
        : libraryDownload.IsBusy ? "library download"
        : semantic.IsBusy ? "semantic pack download"
        : null;

    /// <summary>The last deferral logged, so a long job is reported once, not every poll.</summary>
    private string? _lastDeferral;

    private void StopSoon(string why) =>
        _ = Task.Run(async () =>
        {
            await Task.Delay(StopGrace);
            if (!_owners.IsEmpty) return;
            // no program is left to search: the user's hbsearch does not wait for our long-running work below
            await global::KitveiHakodesh.Core.HebrewBooks.DtSearch.HebrewBooksDtSearchHost.StopOwnAsync();
            string? busy = BusyWith();
            if (busy is not null)
            {
                // Long-running work in progress; PruneExited retries on the next poll.
                if (Interlocked.Exchange(ref _lastDeferral, busy) != busy)
                    logger.LogInformation("Stop deferred: {Busy} is running", busy);
                return;
            }
            logger.LogInformation("Stopping: {Why}", why);
            lifetime.StopApplication();
        });

    /// <summary>The process's start time (tells a recycled pid apart), null when it is gone.
    /// A live process whose start time cannot be read (access refused) gets DateTime.MinValue:
    /// still alive, compared by pid alone - dropping it would stop the service under a host
    /// that is still running.</summary>
    private static DateTime? StartTimeOf(int pid)
    {
        Process process;
        try { process = Process.GetProcessById(pid); }
        catch { return null; } // not running
        using (process)
        {
            try { return process.HasExited ? null : process.StartTime; }
            catch { return DateTime.MinValue; }
        }
    }
}

/// <summary>
/// Polls the <see cref="OwnerRegistry"/> (see there). The spawner's <c>KHS_OWNER_PID</c> is the
/// first owner (console only); a console instance with no owner at all (someone ran the exe by
/// hand) is never stopped.
/// </summary>
public sealed class OwnerWatcher(OwnerRegistry owners, ILogger<OwnerWatcher> logger) : BackgroundService
{
    private static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        string? env = Environment.GetEnvironmentVariable("KHS_OWNER_PID");
        if (!string.IsNullOrWhiteSpace(env) && int.TryParse(env, out int spawner) && spawner > 0)
        {
            owners.Register(spawner);
            logger.LogInformation("Spawned by {Pid}; stopping when no owner is left", spawner);
        }

        while (!stoppingToken.IsCancellationRequested)
        {
            try { await Task.Delay(PollInterval, stoppingToken); }
            catch (OperationCanceledException) { return; }
            owners.PruneExited();
        }
    }
}
