using System.Net.Http;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Search.Semantic;
using MessagePack;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>What an install or update of Otzaria's vectors would add (the engine's check-only plan), shown before anything is written:
/// from the network, or from a folder the user has.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticFolderPlan
{
    /// <summary>The folder read; "" = the network.</summary>
    public string MirrorDir { get; set; } = "";
    /// <summary>The plan was read: false when the source failed (<see cref="ErrorCode"/>) or the set is up to date.</summary>
    public bool Ok { get; set; }
    public bool UpToDate { get; set; }
    public List<SemanticFolderRelease> Releases { get; set; } = new();
    /// <summary>Pardes's pack number, of a folder with Pardes's bundle; 0 for Otzaria's vectors.</summary>
    public int Pack { get; set; }
    /// <summary>Bytes the install reads from the folder: the releases and the model's missing files.</summary>
    public long Bytes { get; set; }
    public long ModelBytes { get; set; }
    public string ModelLabel { get; set; } = "";
    /// <summary>The page words it (fullTextSearch.semantic.folder.error.*): noMirror, noBundle, damaged, noVectorsForVersion,
    /// needsAppUpdate, olderFormat, noSpace, busy, notOtzariaLibrary, noLibrary, tandem, network, rateLimited, failed.</summary>
    public string? ErrorCode { get; set; }
    public string? Error { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticFolderRelease
{
    public string Tag { get; set; } = "";
    /// <summary>The library version a delta starts from; null for a full set.</summary>
    public long? From { get; set; }
    public long To { get; set; }
    public long Bytes { get; set; }
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticFolderArgs
{
    /// <summary>The folder picker's title, in the page's language (when no folder is given).</summary>
    public string? Title { get; set; }
    public string MirrorDir { get; set; } = "";
}

/// <summary>Where the engine's vector updates read from: Otzaria's catalog and vectors releases. With a mirror folder the
/// engine answers these addresses from the folder, never the network. A test points them at a stand-in.</summary>
public sealed class SemanticVectorsSource
{
    public string CatalogUrl { get; init; } = OtzariaSemanticCatalog.CatalogUrl;
    public string ApiBase { get; init; } = "https://api.github.com/repos/Otzaria/SeforimLibrary";
    public string WebBase { get; init; } = "https://github.com/Otzaria/SeforimLibrary";
}

/// <summary>
/// Installs, updates and repairs Otzaria's semantic vectors in the engine's keyed format, for an Otzaria library, through
/// the engine's <see cref="SemanticUpdate"/>, which does all the work: Otzaria's catalog, the release of the library's own
/// version, deltas or a full set, free space first, resumed downloads, every file checked, damaged files fetched again,
/// the query model. From the network (sent by the app's own <see cref="HttpClient"/>: Windows's proxy and certificates,
/// a filter's included), or offline from Otzaria's update mirror (<c>otzaria-mirror-api.json</c> at the folder's root,
/// prepared with Otzaria's mirror tool). First a check-only plan (<see cref="Check"/>), then <see cref="Install"/>, with
/// progress and cancel. Always into our folder beside the app (<see cref="TargetDir"/>); never into a folder of
/// Otzaria's, Pardes's or Zayit's. A set that is open goes on being searched meanwhile (the engine writes a new
/// generation beside it); after <see cref="Install"/> it is opened again.
/// </summary>
public static class SemanticVectorsInstall
{
    public const string FolderName = "semantic-vectors";
    public const string MirrorIndexName = "otzaria-mirror-api.json";
    /// <summary>The engine's lock file of a running install or check (its update.rs, UPDATE_LOCK).</summary>
    private const string UpdateLockName = ".update.lock";
    /// <summary>The <see cref="SemanticPackProgress.Tag"/> of an install from a folder.</summary>
    public const string FolderTag = "folder";

    /// <summary>How long to wait before asking again while another window's install holds our folder.</summary>
    private static readonly TimeSpan BusyRetry = TimeSpan.FromSeconds(2);

    /// <summary>Our set, beside the app (installed, portable and dev alike).</summary>
    public static string TargetDir => AppFileLocator.ResolveWritablePath(FolderName);

    /// <summary>The check-only plan, from <paramref name="mirrorDir"/>, or (null) from the network through
    /// <paramref name="http"/>; nothing is downloaded or installed.</summary>
    public static SemanticFolderPlan Check(string dbPath, string? mirrorDir, HttpClient? http = null, string? target = null,
        SemanticVectorsSource? source = null, CancellationToken ct = default)
    {
        var plan = new SemanticFolderPlan { MirrorDir = mirrorDir ?? "" };
        try
        {
            using var update = Start(dbPath, mirrorDir, target ?? TargetDir, source, checkOnly: true, plan);
            if (update == null) return plan;
            var outcome = Run(update, mirrorDir == null ? http : null, null, ct);
            ct.ThrowIfCancellationRequested();
            if (outcome.Plan is { } p)
            {
                plan.Ok = true;
                plan.Bytes = p.Bytes; plan.ModelBytes = p.ModelBytes; plan.ModelLabel = p.ModelLabel;
                plan.Releases = p.Releases.Select(r => new SemanticFolderRelease { Tag = r.ReleaseTag, From = r.From, To = r.To, Bytes = r.Bytes }).ToList();
            }
            else if (outcome.UnpublishedVersion != null) Fail(plan, "noVectorsForVersion", null);
            else plan.UpToDate = true;
        }
        catch (SemanticSearchException) when (ct.IsCancellationRequested) { throw new OperationCanceledException(ct); }
        catch (SemanticSearchException e) { Fail(plan, CodeOf(e, mirrorDir == null), e.Message); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { Fail(plan, "failed", e.Message); }
        return plan;
    }

    /// <summary>Installs, updates or repairs from <paramref name="mirrorDir"/>, or (null) from the network through
    /// <paramref name="http"/>, reporting through <paramref name="report"/> in the tab's progress shape: listing,
    /// downloading with done / total bytes, unpacking, then installed (also after a repair: the set is opened again),
    /// uptodate, none (nothing published for this library), failed with a code, or cancelled (what was downloaded stays
    /// and the next install goes on from it; when <paramref name="cancelledByUser"/> says the user cancelled, it goes). While another window's install holds our folder, a network install waits
    /// for it (busyElsewhere). Returns the last phase.</summary>
    public static string Install(string dbPath, string? mirrorDir, Action<SemanticPackProgress> report, CancellationToken ct,
        HttpClient? http = null, string? target = null, SemanticVectorsSource? source = null, Func<bool>? cancelledByUser = null)
    {
        string tag = mirrorDir == null ? "" : FolderTag;
        string t = target ?? TargetDir;
        report(new SemanticPackProgress { Phase = "listing", Tag = tag });
        try
        {
            while (true)
            {
                try { return InstallOnce(); }
                catch (SemanticSearchException e) when (e.Kind == "busy" && mirrorDir == null)
                {
                    End(SemanticSearchLibrary.BusyElsewherePhase);
                    if (ct.WaitHandle.WaitOne(BusyRetry)) return Cancelled();
                }
            }
        }
        catch (SemanticSearchException e) when (e.Kind == "cancelled" || ct.IsCancellationRequested) { return Cancelled(); }
        catch (OperationCanceledException) { return Cancelled(); }
        catch (SemanticSearchException e) { return Failed(CodeOf(e, mirrorDir == null), e.Message); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return Failed("failed", e.Message); }

        string InstallOnce()
        {
            var plan = new SemanticFolderPlan();
            using var update = Start(dbPath, mirrorDir, t, source, checkOnly: false, plan);
            if (update == null) return Failed(plan.ErrorCode!, plan.Error);
            var outcome = Run(update, mirrorDir == null ? http : null, now => report(new SemanticPackProgress
            {
                Phase = now.Phase switch { "index" => "listing", "install" => "unpacking", _ => "downloading" },
                Tag = tag, Done = now.BytesDone, Total = now.BytesTotal,
            }), ct);
            if (outcome.Updated && outcome.Packages.Count > 0 && mirrorDir == null) tag = outcome.Packages[^1].ReleaseTag;
            // A newer format than this build opens (the engine leaves such a set as it is).
            if (SafeFormat(t) == "unknown") return Failed("needsAppUpdate", null);
            if (!outcome.Updated && outcome.UnpublishedVersion != null)
                return mirrorDir == null ? End("none") : Failed("noVectorsForVersion", null);
            // A model fetched alone (its files were lost) is a repair too.
            return End(outcome.Updated || outcome.Model is { Downloaded: true } ? "installed" : "uptodate");
        }

        string End(string phase) { report(new SemanticPackProgress { Phase = phase, Tag = tag }); return phase; }

        string Cancelled()
        {
            if (cancelledByUser?.Invoke() == true) DeleteDownload(t);
            return End("cancelled");
        }

        string Failed(string code, string? error)
        {
            report(new SemanticPackProgress { Phase = "failed", Tag = tag, ErrorCode = code, Error = error ?? code });
            return "failed";
        }
    }

    /// <summary>Runs <paramref name="update"/> to its end: its requests sent through <paramref name="http"/> (null: a
    /// mirror folder answers them), its progress told every 200 ms.</summary>
    private static SemanticUpdateOutcome Run(SemanticUpdate update, HttpClient? http, Action<SemanticUpdateProgress>? onProgress, CancellationToken ct)
    {
        using var cancel = ct.Register(update.Cancel);
        Task? sending = http == null ? null : Task.Factory.StartNew(() =>
        {
            try { update.ServeHttp(http, ct); }
            catch { update.Cancel(); throw; } // no one answers the update any more: it ends instead of waiting
        }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
        try
        {
            while (onProgress != null && update.Progress is { State: "running" } now)
            {
                onProgress(now);
                Thread.Sleep(200);
            }
            return update.Wait();
        }
        catch (SemanticSearchException) when (sending is { IsFaulted: true } && !ct.IsCancellationRequested)
        {
            throw new IOException(sending.Exception!.GetBaseException().Message, sending.Exception);
        }
        finally
        {
            // The update is freed only once nothing answers its requests.
            if (sending != null)
            {
                update.Cancel();
                ((IAsyncResult)sending).AsyncWaitHandle.WaitOne();
                _ = sending.Exception;
            }
        }
    }

    /// <summary>The engine's update, or null with <paramref name="plan"/>'s error set when the library or the folders do
    /// not allow one.</summary>
    private static SemanticUpdate? Start(string dbPath, string? mirrorDir, string target, SemanticVectorsSource? source, bool checkOnly,
        SemanticFolderPlan plan)
    {
        if (dbPath.Length == 0) { Fail(plan, "noLibrary", null); return null; }
        if (!SemanticSearchLibrary.IsOtzariaLibrary(dbPath)) { Fail(plan, "notOtzariaLibrary", null); return null; }
        long version = OtzariaSemanticPack.LibraryVersion(dbPath);
        if (version <= 0) { Fail(plan, "notOtzariaLibrary", null); return null; }
        if (mirrorDir != null && (mirrorDir.Length == 0 || !File.Exists(Path.Combine(mirrorDir, MirrorIndexName)))) { Fail(plan, "noMirror", null); return null; }
        if (IsTandemTarget(dbPath, target) || (mirrorDir != null && SameDir(mirrorDir, target))) { Fail(plan, "tandem", null); return null; }
        if (!checkOnly) Directory.CreateDirectory(target);
        source ??= new SemanticVectorsSource();
        return SemanticUpdate.Start(new SemanticUpdateRequest(target, version, source.CatalogUrl, source.ApiBase)
        {
            MirrorDir = mirrorDir, CheckOnly = checkOnly, FailWhenBusy = true,
            WebBase = mirrorDir == null ? source.WebBase : null, HostHttp = mirrorDir == null,
        });
    }

    /// <summary>True when <paramref name="target"/> is (or is inside) the folder Otzaria keeps its vectors in or downloads them
    /// to. (Not the whole folder around the library: this app may stand beside it, on the same drive's root too.)</summary>
    public static bool IsTandemTarget(string dbPath, string target) =>
        Inside(target, OtzariaSemanticPack.VectorsDir(dbPath)) || Inside(target, OtzariaSemanticPack.DownloadDir(dbPath));

    /// <summary>Holds our vectors against an install or a check in another window (the engine's own lock file), or null while
    /// one runs.</summary>
    internal static IDisposable? TryHold(string target)
    {
        Directory.CreateDirectory(target);
        try { return new FileStream(Path.Combine(target, UpdateLockName), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
        catch (IOException) { return null; }
    }

    /// <summary>
    /// Deletes a vector set's folder. First the pointers to the set (PREVIOUS, then CURRENT: until the last goes the set is
    /// whole), so a deletion cut short leaves only files the tab's Remove deletes: no set, and nothing the daily check would
    /// repair. Then the rest, and last, once <paramref name="held"/> is let go, the engine's lock file and the folder, which
    /// stay when another window took them that moment.
    /// </summary>
    internal static void DeleteSet(string dir, IDisposable? held)
    {
        foreach (string pointer in new[] { "PREVIOUS", "CURRENT" }) File.Delete(Path.Combine(dir, pointer));
        foreach (string sub in Directory.GetDirectories(dir)) Directory.Delete(sub, true);
        foreach (string file in Directory.GetFiles(dir))
            if (held == null || Path.GetFileName(file) != UpdateLockName) File.Delete(file);
        held?.Dispose();
        try
        {
            File.Delete(Path.Combine(dir, UpdateLockName));
            Directory.Delete(dir);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { } // another window's install begins there
    }

    /// <summary>Deletes what a cancelled install left in our folder: the downloads (the engine's <c>incoming</c>) and a model not
    /// whole yet; all of the folder when no set is in it. Nothing while another window installs there.</summary>
    internal static void DeleteDownload(string target)
    {
        if (!Directory.Exists(target)) return;
        try
        {
            using var held = TryHold(target);
            if (held == null) return;
            if (SafeFormat(target) == null) { DeleteSet(target, held); return; }
            string models = Path.Combine(target, "models");
            string[] partial = [Path.Combine(target, "incoming"),
                .. Directory.Exists(models) ? Directory.GetDirectories(models, ".staging-*") : []];
            foreach (string dir in partial)
                if (Directory.Exists(dir)) Directory.Delete(dir, true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            HandledErrorLog.Report("semantic vectors: a cancelled download is still in use", e); // the tab's Remove deletes it
        }
    }

    internal static string? SafeFormat(string dir)
    {
        try { return Directory.Exists(dir) ? SemanticEngine.VectorsFormat(dir) : null; }
        catch (SemanticSearchException) { return "unknown"; }
    }

    /// <summary>The code the tab words (he and en); <paramref name="network"/>: not from a folder.</summary>
    private static string CodeOf(SemanticSearchException e, bool network)
    {
        string m = e.Message;
        if (!network && m.Contains("oxv", StringComparison.OrdinalIgnoreCase)) return "olderFormat";
        // The set, the release or the catalog's model is of a kind this build does not read.
        if (m.Contains("unsupported", StringComparison.OrdinalIgnoreCase) || m.Contains("newer", StringComparison.OrdinalIgnoreCase)
            || m.Contains("this build supports", StringComparison.Ordinal) || m.Contains("this build reads", StringComparison.Ordinal))
            return "needsAppUpdate";
        return e.Kind switch
        {
            "not_found" when !network => "noMirror",
            "insufficient_space" => "noSpace",
            "busy" => "busy",
            "network" when network => "network",
            "rate_limited" => "rateLimited",
            _ => "failed",
        };
    }

    private static void Fail(SemanticFolderPlan plan, string code, string? error) { plan.Ok = false; plan.ErrorCode = code; plan.Error = error; }

    private static string Full(string p) => Path.GetFullPath(p).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
    private static bool SameDir(string a, string b) => string.Equals(Full(a), Full(b), StringComparison.OrdinalIgnoreCase);
    private static bool Inside(string path, string root) =>
        SameDir(path, root) || Full(path).StartsWith(Full(root) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
}
