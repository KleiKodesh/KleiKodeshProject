using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.SeforimDbReading.OtzariaIndex;
using Microsoft.Data.Sqlite;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Kitvei HaKodesh on Otzaria's shared index (Core OtzariaSharedIndex), at the coordinator's surface - what the
/// service calls - on a generated library laid out as Otzaria's (books/seforim.db beside index/library):
/// - the coordinator picks Otzaria's folder and builds Otzaria's format there in the background (needs-build false
///   after), never its own index;
/// - every query, at word distances 3, 10 and 1000 and in order at 5, finds the same lines as this app's own index (the words
///   checked on the text) over a copy of the same library: the engine decides from the positions alone;
/// - only the rows shown get a window: a broad search locates its first screen only (the seeded hits), the rest
///   carry the pending flag; a window asked for three rows locates three, each equal to the own index's window
///   for a line without footnotes;
/// - a changed book (text and contentHash) reaches the search after RebuildIfDbChanged (the per-book update);
/// - two coordinators (two programs) updating the folder at once after another change: both finish, the folder
///   holds the change once and searches as before.
/// Run: --otzaria-index-selftest
/// </summary>
internal static class OtzariaSharedIndexCheck
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    private static readonly string[] Words = { "אלפא", "בית", "גימל", "דלת", "שלום", "תורה", "ברכה", "מים", "אור", "דבר", "חסד", "אמת" };

    private static void Log(FtsIndexLogLevel level, string message, Exception? ex)
    {
        if (level >= FtsIndexLogLevel.Warning) Console.WriteLine("    [" + level + "] " + message + (ex == null ? "" : " | " + ex.Message));
    }

    public static int Run()
    {
        _failures = 0;
        string dir = Path.Combine(Path.GetTempPath(), "otz-shared-selftest-" + Guid.NewGuid().ToString("N"));
        try
        {
            string otzDb = Path.Combine(dir, "otzaria", "books", "seforim.db");
            Directory.CreateDirectory(Path.GetDirectoryName(otzDb)!);
            string folder = Path.Combine(dir, "otzaria", "index", "library");
            Directory.CreateDirectory(folder);
            CreateDb(otzDb);
            string ownDb = Path.Combine(dir, "own", "lib", "seforim.db");
            Directory.CreateDirectory(Path.GetDirectoryName(ownDb)!);
            File.Copy(otzDb, ownDb);
            Quiet(otzDb);
            Quiet(ownDb);

            var otz = new SeforimDbFtsIndexCoordinator(otzDb, Path.Combine(dir, "app", "FtsIndex"), indexIsExternal: false, log: Log);
            var own = new SeforimDbFtsIndexCoordinator(ownDb, Path.Combine(dir, "app", "FtsIndexOwn"), indexIsExternal: false, log: Log, useOtzariaIndex: false);
            Check(string.Equals(otz.OtzariaIndexFolder, folder, StringComparison.OrdinalIgnoreCase), "Otzaria's folder chosen: " + otz.OtzariaIndexFolder);
            Check(own.OtzariaIndexFolder == null, "the own coordinator keeps its own index");
            Check(WaitReady(otz), "Otzaria's index built in the background");
            Check(!OtzariaIndexFormat.NeedsBuild(folder), "the folder holds Otzaria's format");
            Check(!Directory.Exists(Path.Combine(dir, "app", "FtsIndex")) || !File.Exists(Path.Combine(dir, "app", "FtsIndex", "meta.json")),
                "no own index built beside the app");
            Check(WaitReady(own), "own index built");

            SameLines(otz, own);
            OnlyShownRows(otz, own);
            ChangedBook(otz, otzDb, folder);
            TwoUpdatersAtOnce(otz, otzDb, folder, dir);
            otz.Shutdown();
            own.Shutdown();
        }
        catch (Exception ex)
        {
            Check(false, "threw: " + ex);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(dir, true); } catch { /* temp */ }
        }
        Console.WriteLine(_failures == 0 ? "otzaria shared-index selftest: PASS" : $"otzaria shared-index selftest: {_failures} FAILURES");
        return _failures;
    }

    private static readonly string[] Queries = { "אלפא", "בית גימל", "שלום תורה", "אור אמת", "\"מים דבר\"", "חסד ברכה דלת", "גימל אלפא" };

    private static void SameLines(SeforimDbFtsIndexCoordinator otz, SeforimDbFtsIndexCoordinator own)
    {
        foreach (string q in Queries)
            foreach (var (distance, ordered) in new[] { (3, false), (10, false), (1000, false), (5, true) })
            {
                var a = otz.Search(q, 0, distance, ordered, 8);
                var b = own.Search(q, 0, distance, ordered, 8);
                Check(a.Ready && b.Ready && a.Error == null && b.Error == null, $"\"{q}\" d={distance}: both answer ({a.Error}{b.Error})");
                // as sets: the own index streams a book's footnote hits after the book (its notes book)
                var otzLines = a.Results.Select(h => h.LineId).OrderBy(x => x).ToList();
                var ownLines = b.Results.Select(h => SeforimDbNoteIds.SourceLineOf(h.LineId)).Distinct().OrderBy(x => x).ToList();
                bool same = otzLines.SequenceEqual(ownLines);
                Check(same && otzLines.Count > 0, $"\"{q}\" d={distance}{(ordered ? " ordered" : "")}: {otzLines.Count} lines on Otzaria's index, {ownLines.Count} on the own index"
                    + (same ? "" : " - only Otzaria's: " + string.Join(",", otzLines.Except(ownLines).Take(8))
                                 + " only own: " + string.Join(",", ownLines.Except(otzLines).Take(8))));
                if (!same)
                    foreach (var t in otz.SnippetTexts(otzLines.Except(ownLines).Concat(ownLines.Except(otzLines)).Take(3).ToList(), Array.Empty<long>()))
                        Console.WriteLine("         " + t.LineId + ": " + t.Text);
            }
    }

    private static void OnlyShownRows(SeforimDbFtsIndexCoordinator otz, SeforimDbFtsIndexCoordinator own)
    {
        long before = OtzariaSharedIndex.WindowsLocated;
        var r = otz.Search("אלפא", 0, 10, false, 8);
        long located = OtzariaSharedIndex.WindowsLocated - before;
        int seeded = Math.Min(r.Results.Count, SeforimDbFtsSearcher.SeedSnippetTextHitCount);
        Check(r.Results.Count > SeforimDbFtsSearcher.SeedSnippetTextHitCount, $"a broad search: {r.Results.Count} hits");
        Check(located == seeded, $"windows located for the first screen only: {located} (seeded {seeded})");
        int pending = r.Results.Count(h => (h.SnippetFlags & FtsHit.SnippetFlagPending) != 0);
        Check(pending == r.Results.Count - seeded, $"the other hits wait for their rows: {pending} pending");
        Check(r.SnippetTexts.Count == seeded, $"seeded texts: {r.SnippetTexts.Count}");

        // three rows further down, as the page asks for them (with their index positions)
        var rows = r.Results.Where(h => (h.SnippetFlags & FtsHit.SnippetFlagPending) != 0).Skip(40).Take(3).ToList();
        before = OtzariaSharedIndex.WindowsLocated;
        var windows = otz.EvaluateLines("אלפא", rows.Select(h => h.LineId).ToList(), 10, false, 8, rows.Select(h => h.IndexPosition).ToList());
        Check(OtzariaSharedIndex.WindowsLocated - before == 3, $"three rows, three windows located ({OtzariaSharedIndex.WindowsLocated - before})");
        Check(windows.Hits.Count == 3 && windows.Hits.All(h => h.SnippetEnd > h.SnippetStart && h.SnippetMarks.Length >= 3
                                                             && (h.SnippetFlags & FtsHit.SnippetFlagPending) == 0),
              $"each row has its window and marks ({windows.Hits.Count})");
        var texts = otz.SnippetTexts(rows.Select(h => h.LineId).ToList(), Array.Empty<long>());
        Check(texts.Count == 3 && texts.All(t => t.Text.IndexOf('\u001F') < 0), "the rows' texts, part breaks shown as spaces");

        // a line without footnotes: the window equals the own index's (the same text)
        var ownHits = own.EvaluateLines("אלפא", rows.Select(h => h.LineId).ToList(), 10, false, 8);
        var ownTexts = own.SnippetTexts(rows.Select(h => h.LineId).ToList(), Array.Empty<long>());
        foreach (var w in windows.Hits)
        {
            var o = ownHits.Hits.FirstOrDefault(h => h.LineId == w.LineId);
            var text = texts.First(t => t.LineId == w.LineId).Text;
            // a line with a footnote reads otherwise on Otzaria's index (the note laid out after it)
            if (o == null || ownTexts.FirstOrDefault(t => t.LineId == w.LineId)?.Text != text) continue;
            bool same = o.SnippetStart == w.SnippetStart && o.SnippetEnd == w.SnippetEnd
                        && o.SnippetMarks.Where((_, i) => i % 3 != 2).SequenceEqual(w.SnippetMarks.Where((_, i) => i % 3 != 2));
            Check(same, $"line {w.LineId}: window {w.SnippetStart}-{w.SnippetEnd} [{string.Join(",", w.SnippetMarks)}], own {o.SnippetStart}-{o.SnippetEnd} [{string.Join(",", o.SnippetMarks)}]");
        }
    }

    private const string NewWord = "זכרון";

    private static void ChangedBook(SeforimDbFtsIndexCoordinator otz, string db, string folder)
    {
        Check(otz.Search(NewWord, 0, 10, false, 8).Results.Count == 0, "the new word is not there yet");
        Exec(db, "UPDATE line SET content = content || ' " + NewWord + "' WHERE bookId = 2; UPDATE book SET contentHash = contentHash + 1 WHERE id = 2");
        Quiet(db);
        otz.RebuildIfDbChanged();
        Check(WaitIdle(otz), "the per-book update finished");
        int lines = Count(db, "SELECT COUNT(*) FROM line WHERE bookId = 2");
        var r = otz.Search(NewWord, 0, 10, false, 8);
        Check(r.Results.Count == lines && r.Results.All(h => h.BookId == 2), $"the changed book's lines found: {r.Results.Count} of {lines}");
        Check(!OtzariaIndexFormat.NeedsBuild(folder), "still Otzaria's format");
    }

    private static void TwoUpdatersAtOnce(SeforimDbFtsIndexCoordinator otz, string db, string folder, string dir)
    {
        var second = new SeforimDbFtsIndexCoordinator(db, Path.Combine(dir, "app2", "FtsIndex"), indexIsExternal: false, log: Log);
        Check(WaitReady(second), "a second program on the same folder is ready at once");
        const string Another = "שמחה";
        Exec(db, "UPDATE line SET content = content || ' " + Another + "' WHERE bookId = 3; UPDATE book SET contentHash = contentHash + 1 WHERE id = 3;"
                 + "INSERT INTO line VALUES (99001, 1, 9999, 'אלפא " + Another + "'); UPDATE book SET contentHash = contentHash + 1 WHERE id = 1");
        Quiet(db);
        var a = Task.Run(() => otz.RebuildIfDbChanged());
        var b = Task.Run(() => second.RebuildIfDbChanged());
        Task.WaitAll(a, b);
        Check(WaitIdle(otz) && WaitIdle(second), "both updaters finished");
        int expected = Count(db, "SELECT COUNT(*) FROM line WHERE content LIKE '%" + Another + "%'");
        var r1 = otz.Search(Another, 0, 10, false, 8);
        var r2 = second.Search(Another, 0, 10, false, 8);
        Check(r1.Results.Count == expected && r2.Results.Select(h => h.LineId).SequenceEqual(r1.Results.Select(h => h.LineId)),
              $"both see the change once: {r1.Results.Count} / {r2.Results.Count} of {expected}");
        var all = otz.Search("אלפא", 0, 1000, false, 8).Results.Select(h => h.LineId).ToList();
        Check(all.Distinct().Count() == all.Count, "no line twice in the folder");
        using (var source = new OtzariaSeforimSource(db))
        using (var index = global::KitveiHakodesh.Search.SeforimIndex.OpenReadOnly(folder))
            Check(index.NumLines == source.BookLineCounts().Where(kv => !SeforimDbNoteIds.IsVirtual(kv.Key)).Sum(kv => kv.Value),
                  $"the folder holds every line once ({index.NumLines})");
        second.Shutdown();
    }

    // ── helpers ────────────────────────────────────────────────────────────────

    private static bool WaitReady(SeforimDbFtsIndexCoordinator c, int seconds = 180)
    {
        var until = DateTime.UtcNow.AddSeconds(seconds);
        while (DateTime.UtcNow < until)
        {
            var s = c.Status();
            if (s.IsReady && !s.IsIndexing) return true;
            if (s.Failed) return false;
            Thread.Sleep(100);
        }
        return false;
    }

    private static bool WaitIdle(SeforimDbFtsIndexCoordinator c, int seconds = 180)
    {
        var until = DateTime.UtcNow.AddSeconds(seconds);
        Thread.Sleep(200);
        while (DateTime.UtcNow < until)
        {
            if (!c.IsBusy && c.Status().IsReady) return true;
            Thread.Sleep(100);
        }
        return false;
    }

    /// <summary>The file's write time moved back: the readiness check's quiet period has passed.</summary>
    private static void Quiet(string db)
    {
        SqliteConnection.ClearAllPools();
        File.SetLastWriteTimeUtc(db, DateTime.UtcNow.AddMinutes(-10));
    }

    private static void Exec(string db, string sql)
    {
        using var c = new SqliteConnection("Data Source=" + db + ";Pooling=False");
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }

    private static int Count(string db, string sql)
    {
        using var c = new SqliteConnection("Data Source=" + db + ";Pooling=False");
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        return Convert.ToInt32(cmd.ExecuteScalar());
    }

    /// <summary>Otzaria's schema 7 (line_note, book.contentHash): four books of plain Hebrew word lines, headings,
    /// a few lines with a footnote (its body a line_note row at the line's end, marked).</summary>
    private static void CreateDb(string path)
    {
        var rnd = new Random(7);
        using var c = new SqliteConnection("Data Source=" + path + ";Pooling=False");
        c.Open();
        using (var cmd = c.CreateCommand())
        {
            cmd.CommandText = @"
                CREATE TABLE category (id INTEGER PRIMARY KEY, parentId INTEGER, title TEXT, level INTEGER, orderIndex INTEGER);
                CREATE TABLE book (id INTEGER PRIMARY KEY, categoryId INTEGER, title TEXT, orderIndex INTEGER, isBaseBook INTEGER, contentHash INTEGER);
                CREATE TABLE author (id INTEGER PRIMARY KEY, name TEXT);
                CREATE TABLE book_author (bookId INTEGER, authorId INTEGER);
                CREATE TABLE line (id INTEGER PRIMARY KEY, bookId INTEGER, lineIndex INTEGER, content TEXT);
                CREATE INDEX idx_line_book_index ON line(bookId, lineIndex);
                CREATE TABLE line_note (lineId INTEGER, noteIndex INTEGER, charPos INTEGER, hasMarker INTEGER, body BLOB,
                                        PRIMARY KEY (lineId, noteIndex));
                CREATE TABLE category_closure (ancestorId INTEGER, descendantId INTEGER, depth INTEGER);
                INSERT INTO category VALUES (1, NULL, 'root', 0, 0);
                INSERT INTO category_closure VALUES (1, 1, 0);
                INSERT INTO book VALUES (1, 1, 'gimel', 1, 1, 11), (2, 1, 'alef', 2, 0, 22), (3, 1, 'bet', 3, 0, 33), (4, 1, 'dalet', 4, 0, 44);";
            cmd.ExecuteNonQuery();
        }
        using var tx = c.BeginTransaction();
        using var line = c.CreateCommand();
        line.Transaction = tx;
        line.CommandText = "INSERT INTO line VALUES ($id, $book, $index, $text)";
        var pId = line.Parameters.Add("$id", SqliteType.Integer);
        var pBook = line.Parameters.Add("$book", SqliteType.Integer);
        var pIndex = line.Parameters.Add("$index", SqliteType.Integer);
        var pText = line.Parameters.Add("$text", SqliteType.Text);
        using var note = c.CreateCommand();
        note.Transaction = tx;
        note.CommandText = "INSERT INTO line_note VALUES ($line, 0, $pos, 1, $body)";
        var nLine = note.Parameters.Add("$line", SqliteType.Integer);
        var nPos = note.Parameters.Add("$pos", SqliteType.Integer);
        var nBody = note.Parameters.Add("$body", SqliteType.Text);
        long id = 1000;
        for (int book = 1; book <= 4; book++)
            for (int index = 0; index < 120; index++)
            {
                id += 1 + rnd.Next(2);
                string text = index % 25 == 0
                    ? "<h2>" + Words[rnd.Next(Words.Length)] + " " + Words[rnd.Next(Words.Length)] + "</h2>"
                    : string.Join(" ", Enumerable.Range(0, 4 + rnd.Next(14)).Select(_ => Words[rnd.Next(Words.Length)]));
                pId.Value = id; pBook.Value = book; pIndex.Value = index; pText.Value = text;
                line.ExecuteNonQuery();
                if (index % 25 != 0 && rnd.Next(8) == 0)
                {
                    nLine.Value = id;
                    nPos.Value = text.Length;
                    nBody.Value = string.Join(" ", Enumerable.Range(0, 2 + rnd.Next(4)).Select(_ => Words[rnd.Next(Words.Length)]));
                    note.ExecuteNonQuery();
                }
            }
        tx.Commit();
    }
}
