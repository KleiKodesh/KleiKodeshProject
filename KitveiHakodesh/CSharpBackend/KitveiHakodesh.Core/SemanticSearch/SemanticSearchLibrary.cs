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
    /// <summary>The pack is ours to delete (see <see cref="SemanticSearchLibrary.CanRemove"/>).</summary>
    public bool CanRemove { get; set; }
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
    private readonly OtzariaChunkKeys _chunkKeys = new();
    private readonly SemanticEngineSource _engineSource = new();
    private volatile OtzariaSemanticPack.Release? _otzariaRelease; // one reference: read and replaced whole
    private readonly object _lock = new();
    private SemanticSearcher? _searcher;
    private string _searcherDb = "";
    private string _searcherSet = ""; // the Otzaria set (its CURRENT) the open model belongs to
    private List<SemanticPackRelease>? _releases;
    private SemanticPackProgress _progress = new();
    private CancellationTokenSource? _installCts;
    private Task? _install;

    public SemanticFeedback Feedback { get; } = new();

    public event Action<SemanticPackProgress>? ProgressChanged;

    public SemanticSearchLibrary(HttpClient http)
    {
        _http = http;
        try { SemanticPackInstaller.ApplyPending(SemanticPackLocation.AppFolder); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { } // tried again at the next start
    }

    /// <summary>
    /// Where packs for <paramref name="dbPath"/> download to: the user's choice; else, for the library this app
    /// downloads itself, our folder beside the app; else the library's own folder, where its app (Pardes,
    /// Zayit, Otzaria) would put the pack (user, 2026-12-08). A folder that holds another app's own pack is never
    /// written to: the pack then goes beside the app.
    /// </summary>
    public static string FolderFor(string dbPath)
    {
        string chosen = AppSettingsRegistry.Get(RegistryApp, RegistrySection, "Folder", "");
        if (string.IsNullOrWhiteSpace(chosen)) return DefaultFolderFor(dbPath);
        return SemanticPackLocation.HoldsAnotherAppsPack(chosen) ? SemanticPackLocation.AppFolder : chosen;
    }

    public static string DefaultFolderFor(string dbPath)
    {
        if (LibraryKind(dbPath) == "own" || Path.GetDirectoryName(dbPath) is not { Length: > 0 } dir
            || SemanticPackLocation.HoldsAnotherAppsPack(dir))
            return SemanticPackLocation.AppFolder;
        // Our pack went beside the app while another app's pack was here: it stays the one we keep.
        bool oursBesideApp = SemanticPackLocation.IsInstalledByApp(Path.Combine(SemanticPackLocation.AppFolder, SemanticPackLocation.ModelDirName));
        bool oursHere = SemanticPackLocation.IsInstalledByApp(Path.Combine(dir, SemanticPackLocation.ModelDirName));
        return oursBesideApp && !oursHere ? SemanticPackLocation.AppFolder : dir;
    }

    /// <summary>True when this app installed the pack, in the folder we download to: we keep it up to date and may
    /// remove it. Another app's pack (Pardes's own) is only read.</summary>
    public static bool IsManaged(SemanticPackStatus pack, string folder) =>
        pack.Installed && pack.InstalledByApp && string.Equals(Path.GetFullPath(Path.GetDirectoryName(pack.IndexDir) ?? ""),
            Path.GetFullPath(folder).TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase);

    /// <summary>At start, before any search: puts a pack staged for this library's folder in place.</summary>
    public static void ApplyPendingFor(string dbPath) => SemanticPackInstaller.ApplyPending(FolderFor(dbPath));

    public static void SetFolder(string? folder) =>
        AppSettingsRegistry.Set(RegistryApp, RegistrySection, "Folder", folder ?? "");

    /// <remarks>
    /// Zayit is tandem only, and a Zayit library is searched with the Pardes pack (same SeforimLibrary line ids).
    /// Zayit's own vectors are not supported: nothing of them is public to read or test against (checked
    /// 2026-12-20: the newest SeforimLibrary release v3-20261012193827 and Zayit v0.6.14 ship no vectors and no
    /// model; Zayit's model is in a private package, its vector bundle is built from private releases). See the
    /// engine's semantic/OTZARIA-DROP-IN.md, "Zayit"; its model watch opens an issue when a release ships them.
    /// </remarks>
    public static string LibraryKind(string dbPath)
    {
        // Pardes and Zayit by their app ids in the path (folders only they make); Otzaria by its own library: its default
        // place, a library with Otzaria's version stamp (Otzaria lets the user keep the library anywhere), or one with no
        // release stamp in an otzaria folder. A Zayit / Pardes library (with its release stamp) in such a folder is theirs.
        if (dbPath.Length == 0) return "other";
        if (string.Equals(Path.GetFullPath(dbPath),
                Path.GetFullPath(SeforimLibraryDownload.SeforimLibraryDownloadLocations.DatabasePath), StringComparison.OrdinalIgnoreCase))
            return "own";
        if (AppOfFolder(dbPath) is { } app) return app;
        bool released = SemanticPackLocation.DbRelease(dbPath).Length > 0;
        if (string.Equals(Path.GetFullPath(dbPath), Path.GetFullPath(Settings.SeforimDbPathResolver.OtzariaDatabasePath), StringComparison.OrdinalIgnoreCase)
            || IsOtzariaLibrary(dbPath)
            // an older Otzaria library (no version stamp) in an otzaria folder; a Zayit / Pardes release there is theirs
            || (!released && dbPath.Replace('/', '\\').Contains("\\otzaria\\", StringComparison.OrdinalIgnoreCase)))
            return "otzaria";
        return released ? "zayit" : "other";
    }

    /// <summary>
    /// True for an Otzaria library (Otzaria's own, or the copy of it this app downloads): it has Otzaria's library
    /// version and no Zayit / Pardes release, and is searched with Otzaria's model and vectors. A library in Zayit's or
    /// Pardes's own folder is theirs (as <see cref="LibraryKind"/> says), also while its release stamp is missing.
    /// </summary>
    public static bool IsOtzariaLibrary(string dbPath) =>
        dbPath.Length > 0 && AppOfFolder(dbPath) == null
        && SemanticPackLocation.DbRelease(dbPath).Length == 0 && OtzariaSemanticPack.LibraryVersion(dbPath) > 0;

    /// <summary>"pardes" / "zayit" for a library in that app's own folder (by its app id in the path), else null.</summary>
    private static string? AppOfFolder(string dbPath) =>
        dbPath.Contains("io.github.efrul.pardes", StringComparison.OrdinalIgnoreCase) ? "pardes"
        : dbPath.Contains("io.github.kdroidfilter.seforimapp", StringComparison.OrdinalIgnoreCase) ? "zayit"
        : null;

    private SemanticSearchStatus OtzariaStatus(string dbPath)
    {
        string root = OtzariaSemanticPack.Root(dbPath);
        var pack = OtzariaSemanticPack.Status(dbPath);
        var s = new SemanticSearchStatus
        {
            LibraryKind = LibraryKind(dbPath), DbPath = dbPath, Pack = pack, Folder = root, FolderIsDefault = true,
            FreeBytes = SemanticPackInstaller.FreeBytes(Directory.Exists(root) ? root : Path.GetPathRoot(Path.GetFullPath(root))!),
            Progress = _progress, Feedback = Feedback.State(), ModelAttribution = OtzariaSemanticPack.Attribution,
        };
        s.CanRemove = CanRemove(dbPath, pack);
        var release = _otzariaRelease;
        if (release != null && release.LibraryVersion == OtzariaSemanticPack.LibraryVersion(dbPath)
            && OtzariaSemanticPack.WantedModels(dbPath).Contains(release.Model))
        {
            s.AvailableTag = release.Tag;
            s.AvailableBytes = release.DownloadBytes;
            if (release.Chain.Length > 0) s.UpdateBytes = release.DownloadBytes;
            // Only for a set this app looks after (Otzaria updates its own): an older library version, or Otzaria's catalog
            // now names another model.
            var (version, held) = OtzariaSemanticPack.InstalledVectors(dbPath);
            s.UpdateAvailable = OtzariaSemanticPack.IsOurs(dbPath)
                && (!pack.Fits || held != release.Model || version < release.LibraryVersion);
        }
        lock (_lock) s.Ready = _searcher != null && string.Equals(_searcherDb, dbPath, StringComparison.Ordinal) && File.Exists(dbPath);
        return s;
    }

    public SemanticSearchStatus Status(string dbPath)
    {
        var s = PackStatus(dbPath);
        // A keyed vector set serves the library (ours, or Otzaria's in place): searches run on it, whatever the pack.
        if (!s.Ready && _engineSource.Serves(dbPath)) { s.Ready = true; s.Unsupported = null; }
        return s;
    }

    private SemanticSearchStatus PackStatus(string dbPath)
    {
        // No library (none installed or chosen): nothing to search, nothing to offer.
        if (dbPath.Length == 0)
        {
            string chosen = FolderFor(dbPath);
            return new SemanticSearchStatus
            {
                LibraryKind = LibraryKind(dbPath), Folder = chosen,
                FolderIsDefault = string.Equals(chosen, DefaultFolderFor(dbPath), StringComparison.OrdinalIgnoreCase),
                FreeBytes = SemanticPackInstaller.FreeBytes(Directory.Exists(chosen) ? chosen : Path.GetPathRoot(Path.GetFullPath(chosen))!),
                Progress = _progress, Feedback = Feedback.State(),
            };
        }
        if (IsOtzariaLibrary(dbPath)) return OtzariaStatus(dbPath);
        string folder = FolderFor(dbPath);
        var pack = SemanticPackLocation.Find(dbPath, folder);
        string dbRelease = SemanticPackLocation.DbRelease(dbPath);
        var s = new SemanticSearchStatus
        {
            LibraryKind = LibraryKind(dbPath), DbPath = dbPath, Pack = pack, Folder = folder,
            FolderIsDefault = string.Equals(folder, DefaultFolderFor(dbPath), StringComparison.OrdinalIgnoreCase),
            FreeBytes = SemanticPackInstaller.FreeBytes(Directory.Exists(folder) ? folder : Path.GetPathRoot(Path.GetFullPath(folder))!),
            Progress = _progress, Feedback = Feedback.State(), CanRemove = IsManaged(pack, folder),
        };
        if (dbRelease.Length == 0 && !pack.Fits)
            s.Unsupported = s.LibraryKind == "otzaria" ? "otzariaLibrary" : "noLibraryRelease";
        var newest = _releases == null ? null : SemanticPackReleases.NewestFor(_releases, dbRelease);
        if (newest != null)
        {
            s.AvailableTag = newest.Tag;
            s.AvailableBytes = newest.Bundle.Size;
            if (IsManaged(pack, folder) && newest.Updates.TryGetValue(pack.Pack, out var u)) s.UpdateBytes = u.Size;
            s.UpdateAvailable = SemanticPackReleases.IsNewer(newest, pack, dbRelease);
        }
        lock (_lock)
        {
            s.Ready = _searcher != null && string.Equals(_searcherDb, dbPath, StringComparison.Ordinal) && File.Exists(dbPath);
            if (s.Ready) s.ModelAttribution = _searcher!.ModelAttribution;
        }
        return s;
    }

    /// <summary>Reads Pardes's pack list (network).</summary>
    public async Task CheckForUpdatesAsync(CancellationToken ct, string? dbPath = null)
    {
        if (dbPath is { Length: > 0 } && IsOtzariaLibrary(dbPath))
        {
            // Otzaria's catalog first: it names the model Otzaria searches with now. Offline or a bad catalog: the last good one.
            try { await OtzariaSemanticCatalog.RefreshAsync(_http, ct).ConfigureAwait(false); }
            catch (Exception e) when (!ct.IsCancellationRequested && e is HttpRequestException or TaskCanceledException or FormatException or System.Text.Json.JsonException or IOException or UnauthorizedAccessException) { }
            int version = OtzariaSemanticPack.LibraryVersion(dbPath);
            var wanted = OtzariaSemanticPack.WantedModels(dbPath);
            var found = await OtzariaSemanticPack.FindAsync(_http, version, wanted, ct).ConfigureAwait(false);
            _otzariaRelease = found == null ? null : await OtzariaSemanticPack.WithDeltaChainAsync(_http, dbPath, found, ct).ConfigureAwait(false);
            return;
        }
        _releases = await SemanticPackReleases.ListAsync(_http, ct).ConfigureAwait(false);
    }

    /// <summary>A search by meaning on the library's semantic source, picked here each time
    /// (<see cref="SemanticEngineSource"/>): a keyed vector set when one is there, else the pack.</summary>
    public SemanticSearchResult Search(string dbPath, SemanticSearchRequest request)
    {
        if (!ResolveBooks(dbPath, request)) return new SemanticSearchResult { Ready = true };
        if (_engineSource.Search(dbPath, request) is { } onKeyedSet) return onKeyedSet;
        SemanticSearcher searcher;
        try { searcher = Lease(dbPath); }
        catch (Exception e) when (e is InvalidOperationException or IOException or InvalidDataException)
        {
            return new SemanticSearchResult { Ready = false, Error = e.Message };
        }
        try { return searcher.Search(request); }
        finally { searcher.Release(); }
    }

    /// <summary>The filter's books into <see cref="SemanticSearchRequest.BookIds"/> (null = all); false when it keeps none.</summary>
    private static bool ResolveBooks(string dbPath, SemanticSearchRequest request)
    {
        request.BookIds = null;
        if (request.Selection is { Count: > 0 } || request.AtBookIds != null)
        {
            var db = new KitveiHakodesh.Core.SeforimDb.SeforimDbQueries(dbPath);
            var all = db.ReadAllBookIds();
            var kept = request.Selection is { Count: > 0 } rules ? db.FilterBooksBySelection(all, rules) : all;
            if (request.AtBookIds != null)
            {
                var at = new HashSet<int>(request.AtBookIds);
                kept = kept.Where(at.Contains).ToList();
            }
            if (kept.Count == 0) return false;
            if (kept.Count < all.Count) request.BookIds = kept.Select(id => (long)id).ToArray();
        }
        return true;
    }

    /// <summary>Opens the library's pack and reads it into memory, so the first search is instant. Background.</summary>
    public void Warm(string dbPath)
    {
        if (_engineSource.Serves(dbPath)) { _engineSource.Warm(dbPath); return; }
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
            // No library file (none chosen, or its app uninstalled): not ready, never a pack opened over a missing library.
            // A searcher left open (no library now, or its library gone) is let go at this search, with the pooled reads its
            // searches left: the files it held are no longer open, so an uninstaller can delete them.
            if (dbPath.Length == 0 || !File.Exists(dbPath))
            {
                if (_searcher != null && (dbPath.Length == 0 || !File.Exists(_searcherDb)))
                {
                    CloseSearcher();
                    KitveiHakodesh.Core.SeforimDb.SeforimDbQueries.ReleaseAllConnections();
                }
                throw new InvalidOperationException("The library is not there");
            }
            // Otzaria may put another set in place while we are open, of another model too: model and vectors
            // are then opened anew together, never one model's query on the other's vectors. A changed library file
            // (an update) needs its chunk keys built again: a new searcher too.
            string set = "";
            if (IsOtzariaLibrary(dbPath))
            {
                try { set = OtzariaSemanticPack.SetStamp(dbPath) + "|" + OtzariaChunkKeys.Identity(dbPath); }
                catch (IOException) when (_searcher != null && string.Equals(_searcherDb, dbPath, StringComparison.Ordinal))
                {
                    set = _searcherSet; // the library's version is unreadable for a moment (the file busy): the open searcher goes on
                }
            }
            if (_searcher != null && string.Equals(_searcherDb, dbPath, StringComparison.Ordinal)
                && string.Equals(_searcherSet, set, StringComparison.Ordinal) && _searcher.TryAcquire())
                return _searcher;
            RetireSearcher();
            _searcher = null;
            string folder = FolderFor(dbPath);
            var pack = SemanticPackLocation.Find(dbPath, folder);
            if (IsOtzariaLibrary(dbPath))
            {
                if (_installingOwnFolder) throw new InvalidOperationException("Otzaria's vectors are being installed");
                string stamp = OtzariaSemanticPack.SetStamp(dbPath);
                _searcher = SemanticSearcher.OpenOtzaria(dbPath, OtzariaSemanticPack.Status(dbPath), _chunkKeys,
                    () => _installingOwnFolder || OtzariaSemanticPack.SetStamp(dbPath) != stamp);
                _searcherDb = dbPath;
                _searcherSet = set;
                _searcher.TryAcquire();
                return _searcher;
            }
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

    /// <summary>Another window of the app is installing into the same folder: this install waits for it (then usually
    /// finds the pack up to date). Cancel stops the wait.</summary>
    public const string BusyElsewherePhase = "busyElsewhere";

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
                    // No library: no pack to download for it.
                    if (dbPath.Length == 0) { Report(new SemanticPackProgress { Phase = "none" }); return; }
                    Report(new SemanticPackProgress { Phase = "listing" });
                    if (IsOtzariaLibrary(dbPath))
                    {
                        await InstallOtzariaAsync(dbPath, ct).ConfigureAwait(false);
                        return;
                    }
                    await CheckForUpdatesAsync(ct).ConfigureAwait(false);
                    string dbRelease = SemanticPackLocation.DbRelease(dbPath);
                    var newest = SemanticPackReleases.NewestFor(_releases!, dbRelease);
                    if (newest == null) { Report(new SemanticPackProgress { Phase = "none" }); return; }
                    string folder = FolderFor(dbPath);
                    using var gate = await WaitForFolderAsync(folder, ct).ConfigureAwait(false);
                    // Another window staged this very pack for the next start: not downloaded again.
                    if (SemanticPackInstaller.IsStaged(folder, newest))
                    { Report(new SemanticPackProgress { Phase = "staged", Tag = newest.Tag, NeedsRestart = true }); return; }
                    var installed = SemanticPackLocation.Find(dbPath, folder);
                    if (!SemanticPackReleases.IsNewer(newest, installed, dbRelease)) { Report(new SemanticPackProgress { Phase = "uptodate", Tag = newest.Tag }); return; }
                    bool inUse;
                    lock (_lock) inUse = _searcher != null && IsManaged(_searcher.Pack, folder);
                    // Not in use now: keep it so (no reader opens our folder) and swap at the end;
                    // in use: the new pack waits for the next start.
                    if (!inUse) { _installingOwnFolder = true; CloseSearcher(); }
                    await new SemanticPackInstaller(_http, folder).InstallAsync(newest, installed, swapNow: !inUse, Report, ct)
                        .ConfigureAwait(false);
                    // A search during the download may have opened another app's pack: the next one opens ours.
                    if (!inUse) CloseSearcher();
                }
                catch (OperationCanceledException) { Report(new SemanticPackProgress { Phase = "cancelled" }); }
                catch (Exception e) { Report(new SemanticPackProgress { Phase = "failed", Error = e.Message }); }
                finally { _installingOwnFolder = false; }
            }, ct);
        }
    }

    public void CancelInstall() => _installCts?.Cancel();

    /// <summary>
    /// True when the library's pack is one this app may delete: a pack in our download folder, or Otzaria's
    /// vectors beside the library this app downloads itself. Never another app's own copy.
    /// </summary>
    public static bool CanRemove(string dbPath, SemanticPackStatus pack) =>
        IsOtzariaLibrary(dbPath)
            ? LibraryKind(dbPath) == "own" && (pack.Installed || Directory.Exists(OtzariaSemanticPack.DownloadDir(dbPath)))
            : IsManaged(pack, FolderFor(dbPath));

    /// <summary>
    /// Deletes the library's pack (vectors, model, half-done downloads) to free the disk; it can be downloaded
    /// again. Throws when a download runs or the pack is not ours to delete. Returns the bytes freed.
    /// </summary>
    public long Remove(string dbPath)
    {
        if (dbPath.Length == 0) throw new InvalidOperationException("No library: no semantic pack to remove");
        // Under the lock for the whole delete: no install starts and no search reopens the pack meanwhile.
        lock (_lock)
        {
            if (_install is { IsCompleted: false }) throw new InvalidOperationException("A semantic pack download is running");
            bool otzaria = IsOtzariaLibrary(dbPath);
            string folder = otzaria ? OtzariaSemanticPack.Root(dbPath) : FolderFor(dbPath);
            var pack = otzaria ? OtzariaSemanticPack.Status(dbPath) : SemanticPackLocation.Find(dbPath, folder);
            if (!CanRemove(dbPath, pack)) throw new InvalidOperationException("This semantic pack belongs to another app and is not removed here");
            using var gate = SemanticPackInstaller.TryLockFolder(folder)
                ?? throw new InvalidOperationException("A semantic pack download is running in another window of the app");
            string[] dirs = otzaria
                ? [OtzariaSemanticPack.VectorsDir(dbPath), OtzariaSemanticPack.DownloadDir(dbPath),
                    .. OtzariaSemanticModel.All.Select(m => OtzariaSemanticPack.ModelDir(dbPath, m))]
                : [pack.IndexDir, pack.ModelDir, .. SemanticPackInstaller.WorkDirs(folder)];
            string root = Path.GetFullPath(folder).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            foreach (string dir in dirs)
                if (dir.Length > 0 && !Path.GetFullPath(dir).StartsWith(root, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException($"Not removed: {dir} is outside the semantic pack folder {folder}");
            // the searcher's files (Otzaria's mapped set) are let go before they are deleted
            CloseSearcherAndWait();
            long freed = 0;
            try
            {
                foreach (string dir in dirs.Where(d => d.Length > 0 && Directory.Exists(d)))
                {
                    long bytes = new DirectoryInfo(dir).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length);
                    Directory.Delete(dir, true);
                    freed += bytes;
                }
            }
            finally
            {
                if (!otzaria) SemanticPackInstaller.ClearPending(folder);
            }
            if (otzaria)
            {
                // the library's chunk keys (beside the app) go with its vectors; a build of them is stopped first
                _chunkKeys.Forget(dbPath);
                string keys = Path.GetDirectoryName(OtzariaChunkKeys.StorePath(dbPath))!;
                if (Directory.Exists(keys))
                    foreach (var f in new DirectoryInfo(keys).EnumerateFiles())
                    {
                        long bytes = f.Length;
                        try { f.Delete(); freed += bytes; }
                        catch (IOException) { } catch (UnauthorizedAccessException) { }
                    }
            }
            Report(new SemanticPackProgress { Phase = "removed" });
            return freed;
        }
    }

    /// <summary>Otzaria's model and the vectors of the library's version, where Otzaria keeps them.</summary>
    private async Task InstallOtzariaAsync(string dbPath, CancellationToken ct)
    {
        OtzariaSemanticPack.RefuseAnotherAppsSet(dbPath);
        using var gate = await WaitForFolderAsync(OtzariaSemanticPack.Root(dbPath), ct).ConfigureAwait(false);
        var release = await OtzariaSemanticPack.FindAsync(_http, OtzariaSemanticPack.LibraryVersion(dbPath),
            OtzariaSemanticPack.WantedModels(dbPath), ct).ConfigureAwait(false);
        if (release != null) release = await OtzariaSemanticPack.WithDeltaChainAsync(_http, dbPath, release, ct).ConfigureAwait(false);
        _otzariaRelease = release;
        if (release == null) { Report(new SemanticPackProgress { Phase = "none" }); return; }
        var (held, model) = OtzariaSemanticPack.InstalledVectors(dbPath);
        if (OtzariaSemanticPack.Status(dbPath).Fits && model == release.Model && held >= release.LibraryVersion)
        { Report(new SemanticPackProgress { Phase = "uptodate", Tag = release.Tag }); return; }
        _installingOwnFolder = true;
        CloseSearcher();
        await OtzariaSemanticPack.InstallAsync(_http, dbPath, release, CloseSearcherAndWait, Report, ct)
            .ConfigureAwait(false);
    }

    /// <summary>The folder's install lock; while another window holds it, reports <see cref="BusyElsewherePhase"/> and waits.</summary>
    private async Task<IDisposable> WaitForFolderAsync(string folder, CancellationToken ct)
    {
        for (bool told = false; ; told = true)
        {
            if (SemanticPackInstaller.TryLockFolder(folder) is { } gate) return gate;
            if (!told) Report(new SemanticPackProgress { Phase = BusyElsewherePhase });
            await Task.Delay(2000, ct).ConfigureAwait(false);
        }
    }

    /// <summary>Closes the searcher and waits until its files are let go (its running searches end), before they are
    /// replaced on disk.</summary>
    private void CloseSearcherAndWait()
    {
        CloseSearcher();
        SemanticSearcher[] open;
        lock (_lock) open = [.. _retired];
        var until = DateTime.UtcNow + TimeSpan.FromMinutes(1);
        foreach (var searcher in open)
        {
            var left = until - DateTime.UtcNow;
            if (!searcher.WaitClosed(left > TimeSpan.Zero ? left : TimeSpan.Zero))
                throw new IOException("A semantic search still holds the semantic pack's files");
        }
        lock (_lock) _retired.RemoveAll(r => r.WaitClosed(TimeSpan.Zero));
    }

    private void CloseSearcher()
    {
        lock (_lock) { RetireSearcher(); _searcher = null; _searcherDb = ""; }
    }

    // Searchers retired but maybe still in use by a running search (their files still open): waited for before files are
    // replaced or deleted; the closed ones are dropped at each retire.
    private readonly List<SemanticSearcher> _retired = new();

    private void RetireSearcher()
    {
        lock (_lock)
        {
            _retired.RemoveAll(r => r.WaitClosed(TimeSpan.Zero));
            if (_searcher == null) return;
            _searcher.Retire();
            _retired.Add(_searcher);
        }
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
        _engineSource.Dispose();
        _chunkKeys.Dispose();
    }

    /// <summary>An install from a folder writes our keyed vector set (<see cref="SemanticFolderInstall"/>): while it runs
    /// the set is let go and not opened; the next search after it opens the new one.</summary>
    public bool KeyedVectorsInstalling
    {
        get => _engineSource.OwnFolderInstalling;
        set { _engineSource.OwnFolderInstalling = value; _engineSource.Close(); }
    }
}
