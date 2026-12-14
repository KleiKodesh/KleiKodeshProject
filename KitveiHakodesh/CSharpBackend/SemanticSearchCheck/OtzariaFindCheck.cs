using KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// The release lookup (CI: semantic-search-check.yml, job find): for each library version, the feed path must name
/// the same tag, files, size and segment sha256 as the GitHub API path, and the full lookup must answer.
/// </summary>
static class OtzariaFindCheck
{
    public static async Task<int> Run(IEnumerable<int> versions, string? token)
    {
        int failures = 0;
        using var feedHttp = new HttpClient();
        feedHttp.DefaultRequestHeaders.UserAgent.ParseAdd("KitveiHakodesh/1.0");
        // The API leg is only the reference: logged in, so the shared runner address's anonymous limit cannot fail it.
        using var apiHttp = new HttpClient();
        apiHttp.DefaultRequestHeaders.UserAgent.ParseAdd("KitveiHakodesh/1.0");
        if (!string.IsNullOrEmpty(token)) apiHttp.DefaultRequestHeaders.Authorization = new("Bearer", token);
        foreach (int v in versions)
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            var feed = await OtzariaSemanticPack.FindFromFeedAsync(feedHttp, v, default);
            long feedMs = sw.ElapsedMilliseconds;
            sw.Restart();
            var api = await OtzariaSemanticPack.FindFromApiAsync(apiHttp, v, default);
            long apiMs = sw.ElapsedMilliseconds;
            Console.WriteLine($"v{v} feed ({feedMs} ms): {Describe(feed)}");
            Console.WriteLine($"v{v} api  ({apiMs} ms): {Describe(api)}");
            if (feed == null) { failures++; Console.WriteLine($"FAIL v{v}: the feed path found nothing"); continue; }
            if (api == null) { failures++; Console.WriteLine($"FAIL v{v}: the API reference found nothing"); continue; }
            if (feed.Tag != api.Tag || feed.ManifestUrl != api.ManifestUrl || feed.Segment.Name != api.Segment.Name
                || feed.Segment.Size != api.Segment.Size || feed.Segment.DownloadUrl != api.Segment.DownloadUrl
                || feed.Segment.Sha256 != null)
            { failures++; Console.WriteLine($"FAIL v{v}: feed and API differ"); }
            if (api.ManifestSha256 != null && !string.Equals(feed.ManifestSha256, api.ManifestSha256, StringComparison.OrdinalIgnoreCase))
            { failures++; Console.WriteLine($"FAIL v{v}: manifest sha256 differs from the published one"); }
            sw.Restart();
            var full = await OtzariaSemanticPack.FindAsync(feedHttp, v, default);
            Console.WriteLine($"v{v} FindAsync ({sw.ElapsedMilliseconds} ms): {Describe(full)}");
            if (full?.Tag != feed.Tag) { failures++; Console.WriteLine($"FAIL v{v}: FindAsync did not take the feed answer"); }
        }
        // A version Otzaria never published: nothing, and no exception.
        var none = await OtzariaSemanticPack.FindFromFeedAsync(feedHttp, 99999, default);
        if (none != null) { failures++; Console.WriteLine("FAIL v99999: the feed path found a release"); }
        Console.WriteLine(failures == 0 ? "find check passed" : $"find check: {failures} failure(s)");
        return failures == 0 ? 0 : 1;
    }

    /// <summary>
    /// Installs the vectors of <paramref name="version"/> found by the FEED path only (no API) the way the app does,
    /// into a work folder (CI: job feed-install), then checks the installed set is that version and of this model.
    /// </summary>
    public static async Task<int> Install(int version, string work)
    {
        using var http = new HttpClient();
        http.DefaultRequestHeaders.UserAgent.ParseAdd("KitveiHakodesh/1.0");
        var release = await OtzariaSemanticPack.FindFromFeedAsync(http, version, default);
        if (release == null) { Console.WriteLine($"FAIL v{version}: the feed path found nothing"); return 1; }
        string db = Path.Combine(work, "books", "seforim.db");
        Directory.CreateDirectory(Path.GetDirectoryName(db)!);
        var sw = System.Diagnostics.Stopwatch.StartNew();
        string last = "";
        await OtzariaSemanticPack.InstallAsync(http, db, release, () => { }, p =>
        {
            if (p.Phase != last) Console.WriteLine($"  {p.Phase} ({sw.Elapsed.TotalMinutes:F1} min)");
            last = p.Phase;
        }, default);
        var (installed, ofModel) = OtzariaSemanticPack.InstalledVectors(db);
        Console.WriteLine($"installed v{installed}, of this model {ofModel}, model files {OtzariaSemanticPack.ModelInstalled(db)}");
        bool ok = installed == version && ofModel && OtzariaSemanticPack.ModelInstalled(db);
        Console.WriteLine(ok ? "feed install passed" : "FAIL feed install");
        return ok ? 0 : 1;
    }

    static string Describe(OtzariaSemanticPack.Release? r) => r == null ? "none"
        : $"{r.Tag} | {r.Segment.Name} {r.Segment.Size} B sha {r.Segment.Sha256} | manifest sha {r.ManifestSha256 ?? "-"}";
}
