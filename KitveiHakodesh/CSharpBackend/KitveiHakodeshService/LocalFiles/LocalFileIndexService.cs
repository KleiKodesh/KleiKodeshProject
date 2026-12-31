using KitveiHakodesh.Core.LocalFiles;

namespace KitveiHakodeshService.LocalFiles;

/// <summary>
/// Transport wrapper over <see cref="LocalFileIndexCoordinator"/> — the local file index, its
/// build/rebuild lifecycle, excluded folders and search are all Core's. What stays here is DI
/// lifetime (one per service, disposed on shutdown) and the log hookup.
/// </summary>
public sealed class LocalFileIndexService : IDisposable
{
    private readonly LocalFileIndexCoordinator _coordinator;

    public LocalFileIndexService(ILogger<LocalFileIndexService> logger)
    {
        _coordinator = new LocalFileIndexCoordinator((level, message, ex) =>
        {
            switch (level)
            {
                case LocalFileIndexLogLevel.Error: logger.LogError(ex, "{Message}", message); break;
                case LocalFileIndexLogLevel.Warning: logger.LogWarning(ex, "{Message}", message); break;
                case LocalFileIndexLogLevel.Debug: logger.LogDebug(ex, "{Message}", message); break;
                default: logger.LogInformation(ex, "{Message}", message); break;
            }
        });
    }

    /// <summary>The Core coordinator, for searches Core composes across indexes (UserSpace).</summary>
    public LocalFileIndexCoordinator Coordinator => _coordinator;

    public List<string> GetExcludedFolders() => _coordinator.GetExcludedFolders();

    /// <summary>The user's list plus the HebrewBooks folder: what search really leaves out.</summary>
    public List<string> GetSearchExcludedFolders() => _coordinator.GetSearchExcludedFolders();

    public void SetExcludedFolders(IEnumerable<string> folders) => _coordinator.SetExcludedFolders(folders);

    public LocalFileIndexStatusResult GetIndexStatus() => _coordinator.GetIndexStatus();

    public global::KitveiHakodesh.Core.Common.IndexBuildReason? LastBuildReason => _coordinator.LastBuildReason;

    public Task<LocateDocumentsResult> LocateAsync(string query, int offset, int max, string? sort, CancellationToken ct, IReadOnlyList<string>? types = null, string? folder = null) =>
        _coordinator.LocateAsync(query, offset, max, sort, ct, types, folder);

    public Task ReindexAsync(CancellationToken ct) => _coordinator.ReindexAsync(ct);

    public void Warmup() => _coordinator.Warmup();

    /// <summary>See <see cref="LocalFileIndexCoordinator.FoldersWithoutFilesAsync"/>.</summary>
    public Task<List<string>> FoldersWithoutFilesAsync(string folder, IReadOnlyList<string> names, CancellationToken ct) => _coordinator.FoldersWithoutFilesAsync(folder, names, ct);

    /// <summary>A crawled local-file index is on disk already.</summary>
    public bool IsBuiltOnDisk => _coordinator.IsBuiltOnDisk;

    /// <summary>True while the local-file index is building, searching or applying a live
    /// update — the idle memory trimmer must not run then.</summary>
    public bool IsBusy => _coordinator.IsBusy;

    public string DescribeResidentState() => _coordinator.DescribeResidentState();

    /// <summary>Idle memory trim: close the file index and its live watchers; reopens and
    /// catches up from the USN journal on the next search (see Core).</summary>
    public bool ReleaseIdleResources() => _coordinator.ReleaseIdleResources();

    public void Dispose() => _coordinator.Dispose();
}
