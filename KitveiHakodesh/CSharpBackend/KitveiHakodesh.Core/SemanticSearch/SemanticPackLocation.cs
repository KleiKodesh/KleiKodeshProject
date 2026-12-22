using System.Text.Json;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.Settings;
using MessagePack;
using KitveiHakodesh.Semantic.Pardes;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>Where a Pardes semantic pack for a library was found, and whether it fits that library.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class SemanticPackStatus
{
    /// <summary>"pardes" (pack 8 kind) or "" when nothing is installed.</summary>
    public string Kind { get; set; } = "";
    /// <summary>"library" = Pardes's own folders beside seforim.db (used in place, no copy);
    /// "app" = our folder beside the app; "pardes" = beside Pardes's own library, while another library is
    /// open (used in place); "" = none.</summary>
    public string Source { get; set; } = "";
    public string IndexDir { get; set; } = "";
    public string ModelDir { get; set; } = "";
    public bool Installed { get; set; }
    /// <summary>True when this app installed the pack: only such a pack is updated or removed here.</summary>
    public bool InstalledByApp { get; set; }
    /// <summary>True when the pack can search this library: a readable model, vectors of that model, and a library
    /// with a release. The release may differ (<see cref="SameRelease"/>): SeforimLibrary keeps a line's id from
    /// release to release, so vectors of another one miss only the lines changed in between (Pardes's own rule).</summary>
    public bool Fits { get; set; }
    /// <summary>The vectors were made on this library's very release.</summary>
    public bool SameRelease { get; set; }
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
/// Finds the semantic pack for a seforim.db (a usable one this app installed first, then the highest pack number, then
/// one of the library's very release, then in this order):
/// <c>&lt;db folder&gt;\pardes.vec.lucene</c> + <c>&lt;db folder&gt;\pardes-model</c> (Pardes's own install, used in
/// place), then our own folder beside the app (<c>semantic\</c>, <see cref="AppFolder"/>), then the folders of
/// Pardes's own library (<see cref="PardesDbLocation"/>) when another library is open.
/// </summary>
public static class SemanticPackLocation
{
    public const string IndexDirName = "pardes.vec.lucene";
    public const string ModelDirName = "pardes-model";
    public const string PackInfoName = "pardes-pack.json";
    public const string DbReleaseKey = "pardes.dbRelease";
    private const string ModelKey = "pardes.model";
    /// <summary>In the model folder of a pack this app installed. Pardes replaces that whole folder when it installs
    /// its own pack, and the mark goes with it.</summary>
    internal const string InstalledByAppMarkName = "installed-by-kitvei-hakodesh.txt";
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

    /// <summary>
    /// True when this app installed the pack of <paramref name="modelDir"/>: it has our mark, or (packs from before
    /// the mark) a pack info without the model's id, which Pardes always writes and this app never did.
    /// </summary>
    internal static bool IsInstalledByApp(string modelDir)
    {
        if (File.Exists(Path.Combine(modelDir, InstalledByAppMarkName))) return true;
        try
        {
            string info = Path.Combine(modelDir, PackInfoName);
            if (!File.Exists(info)) return false;
            using var doc = JsonDocument.Parse(File.ReadAllBytes(info));
            return doc.RootElement.ValueKind == JsonValueKind.Object && !doc.RootElement.TryGetProperty("model", out _);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException) { return false; }
    }

    /// <summary>True when <paramref name="folder"/> holds a pack (or a part of one) that this app did not install.
    /// Never our own folder: what is there is ours, also when an interrupted install left half a pack.</summary>
    internal static bool HoldsAnotherAppsPack(string folder)
    {
        if (string.Equals(Path.GetFullPath(folder), Path.GetFullPath(AppFolder), StringComparison.OrdinalIgnoreCase)) return false;
        string model = Path.Combine(folder, ModelDirName);
        return (Directory.Exists(model) || Directory.Exists(Path.Combine(folder, IndexDirName))) && !IsInstalledByApp(model);
    }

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
        if (!string.Equals(app, AppFolder, StringComparison.OrdinalIgnoreCase))
            candidates.Add(("app", Path.Combine(AppFolder, IndexDirName), Path.Combine(AppFolder, ModelDirName)));
        foreach (string pardesDb in PardesDbLocation.Candidates())
            if (Path.GetDirectoryName(pardesDb) is { Length: > 0 } dir
                && !string.Equals(dir, dbDir, StringComparison.OrdinalIgnoreCase))
                candidates.Add(("pardes", Path.Combine(dir, IndexDirName),
                    string.IsNullOrWhiteSpace(envModel) ? Path.Combine(dir, ModelDirName) : envModel!));

        SemanticPackStatus? best = null, firstInstalled = null;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (source, index, model) in candidates)
        {
            if (!seen.Add(index)) continue;
            if (!Directory.Exists(index) || !File.Exists(Path.Combine(model, SemanticQueryModel.ManifestFileName)))
                continue;
            var status = Inspect(source, index, model, dbRelease);
            // Pardes's own pack beside its library fits that library by construction.
            if (source == "library" && status.Problem == null && dbRelease.Length == 0) status.Fits = true;
            if (status.Fits)
            {
                if (best == null || Rank(status).CompareTo(Rank(best)) > 0) best = status;
            }
            else if (source != "pardes") firstInstalled ??= status; // another library's broken pack is not this one's problem
        }
        return best ?? firstInstalled ?? new SemanticPackStatus { DbLibrary = dbRelease };
    }

    private static (bool, int, bool) Rank(SemanticPackStatus s) => (s.InstalledByApp, s.Pack, s.SameRelease);

    private static SemanticPackStatus Inspect(string source, string index, string model, string dbRelease)
    {
        var s = new SemanticPackStatus
        {
            Kind = "pardes", Source = source, IndexDir = index, ModelDir = model, Installed = true, DbLibrary = dbRelease,
            InstalledByApp = IsInstalledByApp(model),
        };
        try
        {
            using (var doc = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(model, SemanticQueryModel.ManifestFileName))))
            {
                SemanticQueryModel.CheckReadable(doc.RootElement);
                s.ModelId = doc.RootElement.TryGetProperty("id", out var id) ? id.GetString() ?? "" : "";
            }
            string vectorsModel = "";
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
                        if (pair.ValueKind == JsonValueKind.Array && pair.GetArrayLength() == 2)
                        {
                            if (string.Equals(pair[0].GetString(), DbReleaseKey, StringComparison.Ordinal))
                                s.PackLibrary = pair[1].GetString() ?? s.PackLibrary;
                            else if (string.Equals(pair[0].GetString(), ModelKey, StringComparison.Ordinal))
                                vectorsModel = pair[1].GetString() ?? "";
                        }
            }
            s.Bytes = FolderBytes(index) + FolderBytes(model);
            // Vectors of another model: the query would be compared with unrelated vectors.
            if (vectorsModel.Length > 0 && !string.Equals(vectorsModel, s.ModelId, StringComparison.Ordinal))
                throw new InvalidDataException($"The vectors in {index} are of the model {vectorsModel}, the model is {s.ModelId}");
            s.SameRelease = SameLibrary(s.PackLibrary, dbRelease);
            s.Fits = dbRelease.Length > 0;
        }
        catch (Exception e) when (e is IOException or InvalidDataException or JsonException or UnauthorizedAccessException
                                      or InvalidOperationException
                                      // a damaged or foreign index read by the C# Lucene reader (checked casts, bounds)
                                      or OverflowException or ArgumentException or NotSupportedException or IndexOutOfRangeException)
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
