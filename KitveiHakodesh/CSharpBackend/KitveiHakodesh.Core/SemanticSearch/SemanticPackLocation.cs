using System.Text.Json;
using KitveiHakodesh.Core.Common;
using MessagePack;
using SeforimSearch.Engine;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>Where a Pardes semantic pack for a library was found, and whether it fits that library.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticPackStatus
{
    /// <summary>"pardes" (pack 8 kind) or "" when nothing is installed.</summary>
    public string Kind { get; set; } = "";
    /// <summary>"library" = Pardes's own folders beside seforim.db (used in place, no copy);
    /// "app" = our folder beside the app; "" = none.</summary>
    public string Source { get; set; } = "";
    public string IndexDir { get; set; } = "";
    public string ModelDir { get; set; } = "";
    public bool Installed { get; set; }
    /// <summary>True when the pack's vectors are of this library's release (line ids match).</summary>
    public bool Fits { get; set; }
    /// <summary>The library release the vectors were made on (index commit data), and the library's own.</summary>
    public string PackLibrary { get; set; } = "";
    public string DbLibrary { get; set; } = "";
    public int Pack { get; set; }
    public string ModelId { get; set; } = "";
    public long Vectors { get; set; }
    public long Bytes { get; set; }
    public string? Problem { get; set; }
    /// <summary>A problem the tab words itself (i18n key); <see cref="Problem"/> is then the log text.</summary>
    public string? ProblemCode { get; set; }
}

/// <summary>
/// Finds the semantic pack for a seforim.db, Pardes's placement first:
/// <c>&lt;db folder&gt;\pardes.vec.lucene</c> + <c>&lt;db folder&gt;\pardes-model</c> (Pardes's own install, used in
/// place), then our own folder beside the app (<c>semantic\</c>, <see cref="AppFolder"/>).
/// </summary>
public static class SemanticPackLocation
{
    public const string IndexDirName = "pardes.vec.lucene";
    public const string ModelDirName = "pardes-model";
    public const string PackInfoName = "pardes-pack.json";
    public const string DbReleaseKey = "pardes.dbRelease";
    public const string AppFolderName = "semantic";

    /// <summary>Our own folder for packs (beside the app; the user may pick another in settings).</summary>
    public static string AppFolder => AppFileLocator.ResolveWritablePath(AppFolderName);

    /// <summary>The library release beside a seforim.db (release_info.txt), "" when there is none.</summary>
    public static string DbRelease(string dbPath)
    {
        try
        {
            string? dir = Path.GetDirectoryName(dbPath);
            string file = dir == null ? "" : Path.Combine(dir, "release_info.txt");
            return File.Exists(file) ? File.ReadAllText(file).Trim() : "";
        }
        catch (IOException) { return ""; }
        catch (UnauthorizedAccessException) { return ""; }
    }

    /// <summary>Pardes's library key: the release's last dash part without a leading v (its time stamp).</summary>
    public static string LibraryKey(string release)
    {
        string s = release.Trim();
        int dash = s.LastIndexOf('-');
        if (dash >= 0) s = s[(dash + 1)..];
        return s.StartsWith('v') ? s[1..] : s;
    }

    public static bool SameLibrary(string a, string b) =>
        a.Length > 0 && b.Length > 0 && string.Equals(LibraryKey(a), LibraryKey(b), StringComparison.Ordinal);

    /// <summary>The folder pair to use for <paramref name="dbPath"/>, with its status. Opens the index's metadata only.</summary>
    public static SemanticPackStatus Find(string dbPath, string? appFolder = null)
    {
        string dbRelease = DbRelease(dbPath);
        string? dbDir = Path.GetDirectoryName(dbPath);
        string? envModel = Environment.GetEnvironmentVariable("PARDES_MODEL_DIR");
        var candidates = new List<(string source, string index, string model)>();
        if (dbDir != null)
            candidates.Add(("library", Path.Combine(dbDir, IndexDirName),
                string.IsNullOrWhiteSpace(envModel) ? Path.Combine(dbDir, ModelDirName) : envModel!));
        string app = appFolder ?? AppFolder;
        candidates.Add(("app", Path.Combine(app, IndexDirName), Path.Combine(app, ModelDirName)));

        SemanticPackStatus? firstInstalled = null;
        foreach (var (source, index, model) in candidates)
        {
            if (!Directory.Exists(index) || !File.Exists(Path.Combine(model, SemanticQueryEmbedder.ManifestFileName)))
                continue;
            var status = Inspect(source, index, model, dbRelease);
            // Pardes's own pack beside its library fits that library by construction.
            if (source == "library" && status.Problem == null && dbRelease.Length == 0) status.Fits = true;
            if (status.Fits) return status;
            firstInstalled ??= status;
        }
        return firstInstalled ?? new SemanticPackStatus { DbLibrary = dbRelease };
    }

    private static SemanticPackStatus Inspect(string source, string index, string model, string dbRelease)
    {
        var s = new SemanticPackStatus
        {
            Kind = "pardes", Source = source, IndexDir = index, ModelDir = model, Installed = true, DbLibrary = dbRelease,
        };
        try
        {
            using (var doc = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(model, SemanticQueryEmbedder.ManifestFileName))))
                s.ModelId = doc.RootElement.TryGetProperty("id", out var id) ? id.GetString() ?? "" : "";
            string info = Path.Combine(model, PackInfoName);
            if (File.Exists(info))
            {
                using var doc = JsonDocument.Parse(File.ReadAllBytes(info));
                var r = doc.RootElement;
                if (r.TryGetProperty("pack", out var p) && p.ValueKind == JsonValueKind.Number) s.Pack = p.GetInt32();
                if (r.TryGetProperty("library", out var l) && l.ValueKind == JsonValueKind.String) s.PackLibrary = l.GetString() ?? "";
            }
            using (var set = VectorKnnIndex.Open(index, VectorFields, IdField, GroupField))
            {
                using var doc = JsonDocument.Parse(set.InfoJson());
                var r = doc.RootElement;
                if (r.TryGetProperty("vectors", out var v)) s.Vectors = v.GetInt64();
                if (r.TryGetProperty("user_data", out var ud) && ud.ValueKind == JsonValueKind.Array)
                    foreach (var pair in ud.EnumerateArray())
                        if (pair.ValueKind == JsonValueKind.Array && pair.GetArrayLength() == 2
                            && string.Equals(pair[0].GetString(), DbReleaseKey, StringComparison.Ordinal))
                            s.PackLibrary = pair[1].GetString() ?? s.PackLibrary;
            }
            s.Bytes = FolderBytes(index) + FolderBytes(model);
            s.Fits = SameLibrary(s.PackLibrary, dbRelease);
        }
        catch (Exception e) when (e is IOException or InvalidDataException or JsonException or UnauthorizedAccessException
                                      or InvalidOperationException or SeforimEngineException)
        {
            s.Problem = e.Message;
        }
        return s;
    }

    internal static readonly string[] VectorFields = ["vec", "vec_base"];
    internal const string IdField = "line_id";
    internal const string GroupField = "book_id";

    internal static long FolderBytes(string dir)
    {
        long n = 0;
        foreach (var f in new DirectoryInfo(dir).EnumerateFiles("*", SearchOption.AllDirectories)) n += f.Length;
        return n;
    }
}
