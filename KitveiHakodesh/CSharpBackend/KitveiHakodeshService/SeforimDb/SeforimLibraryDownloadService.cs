using System.Threading.Channels;
using KitveiHakodesh.Core.SeforimLibraryDownload;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodeshService.SeforimDb;

/// <summary>
/// Transport over Core's <see cref="SeforimLibraryDownloader"/>: starts it when the app asks,
/// resumes it when the service starts with a download pending (the installer's checkbox, or a
/// run cut short by a shutdown), checks for library updates, streams progress, and restarts
/// the service once a new library file is in place so every reader re-resolves it.
///
/// The download policy — which release, resume, verify, unpack, where — is all Core's.
/// </summary>
public sealed class SeforimLibraryDownloadService(
    HttpClient http,
    IHostApplicationLifetime lifetime,
    ILogger<SeforimLibraryDownloadService> logger) : BackgroundService
{
    private readonly SeforimLibraryDownloader _downloader = new(http);
    private readonly List<Channel<bool>> _subscribers = new();
    private CancellationToken _stopping;

    /// <summary>A download is running; the service must not idle-stop under it (Http/OwnerWatcher).</summary>
    public bool IsBusy => _downloader.IsBusy || global::KitveiHakodesh.Core.SeforimDb.SeforimDbLibraryAutoUpdate.IsAnyUpdateRunning;

    public SeforimLibraryDownloadProgress Progress => _downloader.Progress;

    /// <summary>How often to ask whether an update check is due. Core decides whether one
    /// is (once a day); this only keeps a long-running service asking.</summary>
    private static readonly TimeSpan UpdateCheckPoll = TimeSpan.FromHours(6);

    /// <summary>Let start-up settle before the first update check competes for the disk.</summary>
    private static readonly TimeSpan UpdateStartupDelay = TimeSpan.FromMinutes(2);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _stopping = stoppingToken;
        _downloader.Changed += OnChanged;
        _downloader.Completed += OnCompleted;
        _downloader.CarryOverFailed += ex => logger.LogWarning(ex, "Could not carry user settings over to the downloaded library");
        await _downloader.WatchPendingFlagAsync(stoppingToken);

        try
        {
            await Task.Delay(UpdateStartupDelay, stoppingToken);
            while (!stoppingToken.IsCancellationRequested)
            {
                await _downloader.UpdateIfDueAsync(stoppingToken);
                await UpdateExtraLibrariesIfDueAsync(stoppingToken);
                await Task.Delay(UpdateCheckPoll, stoppingToken);
            }
        }
        catch (OperationCanceledException) { /* stopping */ }
    }

    /// <summary>The extra libraries the user turned automatic updates on for (Core decides what is due and
    /// starts the installs); one library's failure never stops the loop.</summary>
    private async Task UpdateExtraLibrariesIfDueAsync(CancellationToken ct)
    {
        try
        {
            foreach (string message in await global::KitveiHakodesh.Core.SeforimDb.SeforimDbLibraryAutoUpdate.RunDueAsync(ct))
                logger.LogInformation("Extra library: {Message}", message);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogError(ex, "Automatic update of the extra libraries failed");
        }
    }

    public override void Dispose()
    {
        _downloader.Dispose();
        base.Dispose();
    }

    /// <summary>Starts (or resumes) the download in the background. Returns at once.</summary>
    public void Start()
    {
        logger.LogInformation("Library download requested");
        _ = Task.Run(() => _downloader.StartAsync(_stopping));
    }

    /// <summary>Downloads the Talmud Bavli scans the reader asked for, in the background. Returns at once.</summary>
    public void StartTalmudPdfs()
    {
        logger.LogInformation("Talmud scans download requested");
        _ = Task.Run(() => _downloader.StartTalmudPdfsAsync(_stopping));
    }

    /// <summary>Installs a library the user downloaded by hand, in the background. Returns at once.</summary>
    public void Import(string pickedPath)
    {
        logger.LogInformation("Library import requested: {Path}", pickedPath);
        _ = Task.Run(() => _downloader.ImportAsync(pickedPath, _stopping));
    }

    /// <summary>The user's "check for a library update now" (own copy only).</summary>
    public Task<SeforimLibraryUpdateCheck> CheckForUpdateNowAsync() => _downloader.CheckForUpdateNowAsync(_stopping);

    public bool Cancel() => _downloader.Cancel();

    /// <summary>Stops a run in progress and waits for it to let go of its files. False when it
    /// is still running after a few seconds.</summary>
    public async Task<bool> CancelAndWaitAsync(CancellationToken ct)
    {
        if (!_downloader.IsBusy) return true;
        _downloader.Cancel();
        for (int waited = 0; _downloader.IsBusy && waited < 100; waited++)
            await Task.Delay(100, ct);
        return !_downloader.IsBusy;
    }

    /// <summary>The user deletes our library (settings page): a download or update of it stops first. When it is the one in
    /// use the files go at the next start, and the caller restarts the service. Error = why nothing was deleted: "in use"
    /// (something still holds its files) or "notes" (they could not be copied to the library read next).</summary>
    public async Task<(string? Error, bool NeedsRestart)> RemoveOwnLibraryAsync(CancellationToken ct)
    {
        // Also when nothing runs: a request waiting for the next start is dropped.
        _downloader.Cancel();
        if (!await CancelAndWaitAsync(ct)) return ("in use", false);
        if (SeforimLibraryDownloader.IsOwnLibraryInUse)
        {
            try
            {
                string? next = OwnSeforimLibrary.AskDeleteAtStart();
                logger.LogInformation("The downloaded library is deleted at the next start; then: {Next}", next ?? "none");
                return (null, true);
            }
            catch (Exception ex)
            {
                logger.LogError(ex, "The user's notes could not be carried over, so the downloaded library was not deleted");
                return ("notes", false);
            }
        }
        bool deleted = OwnSeforimLibrary.TryDelete();
        if (deleted) _downloader.ForgetLastRun();
        return (deleted ? null : "in use", false);
    }

    /// <summary>A snapshot now and one per change, until the client disconnects.</summary>
    public async Task StreamProgressAsync(Func<SeforimLibraryDownloadProgress, Task> emit, CancellationToken ct)
    {
        var changed = Channel.CreateBounded<bool>(new BoundedChannelOptions(1) { FullMode = BoundedChannelFullMode.DropWrite });
        lock (_subscribers) _subscribers.Add(changed);
        try
        {
            await emit(_downloader.Progress);
            while (true)
            {
                await changed.Reader.ReadAsync(ct);
                await emit(_downloader.Progress);
            }
        }
        catch (OperationCanceledException) { /* client left */ }
        catch (IOException) { /* client disconnected mid-stream */ }
        catch (ObjectDisposedException) { /* connection torn down under us */ }
        finally
        {
            lock (_subscribers) _subscribers.Remove(changed);
        }
    }

    private void OnChanged(SeforimLibraryDownloadProgress progress)
    {
        if (progress.Phase == SeforimLibraryDownloadPhase.Failed)
            logger.LogWarning("Library download failed: {Failure} {Detail}", progress.Failure, progress.Detail);
        lock (_subscribers)
            foreach (var subscriber in _subscribers) subscriber.Writer.TryWrite(true);
    }

    private void OnCompleted()
    {
        logger.LogInformation("New library downloaded; restarting to open it");
        // The same clean restart a DB switch uses (Common/DbChangeWatcher): the fresh process
        // resolves the new database. A short delay lets the Completed frame reach the apps first.
        _ = Task.Run(async () =>
        {
            await Task.Delay(1000);
            lifetime.StopApplication();
        });
    }
}
