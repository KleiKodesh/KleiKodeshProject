using System.Net.Http;
using KitveiHakodesh.Core.Settings;
using MessagePack;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>What the semantic search tab shows: the library, its pack, the newest pack for it, free space.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticSearchStatus
{
    /// <summary>otzaria, zayit, pardes, own (the library this app downloads), other.</summary>
    public string LibraryKind { get; set; } = "";
    public string DbPath { get; set; } = "";
    public SemanticPackStatus Pack { get; set; } = new();
    /// <summary>The folder our packs go to (setting; default beside the app).</summary>
    public string Folder { get; set; } = "";
    public bool FolderIsDefault { get; set; }
    public long FreeBytes { get; set; }
    /// <summary>The newest pack for this library (after a check), its size, and whether it is newer than the installed one.</summary>
    public string AvailableTag { get; set; } = "";
    public long AvailableBytes { get; set; }
    public long UpdateBytes { get; set; }
    public bool UpdateAvailable { get; set; }
    /// <summary>Why no pack can serve this library (e.g. Otzaria's vectors are not supported yet).</summary>
    public string? Unsupported { get; set; }
    public bool Ready { get; set; }
    public string ModelAttribution { get; set; } = "";
    public SemanticPackProgress Progress { get; set; } = new();
    public SemanticFeedbackState Feedback { get; set; } = new();
}

/// <summary>
/// The semantic search commands for one app: status, search, install / update, grades. Opens the pack once
/// per library and keeps it. Thread-safe.
/// </summary>
public sealed class SemanticSearchLibrary : IDisposable
{
    private const string RegistryApp = "KitveiHakodesh";
    private const string RegistrySection = "SemanticSearch";

    private readonly HttpClient _http;
    private readonly object _lock = new();
    private SemanticSearcher? _searcher;
    private string _searcherDb = "";
    private List<SemanticPackRelease>? _releases;
    private SemanticPackProgress _progress = new();
    private CancellationTokenSource? _installCts;
    private Task? _install;

    public SemanticFeedback Feedback { get; } = new();

    public event Action<SemanticPackProgress>? ProgressChanged;

    public SemanticSearchLibrary(HttpClient http)
    {
        _http = http;
        SemanticPackInstaller.ApplyPending(SemanticPackLocation.AppFolder);
    }

    /// <summary>
    /// Where packs for <paramref name="dbPath"/> download to: the user's choice; else, for the library this app
    /// downloads itself, our folder beside the app; else the library's own folder, where its app (Pardes,
    /// Zayit, Otzaria) would put the pack (user, 2026-12-08).
    /// </summary>
    public static string FolderFor(string dbPath)
    {
        string chosen = AppSettingsRegistry.Get(RegistryApp, RegistrySection, "Folder", "");
        return string.IsNullOrWhiteSpace(chosen) ? DefaultFolderFor(dbPath) : chosen;
    }

    public static string DefaultFolderFor(string dbPath) =>
        LibraryKind(dbPath) == "own" || Path.GetDirectoryName(dbPath) is not { Length: > 0 } dir
            ? SemanticPackLocation.AppFolder
            : dir;

    /// <summary>True when the pack lies in the folder we download to (we keep it up to date).</summary>
    public static bool IsManaged(SemanticPackStatus pack, string folder) =>
        pack.Installed && string.Equals(Path.GetFullPath(Path.GetDirectoryName(pack.IndexDir) ?? ""),
            Path.GetFullPath(folder).TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase);

    /// <summary>At start, before any search: puts a pack staged for this library's folder in place.</summary>
    public static void ApplyPendingFor(string dbPath) => SemanticPackInstaller.ApplyPending(FolderFor(dbPath));

    public static void SetFolder(string? folder) =>
        AppSettingsRegistry.Set(RegistryApp, RegistrySection, "Folder", folder ?? "");

    public static string LibraryKind(string dbPath)
    {
        string p = dbPath.Replace('/', '\\');
        if (p.Contains("\\otzaria\\", StringComparison.OrdinalIgnoreCase)) return "otzaria";
        if (p.Contains("io.github.efrul.pardes", StringComparison.OrdinalIgnoreCase)) return "pardes";
        if (p.Contains("seforimapp", StringComparison.OrdinalIgnoreCase)) return "zayit";
        if (string.Equals(Path.GetFullPath(dbPath),
                Path.GetFullPath(SeforimLibraryDownload.SeforimLibraryDownloadLocations.DatabasePath), StringComparison.OrdinalIgnoreCase))
            return "own";
        return SemanticPackLocation.DbRelease(dbPath).Length > 0 ? "zayit" : "other";
    }

    public SemanticSearchStatus Status(string dbPath)
    {
        string folder = FolderFor(dbPath);
        var pack = SemanticPackLocation.Find(dbPath, folder);
        string dbRelease = SemanticPackLocation.DbRelease(dbPath);
        var s = new SemanticSearchStatus
        {
            LibraryKind = LibraryKind(dbPath), DbPath = dbPath, Pack = pack, Folder = folder,
            FolderIsDefault = string.Equals(folder, DefaultFolderFor(dbPath), StringComparison.OrdinalIgnoreCase),
            FreeBytes = SemanticPackInstaller.FreeBytes(Directory.Exists(folder) ? folder : Path.GetPathRoot(Path.GetFullPath(folder))!),
            Progress = _progress, Feedback = Feedback.State(),
        };
        if (dbRelease.Length == 0 && !pack.Fits)
            s.Unsupported = s.LibraryKind == "otzaria" ? "otzariaLibrary" : "noLibraryRelease";
        var newest = _releases == null ? null : SemanticPackReleases.NewestFor(_releases, dbRelease);
        if (newest != null)
        {
            s.AvailableTag = newest.Tag;
            s.AvailableBytes = newest.Bundle.Size;
            if (IsManaged(pack, folder) && newest.Updates.TryGetValue(pack.Pack, out var u)) s.UpdateBytes = u.Size;
            s.UpdateAvailable = !pack.Fits || pack.Pack < newest.Pack;
        }
        lock (_lock)
        {
            s.Ready = _searcher != null && string.Equals(_searcherDb, dbPath, StringComparison.Ordinal);
            if (s.Ready) s.ModelAttribution = _searcher!.ModelAttribution;
        }
        return s;
    }

    /// <summary>Reads Pardes's pack list (network).</summary>
    public async Task CheckForUpdatesAsync(CancellationToken ct) =>
        _releases = await SemanticPackReleases.ListAsync(_http, ct).ConfigureAwait(false);

    public SemanticSearchResult Search(string dbPath, SemanticSearchRequest request)
    {
        SemanticSearcher searcher;
        try { searcher = Lease(dbPath); }
        catch (Exception e) when (e is InvalidOperationException or IOException or InvalidDataException)
        {
            return new SemanticSearchResult { Ready = false, Error = e.Message };
        }
        try { return SearchWith(searcher, request); }
        finally { searcher.Release(); }
    }

    private static SemanticSearchResult SearchWith(SemanticSearcher searcher, SemanticSearchRequest request)
    {
        request.BookIds = null;
        if (request.Selection is { Count: > 0 } || request.AtBookIds != null)
        {
            var db = new KitveiHakodesh.Core.SeforimDb.SeforimDbQueries();
            var all = db.ReadAllBookIds();
            var kept = request.Selection is { Count: > 0 } rules ? db.FilterBooksBySelection(all, rules) : all;
            if (request.AtBookIds != null)
            {
                var at = new HashSet<int>(request.AtBookIds);
                kept = kept.Where(at.Contains).ToList();
            }
            if (kept.Count == 0) return new SemanticSearchResult { Ready = true };
            if (kept.Count < all.Count) request.BookIds = kept.Select(id => (long)id).ToArray();
        }
        return searcher.Search(request);
    }

    /// <summary>Opens the library's pack and reads it into memory, so the first search is instant. Background.</summary>
    public void Warm(string dbPath)
    {
        SemanticSearcher searcher;
        try { searcher = Lease(dbPath); }
        catch (Exception e) when (e is InvalidOperationException or IOException or InvalidDataException) { return; }
        try { searcher.Warm(); }
        finally { searcher.Release(); }
    }

    /// <summary>The library's searcher, opened once and leased for one use (the caller releases it):
    /// closing or replacing it never frees it under a running search.</summary>
    private SemanticSearcher Lease(string dbPath)
    {
        lock (_lock)
        {
            if (_searcher != null && string.Equals(_searcherDb, dbPath, StringComparison.Ordinal) && _searcher.TryAcquire())
                return _searcher;
            _searcher?.Retire();
            _searcher = null;
            string folder = FolderFor(dbPath);
            var pack = SemanticPackLocation.Find(dbPath, folder);
            // Our download folder is being replaced: no new reader of it until the swap is done.
            if (_installingOwnFolder && IsManaged(pack, folder))
                throw new InvalidOperationException("The semantic pack is being updated");
            _searcher = SemanticSearcher.Open(dbPath, pack);
            _searcherDb = dbPath;
            _searcher.TryAcquire();
            return _searcher;
        }
    }

    private volatile bool _installingOwnFolder;

    public SemanticPackProgress Progress => _progress;

    /// <summary>Starts downloading the newest pack for the library (no-op while one runs).</summary>
    public void StartInstall(string dbPath)
    {
        lock (_lock)
        {
            if (_install is { IsCompleted: false }) return;
            _installCts = new CancellationTokenSource();
            var ct = _installCts.Token;
            _install = Task.Run(async () =>
            {
                try
                {
                    Report(new SemanticPackProgress { Phase = "listing" });
                    await CheckForUpdatesAsync(ct).ConfigureAwait(false);
                    var newest = SemanticPackReleases.NewestFor(_releases!, SemanticPackLocation.DbRelease(dbPath));
                    if (newest == null) { Report(new SemanticPackProgress { Phase = "none" }); return; }
                    string folder = FolderFor(dbPath);
                    var installed = SemanticPackLocation.Find(dbPath, folder);
                    if (installed.Fits && installed.Pack >= newest.Pack) { Report(new SemanticPackProgress { Phase = "uptodate", Tag = newest.Tag }); return; }
                    bool inUse;
                    lock (_lock) inUse = _searcher != null && IsManaged(_searcher.Pack, folder);
                    // Not in use now: keep it so (no reader opens our folder) and swap at the end;
                    // in use: the new pack waits for the next start.
                    if (!inUse) { _installingOwnFolder = true; CloseSearcher(); }
                    await new SemanticPackInstaller(_http, folder).InstallAsync(newest, installed, swapNow: !inUse, Report, ct)
                        .ConfigureAwait(false);
                }
                catch (OperationCanceledException) { Report(new SemanticPackProgress { Phase = "cancelled" }); }
                catch (Exception e) { Report(new SemanticPackProgress { Phase = "failed", Error = e.Message }); }
                finally { _installingOwnFolder = false; }
            }, ct);
        }
    }

    public void CancelInstall() => _installCts?.Cancel();

    private void CloseSearcher()
    {
        lock (_lock) { _searcher?.Retire(); _searcher = null; _searcherDb = ""; }
    }

    private void Report(SemanticPackProgress p)
    {
        _progress = new SemanticPackProgress
        {
            Phase = p.Phase, Done = p.Done, Total = p.Total, Tag = p.Tag, Error = p.Error, NeedsRestart = p.NeedsRestart,
        };
        ProgressChanged?.Invoke(_progress);
    }

    public void Dispose()
    {
        _installCts?.Cancel();
        CloseSearcher();
    }
}
