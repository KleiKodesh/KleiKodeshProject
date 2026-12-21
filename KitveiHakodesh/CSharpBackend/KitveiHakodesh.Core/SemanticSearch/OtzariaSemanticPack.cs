using System.Globalization;
using System.Net.Http;
using System.Text.Json;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimLibraryDownload;
using KitveiHakodesh.Semantic.Otzaria;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// Otzaria's semantic search files for an Otzaria library (Otzaria's own install, or the copy of Otzaria's
/// library this app downloads), where Otzaria keeps them: the query model in its folder
/// (<see cref="OtzariaSemanticModel.FolderName"/>) beside seforim.db, the vector set in <c>vectors</c> one folder up (<c>%APPDATA%\otzaria\vectors</c> for
/// Otzaria). The model and vectors are the Otzaria Project's (otzaria.org), used with their permission, not for profit.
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
    private const string ReleasesApi = "https://api.github.com/repos/Otzaria/SeforimLibrary/releases";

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
        catch (Exception e) when (e is IOException or InvalidOperationException or Microsoft.Data.Sqlite.SqliteException) { return 0; }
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

    private static void MarkOurs(string dbPath) =>
        File.WriteAllText(Path.Combine(VectorsDir(dbPath), OwnerMarkName), SetStamp(dbPath), new System.Text.UTF8Encoding(false));

    /// <summary>The models a release is looked up for: the one Otzaria searches with now (its catalog's), as Otzaria looks
    /// for only that one; while Otzaria looks after the set, the set's own model (nothing is installed then anyway).</summary>
    public static OtzariaSemanticModel[] WantedModels(string dbPath) =>
        !IsOurs(dbPath) && InstalledVectors(dbPath).Model is { } held ? [held] : [OtzariaSemanticModel.Preferred];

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
    /// Whether a set's model identity is the one of <paramref name="modelJson"/>, as the set install compares them (KitveiHakodesh.Semantic VectorInstall):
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

    /// <summary>Throws when Otzaria looks after the set in place (<see cref="IsOurs"/>): this app never installs over it.
    /// Asked before the download and again right before the install (Otzaria may install meanwhile).</summary>
    public static void RefuseAnotherAppsSet(string dbPath)
    {
        if (!IsOurs(dbPath))
            throw new InvalidOperationException("Otzaria installed these vectors and keeps them up to date; they are not replaced here");
    }

    /// <summary>The pack status of an Otzaria library, in the shape the tab shows.</summary>
    public static SemanticPackStatus Status(string dbPath) => Status(dbPath, OtzariaSemanticCatalog.Current);

    /// <summary><see cref="Status(string)"/> against a given catalog (the selftest passes one).</summary>
    internal static SemanticPackStatus Status(string dbPath, OtzariaSemanticCatalog.Catalog catalog)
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
        else if (s.Fits && OtzariaSemanticModel.RecommendedNeedingUpdate(catalog) is { } recommended)
        {
            // Otzaria's catalog moved to a model whose text recipe this version cannot run, while the runnable set in
            // place searches: a notice only (the tab says an app update brings the new model). Without a working set
            // the missing set is the reason shown, so this never hides it.
            s.Problem = $"Otzaria now searches with its model {recommended.Name}, which needs a newer version of this app";
            s.ProblemCode = NeedsAppUpdateCode;
        }
        try { if (Directory.Exists(s.IndexDir)) s.Bytes = new DirectoryInfo(Path.Combine(s.IndexDir, "segments")).EnumerateFiles().Sum(f => f.Length); }
        catch (IOException) { }
        return s;
    }

    /// <summary>One vector release: a base for a library version, or a delta from <paramref name="FromLibraryVersion"/> to it.
    /// <paramref name="Parts"/>: the files that, one after the other, are <paramref name="Segment"/> (GitHub takes no file
    /// over 2 GB); one file = the segment itself. <paramref name="IdentityDigest"/>: the manifest's.</summary>
    public sealed record Release(OtzariaSemanticModel Model, string Tag, int LibraryVersion, string ManifestUrl, string? ManifestSha256,
        SeforimLibraryReleaseAsset Segment, SeforimLibraryReleaseAsset[] Parts)
    {
        public string Kind { get; init; } = "base";
        public int FromLibraryVersion { get; init; }
        public string IdentityDigest { get; init; } = "";
        public string LibraryTag { get; init; } = "";
        /// <summary>Deltas, oldest first, that bring the installed set of the same model up to this release instead of
        /// the whole base (Otzaria's chain rules); empty when the base is downloaded.</summary>
        public Release[] Chain { get; init; } = [];
        /// <summary>What the install downloads: the chain, else the base.</summary>
        public long DownloadBytes => Chain.Length > 0 ? Chain.Sum(d => d.Segment.Size) : Segment.Size;
    }

    /// <summary>
    /// Finds the vector release for <paramref name="libraryVersion"/> (network); null when Otzaria published none.
    /// First the release feed and the release's file list (plain github.com pages, no API rate limit, which behind a
    /// shared filter address is often used up); the GitHub API only when the feed cannot say.
    /// </summary>
    public static async Task<Release?> FindAsync(HttpClient http, int libraryVersion, OtzariaSemanticModel[] models, CancellationToken ct)
    {
        if (libraryVersion <= 0) return null;
        Exception? failed = null;
        foreach (var model in models)
        {
            Release? found = null;
            try { found = await FindFromFeedAsync(http, libraryVersion, model, ct).ConfigureAwait(false); }
            catch (Exception) when (!ct.IsCancellationRequested)
            {
                // Feed unreachable or not as expected: the API below decides.
            }
            try { found ??= await FindFromApiAsync(http, libraryVersion, model, ct).ConfigureAwait(false); }
            catch (Exception e) when (!ct.IsCancellationRequested) { failed ??= e; } // the next model may still be found
            if (found != null) return found;
        }
        if (failed != null) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Throw(failed);
        return null;
    }

    private const string ReleasesFeed = "https://github.com/Otzaria/SeforimLibrary/releases.atom";
    private const string WebBase = "https://github.com/Otzaria/SeforimLibrary/releases/";
    private const string DownloadBase = WebBase + "download/";
    private static readonly Regex LibraryTagRe = new(@"(?:^|-)(v(\d+)-\d{14})$", RegexOptions.CultureInvariant);

    /// <summary>The library tags the release feed names (the recent releases): version -> its distinct tags, newest
    /// publish first by the tag's timestamp (not by feed place), read off every tag that ends in one (a library release
    /// and every model's vectors releases).</summary>
    internal static async Task<Dictionary<int, List<string>>> FeedLibraryTagsAsync(HttpClient http, CancellationToken ct)
    {
        System.Xml.Linq.XDocument feed;
        using (var response = await http.GetAsync(ReleasesFeed, ct).ConfigureAwait(false))
        {
            response.EnsureSuccessStatusCode();
            await using var s = await response.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
            feed = await System.Xml.Linq.XDocument.LoadAsync(s, System.Xml.Linq.LoadOptions.None, ct).ConfigureAwait(false);
        }
        System.Xml.Linq.XNamespace atom = "http://www.w3.org/2005/Atom";
        var tags = new Dictionary<int, List<string>>();
        foreach (var href in feed.Root?.Elements(atom + "entry").SelectMany(e => e.Elements(atom + "link"))
                     .Select(l => (string?)l.Attribute("href") ?? "") ?? [])
        {
            int at = href.LastIndexOf("/releases/tag/", StringComparison.Ordinal);
            if (at < 0) continue;
            var m = LibraryTagRe.Match(Uri.UnescapeDataString(href[(at + 14)..]));
            if (m.Success && int.TryParse(m.Groups[2].Value, NumberStyles.None, CultureInfo.InvariantCulture, out int v))
            {
                if (!tags.TryGetValue(v, out var list)) tags[v] = list = new List<string>();
                if (!list.Contains(m.Groups[1].Value)) list.Add(m.Groups[1].Value);
            }
        }
        // "v{n}-{yyyyMMddHHmmss}": ordinal order is publish order
        foreach (var list in tags.Values) list.Sort((a, b) => string.CompareOrdinal(b, a));
        return tags;
    }

    /// <summary>The release from the feed's library tag for this version and the release's file list; null when the feed
    /// does not name the version or the release holds no manifest of the model.</summary>
    public static async Task<Release?> FindFromFeedAsync(HttpClient http, int libraryVersion, OtzariaSemanticModel model, CancellationToken ct)
    {
        var tags = await FeedLibraryTagsAsync(http, ct).ConfigureAwait(false);
        return await FindFromFeedAsync(http, tags, libraryVersion, model, ct).ConfigureAwait(false);
    }

    /// <summary><see cref="FindFromFeedAsync(HttpClient, int, OtzariaSemanticModel, CancellationToken)"/> on feed tags already read.</summary>
    internal static async Task<Release?> FindFromFeedAsync(HttpClient http, Dictionary<int, List<string>> tags, int libraryVersion, OtzariaSemanticModel model, CancellationToken ct)
    {
        if (!tags.TryGetValue(libraryVersion, out var libraryTags)) return null;
        // The newest publish of the version that holds this model's vectors (another model's vectors may name a newer one).
        foreach (string libraryTag in libraryTags)
        {
            var found = await ReadReleaseAsync(http, model.VectorsTagPrefix + libraryTag, libraryTag, libraryVersion, model, "base", model.IdentityDigest, ct)
                .ConfigureAwait(false);
            if (found != null) return found;
        }
        return null;
    }

    /// <summary>The file names of a release, from its plain github.com file list; null when there is no such release.</summary>
    private static async Task<List<string>?> AssetNamesAsync(HttpClient http, string releaseTag, CancellationToken ct)
    {
        string escaped = Uri.EscapeDataString(releaseTag);
        string html;
        using (var response = await http.GetAsync(WebBase + "expanded_assets/" + escaped, ct).ConfigureAwait(false))
        {
            if (response.StatusCode == System.Net.HttpStatusCode.NotFound) return null;
            response.EnsureSuccessStatusCode();
            html = await response.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
        }
        var re = new Regex("/releases/download/" + Regex.Escape(escaped) + "/([^\"/?#]+)\"", RegexOptions.CultureInvariant);
        return re.Matches(html).Select(m => Uri.UnescapeDataString(m.Groups[1].Value)).Distinct(StringComparer.Ordinal).ToList();
    }

    /// <summary>
    /// A release whose tag is known, from its manifest, which must match in every field we rely on; null when the release
    /// or a file is missing. <paramref name="kind"/>: "base" or "delta" (to <paramref name="libraryVersion"/>).
    /// <paramref name="digest"/>: the identity digest the manifest must carry ("" = any, then the model identity decides).
    /// The manifest's sha256 is taken of the bytes checked here, so the install (which downloads it again) refuses any
    /// other file; the segment is checked against the manifest's sha256 and size.
    /// </summary>
    private static async Task<Release?> ReadReleaseAsync(HttpClient http, string releaseTag, string libraryTag, int libraryVersion,
        OtzariaSemanticModel model, string kind, string digest, CancellationToken ct)
    {
        var names = await AssetNamesAsync(http, releaseTag, ct).ConfigureAwait(false);
        if (names == null) return null;
        string v = libraryVersion.ToString(CultureInfo.InvariantCulture);
        string d8 = digest.Length >= 8 ? Regex.Escape(digest[..8]) : "[0-9a-f]{8}";
        var nameRe = new Regex(kind == "base" ? $"^otzaria-vectors-{d8}-v{v}-base\\.manifest\\.json$" : $"^otzaria-vectors-{d8}-v\\d+-v{v}\\.manifest\\.json$",
            RegexOptions.CultureInvariant);
        var manifests = names.Where(n => nameRe.IsMatch(n)).ToList();
        if (manifests.Count != 1) return null;
        string manifestName = manifests[0];
        string manifestUrl = DownloadBase + Uri.EscapeDataString(releaseTag) + "/" + manifestName;
        byte[] bytes;
        using (var response = await http.GetAsync(manifestUrl, ct).ConfigureAwait(false))
        {
            if (response.StatusCode == System.Net.HttpStatusCode.NotFound) return null;
            response.EnsureSuccessStatusCode();
            bytes = await response.Content.ReadAsByteArrayAsync(ct).ConfigureAwait(false);
        }
        using var doc = JsonDocument.Parse(bytes);
        var m = doc.RootElement;
        static string Str(JsonElement e, string name) => e.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString()! : "";
        static long Num(JsonElement e, string name) => e.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetInt64(out long n) ? n : -1;
        bool ofModel = m.TryGetProperty("identity", out var id) && id.TryGetProperty("model", out var setModel) && IsOfModel(setModel, model.IdentityJson);
        var seg = m.TryGetProperty("segment", out var sg) && sg.ValueKind == JsonValueKind.Object ? sg : default;
        string segSha = seg.ValueKind == JsonValueKind.Object ? Str(seg, "sha256").ToLowerInvariant() : "";
        long segSize = seg.ValueKind == JsonValueKind.Object ? Num(seg, "size") : -1;
        string gotDigest = Str(m, "identityDigest");
        long from = Num(m, "fromLibraryVersion");
        if (Str(m, "format") != "otzaria-vectors-release" || Num(m, "formatVersion") != 1 || Str(m, "kind") != kind
            || !Regex.IsMatch(gotDigest, "^[0-9a-f]{64}$", RegexOptions.CultureInvariant) || (digest.Length > 0 && gotDigest != digest) || !ofModel
            || Num(m, "toLibraryVersion") != libraryVersion || Str(m, "libraryReleaseTag") != libraryTag
            || (kind == "delta" && (from <= 0 || from >= libraryVersion))
            || !Regex.IsMatch(segSha, "^[0-9a-f]{64}$", RegexOptions.CultureInvariant) || segSize <= 0)
            throw new InvalidDataException($"{manifestName} of {releaseTag} is not the manifest expected for library v{v}");
        string manifestSha = Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(bytes));
        // The manifest's segment sha256 / size are of the UNPACKED .oxv: the set install checks them after
        // unpacking (seforim-vectors install.rs install_locked). The packed .zst we download has no published
        // sha256 here, so none is passed; its size (progress, free space) comes from the file itself.
        string segName = manifestName[..^".manifest.json".Length] + ".oxv.zst";
        string segUrl = DownloadBase + Uri.EscapeDataString(releaseTag) + "/" + segName;
        Release Make(SeforimLibraryReleaseAsset segment, SeforimLibraryReleaseAsset[] parts) =>
            new(model, releaseTag, libraryVersion, manifestUrl, manifestSha, segment, parts)
            {
                Kind = kind, FromLibraryVersion = kind == "delta" ? (int)from : 0, IdentityDigest = gotDigest, LibraryTag = libraryTag,
            };
        if (PartsOf(m, segName, segUrl) is { } parts)
            return Make(new SeforimLibraryReleaseAsset(segName, parts.Sum(p => p.Size), segUrl, null), parts);
        if (!names.Contains(segName)) return null;
        long packed;
        using (var head = new HttpRequestMessage(HttpMethod.Head, segUrl))
        using (var response = await http.SendAsync(head, ct).ConfigureAwait(false))
        {
            if (response.StatusCode == System.Net.HttpStatusCode.NotFound) return null;
            response.EnsureSuccessStatusCode();
            packed = response.Content.Headers.ContentLength
                ?? throw new InvalidDataException($"{segName} of {releaseTag}: no size");
        }
        if (packed <= 0) throw new InvalidDataException($"{segName} of {releaseTag}: size {packed}");
        var whole = new SeforimLibraryReleaseAsset(segName, packed, segUrl, null);
        return Make(whole, [whole]);
    }

    /// <summary>Otzaria's limits for a delta chain: at most 8 steps, together at most half the base's download.</summary>
    public const int MaxDeltaSteps = 8;
    public const double MaxDeltaBaseRatio = 0.5;

    /// <summary>
    /// <paramref name="target"/> with the delta chain that brings the installed set (of the same model, older library
    /// version) up to it, as Otzaria's <c>findDeltaChain</c>: each step's delta release is the model's delta prefix + the
    /// library tag it leads to, of the target's identity digest; no chain (the base is downloaded) when the model has no
    /// deltas, a step is missing or unusable, or the limits are passed (network).
    /// </summary>
    public static async Task<Release> WithDeltaChainAsync(HttpClient http, string dbPath, Release target, CancellationToken ct)
    {
        var (installedVersion, held) = InstalledVectors(dbPath);
        string? prefix = target.Model.DeltaTagPrefix;
        if (prefix == null || held != target.Model || installedVersion <= 0 || installedVersion >= target.LibraryVersion
            || !ModelInstalled(dbPath, target.Model))
            return target;
        try
        {
            Dictionary<int, List<string>>? feedTags = null;
            var chain = new List<Release>();
            long bytes = 0, maxBytes = (long)(target.Segment.Size * MaxDeltaBaseRatio);
            string? tag = target.LibraryTag;
            int to = target.LibraryVersion;
            while (to > installedVersion)
            {
                if (tag == null || chain.Count >= MaxDeltaSteps) return target;
                var delta = await ReadReleaseAsync(http, prefix + tag, tag, to, target.Model, "delta", target.IdentityDigest, ct).ConfigureAwait(false);
                if (delta == null || delta.FromLibraryVersion < installedVersion) return target;
                bytes += delta.Segment.Size;
                if (bytes > maxBytes) return target;
                chain.Insert(0, delta);
                to = delta.FromLibraryVersion;
                if (to > installedVersion)
                {
                    feedTags ??= await FeedLibraryTagsAsync(http, ct).ConfigureAwait(false);
                    tag = feedTags.TryGetValue(to, out var t) ? t[0] : await ApiLibraryTagAsync(http, to, ct).ConfigureAwait(false);
                }
            }
            return target with { Chain = chain.ToArray() };
        }
        catch (Exception e) when (!ct.IsCancellationRequested && e is InvalidDataException or JsonException or HttpRequestException
                                      or System.Xml.XmlException or TaskCanceledException or KeyNotFoundException)
        {
            return target; // a chain that cannot be read: the base is downloaded, as Otzaria does
        }
    }

    private static async Task<string?> ApiLibraryTagAsync(HttpClient http, int libraryVersion, CancellationToken ct)
    {
        var tagOf = new Regex(@"^v(\d+)-", RegexOptions.CultureInvariant);
        for (int page = 1; page <= 3; page++)
        {
            using var list = await GetJsonAsync(http, $"{ReleasesApi}?per_page=100&page={page}", ct).ConfigureAwait(false);
            if (list == null || list.RootElement.GetArrayLength() == 0) break;
            foreach (var r in list.RootElement.EnumerateArray())
            {
                string tag = r.GetProperty("tag_name").GetString() ?? "";
                var m = tagOf.Match(tag);
                if (m.Success && int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture) == libraryVersion) return tag;
            }
        }
        return null;
    }

    /// <summary>The manifest's <c>files</c> when the segment is published in parts (<c>.part-000</c>, ...), in order, each with
    /// its size and sha256; null when it is one file.</summary>
    private static SeforimLibraryReleaseAsset[]? PartsOf(JsonElement manifest, string segName, string segUrl)
    {
        if (!manifest.TryGetProperty("files", out var files) || files.ValueKind != JsonValueKind.Array || files.GetArrayLength() < 2) return null;
        var parts = new List<SeforimLibraryReleaseAsset>();
        foreach (var f in files.EnumerateArray())
        {
            string suffix = ".part-" + parts.Count.ToString("D3", CultureInfo.InvariantCulture);
            string Text(string name) => f.ValueKind == JsonValueKind.Object && f.TryGetProperty(name, out var t)
                && t.ValueKind == JsonValueKind.String ? t.GetString()! : "";
            string sha = Text("sha256").ToLowerInvariant();
            long size = f.ValueKind == JsonValueKind.Object && f.TryGetProperty("size", out var sz)
                && sz.ValueKind == JsonValueKind.Number && sz.TryGetInt64(out long n) ? n : 0;
            if (Text("file") != segName + suffix || size <= 0
                || !Regex.IsMatch(sha, "^[0-9a-f]{64}$", RegexOptions.CultureInvariant))
                throw new InvalidDataException($"{segName}: its manifest lists parts this app does not read");
            parts.Add(new SeforimLibraryReleaseAsset(segName + suffix, size, segUrl + suffix, sha));
        }
        return parts.ToArray();
    }

    /// <summary>The GitHub API path (rate-limited): used only when the feed cannot name the library's tag.</summary>
    public static async Task<Release?> FindFromApiAsync(HttpClient http, int libraryVersion, OtzariaSemanticModel model, CancellationToken ct)
    {
        string? libraryTag = await ApiLibraryTagAsync(http, libraryVersion, ct).ConfigureAwait(false);
        if (libraryTag == null) return null;
        return await ReadReleaseAsync(http, model.VectorsTagPrefix + libraryTag, libraryTag, libraryVersion, model, "base", model.IdentityDigest, ct)
            .ConfigureAwait(false);
    }

    private static async Task<JsonDocument?> GetJsonAsync(HttpClient http, string url, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.Accept.ParseAdd("application/vnd.github+json");
        using var response = await http.SendAsync(request, ct).ConfigureAwait(false);
        if (response.StatusCode == System.Net.HttpStatusCode.NotFound) return null;
        response.EnsureSuccessStatusCode();
        await using var stream = await response.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
        return await JsonDocument.ParseAsync(stream, cancellationToken: ct).ConfigureAwait(false);
    }

    /// <summary>
    /// Downloads what is missing: the model (beside seforim.db, as Otzaria), then the vectors (resumable): the release's
    /// delta chain when it has one (a failed step falls back to the base, as Otzaria), else the base; installed into the
    /// vector set as Otzaria installs them, compacted after deltas, and marked as this app's (<see cref="IsOurs"/>).
    /// <paramref name="closeVectors"/> lets go of the open set first.
    /// </summary>
    public static async Task InstallAsync(HttpClient http, string dbPath, Release release, Action closeVectors,
        Action<SemanticPackProgress> report, CancellationToken ct)
    {
        var model = release.Model;
        if (!model.Runnable) throw new InvalidOperationException($"Otzaria's model {model.Name} needs a newer version of this app");
        string modelDir = ModelDir(dbPath, model);
        Directory.CreateDirectory(modelDir);
        // One bar for the whole install: the model files still missing, then the vectors.
        var missing = model.Files.Where(f => !(File.Exists(Path.Combine(modelDir, f.Name))
            && new FileInfo(Path.Combine(modelDir, f.Name)).Length == f.Size)).ToList();
        long modelBytes = missing.Sum(f => f.Size);
        // The vectors are here already (only the model was missing): not downloaded again.
        var held = InstalledVectors(dbPath);
        bool vectorsHere = held.Model == model && held.Version == release.LibraryVersion;
        var p = new SemanticPackProgress { Tag = release.Tag, Phase = "downloading", Total = modelBytes + (vectorsHere ? 0 : release.DownloadBytes) };
        report(p);
        long lastReport = 0;
        void Progress(long done)
        {
            if (done - lastReport < (4 << 20) && done != p.Total) return;
            lastReport = done; p.Done = done; report(p);
        }
        var created = new List<string>();
        string downloadsDir = DownloadDir(dbPath);
        try
        {
            long before = 0;
            foreach (var (name, size, sha) in missing)
            {
                string target = Path.Combine(modelDir, name);
                string part = target + ".part";
                created.Add(part);
                created.Add(target);
                using (var response = await http.GetAsync(model.BaseUrl + name, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false))
                {
                    response.EnsureSuccessStatusCode();
                    await using var from = await response.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
                    await using var to = File.Create(part);
                    var buffer = new byte[1 << 16];
                    long got0 = 0;
                    int n;
                    while ((n = await from.ReadAsync(buffer, ct).ConfigureAwait(false)) > 0)
                    {
                        await to.WriteAsync(buffer.AsMemory(0, n), ct).ConfigureAwait(false);
                        got0 += n;
                        Progress(before + got0);
                    }
                }
                before += size;
                string got = await SeforimLibraryFileChecksum.Sha256Async(part, (d, t) => { }, ct).ConfigureAwait(false);
                if (!string.Equals(got, sha, StringComparison.OrdinalIgnoreCase))
                {
                    File.Delete(part);
                    throw new InvalidDataException($"{name}: sha256 {got}, expected {sha}");
                }
                File.Move(part, target, overwrite: true);
            }

            if (vectorsHere) { p.Phase = "installed"; report(p); return; }
            bool viaChain = false;
            if (release.Chain.Length > 0)
            {
                try
                {
                    long done = modelBytes;
                    foreach (var delta in release.Chain)
                    {
                        long start = done;
                        await InstallOneAsync(http, dbPath, delta, closeVectors, d => Progress(start + d), q => { p.Phase = q; report(p); }, ct).ConfigureAwait(false);
                        done += delta.Segment.Size;
                    }
                    viaChain = true;
                }
                catch (Exception) when (!ct.IsCancellationRequested && IsOurs(dbPath))
                {
                    // A delta that does not apply: the whole base instead (Otzaria's fallback).
                    p.Total = modelBytes + release.DownloadBytes + release.Segment.Size;
                    p.Phase = "downloading"; report(p);
                }
            }
            if (!viaChain)
            {
                long start = p.Total - release.Segment.Size;
                await InstallOneAsync(http, dbPath, release, closeVectors, d => Progress(start + d), q => { p.Phase = q; report(p); }, ct).ConfigureAwait(false);
            }
            else
            {
                // Otzaria's sidecar compacts a set grown by deltas when its policy asks (its default policy decides).
                p.Phase = "unpacking"; report(p);
                closeVectors();
                try { VectorCompact.Compact(VectorsDir(dbPath), new VectorCompactionPolicy(), null, ct); }
                catch (Exception) when (!ct.IsCancellationRequested)
                {
                    // Not compacted: the set searches the same and is compacted after the next update.
                }
                finally { MarkOurs(dbPath); } // compaction may have written a new CURRENT before it failed
            }
            MarkOurs(dbPath);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // Cancel leaves nothing behind: the model files this run fetched and the partial vectors download.
            foreach (string f in created)
                try { if (File.Exists(f)) File.Delete(f); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            try { if (Directory.Exists(downloadsDir)) Directory.Delete(downloadsDir, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            throw;
        }
        p.Phase = "installed"; report(p);
    }

    /// <summary>Downloads one release (base or delta: every part resumable and checked, then joined) and installs it
    /// with KitveiHakodesh.Semantic's VectorInstall, which checks the manifest, the blocks and the model identity and writes a new generation.</summary>
    private static async Task InstallOneAsync(HttpClient http, string dbPath, Release release, Action closeVectors,
        Action<long> progress, Action<string> phase, CancellationToken ct)
    {
        string downloadsDir = DownloadDir(dbPath);
        bool downloaded = false;
        try
        {
            Directory.CreateDirectory(downloadsDir);
            long free = SemanticPackInstaller.FreeBytes(downloadsDir);
            if (free > 0 && free < release.Segment.Size * 3)
                throw new IOException($"Not enough free space: {free / 1048576:N0} MB, need about {release.Segment.Size * 3 / 1048576:N0} MB");
            // Checked as bytes, exactly as published: a string decode could drop a BOM and change what the install hashes.
            byte[] manifestBytes = await http.GetByteArrayAsync(release.ManifestUrl, ct).ConfigureAwait(false);
            if (release.ManifestSha256 != null)
            {
                string gotManifest = Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(manifestBytes));
                if (!string.Equals(gotManifest, release.ManifestSha256, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException($"{release.ManifestUrl}: sha256 {gotManifest}, expected {release.ManifestSha256}");
            }
            string manifestJson = new System.Text.UTF8Encoding(false, true).GetString(manifestBytes);
            string segment = Path.Combine(downloadsDir, release.Segment.Name);
            // Every file is downloaded (resumable) and checked before they are joined, so a stop never leaves a half-joined one.
            long doneBefore = 0;
            foreach (var asset in release.Parts)
            {
                string part = Path.Combine(downloadsDir, asset.Name + ".part");
                long from = doneBefore;
                await new SeforimLibraryResumableFileDownload(http).DownloadAsync(release.Tag, asset, part, part + ".resume.json",
                    (done, total) => progress(from + done), ct).ConfigureAwait(false);
                doneBefore += asset.Size;
            }
            phase("verifying");
            foreach (var asset in release.Parts)
            {
                if (asset.Sha256 == null) continue;
                string part = Path.Combine(downloadsDir, asset.Name + ".part");
                string got = await SeforimLibraryFileChecksum.Sha256Async(part, (d, t) => { }, ct).ConfigureAwait(false);
                if (!string.Equals(got, asset.Sha256, StringComparison.OrdinalIgnoreCase))
                {
                    File.Delete(part);
                    throw new InvalidDataException($"{asset.Name}: sha256 {got}, the release says {asset.Sha256}");
                }
            }
            downloaded = release.Parts.Length > 1; // a failed join clears the download folder: a half-joined file is never resumed
            string first = Path.Combine(downloadsDir, release.Parts[0].Name + ".part");
            foreach (var asset in release.Parts.Skip(1))
            {
                string part = Path.Combine(downloadsDir, asset.Name + ".part");
                await using (var to = new FileStream(first, FileMode.Append, FileAccess.Write))
                await using (var from = File.OpenRead(part))
                    await from.CopyToAsync(to, 1 << 20, ct).ConfigureAwait(false);
                File.Delete(part);
            }
            File.Move(first, segment, overwrite: true);
            downloaded = true;
            foreach (var asset in release.Parts) File.Delete(Path.Combine(downloadsDir, asset.Name + ".part.resume.json"));

            phase("unpacking");
            RefuseAnotherAppsSet(dbPath); // Otzaria may have installed a set of its own during the download
            closeVectors();
            string vectors = VectorsDir(dbPath);
            Directory.CreateDirectory(vectors);
            // Otzaria's sidecar install: a base starts a new generation, a delta applies to the current one.
            string before = SetStamp(dbPath);
            try { VectorInstall.Install(vectors, segment, manifestJson, release.ManifestSha256, release.Model.IdentityJson, ct); }
            finally { if (SetStamp(dbPath) != before) MarkOurs(dbPath); } // a set the install put in place is ours even when it then failed
            try { File.Delete(segment); } catch (IOException) { }
        }
        catch (Exception) when (downloaded && !ct.IsCancellationRequested)
        {
            // A download that failed its checks (here or in the set install) is never kept: the next try starts clean.
            try { if (Directory.Exists(downloadsDir)) Directory.Delete(downloadsDir, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            throw;
        }
    }
}
