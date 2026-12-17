using System.Net.Http;
using System.Text.Json;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.SeforimLibraryDownload;

namespace KitveiHakodesh.Core.SemanticSearch;

/// <summary>One downloadable Pardes semantic pack (a GitHub release of efrul/Pardes).</summary>
public sealed record SemanticPackRelease(string Tag, int Pack, string Library, SeforimLibraryReleaseAsset Bundle,
    IReadOnlyDictionary<int, SeforimLibraryReleaseAsset> Updates);

/// <summary>
/// Pardes's pack list (<c>https://efrul.github.io/Pardes/semantic.json</c>, a copy of the repo's release list).
/// Only format-1 tags (<c>semantic-&lt;pack&gt;-&lt;library&gt;</c>) are read: a later model format has its own tag form.
/// </summary>
public static partial class SemanticPackReleases
{
    public const string FeedUrl = "https://efrul.github.io/Pardes/semantic.json";
    public const string BundleName = "pardes-semantic.tar.zst";

    [GeneratedRegex(@"^semantic-(\d+)-(.+)$", RegexOptions.CultureInvariant)]
    private static partial Regex Format1Tag();

    [GeneratedRegex(@"^pardes-semantic\.update-from-(\d+)\.tar\.zst$", RegexOptions.CultureInvariant)]
    private static partial Regex UpdateName();

    public static async Task<List<SemanticPackRelease>> ListAsync(HttpClient http, CancellationToken ct)
    {
        using var response = await http.GetAsync(FeedUrl, ct).ConfigureAwait(false);
        response.EnsureSuccessStatusCode();
        byte[] body = await response.Content.ReadAsByteArrayAsync(ct).ConfigureAwait(false);
        return Parse(body);
    }

    public static List<SemanticPackRelease> Parse(byte[] json)
    {
        var list = new List<SemanticPackRelease>();
        using var doc = JsonDocument.Parse(json);
        if (!doc.RootElement.TryGetProperty("releases", out var releases)) return list;
        foreach (var r in releases.EnumerateArray())
        {
            if (r.TryGetProperty("prerelease", out var pre) && pre.ValueKind == JsonValueKind.True) continue;
            var m = Format1Tag().Match(r.GetProperty("tag_name").GetString() ?? "");
            if (!m.Success || !int.TryParse(m.Groups[1].ValueSpan, System.Globalization.NumberStyles.None,
                    System.Globalization.CultureInfo.InvariantCulture, out int pack)) continue;
            SeforimLibraryReleaseAsset? bundle = null;
            var updates = new Dictionary<int, SeforimLibraryReleaseAsset>();
            foreach (var a in r.GetProperty("assets").EnumerateArray())
            {
                string name = a.GetProperty("name").GetString() ?? "";
                string? digest = a.TryGetProperty("digest", out var d) ? d.GetString() : null;
                string? sha = digest != null && digest.StartsWith("sha256:", StringComparison.Ordinal) ? digest[7..] : null;
                var asset = new SeforimLibraryReleaseAsset(name, a.GetProperty("size").GetInt64(),
                    a.GetProperty("browser_download_url").GetString() ?? "", sha);
                if (string.Equals(name, BundleName, StringComparison.Ordinal)) bundle = asset;
                else if (UpdateName().Match(name) is { Success: true } u
                         && int.TryParse(u.Groups[1].ValueSpan, System.Globalization.NumberStyles.None,
                             System.Globalization.CultureInfo.InvariantCulture, out int from))
                    updates[from] = asset;
            }
            if (bundle != null) list.Add(new SemanticPackRelease(m.Value, pack, m.Groups[2].Value, bundle, updates));
        }
        list.Sort((a, b) => b.Pack.CompareTo(a.Pack));
        return list;
    }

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
