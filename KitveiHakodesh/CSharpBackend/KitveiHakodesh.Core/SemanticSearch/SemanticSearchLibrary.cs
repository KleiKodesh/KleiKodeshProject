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
    /// <summary>What <see cref="SemanticSearchLibrary.Remove"/> would free.</summary>
    public long RemovableBytes { get; set; }
    /// <summary>The vectors are of another version of Otzaria's library than the one open: lines changed since are left out
    /// of the results until the vectors are updated.</summary>
    public bool VectorsBehind { get; set; }
    /// <summary>Why the last check for a pack or vectors failed, as the tab words it (fullTextSearch.semantic.checkError.*):
    /// network, rateLimited, needsAppUpdate, failed; null when it did not.</summary>
    public string? CheckErrorCode { get; set; }
    /// <summary>For the log.</summary>
    public string? CheckError { get; set; }
    /// <summary>What a folder to install from holds for this library: "otzaria" (Otzaria's mirror), "pardes" (Pardes's
    /// bundle), or "": nothing can be installed for it.</summary>
    public string FolderInstall { get; set; } = "";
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
    // The engine's plan for Otzaria's vectors and the library (file and version) it was made for: one reference, replaced whole.
    private volatile VectorsPlan? _vectorsPlan;
    private sealed record VectorsPlan(string DbPath, int LibraryVersion, SemanticFolderPlan Plan);
    private readonly object _lock = new();
    private SemanticSearcher? _searcher;
    private string _searcherDb = "";
    private string _readDb = ""; // the library the last search read (its pooled connections hold it), with or without a searcher
    private string _searcherSet = ""; // what the open searcher was opened on (SourceStamp): the library's and the pack's files
    private volatile string? _packCheckErrorCode, _packCheckError; // the last check of Pardes's pack list
    private volatile bool _cancelledByUser;
    private List<SemanticPackRelease>? _releases;
    private SemanticPackProgress _progress = new();
    private CancellationTokenSource? _installCts;
    private Task? _install;
    private Task? _packCheck; // under _lock: the one background reading of a pack's files (StartPackCheck)
    private CancellationTokenSource? _packCheckCts;
    private bool _disposed;
    private bool _removing; // under _lock: no install starts and no pack is opened until the removal ends

    public SemanticFeedback Feedback { get; } = new();

    public event Action<SemanticPackProgress>? ProgressChanged;

    /// <summary>Where Otzaria's vectors are read from (a test passes a stand-in).</summary>
    private readonly SemanticVectorsSource _vectorsSource;

    public SemanticSearchLibrary(HttpClient http, SemanticVectorsSource? vectorsSource = null)
    {
        _http = http;
        _vectorsSource = vectorsSource ?? new SemanticVectorsSource();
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

    /// <summary>At start, before any search: puts a pack staged for this library in place. Asked of the library's own folder too
    /// when our packs go elsewhere now (its app installed its own pack there meanwhile): what we staged there is dropped.</summary>
    public static void ApplyPendingFor(string dbPath)
    {
        string folder = FolderFor(dbPath);
        SemanticPackInstaller.ApplyPending(folder);
        if (Path.GetDirectoryName(dbPath) is { Length: > 0 } own && !string.Equals(own, folder, StringComparison.OrdinalIgnoreCase))
            SemanticPackInstaller.ApplyPending(own);
    }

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

    /// <summary>An Otzaria library: a set in the engine's keyed format when one serves it (ours beside the app, or Otzaria's in
    /// place), else a set of Otzaria's earlier format, searched as it is until the new one is installed.</summary>
    private SemanticSearchStatus OtzariaStatus(string dbPath)
    {
        string folder = SemanticVectorsInstall.TargetDir;
        var keyed = _engineSource.Status(dbPath);
        var pack = keyed ?? OtzariaSemanticPack.Status(dbPath);
        var s = new SemanticSearchStatus
        {
            LibraryKind = LibraryKind(dbPath), DbPath = dbPath, Pack = pack, Folder = folder, FolderIsDefault = true,
            FreeBytes = SemanticPackInstaller.FreeBytes(Directory.Exists(folder) ? folder : Path.GetPathRoot(Path.GetFullPath(folder))!),
            Progress = _progress, Feedback = Feedback.State(), ModelAttribution = OtzariaSemanticPack.Attribution,
            FolderInstall = File.Exists(dbPath) ? "otzaria" : "", CanRemove = CanRemove(dbPath, pack), VectorsBehind = pack is { Fits: true, SameRelease: false },
        };
        if (s.CanRemove) s.RemovableBytes = OurOtzariaDirs(dbPath).Sum(DirBytes);
        var plan = _vectorsPlan;
        if (plan != null && plan.LibraryVersion == OtzariaSemanticPack.LibraryVersion(dbPath) && string.Equals(plan.DbPath, dbPath, StringComparison.Ordinal))
        {
            if (plan.Plan.Ok)
            {
                s.AvailableTag = plan.Plan.Releases.Count > 0 ? plan.Plan.Releases[^1].Tag : plan.Plan.ModelLabel;
                s.AvailableBytes = plan.Plan.Bytes;
                if (plan.Plan.Releases.Count == 0 || plan.Plan.Releases[0].From != null) s.UpdateBytes = plan.Plan.Bytes;
                s.UpdateAvailable = OursToInstall(pack, dbPath);
            }
            // Nothing published for this version yet is no error; the tab simply offers nothing.
            else if (plan.Plan.ErrorCode is { } code and not ("noVectorsForVersion" or "busy"))
            {
                s.CheckErrorCode = code is "network" or "rateLimited" or "needsAppUpdate" ? code : "failed";
                s.CheckError = plan.Plan.Error;
            }
        }
        lock (_lock) s.Ready = File.Exists(dbPath) && (keyed != null || (_searcher != null && string.Equals(_searcherDb, dbPath, StringComparison.Ordinal)));
        return s;
    }

    /// <summary>True when this app looks after the vectors of <paramref name="dbPath"/>: ours are installed, or no other
    /// app's are in place, or ours do not open and Otzaria's serve meanwhile (ours are then repaired). Vectors Otzaria installed are used in place, and Otzaria updates them; found damaged, they are left to
    /// it, and ours, beside the app, serve the library.</summary>
    private bool OursToInstall(SemanticPackStatus pack, string dbPath) =>
        pack.Source == "app" || _engineSource.OursIsBroken() || pack.ProblemCode == SemanticPackLocation.DamagedCode || (OtzariaSemanticPack.IsOurs(dbPath) && !(pack.Installed && !pack.InstalledByApp));

    /// <summary>True when our vectors are to be updated with no question: ours are installed, and the library was updated
    /// since, or they are damaged. Another model at the same library version waits for the user's click or the next library
    /// update, as Otzaria does; and nothing is updated when the user turned library updates off.</summary>
    public bool ShouldUpdateVectors(string dbPath)
    {
        if (AppSettingsRegistry.GetTurnOffLibraryUpdates() || !IsOtzariaLibrary(dbPath)) return false;
        var s = OtzariaStatus(dbPath);
        if (!s.UpdateAvailable) return false;
        bool ourKeyed = Directory.Exists(SemanticVectorsInstall.TargetDir) && SemanticVectorsInstall.SafeFormat(SemanticVectorsInstall.TargetDir) != null;
        if (s.Pack.Source == "app")
            return s.Pack.Pack < OtzariaSemanticPack.LibraryVersion(dbPath) || _vectorsPlan is { Plan.Releases.Count: 0 };
        return ourKeyed // ours are there and do not open: repaired
            || (s.Pack is { Installed: true, InstalledByApp: true } && s.Pack.Pack < OtzariaSemanticPack.LibraryVersion(dbPath));
    }

    /// <summary>True when what this app installed for <paramref name="dbPath"/> is to be updated with no question: Otzaria's vectors
    /// by <see cref="ShouldUpdateVectors"/>; a Pardes pack of ours that fits, when a better one is there, unless the user turned
    /// library updates off, or that very pack was downloaded before and failed its check.</summary>
    public bool ShouldUpdate(string dbPath)
    {
        if (dbPath.Length == 0) return false;
        if (IsOtzariaLibrary(dbPath)) return ShouldUpdateVectors(dbPath);
        if (AppSettingsRegistry.GetTurnOffLibraryUpdates()) return false;
        var s = Status(dbPath);
        return s.Pack.Fits && s.UpdateAvailable && IsManaged(s.Pack, s.Folder)
            && SemanticPackReleases.NewestFor(_releases!, SemanticPackLocation.DbRelease(dbPath)) is { } newest
            && !SemanticPackInstaller.HasFailed(s.Folder, newest);
    }

    private static long DirBytes(string dir)
    {
        try { return Directory.Exists(dir) ? new DirectoryInfo(dir).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length) : 0; }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return 0; } // changing right now
    }

    public SemanticSearchStatus Status(string dbPath)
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
            Progress = _progress, Feedback = Feedback.State(), CanRemove = CanRemove(dbPath, pack),
            CheckErrorCode = _packCheckErrorCode, CheckError = _packCheckError, FolderInstall = UsesPardesPack(dbPath) && File.Exists(dbPath) ? "pardes" : "",
        };
        if (s.CanRemove) s.RemovableBytes = (IsManaged(pack, folder) ? pack.Bytes : 0) + SemanticPackInstaller.Leftovers(folder).Sum(DirBytes);
        if (dbRelease.Length == 0 && !pack.Fits)
            s.Unsupported = s.LibraryKind == "otzaria" ? "otzariaLibrary" : "noLibraryRelease";
        var newest = _releases == null ? null : SemanticPackReleases.NewestFor(_releases, dbRelease);
        if (newest != null)
        {
            s.AvailableTag = newest.Tag;
            s.AvailableBytes = newest.BundleBytes;
            if (IsManaged(pack, folder) && pack.Fits && newest.Updates.TryGetValue(pack.Pack, out var u)) s.UpdateBytes = u.Size;
            s.UpdateAvailable = SemanticPackReleases.IsNewer(newest, pack, dbRelease);
        }
        lock (_lock)
        {
            s.Ready = _searcher != null && string.Equals(_searcherDb, dbPath, StringComparison.Ordinal) && File.Exists(dbPath);
            if (s.Ready) s.ModelAttribution = _searcher!.ModelAttribution;
        }
        return s;
    }

    /// <summary>Asks for a newer pack (network): Otzaria's vectors for an Otzaria library (the engine's check-only plan), else
    /// Pardes's pack list. A check that fails (offline, a site that answers something else) is no exception: the status says
    /// why (<see cref="SemanticSearchStatus.CheckErrorCode"/>), and what was known before stays.</summary>
    public async Task CheckForUpdatesAsync(CancellationToken ct, string? dbPath = null)
    {
        if (dbPath is { Length: > 0 } && IsOtzariaLibrary(dbPath))
        {
            if (_install is { IsCompleted: false }) return; // the install holds the set
            int version = OtzariaSemanticPack.LibraryVersion(dbPath);
            var plan = await Task.Run(() => SemanticVectorsInstall.Check(dbPath, null, _http, source: _vectorsSource, ct: ct), ct).ConfigureAwait(false);
            _vectorsPlan = new VectorsPlan(dbPath, version, plan);
            RemoveOldOtzariaSet(dbPath); // left by an install whose old files were in use
            return;
        }
        try
        {
            _releases = await SemanticPackReleases.ListAsync(_http, ct).ConfigureAwait(false);
            _packCheckErrorCode = _packCheckError = null;
        }
        catch (Exception e) when (!ct.IsCancellationRequested && e is HttpRequestException or OperationCanceledException or IOException)
        {
            _packCheckError = e.Message;
            _packCheckErrorCode = "network";
        }
    }

    /// <summary>A search by meaning on the library's semantic source, picked here each time
    /// (<see cref="SemanticEngineSource"/>): a keyed vector set when one is there, else the pack.</summary>
    public SemanticSearchResult Search(string dbPath, SemanticSearchRequest request)
    {
        try
        {
            if (!ResolveBooks(dbPath, request)) return new SemanticSearchResult { Ready = true };
            if (_engineSource.Search(dbPath, request) is { } onKeyedSet) return onKeyedSet;
        }
        // The library or the set went away or is busy at this moment.
        catch (Exception e) when (e is not (OutOfMemoryException or OperationCanceledException))
        {
            return new SemanticSearchResult { Ready = false, Error = e.Message };
        }
        // A damaged pack is set aside (SemanticPackLocation.MarkDamaged), and another that is there answers in its place.
        for (int attempt = 0; ; attempt++)
        {
            SemanticSearcher? searcher = null;
            try
            {
                searcher = Lease(dbPath);
                return searcher.Search(request);
            }
            catch (SemanticPackDamagedException) when (attempt < 3) { CloseSearcher(); }
            catch (SemanticPackInDoubtException e)
            {
                StartPackCheck(e.Pack);
                return new SemanticSearchResult { Ready = false, Error = e.Message };
            }
            catch (Exception e) when (e is not (OutOfMemoryException or OperationCanceledException))
            {
                return new SemanticSearchResult { Ready = false, Error = e.Message };
            }
            finally { searcher?.Release(); }
        }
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
        SemanticSearcher? searcher = null;
        try
        {
            searcher = Lease(dbPath);
            searcher.Warm();
        }
        catch (Exception e) when (e is not (OutOfMemoryException or OperationCanceledException))
        {
            // Not ready, or damaged: the tab says so, and a search reports it. Warming is only for speed.
            if (e is SemanticPackDamagedException) CloseSearcher();
            else if (e is SemanticPackInDoubtException doubt) StartPackCheck(doubt.Pack);
        }
        finally { searcher?.Release(); }
    }

    /// <summary>The library's searcher, opened once and leased for one use (the caller releases it):
    /// closing or replacing it never frees it under a running search.</summary>
    private SemanticSearcher Lease(string dbPath)
    {
        lock (_lock)
        {
            // No library file (none chosen, or its app uninstalled): not ready, never a pack opened over a missing library.
            // What is left open (no library now, or its library gone) is let go at this search: the searcher, and the pooled
            // reads the searches left, also when an earlier search let the searcher go. So an uninstaller can delete the files.
            if (dbPath.Length == 0 || !File.Exists(dbPath))
            {
                if (_readDb.Length > 0 && (dbPath.Length == 0 || !File.Exists(_readDb)))
                {
                    CloseSearcher();
                    _readDb = "";
                    KitveiHakodesh.Core.SeforimDb.SeforimDbQueries.ReleaseAllConnections();
                }
                throw new InvalidOperationException("The library is not there");
            }
            if (_removing) throw new InvalidOperationException("The semantic pack is being removed");
            // Otzaria may put another set in place while we are open, of another model too: model and vectors
            // are then opened anew together, never one model's query on the other's vectors. A changed library file
            // (an update) needs its chunk keys built again: a new searcher too.
            // A pack (or a library of another release) put in place while we are open is opened anew the same way.
            string set = SemanticPackLocation.DbRelease(dbPath) + "\n"
                + (_searcher == null ? "" : SemanticPackLocation.FilesOf(_searcher.Pack.IndexDir, _searcher.Pack.ModelDir).Stamp);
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
            // Another library is open now: the pooled reads of the last one hold its file (and its -wal and -shm), which its
            // app may want to replace or delete.
            if (_readDb.Length > 0 && !string.Equals(_readDb, dbPath, StringComparison.Ordinal))
                KitveiHakodesh.Core.SeforimDb.SeforimDbQueries.ReleaseAllConnections();
            _readDb = dbPath;
            // A pack staged for this library, or a swap cut short there: put in place now that nothing reads it.
            try { ApplyPendingFor(dbPath); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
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
            _searcherSet = SemanticPackLocation.DbRelease(dbPath) + "\n" + pack.Files;
            _searcher.TryAcquire();
            return _searcher;
        }
    }

    private volatile bool _installingOwnFolder;

    /// <summary>
    /// Reads the pack's files in the background, one reading at a time, after an error that may mean damage; the search it
    /// failed has answered already. Damage found: the pack is marked, let go, and the page is told ("damaged"), so the tab says so.
    /// <see cref="StopPackCheck"/> ends it before the files are deleted or replaced.
    /// </summary>
    private void StartPackCheck(SemanticPackStatus pack)
    {
        lock (_lock)
        {
            if (_disposed || _removing || _installingOwnFolder || _packCheck is { IsCompleted: false }) return;
            _packCheckCts?.Dispose();
            _packCheckCts = new CancellationTokenSource();
            var ct = _packCheckCts.Token;
            _packCheck = Task.Run(() =>
            {
                try
                {
                    if (SemanticPackLocation.FindDamage(pack, ct) is not { } damage) return;
                    SemanticPackLocation.MarkDamaged(pack, damage);
                    CloseSearcher();
                    bool installing;
                    lock (_lock) installing = _install is { IsCompleted: false };
                    if (!installing) Report(new SemanticPackProgress { Phase = "damaged" }); // (an install tells its own end)
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
                catch (Exception e) { KitveiHakodesh.Core.Common.HandledErrorLog.Report("semantic pack: its files could not be checked", e); }
            }, CancellationToken.None);
        }
    }

    /// <summary>Stops the background reading and waits until it let the files go (at most one read of a megabyte). Never called
    /// with <see cref="_lock"/> held, which the reading's end takes.</summary>
    private void StopPackCheck()
    {
        Task? running;
        lock (_lock)
        {
            running = _packCheck;
            if (running is not { IsCompleted: false }) return;
            _packCheckCts!.Cancel();
        }
        running.Wait();
    }

    public SemanticPackProgress Progress => _progress;

    /// <summary>Another window of the app is installing into the same folder: this install waits for it (then usually
    /// finds the pack up to date). Cancel stops the wait.</summary>
    public const string BusyElsewherePhase = "busyElsewhere";

    /// <summary>True when the library is served by Pardes's pack (its own, Pardes's or Zayit's library), so a folder to install
    /// from holds Pardes's bundle; false for Otzaria's (its mirror).</summary>
    public static bool UsesPardesPack(string dbPath) =>
        dbPath.Length > 0 && !IsOtzariaLibrary(dbPath) && SemanticPackLocation.DbRelease(dbPath).Length > 0;

    /// <summary>What an install of Pardes's bundle from <paramref name="bundleDir"/> would add; nothing is written.</summary>
    public static SemanticFolderPlan CheckPackFolder(string dbPath, string bundleDir)
    {
        var plan = new SemanticFolderPlan { MirrorDir = bundleDir };
        try
        {
            var release = SemanticPackReleases.FromFolder(bundleDir);
            if (release == null) { plan.ErrorCode = "noBundle"; return plan; }
            plan.Pack = release.Pack;
            plan.Bytes = release.BundleBytes;
            plan.UpToDate = !SemanticPackReleases.IsNewer(release, SemanticPackLocation.Find(dbPath, FolderFor(dbPath)), SemanticPackLocation.DbRelease(dbPath));
            plan.Ok = !plan.UpToDate;
        }
        catch (NotSupportedException e) { plan.ErrorCode = "needsAppUpdate"; plan.Error = e.Message; }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            plan.ErrorCode = SemanticPackInstaller.CodeOf(e);
            plan.Error = e.Message;
        }
        return plan;
    }

    /// <summary>Starts installing the newest pack for the library: downloaded, or Pardes's bundle in
    /// <paramref name="bundleDir"/> (no-op while one runs, or a removal). <paramref name="automatic"/>: not asked for by the
    /// user (<see cref="ShouldUpdate"/>).</summary>
    public void StartInstall(string dbPath, string? bundleDir = null, bool automatic = false)
    {
        lock (_lock)
        {
            if (_removing || _install is { IsCompleted: false }) return;
            _installCts = new CancellationTokenSource();
            _cancelledByUser = false;
            var ct = _installCts.Token;
            // from now on, not from when its thread begins: who asks at once is not told the end of the install before
            _progress = new SemanticPackProgress { Phase = "listing" };
            _install = Task.Run(async () =>
            {
                try
                {
                    // No library: no pack to download for it.
                    if (dbPath.Length == 0) { Report(new SemanticPackProgress { Phase = "none" }); return; }
                    Report(new SemanticPackProgress { Phase = "listing" });
                    if (IsOtzariaLibrary(dbPath)) { InstallOtzaria(dbPath, ct); return; }
                    string dbRelease = SemanticPackLocation.DbRelease(dbPath);
                    SemanticPackRelease? newest;
                    if (bundleDir != null)
                        newest = SemanticPackReleases.FromFolder(bundleDir) ?? throw new FileNotFoundException("No pack in " + bundleDir);
                    else
                    {
                        _releases = await SemanticPackReleases.ListAsync(_http, ct).ConfigureAwait(false);
                        _packCheckErrorCode = _packCheckError = null;
                        newest = SemanticPackReleases.NewestFor(_releases, dbRelease);
                    }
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
                    if (!inUse) { _installingOwnFolder = true; StopPackCheck(); CloseSearcher(); }
                    await new SemanticPackInstaller(_http, folder, () => _cancelledByUser, automatic).InstallAsync(newest, installed, swapNow: !inUse, Report, ct)
                        .ConfigureAwait(false);
                    // A search during the download may have opened another app's pack: the next one opens ours.
                    if (!inUse) CloseSearcher();
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested) { Report(new SemanticPackProgress { Phase = "cancelled" }); }
                catch (Exception e)
                {
                    KitveiHakodesh.Core.Common.HandledErrorLog.Report("semantic pack install", e);
                    Report(new SemanticPackProgress { Phase = "failed", Error = e.Message, ErrorCode = SemanticPackInstaller.CodeOf(e) });
                }
                finally { _installingOwnFolder = false; }
            }, ct);
        }
    }

    /// <summary>The user's cancel: what was downloaded so far goes too. (A service that stops only stops the download, which
    /// goes on from there at the next install.)</summary>
    public void CancelInstall()
    {
        _cancelledByUser = true;
        _installCts?.Cancel();
    }

    /// <summary>
    /// True when there is something of ours to delete: our pack in our download folder or what a failed download left there,
    /// our vectors beside the app (a half-done download too), or Otzaria's earlier vectors beside the library this app downloads itself. Never
    /// another app's own copy.
    /// </summary>
    public static bool CanRemove(string dbPath, SemanticPackStatus pack) =>
        IsOtzariaLibrary(dbPath)
            ? OurOtzariaDirs(dbPath).Any(Directory.Exists)
            : IsManaged(pack, FolderFor(dbPath)) || SemanticPackInstaller.Leftovers(FolderFor(dbPath)).Length > 0;

    /// <summary>
    /// Deletes the library's pack (vectors, model, half-done downloads) to free the disk; it can be downloaded
    /// again. Throws <see cref="SemanticRefusedException"/> when a download runs or the pack is not ours to delete, and an
    /// <see cref="IOException"/> when a file is in use. Returns the bytes freed. Until it ends no install starts and nothing of
    /// it is opened (<see cref="_removing"/>, <see cref="SemanticEngineSource.Hold"/>), with no lock held: the searches that run
    /// need it to end, and the progress is told to the page.
    /// </summary>
    public long Remove(string dbPath)
    {
        if (dbPath.Length == 0) throw new SemanticRefusedException("noLibrary", "No library: no semantic pack to remove");
        lock (_lock)
        {
            if (_removing || _install is { IsCompleted: false }) throw new SemanticRefusedException("busy", "A semantic pack download is running");
            _removing = true;
        }
        long freed;
        try { StopPackCheck(); freed = IsOtzariaLibrary(dbPath) ? RemoveVectors(dbPath) : RemovePack(dbPath); }
        finally { lock (_lock) _removing = false; }
        Report(new SemanticPackProgress { Phase = "removed" });
        return freed;
    }

    private long RemovePack(string dbPath)
    {
        string folder = FolderFor(dbPath);
        var pack = SemanticPackLocation.Find(dbPath, folder);
        if (!CanRemove(dbPath, pack)) throw NotOurs();
        using var gate = SemanticPackInstaller.TryLockFolder(folder) ?? throw OtherWindow();
        CloseSearcherAndWait();
        return SemanticPackInstaller.Remove(folder, IsManaged(pack, folder));
    }

    private long RemoveVectors(string dbPath)
    {
        string target = SemanticVectorsInstall.TargetDir;
        string[] dirs = OurOtzariaDirs(dbPath);
        if (dirs.Length == 0) throw NotOurs();
        using var gate = SemanticVectorsInstall.TryHold(target) ?? throw OtherWindow();
        // the files of both (the engine's set, and the mapped set of the earlier format) are let go before they are deleted
        CloseSearcherAndWait();
        using var closed = _engineSource.Hold();
        long freed = dirs.Sum(DirBytes);
        // The set of the earlier format first: once ours is gone it would serve again.
        foreach (string dir in dirs.Where(d => d != target)) SemanticVectorsInstall.DeleteSet(dir, null);
        SemanticVectorsInstall.DeleteSet(target, gate);
        freed += DeleteChunkKeys(dbPath);
        _vectorsPlan = null;
        return freed;
    }

    private static SemanticRefusedException NotOurs() => new("notOurs", "This semantic pack belongs to another app and is not removed here");
    private static SemanticRefusedException OtherWindow() => new("busy", "A semantic pack download is running in another window of the app");

    /// <summary>Otzaria's vectors for the library's version from the network, into our folder beside the app: a new set, an
    /// update or a repair (the engine decides). A set of Otzaria's earlier format goes on being searched until then.</summary>
    private void InstallOtzaria(string dbPath, CancellationToken ct)
    {
        if (!OursToInstall(_engineSource.Status(dbPath) ?? OtzariaSemanticPack.Status(dbPath), dbPath))
            throw new SemanticRefusedException("otzariasOwn", "Otzaria installed these vectors and keeps them up to date; they are not replaced here");
        string phase = SemanticVectorsInstall.Install(dbPath, null, p =>
        {
            // Before the end is told: the page then asks for the status, and finds the new set.
            if (p.Phase is "installed" or "uptodate") VectorsInstalled(dbPath);
            Report(p);
        }, ct, _http, source: _vectorsSource, cancelledByUser: () => _cancelledByUser);
        if (phase == "none") _vectorsPlan = null;
    }

    /// <summary>Our vectors were installed, updated or repaired: the next search opens them, and a set of Otzaria's earlier
    /// format this app installed goes.</summary>
    public void VectorsInstalled(string dbPath)
    {
        _vectorsPlan = null;
        _engineSource.Close();
        RemoveOldOtzariaSet(dbPath);
    }

    /// <summary>The folders of Otzaria's vectors that are this app's: ours beside the app; and beside the library this app
    /// downloads itself, the set, download and models of the earlier format.</summary>
    private static string[] OurOtzariaDirs(string dbPath)
    {
        var dirs = new List<string> { SemanticVectorsInstall.TargetDir };
        if (LibraryKind(dbPath) == "own")
        {
            dirs.AddRange([OtzariaSemanticPack.VectorsDir(dbPath), OtzariaSemanticPack.DownloadDir(dbPath), RemovedDir(dbPath)]);
            dirs.AddRange(OtzariaSemanticModel.All.Select(m => OtzariaSemanticPack.ModelDir(dbPath, m)));
        }
        return dirs.Where(d => Directory.Exists(d) && Directory.EnumerateFileSystemEntries(d).Any()).ToArray();
    }

    /// <summary>True when a set's <c>incoming</c> holds a file that is not our earlier installer's: that one made the folder at each
    /// install and never removed it, and left there at most what it had been unpacking (<c>.expanding-*</c>).</summary>
    private static bool OtzariaDownloadsInto(string incoming) =>
        Directory.Exists(incoming)
        && Directory.EnumerateFileSystemEntries(incoming).Any(e => !Path.GetFileName(e).StartsWith(".expanding-", StringComparison.Ordinal));

    private static string RemovedDir(string dbPath) => Path.Combine(OtzariaSemanticPack.Root(dbPath), "vectors-removed-by-kitvei-hakodesh");

    /// <summary>
    /// Deletes a set of Otzaria's earlier format that this app installed (<see cref="OtzariaSemanticPack.IsOurs"/>), once our
    /// new set serves the library; never Otzaria's own, nor what Otzaria is downloading (its <c>vectors-download</c>, and the
    /// files in the set's <c>incoming</c>, with which the set waits). Moved aside whole first, which fails when a file of it is open
    /// (Otzaria searching with it): it then stays as it was, for a later try. The model folders beside Otzaria's library
    /// stay, as Otzaria may use them.
    /// </summary>
    private void RemoveOldOtzariaSet(string dbPath)
    {
        try
        {
            string vectors = OtzariaSemanticPack.VectorsDir(dbPath), removed = RemovedDir(dbPath);
            if (Directory.Exists(removed)) Directory.Delete(removed, true); // a deletion cut short
            // Without a set (and not beside our own library) the folder is not known to be ours: Otzaria may be downloading into it.
            if (!Directory.Exists(vectors) || !OtzariaSemanticPack.IsOurs(dbPath)
                || (OtzariaSemanticPack.SetStamp(dbPath).Length == 0 && LibraryKind(dbPath) != "own")
                || (LibraryKind(dbPath) != "own" && OtzariaDownloadsInto(Path.Combine(vectors, "incoming")))
                || _engineSource.Status(dbPath) is not { Source: "app" }) return;
            CloseSearcherAndWait();
            Directory.Move(vectors, removed);
            Directory.Delete(removed, true);
            if (LibraryKind(dbPath) == "own")
            {
                if (Directory.Exists(OtzariaSemanticPack.DownloadDir(dbPath))) Directory.Delete(OtzariaSemanticPack.DownloadDir(dbPath), true);
                foreach (var model in OtzariaSemanticModel.All)
                    if (Directory.Exists(OtzariaSemanticPack.ModelDir(dbPath, model))) Directory.Delete(OtzariaSemanticPack.ModelDir(dbPath, model), true);
            }
            DeleteChunkKeys(dbPath);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            KitveiHakodesh.Core.Common.HandledErrorLog.Report("semantic vectors: the earlier set is in use and is removed later", e);
        }
    }

    /// <summary>Deletes the library's chunk keys (beside the app; only a set of the earlier format is searched with them),
    /// a build of them stopped first. Returns the bytes freed.</summary>
    private long DeleteChunkKeys(string dbPath)
    {
        long freed = 0;
        _chunkKeys.Forget(dbPath);
        string keys = Path.GetDirectoryName(OtzariaChunkKeys.StorePath(dbPath))!;
        if (Directory.Exists(keys))
            foreach (var f in new DirectoryInfo(keys).EnumerateFiles())
            {
                long bytes = f.Length;
                try { f.Delete(); freed += bytes; }
                catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
        return freed;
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
            Phase = p.Phase, Done = p.Done, Total = p.Total, Tag = p.Tag, Error = p.Error, ErrorCode = p.ErrorCode, NeedsRestart = p.NeedsRestart,
        };
        ProgressChanged?.Invoke(_progress);
    }

    public void Dispose()
    {
        _installCts?.Cancel(); // (what was downloaded stays: only the user's own cancel deletes it)
        lock (_lock) _disposed = true;
        StopPackCheck();
        CloseSearcher();
        KitveiHakodesh.Core.SeforimDb.SeforimDbQueries.ReleaseAllConnections();
        _engineSource.Dispose();
        _chunkKeys.Dispose();
    }
}
