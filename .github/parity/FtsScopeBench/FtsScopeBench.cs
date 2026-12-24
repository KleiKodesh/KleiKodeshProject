// Builds the real full-text index (the app's own build path) and prints its files' sizes. Scoped
// build (-p:Scoped=true): then times common-word searches over the whole library, inside one
// category and inside one book - the filter run by FTS5 (SeforimDbFtsSelectionScope).
// Args: <seforim.db> <index dir> <label>
using System.Diagnostics;
using System.Text;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using Microsoft.Data.Sqlite;

static class FtsScopeBench
{
    static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        string db = args[0], dir = args[1], label = args[2];
        if (Directory.Exists(dir)) Directory.Delete(dir, true);
        var sw = Stopwatch.StartNew();
        using var engine = new SeforimDbFtsEngine(dir, db, SeforimDbFtsBookOrder.Catalog);
        var indexer = new SeforimDbFtsIndexer(dir, db, SeforimDbFtsBookOrder.Catalog);
        indexer.Prepare();
        long last = 0, linesDone = 0, firstHitAt = -1;
        int midSearches = 0, midErrors = 0;
        // Search while it builds (the build's early commit at 20,000 lines): another thread searches over
        // and over; lines must be searchable long before 1,000,000 are read.
        using var stopMid = new CancellationTokenSource();
        var mid = Task.Run(() =>
        {
            while (!stopMid.IsCancellationRequested)
            {
                long at = Interlocked.Read(ref linesDone);
                try
                {
                    int hits = 0;
                    foreach (var batch in new SeforimDbFtsSearcher().SearchInBatches(engine, "אמר", 10, false, 5, new FtsTermTable()))
                    { hits += batch.Hits.Count; if (hits >= 50) break; }
                    midSearches++;
                    if (hits > 0 && firstHitAt < 0)
                    {
                        firstHitAt = at;
                        Console.WriteLine($"MIDBUILD {label} | first hits at {at:N0} lines, {sw.Elapsed.TotalSeconds:F0} s");
                    }
                }
                catch (Exception e) { midErrors++; Console.WriteLine($"MIDBUILD {label} | search error at {at:N0} lines: {e.GetType().Name}: {e.Message}"); }
                Thread.Sleep(500);
            }
        });
        if (!indexer.Build(engine, onProgress: (done, total) =>
            {
                Interlocked.Exchange(ref linesDone, done);
                if (done - last < 1_000_000) return;
                last = done;
                Console.WriteLine($"  {label}: {done:N0} / {total:N0} lines, {sw.Elapsed.TotalMinutes:F1} min");
            }))
        { Console.WriteLine("BUILD FAILED"); return 1; }
        stopMid.Cancel();
        mid.Wait();
        Console.WriteLine($"MIDBUILD {label} | searches {midSearches}, errors {midErrors}, first hits at {(firstHitAt < 0 ? "never" : firstHitAt.ToString("N0"))} lines");
        bool midOk = midErrors == 0 && firstHitAt >= 0 && firstHitAt < 1_000_000;
        Console.WriteLine($"MIDBUILD {label} | {(midOk ? "PASS" : "FAIL")}");
        SqliteConnection.ClearAllPools();
        Console.WriteLine($"BUILD {label} | {sw.Elapsed.TotalMinutes:F1} min");
        long total = 0;
        foreach (var f in new DirectoryInfo(dir).GetFiles().OrderBy(f => f.Name))
        {
            total += f.Length;
            Console.WriteLine($"SIZE {label} | {f.Name,-20} {f.Length / 1048576.0,10:F1} MB");
        }
        Console.WriteLine($"SIZE {label} | {"TOTAL",-20} {total / 1048576.0,10:F1} MB");
#if SCOPED
        Bench(engine, db, label);
        Refine(engine, db, label);
#endif
        return midOk || Environment.GetEnvironmentVariable("MIDBUILD_REQUIRED") != "1" ? 0 : 2;
    }

#if SCOPED
    static void Bench(SeforimDbFtsEngine engine, string db, string label)
    {
        var queries = new SeforimDbQueries(db);
        int tanach = ScalarInt(db, "SELECT id FROM category WHERE parentId IS NULL AND title LIKE 'תנ%' ORDER BY orderIndex LIMIT 1");
        int rashi = ScalarInt(db, "SELECT id FROM book WHERE title LIKE 'רש\"י על בראשית%' ORDER BY id LIMIT 1");
        Console.WriteLine($"BENCH scopes: category Tanach = {tanach}, book Rashi on Bereshit = {rashi}");
        var scopes = new (string Name, List<BookSelectionRule> Rules)[]
        {
            ("whole library", new()),
            ("Tanach", new() { new() { CategoryId = -1, Checked = false }, new() { CategoryId = tanach, Checked = true } }),
            ("Rashi on Bereshit", new() { new() { CategoryId = -1, Checked = false }, new() { BookId = rashi, Checked = true } }),
        };
        foreach (string q in new[] { "אמר", "שנאמר", "רבי יהודה", "משה" })
            foreach (var (name, rules) in scopes)
            {
                var scope = SeforimDbFtsSelectionScope.FromRules(queries, rules);
                var times = new List<double>(); var firsts = new List<double>(); int hits = 0;
                for (int run = 0; run < 3; run++)
                {
                    var sw = Stopwatch.StartNew(); double first = -1; hits = 0;
                    foreach (var batch in new SeforimDbFtsSearcher().SearchInBatches(engine, q, 10, false, 5, new FtsTermTable(), scope: scope))
                    {
                        if (first < 0) first = sw.Elapsed.TotalMilliseconds;
                        hits += batch.Hits.Count;
                    }
                    times.Add(sw.Elapsed.TotalMilliseconds); firsts.Add(first);
                }
                times.Sort(); firsts.Sort();
                Console.WriteLine($"BENCH {label} | {q,-10} | {name,-18} | hits {hits,9:N0} | first batch {firsts[1],8:F0} ms | all {times[1],9:F0} ms");
            }
    }

    // Held results kept across a change: a loosened word distance checks only the lines not held
    // (skipPositions); a widened filter searches only the books not held (Without). Each against
    // the full search it replaces, with the hit counts checked to add up.
    static void Refine(SeforimDbFtsEngine engine, string db, string label)
    {
        var queries = new SeforimDbQueries(db);
        int tanach = ScalarInt(db, "SELECT id FROM category WHERE parentId IS NULL AND title LIKE 'תנ%' ORDER BY orderIndex LIMIT 1");
        var onlyTanach = new List<BookSelectionRule> { new() { CategoryId = -1, Checked = false }, new() { CategoryId = tanach, Checked = true } };
        foreach (string q in new[] { "אמר", "משה", "רבי יהודה" })
        {
            var (near, tNear) = Run(engine, q, 5, null, null);
            var (far, tFar) = Run(engine, q, 20, null, null);
            var bits = new byte[1 + near.Max(h => h.IndexPosition) / 8];
            foreach (var h in near) bits[h.IndexPosition >> 3] |= (byte)(1 << (int)(h.IndexPosition & 7));
            var (added, tAdded) = Run(engine, q, 20, null, new global::FtsLib.FtsPositionSet(bits));
            Console.WriteLine($"REFINE {label} | {q,-10} | distance 5 -> 20 | full {tFar,8:F0} ms ({far.Count:N0} hits) | held {near.Count:N0} + checked rest {tAdded,8:F0} ms ({added.Count:N0} new) | {(near.Count + added.Count == far.Count ? "counts add up" : "COUNTS DIFFER")}");

            var (inTanach, _) = Run(engine, q, 10, SeforimDbFtsSelectionScope.FromRules(queries, onlyTanach), null);
            var rest = global::FtsLib.FtsScope.Everything();
            rest.Without.Add(SeforimDbFtsSelectionScope.FromRules(queries, onlyTanach));
            var (outside, tOutside) = Run(engine, q, 10, rest, null);
            var (whole, tWhole) = Run(engine, q, 10, null, null);
            Console.WriteLine($"REFINE {label} | {q,-10} | Tanach -> library  | full {tWhole,8:F0} ms ({whole.Count:N0} hits) | held {inTanach.Count:N0} + rest only {tOutside,8:F0} ms ({outside.Count:N0} new) | {(inTanach.Count + outside.Count == whole.Count ? "counts add up" : "COUNTS DIFFER")}");
        }
    }

    static (List<FtsHit> Hits, double Ms) Run(SeforimDbFtsEngine engine, string q, int distance, global::FtsLib.FtsScope scope, global::FtsLib.FtsPositionSet skip)
    {
        var sw = Stopwatch.StartNew();
        var hits = new List<FtsHit>();
        foreach (var batch in new SeforimDbFtsSearcher().SearchInBatches(engine, q, distance, false, 5, new FtsTermTable(), scope: scope, skipPositions: skip))
            hits.AddRange(batch.Hits);
        return (hits, sw.Elapsed.TotalMilliseconds);
    }

    static int ScalarInt(string db, string sql)
    {
        using var c = new SqliteConnection("Data Source=" + db + ";Mode=ReadOnly");
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        return Convert.ToInt32(cmd.ExecuteScalar());
    }
#endif
}
