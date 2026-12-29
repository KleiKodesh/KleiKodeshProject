// Related-books dropdown for a book of an ADDITIONAL library (extension seforim.db-shaped file):
// the list and the click target are read from that file's own tables through its reader
// (SeforimDbQueries.ForAdditionalLibrary, local ids), then lifted into the global id space.
// Read-only: the file is never written (its reader joins no companion).
//
// Usage: dotnet run -c Release -- --related-books-extension <library.db> [<localBookId> ...]
// Env RBX_BUILD=1: build the library's own companion (tree order + stored related-book pairs) first
// and time it. Env RBX_MAIN=<seforim.db>:<bookId>,<bookId>: also time the same calls on main-library
// books (stored pairs built first when missing) as the speed baseline.
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodeshService.Tests;

internal static class RelatedBooksExtensionCheck
{
    public static int Run(string libraryPath, int[] localBookIds)
    {
        if (Environment.GetEnvironmentVariable("RBX_MAIN") is string main && main.LastIndexOf(':') is int colon && colon > 2)
        {
            var mainDb = new SeforimDbQueries(main[..colon]);
            var mb = System.Diagnostics.Stopwatch.StartNew();
            bool tree = mainDb.EnsureBookTreeOrder();
            bool pairs = mainDb.RelatedBookPairsReady() || mainDb.BuildRelatedBookPairsNow();
            Console.WriteLine($"main baseline: tree order {tree}, stored pairs {pairs}, embedded {mainDb.RelatedBookPairsEmbedded} ({mb.ElapsedMilliseconds} ms)");
            foreach (int id in main[(colon + 1)..].Split(',').Select(int.Parse)) TimeBook(mainDb, id);
        }

        var reader = SeforimDbQueries.ForAdditionalLibrary(libraryPath);
        Console.WriteLine($"own companion: {SeforimDbQueries.AdditionalLibraryCompanionFileName(libraryPath)}");
        bool readyAtStart = reader.RelatedBookPairsReady();
        bool embedded = reader.RelatedBookPairsEmbedded;
        Console.WriteLine($"related-book tables embedded in the library file: {(embedded ? "yes (read from it; no companion build)" : "no")}");
        if (Environment.GetEnvironmentVariable("RBX_BUILD") == "1" && embedded)
            Console.WriteLine("RBX_BUILD ignored for the pairs: the file carries them");
        if (Environment.GetEnvironmentVariable("RBX_BUILD") == "1")
        {
            var b = System.Diagnostics.Stopwatch.StartNew();
            bool tree = reader.EnsureBookTreeOrder();
            Console.WriteLine($"tree order: {tree} in {b.Elapsed.TotalSeconds:F1} s");
            b.Restart();
            bool pairs = embedded || reader.BuildRelatedBookPairsNow();
            if (!embedded) Console.WriteLine($"stored pairs: {(pairs ? "ok" : "FAILED " + reader.RelatedBookPairsUnavailableReason)} in {b.Elapsed.TotalSeconds:F1} s");
        }
        Console.WriteLine($"stored pairs ready: {reader.RelatedBookPairsReady()} (at start {readyAtStart}, embedded {reader.RelatedBookPairsEmbedded})");
        int failures = 0;
        foreach (int local in localBookIds)
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            reader.GetRelatedBooks(local);
            Console.WriteLine($"book {local}: first list {sw.ElapsedMilliseconds} ms");
            sw.Restart();
            var list = reader.GetRelatedBooks(local);
            int books = list.Sections.Sum(s => s.Books.Count);
            Console.WriteLine($"book {local}: {list.Sections.Count} sections, {books} books in {sw.ElapsedMilliseconds} ms");
            foreach (var s in list.Sections)
                Console.WriteLine($"  [{s.Label ?? "commentaries of " + s.CommentariesOfBookId}] " +
                                  string.Join(", ", s.Books.Take(6).Select(b => $"{b.BookId}{(b.IsBaseText ? "*" : "")}")) +
                                  (s.Books.Count > 6 ? $" (+{s.Books.Count - 6})" : ""));
            if (books == 0) { Console.WriteLine("  FAIL: empty list"); failures++; continue; }

            // Click targets: the first book of each section, from a place a third into the book.
            var info = reader.GetBookById(local);
            int top = Math.Max(0, (info?.TotalLines ?? 0) / 3);
            foreach (var s in list.Sections)
            {
                var target = s.Books[0];
                sw.Restart();
                int? line = reader.ResolveRelatedTarget(local, top, target);
                Console.WriteLine($"  click {target.BookId} from line {top}: {(line?.ToString() ?? "start")} in {sw.ElapsedMilliseconds} ms");
            }

            // Lifting into slot 1: every id moves into the slot's band, nothing else changes.
            const int slot = 1;
            var lifted = SeforimDbQueries.LiftRelatedBooks(reader.GetRelatedBooks(local), slot);
            bool ok = lifted.Sections.Count == list.Sections.Count;
            for (int i = 0; ok && i < list.Sections.Count; i++)
            {
                var a = list.Sections[i]; var b = lifted.Sections[i];
                ok = a.Books.Count == b.Books.Count
                     && (a.CommentariesOfBookId == null ? b.CommentariesOfBookId == null : b.CommentariesOfBookId == SeforimDbLibraryId.ToGlobalSmall(slot, a.CommentariesOfBookId.Value));
                for (int j = 0; ok && j < a.Books.Count; j++)
                    ok = b.Books[j].BookId == SeforimDbLibraryId.ToGlobalSmall(slot, a.Books[j].BookId)
                         && (a.Books[j].ViaSourceBookId == null) == (b.Books[j].ViaSourceBookId == null)
                         && (a.Books[j].ChainBaseBookId == null) == (b.Books[j].ChainBaseBookId == null)
                         && b.Books[j].Title == a.Books[j].Title;
            }
            Console.WriteLine($"  lift to slot {slot}: {(ok ? "ok" : "FAIL")}");
            if (!ok) failures++;
        }
        if (Environment.GetEnvironmentVariable("RBX_PROFILE") == "1")
            foreach (int local in localBookIds) ProfileClicks(libraryPath, reader, local);
        if (Environment.GetEnvironmentVariable("RBX_PROFILE_MAIN") is string pm && pm.LastIndexOf(':') is int pc && pc > 2)
        {
            var mainDb = new SeforimDbQueries(pm[..pc]);
            foreach (int id in pm[(pc + 1)..].Split(',').Select(int.Parse)) ProfileClicks(pm[..pc], mainDb, id);
        }
        Console.WriteLine(failures == 0 ? "PASS" : $"FAIL ({failures})");
        return failures == 0 ? 0 : 1;
    
    }

    /// <summary>List twice (first, then warm) and one click per section, timed.</summary>
    private static void TimeBook(SeforimDbQueries db, int id)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        db.GetRelatedBooks(id);
        long first = sw.ElapsedMilliseconds;
        sw.Restart();
        var list = db.GetRelatedBooks(id);
        Console.WriteLine($"main book {id}: list first {first} ms, warm {sw.ElapsedMilliseconds} ms, {list.Sections.Sum(s => s.Books.Count)} books");
        int top = Math.Max(0, (db.GetBookById(id)?.TotalLines ?? 0) / 3);
        foreach (var s in list.Sections)
        {
            sw.Restart();
            db.ResolveRelatedTarget(id, top, s.Books[0]);
            Console.WriteLine($"  click {s.Books[0].BookId}: {sw.ElapsedMilliseconds} ms");
        }
    }

    /// <summary>Env RBX_PROFILE=1 (and RBX_PROFILE_MAIN=&lt;seforim.db&gt;:&lt;ids&gt; for the baseline):
    /// every click of the book's list again, on one connection with SQLite's profile hook, and the
    /// statements that took the time (total ms, count, slowest), per click.</summary>
    private static void ProfileClicks(string path, SeforimDbQueries db, int bookId)
    {
        var list = db.GetRelatedBooks(bookId);
        int top = Math.Max(0, (db.GetBookById(bookId)?.TotalLines ?? 0) / 3);
        using var conn = new Microsoft.Data.Sqlite.SqliteConnection("Data Source=" + path + ";Mode=ReadOnly;Pooling=False");
        conn.Open();
        var stats = new Dictionary<string, (double Ms, int Count, double Max)>();
        SQLitePCL.raw.sqlite3_profile(conn.Handle, (_, statement, ns) =>
        {
            string sql = System.Text.RegularExpressions.Regex.Replace(statement.utf8_to_string() ?? "", "\\s+", " ").Trim();
            if (sql.Length > 160) sql = sql[..160];
            double ms = ns / 1e6;
            stats.TryGetValue(sql, out var s);
            stats[sql] = (s.Ms + ms, s.Count + 1, Math.Max(s.Max, ms));
        }, null);
        foreach (var section in list.Sections)
        {
            var target = section.Books[0];
            stats.Clear();
            var sw = System.Diagnostics.Stopwatch.StartNew();
            var resolver = new RelatedBookTargetResolver(SeforimDbQueries.ReadSession.Over(conn));
            int? line = resolver.Resolve(bookId, top, target);
            Console.WriteLine($"profile {bookId} -> {target.BookId}: line {line?.ToString() ?? "start"}, {sw.ElapsedMilliseconds} ms, sql {stats.Values.Sum(v => v.Ms):F0} ms in {stats.Values.Sum(v => v.Count)} statements");
            foreach (var (sql, v) in stats.OrderByDescending(kv => kv.Value.Ms).Take(8))
                Console.WriteLine($"   {v.Ms,8:F1} ms  x{v.Count,-5} max {v.Max,7:F1}  {sql}");
        }
    }
}
