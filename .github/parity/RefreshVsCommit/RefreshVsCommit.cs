// CI-only rig (.github/workflows/fts-refresh-vs-commit.yml): one full-library index build with the Core it was
// built against. Prints the total build time, the time to the first flush (commit or refresh: lines become
// searchable), every flush's own time (from the progress report at its line count to the flush callback), and
// with "probe" a search thread that runs a common word every 100 ms during the build: when it first finds
// lines and its slowest first batch.
// Usage: RefreshVsCommit <seforim.db> <index dir> <label> [probe]
using System.Diagnostics;
using System.Text;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.Core.Settings;
using Microsoft.Data.Sqlite;

static class RefreshVsCommit
{
    const string ProbeWord = "ויאמר";

    static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        string db = args[0], dir = args[1], label = args[2];
        bool probe = args.Length > 3 && args[3] == "probe";
        if (Directory.Exists(dir)) Directory.Delete(dir, true);

        var sw = Stopwatch.StartNew();
        using var engine = new SeforimDbFtsEngine(dir, db, SeforimDbFtsBookOrder.Catalog, Array.Empty<SeforimDbAdditionalLibrary>());
        var indexer = new SeforimDbFtsIndexer(dir, db, SeforimDbFtsBookOrder.Catalog, Array.Empty<SeforimDbAdditionalLibrary>());
        indexer.Prepare();

        long lastDone = 0; double lastAt = 0, firstFlush = -1, maxFlush = 0; long maxFlushAt = 0;
        var flushes = new List<(long Lines, double At, double Ms)>();
        var stop = new CancellationTokenSource();
        double probeFirstHit = -1, probeMax = 0, probeMaxAt = 0; int probeRuns = 0;
        var probeTimes = new List<double>();
        Thread prober = null;
        if (probe)
        {
            prober = new Thread(() =>
            {
                while (!stop.IsCancellationRequested)
                {
                    var t = Stopwatch.StartNew(); int hits = 0;
                    try
                    {
                        foreach (var batch in new SeforimDbFtsSearcher().SearchInBatches(engine, ProbeWord, 10, false,
                                     SeforimDbFtsSearcher.DefaultContextWords, new FtsTermTable()))
                        { hits = batch.Hits.Count; break; }
                    }
                    catch (Exception e) { Console.WriteLine($"PROBE error at {sw.Elapsed.TotalSeconds:F1} s: {e.GetType().Name} {e.Message}"); }
                    double ms = t.Elapsed.TotalMilliseconds;
                    probeRuns++; probeTimes.Add(ms);
                    if (ms > probeMax) { probeMax = ms; probeMaxAt = sw.Elapsed.TotalSeconds; }
                    if (hits > 0 && probeFirstHit < 0) probeFirstHit = sw.Elapsed.TotalSeconds;
                    Thread.Sleep(100);
                }
            }) { IsBackground = true };
            prober.Start();
        }

        bool ok = indexer.Build(engine,
            onProgress: (done, total) => { lastDone = done; lastAt = sw.Elapsed.TotalMilliseconds; },
            onSegmentFlushed: () =>
            {
                double now = sw.Elapsed.TotalMilliseconds, ms = now - lastAt;
                if (firstFlush < 0) firstFlush = now / 1000;
                flushes.Add((lastDone, now / 1000, ms));
                if (ms > maxFlush) { maxFlush = ms; maxFlushAt = lastDone; }
            });
        double total = sw.Elapsed.TotalSeconds;
        stop.Cancel();
        prober?.Join();
        SqliteConnection.ClearAllPools();
        if (!ok) { Console.WriteLine($"RESULT {label} BUILD FAILED"); return 1; }

        foreach (var f in flushes)
            Console.WriteLine($"FLUSH {label} | at {f.Lines:N0} lines | {f.At:F1} s | {f.Ms:F0} ms");
        long bytes = Directory.EnumerateFiles(dir, "*", SearchOption.AllDirectories).Sum(f => new FileInfo(f).Length);
        Console.WriteLine($"SUMMARY {label} | total {total:F1} s | first flush {firstFlush:F1} s | flushes {flushes.Count} | longest flush {maxFlush:F0} ms (at {maxFlushAt:N0} lines; the last flush's time also holds up to 5,000 lines of feeding) | index {bytes / 1048576.0:F0} MB");
        if (probe)
        {
            probeTimes.Sort();
            double p50 = probeTimes.Count > 0 ? probeTimes[probeTimes.Count / 2] : 0;
            double p99 = probeTimes.Count > 0 ? probeTimes[Math.Min(probeTimes.Count - 1, probeTimes.Count * 99 / 100)] : 0;
            Console.WriteLine($"PROBE {label} | first hit for {ProbeWord} at {probeFirstHit:F1} s | {probeRuns} searches | first batch median {p50:F0} ms, p99 {p99:F0} ms, max {probeMax:F0} ms (at {probeMaxAt:F1} s)");
        }
        return 0;
    }
}
