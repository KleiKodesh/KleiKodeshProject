using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Search.Semantic;
using MessagePack;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>What an install from a folder would add (the engine's check-only plan), shown before anything is written.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticFolderPlan
{
    public string MirrorDir { get; set; } = "";
    /// <summary>The plan was read: false when the folder failed (<see cref="ErrorCode"/>) or the set is up to date.</summary>
    public bool Ok { get; set; }
    public bool UpToDate { get; set; }
    public List<SemanticFolderRelease> Releases { get; set; } = new();
    /// <summary>Bytes the install reads from the folder: the releases and the model's missing files.</summary>
    public long Bytes { get; set; }
    public long ModelBytes { get; set; }
    public string ModelLabel { get; set; } = "";
    /// <summary>The page words it (fullTextSearch.semantic.folder.error.*): noMirror, noVectorsForVersion,
    /// needsAppUpdate, olderFormat, noSpace, busy, notOtzariaLibrary, noLibrary, tandem, failed.</summary>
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
    public string MirrorDir { get; set; } = "";
}

/// <summary>Where the engine's vector updates read from (Otzaria's catalog and vectors releases; with a mirror folder
/// the engine answers these URLs from the folder, never the network). A test points them at a stand-in.</summary>
public sealed class SemanticFolderSource
{
    public string CatalogUrl { get; init; } = OtzariaSemanticCatalog.CatalogUrl;
    public string ApiBase { get; init; } = "https://api.github.com/repos/Otzaria/SeforimLibrary";
}

/// <summary>
/// Installs Otzaria's semantic vectors from a folder the user has, offline: Otzaria's update mirror
/// (<c>otzaria-mirror-api.json</c> at its root, prepared with Otzaria's mirror tool), through the engine's
/// <see cref="SemanticUpdate"/> (<see cref="SemanticUpdateRequest.MirrorDir"/>). First a check-only plan
/// (<see cref="Check"/>: releases, size), then the install (<see cref="Install"/>) with progress and cancel, into our
/// folder beside the app (<see cref="TargetDir"/>, <see cref="AppFileLocator"/>); never into a folder of Otzaria's,
/// Pardes's or Zayit's (tandem: those apps install their own sets).
/// </summary>
public static class SemanticFolderInstall
{
    public const string FolderName = "semantic-vectors";
    public const string MirrorIndexName = "otzaria-mirror-api.json";

    /// <summary>Our set, beside the app (installed, portable and dev alike).</summary>
    public static string TargetDir => AppFileLocator.ResolveWritablePath(FolderName);

    /// <summary>The check-only plan for <paramref name="mirrorDir"/>; nothing is written.</summary>
    public static SemanticFolderPlan Check(string dbPath, string mirrorDir, string? target = null, SemanticFolderSource? source = null,
        CancellationToken ct = default)
    {
        var plan = new SemanticFolderPlan { MirrorDir = mirrorDir };
        try
        {
            using var update = Start(dbPath, mirrorDir, target ?? TargetDir, source, checkOnly: true, plan);
            if (update == null) return plan;
            using (ct.Register(update.Cancel))
            {
                var outcome = update.Wait();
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
        }
        catch (SemanticSearchException e) { Fail(plan, CodeOf(e), e.Message); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { Fail(plan, "failed", e.Message); }
        return plan;
    }

    /// <summary>Installs from <paramref name="mirrorDir"/>, reporting through <paramref name="report"/> in the tab's
    /// progress shape (downloading with done / total bytes, then installed, uptodate, failed or cancelled).
    /// <paramref name="closeVectors"/> lets go of an open set in the target first.</summary>
    public static void Install(string dbPath, string mirrorDir, Action<SemanticPackProgress> report, CancellationToken ct,
        string? target = null, SemanticFolderSource? source = null, Action? closeVectors = null)
    {
        var plan = new SemanticFolderPlan { MirrorDir = mirrorDir };
        var p = new SemanticPackProgress { Phase = "listing", Tag = "folder" };
        report(p);
        try
        {
            closeVectors?.Invoke();
            using var update = Start(dbPath, mirrorDir, target ?? TargetDir, source, checkOnly: false, plan);
            if (update == null) { Failed(plan.ErrorCode!, plan.Error); return; }
            using (ct.Register(update.Cancel))
            {
                while (update.Progress is { State: "running" } now)
                {
                    p = new SemanticPackProgress { Phase = "downloading", Tag = "folder", Done = now.BytesDone, Total = now.BytesTotal };
                    report(p);
                    Thread.Sleep(200);
                }
                var outcome = update.Wait();
                ct.ThrowIfCancellationRequested();
                string t = target ?? TargetDir;
                if (SafeFormat(t) == "unknown") { Failed("needsAppUpdate", null); return; }
                if (!outcome.Updated && outcome.UnpublishedVersion != null) { Failed("noVectorsForVersion", null); return; }
                report(new SemanticPackProgress { Phase = outcome.Updated ? "installed" : "uptodate", Tag = "folder" });
            }
        }
        catch (SemanticSearchException e) when (e.Kind == "cancelled") { report(new SemanticPackProgress { Phase = "cancelled", Tag = "folder" }); }
        catch (OperationCanceledException) { report(new SemanticPackProgress { Phase = "cancelled", Tag = "folder" }); }
        catch (SemanticSearchException e) { Failed(CodeOf(e), e.Message); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { Failed("failed", e.Message); }

        void Failed(string code, string? error) =>
            report(new SemanticPackProgress { Phase = "failed", Tag = "folder", ErrorCode = code, Error = error ?? code });
    }

    /// <summary>The engine's update for the folder, or null with <paramref name="plan"/>'s error set when the library or
    /// the folders do not allow one.</summary>
    private static SemanticUpdate? Start(string dbPath, string mirrorDir, string target, SemanticFolderSource? source, bool checkOnly,
        SemanticFolderPlan plan)
    {
        if (dbPath.Length == 0) { Fail(plan, "noLibrary", null); return null; }
        if (!SemanticSearchLibrary.IsOtzariaLibrary(dbPath)) { Fail(plan, "notOtzariaLibrary", null); return null; }
        long version = OtzariaSemanticPack.LibraryVersion(dbPath);
        if (version <= 0) { Fail(plan, "notOtzariaLibrary", null); return null; }
        if (mirrorDir.Length == 0 || !File.Exists(Path.Combine(mirrorDir, MirrorIndexName))) { Fail(plan, "noMirror", null); return null; }
        if (IsTandemTarget(dbPath, target) || SameDir(mirrorDir, target)) { Fail(plan, "tandem", null); return null; }
        string format = SafeFormat(target) ?? "";
        if (format == "unknown") { Fail(plan, "needsAppUpdate", null); return null; }
        if (!checkOnly) Directory.CreateDirectory(target);
        source ??= new SemanticFolderSource();
        return SemanticUpdate.Start(new SemanticUpdateRequest(target, version, source.CatalogUrl, source.ApiBase)
        {
            MirrorDir = mirrorDir, CheckOnly = checkOnly, FailWhenBusy = true,
        });
    }

    /// <summary>True when <paramref name="target"/> is (or is inside) a folder another app keeps its library or vectors
    /// in: Otzaria's vectors folder, or the library's own folder of an Otzaria / Pardes / Zayit install.</summary>
    public static bool IsTandemTarget(string dbPath, string target)
    {
        if (SameDir(target, OtzariaSemanticPack.VectorsDir(dbPath))) return true;
        if (string.Equals(SemanticSearchLibrary.LibraryKind(dbPath), "own", StringComparison.Ordinal)) return false;
        return Inside(target, OtzariaSemanticPack.Root(dbPath));
    }

    internal static string? SafeFormat(string dir)
    {
        try { return Directory.Exists(dir) ? SemanticEngine.VectorsFormat(dir) : null; }
        catch (SemanticSearchException) { return "unknown"; }
    }

    private static string CodeOf(SemanticSearchException e)
    {
        string m = e.Message;
        if (m.Contains("oxv", StringComparison.OrdinalIgnoreCase)) return "olderFormat";
        if (m.Contains("unsupported", StringComparison.OrdinalIgnoreCase) || m.Contains("newer", StringComparison.OrdinalIgnoreCase)) return "needsAppUpdate";
        return e.Kind switch
        {
            "not_found" => "noMirror",
            "insufficient_space" => "noSpace",
            "busy" => "busy",
            _ => "failed",
        };
    }

    private static void Fail(SemanticFolderPlan plan, string code, string? error) { plan.Ok = false; plan.ErrorCode = code; plan.Error = error; }

    private static string Full(string p) => Path.GetFullPath(p).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
    private static bool SameDir(string a, string b) => string.Equals(Full(a), Full(b), StringComparison.OrdinalIgnoreCase);
    private static bool Inside(string path, string root) =>
        SameDir(path, root) || Full(path).StartsWith(Full(root) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
}
