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
    /// with a release. The release may differ (<see cref="SameRelease"/>), as in Pardes, by whose account SeforimLibrary keeps
    /// a line's id from release to release (SemanticPackReleases.kt). The pack holds no text to prove it by - per line its id,
    /// its book and its vector - so a search leaves out every hit whose line is not in the library, or is in another book
    /// (<see cref="SemanticSearcher"/>); a line whose text alone changed is still found by its old text.</summary>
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
    /// <summary>Name, size and write time of every file of the pack: another value, another pack on the disk.</summary>
    [IgnoreMember] public string Files { get; set; } = "";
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
        if (Directory.Exists(model)) return !IsInstalledByApp(model);
        // An index alone, with our model still in a work folder: our own swap, cut short.
        return Directory.Exists(Path.Combine(folder, IndexDirName))
            && !SemanticPackInstaller.WorkDirs(folder).Any(d => IsInstalledByApp(Path.Combine(d, ModelDirName)));
    }

    // Packs that failed to open or search, by their folder: what files they had then, and why. Replaced files are tried again.
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, (string Files, string Error, bool Newer)> Damaged =
        new(StringComparer.OrdinalIgnoreCase);
    // Packs whose files were read whole and found as they should be, after an error that did not tell: what files they had.
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, string> Sound = new(StringComparer.OrdinalIgnoreCase);

    /// <summary><see cref="SemanticPackStatus.ProblemCode"/> of a pack whose files are damaged or missing.</summary>
    public const string DamagedCode = "packDamaged";
    /// <summary><see cref="SemanticPackStatus.ProblemCode"/> of a pack in a format of a later Pardes.</summary>
    public const string NeedsAppUpdateCode = "packNeedsAppUpdate";
    /// <summary><see cref="SemanticPackStatus.ProblemCode"/> of a pack whose files cannot be read right now (in use, no access).</summary>
    public const string InUseCode = "packInUse";

    /// <summary>The pack's files are damaged, or (<paramref name="e"/> a <see cref="NotSupportedException"/>) of a format this app does not read: it serves no library until its files are
    /// replaced, the tab says so and offers a download, and another pack that is there takes its place.</summary>
    internal static void MarkDamaged(SemanticPackStatus pack, Exception e)
    {
        if (pack.IndexDir.Length == 0) return;
        Damaged[pack.IndexDir + "|" + pack.ModelDir] = (FilesOf(pack.IndexDir, pack.ModelDir).Stamp, e.Message, e is NotSupportedException);
        KitveiHakodesh.Core.Common.HandledErrorLog.Report("semantic pack damaged: " + pack.IndexDir, e);
    }

    /// <summary>What <see cref="MarkDamaged"/> said of the pack in these folders, while its files are the ones it was said of; else null.</summary>
    internal static (string Error, bool Newer)? DamageOf(string index, string model)
    {
        try
        {
            return Damaged.TryGetValue(index + "|" + model, out var known) && string.Equals(known.Files, FilesOf(index, model).Stamp, StringComparison.Ordinal)
                ? (known.Error, known.Newer) : null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return null; } // being replaced right now
    }

    /// <summary>An error that names a file's own bytes: damaged, cut short or missing. Never one of the moment (a file in use, no
    /// memory, no ONNX Runtime).</summary>
    internal static bool IsFormatError(Exception e) =>
        e is InvalidDataException or KitveiHakodesh.Semantic.Otzaria.VectorSetException or KitveiHakodesh.Semantic.Otzaria.OxvFormatException
            or JsonException or LuceneFormatException or FileNotFoundException or DirectoryNotFoundException or EndOfStreamException
            or ZstdSharp.ZstdException
        // ONNX Runtime has one exception for all: its text starts with the code (OrtErrorCode).
        || (e is Microsoft.ML.OnnxRuntime.OnnxRuntimeException
            && new[] { "NoSuchFile", "NoModel", "InvalidProtobuf", "InvalidGraph" }.Any(c => e.Message.Contains("ErrorCode:" + c, StringComparison.Ordinal)));

    /// <summary>True for an error while a pack's files or archive are read and checked: also what a reader throws on bytes that
    /// are not what they should be (checked casts, bounds, JSON of another shape).</summary>
    internal static bool IsDamage(Exception e) => IsFormatError(e) || MayBeDamage(e);

    /// <summary>An error damaged bytes can cause, and other things too: tells nothing alone.</summary>
    private static bool MayBeDamage(Exception e) =>
        e is Microsoft.ML.OnnxRuntime.OnnxRuntimeException or OverflowException or ArgumentException or FormatException or IndexOutOfRangeException
            or KeyNotFoundException or InvalidOperationException and not (ObjectDisposedException or SemanticRefusedException);

    /// <summary>True when <paramref name="e"/>, of an open Pardes pack (a search, its model being opened), may come from damaged
    /// files or from the moment (no memory): only reading the files tells (<see cref="FindDamage"/>). Otzaria's earlier sets:
    /// their readers name every damage.</summary>
    internal static bool IsInDoubt(SemanticPackStatus pack, Exception e) =>
        pack.Kind == "pardes" && !IsFormatError(e) && MayBeDamage(e);

    /// <summary>Called before a pack's files are read for a damage (a test waits there).</summary>
    internal static Action<CancellationToken>? CheckStep;

    /// <summary>Reads a Pardes pack whole against its checksums (gigabytes: in the background, never in a search) and gives the
    /// damage found, or null. Files found sound are not read again until they change.</summary>
    internal static Exception? FindDamage(SemanticPackStatus pack, CancellationToken ct)
    {
        string key = pack.IndexDir + "|" + pack.ModelDir;
        string Files() => FilesOf(pack.IndexDir, pack.ModelDir).Stamp;
        try
        {
            string files = Files();
            if (Sound.TryGetValue(key, out string? sound) && string.Equals(sound, files, StringComparison.Ordinal)) return null;
            CheckStep?.Invoke(ct);
            try
            {
                SemanticQueryModel.VerifyFiles(pack.ModelDir, ct);
                VectorKnnIndex.VerifyFiles(pack.IndexDir, ct);
            }
            catch (Exception found) when (IsDamage(found))
            {
                return string.Equals(files, Files(), StringComparison.Ordinal) ? found : null; // (replaced meanwhile: other files now)
            }
            Sound[key] = files;
        }
        catch (Exception busy) when (busy is IOException or UnauthorizedAccessException) { } // in use: not known; the next error asks again
        return null;
    }

    /// <summary>Every file of a pack (name, size, write time), and their bytes.</summary>
    internal static (string Stamp, long Bytes) FilesOf(string index, string model)
    {
        var sb = new System.Text.StringBuilder();
        long bytes = 0;
        foreach (string dir in new[] { index, model })
        {
            if (!Directory.Exists(dir)) { sb.Append('-'); continue; }
            foreach (var f in new DirectoryInfo(dir).EnumerateFiles("*", SearchOption.AllDirectories).OrderBy(f => f.FullName, StringComparer.Ordinal))
            {
                sb.Append(f.FullName).Append('|').Append(f.Length).Append('|').Append(f.LastWriteTimeUtc.Ticks).Append('\n');
                bytes += f.Length;
            }
        }
        return (sb.ToString(), bytes);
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

    internal static SemanticPackStatus Inspect(string source, string index, string model, string dbRelease)
    {
        var s = new SemanticPackStatus
        {
            Kind = "pardes", Source = source, IndexDir = index, ModelDir = model, Installed = true, DbLibrary = dbRelease,
            InstalledByApp = IsInstalledByApp(model),
        };
        try
        {
            (s.Files, s.Bytes) = FilesOf(index, model);
            if (Damaged.TryGetValue(index + "|" + model, out var damaged) && string.Equals(damaged.Files, s.Files, StringComparison.Ordinal))
                throw damaged.Newer ? new NotSupportedException(damaged.Error) : new InvalidDataException(damaged.Error);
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
            // Vectors of another model: the query would be compared with unrelated vectors.
            if (vectorsModel.Length > 0 && !string.Equals(vectorsModel, s.ModelId, StringComparison.Ordinal))
                throw new InvalidDataException($"The vectors in {index} are of the model {vectorsModel}, the model is {s.ModelId}");
            s.SameRelease = SameLibrary(s.PackLibrary, dbRelease);
            s.Fits = dbRelease.Length > 0;
        }
        catch (NotSupportedException e) { s.Problem = e.Message; s.ProblemCode = NeedsAppUpdateCode; } // a format this app does not read
        catch (Exception e) when (IsDamage(e)) { s.Problem = e.Message; s.ProblemCode = DamagedCode; }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { s.Problem = e.Message; s.ProblemCode = InUseCode; }
        return s;
    }

    internal static readonly string[] VectorFields = ["vec", "vec_base"];
    internal const string IdField = "line_id";
    internal const string GroupField = "book_id";
}
