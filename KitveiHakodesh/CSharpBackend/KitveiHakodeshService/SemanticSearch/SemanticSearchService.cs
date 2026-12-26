using System.Threading.Channels;
using KitveiHakodesh.Core.SemanticSearch;
using KitveiHakodeshService.SeforimDb;

namespace KitveiHakodeshService.SemanticSearch;

/// <summary>
/// Transport over Core's <see cref="SemanticSearchLibrary"/>: opens and warms the library's pack after start
/// (so the first search is instant), checks for a newer pack once a day, and soon after the library itself changed (Otzaria's
/// vectors are of one library version), updates an installed pack in the background, streams install progress. Every decision is Core's.
/// </summary>
public sealed class SemanticSearchService(HttpClient http, ILogger<SemanticSearchService> logger) : BackgroundService
{
    private readonly SemanticSearchLibrary _library = new(http);
    private readonly List<Channel<bool>> _subscribers = new(); // locked only to list or signal them: nothing is called under it
    private CancellationToken _stopping;

    internal TimeSpan StartupDelay { get; init; } = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan UpdatePoll = TimeSpan.FromHours(24);
    /// <summary>How often the open library is looked at for a new version (one small read).</summary>
    internal TimeSpan LibraryPoll { get; init; } = TimeSpan.FromMinutes(5);
    /// <summary>The open library's file, "" when there is none (a test gives its own).</summary>
    internal Func<string> FindLibrary { get; init; } = () => SeforimDbLocator.Resolve() ?? "";

    public SemanticSearchLibrary Library => _library;

    public bool IsBusy => Busy(_library.Progress) || Busy(_folderProgress);
    private static bool Busy(SemanticPackProgress? p) => p?.Phase is "listing" or "downloading" or "verifying" or "unpacking";

    // Install from a folder (Core SemanticVectorsInstall): its progress takes the stream's place while it is the latest.
    private SemanticPackProgress? _folderProgress;
    private CancellationTokenSource? _folderCts;
    private Task? _folderTask;
    private readonly object _folderLock = new(); // one folder install at a time; the library is called under it, and never takes it
    private volatile bool _folderCancelled; // by the user (a service that stops keeps what was downloaded)

    /// <summary>What the progress stream shows: the folder install while it runs or just ended, else the library's.</summary>
    public SemanticPackProgress Progress => _folderProgress ?? _library.Progress;

    private string DbPath => FindLibrary();

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _stopping = stoppingToken;
        _library.ProgressChanged += _ => { _folderProgress = null; Notify(); };
        try
        {
            await Task.Delay(StartupDelay, stoppingToken);
            await StepAsync("start", StartAsyncOnce);
            while (true)
            {
                await StepAsync("check", CheckOnceAsync);
                string? at = LibraryStamp();
                var waited = TimeSpan.Zero;
                do { await Task.Delay(LibraryPoll, stoppingToken); waited += LibraryPoll; }
                while (waited < UpdatePoll && LibraryStamp() == at);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { /* stopping */ }

        // Whatever goes wrong in a step (a library or a pack busy or gone at that moment, a network timeout, which is a cancel
        // too) ends that step alone: only a stop of the service ends the daily checks, and nothing here ends the service.
        async Task StepAsync(string name, Func<CancellationToken, Task> step)
        {
            try { await Task.Run(() => step(stoppingToken), stoppingToken); }
            catch (Exception ex) when (ex is not OperationCanceledException || !stoppingToken.IsCancellationRequested) { logger.LogWarning(ex, "Semantic search, {Step} step failed", name); }
        }
    }

    /// <summary>After the start: a staged pack put in place, and the library's pack read ahead.</summary>
    private Task StartAsyncOnce(CancellationToken ct)
    {
        string db = DbPath;
        if (db.Length == 0) return Task.CompletedTask;
        try { SemanticSearchLibrary.ApplyPendingFor(db); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { logger.LogWarning("Staged semantic pack not put in place: {Message}", ex.Message); }
        // (a pack, or a keyed vector set: Status says Ready when one serves the library)
        if (_library.Status(db) is { } now && (now.Pack.Fits || now.Ready)) _library.Warm(db);
        return Task.CompletedTask;
    }

    /// <summary>The daily check. Always up to date: what this app installed updates by itself (Core ShouldUpdate).</summary>
    private async Task CheckOnceAsync(CancellationToken ct)
    {
        string db = DbPath;
        await _library.CheckForUpdatesAsync(ct, db);
        if (_library.ShouldUpdate(db)) _library.StartInstall(db, automatic: true);
    }

    /// <summary>The open library and its version (Otzaria's; a patch changes the file in place, with no restart) or release;
    /// null while it cannot be told.</summary>
    private string? LibraryStamp()
    {
        try
        {
            string db = DbPath;
            return db + "|" + (db.Length == 0 ? "" : SemanticPackLocation.DbRelease(db) + "|" + OtzariaSemanticPack.LibraryVersion(db));
        }
        catch (Exception ex) { logger.LogWarning(ex, "The library cannot be looked at now"); return null; }
    }

    public SemanticSearchStatus Status() => _library.Status(DbPath);

    public async Task<SemanticSearchStatus> CheckNowAsync()
    {
        try { await _library.CheckForUpdatesAsync(_stopping, DbPath); }
        catch (Exception ex) when (!_stopping.IsCancellationRequested) { logger.LogWarning(ex, "Semantic pack check failed"); }
        return Status();
    }

    public SemanticSearchResult Search(SemanticSearchRequest request) => _library.Search(DbPath, request);

    public void StartInstall()
    {
        logger.LogInformation("Semantic pack download requested");
        _library.StartInstall(DbPath);
    }

    public void CancelInstall()
    {
        _folderCancelled = true;
        _library.CancelInstall();
        _folderCts?.Cancel();
    }

    /// <summary>What a folder the user picked would install (Otzaria's mirror: the engine's check-only plan; Pardes's bundle for
    /// a Pardes or Zayit library); nothing is written.</summary>
    public SemanticFolderPlan CheckFolder(string mirrorDir, CancellationToken ct)
    {
        _folderProgress = null;
        Notify();
        string db = DbPath;
        return SemanticSearchLibrary.UsesPardesPack(db) ? SemanticSearchLibrary.CheckPackFolder(db, mirrorDir)
            : SemanticVectorsInstall.Check(db, mirrorDir, ct: ct);
    }

    /// <summary>Starts the install from a folder; progress arrives on the progress stream.</summary>
    public SemanticPackProgress StartFolderInstall(string mirrorDir)
    {
        lock (_folderLock)
        {
            if (_folderTask is { IsCompleted: false } || Busy(_library.Progress)) return Progress;
            logger.LogInformation("Semantic vectors install from a folder requested");
            string db = DbPath;
            if (SemanticSearchLibrary.UsesPardesPack(db)) { _library.StartInstall(db, mirrorDir); return Progress; }
            _folderCancelled = false;
            _folderCts?.Dispose();
            _folderCts = CancellationTokenSource.CreateLinkedTokenSource(_stopping);
            var ct = _folderCts.Token;
            _folderProgress = new SemanticPackProgress { Phase = "listing", Tag = "folder" };
            _folderTask = Task.Run(() => SemanticVectorsInstall.Install(db, mirrorDir, p =>
            {
                // Before the end is told: the page then asks for the status, and finds the new set.
                if (p.Phase is "installed" or "uptodate") _library.VectorsInstalled(db);
                _folderProgress = p;
                if (p.Phase == "failed") logger.LogInformation("Semantic install from a folder failed: {Code} {Error}", p.ErrorCode, p.Error);
                Notify();
            }, ct, cancelledByUser: () => _folderCancelled));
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
