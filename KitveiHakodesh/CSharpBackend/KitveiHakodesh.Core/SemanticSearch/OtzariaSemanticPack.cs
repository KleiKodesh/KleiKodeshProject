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
/// library this app downloads), where Otzaria keeps them: the query model in <c>&lt;books&gt;\meivin-qa491-onnx</c>
/// beside seforim.db, the vector set in <c>vectors</c> one folder up (<c>%APPDATA%\otzaria\vectors</c> for
/// Otzaria). The model and vectors are the Otzaria Project's (otzaria.org), used with their permission, not for profit.
/// </summary>
public static class OtzariaSemanticPack
{
    public const string Kind = "otzaria";
    public const string ModelFolderName = "meivin-qa491-onnx";
    public const string VectorsFolderName = "vectors";
    public const string DownloadFolderName = "vectors-download";
    public const string Attribution = "Otzaria Project (otzaria.org): the Meivin model and the library's vectors";

    /// <summary>The identity Otzaria's vectors for this model are built with (Otzaria's asset
    /// <c>meivin-qa491-windows-onnx/model.json</c>): an install refuses a release of another.</summary>
    public const string VectorsIdentityJson = """
{
  "family_id": "otzaria/Meivin-Embed-QA491-native256",
  "tokenizer_checksum": "0664287976ecb078bdfd8f5e5515dc87d8cb7f985a79a481aa1cdf7a7321c0e9",
  "embedding_dim": 256,
  "pooling": "in-graph",
  "max_tokens": 256,
  "query_max_tokens": 128,
  "embedding_text_version": 2,
  "normalization_version": 1,
  "chunking_identity": 320260894818558297,
  "query_packages": [
    {
      "checksum": "e90a67be02c077990c7bc2a6485f6872769ac2a71eb9779d25ceb1fcd97ac9b3",
      "quantization": "int8"
    },
    {
      "checksum": "5f80c47d3310a21fcc0c2f541fbb5732ba254555ef45afc2712cab63c8a33059",
      "quantization": "fp32"
    }
  ]
}
""";
    private const long VectorsChunkingIdentity = 320260894818558297;
    private const string VectorsTagPrefix = "vectors-qa491-windows-";

    /// <summary>The model release Otzaria installs (name, size, sha256).</summary>
    private const string ModelBaseUrl = "https://github.com/Otzaria/otzaria-semantic-search/releases/download/model-meivin-qa491-int8-v1/";
    private static readonly (string Name, long Size, string Sha256)[] ModelFiles =
    [
        ("query.int8.onnx", 42625431, "82b87180616cee55357b90858f327f4d98b86b2e5589f6771d50b788ad383597"),
        ("tokenizer.json", 2191362, "0664287976ecb078bdfd8f5e5515dc87d8cb7f985a79a481aa1cdf7a7321c0e9"),
        ("model.json", 634, "58227b5df294a2c20a706482de5d431875941f22ee5007cf20ddc84536801fad"),
        ("LICENSE", 3992, "92267258dabd9077849cc5ab63a5b0b0b3ca9849e1112fd0d13d9691df7e0739"),
    ];
    private const string ReleasesApi = "https://api.github.com/repos/Otzaria/SeforimLibrary/releases";

    public static string ModelDir(string dbPath) => Path.Combine(DbDir(dbPath), ModelFolderName);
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

    public static bool ModelInstalled(string dbPath) =>
        ModelFiles.Take(3).All(f => File.Exists(Path.Combine(ModelDir(dbPath), f.Name)));

    /// <summary>The installed vector set's library version and whether it is of this model's identity; (0, false) when none.</summary>
    public static (int Version, bool OfModel) InstalledVectors(string dbPath)
    {
        try
        {
            string dir = VectorsDir(dbPath);
            string current = Path.Combine(dir, "CURRENT");
            if (!File.Exists(current)) return (0, false);
            using var pointer = JsonDocument.Parse(File.ReadAllBytes(current));
            string set = pointer.RootElement.GetProperty("set").GetString() ?? "";
            using var doc = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(dir, set)));
            var root = doc.RootElement;
            int version = root.GetProperty("library_version").GetInt32();
            bool ofModel = root.TryGetProperty("identity", out var id) && id.TryGetProperty("model", out var m)
                && m.TryGetProperty("chunking_identity", out var c) && c.GetInt64() == VectorsChunkingIdentity;
            return (version, ofModel);
        }
        catch (Exception e) when (e is IOException or JsonException or KeyNotFoundException or InvalidOperationException or UnauthorizedAccessException)
        {
            return (0, false);
        }
    }

    /// <summary>The pack status of an Otzaria library, in the shape the tab shows.</summary>
    public static SemanticPackStatus Status(string dbPath)
    {
        int library = LibraryVersion(dbPath);
        var (version, ofModel) = InstalledVectors(dbPath);
        bool model = ModelInstalled(dbPath);
        var s = new SemanticPackStatus
        {
            Kind = Kind, Source = "library", IndexDir = VectorsDir(dbPath), ModelDir = ModelDir(dbPath),
            Installed = version > 0 && model, Pack = version, ModelId = "otzaria/Meivin-Embed-QA491-native256",
            PackLibrary = version > 0 ? "v" + version.ToString(CultureInfo.InvariantCulture) : "",
            DbLibrary = library > 0 ? "v" + library.ToString(CultureInfo.InvariantCulture) : "",
        };
        s.Fits = s.Installed && ofModel && version == library;
        if (version > 0 && !ofModel) s.Problem = "The installed vectors are of another Otzaria model";
        try { if (Directory.Exists(s.IndexDir)) s.Bytes = new DirectoryInfo(Path.Combine(s.IndexDir, "segments")).EnumerateFiles().Sum(f => f.Length); }
        catch (IOException) { }
        return s;
    }

    /// <summary>One vector release for a library version.</summary>
    public sealed record Release(string Tag, int LibraryVersion, string ManifestUrl, string? ManifestSha256, SeforimLibraryReleaseAsset Segment);

    /// <summary>Finds the vector release for <paramref name="libraryVersion"/> (network); null when Otzaria published none.</summary>
    public static async Task<Release?> FindAsync(HttpClient http, int libraryVersion, CancellationToken ct)
    {
        if (libraryVersion <= 0) return null;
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
        string releaseTag = VectorsTagPrefix + libraryTag;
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
        if (manifest == null || segment == null) return null;
        string manifestName = manifest.Value.GetProperty("name").GetString()!;
        string? published = DigestOf(manifest.Value)
            ?? (release.RootElement.TryGetProperty("body", out var body) ? ShaAfter(body.GetString(), manifestName) : null);
        var seg = segment.Value;
        return new Release(releaseTag, libraryVersion, manifest.Value.GetProperty("browser_download_url").GetString()!, published,
            new SeforimLibraryReleaseAsset(seg.GetProperty("name").GetString()!, seg.GetProperty("size").GetInt64(),
                seg.GetProperty("browser_download_url").GetString()!, DigestOf(seg)));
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
        string modelDir = ModelDir(dbPath);
        Directory.CreateDirectory(modelDir);
        // One bar for the whole install: the model files still missing, then the vectors.
        var missing = ModelFiles.Where(f => !(File.Exists(Path.Combine(modelDir, f.Name))
            && new FileInfo(Path.Combine(modelDir, f.Name)).Length == f.Size)).ToList();
        long modelBytes = missing.Sum(f => f.Size);
        var p = new SemanticPackProgress { Tag = release.Tag, Phase = "downloading", Total = modelBytes + release.Segment.Size };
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
                using (var response = await http.GetAsync(ModelBaseUrl + name, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false))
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

            Directory.CreateDirectory(downloadsDir);
            long free = SemanticPackInstaller.FreeBytes(downloadsDir);
            if (free > 0 && free < release.Segment.Size * 3)
                throw new IOException($"Not enough free space: {free / 1048576:N0} MB, need about {release.Segment.Size * 3 / 1048576:N0} MB");
            string manifestJson = await http.GetStringAsync(release.ManifestUrl, ct).ConfigureAwait(false);
            string segment = Path.Combine(downloadsDir, release.Segment.Name);
            string part2 = segment + ".part";
            await new SeforimLibraryResumableFileDownload(http).DownloadAsync(release.Tag, release.Segment, part2, part2 + ".resume.json",
                (done, total) => Progress(modelBytes + done), ct).ConfigureAwait(false);
            if (release.Segment.Sha256 != null)
            {
                p.Phase = "verifying"; report(p);
                string got = await SeforimLibraryFileChecksum.Sha256Async(part2, (d, t) => { }, ct).ConfigureAwait(false);
                if (!string.Equals(got, release.Segment.Sha256, StringComparison.OrdinalIgnoreCase))
                {
                    File.Delete(part2);
                    throw new InvalidDataException($"{release.Segment.Name}: sha256 {got}, the release says {release.Segment.Sha256}");
                }
            }
            File.Move(part2, segment, overwrite: true);
            File.Delete(part2 + ".resume.json");

            p.Phase = "unpacking"; report(p);
            closeVectors();
            string vectors = VectorsDir(dbPath);
            Directory.CreateDirectory(vectors);
            // Otzaria's sidecar install: checks the manifest, the blocks and the model identity, writes a new generation.
            SeforimIndex.InstallVectors(vectors, segment, manifestJson, release.ManifestSha256, VectorsIdentityJson, ct);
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
        p.Phase = "installed"; report(p);
    }
}
