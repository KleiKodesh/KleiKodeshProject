using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using Microsoft.Data.Sqlite;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// The full-text index built in a chosen book order (SeforimDbFtsBookOrder) on a small synthetic
/// database: results stream in that order, a book's lines stay in reading order, a notes book
/// stays after its source, every book is indexed once, and changing the order makes the index
/// stale. Run: --index-order-selftest
/// </summary>
internal static class IndexBookOrderCheck
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    public static int Run()
    {
        _failures = 0;
        string dir = Path.Combine(Path.GetTempPath(), "index-order-selftest-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            string db = CreateDb(dir);
            // Catalog order: 1 gimel, 2 alef, 3 bet. Titles: alef < bet < gimel.
            // Authors: book 1 'zayin', book 2 none, book 3 'alef'.
            ExpectOrder(dir, db, SeforimDbFtsBookOrder.Catalog, new[] { 1, 2, 3 });
            ExpectOrder(dir, db, "bookName", new[] { 2, 3, 1 });
            ExpectOrder(dir, db, "authorName", new[] { 3, 1, 2 });
            Stamp(dir, db);
            Coordinator(dir, db);
            CompletionWithoutLibrary(dir);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(dir, true); } catch { /* temp */ }
        }
        Console.WriteLine(_failures == 0 ? "index-order selftest: PASS" : $"index-order selftest: {_failures} FAILURES");
        return _failures;
    }

    /// <summary>On a real library, read only: how long each order takes to work out (what a
    /// build adds before its first line), the first books it puts first, and that every book is
    /// laid out once. Builds no index. Run: --index-order-probe &lt;seforim.db&gt;</summary>
    public static int Probe(string db)
    {
        foreach (string order in SeforimDbFtsBookOrder.All)
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            using var corpus = new SeforimDbFtsCorpus(db, order);
            var blocks = corpus.BlocksInResultOrder();
            sw.Stop();
            var ids = blocks.Select(b => b.BlockId).ToList();
            var real = ids.Where(b => !global::KitveiHakodesh.Core.SeforimDb.SeforimDbNoteIds.IsVirtual(b)).Take(6).Select(b => (int)b).ToList();
            var titles = new global::KitveiHakodesh.Core.SeforimDb.SeforimDbQueries(db).GetBookSummaries(real).Select(r => r.Title);
            Console.WriteLine($"{order,-14} {sw.ElapsedMilliseconds,6} ms  blocks={ids.Count} distinct={ids.Distinct().Count()} lines={blocks.Sum(b => b.Count)}");
            Console.WriteLine("               first: " + string.Join(" | ", titles));
        }
        return 0;
    }

    private static void ExpectOrder(string dir, string db, string order, int[] books)
    {
        using (var corpus = new SeforimDbFtsCorpus(db, order))
        {
            var blocks = corpus.BlocksInResultOrder().Select(b => b.BlockId).ToList();
            var real = blocks.Where(b => !global::KitveiHakodesh.Core.SeforimDb.SeforimDbNoteIds.IsVirtual(b)).ToList();
            Check(real.SequenceEqual(books.Select(b => (long)b)), $"{order}: blocks {string.Join(",", real)}");
            long notesOf1 = global::KitveiHakodesh.Core.SeforimDb.SeforimDbNoteIds.EncodeBook(1);
            int at = blocks.IndexOf(notesOf1);
            Check(at > 0 && blocks[at - 1] == 1, $"{order}: notes book follows its source");
            Check(blocks.Distinct().Count() == blocks.Count && blocks.Count == 4, $"{order}: every book once");
        }

        string index = Path.Combine(dir, "index-" + order);
        using var engine = new SeforimDbFtsEngine(index, db, order);
        var indexer = new SeforimDbFtsIndexer(index, db, order);
        indexer.Prepare();
        Check(indexer.Build(engine), $"{order}: build");

        var hits = new List<FtsHit>();
        foreach (var batch in new SeforimDbFtsSearcher().SearchInBatches(engine, "common", 50, false, 5, new FtsTermTable()))
            hits.AddRange(batch.Hits);
        var hitBooks = hits.Select(h => h.BookId).ToList();
        var expected = books.SelectMany(b => new long[] { b, b }).ToList();
        Check(hitBooks.SequenceEqual(expected), $"{order}: hits stream {string.Join(",", hitBooks)}");
        var firstBook = hits.Where(h => h.BookId == books[0]).Select(h => h.LineId).ToList();
        Check(firstBook.SequenceEqual(new long[] { books[0] * 10, books[0] * 10 + 1 }), $"{order}: a book's lines in reading order");
    }

    private static void Stamp(string dir, string db)
    {
        string index = Path.Combine(dir, "index-bookName");
        Check(new SeforimDbFtsIndexer(index, db, "bookName").WhyIndexIsStale() == null, "same order: index current");
        string? why = new SeforimDbFtsIndexer(index, db, "authorName").WhyIndexIsStale();
        Check(why != null && why.Contains("order=authorName"), "other order: index stale (" + why + ")");
        string catalogIndex = Path.Combine(dir, "index-" + SeforimDbFtsBookOrder.Catalog);
        Check(File.ReadAllText(Path.Combine(catalogIndex, "fts.ver")).StartsWith(SeforimDbFtsIndexer.IndexFormatVersion + "|", StringComparison.Ordinal),
              "catalog order keeps the plain stamp (no rebuild of existing indexes)");
    }

    /// <summary>The coordinator: SetBookOrder keeps the order in the index's stamp, rebuilds in it,
    /// reports it on the status, and a restarted coordinator keeps it.</summary>
    private static void Coordinator(string dir, string db)
    {
        string index = Path.Combine(dir, "coordinated");
        static void Log(FtsIndexLogLevel level, string message, Exception? ex) { }
        var c = new SeforimDbFtsIndexCoordinator(db, index, indexIsExternal: false, log: Log);
        Check(WaitReady(c) && c.Status().BookOrder == SeforimDbFtsBookOrder.Catalog, "coordinator: first build in catalog order");
        // the order is kept in the index's own stamp (no file beside it)
        Check(c.SetBookOrder("bookName") == "bookName" && !File.Exists(index + ".order"), "coordinator: order set");
        Check(WaitReady(c) && c.Status().BookOrder == "bookName", "coordinator: rebuilt, status reports the order");
        Check(StreamedBooks(c).SequenceEqual(new long[] { 2, 2, 3, 3, 1, 1 }), "coordinator: search streams in the new order");
        c.Shutdown();

        var restarted = new SeforimDbFtsIndexCoordinator(db, index, indexIsExternal: false, log: Log);
        Check(WaitReady(restarted) && restarted.Status().BookOrder == "bookName", "coordinator: restart keeps the order");
        Check(restarted.SetBookOrder(SeforimDbFtsBookOrder.Catalog) == SeforimDbFtsBookOrder.Catalog && !File.Exists(index + ".order"), "coordinator: back to catalog removes the file");
        Check(WaitReady(restarted) && StreamedBooks(restarted).SequenceEqual(new long[] { 1, 1, 2, 2, 3, 3 }), "coordinator: streams in catalog order again");
        restarted.Shutdown();
    }

    /// <summary>Notebook autocomplete with no library: no words and no exception - none was ever found, and the
    /// library's file gone while its index is ready.</summary>
    private static void CompletionWithoutLibrary(string dir)
    {
        static void Log(FtsIndexLogLevel level, string message, Exception? ex) { }
        void ExpectNone(SeforimDbFtsIndexCoordinator c, string? path, string what)
        {
            try
            {
                var queries = new global::KitveiHakodesh.Core.SeforimDb.SeforimDbQueries(path);
                var answer = c.Complete(new FtsCompleteRequest { EditorId = "a", Text = "common" }, queries, null, CancellationToken.None);
                Check(answer.Words.Count == 0 && answer.Text == "common", what);
            }
            catch (Exception ex) { Check(false, what + ": " + ex.Message); }
        }

        var none = new SeforimDbFtsIndexCoordinator(null, Path.Combine(dir, "no-library-index"), indexIsExternal: false, log: Log);
        ExpectNone(none, null, "autocomplete: no library, nothing offered");
        none.Shutdown();

        string folder = Path.Combine(dir, "gone");
        Directory.CreateDirectory(folder);
        string db = CreateDb(folder);
        var gone = new SeforimDbFtsIndexCoordinator(db, Path.Combine(folder, "index"), indexIsExternal: false, log: Log);
        bool isReady = WaitReady(gone);
        Check(isReady, "autocomplete: index ready");
        if (!isReady) { gone.Shutdown(); return; }   // a build still holds the file: it cannot be moved away
        SqliteConnection.ClearAllPools();
        File.Move(db, db + ".away");
        ExpectNone(gone, db, "autocomplete: library file gone, nothing offered");
        gone.Shutdown();
    }

    private static bool WaitReady(SeforimDbFtsIndexCoordinator c)
    {
        var until = DateTime.UtcNow.AddSeconds(60);
        while (DateTime.UtcNow < until)
        {
            var s = c.Status();
            if (s.IsReady && !s.IsIndexing) return true;
            if (s.Failed) return false;
            Thread.Sleep(100);
        }
        return false;
    }

    private static List<long> StreamedBooks(SeforimDbFtsIndexCoordinator c)
    {
        var r = c.Search("common", 0, 5, false, 5);
        return r.Results.Select(h => h.BookId).ToList();
    }

    internal static string CreateDb(string dir)
    {
        string path = Path.Combine(dir, "order.db");
        using var c = new SqliteConnection("Data Source=" + path + ";Pooling=False");
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = @"
            CREATE TABLE category (id INTEGER PRIMARY KEY, parentId INTEGER, title TEXT, level INTEGER, orderIndex INTEGER);
            CREATE TABLE book (id INTEGER PRIMARY KEY, categoryId INTEGER, title TEXT, orderIndex INTEGER, isBaseBook INTEGER);
            CREATE TABLE author (id INTEGER PRIMARY KEY, name TEXT);
            CREATE TABLE book_author (bookId INTEGER, authorId INTEGER);
            CREATE TABLE line (id INTEGER PRIMARY KEY, bookId INTEGER, lineIndex INTEGER, content TEXT);
            CREATE INDEX idx_line_book_index ON line(bookId, lineIndex);
            CREATE TABLE line_note (lineId INTEGER, noteIndex INTEGER, charPos INTEGER, hasMarker INTEGER, body BLOB,
                                    PRIMARY KEY (lineId, noteIndex));
            CREATE TABLE category_closure (ancestorId INTEGER, descendantId INTEGER, depth INTEGER);
            INSERT INTO category VALUES (1, NULL, 'root', 0, 0);
            INSERT INTO category_closure VALUES (1, 1, 0);
            INSERT INTO book VALUES (1, 1, 'gimel', 1, 0), (2, 1, 'alef', 2, 0), (3, 1, 'bet', 3, 0);
            INSERT INTO author VALUES (1, 'zayin'), (2, 'alef');
            INSERT INTO book_author VALUES (1, 1), (3, 2);
            INSERT INTO line VALUES (10, 1, 0, 'common one'), (11, 1, 1, 'common two'),
                                    (20, 2, 0, 'common three'), (21, 2, 1, 'common four'),
                                    (30, 3, 0, 'common five'), (31, 3, 1, 'common six');
            INSERT INTO line_note VALUES (10, 0, 1, 1, 'notetext');";
        cmd.ExecuteNonQuery();
        return path;
    }
}
