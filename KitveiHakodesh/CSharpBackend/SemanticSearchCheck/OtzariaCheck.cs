using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// End to end on an Otzaria library (CI: semantic-search-check.yml, job otzaria): builds the full-text index,
/// installs Otzaria's model and the vectors of the library's version the way the app does, then searches.
/// </summary>
static class OtzariaCheck
{
    public static async Task<int> Run(string dbPath, string indexDir, string queriesFile, string? extraLibrary = null)
    {
        // An extra library makes the index a merged one (the path users with added libraries take).
        if (extraLibrary != null) Console.WriteLine($"extra library slot {KitveiHakodesh.Core.Settings.SeforimDbAdditionalLibraries.Add(extraLibrary, "extra").Slot}");
        int failures = 0;
        void Fail(string what) { failures++; Console.WriteLine("FAIL " + what); }
        var sw = System.Diagnostics.Stopwatch.StartNew();
        Console.WriteLine($"library version {OtzariaSemanticPack.LibraryVersion(dbPath)}, otzaria library: {SemanticSearchLibrary.IsOtzariaLibrary(dbPath)}");
        if (!SemanticSearchLibrary.IsOtzariaLibrary(dbPath)) { Fail("not seen as an Otzaria library"); return 1; }

        var fts = new SeforimDbFtsIndexCoordinator(dbPath, indexDir, false,
            (level, msg, ex) => Console.WriteLine($"  [fts {level}] {msg} {ex?.Message}"));
        fts.EnsureIndexing();
        double lastPct = -10;
        while (true)
        {
            var st = fts.Status();
            if (st.IsReady && !st.IsIndexing) break;
            if (st.Failed) { Fail("index build failed"); return 1; }
            if (st.Percentage - lastPct >= 10) { lastPct = st.Percentage; Console.WriteLine($"  index {st.Percentage:F0}% ({sw.Elapsed.TotalMinutes:F1} min)"); }
            await Task.Delay(2000);
        }
        Console.WriteLine($"index ready ({sw.Elapsed.TotalMinutes:F1} min)");

        using var http = new HttpClient();
        http.DefaultRequestHeaders.UserAgent.ParseAdd("KitveiHakodesh-check");
        var lib = new SemanticSearchLibrary(http, () => fts);
        await lib.CheckForUpdatesAsync(default, dbPath);
        var status = lib.Status(dbPath);
        Console.WriteLine($"available {status.AvailableTag}, {status.AvailableBytes >> 20} MB; unsupported {status.Unsupported ?? "-"}");
        if (status.AvailableTag == null) { Fail("no Otzaria vectors release found"); return 1; }

        sw.Restart();
        var done = new TaskCompletionSource<SemanticPackProgress>();
        string last = "";
        lib.ProgressChanged += p =>
        {
            if (p.Phase != last) Console.WriteLine($"  {p.Phase} ({sw.Elapsed.TotalMinutes:F1} min) {p.Error}");
            last = p.Phase;
            if (p.Phase is "installed" or "uptodate" or "failed" or "none" or "cancelled") done.TrySetResult(p);
        };
        lib.StartInstall(dbPath);
        var end = await done.Task;
        if (end.Phase is not ("installed" or "uptodate")) { Fail("install: " + end.Phase + " " + end.Error); return 1; }
        await Task.Delay(1000);
        status = lib.Status(dbPath);
        Console.WriteLine($"pack fits {status.Pack.Fits}, version {status.Pack.Pack}");
        if (!status.Pack.Fits) Fail("pack does not fit after install");

        int empty = 0;
        var times = new List<double>();
        foreach (string q in File.ReadAllLines(queriesFile).Take(20).SelectMany(q => new[] { q, q }))
        {
            var t = System.Diagnostics.Stopwatch.StartNew();
            var r = lib.Search(dbPath, new SemanticSearchRequest { Query = q, Count = 150 });
            t.Stop();
            if (!r.Ready) { Fail("search not ready: " + r.Error); break; }
            times.Add(t.Elapsed.TotalMilliseconds);
            if (r.Results.Count == 0) empty++;
            Console.WriteLine($"  query {times.Count}: {r.Results.Count} hits, embed {r.EmbedMs:F0} ms, search {r.SearchMs:F0} ms, total {t.Elapsed.TotalMilliseconds:F0} ms; {FtsLib.Index.FtsSeforimIndex.LastOtzariaSearchStats}");
        }
        if (empty > 0) Fail($"{empty} queries with no hits");
        if (times.Count > 1) Console.WriteLine($"median after the first: {times.Skip(1).OrderBy(x => x).ElementAt((times.Count - 1) / 2):F0} ms");
        fts.Shutdown();
        Console.WriteLine(failures == 0 ? "ALL OK" : $"{failures} FAILED");
        return failures == 0 ? 0 : 1;
    }
}
