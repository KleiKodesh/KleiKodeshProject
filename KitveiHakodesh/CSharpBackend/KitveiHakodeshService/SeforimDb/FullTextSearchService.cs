using KitveiHakodesh.Core.SeforimDbFullTextSearch;

namespace KitveiHakodeshService.SeforimDb;

/// <summary>
/// Transport wrapper over <see cref="SeforimDbFtsIndexCoordinator"/> — the full-text index
/// lifecycle, search, related-form expansion and the result/stream shapes are all Core's.
/// What is left here is DI lifetime, the log hookup and the FTS_INDEX_PATH override.
///
/// Index location: FTS_INDEX_PATH if set (used as-is, never built into or wiped), else
/// the folder the user chose in Settings (registry, SeforimDbFtsIndexFolder - the uninstaller
/// reads it), else "FtsIndex" next to the service binary (AppFileLocator.DataRoot) - so deleting
/// the service folder deletes the default index too. The folder is read once at start; a change
/// restarts the service.
/// </summary>
public sealed class FullTextSearchService
{
    private readonly SeforimDbFtsIndexCoordinator _coordinator;

    public FullTextSearchService(ILogger<FullTextSearchService> logger, SearchExpansionService expansion, SeforimDbService seforimDb)
    {
        string? envIndexPath = Environment.GetEnvironmentVariable("FTS_INDEX_PATH");
        bool external = !string.IsNullOrWhiteSpace(envIndexPath);
        // The index the user moved to another folder is carried over in the BACKGROUND (a large one
        // to another drive takes minutes; the service answers meanwhile). The coordinator opens
        // nothing until it is done.
        Task? indexMove = null;
        if (!external && global::KitveiHakodesh.Core.Settings.SeforimDbFtsIndexFolder.HasPendingMove)
        {
            indexMove = Task.Run(() =>
            {
                var folder = global::KitveiHakodesh.Core.Settings.SeforimDbFtsIndexFolder.Resolve();
                var from = global::KitveiHakodesh.Core.Settings.SeforimDbFtsIndexFolder.PendingMoveSource();
                logger.LogInformation("FTS index: moving {From} to {Folder}", from, folder);
                global::KitveiHakodesh.Core.Settings.SeforimDbFtsIndexFolder.CompletePendingMove();
                if (global::KitveiHakodesh.Core.Settings.SeforimDbFtsIndexFolder.LastMoveError is { } why)
                    logger.LogError("FTS index move to {Folder} did not finish: {Why}", folder, why);
                else
                    logger.LogInformation("FTS index moved to {Folder}", folder);
            });
        }
        _coordinator = new SeforimDbFtsIndexCoordinator(
            databasePath: SeforimDbLocator.Resolve(),
            indexPath: external ? envIndexPath! : global::KitveiHakodesh.Core.Settings.SeforimDbFtsIndexFolder.Resolve(),
            indexIsExternal: external,
            log: (level, message, ex) =>
            {
                switch (level)
                {
                    case FtsIndexLogLevel.Error: logger.LogError(ex, "{Message}", message); break;
                    case FtsIndexLogLevel.Warning: logger.LogWarning(ex, "{Message}", message); break;
                    case FtsIndexLogLevel.Debug: logger.LogDebug(ex, "{Message}", message); break;
                    default: logger.LogInformation(ex, "{Message}", message); break;
                }
            },
            relatedFormExpander: expansion.Expander,
            // The hidden shelf, switched-off libraries and hidden duplicates never show in search.
            hiddenBookIds: () => seforimDb.Queries.GetSearchHiddenBookIdsOrEmpty(),
            indexMove: indexMove);
    }

    /// <summary>The Core coordinator, for the DB change watcher's rebuild policy.</summary>
    public SeforimDbFtsIndexCoordinator Coordinator => _coordinator;

    /// <summary>True while background work is running (index build or live search
    /// sessions) — the idle memory trimmer must not run then.</summary>
    public bool IsBusy => _coordinator.IsBusy;

    public string DescribeResidentState() => _coordinator.DescribeResidentState();

    /// <summary>Idle memory trim: drop the engine handle and cached catalog (see Core).
    /// Returns false (and releases nothing) while a build or search is running.</summary>
    public bool ReleaseIdleResources() => _coordinator.ReleaseIdleResources();

    public void EnsureIndexing() => _coordinator.EnsureIndexing();

    public bool RebuildIfDbChanged() => _coordinator.RebuildIfDbChanged();

    public void ResetIndex() => _coordinator.ResetIndex();

    public string SetBookOrder(string? order) => _coordinator.SetBookOrder(order);

    public void Shutdown() => _coordinator.Shutdown();

    public List<FtsSnippetText> SnippetTexts(IReadOnlyList<long> lineIds, IReadOnlyList<long> shortLineIds) =>
        _coordinator.SnippetTexts(lineIds, shortLineIds);

    public Task StreamSearch(
        string query, int maxWordDistance, bool requireOrdered, int contextWords,
        Func<FtsStreamChunk, Task> emit, CancellationToken clientCt, long resumeAfterPosition = 0,
        IReadOnlyList<global::KitveiHakodesh.Core.SeforimDb.BookSelectionRule>? selection = null,
        IReadOnlyCollection<int>? atBookIds = null,
        IReadOnlyList<FtsSearchedScope>? searchedScopes = null, byte[]? skipPositions = null, string? indexStamp = null,
        bool afterOthers = false) =>
        _coordinator.StreamSearch(query, maxWordDistance, requireOrdered, contextWords, emit, clientCt, resumeAfterPosition,
            selection: selection, atBookIds: atBookIds, searchedScopes: searchedScopes, skipPositions: skipPositions, indexStamp: indexStamp,
            afterOthers: afterOthers);

    public FtsHitPlace HitPlace(long lineId, IReadOnlyList<int> marks) => _coordinator.HitPlace(lineId, marks);

    public string? IndexStamp() => _coordinator.IndexStamp();

    public FtsEvaluateResult EvaluateLines(string query, IReadOnlyList<long> lineIds, int maxWordDistance, bool requireOrdered, int contextWords,
                                           IReadOnlyList<long>? positions = null, string? indexStamp = null) =>
        _coordinator.EvaluateLines(query, lineIds, maxWordDistance, requireOrdered, contextWords, positions, indexStamp);

    public Task StreamIndexingProgress(Func<FtsIndexStatus, Task> emit, CancellationToken ct) =>
        _coordinator.StreamIndexingProgress(emit, ct);
}
