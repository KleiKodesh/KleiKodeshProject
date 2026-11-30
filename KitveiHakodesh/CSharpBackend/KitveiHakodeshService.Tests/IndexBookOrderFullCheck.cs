using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// The full-text index built in one book order over a FULL library (GitHub Actions, one job per
/// order): the build time, every book laid out once, results streaming in index order, title and
/// author orders really sorted, a resumed search continuing exactly where it stopped, the in-book
/// search unchanged, and per query a hash of the hit SET - the same in every order, which the
/// workflow's compare step checks across the order jobs. Fails on any broken check.
/// Run: --index-order-full --db &lt;seforim.db&gt; --order &lt;order&gt; --index &lt;dir&gt; --out &lt;file&gt;
/// </summary>
internal static class IndexBookOrderFullCheck
{
    /// <summary>Common words and phrases (many books, many hits) and a rarer one.</summary>
    private static readonly string[] Queries =
    {
        "שבת", "אברהם", "ויאמר משה", "תפילין", "קידוש השם", "בית המקדש", "ירושלים", "מצות עשה",
    };

    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    public static int Run(string db, string order, string indexDir, string outFile)
    {
        _failures = 0;
        order = SeforimDbFtsBookOrder.Normalize(order);
        Console.WriteLine($"index-order-full: order={order} db={db}");
        var report = new List<string> { "order=" + order };

        // ── Layout ──
        IReadOnlyList<(long BlockId, long Count)> blocks;
        long documents;
        var sw = Stopwatch.StartNew();
        using (var corpus = new SeforimDbFtsCorpus(db, order))
        {
            blocks = corpus.BlocksInResultOrder();
            documents = corpus.CountDocuments();
        }
        Console.WriteLine($"  layout: {blocks.Count} blocks, {sw.ElapsedMilliseconds} ms");
        Check(blocks.Select(b => b.BlockId).Distinct().Count() == blocks.Count, "every block once");
        Check(blocks.Sum(b => b.Count) == documents, $"blocks cover every line ({documents})");
        var blockRank = new Dictionary<long, int>(blocks.Count);
        for (int i = 0; i < blocks.Count; i++) blockRank[blocks[i].BlockId] = i;
        var visible = new SeforimDbQueries(db).OrderBooks(
            blocks.Where(b => !SeforimDbNoteIds.IsVirtual(b.BlockId)).Select(b => (int)b.BlockId).ToList(), order);
        var hiddenCount = blocks.Count(b => !SeforimDbNoteIds.IsVirtual(b.BlockId)) - visible.Count;
        Console.WriteLine($"  books the sort lists: {visible.Count}, appended at the end (hidden shelf): {hiddenCount}");
        if (order != SeforimDbFtsBookOrder.Catalog)
        {
            var laidOut = blocks.Where(b => !SeforimDbNoteIds.IsVirtual(b.BlockId)).Take(visible.Count).Select(b => (int)b.BlockId).ToList();
            Check(laidOut.SequenceEqual(visible), "index book order = the page's sort (OrderBooks)");
        }

        // ── Build ──
        if (Directory.Exists(indexDir)) Directory.Delete(indexDir, true);
        sw.Restart();
        using var engine = new SeforimDbFtsEngine(indexDir, db, order);
        var indexer = new SeforimDbFtsIndexer(indexDir, db, order);
        indexer.Prepare();
        int lastPct = -1;
        bool built = indexer.Build(engine, onProgress: (done, total) =>
        {
            int pct = total > 0 ? (int)(done * 100 / total) : 0;
            if (pct / 10 != lastPct / 10) { lastPct = pct; Console.WriteLine($"  build {pct}% ({sw.Elapsed:mm\\:ss})"); }
        });
        Check(built, $"build ({sw.Elapsed:mm\\:ss})");
        report.Add($"build={sw.Elapsed.TotalSeconds:F0}s");
        Check(indexer.WhyIndexIsStale() == null, "index current after the build");
        string stamp = File.ReadAllText(Path.Combine(indexDir, "fts.ver"));
        Check(order == SeforimDbFtsBookOrder.Catalog ? !stamp.Contains("|order=") : stamp.Contains("|order=" + order), "stamp carries the order");

        var titles = new Dictionary<int, BookSummaryRow>();
        foreach (var row in new SeforimDbQueries(db).GetBookSummaries(visible)) titles[row.Id] = row;

        // ── Queries ──
        foreach (string query in Queries)
        {
            sw.Restart();
            long firstMs = -1;
            var hits = new List<FtsHit>();
            foreach (var batch in new SeforimDbFtsSearcher().SearchInBatches(engine, query, 10, false, 5, new FtsTermTable()))
            {
                if (firstMs < 0 && batch.Hits.Count > 0) firstMs = sw.ElapsedMilliseconds;
                hits.AddRange(batch.Hits);
            }
            long totalMs = sw.ElapsedMilliseconds;

            bool inIndexOrder = true;
            int prev = -1;
            foreach (var h in hits)
            {
                int r = blockRank.TryGetValue(h.BookId, out int rr) ? rr : int.MaxValue;
                if (r < prev) { inIndexOrder = false; break; }
                prev = r;
            }
            Check(inIndexOrder, $"'{query}': {hits.Count} hits stream in index order (first {firstMs} ms, all {totalMs} ms)");

            // Title / author orders, read off the stream itself.
            var streamBooks = new List<int>();
            foreach (var h in hits)
            {
                long src = SeforimDbNoteIds.TryDecodeBook(h.BookId, out long s) ? s : h.BookId;
                if (streamBooks.Count == 0 || streamBooks[^1] != (int)src) streamBooks.Add((int)src);
            }
            if (order == SeforimDbQueries.BookOrderTitle) Check(IsSorted(streamBooks, titles, r => r.Title), $"'{query}': books by title");
            if (order == SeforimDbQueries.BookOrderAuthor) Check(IsSorted(streamBooks.Where(b => titles.TryGetValue(b, out var r) && r.Authors.Length > 0).ToList(), titles, r => r.Authors), $"'{query}': books by author");

            string set = Hash(hits.Select(h => h.LineId).OrderBy(x => x));
            report.Add($"set|{query}|{hits.Count}|{set}");
            report.Add($"time|{query}|first={firstMs}|all={totalMs}");

            // A resumed search continues exactly after the line it stopped at.
            if (hits.Count > 10)
            {
                int cut = hits.Count / 2;
                long? position = engine.PositionOfLine(hits[cut - 1].LineId);
                var rest = new List<long>();
                if (position is long p)
                    foreach (var batch in new SeforimDbFtsSearcher().SearchInBatches(engine, query, 10, false, 5, new FtsTermTable(), afterPosition: p))
                        rest.AddRange(batch.Hits.Select(h => h.LineId));
                Check(rest.SequenceEqual(hits.Skip(cut).Select(h => h.LineId)), $"'{query}': resume after hit {cut} continues exactly");
            }

            // In-book search over one book (the lowest id among the hits, so every order picks
            // the same one): the same answer whatever the order.
            var firstReal = hits.Where(h => !SeforimDbNoteIds.IsVirtual(h.BookId)).OrderBy(h => h.BookId).FirstOrDefault();
            if (firstReal != null)
            {
                string word = query.Split(' ')[0];
                var inBook = engine.SubstringCandidates(word, new[] { ((int)firstReal.BookId, 0, int.MaxValue) });
                report.Add($"inbook|{query}|{firstReal.BookId}|{(inBook == null ? "null" : Hash(inBook.Select(c => c.LineId).OrderBy(x => x)))}");
            }
        }

        File.WriteAllLines(outFile, report);
        Console.WriteLine(_failures == 0 ? "index-order-full: PASS" : $"index-order-full: {_failures} FAILURES");
        return _failures;
    }

    private static bool IsSorted(List<int> books, Dictionary<int, BookSummaryRow> rows, Func<BookSummaryRow, string> key)
    {
        string? prev = null;
        foreach (int b in books)
        {
            if (!rows.TryGetValue(b, out var row)) continue;   // hidden shelf: laid out at the end
            string k = key(row);
            if (prev != null && string.CompareOrdinal(prev, k) > 0)
            {
                Console.WriteLine($"         out of order: book {b} after a later key");
                return false;
            }
            prev = k;
        }
        return true;
    }

    private static string Hash(IEnumerable<long> ids)
    {
        using var sha = SHA256.Create();
        var sb = new StringBuilder();
        foreach (long id in ids) sb.Append(id).Append(',');
        return Convert.ToHexString(sha.ComputeHash(Encoding.ASCII.GetBytes(sb.ToString())))[..16];
    }
}
