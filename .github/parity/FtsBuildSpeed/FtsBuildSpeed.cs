// CI-only: times the FTS5 full-text index build (FtsLib Fts5Index) with each speed-up idea on/off,
// all in one process on one machine, over the first N lines of the real corpus in the app's order
// (Core's SeforimDbFtsCorpus.ReadDocumentsInResultOrder). Prints one result table.
// Usage: FtsBuildSpeed <seforim.db> <workDir> <lines>
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using FtsLib.Fts5;
using FtsLib.Indexing;
using FtsLib.Tokenization;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using Microsoft.Data.Sqlite;

static class FtsBuildSpeed
{
    sealed record Variant(string Name, bool Background, int TokenizeWorkers, bool BatchDictionaries,
                          int HashSize, bool Vacuum, bool Load);

    static string _db, _work;
    static long _lines;
    static readonly List<string> Rows = new();

    static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        _db = args[0]; _work = args[1]; _lines = long.Parse(args[2]);
        Directory.CreateDirectory(_work);
        Console.WriteLine($"cores={Environment.ProcessorCount} lines={_lines:N0}");

        // Item 7: what reading alone costs, and reading + tokenizing (one thread).
        Time("read only (app corpus, app order)", () => { foreach (var _ in Read()) { } });
        Time("read + tokenize (1 thread)", () =>
        {
            var tok = new Tokenizer(); long n = 0;
            foreach (var (_, text) in Read()) n += tok.Extract(text).Count;
        });

        const int H16 = 16 << 20;
        var variants = new[]
        {
            new Variant("A  today (baseline)",               true,  0, true,  H16,       true,  false),
            new Variant("B  normal priority",                false, 0, true,  H16,       true,  false),
            new Variant("C  parallel tokenize (3 workers)",  true,  3, true,  H16,       true,  false),
            new Variant("D  no mid-build term lists",        true,  0, false, H16,       true,  false),
            new Variant("E  hashsize 64 MB",                 true,  0, true,  64 << 20,  true,  false),
            new Variant("F  hashsize 128 MB",                true,  0, true,  128 << 20, true,  false),
            new Variant("G  skip VACUUM",                    true,  0, true,  H16,       false, false),
            new Variant("A' today, CPU busy",                true,  0, true,  H16,       true,  true),
            new Variant("B' normal priority, CPU busy",      false, 0, true,  H16,       true,  true),
            new Variant("H  all combined",                   false, 3, false, 128 << 20, false, false),
            new Variant("A2 today again (noise check)",      true,  0, true,  H16,       true,  false),
        };
        Console.WriteLine();
        Console.WriteLine("variant | lines s | optimize s | vacuum s | dictionary s | TOTAL s | vs A | index MB | peak RAM MB");
        double baseline = 0;
        foreach (var v in variants)
        {
            var r = RunVariant(v);
            if (baseline == 0) baseline = r.Total;
            string row = $"{v.Name} | {r.Lines:F1} | {r.Optimize:F1} | {r.Vacuum:F1} | {r.Dictionary:F1} | {r.Total:F1} | " +
                         $"{(r.Total - baseline) / baseline * 100:+0;-0}% | {r.SizeMb:F0} | {r.PeakMb:F0}";
            Rows.Add(row);
            Console.WriteLine(row);
        }
        Console.WriteLine();
        Console.WriteLine("RESULTS");
        foreach (var row in Rows) Console.WriteLine(row);
        return 0;
    }

    static IEnumerable<(long Id, string Text)> Read()
    {
        using var corpus = new SeforimDbFtsCorpus(_db);
        long n = 0;
        foreach (var doc in corpus.ReadDocumentsInResultOrder(0))
        {
            if (n++ >= _lines) yield break;
            yield return doc;
        }
    }

    static void Time(string name, Action a)
    {
        var sw = Stopwatch.StartNew(); a();
        string row = $"{name}: {sw.Elapsed.TotalSeconds:F1}s";
        Rows.Add(row); Console.WriteLine(row);
    }

    sealed record Result(double Lines, double Optimize, double Vacuum, double Dictionary, double Total, double SizeMb, double PeakMb);

    static Result RunVariant(Variant v)
    {
        string dir = Path.Combine(_work, "v");
        SqliteConnection.ClearAllPools();
        if (Directory.Exists(dir)) Directory.Delete(dir, true);
        Directory.CreateDirectory(dir);
        GC.Collect(); GC.WaitForPendingFinalizers();

        using var loadStop = new CancellationTokenSource();
        var load = v.Load ? Enumerable.Range(0, Environment.ProcessorCount).Select(_ => new Thread(() =>
        { double x = 0; while (!loadStop.IsCancellationRequested) x += Math.Sqrt(x + 1); }) { IsBackground = true }).ToList() : new List<Thread>();
        load.ForEach(t => t.Start());

        long peak = 0;
        using var sampler = new Timer(_ => { using var p = Process.GetCurrentProcess(); peak = Math.Max(peak, p.WorkingSet64); }, null, 0, 250);

        var total = Stopwatch.StartNew();
        var sw = Stopwatch.StartNew();
        using (BackgroundPriorityScope.EnterIf(v.Background)) BuildLines(v, dir);
        double lines = sw.Elapsed.TotalSeconds;

        // Final phase: like Fts5SeforimIndex, it runs out of background mode.
        using var conn = Fts5Index.Open(Fts5Index.LinesDb(dir), SqliteOpenMode.ReadWrite);
        Exec(conn, "PRAGMA synchronous=NORMAL; PRAGMA cache_size=-65536; PRAGMA temp_store=MEMORY;");
        Exec(conn, "INSERT INTO line_fts(line_fts, rank) VALUES('automerge', 4);INSERT INTO line_fts(line_fts, rank) VALUES('crisismerge', 16);INSERT INTO line_fts(line_fts, rank) VALUES('hashsize', 1048576);");
        sw.Restart(); Exec(conn, "INSERT INTO line_fts(line_fts) VALUES('optimize')"); double optimize = sw.Elapsed.TotalSeconds;
        sw.Restart();
        if (v.Vacuum) Exec(conn, "VACUUM");
        Exec(conn, "PRAGMA wal_checkpoint(TRUNCATE)");
        double vacuum = sw.Elapsed.TotalSeconds;
        conn.Close(); SqliteConnection.ClearAllPools();
        sw.Restart(); Fts5Index.BuildDictionary(dir); double dictionary = sw.Elapsed.TotalSeconds;
        double all = total.Elapsed.TotalSeconds;

        loadStop.Cancel(); load.ForEach(t => t.Join());
        double size = new DirectoryInfo(dir).GetFiles("*", SearchOption.AllDirectories).Sum(f => f.Length) / 1048576.0;
        return new Result(lines, optimize, vacuum, dictionary, all, size, peak / 1048576.0);
    }

    // A copy of Fts5Index.BuildLines (fresh build, no resume) with the ideas as switches.
    static void BuildLines(Variant v, string dir)
    {
        using var conn = Fts5Index.Open(Fts5Index.LinesDb(dir), SqliteOpenMode.ReadWriteCreate);
        Exec(conn, "PRAGMA page_size=65536; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-65536; PRAGMA temp_store=MEMORY;");
        Exec(conn, "CREATE VIRTUAL TABLE line_fts USING fts5(terms, content='', detail=none, columnsize=0, tokenize='ascii')");
        Exec(conn, "CREATE TABLE line_position(position INTEGER PRIMARY KEY, line_id INTEGER NOT NULL)");
        Exec(conn, "INSERT INTO line_fts(line_fts, rank) VALUES('automerge', 0);INSERT INTO line_fts(line_fts, rank) VALUES('crisismerge', 1000);" +
                   $"INSERT INTO line_fts(line_fts, rank) VALUES('hashsize', {v.HashSize});");

        using var insert = conn.CreateCommand();
        insert.CommandText = "INSERT INTO line_fts(rowid, terms) VALUES ($p, $t)";
        var pP = insert.Parameters.Add("$p", SqliteType.Integer); var pT = insert.Parameters.Add("$t", SqliteType.Text);
        using var insertPos = conn.CreateCommand();
        insertPos.CommandText = "INSERT INTO line_position(position, line_id) VALUES ($p, $id)";
        var qP = insertPos.Parameters.Add("$p", SqliteType.Integer); var qId = insertPos.Parameters.Add("$id", SqliteType.Integer);

        using var dictQueue = new BlockingCollection<(Dictionary<string, int>, long)>(2);
        var dictWorker = Task.Factory.StartNew(() =>
        {
            using (BackgroundPriorityScope.EnterIf(v.Background))
                foreach (var (counts, covered) in dictQueue.GetConsumingEnumerable())
                    Fts5TermDictionaries.AddBatch(dir, counts, covered);
        }, TaskCreationOptions.LongRunning);

        var batchCounts = new Dictionary<string, int>(1 << 16, StringComparer.Ordinal);
        long done = 0, inBatch = 0;
        var tx = conn.BeginTransaction();
        void Add(long id, string terms, IEnumerable<KeyValuePair<string, int>> counts)
        {
            if (v.BatchDictionaries)
                foreach (var (t, c) in counts) { batchCounts.TryGetValue(t, out int n); batchCounts[t] = n + c; }
            done++;
            pP.Value = done; pT.Value = terms; insert.Transaction = tx; insert.ExecuteNonQuery();
            qP.Value = done; qId.Value = id; insertPos.Transaction = tx; insertPos.ExecuteNonQuery();
            if (++inBatch >= (done < 100_000 ? 20_000 : 500_000))
            {
                tx.Commit(); tx.Dispose(); inBatch = 0;
                if (v.BatchDictionaries) { dictQueue.Add((batchCounts, done)); batchCounts = new(1 << 16, StringComparer.Ordinal); }
                tx = conn.BeginTransaction();
            }
        }

        if (v.TokenizeWorkers == 0)
        {
            var tok = new Tokenizer(); var sb = new StringBuilder(4096);
            var one = new List<KeyValuePair<string, int>>();
            foreach (var (id, text) in Read())
            {
                sb.Clear(); one.Clear();
                foreach (string term in tok.Extract(text))
                {
                    if (sb.Length > 0) sb.Append(' ');
                    sb.Append(term); one.Add(new(term, 1));
                }
                Add(id, sb.ToString(), one);
            }
        }
        else
        {
            // Reader thread cuts chunks; tokenizing runs on pool threads; the inserter takes the
            // chunks back in order. Bounded, so memory stays flat.
            var chunks = new BlockingCollection<Task<(long[] Ids, string[] Terms, Dictionary<string, int> Counts)>>(v.TokenizeWorkers * 2);
            var tokenizers = new ThreadLocal<Tokenizer>(() => new Tokenizer());
            var reader = Task.Factory.StartNew(() =>
            {
                using (BackgroundPriorityScope.EnterIf(v.Background))
                {
                    var ids = new List<long>(2000); var texts = new List<string>(2000);
                    void Flush()
                    {
                        var i = ids.ToArray(); var t = texts.ToArray(); ids.Clear(); texts.Clear();
                        chunks.Add(Task.Run(() =>
                        {
                            using (BackgroundPriorityScope.EnterIf(v.Background))
                            {
                                var tok = tokenizers.Value; var sb = new StringBuilder(4096);
                                var counts = new Dictionary<string, int>(StringComparer.Ordinal);
                                var outTerms = new string[t.Length];
                                for (int k = 0; k < t.Length; k++)
                                {
                                    sb.Clear();
                                    foreach (string term in tok.Extract(t[k]))
                                    {
                                        if (sb.Length > 0) sb.Append(' ');
                                        sb.Append(term);
                                        if (v.BatchDictionaries) { counts.TryGetValue(term, out int n); counts[term] = n + 1; }
                                    }
                                    outTerms[k] = sb.ToString();
                                }
                                return (i, outTerms, counts);
                            }
                        }));
                    }
                    foreach (var (id, text) in Read()) { ids.Add(id); texts.Add(text); if (ids.Count == 2000) Flush(); }
                    if (ids.Count > 0) Flush();
                    chunks.CompleteAdding();
                }
            }, TaskCreationOptions.LongRunning);
            foreach (var task in chunks.GetConsumingEnumerable())
            {
                var (ids, terms, counts) = task.Result;
                for (int k = 0; k < ids.Length; k++)
                    Add(ids[k], terms[k], k == 0 ? counts : Array.Empty<KeyValuePair<string, int>>());
            }
            reader.Wait();
        }
        tx.Commit(); tx.Dispose();
        if (v.BatchDictionaries && batchCounts.Count > 0) dictQueue.Add((batchCounts, done));
        dictQueue.CompleteAdding(); dictWorker.Wait();
    }

    static void Exec(SqliteConnection c, string sql)
    {
        using var cmd = c.CreateCommand(); cmd.CommandText = sql; cmd.CommandTimeout = 0; cmd.ExecuteNonQuery();
    }
}
