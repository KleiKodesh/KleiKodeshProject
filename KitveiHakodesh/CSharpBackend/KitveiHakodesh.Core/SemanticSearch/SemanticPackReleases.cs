using System.Net.Http;
using System.Text.Json;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.SeforimLibraryDownload;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>One downloadable Pardes semantic pack (a GitHub release of efrul/Pardes).</summary>
/// <param name="Bundle">The whole pack: one file, or its parts in order.</param>
/// <param name="Updates">Small updates, by the pack each is for.</param>
public sealed record SemanticPackRelease(string Tag, int Pack, string Library, IReadOnlyList<SeforimLibraryReleaseAsset> Bundle,
    IReadOnlyDictionary<int, SeforimLibraryReleaseAsset> Updates)
{
    public long BundleBytes => Bundle.Sum(a => a.Size);
    /// <summary>The user's folder that holds the bundle's files; null = they are downloaded.</summary>
    public string? Folder { get; init; }
}

/// <summary>
/// Pardes's pack list (<c>https://efrul.github.io/Pardes/semantic.json</c>, a copy of the repo's release list).
/// The tags are Pardes's (its SemanticPack.kt, TAG): <c>semantic-&lt;pack&gt;-&lt;library&gt;</c>, and
/// <c>semantic-f&lt;format&gt;-&lt;pack&gt;-&lt;library&gt;</c> for a model format past 1. A format this app does not read
/// (<see cref="SemanticQueryModel.NewestFormat"/>) is passed over, as is a release without the bundle.
/// </summary>
public static partial class SemanticPackReleases
{
    public const string FeedUrl = "https://efrul.github.io/Pardes/semantic.json";
    public const string BundleName = "pardes-semantic.tar.zst";

    [GeneratedRegex(@"^semantic-(?:f(\d+)-)?(\d+)-(.+)$", RegexOptions.CultureInvariant)]
    private static partial Regex Tag();

    [GeneratedRegex(@"^pardes-semantic\.tar\.zst\.part(\d+)$", RegexOptions.CultureInvariant)]
    private static partial Regex PartName();

    [GeneratedRegex(@"^pardes-semantic\.update-from-(\d+)\.tar\.zst$", RegexOptions.CultureInvariant)]
    private static partial Regex UpdateName();

    public static async Task<List<SemanticPackRelease>> ListAsync(HttpClient http, CancellationToken ct)
    {
        using var response = await http.GetAsync(FeedUrl, ct).ConfigureAwait(false);
        response.EnsureSuccessStatusCode();
        byte[] body = await response.Content.ReadAsByteArrayAsync(ct).ConfigureAwait(false);
        try { return Parse(body); }
        catch (Exception e) when (e is JsonException or InvalidOperationException or KeyNotFoundException or FormatException)
        {
            // Not the list: a filter's or a public network's page in its place.
            throw new HttpRequestException("No pack list at " + FeedUrl + ": " + e.Message, e);
        }
    }

    public static List<SemanticPackRelease> Parse(byte[] json)
    {
        var list = new List<SemanticPackRelease>();
        using var doc = JsonDocument.Parse(json);
        if (!doc.RootElement.TryGetProperty("releases", out var releases)) return list;
        foreach (var r in releases.EnumerateArray())
        {
            if (r.TryGetProperty("prerelease", out var pre) && pre.ValueKind == JsonValueKind.True) continue;
            var m = Tag().Match(r.GetProperty("tag_name").GetString() ?? "");
            int format = 1;
            if (!m.Success || !Number(m.Groups[2], out int pack) || (m.Groups[1].Success && !Number(m.Groups[1], out format))
                || format > SemanticQueryModel.NewestFormat) continue;
            SeforimLibraryReleaseAsset? whole = null;
            var parts = new SortedDictionary<int, SeforimLibraryReleaseAsset>();
            var updates = new Dictionary<int, SeforimLibraryReleaseAsset>();
            foreach (var a in r.GetProperty("assets").EnumerateArray())
            {
                string name = a.GetProperty("name").GetString() ?? "";
                string? digest = a.TryGetProperty("digest", out var d) ? d.GetString() : null;
                string? sha = digest != null && digest.StartsWith("sha256:", StringComparison.Ordinal) ? digest[7..] : null;
                var asset = new SeforimLibraryReleaseAsset(name, a.GetProperty("size").GetInt64(),
                    a.GetProperty("browser_download_url").GetString() ?? "", sha);
                if (string.Equals(name, BundleName, StringComparison.Ordinal)) whole = asset;
                else if (PartName().Match(name) is { Success: true } n && Number(n.Groups[1], out int number)) parts[number] = asset;
                else if (UpdateName().Match(name) is { Success: true } u && Number(u.Groups[1], out int from))
                    updates[from] = asset;
            }
            // (parts with one missing are no pack: the numbers follow each other from 1)
            if (whole != null || (parts.Count > 0 && parts.Keys.First() == 1 && parts.Keys.Last() == parts.Count))
                list.Add(new SemanticPackRelease(m.Value, pack, m.Groups[3].Value, whole != null ? [whole] : [.. parts.Values], updates));
        }
        list.Sort((a, b) => b.Pack.CompareTo(a.Pack));
        return list;

        static bool Number(Group g, out int n) => int.TryParse(g.ValueSpan, System.Globalization.NumberStyles.None,
            System.Globalization.CultureInfo.InvariantCulture, out n);
    }

    /// <summary>
    /// The pack in a folder the user filled from a release of Pardes: its bundle (whole or in parts) and, beside it, the
    /// bundle's manifest, which names the files, their sha256 and the pack (Pardes's package_pack.py). Null when the folder
    /// has no manifest or lacks a file of it; throws <see cref="InvalidDataException"/> for a manifest that does not read,
    /// <see cref="NotSupportedException"/> for a model format this app does not read.
    /// </summary>
    public static SemanticPackRelease? FromFolder(string dir)
    {
        string manifest = Path.Combine(dir, BundleName + ".manifest.json");
        if (!File.Exists(manifest)) return null;
        try
        {
            using var doc = JsonDocument.Parse(File.ReadAllBytes(manifest));
            var m = doc.RootElement;
            int format = m.TryGetProperty("modelFormat", out var f) ? f.GetInt32() : 1;
            if (m.GetProperty("formatVersion").GetInt32() != 1 || format > SemanticQueryModel.NewestFormat)
                throw new NotSupportedException("The pack is of a newer format");
            var files = new List<SeforimLibraryReleaseAsset>();
            foreach (var part in m.GetProperty("parts").EnumerateArray())
            {
                string name = part.GetProperty("file").GetString() ?? "";
                if (name != BundleName && !PartName().IsMatch(name)) throw new InvalidDataException("Not a file of a pack: " + name);
                if (!File.Exists(Path.Combine(dir, name))) return null;
                files.Add(new SeforimLibraryReleaseAsset(name, part.GetProperty("size").GetInt64(), "", part.GetProperty("sha256").GetString()));
            }
            if (files.Count == 0) return null;
            return new SemanticPackRelease(FolderTag, m.GetProperty("pack").GetInt32(), m.GetProperty("library").GetString() ?? "", files,
                new Dictionary<int, SeforimLibraryReleaseAsset>()) { Folder = dir };
        }
        catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException or FormatException)
        {
            throw new InvalidDataException("The pack's manifest does not read: " + e.Message, e);
        }
    }

    /// <summary>The tag of a pack from a folder.</summary>
    public const string FolderTag = "folder";

    /// <summary>
    /// The newest pack for a library of the release <paramref name="dbRelease"/>, as Pardes picks it: the highest pack
    /// number; of its builds the one made on that release, else the one on the newest library. Null when there is none,
    /// or the library has no release.
    /// </summary>
    public static SemanticPackRelease? NewestFor(IEnumerable<SemanticPackRelease> releases, string dbRelease)
    {
        if (dbRelease.Length == 0) return null;
        return releases
            .OrderByDescending(r => r.Pack)
            .ThenByDescending(r => SemanticPackLocation.SameLibrary(r.Library, dbRelease))
            .ThenByDescending(r => SemanticPackLocation.LibraryKey(r.Library), StringComparer.Ordinal)
            .FirstOrDefault();
    }

    /// <summary>True when <paramref name="release"/> is better for the library than the pack it has: a newer pack, or
    /// the same one built on the library's very release.</summary>
    public static bool IsNewer(SemanticPackRelease release, SemanticPackStatus installed, string dbRelease) =>
        !installed.Fits || installed.Pack < release.Pack
        || (installed.Pack == release.Pack && !installed.SameRelease && SemanticPackLocation.SameLibrary(release.Library, dbRelease));
}
