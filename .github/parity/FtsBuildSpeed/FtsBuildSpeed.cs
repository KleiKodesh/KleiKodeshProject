// CI-only: times the FTS5 full-text index build (FtsLib Fts5Index) with each speed-up idea on/off,
// all in one process on one machine, over the first N lines of the real corpus in the app's order
// (Core's SeforimDbFtsCorpus.ReadDocumentsInResultOrder). Per variant: phase times, peak RAM, the
// CPU cores the build used on average, and how much a normal-priority task running beside it
// (a stand-in for the app's UI, in its own process) slowed down. Prints one result table.
// Usage: FtsBuildSpeed <seforim.db> <workDir> <lines>      |  FtsBuildSpeed probe  (internal)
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
    /// <param name="Workers">0 = read, tokenize and insert on one thread; n = a reader thread and
    /// n tokenizer threads feed the inserter.</param>
    /// <param name="DictionaryInterval">Lines between build-time term dictionaries after the first
    /// 100,000 (which get one per commit); 0 = none at all.</param>
    sealed record Variant(string Name, bool Background, int Workers, long DictionaryInterval,
                          int HashSize, bool Vacuum, int CommitEvery, bool SyncOff);

    static string _db, _work;
    static long _lines;
    static readonly List<string> Rows = new();

    static int Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "probe") return Probe();
        if (args.Length > 0 && args[0] == "real") return Real(args[1], args[2], long.Parse(args[3]), args[4] == "1", args[5]);
        Console.OutputEncoding = Encoding.UTF8;
        _db = args[0]; _work = args[1]; _lines = long.Parse(args[2]);
        Directory.CreateDirectory(_work);
        Console.WriteLine($"cores={Environment.ProcessorCount} lines={_lines:N0}");

        Time("read only (app corpus, app order)", () => { foreach (var _ in Read()) { } });
        Time("read + tokenize (1 thread)", () =>
        {
            var tok = new Tokenizer(); long n = 0;
            foreach (var (_, text) in Read()) n += tok.Extract(text).Count;
        });
        double idleProbe = MeasureProbe(() => Thread.Sleep(15_000));
        Console.WriteLine($"probe idle: {idleProbe:F0} units/s");

        const int H64 = 64 << 20, C500 = 500_000, C2M = 2_000_000;
        var variants = new[]
        {
            new Variant("A  branch now (normal prio, term lists /2M, 64MB)", false, 0, 2_000_000, H64, true, C500, false),
            new Variant("B  + overlap: reader + 1 tokenizer thread",        false, 1, 2_000_000, H64, true, C500, false),
            new Variant("C  + overlap: reader + 2 tokenizer threads",       false, 2, 2_000_000, H64, true, C500, false),
            new Variant("D  + no disk sync during build",                   false, 0, 2_000_000, H64, true, C500, true),
            new Variant("E  + commit every 2M lines",                       false, 0, 2_000_000, H64, true, C2M,  false),
            new Variant("F  + no mid-build term lists",                     false, 0, 0,         H64, true, C500, false),
            new Variant("G1 all: overlap 1 + no sync + 2M + no lists",      false, 1, 0,         H64, true, C2M,  true),
            new Variant("G2 all: overlap 2 + no sync + 2M + no lists",      false, 2, 0,         H64, true, C2M,  true),
            new Variant("O  old master (background prio, lists/commit)",    true,  0, 1,         16 << 20, true, C500, false),
            new Variant("A2 branch now again (noise check)",                false, 0, 2_000_000, H64, true, C500, false),
        };
        Console.WriteLine();
        const string header = "variant | lines s | optimize s | vacuum s | dictionary s | TOTAL s | vs A | index MB | peak RAM MB | avg cores used | UI task slowdown";
        Console.WriteLine(header);
        double baseline = 0;
        foreach (var v in variants)
        {
            Result r = null;
            double probe = MeasureProbe(() => r = RunVariant(v));
            if (baseline == 0) baseline = r.Total;
            string row = $"{v.Name} | {r.Lines:F1} | {r.Optimize:F1} | {r.Vacuum:F1} | {r.Dictionary:F1} | {r.Total:F1} | " +
                         $"{(r.Total - baseline) / baseline * 100:+0;-0}% | {r.SizeMb:F0} | {r.PeakMb:F0} | {r.Cores:F2} of {Environment.ProcessorCount} | " +
                         $"{(1 - probe / idleProbe) * 100:F0}%";
            Rows.Add(row);
            Console.WriteLine(row);
        }
        Console.WriteLine();
        Console.WriteLine("RESULTS");
        foreach (var row in Rows) Console.WriteLine(row.StartsWith("variant") ? row : row);
        Console.WriteLine(header);
        return 0;
    }

    // ── "real": the checked-out commit's OWN build code (Fts5SeforimIndex.BuildIndex, as the app
    // calls it) over the first N lines, timed with RAM / CPU / UI slowdown, plus a fingerprint of
    // the finished index (every term and its line count) so two commits can be compared.
    static int Real(string db, string dir, long lines, bool background, string label)
    {
        Console.OutputEncoding = Encoding.UTF8;
        _db = db; _lines = lines;
        if (Directory.Exists(dir)) Directory.Delete(dir, true);
        double idle = MeasureProbe(() => Thread.Sleep(10_000));
        // Peak working set and peak .NET heap per phase: 0 = inserting lines, 1 = optimize + vacuum,
        // 2 = final term dictionary (phase marks come from BuildIndex's onMergeProgress).
        long peak = 0; int phase = 0;
        var phasePeak = new long[3]; var phaseHeap = new long[3]; var phaseStart = new double[3];
        var phasePrivate = new long[3]; var phasePrivateSum = new double[3]; var phaseSamples = new long[3];
        var clock = Stopwatch.StartNew();
        using var sampler = new Timer(_ =>
        {
            using var p = Process.GetCurrentProcess();
            long ws = p.WorkingSet64, heap = GC.GetGCMemoryInfo().HeapSizeBytes;
            peak = Math.Max(peak, ws);
            phasePeak[phase] = Math.Max(phasePeak[phase], ws);
            phaseHeap[phase] = Math.Max(phaseHeap[phase], heap);
            // Private bytes: what Task Manager's default "Memory" column shows (mapped file
            // pages, which Windows can drop any time, are not in it; working set includes them).
            long priv = p.PrivateMemorySize64;
            phasePrivate[phase] = Math.Max(phasePrivate[phase], priv);
            phasePrivateSum[phase] += priv; phaseSamples[phase]++;
        }, null, 0, 200);
        TimeSpan cpu0 = Process.GetCurrentProcess().TotalProcessorTime;
        var sw = Stopwatch.StartNew();
        double busy = MeasureProbe(() =>
        {
            var index = new Fts5SeforimIndex(dir, () => new SeforimDbFtsCorpus(db));
            index.BuildIndex(limit: (int)lines, backgroundPriority: background,
                onMergeProgress: (done, _) => { if (done < 2) { phase = done + 1; phaseStart[phase] = clock.Elapsed.TotalSeconds; } });
        });
        for (int i = 0; i < 3; i++)
            Console.WriteLine($"PHASE {label} | {(i == 0 ? "insert lines" : i == 1 ? "optimize+vacuum" : "term dictionary")} | from {phaseStart[i]:F0}s | " +
                              $"peak RAM {phasePeak[i] / 1048576.0:F0} MB | of it .NET heap {phaseHeap[i] / 1048576.0:F0} MB | " +
                              $"private: peak {phasePrivate[i] / 1048576.0:F0} MB, average {phasePrivateSum[i] / Math.Max(1, phaseSamples[i]) / 1048576.0:F0} MB");
        double secs = sw.Elapsed.TotalSeconds;
        double cores = (Process.GetCurrentProcess().TotalProcessorTime - cpu0).TotalSeconds / secs;
        SqliteConnection.ClearAllPools();

        string fingerprint; long termCount;
        using (var c = Fts5Index.Open(Path.Combine(dir, "terms.db"), SqliteOpenMode.ReadOnly))
        using (var cmd = c.CreateCommand())
        {
            cmd.CommandText = "SELECT term, count FROM term_index ORDER BY term";
            using var r = cmd.ExecuteReader();
            using var sha = System.Security.Cryptography.IncrementalHash.CreateHash(System.Security.Cryptography.HashAlgorithmName.SHA256);
            termCount = 0;
            while (r.Read()) { sha.AppendData(Encoding.UTF8.GetBytes(r.GetString(0) + "\t" + r.GetInt64(1) + "\n")); termCount++; }
            fingerprint = Convert.ToHexString(sha.GetHashAndReset())[..16];
        }
        long positions;
        using (var c = Fts5Index.Open(Fts5Index.LinesDb(dir), SqliteOpenMode.ReadOnly))
        using (var cmd = c.CreateCommand())
        {
            cmd.CommandText = "SELECT count(*) || ':' || total(line_id * (position % 7919)) FROM line_position";
            string s = (string)cmd.ExecuteScalar();
            positions = long.Parse(s.Split(':')[0]);
            fingerprint += " positions " + s;
        }
        Console.WriteLine($"REAL {label} | total {secs:F1}s | peak RAM {peak / 1048576.0:F0} MB | avg cores {cores:F2} of {Environment.ProcessorCount} | " +
                          $"UI task slowdown {(1 - busy / idle) * 100:F0}% | terms {termCount:N0} | " +
                          $"size {new DirectoryInfo(dir).GetFiles().Sum(f => f.Length) / 1048576.0:F0} MB | index {fingerprint}");
        return 0;
    }

    // ── The UI stand-in: a separate process doing fixed work units on one normal-priority thread,
    // printing units/second. Its rate during a build vs idle = how much the build slows the app.
    static int Probe()
    {
        var sw = Stopwatch.StartNew(); long units = 0; double x = 1;
        while (true)
        {
            for (int i = 0; i < 200_000; i++) x = Math.Sqrt(x + i);
            units++;
            if (sw.ElapsedMilliseconds >= 1000) { Console.WriteLine(units / sw.Elapsed.TotalSeconds + (x < 0 ? 1 : 0)); Console.Out.Flush(); units = 0; sw.Restart(); }
        }
    }

    static double MeasureProbe(Action during)
    {
        var psi = new ProcessStartInfo(Environment.ProcessPath, "probe") { RedirectStandardOutput = true, UseShellExecute = false };
        using var p = Process.Start(psi);
        var rates = new ConcurrentQueue<double>();
        p.OutputDataReceived += (_, e) => { if (double.TryParse(e.Data, out double d)) rates.Enqueue(d); };
        p.BeginOutputReadLine();
        Thread.Sleep(1500);
        while (rates.TryDequeue(out _)) { }   // warm-up seconds out
        during();
        p.Kill(); p.WaitForExit();
        return rates.IsEmpty ? 0 : rates.Average();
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

    sealed record Result(double Lines, double Optimize, double Vacuum, double Dictionary, double Total,
                         double SizeMb, double PeakMb, double Cores);

    static Result RunVariant(Variant v)
    {
        string dir = Path.Combine(_work, "v");
        SqliteConnection.ClearAllPools();
        if (Directory.Exists(dir)) Directory.Delete(dir, true);
        Directory.CreateDirectory(dir);
        GC.Collect(); GC.WaitForPendingFinalizers();

        long peak = 0;
        using var sampler = new Timer(_ => { using var p = Process.GetCurrentProcess(); peak = Math.Max(peak, p.WorkingSet64); }, null, 0, 250);
        TimeSpan cpu0 = Process.GetCurrentProcess().TotalProcessorTime;

        var total = Stopwatch.StartNew();
        var sw = Stopwatch.StartNew();
        using (BackgroundPriorityScope.EnterIf(v.Background)) BuildLines(v, dir);
        double lines = sw.Elapsed.TotalSeconds;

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
        double cores = (Process.GetCurrentProcess().TotalProcessorTime - cpu0).TotalSeconds / all;

        double size = new DirectoryInfo(dir).GetFiles("*", SearchOption.AllDirectories).Sum(f => f.Length) / 1048576.0;
        return new Result(lines, optimize, vacuum, dictionary, all, size, peak / 1048576.0, cores);
    }

    // A copy of Fts5Index.BuildLines (fresh build, no resume) with the ideas as switches.
    static void BuildLines(Variant v, string dir)
    {
        using var conn = Fts5Index.Open(Fts5Index.LinesDb(dir), SqliteOpenMode.ReadWriteCreate);
        Exec(conn, "PRAGMA page_size=65536; PRAGMA journal_mode=WAL; PRAGMA cache_size=-65536; PRAGMA temp_store=MEMORY;");
        Exec(conn, v.SyncOff ? "PRAGMA synchronous=OFF;" : "PRAGMA synchronous=NORMAL;");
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

        bool counting = v.DictionaryInterval > 0;
        var batchCounts = new Dictionary<string, int>(1 << 16, StringComparer.Ordinal);
        long done = 0, inBatch = 0, dictCovered = 0;
        var tx = conn.BeginTransaction();
        void Commit()
        {
            tx.Commit(); tx.Dispose(); inBatch = 0;
            bool early = done < 100_000;
            if (counting && (early || done - dictCovered >= v.DictionaryInterval))
            {
                dictQueue.Add((batchCounts, done)); dictCovered = done;
                batchCounts = new(1 << 16, StringComparer.Ordinal);
            }
            tx = conn.BeginTransaction();
        }
        void Insert(long id, string terms)
        {
            done++;
            pP.Value = done; pT.Value = terms; insert.Transaction = tx; insert.ExecuteNonQuery();
            qP.Value = done; qId.Value = id; insertPos.Transaction = tx; insertPos.ExecuteNonQuery();
            if (++inBatch >= (done < 100_000 ? 20_000 : v.CommitEvery)) Commit();
        }
        void Count(Dictionary<string, int> into, string term) { into.TryGetValue(term, out int n); into[term] = n + 1; }

        if (v.Workers == 0)
        {
            var tok = new Tokenizer(); var sb = new StringBuilder(4096);
            foreach (var (id, text) in Read())
            {
                sb.Clear();
                foreach (string term in tok.Extract(text))
                {
                    if (sb.Length > 0) sb.Append(' ');
                    sb.Append(term);
                    if (counting) Count(batchCounts, term);
                }
                Insert(id, sb.ToString());
            }
        }
        else
        {
            // Reader thread cuts 2,000-line chunks; n tokenizer threads; the inserter takes them back
            // in order. Bounded queues, so memory stays flat.
            const int ChunkLines = 2000;
            var raw = new BlockingCollection<(int Seq, long[] Ids, string[] Texts)>(v.Workers * 2);
            var ready = new BlockingCollection<Task<(long[] Ids, string[] Terms, Dictionary<string, int> Counts)>>(v.Workers * 2 + 2);
            var limited = new LimitedScheduler(v.Workers, v.Background);
            var reader = Task.Factory.StartNew(() =>
            {
                using (BackgroundPriorityScope.EnterIf(v.Background))
                {
                    var ids = new List<long>(ChunkLines); var texts = new List<string>(ChunkLines);
                    foreach (var (id, text) in Read())
                    {
                        ids.Add(id); texts.Add(text);
                        if (ids.Count == ChunkLines) { Hand(ids.ToArray(), texts.ToArray()); ids.Clear(); texts.Clear(); }
                    }
                    if (ids.Count > 0) Hand(ids.ToArray(), texts.ToArray());
                    ready.CompleteAdding();
                }
            }, TaskCreationOptions.LongRunning);
            // Each chunk becomes a task on a limited scheduler (v.Workers threads); the ready queue
            // keeps their ORDER, so the inserter just awaits them one by one.
            void Hand(long[] ids, string[] texts) =>
                ready.Add(Task.Factory.StartNew(() =>
                {
                    var tok = Tok.Value; var sb = new StringBuilder(4096);
                    var counts = counting ? new Dictionary<string, int>(StringComparer.Ordinal) : null;
                    var terms = new string[texts.Length];
                    for (int k = 0; k < texts.Length; k++)
                    {
                        sb.Clear();
                        foreach (string term in tok.Extract(texts[k]))
                        {
                            if (sb.Length > 0) sb.Append(' ');
                            sb.Append(term);
                            if (counting) Count(counts, term);
                        }
                        terms[k] = sb.ToString();
                    }
                    return (ids, terms, counts);
                }, CancellationToken.None, TaskCreationOptions.None, limited));
            foreach (var task in ready.GetConsumingEnumerable())
            {
                var (ids, terms, counts) = task.Result;
                if (counting) foreach (var (t, c) in counts) { batchCounts.TryGetValue(t, out int n); batchCounts[t] = n + c; }
                for (int k = 0; k < ids.Length; k++) Insert(ids[k], terms[k]);
            }
            reader.Wait();
            limited.Dispose();
        }
        tx.Commit(); tx.Dispose();
        if (counting && batchCounts.Count > 0) dictQueue.Add((batchCounts, done));
        dictQueue.CompleteAdding(); dictWorker.Wait();
        if (v.SyncOff) Exec(conn, "PRAGMA synchronous=NORMAL; PRAGMA wal_checkpoint(TRUNCATE);");
    }

    static readonly ThreadLocal<Tokenizer> Tok = new(() => new Tokenizer());

    /// <summary>Runs tasks on exactly n dedicated threads.</summary>
    sealed class LimitedScheduler : TaskScheduler, IDisposable
    {
        readonly BlockingCollection<Task> _queue = new();
        readonly List<Thread> _threads = new();
        public LimitedScheduler(int n, bool background)
        {
            for (int i = 0; i < n; i++)
            {
                var t = new Thread(() =>
                {
                    using (BackgroundPriorityScope.EnterIf(background))
                        foreach (var task in _queue.GetConsumingEnumerable()) TryExecuteTask(task);
                }) { IsBackground = true };
                t.Start(); _threads.Add(t);
            }
        }
        protected override void QueueTask(Task task) => _queue.Add(task);
        protected override bool TryExecuteTaskInline(Task task, bool previouslyQueued) => false;
        protected override IEnumerable<Task> GetScheduledTasks() => _queue.ToArray();
        public void Dispose() { _queue.CompleteAdding(); _threads.ForEach(t => t.Join()); }
    }

    static void Exec(SqliteConnection c, string sql)
    {
        using var cmd = c.CreateCommand(); cmd.CommandText = sql; cmd.CommandTimeout = 0; cmd.ExecuteNonQuery();
    }
}
