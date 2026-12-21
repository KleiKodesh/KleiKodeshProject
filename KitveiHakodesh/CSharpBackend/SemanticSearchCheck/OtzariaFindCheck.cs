using KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// The release lookup (CI: semantic-search-check.yml, job find): for each library version, the feed path must name
/// the same tag, files, size and segment sha256 as the GitHub API path, and the full lookup must answer.
/// </summary>
static class OtzariaFindCheck
{
    public static async Task<int> Run(IEnumerable<int> versions, string? token, OtzariaSemanticModel model)
    {
        int failures = 0, compared = 0;
        using var feedHttp = new HttpClient();
        feedHttp.DefaultRequestHeaders.UserAgent.ParseAdd("KitveiHakodesh/1.0");
        // The API leg is only the reference: logged in, so the shared runner address's anonymous limit cannot fail it.
        using var apiHttp = new HttpClient(new ApiToken(token));
        apiHttp.DefaultRequestHeaders.UserAgent.ParseAdd("KitveiHakodesh/1.0");
        // One read of the feed (its ten newest releases), used by the lookup and by this check alike: a version the feed
        // names must be found by the feed path; when Otzaria publishes many releases at once, a model's versions can
        // all drop out of it (then only the API finds them, as the app's FindAsync does).
        var feedTags = await OtzariaSemanticPack.FeedLibraryTagsAsync(feedHttp, default);
        if (feedTags.Count == 0) { Console.WriteLine("FAIL the release feed names no library tag (feed format changed?)"); return 1; }
        int inFeed = 0;
        foreach (int v in versions)
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            var feed = await OtzariaSemanticPack.FindFromFeedAsync(feedHttp, feedTags, v, model, default);
            long feedMs = sw.ElapsedMilliseconds;
            sw.Restart();
            var api = await OtzariaSemanticPack.FindFromApiAsync(apiHttp, v, model, default);
            long apiMs = sw.ElapsedMilliseconds;
            Console.WriteLine($"v{v} feed ({feedMs} ms): {Describe(feed)}");
            Console.WriteLine($"v{v} api  ({apiMs} ms): {Describe(api)}");
            if (api == null) { failures++; Console.WriteLine($"FAIL v{v}: the API reference found nothing"); continue; }
            // The feed lists the ten newest releases only; an older one comes from the API.
            bool listed = feedTags.ContainsKey(v);
            if (listed) inFeed++;
            if (feed == null && listed) { failures++; Console.WriteLine($"FAIL v{v}: the feed names {string.Join(", ", feedTags[v])}, the feed path found nothing"); continue; }
            if (feed == null) { Console.WriteLine($"v{v}: not in the feed now, found by the API"); continue; }
            compared++;
            if (feed.Tag != api.Tag || feed.ManifestUrl != api.ManifestUrl || feed.Segment.Name != api.Segment.Name
                || feed.Segment.Size != api.Segment.Size || feed.Segment.DownloadUrl != api.Segment.DownloadUrl
                || feed.Segment.Sha256 != null || !feed.Parts.Select(p => (p.Name, p.Size)).SequenceEqual(api.Parts.Select(p => (p.Name, p.Size))))
            { failures++; Console.WriteLine($"FAIL v{v}: feed and API differ"); }
            if (api.ManifestSha256 != null && !string.Equals(feed.ManifestSha256, api.ManifestSha256, StringComparison.OrdinalIgnoreCase))
            { failures++; Console.WriteLine($"FAIL v{v}: manifest sha256 differs from the published one"); }
            sw.Restart();
            var full = await OtzariaSemanticPack.FindAsync(feedHttp, v, [model], default);
            Console.WriteLine($"v{v} FindAsync ({sw.ElapsedMilliseconds} ms): {Describe(full)}");
            if (full?.Tag != feed.Tag) { failures++; Console.WriteLine($"FAIL v{v}: FindAsync did not take the feed answer"); }
        }
        if (compared == 0 && inFeed == 0) Console.WriteLine($"{model.Name}: none of these versions is in the feed now (feed path not compared)");
        if (compared == 0 && inFeed > 0) { failures++; Console.WriteLine($"FAIL {model.Name}: no version found by the feed path"); }
        // A version Otzaria never published: nothing, and no exception.
        var none = await OtzariaSemanticPack.FindFromFeedAsync(feedHttp, 99999, model, default);
        if (none != null) { failures++; Console.WriteLine("FAIL v99999: the feed path found a release"); }
        Console.WriteLine(failures == 0 ? "find check passed" : $"find check: {failures} failure(s)");
        return failures == 0 ? 0 : 1;
    }

    /// <summary>
    /// The app's update path into a work folder (CI: job find): the base of <paramref name="from"/> (any lookup path),
    /// then <paramref name="version"/> found by the FEED path only, brought up through Otzaria's delta chain when
    /// <paramref name="expectChain"/> (else the base), compacted; then the set must be that version, of Meivin, ours.
    /// </summary>
    public static async Task<int> Install(int version, string work, int from, bool expectChain, string? token)
    {
        using var http = new HttpClient();
        http.DefaultRequestHeaders.UserAgent.ParseAdd("KitveiHakodesh/1.0");
        using var apiHttp = new HttpClient(new ApiToken(token));
        apiHttp.DefaultRequestHeaders.UserAgent.ParseAdd("KitveiHakodesh/1.0");
        string db = Path.Combine(work, "books", "seforim.db");
        Directory.CreateDirectory(Path.GetDirectoryName(db)!);
        var sw = System.Diagnostics.Stopwatch.StartNew();
        string last = "";
        void Log(KitveiHakodesh.Core.SemanticSearch.SemanticPackProgress p)
        {
            if (p.Phase != last) Console.WriteLine($"  {p.Phase} ({sw.Elapsed.TotalMinutes:F1} min)");
            last = p.Phase;
        }
        var feedTags = await OtzariaSemanticPack.FeedLibraryTagsAsync(http, default);
        if (feedTags.Count == 0) { Console.WriteLine("FAIL the release feed names no library tag (feed format changed?)"); return 1; }
        if (!feedTags.ContainsKey(version) && version < feedTags.Keys.Max())
        { Console.WriteLine($"v{version} is not in the release feed now (Otzaria published newer releases): feed install not checked"); return 0; }
        var older = await OtzariaSemanticPack.FindAsync(apiHttp, from, [OtzariaSemanticModel.Meivin], default);
        if (older == null) { Console.WriteLine($"FAIL v{from}: no base found"); return 1; }
        Console.WriteLine($"base v{from}: {Describe(older)}");
        await OtzariaSemanticPack.InstallAsync(apiHttp, db, older, () => { }, Log, default);
        if (OtzariaSemanticPack.InstalledVectors(db).Version != from || !OtzariaSemanticPack.IsOurs(db))
        { Console.WriteLine($"FAIL base v{from} not installed as ours"); return 1; }

        var release = await OtzariaSemanticPack.FindFromFeedAsync(http, feedTags, version, OtzariaSemanticModel.Meivin, default);
        if (release == null) { Console.WriteLine($"FAIL v{version}: the feed path found nothing"); return 1; }
        release = await OtzariaSemanticPack.WithDeltaChainAsync(http, db, release, default);
        Console.WriteLine($"v{version}: {Describe(release)}; chain {release.Chain.Length} step(s), {release.DownloadBytes >> 20} MB"
            + string.Concat(release.Chain.Select(d => $"\n  delta v{d.FromLibraryVersion}->v{d.LibraryVersion} {d.Segment.Name} {d.Segment.Size >> 20} MB")));
        if (expectChain != release.Chain.Length > 0) { Console.WriteLine($"FAIL chain expected {expectChain}"); return 1; }
        sw.Restart();
        await OtzariaSemanticPack.InstallAsync(http, db, release, () => { }, Log, default);
        var (installed, model) = OtzariaSemanticPack.InstalledVectors(db);
        Console.WriteLine($"installed v{installed}, of model {model?.Name}, ours {OtzariaSemanticPack.IsOurs(db)}, dir info "
            + DirInfo(OtzariaSemanticPack.VectorsDir(db)));
        bool ok = installed == version && model == OtzariaSemanticModel.Meivin && OtzariaSemanticPack.ModelInstalled(db, model)
            && OtzariaSemanticPack.IsOurs(db);
        // Otzaria installs a set of its own over ours: from then on it is Otzaria's.
        File.WriteAllText(Path.Combine(OtzariaSemanticPack.VectorsDir(db), "CURRENT"), File.ReadAllText(Path.Combine(OtzariaSemanticPack.VectorsDir(db), "CURRENT")) + " ");
        if (OtzariaSemanticPack.IsOurs(db)) { ok = false; Console.WriteLine("FAIL a set put in place by Otzaria is still taken as ours"); }
        Console.WriteLine(ok ? "feed install passed" : "FAIL feed install");
        return ok ? 0 : 1;
    }

    /// <summary>Otzaria's catalog: the bundled one and the one on GitHub parse with Otzaria's checks, and its recommended
    /// model is one this app can run.</summary>
    public static async Task<int> Catalog()
    {
        using var http = new HttpClient();
        http.DefaultRequestHeaders.UserAgent.ParseAdd("KitveiHakodesh/1.0");
        var bundled = OtzariaSemanticCatalog.Parse(OtzariaSemanticCatalog.Bundled);
        string live = await http.GetStringAsync(OtzariaSemanticCatalog.CatalogUrl);
        var current = OtzariaSemanticCatalog.Parse(live);
        Console.WriteLine($"catalog: bundled revision {bundled.Revision}, GitHub revision {current.Revision}, recommended {current.Recommended}, "
            + $"profiles {string.Join(", ", current.Profiles.Keys)}");
        int failures = 0;
        if (current.Revision < bundled.Revision) { failures++; Console.WriteLine("FAIL GitHub's catalog is older than the bundled one"); }
        if (current.Preferred is { } p && !OtzariaSemanticModel.FromCatalog(p).Runnable)
        { failures++; Console.WriteLine($"FAIL Otzaria recommends {p.Id}, whose text recipe this app cannot run"); }
        try { OtzariaSemanticCatalog.Parse(live.Replace("\"revision\": " + current.Revision, "\"revision\": 0", StringComparison.Ordinal)); failures++; Console.WriteLine("FAIL revision 0 accepted"); }
        catch (FormatException) { }
        try { OtzariaSemanticCatalog.Parse(live.Replace("Otzaria/otzaria-semantic-search", "Someone/else", StringComparison.Ordinal)); if (current.Profiles.Count > 0) { failures++; Console.WriteLine("FAIL another origin accepted"); } }
        catch (FormatException) { }
        Console.WriteLine(failures == 0 ? "catalog check passed" : $"catalog check: {failures} failure(s)");
        return failures == 0 ? 0 : 1;
    }

    static string Describe(OtzariaSemanticPack.Release? r) => r == null ? "none"
        : $"{r.Tag} | {r.Segment.Name} {r.Segment.Size} B in {r.Parts.Length} file(s) sha {r.Segment.Sha256} | manifest sha {r.ManifestSha256 ?? "-"}";

    /// <summary>The token goes to the GitHub API only: github.com's file pages refuse it (401).</summary>
    sealed class ApiToken(string? token) : DelegatingHandler(new HttpClientHandler())
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            if (!string.IsNullOrEmpty(token) && request.RequestUri?.Host == "api.github.com")
                request.Headers.Authorization = new("Bearer", token);
            return base.SendAsync(request, ct);
        }
    }

    static string DirInfo(string dir)
    {
        var d = KitveiHakodesh.Semantic.Otzaria.VectorVerify.DirInfo(dir);
        return $"present {d.Present}, model {d.ModelFamilyId}, library v{d.LibraryVersion} {d.LibraryReleaseTag}, generation {d.Generation}, "
            + $"{d.Segments.Count} segments, live {d.SlotsLive}, dead {d.SlotsDead}, needs compaction {d.NeedsCompaction}";
    }
}
