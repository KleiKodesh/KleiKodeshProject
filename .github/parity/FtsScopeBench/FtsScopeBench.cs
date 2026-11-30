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
        long last = 0;
        if (!indexer.Build(engine, onProgress: (done, total) =>
            {
                if (done - last < 1_000_000) return;
                last = done;
                Console.WriteLine($"  {label}: {done:N0} / {total:N0} lines, {sw.Elapsed.TotalMinutes:F1} min");
            }))
        { Console.WriteLine("BUILD FAILED"); return 1; }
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
#endif
        return 0;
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
