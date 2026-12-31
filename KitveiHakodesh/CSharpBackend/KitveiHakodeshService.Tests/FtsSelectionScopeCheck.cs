using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using Microsoft.Data.Sqlite;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// The search filter run inside FTS5 (SeforimDbFtsSelectionScope): on a small synthetic library
/// (root > A [books 1, 2], root > B [book 3]; book 1 has a footnote), each kind of rule returns
/// exactly the books FilterBooksBySelection keeps - and a footnote follows its book.
/// Run: --fts-scope-selftest
/// </summary>
internal static class FtsSelectionScopeCheck
{
    private static int _failures;

    public static int Run()
    {
        _failures = 0;
        string dir = Path.Combine(AppContext.BaseDirectory, "test-work", "fts-scope-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            string db = CreateDb(dir);
            string index = Path.Combine(dir, "index");
            using var engine = new SeforimDbFtsEngine(index, db, SeforimDbFtsBookOrder.Catalog);
            var indexer = new SeforimDbFtsIndexer(index, db, SeforimDbFtsBookOrder.Catalog);
            indexer.Prepare();
            Check(indexer.Build(engine), "build");
            var queries = new SeforimDbQueries(db);
            long notes1 = SeforimDbNoteIds.EncodeBook(1);

            Expect(engine, queries, "no rules", new BookSelectionRule[0], 1, notes1, 2, 3);
            Expect(engine, queries, "A unchecked", new[] { Cat(2, false) }, 3);
            Expect(engine, queries, "only A", new[] { Cat(-1, false), Cat(2, true) }, 1, notes1, 2);
            Expect(engine, queries, "only A minus book 1", new[] { Cat(-1, false), Cat(2, true), Book(1, false) }, 2);
            Expect(engine, queries, "only book 1 (with its note)", new[] { Cat(-1, false), Book(1, true) }, 1, notes1);
            Expect(engine, queries, "A unchecked, book 2 back", new[] { Cat(2, false), Book(2, true) }, 2, 3);
            Expect(engine, queries, "nothing", new[] { Cat(-1, false) });
            Expect(engine, queries, "@ books 2,3", new BookSelectionRule[0], new[] { 2, 3 }, 2, 3);
            Expect(engine, queries, "@ book 1 (with its note) inside A", new[] { Cat(3, false) }, new[] { 1, 3 }, 1, notes1);
            Expect(engine, queries, "@ no book", new BookSelectionRule[0], new int[0]);

            // The '@' suggestions' category titles (issue 438).
            ExpectTitles(queries, "category prefix", "ro", 10, "root");
            ExpectTitles(queries, "a title used twice comes once, the higher category first", "S", 10, "Same", "Sub");
            ExpectTitles(queries, "at most the limit", "S", 1, "Same");
            ExpectTitles(queries, "a category without books is left out", "Empty", 10);
            ExpectTitles(queries, "the hidden shelf and what is under it are left out", "אודות", 10);
            ExpectTitles(queries, "under the hidden shelf", "Under", 10);
            ExpectTitles(queries, "nothing typed", "", 10);

            // Widened filter: only the books not searched before.
            var delta = SeforimDbFtsSelectionScope.FromSelection(queries, null, null) ?? global::FtsLib.FtsScope.Everything();
            delta.Without.Add(SeforimDbFtsSelectionScope.FromSelection(queries, new[] { Cat(-1, false), Cat(2, true) }, null));
            ExpectScope(engine, "whole library minus A (searched)", delta, null, 3);
            var nothingNew = global::FtsLib.FtsScope.Everything();
            nothingNew.Without.Add(global::FtsLib.FtsScope.Everything());
            ExpectScope(engine, "everything already searched", nothingNew, null);

            // Loosened settings: held positions are skipped.
            var all = Hits(engine, null, null);
            var bits = new byte[1 + all.Max(h => h.IndexPosition) / 8];
            foreach (var h in all.Where(h => h.BookId == 1)) bits[h.IndexPosition >> 3] |= (byte)(1 << (int)(h.IndexPosition & 7));
            Check(all.All(h => h.IndexPosition > 0), "every hit has its index position");
            ExpectScope(engine, "book 1 held, skipped", null, new global::FtsLib.FtsPositionSet(bits), notes1, 2, 3);

            // Held lines marked with the search's matcher under another context, no search.
            var marked = Marked(engine, "common", 10, 20, 30);
            Check(marked.Select(h => h.LineId).SequenceEqual(new long[] { 10, 20, 30 }) && marked.All(h => h.SnippetMarks.Length > 0),
                  "mark lines: all three, with marks");
            Check(Marked(engine, "five", 10, 20).Count == 0, "mark lines: lines that do not match are absent");

            Check(queries.IsSelectionWithin(new[] { Cat(3, false) }.ToList(), new List<BookSelectionRule>()), "narrowing from everything");
            Check(queries.IsSelectionWithin(new[] { Cat(-1, false), Book(2, true) }.ToList(), new[] { Cat(3, false) }.ToList()), "book 2 within A");
            Check(!queries.IsSelectionWithin(new List<BookSelectionRule>(), new[] { Cat(3, false) }.ToList()), "everything is not within A");
            Check(!queries.IsSelectionWithin(new[] { Cat(2, false) }.ToList(), new[] { Cat(3, false) }.ToList()), "B is not within A");
            List<BookSelectionRule> onlyA = new() { Cat(-1, false), Cat(2, true) }, onlyB = new() { Cat(-1, false), Cat(3, true) };
            Check(queries.IsSelectionWithin(new List<BookSelectionRule>(), new List<int> { 2 }, new() { (onlyA, null) }), "@ book 2 within A");
            Check(!queries.IsSelectionWithin(new List<BookSelectionRule>(), new List<int> { 3 }, new() { (onlyA, null) }), "@ book 3 not within A");
            Check(queries.IsSelectionWithin(new List<BookSelectionRule>(), null, new() { (onlyA, null), (onlyB, null) }), "everything within A + B");
            Check(!queries.IsSelectionWithin(onlyB, null, new() { (null, new List<int> { 1, 2 }) }), "B not within @ books 1,2");
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(dir, true); } catch { /* test folder */ }
        }
        Console.WriteLine(_failures == 0 ? "fts-scope selftest: PASS" : $"fts-scope selftest: {_failures} FAILURES");
        return _failures;
    }

    private static void ExpectTitles(SeforimDbQueries queries, string what, string prefix, int limit, params string[] titles)
    {
        var got = queries.FindCatalogCategoryTitles(prefix, limit);
        Check(got.SequenceEqual(titles), $"{what}: {string.Join(",", got)} (want {string.Join(",", titles)})");
    }

    private static BookSelectionRule Cat(int id, bool on) => new() { CategoryId = id, Checked = on };
    private static BookSelectionRule Book(int id, bool on) => new() { BookId = id, Checked = on };

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    private static void Expect(SeforimDbFtsEngine engine, SeforimDbQueries queries, string what,
                               BookSelectionRule[] rules, params long[] books) =>
        Expect(engine, queries, what, rules, null, books);

    private static void Expect(SeforimDbFtsEngine engine, SeforimDbQueries queries, string what,
                               BookSelectionRule[] rules, int[]? atBookIds, params long[] books)
    {
        var scope = SeforimDbFtsSelectionScope.FromSelection(queries, rules, atBookIds);
        var hits = new List<FtsHit>();
        foreach (var batch in new SeforimDbFtsSearcher().SearchInBatches(engine, "common", 50, false, 5, new FtsTermTable(), scope: scope))
            hits.AddRange(batch.Hits);
        var got = hits.Select(h => h.BookId).Distinct().ToList();
        Check(got.SequenceEqual(books), $"{what}: books {string.Join(",", got)} (want {string.Join(",", books)})");
    }

    private static List<FtsHit> Marked(SeforimDbFtsEngine engine, string query, params long[] lineIds)
    {
        byte[]? matcher = null;
        foreach (var _ in new SeforimDbFtsSearcher().SearchInBatches(engine, query, 50, false, 5, new FtsTermTable(), onSnapshot: s => matcher = s.Matcher)) { }
        using var marker = new SeforimDbFtsMarker(matcher!, 2);
        using var corpus = engine.OpenCorpus();
        return marker.Mark(corpus, lineIds, new FtsTermTable()).Hits;
    }

    private static List<FtsHit> Hits(SeforimDbFtsEngine engine, global::FtsLib.FtsScope? scope, global::FtsLib.FtsPositionSet? skip)
    {
        var hits = new List<FtsHit>();
        foreach (var batch in new SeforimDbFtsSearcher().SearchInBatches(engine, "common", 50, false, 5, new FtsTermTable(), scope: scope, skipPositions: skip))
            hits.AddRange(batch.Hits);
        return hits;
    }

    private static void ExpectScope(SeforimDbFtsEngine engine, string what, global::FtsLib.FtsScope? scope, global::FtsLib.FtsPositionSet? skip, params long[] books)
    {
        var got = Hits(engine, scope, skip).Select(h => h.BookId).Distinct().ToList();
        Check(got.SequenceEqual(books), $"{what}: books {string.Join(",", got)} (want {string.Join(",", books)})");
    }

    private static string CreateDb(string dir)
    {
        string path = Path.Combine(dir, "scope.db");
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
            INSERT INTO category VALUES (1, NULL, 'root', 0, 0), (2, 1, 'A', 1, 1), (3, 1, 'B', 1, 2),
                                        (4, 2, 'Same', 2, 1), (5, 3, 'Sub', 2, 1), (6, 5, 'Same', 3, 1), (9, 2, 'Empty', 2, 2),
                                        (7, NULL, 'אודות', 0, 9), (8, 7, 'Under', 1, 1);
            INSERT INTO category_closure VALUES (1, 1, 0), (2, 2, 0), (3, 3, 0), (1, 2, 1), (1, 3, 1),
                                        (4, 4, 0), (2, 4, 1), (1, 4, 2), (5, 5, 0), (3, 5, 1), (1, 5, 2),
                                        (6, 6, 0), (5, 6, 1), (3, 6, 2), (1, 6, 3), (9, 9, 0), (2, 9, 1), (1, 9, 2),
                                        (7, 7, 0), (8, 8, 0), (7, 8, 1);
            INSERT INTO book VALUES (1, 2, 'one', 1, 0), (2, 2, 'two', 2, 0), (3, 3, 'three', 3, 0),
                                    (4, 4, 'no lines a', 4, 0), (6, 6, 'no lines b', 6, 0), (8, 8, 'no lines c', 8, 0);
            INSERT INTO line VALUES (10, 1, 0, 'common one'), (11, 1, 1, 'common two'),
                                    (20, 2, 0, 'common three'), (30, 3, 0, 'common five');
            INSERT INTO line_note VALUES (10, 0, 1, 1, 'common note');";
        cmd.ExecuteNonQuery();
        return path;
    }
}
