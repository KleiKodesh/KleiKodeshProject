// Builds the catalog index over a seforim.db and prints one BUILD line per run: total time,
// documents, and the per-stage breakdown the indexer records. After the last build it runs a
// fixed set of searches taken from the DB itself (book titles, title + contents heading) and
// prints a hash of each result list: two commits with equal RESULTS lines return the same
// results. No Hebrew is printed (query numbers and hashes only).
// Usage: CatalogIndexBench <seforim.db> <index folder> [runs]
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.SeforimDbCatalog;
using Microsoft.Data.Sqlite;

string dbPath = args[0];
string indexPath = args[1];
int runs = args.Length > 2 ? int.Parse(args[2]) : 2;

Console.WriteLine($"DB {new FileInfo(dbPath).Length / (1024 * 1024)} MB, cores {Environment.ProcessorCount}");
SeforimDbCatalogIndex index = null;
for (int run = 1; run <= runs; run++)
{
    index?.Dispose();
    if (Directory.Exists(indexPath)) Directory.Delete(indexPath, recursive: true);
    Directory.CreateDirectory(indexPath);
    index = new SeforimDbCatalogIndex(indexPath, dbPath);
    var sw = Stopwatch.StartNew();
    int docs = index.BuildAndSwitch("bench");
    sw.Stop();
    long bytes = Directory.EnumerateFiles(indexPath).Sum(f => new FileInfo(f).Length);
    Console.WriteLine($"BUILD run {run}: {sw.Elapsed.TotalSeconds:F1}s, {docs} docs, index {bytes / (1024 * 1024)} MB");
    Console.WriteLine($"STAGES run {run}: {index.LastBuildStages}");
    // Set only when the workflow patched the engine checkout (patch_engine_timing.py).
    var writerType = typeof(SeforimSearch.Engine.DocumentsWriter);
    long Ticks(string name) => (long)(writerType.GetField(name)?.GetValue(null) ?? 0L);
    double Sec(long t) => t / (double)Stopwatch.Frequency;
    Console.WriteLine($"ENGINE run {run}: C# serialization {Sec(Ticks("BenchSerializeTicks")):F1}s, native add {Sec(Ticks("BenchNativeTicks")):F1}s, wire {Ticks("BenchWireBytes") / (1024 * 1024)} MB");
    foreach (var f in new[] { "BenchSerializeTicks", "BenchNativeTicks", "BenchWireBytes" }) writerType.GetField(f)?.SetValue(null, 0L);
    // SHA-256 of every byte sent to the engine: equal hashes = identical documents.
    if (writerType.GetField("BenchWireHash")?.GetValue(null) is IncrementalHash hash)
        Console.WriteLine($"WIREHASH run {run}: {Convert.ToHexString(hash.GetHashAndReset())}");
    // Set only by patch_engine_deep_timing.py: time spent interning strings in DocumentBatch.
    var batchType = typeof(SeforimSearch.Engine.DocumentBatch);
    if (batchType.GetField("BenchStringIdTicks") is { } internTicks && batchType.GetField("BenchStringIdCalls") is { } internCalls)
    {
        Console.WriteLine($"INTERN run {run}: {Sec((long)internTicks.GetValue(null)!):F1}s in {(long)internCalls.GetValue(null)!} string lookups");
        internTicks.SetValue(null, 0L);
        internCalls.SetValue(null, 0L);
    }
}

// ── Result sets ────────────────────────────────────────────────────────────────
var queries = new List<string>();
using (var db = new SqliteConnection($"Data Source={dbPath};Mode=ReadOnly"))
{
    db.Open();
    var titles = new List<(int Id, string Title)>();
    using (var cmd = db.CreateCommand())
    {
        cmd.CommandText = "SELECT id, title FROM book ORDER BY id";
        using var r = cmd.ExecuteReader();
        while (r.Read()) titles.Add((r.GetInt32(0), r.GetString(1)));
    }
    var titleById = titles.ToDictionary(t => t.Id, t => t.Title);
    for (int i = 0; i < titles.Count; i += 40)
    {
        queries.Add(titles[i].Title);
        queries.Add(titles[i].Title.Split(' ', StringSplitOptions.RemoveEmptyEntries)[0]);
    }
    using (var cmd = db.CreateCommand())
    {
        cmd.CommandText = "SELECT te.bookId, tt.text FROM tocEntry te JOIN tocText tt ON tt.id = te.textId WHERE te.id % 3001 = 0 ORDER BY te.id";
        using var r = cmd.ExecuteReader();
        while (r.Read())
            if (titleById.TryGetValue(r.GetInt32(0), out var title))
                queries.Add(title.Split(' ', StringSplitOptions.RemoveEmptyEntries)[0] + " " + r.GetString(1));
    }
}

using var all = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
long totalHits = 0;
for (int q = 0; q < queries.Count; q++)
{
    var hits = index.Search(queries[q]);
    var sb = new StringBuilder();
    foreach (var h in hits)
        sb.Append(h.BookId).Append('|').Append(h.LineIndex).Append('|').Append(h.Level).Append('|')
          .Append(h.TreeOrder).Append('|').Append(h.StructureId).Append('|').Append(h.FullTocPath).Append('\n');
    byte[] list = Encoding.UTF8.GetBytes(sb.ToString());
    all.AppendData(list);
    totalHits += hits.Count;
    Console.WriteLine($"RESULT q{q}: {hits.Count} hits {Convert.ToHexString(SHA256.HashData(list))[..16]}");
}
Console.WriteLine($"RESULTS {queries.Count} queries, {totalHits} hits, all {Convert.ToHexString(all.GetHashAndReset())}");

// ── The book view's TOC panel search: one book, the 20 biggest TOCs ───────────────
var bigBooks = new List<int>();
using (var db = new SqliteConnection($"Data Source={dbPath};Mode=ReadOnly"))
{
    db.Open();
    using var cmd = db.CreateCommand();
    cmd.CommandText = "SELECT bookId FROM tocEntry GROUP BY bookId ORDER BY COUNT(*) DESC LIMIT 20";
    using var r = cmd.ExecuteReader();
    while (r.Read()) bigBooks.Add(r.GetInt32(0));
}
index.SearchInBook("פרק", bigBooks[0]); // warm-up
double worstInBook = 0;
foreach (var book in bigBooks)
    foreach (var q in new[] { "א", "פרק", "הלכות שבת", "סימן ק", "פרק ג משנה ב" })
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        var hits = index.SearchInBook(q, book);
        double ms = sw.Elapsed.TotalMilliseconds;
        worstInBook = Math.Max(worstInBook, ms);
        Console.WriteLine($"INBOOK book {book} q '{q}': {hits.Count} hits {ms:F1} ms");
    }
Console.WriteLine($"INBOOK worst {worstInBook:F1} ms");

// ── Old TOC search (BookTocView.Search over the whole TOC) vs the catalog one-book search ──
var seforim = new KitveiHakodesh.Core.SeforimDb.SeforimDbQueries(dbPath);
var rnd = new Random(7);
int qTotal = 0, same = 0, bothEmpty = 0, oldOnlyAny = 0, newOnlyAny = 0, newEmptyOldNot = 0, oldEmptyNewNot = 0;
long sumOld = 0, sumNew = 0, sumCommon = 0;
foreach (var book in bigBooks)
{
    var whole = seforim.GetBookTocView(book, null);
    var lazy = seforim.GetBookTocLazyView(book, null);
    var texts = whole.Main.RowsInLineRange(0, int.MaxValue).Select(n => n.Text?.Trim() ?? "").Where(t => t.Length > 0).ToList();
    var qs = new List<string> { "א", "פרק", "סימן ק", "הלכות שבת" };
    for (int i = 0; i < 4 && texts.Count > 0; i++)
    {
        var t = texts[rnd.Next(texts.Count)];
        var words = t.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        qs.Add(t);
        qs.Add(words[0]);
        if (words.Length > 1) qs.Add(words[0] + " " + words[1][..Math.Min(2, words[1].Length)]);
    }
    foreach (var q in qs.Distinct())
    {
        var oldHits = whole.Search(q, 100);
        var oldSet = oldHits.Select(h => (h.Pane, h.Node.Id)).ToHashSet();
        var newList = new List<((int, long) Key, string Path)>();
        var seen = new HashSet<(int, long)>();
        foreach (var h in index.SearchInBook(q, book))
        {
            if (h.Level == 0) continue;
            string last = h.TocPath; int cut = last.LastIndexOf(" / ", StringComparison.Ordinal);
            if (cut >= 0) last = last[(cut + 3)..];
            if (lazy.EntryForSearchHit(h.StructureId, h.LineIndex, last.Trim()) is not { } e) continue;
            if (!seen.Add((e.Pane, e.Node.Id))) continue;
            newList.Add(((e.Pane, e.Node.Id), h.TocPath));
            if (newList.Count >= 100) break;
        }
        var newSet = newList.Select(x => x.Key).ToHashSet();
        int common = oldSet.Count(newSet.Contains);
        qTotal++; sumOld += oldSet.Count; sumNew += newSet.Count; sumCommon += common;
        if (oldSet.Count == 0 && newSet.Count == 0) bothEmpty++;
        else if (oldSet.SetEquals(newSet)) same++;
        if (oldSet.Count > common) oldOnlyAny++;
        if (newSet.Count > common) newOnlyAny++;
        if (newSet.Count == 0 && oldSet.Count > 0) newEmptyOldNot++;
        if (oldSet.Count == 0 && newSet.Count > 0) oldEmptyNewNot++;
        string ex(IEnumerable<string> xs) => string.Join(" | ", xs.Take(2).Select(x => x.Length > 60 ? x[..60] : x));
        var onlyOld = oldHits.Where(h => !newSet.Contains((h.Pane, h.Node.Id))).Select(h => h.Path);
        var onlyNew = newList.Where(x => !oldSet.Contains(x.Key)).Select(x => x.Path);
        Console.WriteLine($"CMP book {book} q '{q}': old {oldSet.Count} new {newSet.Count} common {common}; only-old: {ex(onlyOld)}; only-new: {ex(onlyNew)}");
    }
}
Console.WriteLine($"CMPSUM {qTotal} queries: identical sets {same}, both empty {bothEmpty}, old has rows new lacks {oldOnlyAny}, new has rows old lacks {newOnlyAny}, new empty but old not {newEmptyOldNot}, old empty but new not {oldEmptyNewNot}; rows old {sumOld} new {sumNew} common {sumCommon}");
index.Dispose();
