using System.Globalization;
using System.Text.Json;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// The semantic search files of Otzaria's earlier format for an Otzaria library (Otzaria's own install, or one an earlier
/// version of this app made), where Otzaria keeps them: the query model in its folder
/// (<see cref="OtzariaSemanticModel.FolderName"/>) beside seforim.db, the vector set in <c>vectors</c> one folder up
/// (<c>%APPDATA%\otzaria\vectors</c> for Otzaria). Read only: such a set is searched until the vectors in the engine's
/// format are installed (<see cref="SemanticVectorsInstall"/>). The model and vectors are the Otzaria Project's
/// (otzaria.org), used with their permission, not for profit.
/// </summary>
public static class OtzariaSemanticPack
{
    public const string Kind = "otzaria";
    public const string VectorsFolderName = "vectors";
    public const string DownloadFolderName = "vectors-download";
    public const string Attribution = "Otzaria Project (otzaria.org): the Meivin and Daas models (Daas is based on BEREL 3.0 by Dicta) and the library's vectors";

    /// <summary><see cref="SemanticPackStatus.ProblemCode"/>: the installed set is of a model this app does not search with.</summary>
    public const string OtherModelCode = "otzariaOtherModel";
    /// <summary><see cref="SemanticPackStatus.ProblemCode"/>: the set's model has a text recipe this version cannot run.</summary>
    public const string NeedsAppUpdateCode = "otzariaNeedsAppUpdate";

    public static string ModelDir(string dbPath, OtzariaSemanticModel model) => Path.Combine(DbDir(dbPath), model.FolderName);
    public static string Root(string dbPath) => Path.GetDirectoryName(DbDir(dbPath)) is { Length: > 0 } r ? r : DbDir(dbPath);
    public static string VectorsDir(string dbPath) => Path.Combine(Root(dbPath), VectorsFolderName);
    public static string DownloadDir(string dbPath) => Path.Combine(Root(dbPath), DownloadFolderName);
    private static string DbDir(string dbPath) => Path.GetDirectoryName(Path.GetFullPath(dbPath)) ?? ".";

    /// <summary>The library version of an Otzaria library (schema_meta db_version); 0 when it has none.</summary>
    public static int LibraryVersion(string dbPath)
    {
        try
        {
            var meta = SeforimDbQueries.ReadSchemaMetaOfFile(dbPath);
            return meta.TryGetValue("db_version", out var v) && int.TryParse(v, NumberStyles.Integer, CultureInfo.InvariantCulture, out int n) ? n : 0;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidOperationException or Microsoft.Data.Sqlite.SqliteException) { return 0; }
    }

    public static bool ModelInstalled(string dbPath, OtzariaSemanticModel model) =>
        new[] { model.GraphFileName, "tokenizer.json", "model.json" }.All(f => File.Exists(Path.Combine(ModelDir(dbPath, model), f)));

    /// <summary>Beside the vectors of a set this app installed: the CURRENT pointer it wrote. Otzaria writes a new CURRENT
    /// when it installs a set of its own, and then the set is Otzaria's to update again.</summary>
    internal const string OwnerMarkName = "installed-by-kitvei-hakodesh.txt";

    /// <summary>True when this app looks after the library's vectors: none is installed, the library is this app's own
    /// download, or the set in place is the one this app installed. Otherwise Otzaria installed it and Otzaria updates it.</summary>
    public static bool IsOurs(string dbPath)
    {
        if (SemanticSearchLibrary.LibraryKind(dbPath) == "own") return true;
        string stamp = SetStamp(dbPath);
        if (stamp.Length == 0) return !File.Exists(Path.Combine(VectorsDir(dbPath), "PREVIOUS"));
        try { return File.ReadAllText(Path.Combine(VectorsDir(dbPath), OwnerMarkName)) == stamp; }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return false; }
    }

    /// <summary>Which vector set is in place (the text of its CURRENT pointer); "" when none can be read.</summary>
    public static string SetStamp(string dbPath)
    {
        try { return File.ReadAllText(Path.Combine(VectorsDir(dbPath), "CURRENT")); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return ""; }
    }

    /// <summary>The installed vector set's library version and which supported model it is of (null: another); (0, null) when none.</summary>
    public static (int Version, OtzariaSemanticModel? Model) InstalledVectors(string dbPath)
    {
        try
        {
            string dir = VectorsDir(dbPath);
            string current = Path.Combine(dir, "CURRENT");
            if (!File.Exists(current)) return (0, null);
            using var pointer = JsonDocument.Parse(File.ReadAllBytes(current));
            string set = pointer.RootElement.GetProperty("set").GetString() ?? "";
            using var doc = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(dir, set)));
            var root = doc.RootElement;
            int version = root.GetProperty("library_version").GetInt32();
            var model = root.TryGetProperty("identity", out var id) && id.TryGetProperty("model", out var m)
                ? OtzariaSemanticModel.All.FirstOrDefault(known => IsOfModel(m, known.IdentityJson))
                : null;
            return (version, model);
        }
        catch (Exception e) when (e is IOException or JsonException or KeyNotFoundException or InvalidOperationException or UnauthorizedAccessException or FormatException)
        {
            return (0, null);
        }
    }

    /// <summary>
    /// Whether a set's model identity is the one of <paramref name="modelJson"/>, as Otzaria compares them:
    /// every field equal, the model's query packages all among the set's. The chunking identity alone does not tell:
    /// Otzaria's models share text recipes (round 2 and QA491 have the same one).
    /// </summary>
    internal static bool IsOfModel(JsonElement setModel, string modelJson)
    {
        using var doc = JsonDocument.Parse(modelJson);
        foreach (var wanted in doc.RootElement.EnumerateObject())
        {
            if (!setModel.TryGetProperty(wanted.Name, out var got)) return false;
            if (wanted.Name == "query_packages")
            {
                static IEnumerable<string?> Checksums(JsonElement packages) =>
                    packages.EnumerateArray().Select(p => p.GetProperty("checksum").GetString());
                if (Checksums(wanted.Value).Except(Checksums(got)).Any()) return false;
            }
            else if (!string.Equals(got.GetRawText(), wanted.Value.GetRawText(), StringComparison.Ordinal)) return false;
        }
        return true;
    }

    /// <summary>True when the set in place is of no model this app supports (or cannot be read).</summary>
    public static bool HoldsAnotherAppsSet(string dbPath) =>
        (File.Exists(Path.Combine(VectorsDir(dbPath), "CURRENT")) || File.Exists(Path.Combine(VectorsDir(dbPath), "PREVIOUS")))
        && InstalledVectors(dbPath).Model == null;

    /// <summary>The pack status of an Otzaria library, in the shape the tab shows.</summary>
    public static SemanticPackStatus Status(string dbPath)
    {
        int library = LibraryVersion(dbPath);
        var (version, ofModel) = InstalledVectors(dbPath);
        var shown = ofModel ?? OtzariaSemanticModel.Meivin;
        bool model = ModelInstalled(dbPath, shown);
        var s = new SemanticPackStatus
        {
            Kind = Kind, Source = "library", IndexDir = VectorsDir(dbPath), ModelDir = ModelDir(dbPath, shown),
            Installed = version > 0 && model, Pack = version, ModelId = shown.FamilyId,
            PackLibrary = version > 0 ? "v" + version.ToString(CultureInfo.InvariantCulture) : "",
            DbLibrary = library > 0 ? "v" + library.ToString(CultureInfo.InvariantCulture) : "",
        };
        // Any library version: Otzaria searches with an older set too (SeforimLibrary keeps line ids), the lines
        // changed since then are just not found.
        s.Fits = s.Installed && ofModel is { Runnable: true };
        s.SameRelease = s.Fits && version == library;
        s.InstalledByApp = s.Installed && IsOurs(dbPath);
        if (HoldsAnotherAppsSet(dbPath))
        {
            s.Problem = "The installed vectors are of another Otzaria model";
            s.ProblemCode = OtherModelCode;
        }
        else if (ofModel is { Runnable: false })
        {
            s.Problem = $"Otzaria's model {ofModel.Name} needs a newer version of this app";
            s.ProblemCode = NeedsAppUpdateCode;
        }
        else if (s.Fits && SemanticPackLocation.DamageOf(s.IndexDir, s.ModelDir) is { } damage)
        {
            s.Fits = s.SameRelease = false;
            s.Problem = damage.Error;
            s.ProblemCode = damage.Newer ? NeedsAppUpdateCode : SemanticPackLocation.DamagedCode;
        }
        try { if (Directory.Exists(s.IndexDir)) s.Bytes = new DirectoryInfo(Path.Combine(s.IndexDir, "segments")).EnumerateFiles().Sum(f => f.Length); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { } // no size to show
        return s;
    }
}
