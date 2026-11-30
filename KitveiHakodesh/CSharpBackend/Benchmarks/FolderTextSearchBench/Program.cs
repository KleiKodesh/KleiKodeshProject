using System.Collections.Concurrent;
using System.Diagnostics;
using FastDocView;

// Every way of running the folder text search we discussed, on the same files, in one process:
//   one at a time / thread pool (Parallel.ForEach) / producer-consumer with dedicated threads,
//   worker counts, normal vs below-normal priority, stop at the first hit vs read the whole file.
// Queries: a common word (most work can stop early) and an absent one (every file read to the end).
// First a cold pass (first read of the files on this machine); then each variant runs RUNS times, warm, in turns.

string folder = args[0];
int runs = args.Length > 1 ? int.Parse(args[1]) : 3;
// "core": only the variants that matter for a garbage-collector comparison (run again under another GC mode).
bool coreOnly = args.Length > 2 && args[2] == "core";
Console.WriteLine($"GC: server {System.Runtime.GCSettings.IsServerGC}, latency {System.Runtime.GCSettings.LatencyMode}");
int cores = Environment.ProcessorCount;
string cacheDir = Path.Combine(AppContext.BaseDirectory, "index-cache");
Directory.CreateDirectory(cacheDir);
var policy = new WordIndexPolicy { CacheDirectory = cacheDir, IndexesOnDemand = true };
string[] supported = [".doc", ".docx", ".docm", ".dot", ".dotx", ".dotm", ".odt", ".ott", ".fodt", ".rtf", ".txt", ".xml"];
var walk = new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true };

bool IsSearchable(string p) => supported.Contains(Path.GetExtension(p).ToLowerInvariant()) && !Path.GetFileName(p).StartsWith("~$", StringComparison.Ordinal);
List<string> ListFiles() => Directory.EnumerateFiles(folder, "*", walk).Where(IsSearchable).ToList();

// One file: true = has a hit. firstOnly stops at the first hit (body, then notes), as the app does.
bool SearchFile(string path, string query, bool firstOnly)
{
    try
    {
        using IWordWindowedDocument document = WordWindowedDocumentOpener.Open(path, policy);
        bool hit = false;
        for (int from = 0; ;)
        {
            var batch = document.Search(query, WordDocumentSearchOptions.Default, from, 2000);
            if (batch.HitBlocks.Length > 0) { hit = true; if (firstOnly) return true; }
            if (batch.ReachedEnd) break;
            from = batch.NextBlock;
        }
        if (document.NoteReferences.Count > 0)
            for (int from = 0; ;)
            {
                var batch = document.SearchNotes(query, WordDocumentSearchOptions.Default, from, 2000);
                if (batch.HitBlocks.Length > 0) { hit = true; if (firstOnly) return true; }
                if (batch.ReachedEnd) break;
                from = batch.NextBlock;
            }
        return hit;
    }
    catch { return false; }
}

(int hits, long firstHitMs) Sequential(string q, bool firstOnly)
{
    var sw = Stopwatch.StartNew(); int hits = 0; long first = -1;
    foreach (string f in ListFiles()) if (SearchFile(f, q, firstOnly)) { hits++; if (first < 0) first = sw.ElapsedMilliseconds; }
    return (hits, first);
}

(int hits, long firstHitMs) ThreadPoolRun(string q, bool firstOnly, int workers)
{
    var sw = Stopwatch.StartNew(); int hits = 0; long first = -1;
    Parallel.ForEach(ListFiles(), new ParallelOptions { MaxDegreeOfParallelism = workers }, f =>
    {
        if (SearchFile(f, q, firstOnly)) { Interlocked.Increment(ref hits); Interlocked.CompareExchange(ref first, sw.ElapsedMilliseconds, -1); }
    });
    return (hits, first);
}

// The app's shape: the listing feeds a bounded queue while dedicated threads search.
(int hits, long firstHitMs) ProducerConsumer(string q, bool firstOnly, int workers, ThreadPriority priority)
{
    var sw = Stopwatch.StartNew(); int hits = 0; long first = -1;
    using var queue = new BlockingCollection<string>(512);
    var threads = Enumerable.Range(0, workers).Select(_ => new Thread(() =>
    {
        foreach (string f in queue.GetConsumingEnumerable())
            if (SearchFile(f, q, firstOnly)) { Interlocked.Increment(ref hits); Interlocked.CompareExchange(ref first, sw.ElapsedMilliseconds, -1); }
    }) { IsBackground = true, Priority = priority }).ToList();
    threads.ForEach(t => t.Start());
    foreach (string f in Directory.EnumerateFiles(folder, "*", walk)) if (IsSearchable(f)) queue.Add(f);
    queue.CompleteAdding();
    threads.ForEach(t => t.Join());
    return (hits, first);
}

// Opening only (no search): how much of a file's time is the open, not the search.
(int hits, long firstHitMs) OpenOnly(int workers)
{
    Parallel.ForEach(ListFiles(), new ParallelOptions { MaxDegreeOfParallelism = workers }, f =>
    {
        try { using IWordWindowedDocument document = WordWindowedDocumentOpener.Open(f, policy); } catch { }
    });
    return (0, -1);
}

var variants = new List<(string name, Func<string, bool, (int, long)> run)> { ("sequential", (q, fo) => Sequential(q, fo)) };
int appWorkers = Math.Max(2, cores * 2);
if (!coreOnly)
    foreach (int w in new[] { 2, 4, cores - 1, cores, cores * 2, cores * 4 }.Where(w => w >= 2).Distinct())
    {
        int workers = w;
        variants.Add(($"threadpool x{workers}", (q, fo) => ThreadPoolRun(q, fo, workers)));
        variants.Add(($"producer-consumer x{workers}", (q, fo) => ProducerConsumer(q, fo, workers, ThreadPriority.Normal)));
    }
else
    variants.Add(($"producer-consumer x{cores}", (q, fo) => ProducerConsumer(q, fo, cores, ThreadPriority.Normal)));
variants.Add(($"producer-consumer x{appWorkers} below-normal (app)", (q, fo) => ProducerConsumer(q, fo, appWorkers, ThreadPriority.BelowNormal)));
variants.Add(("open only, sequential", (q, fo) => OpenOnly(1)));
variants.Add(($"open only x{appWorkers}", (q, fo) => OpenOnly(appWorkers)));

var files = ListFiles();
Console.WriteLine($"{files.Count} files, {files.Sum(f => new FileInfo(f).Length) / (1 << 20)} MB, {cores} cores, {runs} warm runs per variant");

var sw0 = Stopwatch.StartNew();
var cold = ProducerConsumer("the", false, appWorkers, ThreadPriority.Normal);
Console.WriteLine($"COLD first pass (producer-consumer x{appWorkers}, whole file): {sw0.ElapsedMilliseconds} ms, {cold.Item1} files with hits");

var results = new Dictionary<string, List<(long total, long first)>>();
foreach ((string q, string qName) in new[] { ("the", "common"), ("qqzzqqxx", "absent") })
    foreach (bool firstOnly in new[] { true, false })
    {
        if (qName == "absent" && firstOnly) continue;   // no hit: both read the whole file
        if (coreOnly && !(qName == "common" && firstOnly)) continue;   // the app's case only
        for (int r = 0; r < runs; r++)
            foreach (var (name, run) in variants)
            {
                string key = $"{qName} | {(firstOnly ? "first hit" : "whole file")} | {name}";
                var sw = Stopwatch.StartNew();
                var (hits, first) = run(q, firstOnly);
                long ms = sw.ElapsedMilliseconds;
                if (!results.TryGetValue(key, out var list)) results[key] = list = new();
                list.Add((ms, first));
                Console.WriteLine($"  run {r + 1}: {key}: {ms} ms (hits {hits}, first hit {first} ms)");
            }
    }

Console.WriteLine();
Console.WriteLine("=== SUMMARY: median of the warm runs (lower = better) ===");
foreach (var group in results.GroupBy(kv => kv.Key[..kv.Key.LastIndexOf('|')]))
{
    Console.WriteLine(group.Key.Trim(' ', '|'));
    foreach (var kv in group.OrderBy(kv => Median(kv.Value.Select(v => v.total))))
        Console.WriteLine($"   {Median(kv.Value.Select(v => v.total)),7} ms   first hit {Median(kv.Value.Select(v => v.first)),5} ms   {kv.Key[(kv.Key.LastIndexOf('|') + 2)..]}");
}

static long Median(IEnumerable<long> values) { var s = values.OrderBy(v => v).ToList(); return s[s.Count / 2]; }
