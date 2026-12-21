using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.Core.SemanticSearch;

/// <summary>
/// End to end on an Otzaria library (CI: semantic-search-check.yml, job otzaria): builds the full-text index,
/// installs Otzaria's model and the vectors of the library's version the way the app does, then searches.
/// </summary>
static class OtzariaCheck
{
    public static async Task<int> Run(OtzariaSemanticModel? model, string dbPath, string indexDir, string queriesFile, string? extraLibrary = null)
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
        // The engine's Rust resolver (the parity check's other side) reads chunk keys from the full-text index; the app's
        // C# search has its own store and the app's build writes none.
        FtsLib.Index.FtsSeforimIndex.BuildOtzariaChunkKeys = Environment.GetEnvironmentVariable("RESOLVER_PARITY_STORE") is { Length: > 0 } && model != null;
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
        var lib = new SemanticSearchLibrary(http);
        // null: the app's own choice and download (standalone: where the app keeps its files); a model: tandem, as Otzaria leaves it.
        bool appChoice = model == null;
        model ??= OtzariaSemanticModel.Preferred;
        if (appChoice)
        {
            // As the app does it: the fresh install's choice, the model Otzaria's catalog names.
            await lib.CheckForUpdatesAsync(default, dbPath);
            var before = lib.Status(dbPath);
            Console.WriteLine($"available {before.AvailableTag}, {before.AvailableBytes >> 20} MB; unsupported {before.Unsupported ?? "-"}");
            if (before.AvailableTag.Length == 0) { Fail("no Otzaria vectors release found"); return 1; }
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
        }
        else
        {
            // As Otzaria leaves it: a set of another model is in the folder, and the app searches with it.
            var release = await OtzariaSemanticPack.FindAsync(http, OtzariaSemanticPack.LibraryVersion(dbPath), [model], default);
            if (release == null) { Fail($"no {model.Name} vectors release for this library"); return 1; }
            Console.WriteLine($"available {release.Tag}, {release.Segment.Size >> 20} MB in {release.Parts.Length} file(s)");
            sw.Restart();
            string last = "";
            await OtzariaSemanticPack.InstallAsync(http, dbPath, release, () => { }, p =>
            {
                if (p.Phase != last) Console.WriteLine($"  {p.Phase} ({sw.Elapsed.TotalMinutes:F1} min)");
                last = p.Phase;
            }, default);
        }
        await Task.Delay(1000);
        var status = lib.Status(dbPath);
        Console.WriteLine($"pack fits {status.Pack.Fits}, version {status.Pack.Pack}, model {status.Pack.ModelId}");
        if (status.Pack.ModelId != model.FamilyId) Fail("the installed set is taken for another model");
        if (!status.Pack.Fits) Fail("pack does not fit after install");

        int empty = 0;
        var times = new List<double>();
        foreach (string q in File.ReadAllLines(queriesFile).Take(20).SelectMany(q => new[] { q, q }))
        {
            if (times.Count == 0)
            {
                // The first search starts the chunk-key build (the app's own store, in the background): wait for it as the page does.
                var keys = System.Diagnostics.Stopwatch.StartNew();
                while (lib.Search(dbPath, new SemanticSearchRequest { Query = q, Count = 150 }) is { Ready: false, Error: SemanticSearcher.IndexBuilding }
                       && keys.Elapsed < TimeSpan.FromMinutes(30))
                    await Task.Delay(2000);
                Console.WriteLine($"chunk keys ready ({keys.Elapsed.TotalMinutes:F1} min)");
            }
            var t = System.Diagnostics.Stopwatch.StartNew();
            var r = lib.Search(dbPath, new SemanticSearchRequest { Query = q, Count = 150 });
            t.Stop();
            if (!r.Ready) { Fail("search not ready: " + r.Error); break; }
            times.Add(t.Elapsed.TotalMilliseconds);
            if (r.Results.Count == 0) empty++;
            Console.WriteLine($"  query {times.Count}: {r.Results.Count} hits, embed {r.EmbedMs:F0} ms, search {r.SearchMs:F0} ms, total {t.Elapsed.TotalMilliseconds:F0} ms; {r.Diagnostics}");
        }
        if (empty > 0) Fail($"{empty} queries with no hits");
        // Every query is asked twice: a new one must be fast too, not only its repeat.
        foreach (var (name, first) in new[] { ("new queries", 0), ("repeated queries", 1) })
        {
            var own = times.Where((_, i) => i % 2 == first).OrderBy(x => x).ToList();
            if (own.Count > 0) Console.WriteLine($"{name}: median {own[own.Count / 2]:F0} ms, slowest {own[^1]:F0} ms");
        }
        SelfCheck(lib, dbPath, Fail);
        // C# port part 3(c): the resolver and search against the Rust path, on this library and set (a merged
        // index too: the C# store holds the main library only, the set's books)
        if (Environment.GetEnvironmentVariable("RESOLVER_PARITY_STORE") is { Length: > 0 } store && !appChoice)
            failures += ResolverParityCheck.Run(fts, dbPath, model, queriesFile, store);
        fts.Shutdown();
        Console.WriteLine(failures == 0 ? "ALL OK" : $"{failures} FAILED");
        return failures == 0 ? 0 : 1;
    }

    public static OtzariaSemanticModel Model(string name) => name.ToLowerInvariant() switch
    {
        "meivin" => OtzariaSemanticModel.Meivin,
        "daas" => OtzariaSemanticModel.Daas,
        _ => throw new ArgumentException("model: meivin or daas", nameof(name)),
    };

    /// <summary>Lines of the library as queries: a line must find itself, so model, vectors and line ids belong together.</summary>
    static void SelfCheck(SemanticSearchLibrary lib, string dbPath, Action<string> fail)
    {
        long max;
        using (var db = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={dbPath};Mode=ReadOnly"))
        {
            db.Open();
            using var command = db.CreateCommand();
            command.CommandText = "SELECT MAX(id) FROM line";
            max = Convert.ToInt64(command.ExecuteScalar());
        }
        var random = new Random(7);
        int asked = 0, first = 0, top10 = 0;
        for (int tries = 0; asked < 40 && tries < 4000; tries++)
        {
            long id = random.NextInt64(1, max);
            string plain;
            using (var corpus = new SeforimDbFtsCorpus(dbPath, includeNotes: false))
                plain = corpus.FetchSnippetTexts([id], Array.Empty<long>()).FirstOrDefault()?.Text ?? "";
            if (plain.Length is < 60 or > 250) continue;
            asked++;
            var r = lib.Search(dbPath, new SemanticSearchRequest { Query = plain, Count = 50 });
            // The same words may stand in several books: a hit with the same text counts.
            var texts = r.SnippetTexts.ToDictionary(t => t.LineId, t => t.Text);
            int rank = r.Results.FindIndex(h => h.LineId == id || (texts.TryGetValue(h.LineId, out var t) && t == plain));
            if (rank == 0) first++;
            if (rank is >= 0 and < 10) top10++;
        }
        Console.WriteLine($"own line: first {first}/{asked}, top 10 {top10}/{asked}");
        if (asked < 40 || top10 < asked * 8 / 10) fail("lines do not find themselves");
    }

    /// <summary>Token ids and query vectors against Otzaria's own encoder (ref.json: [{query, ids, vector}]).</summary>
    public static int Embed(string modelDir, string reference)
    {
        using var embedder = SemanticQueryModel.Open(modelDir, OtzariaSemanticModel.Daas.GraphFileName);
        using var doc = System.Text.Json.JsonDocument.Parse(File.ReadAllBytes(reference));
        int failures = 0, n = 0;
        double worst = 1;
        foreach (var e in doc.RootElement.EnumerateArray())
        {
            n++;
            string query = e.GetProperty("query").GetString()!;
            var ids = e.GetProperty("ids").EnumerateArray().Select(x => x.GetInt64()).ToArray();
            if (!embedder.QueryTokens(query).SequenceEqual(ids)) { failures++; Console.WriteLine("FAIL token ids: " + query); continue; }
            var want = e.GetProperty("vector").EnumerateArray().Select(x => x.GetSingle()).ToArray();
            double cos = embedder.Embed(query).Zip(want, (a, b) => (double)a * b).Sum();
            worst = Math.Min(worst, cos);
            if (cos < 0.999) { failures++; Console.WriteLine($"FAIL cosine {cos:F5}: {query}"); }
        }
        Console.WriteLine($"{n} queries, worst cosine {worst:F6}, {failures} failed");
        return failures == 0 && n > 0 ? 0 : 1;
    }
}
