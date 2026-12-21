using System.Diagnostics;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.Core.SemanticSearch;
using KitveiHakodesh.Semantic.ChunkKeys;
using KitveiHakodesh.Semantic.Otzaria;

/// <summary>
/// C# port part 3(c) on Otzaria's real set as the app installed it (CI: job otzaria): the same query vectors
/// searched through the app's Rust path (the full-text index's chunk keys, <c>OtzariaSemanticSearch</c>) and the
/// C# <see cref="OtzariaLineSearcher"/> (the chunk-key store built from seforim.db): identical hits (line, book,
/// score, chunk), order and counts, unfiltered and under book filters, at several k; timings side by side.
/// </summary>
static class ResolverParityCheck
{
    public static int Run(SeforimDbFtsIndexCoordinator fts, string dbPath, OtzariaSemanticModel model, string queriesFile,
        string storePath)
    {
        int failures = 0;
        void Fail(string what) { failures++; Console.WriteLine("FAIL resolver parity: " + what); }
        var sw = Stopwatch.StartNew();
        using var corpus = new SeforimDbFtsCorpus(dbPath);
        var books = new List<long>();
        foreach (var (block, _) in corpus.BlocksInResultOrder())
            if (!KitveiHakodesh.Core.SeforimDb.SeforimDbNoteIds.TryDecodeBook(block, out _)) books.Add(block);
        IReadOnlyList<ChunkKeyRow> Rows(long book) =>
            (corpus.SemanticRowsOfBook(book) ?? []).Select(r => new ChunkKeyRow(r.LineId, r.Content,
                r.Notes.Select(n => new ChunkKeyNote(n.LineIndex, n.CharPos, n.HasMarker, n.Body)).ToList())).ToList();
        var library = new ChunkKeyParityCheck.Library(books, Rows);
        var info = new FileInfo(dbPath);
        string identity = $"{info.Length}:{info.LastWriteTimeUtc.Ticks}";
        ChunkKeyStore.Build(storePath, identity, library);
        using var store = ChunkKeyStore.Open(storePath, identity) ?? throw new InvalidOperationException("store did not open");
        Console.WriteLine($"resolver parity: chunk-key store built, {store.BookCount} books ({sw.Elapsed.TotalMinutes:F1} min)");

        string vectorsDir = OtzariaSemanticPack.VectorsDir(dbPath);
        using var set = VectorSet.Open(vectorsDir);
        OtzariaLineSearcher searcher;
        try { searcher = new OtzariaLineSearcher(set, store, library); }
        catch (NotSupportedException e)
        {
            Fail($"{model.Name}: {e.Message}");
            return failures;
        }
        using var embedder = SemanticQueryModel.Open(OtzariaSemanticPack.ModelDir(dbPath, model), model.GraphFileName);
        var queries = File.ReadAllLines(queriesFile).Where(q => q.Trim().Length > 0).Take(20).ToList();
        var random = new Random(11);
        int cases = 0, hitsCompared = 0;
        var rustMs = new List<double>();
        var csMs = new List<double>();
        foreach (string q in queries)
        {
            float[] vector = embedder.Embed(q);
            var asked = new List<(int K, long[]? Books)> { (150, null), (10, null) };
            var first = Rust(fts, vectorsDir, vector, 150, null, out _, out _);
            var some = first.Select(h => h.BookId).Distinct().Take(3).ToList();
            some.Add(books[random.Next(books.Count)]);
            asked.Add((150, [.. some]));
            asked.Add((50, [books[random.Next(books.Count)]]));
            foreach (var (k, filter) in asked)
            {
                cases++;
                var t = Stopwatch.StartNew();
                var rust = Rust(fts, vectorsDir, vector, k, filter, out long vectors, out long unmapped);
                rustMs.Add(t.Elapsed.TotalMilliseconds);
                t.Restart();
                var cs = searcher.Search(vector, new OtzariaLineSearch { K = k, Books = filter });
                csMs.Add(t.Elapsed.TotalMilliseconds);
                string what = $"query \"{q}\" k {k} books {(filter == null ? "all" : string.Join(",", filter))}";
                if ((long)cs.Vectors != vectors || (long)cs.Unmapped != unmapped)
                    Fail($"{what}: counts vectors {cs.Vectors} / {vectors}, unmapped {cs.Unmapped} / {unmapped}");
                if (cs.Hits.Count != rust.Count) Fail($"{what}: {cs.Hits.Count} hits, Rust {rust.Count}");
                for (int i = 0; i < Math.Min(cs.Hits.Count, rust.Count); i++)
                {
                    var a = cs.Hits[i];
                    var b = rust[i];
                    hitsCompared++;
                    if (a.LineId != b.LineId || a.BookId != b.BookId || a.Score != (float)b.Score || a.Chunk != b.Chunk)
                    {
                        Fail($"{what}: hit {i} C# ({a.LineId}, {a.BookId}, {a.Score:R}, {a.Chunk}) Rust ({b.LineId}, {b.BookId}, {(float)b.Score:R}, {b.Chunk})");
                        break;
                    }
                }
            }
        }
        static string Median(List<double> v) { var s = v.OrderBy(x => x).ToList(); return s.Count == 0 ? "-" : $"{s[s.Count / 2]:F1} ms (slowest {s[^1]:F1})"; }
        Console.WriteLine($"resolver parity: {cases} searches, {hitsCompared} hits compared, passes over the store {searcher.Passes}");
        Console.WriteLine($"resolver parity time: Rust median {Median(rustMs)}, C# median {Median(csMs)}");
        Console.WriteLine(failures == 0 ? "resolver parity: identical" : $"resolver parity: {failures} FAILED");
        return failures;
    }

    static IReadOnlyList<SeforimSearch.Engine.OtzariaSemanticHit> Rust(SeforimDbFtsIndexCoordinator fts, string vectorsDir,
        float[] vector, int k, long[]? books, out long vectors, out long unmapped)
    {
        var hits = fts.OtzariaSemanticSearch(vectorsDir, vector, k, books) ?? throw new InvalidOperationException("index not ready");
        var stats = FtsLib.Index.FtsSeforimIndex.LastOtzariaSearchStats;
        vectors = stats?.Vectors ?? -1;
        unmapped = stats?.Unmapped ?? -1;
        return hits;
    }
}
