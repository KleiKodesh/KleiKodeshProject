using System.Threading.Channels;
using KitveiHakodesh.Core.SemanticSearch;
using KitveiHakodeshService.SeforimDb;

namespace KitveiHakodeshService.SemanticSearch;

/// <summary>
/// Transport over Core's <see cref="SemanticSearchLibrary"/>: opens and warms the library's pack after start
/// (so the first search is instant), checks Pardes's pack list once a day and updates an installed pack in the
/// background, streams install progress. Every decision is Core's.
/// </summary>
public sealed class SemanticSearchService(HttpClient http, ILogger<SemanticSearchService> logger) : BackgroundService
{
    private readonly SemanticSearchLibrary _library = new(http);
    private readonly List<Channel<bool>> _subscribers = new();
    private CancellationToken _stopping;

    private static readonly TimeSpan StartupDelay = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan UpdatePoll = TimeSpan.FromHours(24);

    public SemanticSearchLibrary Library => _library;

    public bool IsBusy => Busy(_library.Progress) || Busy(_folderProgress);
    private static bool Busy(SemanticPackProgress? p) => p?.Phase is "listing" or "downloading" or "verifying" or "unpacking";

    // Install from a folder (Core SemanticFolderInstall): its progress takes the stream's place while it is the latest.
    private SemanticPackProgress? _folderProgress;
    private CancellationTokenSource? _folderCts;
    private Task? _folderTask;

    /// <summary>What the progress stream shows: the folder install while it runs or just ended, else the library's.</summary>
    public SemanticPackProgress Progress => _folderProgress ?? _library.Progress;

    public static string DbPath => SeforimDbLocator.Resolve() ?? "";

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _stopping = stoppingToken;
        _library.ProgressChanged += _ => { _folderProgress = null; Notify(); };
        try
        {
            await Task.Delay(StartupDelay, stoppingToken);
            string db = DbPath;
            if (db.Length > 0)
            {
                try { SemanticSearchLibrary.ApplyPendingFor(db); }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { logger.LogWarning("Staged semantic pack not put in place: {Message}", ex.Message); }
            }
            // (a pack, or a keyed vector set: Status says Ready when one serves the library)
            if (db.Length > 0 && _library.Status(db) is { } now && (now.Pack.Fits || now.Ready))
                await Task.Run(() => _library.Warm(db), stoppingToken);
            while (!stoppingToken.IsCancellationRequested)
            {
                try
                {
                    db = DbPath;
                    await _library.CheckForUpdatesAsync(stoppingToken, db);
                    var status = db.Length > 0 ? _library.Status(db) : null;
                    // Always up to date: a newer pack for an installed one updates by itself (our folder only). Otzaria's
                    // vectors as Otzaria does: only a set this app installed, and only once the library itself was updated
                    // (a model change of Otzaria's catalog waits for that, or for the user's click).
                    if (status != null && (SemanticSearchLibrary.IsOtzariaLibrary(db)
                            ? status.Pack.Installed && status.Pack.InstalledByApp
                                && OtzariaSemanticPack.InstalledVectors(db).Version < OtzariaSemanticPack.LibraryVersion(db)
                            : status.Pack.Fits && SemanticSearchLibrary.IsManaged(status.Pack, status.Folder))
                        && status.UpdateAvailable)
                        _library.StartInstall(db);
                }
                catch (Exception ex) when (IsCheckFailure(ex)) { logger.LogInformation("Semantic pack check failed: {Message}", ex.Message); }
                await Task.Delay(UpdatePoll, stoppingToken);
            }
        }
        catch (OperationCanceledException) { /* stopping */ }
    }

    public SemanticSearchStatus Status() => _library.Status(DbPath);

    public async Task<SemanticSearchStatus> CheckNowAsync()
    {
        try { await _library.CheckForUpdatesAsync(_stopping, DbPath); }
        catch (Exception ex) when (IsCheckFailure(ex)) { logger.LogInformation("Semantic pack check failed: {Message}", ex.Message); }
        return Status();
    }

    /// <summary>The network, or a release this version does not read.</summary>
    private static bool IsCheckFailure(Exception ex) => ex is HttpRequestException or InvalidDataException or System.Text.Json.JsonException;

    public SemanticSearchResult Search(SemanticSearchRequest request) => _library.Search(DbPath, request);

    public void StartInstall()
    {
        logger.LogInformation("Semantic pack download requested");
        _library.StartInstall(DbPath);
    }

    public void CancelInstall()
    {
        _library.CancelInstall();
        _folderCts?.Cancel();
    }

    /// <summary>The engine's check-only plan of a mirror folder (releases, size); nothing is written.</summary>
    public SemanticFolderPlan CheckFolder(string mirrorDir, CancellationToken ct)
    {
        _folderProgress = null;
        Notify();
        return SemanticFolderInstall.Check(DbPath, mirrorDir, ct: ct);
    }

    /// <summary>Starts the install from a mirror folder; progress arrives on the progress stream.</summary>
    public SemanticPackProgress StartFolderInstall(string mirrorDir)
    {
        lock (_subscribers)
        {
            if (_folderTask is { IsCompleted: false } || Busy(_library.Progress)) return Progress;
            logger.LogInformation("Semantic vectors install from a folder requested");
            _folderCts?.Dispose();
            _folderCts = CancellationTokenSource.CreateLinkedTokenSource(_stopping);
            var ct = _folderCts.Token;
            string db = DbPath;
            _folderProgress = new SemanticPackProgress { Phase = "listing", Tag = "folder" };
            // The keyed set being written is not searched until the install ends; the next search then opens the new one.
            _library.KeyedVectorsInstalling = true;
            _folderTask = Task.Run(() =>
            {
                try
                {
                    SemanticFolderInstall.Install(db, mirrorDir, p =>
                    {
                        _folderProgress = p;
                        if (p.Phase == "failed") logger.LogInformation("Semantic install from a folder failed: {Code} {Error}", p.ErrorCode, p.Error);
                        Notify();
                    }, ct);
                }
                finally { _library.KeyedVectorsInstalling = false; }
            });
        }
        return Progress;
    }

    public long Remove()
    {
        long freed = _library.Remove(DbPath);
        logger.LogInformation("Semantic pack removed, {Mb} MB freed", freed >> 20);
        return freed;
    }

    public Task<int> SendFeedbackAsync() =>
        _library.Feedback.SendAsync(http, typeof(SemanticSearchService).Assembly.GetName().Version?.ToString(),
            SemanticPackLocation.DbRelease(DbPath), _stopping);

    public Task DeleteFeedbackAsync() => _library.Feedback.DeleteSentAsync(http, _stopping);

    public async Task StreamProgressAsync(Func<SemanticPackProgress, Task> emit, CancellationToken ct)
    {
        var changed = Channel.CreateBounded<bool>(new BoundedChannelOptions(1) { FullMode = BoundedChannelFullMode.DropWrite });
        lock (_subscribers) _subscribers.Add(changed);
        try
        {
            await emit(Progress);
            while (true)
            {
                await changed.Reader.ReadAsync(ct);
                await emit(Progress);
            }
        }
        catch (OperationCanceledException) { /* client left */ }
        catch (IOException) { /* client disconnected */ }
        catch (ObjectDisposedException) { /* torn down */ }
        finally
        {
            lock (_subscribers) _subscribers.Remove(changed);
        }
    }

    private void Notify()
    {
        lock (_subscribers)
            foreach (var s in _subscribers) s.Writer.TryWrite(true);
    }

    public override void Dispose()
    {
        _folderCts?.Cancel();
        _library.Dispose();
        base.Dispose();
    }
}
