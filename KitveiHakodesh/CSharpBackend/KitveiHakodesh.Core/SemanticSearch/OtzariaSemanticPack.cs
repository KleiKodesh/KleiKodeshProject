using System.Globalization;
using System.Net.Http;
using System.Text.Json;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimLibraryDownload;
using SeforimSearch.Engine;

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

    /// <summary>The models a release is looked up for, first found wins: the installed set's own model; with none
    /// installed (or a replaceable set in this app's own folder) every supported one.</summary>
    public static OtzariaSemanticModel[] WantedModels(string dbPath)
    {
        var installed = InstalledVectors(dbPath).Model;
        if (installed == null) return OtzariaSemanticModel.All;
        return SemanticSearchLibrary.LibraryKind(dbPath) == "own"
            ? [installed, .. OtzariaSemanticModel.All.Where(m => m != installed)]
            : [installed];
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
    /// Whether a set's model identity is the one of <paramref name="modelJson"/>, as the engine's install compares them:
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

    /// <summary>
    /// True when the folder holds a vector set that is of no model this app supports (or cannot be read) and the folder is
    /// another app's: installing there would take that app off its own model, so nothing is ever installed over it.
    /// </summary>
    public static bool HoldsAnotherAppsSet(string dbPath) =>
        SemanticSearchLibrary.LibraryKind(dbPath) != "own"
        && (File.Exists(Path.Combine(VectorsDir(dbPath), "CURRENT")) || File.Exists(Path.Combine(VectorsDir(dbPath), "PREVIOUS")))
        && InstalledVectors(dbPath).Model == null;

    /// <summary>Throws when <see cref="HoldsAnotherAppsSet"/>, or when another app's set is of a model other than
    /// <paramref name="installing"/>: asked before the download and again right before the install.</summary>
    public static void RefuseAnotherAppsSet(string dbPath, OtzariaSemanticModel? installing = null)
    {
        if (HoldsAnotherAppsSet(dbPath) || (installing != null && SemanticSearchLibrary.LibraryKind(dbPath) != "own"
                && InstalledVectors(dbPath).Model is { } held && held != installing))
            throw new InvalidOperationException("Otzaria's own vectors of another model are installed here; they are not replaced");
    }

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
        s.Fits = s.Installed && ofModel != null && version == library;
        if (HoldsAnotherAppsSet(dbPath))
        {
            s.Problem = "The installed vectors are of another Otzaria model";
            s.ProblemCode = OtherModelCode;
        }
        try { if (Directory.Exists(s.IndexDir)) s.Bytes = new DirectoryInfo(Path.Combine(s.IndexDir, "segments")).EnumerateFiles().Sum(f => f.Length); }
        catch (IOException) { }
        return s;
    }

    /// <summary>One vector release for a library version. <paramref name="Parts"/>: the files that, one after the other,
    /// are <paramref name="Segment"/> (GitHub takes no file over 2 GB); one file = the segment itself.</summary>
    public sealed record Release(OtzariaSemanticModel Model, string Tag, int LibraryVersion, string ManifestUrl, string? ManifestSha256,
        SeforimLibraryReleaseAsset Segment, SeforimLibraryReleaseAsset[] Parts);

    /// <summary>
    /// Finds the vector release for <paramref name="libraryVersion"/> (network); null when Otzaria published none.
    /// First the release feed + the manifest by its fixed name (plain github.com files, no API rate limit, which
    /// behind a shared filter address is often used up); the GitHub API only when the feed cannot say.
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
    private const string DownloadBase = "https://github.com/Otzaria/SeforimLibrary/releases/download/";
    /// <summary>
    /// The release from the Atom feed (exactly one vectors tag for this version, else null) and its manifest, which
    /// must match in every field we rely on. The manifest's sha256 is taken of the bytes checked here, so the install
    /// (which downloads it again) refuses any other file; the segment is checked against the manifest's sha256 and size.
    /// </summary>
    public static async Task<Release?> FindFromFeedAsync(HttpClient http, int libraryVersion, OtzariaSemanticModel model, CancellationToken ct)
    {
        string v = libraryVersion.ToString(CultureInfo.InvariantCulture);
        var tagRe = new Regex("^" + Regex.Escape(model.VectorsTagPrefix) + "(v" + v + @"-\d{14})$", RegexOptions.CultureInvariant);
        System.Xml.Linq.XDocument feed;
        using (var response = await http.GetAsync(ReleasesFeed, ct).ConfigureAwait(false))
        {
            response.EnsureSuccessStatusCode();
            await using var s = await response.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
            feed = await System.Xml.Linq.XDocument.LoadAsync(s, System.Xml.Linq.LoadOptions.None, ct).ConfigureAwait(false);
        }
        System.Xml.Linq.XNamespace atom = "http://www.w3.org/2005/Atom";
        var tags = feed.Root?.Elements(atom + "entry")
            .SelectMany(e => e.Elements(atom + "link"))
            .Select(l => (string?)l.Attribute("href") ?? "")
            .Select(h => { int at = h.LastIndexOf("/releases/tag/", StringComparison.Ordinal); return at < 0 ? "" : Uri.UnescapeDataString(h[(at + 14)..]); })
            .Where(t => tagRe.IsMatch(t)).Distinct(StringComparer.Ordinal).ToList() ?? [];
        if (tags.Count != 1) return null;
        string releaseTag = tags[0];
        return await ReadReleaseAsync(http, releaseTag, tagRe.Match(releaseTag).Groups[1].Value, libraryVersion, model, ct).ConfigureAwait(false);
    }

    /// <summary>A release whose tag is known, from its manifest; null when the release lacks a file.</summary>
    private static async Task<Release?> ReadReleaseAsync(HttpClient http, string releaseTag, string libraryTag, int libraryVersion,
        OtzariaSemanticModel model, CancellationToken ct)
    {
        string v = libraryVersion.ToString(CultureInfo.InvariantCulture);
        string manifestName = $"otzaria-vectors-{model.IdentityDigest[..8]}-v{v}-base.manifest.json";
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
        if (Str(m, "format") != "otzaria-vectors-release" || Num(m, "formatVersion") != 1 || Str(m, "kind") != "base"
            || Str(m, "identityDigest") != model.IdentityDigest || !ofModel
            || Num(m, "toLibraryVersion") != libraryVersion || Str(m, "libraryReleaseTag") != libraryTag
            || !Regex.IsMatch(segSha, "^[0-9a-f]{64}$", RegexOptions.CultureInvariant) || segSize <= 0)
            throw new InvalidDataException($"{manifestName} of {releaseTag} is not the manifest expected for library v{v}");
        string manifestSha = Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(bytes));
        // The manifest's segment sha256 / size are of the UNPACKED .oxv: the engine's install checks them after
        // unpacking (seforim-vectors install.rs install_locked). The packed .zst we download has no published
        // sha256 here, so none is passed; its size (progress, free space) comes from the file itself.
        string segName = $"otzaria-vectors-{model.IdentityDigest[..8]}-v{v}-base.oxv.zst";
        string segUrl = DownloadBase + Uri.EscapeDataString(releaseTag) + "/" + segName;
        if (PartsOf(m, segName, segUrl) is { } parts)
            return new Release(model, releaseTag, libraryVersion, manifestUrl, manifestSha,
                new SeforimLibraryReleaseAsset(segName, parts.Sum(p => p.Size), segUrl, null), parts);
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
        var segment = new SeforimLibraryReleaseAsset(segName, packed, segUrl, null);
        return new Release(model, releaseTag, libraryVersion, manifestUrl, manifestSha, segment, [segment]);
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

    /// <summary>The GitHub API path (rate-limited): used only when the feed cannot name the release.</summary>
    public static async Task<Release?> FindFromApiAsync(HttpClient http, int libraryVersion, OtzariaSemanticModel model, CancellationToken ct)
    {
        var tagOf = new Regex(@"^v(\d+)-", RegexOptions.CultureInvariant);
        string? libraryTag = null;
        for (int page = 1; page <= 3 && libraryTag == null; page++)
        {
            using var list = await GetJsonAsync(http, $"{ReleasesApi}?per_page=100&page={page}", ct).ConfigureAwait(false);
            if (list == null || list.RootElement.GetArrayLength() == 0) break;
            foreach (var r in list.RootElement.EnumerateArray())
            {
                string tag = r.GetProperty("tag_name").GetString() ?? "";
                var m = tagOf.Match(tag);
                if (m.Success && int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture) == libraryVersion) { libraryTag = tag; break; }
            }
        }
        if (libraryTag == null) return null;
        string releaseTag = model.VectorsTagPrefix + libraryTag;
        using var release = await GetJsonAsync(http, $"{ReleasesApi}/tags/{Uri.EscapeDataString(releaseTag)}", ct).ConfigureAwait(false);
        if (release == null) return null;
        string suffix = $"-v{libraryVersion}-base";
        JsonElement? manifest = null, segment = null;
        foreach (var a in release.RootElement.GetProperty("assets").EnumerateArray())
        {
            string name = a.GetProperty("name").GetString() ?? "";
            if (!name.StartsWith("otzaria-vectors-", StringComparison.Ordinal)) continue;
            if (name.EndsWith(suffix + ".manifest.json", StringComparison.Ordinal)) manifest = a.Clone();
            else if (name.EndsWith(suffix + ".oxv.zst", StringComparison.Ordinal)) segment = a.Clone();
        }
        // In parts: the manifest lists them.
        if (manifest != null && segment == null)
            return await ReadReleaseAsync(http, releaseTag, libraryTag, libraryVersion, model, ct).ConfigureAwait(false);
        if (manifest == null || segment == null) return null;
        string manifestName = manifest.Value.GetProperty("name").GetString()!;
        string? published = DigestOf(manifest.Value)
            ?? (release.RootElement.TryGetProperty("body", out var body) ? ShaAfter(body.GetString(), manifestName) : null);
        var seg = segment.Value;
        var whole = new SeforimLibraryReleaseAsset(seg.GetProperty("name").GetString()!, seg.GetProperty("size").GetInt64(),
            seg.GetProperty("browser_download_url").GetString()!, DigestOf(seg));
        return new Release(model, releaseTag, libraryVersion, manifest.Value.GetProperty("browser_download_url").GetString()!, published, whole, [whole]);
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

    private static string? DigestOf(JsonElement asset) =>
        asset.TryGetProperty("digest", out var d) && d.GetString() is { } s && s.StartsWith("sha256:", StringComparison.OrdinalIgnoreCase)
            ? s.Substring(7).ToLowerInvariant() : null;

    /// <summary>Otzaria's rule: the first SHA-256 after the manifest's name in the release notes, else the only one there.</summary>
    private static string? ShaAfter(string? body, string name)
    {
        if (body == null) return null;
        string text = body.ToLowerInvariant();
        var sha = new Regex(@"\b[0-9a-f]{64}\b", RegexOptions.CultureInvariant);
        int at = text.IndexOf(name.ToLowerInvariant(), StringComparison.Ordinal);
        if (at >= 0 && sha.Match(text, at + name.Length) is { Success: true } after) return after.Value;
        var all = sha.Matches(text).Select(m => m.Value).Distinct().ToList();
        return all.Count == 1 ? all[0] : null;
    }

    /// <summary>
    /// Downloads what is missing: the model (beside seforim.db, as Otzaria), then the vectors of the library's version
    /// (resumable), installed into the vector set as Otzaria installs them. <paramref name="closeVectors"/> lets go of
    /// the open set first.
    /// </summary>
    public static async Task InstallAsync(HttpClient http, string dbPath, Release release, Action closeVectors,
        Action<SemanticPackProgress> report, CancellationToken ct)
    {
        var model = release.Model;
        string modelDir = ModelDir(dbPath, model);
        Directory.CreateDirectory(modelDir);
        // One bar for the whole install: the model files still missing, then the vectors.
        var missing = model.Files.Where(f => !(File.Exists(Path.Combine(modelDir, f.Name))
            && new FileInfo(Path.Combine(modelDir, f.Name)).Length == f.Size)).ToList();
        long modelBytes = missing.Sum(f => f.Size);
        // The vectors are here already (only the model was missing): not downloaded again.
        var held = InstalledVectors(dbPath);
        bool vectorsHere = held.Model == model && held.Version == release.LibraryVersion;
        var p = new SemanticPackProgress { Tag = release.Tag, Phase = "downloading", Total = modelBytes + (vectorsHere ? 0 : release.Segment.Size) };
        report(p);
        long lastReport = 0;
        void Progress(long done)
        {
            if (done - lastReport < (4 << 20) && done != p.Total) return;
            lastReport = done; p.Done = done; report(p);
        }
        var created = new List<string>();
        bool downloaded = false;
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
            Directory.CreateDirectory(downloadsDir);
            long free = SemanticPackInstaller.FreeBytes(downloadsDir);
            if (free > 0 && free < release.Segment.Size * 3)
                throw new IOException($"Not enough free space: {free / 1048576:N0} MB, need about {release.Segment.Size * 3 / 1048576:N0} MB");
            // Checked as bytes, exactly as published: a string decode could drop a BOM and change what the engine hashes.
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
            long doneBefore = modelBytes;
            foreach (var asset in release.Parts)
            {
                string part = Path.Combine(downloadsDir, asset.Name + ".part");
                long from = doneBefore;
                await new SeforimLibraryResumableFileDownload(http).DownloadAsync(release.Tag, asset, part, part + ".resume.json",
                    (done, total) => Progress(from + done), ct).ConfigureAwait(false);
                doneBefore += asset.Size;
            }
            p.Phase = "verifying"; report(p);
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

            p.Phase = "unpacking"; report(p);
            RefuseAnotherAppsSet(dbPath, model); // the other app may have switched its model during the download
            closeVectors();
            string vectors = VectorsDir(dbPath);
            Directory.CreateDirectory(vectors);
            // Otzaria's sidecar install: checks the manifest, the blocks and the model identity, writes a new generation.
            SeforimIndex.InstallVectors(vectors, segment, manifestJson, release.ManifestSha256, model.IdentityJson, ct);
            try { File.Delete(segment); } catch (IOException) { }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // Cancel leaves nothing behind: the model files this run fetched and the partial vectors download.
            foreach (string f in created)
                try { if (File.Exists(f)) File.Delete(f); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            try { if (Directory.Exists(downloadsDir)) Directory.Delete(downloadsDir, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            throw;
        }
        catch (Exception) when (downloaded && !ct.IsCancellationRequested)
        {
            // A download that failed its checks (here or in the engine's install) is never kept: the next try starts clean.
            try { if (Directory.Exists(downloadsDir)) Directory.Delete(downloadsDir, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            throw;
        }
        p.Phase = "installed"; report(p);
    }
}
