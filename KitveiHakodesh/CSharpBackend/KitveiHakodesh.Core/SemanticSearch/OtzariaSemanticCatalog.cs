using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// Otzaria's model catalog (its <c>assets/semantic/catalog.json</c>): which model Otzaria searches with now, so the
/// Otzaria developers can switch models without an app update. Read from GitHub, checked exactly as Otzaria checks it
/// (<c>semantic_model_catalog.dart</c>), kept beside the app with every profile ever seen (a profile id never changes
/// meaning, so an installed set of a profile dropped later still has its model), never taken back to an older
/// revision. Without a copy the one this app shipped with (revision 2) is used.
/// </summary>
public static class OtzariaSemanticCatalog
{
    public const string CatalogUrl = "https://raw.githubusercontent.com/Otzaria/otzaria/dev/assets/semantic/catalog.json";
    public const string FolderPrefix = "semantic-catalog-";
    private const string FileName = "otzaria-catalog.json";
    private const int MaxHistory = 64;

    /// <summary>One catalog profile: its model files, identity and vectors release prefix.</summary>
    public sealed record Profile(string Id, string Label, string IdentityJson, string FamilyId, string VectorsTagPrefix, string BaseUrl,
        (string Name, long Size, string Sha256) Graph, (string Name, long Size, string Sha256)[] Files, int NormalizationVersion, int TextVersion);

    public sealed record Catalog(int Revision, string? Recommended, bool ReplaceLegacySelection, IReadOnlyDictionary<string, Profile> Profiles, string RawJson)
    {
        public Profile? Preferred => Recommended != null && Profiles.TryGetValue(Recommended, out var p) ? p : null;
    }

    private static readonly object Gate = new();
    private static Catalog? _current;
    private static Dictionary<string, (Profile Profile, string Raw)>? _history;

    /// <summary>The catalog in use: the last good copy beside the app, else the bundled one.</summary>
    public static Catalog Current { get { lock (Gate) { EnsureLoaded(); return _current!; } } }

    /// <summary>Every profile ever seen (the current catalog's included), by id.</summary>
    public static IReadOnlyList<Profile> Known
    {
        get { lock (Gate) { EnsureLoaded(); return _history!.Values.Select(h => h.Profile).ToList(); } }
    }

    private static string StorePath => Path.Combine(AppFileLocator.ResolveWritablePath(SemanticPackLocation.AppFolderName), FileName);

    private static void EnsureLoaded()
    {
        if (_current != null) return;
        _history = new Dictionary<string, (Profile, string)>(StringComparer.Ordinal);
        Catalog bundled = Parse(Bundled);
        _current = bundled;
        try
        {
            if (File.Exists(StorePath))
            {
                var store = JsonNode.Parse(File.ReadAllBytes(StorePath))?.AsObject() ?? throw new FormatException("store is not an object");
                var catalog = Parse(store["catalog"]?.GetValue<string>() ?? throw new FormatException("store has no catalog"));
                var history = new Dictionary<string, (Profile, string)>(StringComparer.Ordinal);
                foreach (var raw in store["history"]?.AsArray() ?? throw new FormatException("store has no history"))
                {
                    string text = raw?.GetValue<string>() ?? throw new FormatException("history entry");
                    var p = ParseProfile(JsonDocument.Parse(text).RootElement);
                    if (!history.TryAdd(p.Id, (p, text))) throw new FormatException("duplicate history");
                }
                CheckHistory(catalog, history);
                if (catalog.Revision >= bundled.Revision) _current = catalog;
                foreach (var (id, h) in history) _history[id] = h;
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException or FormatException or InvalidOperationException)
        {
            // A broken copy: the bundled catalog stands, and the next good download replaces the copy.
        }
        CheckHistory(_current, _history);
    }

    /// <summary>Downloads the catalog and keeps it when it is valid and not older than the one in use (network).
    /// Returns false when GitHub gave none (offline); throws on a catalog that fails the checks.</summary>
    public static async Task<bool> RefreshAsync(HttpClient http, CancellationToken ct)
    {
        string raw;
        using (var response = await http.GetAsync(CatalogUrl, ct).ConfigureAwait(false))
        {
            if (!response.IsSuccessStatusCode) return false;
            if (response.Content.Headers.ContentLength > 262144) throw new FormatException("Catalogue too large");
            raw = await response.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
        }
        var catalog = Parse(raw);
        lock (Gate)
        {
            EnsureLoaded();
            var previous = _current!;
            if (catalog.Revision < previous.Revision
                || (catalog.Revision == previous.Revision && !JsonNode.DeepEquals(JsonNode.Parse(raw), JsonNode.Parse(previous.RawJson))))
                throw new FormatException("Catalogue revision rollback or reuse");
            var history = new Dictionary<string, (Profile, string)>(_history!, StringComparer.Ordinal);
            CheckHistory(catalog, history);
            if (history.Count > MaxHistory) throw new FormatException("Catalogue history capacity exceeded");
            var store = new JsonObject
            {
                ["catalog"] = raw,
                ["history"] = new JsonArray(history.Values.Select(h => (JsonNode?)JsonValue.Create(h.Item2)).ToArray()),
            };
            Directory.CreateDirectory(Path.GetDirectoryName(StorePath)!);
            string temp = StorePath + ".tmp";
            File.WriteAllText(temp, store.ToJsonString(), new UTF8Encoding(false));
            File.Move(temp, StorePath, overwrite: true);
            _current = catalog;
            _history = history;
        }
        return true;
    }

    /// <summary>Adds the catalog's profiles to the history; a profile id already there must be byte-for-byte the same.</summary>
    private static void CheckHistory(Catalog catalog, Dictionary<string, (Profile Profile, string Raw)> history)
    {
        using var doc = JsonDocument.Parse(catalog.RawJson);
        foreach (var item in doc.RootElement.GetProperty("profiles").EnumerateArray())
        {
            string raw = item.GetRawText();
            string id = item.GetProperty("id").GetString()!;
            if (history.TryGetValue(id, out var known))
            {
                if (!JsonNode.DeepEquals(JsonNode.Parse(known.Raw), JsonNode.Parse(raw)))
                    throw new FormatException($"Catalogue profile {id} changed");
            }
            else history[id] = (catalog.Profiles[id], raw);
        }
    }

    /// <summary>Otzaria's <c>SemanticModelCatalog.parse</c>.</summary>
    public static Catalog Parse(string raw)
    {
        if (Encoding.UTF8.GetByteCount(raw) > 262144) throw new FormatException("Catalogue too large");
        using var doc = JsonDocument.Parse(raw);
        var json = doc.RootElement;
        if (json.ValueKind != JsonValueKind.Object || !NumberIs(json, "schemaVersion", 1)
            || !IsInt(json, "revision", out int revision) || revision < 1
            || !json.TryGetProperty("profiles", out var list) || list.ValueKind != JsonValueKind.Array || list.GetArrayLength() > 16
            || (json.TryGetProperty("replaceLegacySelection", out var rl) && rl.ValueKind is not (JsonValueKind.True or JsonValueKind.False or JsonValueKind.Null)))
            throw new FormatException("Invalid catalogue");
        var profiles = new Dictionary<string, Profile>(StringComparer.Ordinal);
        var families = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in list.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Object) throw new FormatException("Invalid catalogue profile");
            var p = ParseProfile(item);
            if (profiles.ContainsKey(p.Id) || !families.Add(p.FamilyId)) throw new FormatException("Duplicate catalogue profile");
            profiles[p.Id] = p;
        }
        string? recommended = null;
        if (json.TryGetProperty("recommended", out var rec) && rec.ValueKind != JsonValueKind.Null)
        {
            if (rec.ValueKind != JsonValueKind.String || !profiles.ContainsKey(rec.GetString()!)) throw new FormatException("Unknown recommended profile");
            recommended = rec.GetString();
        }
        return new Catalog(revision, recommended, rl.ValueKind == JsonValueKind.True, profiles, raw);
    }

    private static readonly HashSet<string> BundledFamilies = new(StringComparer.Ordinal)
    {
        "otzaria/Meivin-Embed-QA491-native256",
        "otzaria/Pardes-QA491-int8-384",
        "ArieLLL123/judaic-semantic-round2-onnx-zayit@1ec8dc68888bcea774ae9f735b2fe7cd9dc7f3ca",
    };

    /// <summary>Text recipes Otzaria knows: chunking identity -> (normalization version, embedding text version).</summary>
    private static readonly Dictionary<long, (int, int)> KnownRecipes = new()
    {
        [320260894818558297] = (1, 2),
        [2685558872390372738] = (1, 2),
        [-5112591541559345004] = (2, 3),
        [-5976147488481617769] = (1, 4),
        [5649720201833056504] = (4, 3),
    };

    private static readonly Regex Slug = new("^[a-z0-9][a-z0-9-]{0,63}$", RegexOptions.CultureInvariant);
    private static readonly Regex FileNameRe = new("^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$", RegexOptions.CultureInvariant);
    private static readonly Regex Sha = new("^[0-9a-f]{64}$", RegexOptions.CultureInvariant);

    /// <summary>Otzaria's <c>SemanticCatalogProfile.parse</c>.</summary>
    private static Profile ParseProfile(JsonElement json)
    {
        string id = Str(json, "id") is { } s && Slug.IsMatch(s) ? s : throw new FormatException("Invalid catalogue ID");
        string? label = Str(json, "label"), raw = Str(json, "identityJson");
        if (label is not { Length: > 0 and <= 120 } || raw is null || raw.Length > 16384) throw new FormatException("Invalid catalogue profile");
        using var idDoc = JsonDocument.Parse(raw);
        var identity = idDoc.RootElement;
        string family = Str(identity, "family_id") ?? throw new FormatException("Invalid model identity");
        if (BundledFamilies.Contains(family)) throw new FormatException("Catalogue profile must use a new model family");
        string? tokenizerChecksum = Str(identity, "tokenizer_checksum");
        string? int8 = identity.TryGetProperty("query_packages", out var pk) && pk.ValueKind == JsonValueKind.Array
            ? pk.EnumerateArray().Where(q => Str(q, "quantization") == "int8").Select(q => Str(q, "checksum")).FirstOrDefault() : null;
        if (!identity.TryGetProperty("chunking_identity", out var ci) || !ci.TryGetInt64(out long chunking)
            || !KnownRecipes.TryGetValue(chunking, out var recipe)
            || !NumberIs(identity, "normalization_version", recipe.Item1)
            || !NumberIs(identity, "embedding_text_version", recipe.Item2)
            || !IsInt(identity, "embedding_dim", out int dim) || dim is < 1 or > 4096
            || !NumberIs(identity, "max_tokens", 512)
            || !NumberIs(identity, "query_max_tokens", 128)
            || Str(identity, "pooling") != "in-graph" || int8 == null)
            throw new FormatException("Unsupported catalogue model contract");
        string prefix = Str(json, "vectorReleasePrefix") is { } pre && Regex.IsMatch(pre, "^vectors-[a-z0-9][a-z0-9-]*-$", RegexOptions.CultureInvariant)
            ? pre : throw new FormatException("Invalid vectors release prefix");
        string baseUrl = Str(json, "baseUrl") ?? "";
        if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out var uri) || uri.Scheme != "https" || uri.Host != "github.com" || uri.Port != 443
            || uri.Query.Length > 0 || uri.Fragment.Length > 0 || uri.UserInfo.Length > 0)
            throw new FormatException("Untrusted catalogue artifact origin");
        // Dart's Uri.pathSegments: split after the leading '/' (a trailing '/' makes an empty last segment), each decoded.
        string[] segments = uri.AbsolutePath[1..].Split('/').Select(Uri.UnescapeDataString).ToArray();
        if (segments.Length != 5 || string.Join('/', segments.Take(4)) != "Otzaria/otzaria-semantic-search/releases/download"
            || !Regex.IsMatch(segments[4], "^[A-Za-z0-9][A-Za-z0-9_.+-]{0,127}$", RegexOptions.CultureInvariant)
            || segments[4].Contains("..", StringComparison.Ordinal) || segments[4] == "latest")
            throw new FormatException("Untrusted catalogue artifact origin");

        (string Name, long Size, string Sha256) File(string name)
        {
            if (!json.TryGetProperty(name, out var f) || f.ValueKind != JsonValueKind.Object) throw new FormatException("Missing catalogue file");
            string? n = Str(f, "name"), h = Str(f, "sha256");
            if (n == null || !FileNameRe.IsMatch(n) || n.Contains("..", StringComparison.Ordinal)
                || !f.TryGetProperty("size", out var sz) || !sz.TryGetInt64(out long size) || size is < 1 or > 2000000000
                || h == null || !Sha.IsMatch(h))
                throw new FormatException("Invalid catalogue file");
            return (n, size, h);
        }
        var graph = File("graph");
        var tokenizer = File("tokenizer");
        var identityFile = File("identity");
        var license = File("license");
        (string, long, string)? notice = json.TryGetProperty("notice", out var nv) && nv.ValueKind != JsonValueKind.Null ? File("notice") : null;
        var package = new StringBuilder("otzaria-onnx-package-v1\n");
        foreach (var f in new[] { graph, tokenizer }.OrderBy(f => f.Name, StringComparer.Ordinal))
            package.Append(f.Name).Append('\t').Append(f.Size).Append('\t').Append(f.Sha256).Append('\n');
        byte[] rawBytes = Encoding.UTF8.GetBytes(raw);
        var names = new HashSet<string>(StringComparer.Ordinal) { graph.Name, tokenizer.Name, identityFile.Name, license.Name };
        if (notice != null) names.Add(notice.Value.Item1);
        if (!graph.Name.EndsWith(".onnx", StringComparison.Ordinal)
            || Hex(Encoding.UTF8.GetBytes(package.ToString())) != int8
            || tokenizer.Name != "tokenizer.json" || identityFile.Name != "model.json"
            || identityFile.Size != rawBytes.Length || identityFile.Sha256 != Hex(rawBytes)
            || tokenizer.Sha256 != tokenizerChecksum || names.Count != (notice == null ? 4 : 5))
            throw new FormatException("Catalogue files disagree with model identity");
        var files = new List<(string, long, string)> { graph, tokenizer, identityFile, license };
        if (notice != null) files.Add(notice.Value);
        return new Profile(id, label, raw, family, prefix, baseUrl.TrimEnd('/') + "/", graph, files.ToArray(), recipe.Item1, recipe.Item2);
    }

    private static string Hex(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));

    private static string? Str(JsonElement e, string name) =>
        e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;

    /// <summary>Otzaria's <c>json[name] != want</c> negated: Dart's num equality, so 4.0 equals 4.</summary>
    private static bool NumberIs(JsonElement e, string name, int want) =>
        e.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetDouble(out double d) && d == want;

    private static bool IsInt(JsonElement e, string name, out int value)
    {
        value = 0;
        return e.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetInt32(out value);
    }

    /// <summary>The catalog this app shipped with: Otzaria's revision 2 (dev 389c137), byte for byte.</summary>
    public const string Bundled = """
{
  "schemaVersion": 1,
  "revision": 2,
  "recommended": "daas-p256-e4l8-v2",
  "replaceLegacySelection": true,
  "profiles": [
    {
      "id": "daas-p256-e4l8-v2",
      "label": "דעת",
      "baseUrl": "https://github.com/Otzaria/otzaria-semantic-search/releases/download/model-daas-p256-e4l8-v2",
      "vectorReleasePrefix": "vectors-daas-p256-windows-",
      "identityJson": "{\n  \"family_id\": \"otzaria/Daas-P256-v1\",\n  \"tokenizer_checksum\": \"ad4573ad3076ecb58509d044a79578d05fa695f7ef32fcb287327e3586bff94b\",\n  \"embedding_dim\": 256,\n  \"pooling\": \"in-graph\",\n  \"max_tokens\": 512,\n  \"query_max_tokens\": 128,\n  \"embedding_text_version\": 3,\n  \"normalization_version\": 4,\n  \"chunking_identity\": 5649720201833056504,\n  \"query_packages\": [\n    {\n      \"checksum\": \"01fe459ce37d169522ac1d0eeee5f17b4e8c8fa199cf671607fa4730e58ba4a3\",\n      \"quantization\": \"int8\"\n    },\n    {\n      \"checksum\": \"42ef8fd6b4c75d5fae2831c7b685113809f660d33aba8be1326e0ed674864842\",\n      \"quantization\": \"fp32\"\n    }\n  ]\n}\n",
      "graph": {
        "name": "model.onnx",
        "size": 146849632,
        "sha256": "6eefb91b4a9f3f001a9e0ddeac021b03f6f12e26e559513711a8d8ff310797cf"
      },
      "tokenizer": {
        "name": "tokenizer.json",
        "size": 3511582,
        "sha256": "ad4573ad3076ecb58509d044a79578d05fa695f7ef32fcb287327e3586bff94b"
      },
      "identity": {
        "name": "model.json",
        "size": 618,
        "sha256": "75c718d582312bd8b2397be50557e4fc5d2676eff6a63b0b51f39f3ac2fe9cb6"
      },
      "license": {
        "name": "LICENSE",
        "size": 11558,
        "sha256": "1eb85fc97224598dad1852b5d6483bbcf0aa8608790dcc657a5a2a761ae9c8c6"
      },
      "notice": {
        "name": "NOTICE.md",
        "size": 1386,
        "sha256": "29cd003e76a3f270c0f2f42c91a5c812ba3458a61b54ae71a67f747ede5917fe"
      }
    }
  ]
}
""";
}
