using System.Threading.Channels;
using KitveiHakodesh.Core.SemanticSearch;
using KitveiHakodeshService.SeforimDb;

namespace KitveiHakodeshService.SemanticSearch;

/// <summary>
/// Transport over Core's <see cref="SemanticSearchLibrary"/>: opens and warms the library's pack after start
/// (so the first search is instant), checks Pardes's pack list once a day and updates an installed pack in the
/// background, streams install progress. Every decision is Core's.
/// </summary>
public sealed class SemanticSearchService(HttpClient http, FullTextSearchService fts, ILogger<SemanticSearchService> logger) : BackgroundService
{
    private readonly SemanticSearchLibrary _library = new(http, () => fts.Coordinator);
    private readonly List<Channel<bool>> _subscribers = new();
    private CancellationToken _stopping;

    private static readonly TimeSpan StartupDelay = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan UpdatePoll = TimeSpan.FromHours(24);

    public SemanticSearchLibrary Library => _library;

    public bool IsBusy => _library.Progress.Phase is "listing" or "downloading" or "verifying" or "unpacking";

    public static string DbPath => SeforimDbLocator.Resolve() ?? "";

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _stopping = stoppingToken;
        _library.ProgressChanged += _ => Notify();
        try
        {
            await Task.Delay(StartupDelay, stoppingToken);
            string db = DbPath;
            if (db.Length > 0)
            {
                try { SemanticSearchLibrary.ApplyPendingFor(db); }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { logger.LogWarning("Staged semantic pack not put in place: {Message}", ex.Message); }
            }
            if (db.Length > 0 && _library.Status(db).Pack.Fits)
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

    public void CancelInstall() => _library.CancelInstall();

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
            await emit(_library.Progress);
            while (true)
            {
                await changed.Reader.ReadAsync(ct);
                await emit(_library.Progress);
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
        _library.Dispose();
        base.Dispose();
    }
}
