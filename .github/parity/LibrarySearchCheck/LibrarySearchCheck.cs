// CI rig for full-text search over extra libraries (.github/workflows/library-search-check.yml).
//
// Args: <seforim.db> <index dir> main     <hits out file>
//       <seforim.db> <index dir> combined <hits out file> <extra library .db>
//
// Builds the real index with the app's own build path (SeforimDbFtsIndexer + SeforimDbFtsEngine), over
// the main library alone or over main + the extra library (registered the way the settings page does,
// SeforimDbAdditionalLibraries.Add), then for each query prints hit counts (main / library), timings,
// sample library snippets with their book titles, a placement check (hit position <-> line), and in
// combined mode a category and a book filter check. Every MAIN hit is written to the out file, so the
// workflow can diff the two runs: the main library's results must not change.
// Lines to read in the log start with BUILD, SCHEMA, QUERY, SAMPLE, SNIPPETS, PLACEMENT, FILTER, RESULT.
using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.Core.Settings;
using Microsoft.Data.Sqlite;

static class LibrarySearchCheck
{
    // Not the file name (community.db): a name equal to the file name is replaced by the library's own display name.
    const string CiLabel = "ci library";
    const long LibraryLineStart = 1L << 40;
    const long NoteStart = 1L << 52;
    static bool IsLibraryLine(long id) => id >= LibraryLineStart && id < NoteStart;

    static readonly string[] Queries = { "בית המקדש", "משה רבינו", "אהבת ישראל", "ירושלים", "קידוש השם", "חנוכה" };

    static int failures;
    static void Fail(string what) { failures++; Console.WriteLine("RESULT FAIL " + what); }

    static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        string db = args[0], dir = args[1], mode = args[2], outFile = args[3];
        bool combined = mode == "combined";

        IReadOnlyList<SeforimDbAdditionalLibrary> libraries = Array.Empty<SeforimDbAdditionalLibrary>();
        if (combined)
        {
            string libraryPath = Path.GetFullPath(args[4]);
            PrintSchema(libraryPath);
            new SeforimDbQueries(db).AddAdditionalLibrary(libraryPath, CiLabel);
            libraries = SeforimDbFtsLibrarySet.Current();
            foreach (var l in libraries) Console.WriteLine($"SCHEMA library slot {l.Slot}: {l.Label} = {l.Path}");
            if (libraries.Count == 0) { Fail("the library was not registered"); return 1; }
        }
        else if (SeforimDbFtsLibrarySet.Current().Count > 0) { Fail("main-only run but a library is configured"); return 1; }

        // ── Build ──
        if (Directory.Exists(dir)) Directory.Delete(dir, true);
        var sw = Stopwatch.StartNew();
        using var engine = new SeforimDbFtsEngine(dir, db, SeforimDbFtsBookOrder.Catalog, libraries);
        var indexer = new SeforimDbFtsIndexer(dir, db, SeforimDbFtsBookOrder.Catalog, libraries);
        indexer.Prepare();
        long last = 0;
        if (!indexer.Build(engine, onProgress: (done, total) =>
            {
                if (done - last < 2_000_000) return;
                last = done;
                Console.WriteLine($"  {mode}: {done:N0} / {total:N0} lines, {sw.Elapsed.TotalMinutes:F1} min");
            }))
        { Fail("BUILD FAILED"); return 1; }
        SqliteConnection.ClearAllPools();
        Console.WriteLine($"BUILD {mode} | {sw.Elapsed.TotalMinutes:F1} min");
        string stale = indexer.WhyIndexIsStale();
        Console.WriteLine($"BUILD {mode} | stale after build: {stale ?? "no (stamp matches)"}");
        if (stale != null) Fail("index reads stale right after its build: " + stale);

        var queries = new SeforimDbQueries(db);
        var rank = queries.GetMergedBookTreeOrder();   // the order of the merged catalog: results must follow it
        var coordinator = new SeforimDbFtsIndexCoordinator(db, dir, indexIsExternal: true, (level, message, ex) => { });
        using var hitsOut = new StreamWriter(outFile, false, new UTF8Encoding(false));
        int withLibraryHits = 0;

        foreach (string q in Queries)
        {
            // Three runs; the median time is printed, the last run's hits are checked.
            var totals = new List<double>(); var firsts = new List<double>();
            List<FtsHit> hits = null;
            for (int run = 0; run < 3; run++)
            {
                var (h, first, all) = Search(engine, q, null);
                hits = h; firsts.Add(first); totals.Add(all);
            }
            totals.Sort(); firsts.Sort();
            var main = hits.Where(h => !IsLibraryLine(h.LineId)).ToList();
            var library = hits.Where(h => IsLibraryLine(h.LineId)).ToList();
            if (library.Count > 0) withLibraryHits++;
            Console.WriteLine($"QUERY {mode} | {q,-12} | hits {hits.Count,8:N0} | main {main.Count,8:N0} | library {library.Count,7:N0} | first batch {firsts[1],7:F0} ms | all {totals[1],8:F0} ms");

            foreach (var h in main)
                hitsOut.WriteLine($"{q}\t{h.LineId}\t{h.BookId}\t{h.Score}\t{h.WordDistance}\t{h.SnippetStart}\t{h.SnippetEnd}\t{h.SnippetFlags}\t{string.Join(",", Enumerable.Range(0, h.SnippetMarks.Length / 3).Select(i => h.SnippetMarks[3 * i] + ":" + h.SnippetMarks[3 * i + 1]))}");

            CheckOrder(hits, q, rank);
            CheckPlacement(engine, main, q, "main");
            // Main snippets get the same check: a mark on a word fragment that shows up there too is
            // the snippet engine's (vocalised text), not the library's.
            CheckSnippets(coordinator, queries, main, q, "main");
            if (!combined) continue;
            CheckPlacement(engine, library, q, "library");
            CheckSnippets(coordinator, queries, library, q, "library");
            if (library.Count > 0) CheckFilters(engine, queries, hits, library[0], q);
        }

        if (combined) CheckInBook(engine, queries, libraries);
        else
        {
            // A book the index does not hold (here: an extra library's, with none indexed) must not read as "no matches".
            bool declined = engine.SubstringCandidates("יוסף", new[] { (50_001_597, 0, 3137) }) is null;
            Console.WriteLine($"INBOOK book not held by the index: candidates {(declined ? "not answered (direct read)" : "ANSWERED")}");
            if (!declined) Fail("a book the index does not hold was answered as no matches");
        }

        if (combined)
        {
            Console.WriteLine($"RESULT {mode} | queries with library hits: {withLibraryHits} / {Queries.Length}");
            if (withLibraryHits == 0) Fail("no query found anything in the library");
        }
        Console.WriteLine(failures == 0 ? $"RESULT {mode} | ALL CHECKS PASSED" : $"RESULT {mode} | {failures} CHECK(S) FAILED");
        return failures == 0 ? 0 : 1;
    }

    /// <summary>The in-book search's index candidates against a direct read of the same book (an extra library's
    /// Torah book): every line the matcher finds must be among the candidates, or the book shows no result.</summary>
    static void CheckInBook(SeforimDbFtsEngine engine, SeforimDbQueries queries, IReadOnlyList<SeforimDbAdditionalLibrary> libraries)
    {
        foreach (var library in libraries)
        {
            int localBook, lines;
            using (var c = new SqliteConnection("Data Source=" + library.Path + ";Mode=ReadOnly"))
            {
                c.Open();
                using var cmd = c.CreateCommand();
                cmd.CommandText = "select b.id, (select count(*) from line l where l.bookId = b.id) from book b where b.title = @t limit 1";
                cmd.Parameters.AddWithValue("@t", "בראשית (כתאב אלתאג')");
                using var r = cmd.ExecuteReader();
                if (!r.Read()) { Console.WriteLine("INBOOK no book titled בראשית (כתאב אלתאג') in " + library.Path); continue; }
                localBook = r.GetInt32(0); lines = r.GetInt32(1);
            }
            int global = library.Slot * (int)SeforimDbLibraryId_SmallIdBand + localBook;
            var ranges = new[] { (global, 0, lines - 1) };
            Console.WriteLine($"INBOOK book {global} ({lines} lines) held by the index: {(engine.SubstringCandidates("יוסף", ranges) is null ? "candidates not answered" : "answered")}");
            foreach (string q in new[] { "יוסף", "כי ביצחק", "ביצחק", "אברהם", "ויאמר", "יעקב" })
            {
                var candidates = engine.SubstringCandidates(q, ranges);
                var scan = SeforimDbLineTextScan.ScanRanges(queries, ranges, 0, new SeforimDbLineTextScan.Matcher(SeforimDbLineTextScan.PhraseWords(q)), CancellationToken.None);
                if (candidates == null) { Console.WriteLine($"INBOOK {q,-10} | candidates: not answered (direct read) | direct scan {scan.Count} lines"); continue; }
                var have = new HashSet<int>(candidates.Select(x => x.LineIndex));
                int missing = scan.Count(h => !have.Contains(h.LineIndex));
                Console.WriteLine($"INBOOK {q,-10} | candidates {candidates.Count} | direct scan {scan.Count} lines | scan lines missing from candidates: {missing}");
                if (missing > 0) Fail($"in-book candidates miss lines of {q}");
            }
        }
    }

    static (List<FtsHit> Hits, double FirstMs, double AllMs) Search(SeforimDbFtsEngine engine, string q, global::FtsLib.FtsScope scope)
    {
        var sw = Stopwatch.StartNew(); double first = -1;
        var hits = new List<FtsHit>();
        foreach (var batch in new SeforimDbFtsSearcher().SearchInBatches(engine, q, 10, false, SeforimDbFtsSearcher.DefaultContextWords, new FtsTermTable(), scope: scope))
        {
            if (first < 0) first = sw.Elapsed.TotalMilliseconds;
            hits.AddRange(batch.Hits);
        }
        return (hits, first, sw.Elapsed.TotalMilliseconds);
    }

    /// <summary>Results stream in index order: positions strictly ascending, and the books follow the MERGED
    /// catalog order (library books sit among the main ones where the merged tree puts them).</summary>
    static void CheckOrder(List<FtsHit> hits, string q, Dictionary<int, int> rank)
    {
        int unranked = 0;
        for (int i = 1; i < hits.Count; i++)
        {
            if (hits[i].IndexPosition <= hits[i - 1].IndexPosition) { Fail($"order: {q} position {hits[i].IndexPosition} after {hits[i - 1].IndexPosition}"); return; }
            if (!rank.TryGetValue((int)hits[i].BookId, out int now) || !rank.TryGetValue((int)hits[i - 1].BookId, out int before)) { unranked++; continue; }
            if (now < before) { Fail($"order: {q} book {hits[i].BookId} (merged rank {now}) after book {hits[i - 1].BookId} (rank {before})"); return; }
        }
        int libraryThenMain = 0;
        for (int i = 1; i < hits.Count; i++)
            if (IsLibraryLine(hits[i - 1].LineId) && !IsLibraryLine(hits[i].LineId)) libraryThenMain++;
        Console.WriteLine($"ORDER {q,-12} | {hits.Count:N0} hits in merged catalog order | main hits right after a library hit: {libraryThenMain} | books without a rank: {unranked}");
    }

    /// <summary>Each sampled hit's line maps back to the hit's index position, and its book id is in the right band.</summary>
    static void CheckPlacement(SeforimDbFtsEngine engine, List<FtsHit> hits, string q, string side)
    {
        if (hits.Count == 0) return;
        int ok = 0, bad = 0, wrongBand = 0;
        foreach (var h in Sample(hits, 200))
        {
            bool libraryBook = h.BookId >= SeforimDbLibraryId_SmallIdBand && h.BookId < NoteStart;
            if (libraryBook != IsLibraryLine(h.LineId)) wrongBand++;
            long? position = engine.PositionOfLine(h.LineId);
            if (position == h.IndexPosition) ok++;
            else { bad++; if (bad <= 3) Console.WriteLine($"PLACEMENT {side} | {q} | line {h.LineId} book {h.BookId}: position {position?.ToString() ?? "none"} != hit {h.IndexPosition}"); }
        }
        Console.WriteLine($"PLACEMENT {side,-7} | {q,-12} | {ok} of {ok + bad} sampled hits map back to their index position | book id in the wrong band: {wrongBand}");
        if (bad > 0 || wrongBand > 0) Fail($"placement {side} {q}");
    }

    const long SeforimDbLibraryId_SmallIdBand = 50_000_000;

    /// <summary>Library snippets: fetched through the app's path (ftsSnippetTexts), non-empty, every
    /// mark inside the text and naming a query word; the first few printed with their book titles.</summary>
    static void CheckSnippets(SeforimDbFtsIndexCoordinator coordinator, SeforimDbQueries queries, List<FtsHit> hits, string q, string side)
    {
        if (hits.Count == 0) return;
        bool isLibrary = side == "library";
        var sample = Sample(hits, 100);
        var shortIds = sample.Where(h => (h.SnippetFlags & FtsHit.SnippetFlagShort) != 0).Select(h => h.LineId).ToList();
        var texts = coordinator.SnippetTexts(sample.Select(h => h.LineId).ToList(), shortIds).ToDictionary(t => t.LineId);
        var titles = queries.GetBookSummaries(sample.Select(h => (int)h.BookId).Distinct().ToList()).ToDictionary(b => b.Id);
        // The row header the page shows (ftsSearch rows: getTocPathsForLines), library lines included.
        var toc = queries.GetTocPathsForLinesAcrossLibraries(sample.Select(h => h.LineId).ToList());
        var pathOfEntry = toc.Paths.GroupBy(p => p.TocEntryId).ToDictionary(g => g.Key, g => g.First().Path);
        var pathOfLine = new Dictionary<long, string>();
        foreach (var row in toc.Lines)
            if (pathOfEntry.TryGetValue(row.TocEntryId, out var p) && !pathOfLine.ContainsKey(row.LineId)) pathOfLine[row.LineId] = p;
        int tocWrongBook = toc.Lines.Count(row => !sample.Any(h => h.LineId == row.LineId && h.BookId == row.BookId));
        string[] words = q.Split(' ').Select(Plain).ToArray();
        int good = 0, missing = 0, badMarks = 0, noTitle = 0, notLibrary = 0, printed = 0;
        foreach (var h in sample)
        {
            if (!texts.TryGetValue(h.LineId, out var t) || t.Unreadable || t.Text.Length == 0) { missing++; continue; }
            if (!titles.TryGetValue((int)h.BookId, out var book) || book.Title.Length == 0) noTitle++;
            else if ((book.Library == CiLabel) != isLibrary) notLibrary++;
            // A mark is right when it is a query word, allowing what the search itself allows: a
            // one-letter prefix (ו, ה, ב, ...) and a related form sharing the word's root letters.
            bool marksOk = h.SnippetMarks.Length > 0;
            var wrong = new List<string>();
            for (int i = 0; i + 2 < h.SnippetMarks.Length; i += 3)
            {
                int start = h.SnippetMarks[i], length = h.SnippetMarks[i + 1];
                if (start < 0 || length <= 0 || start + length > t.Text.Length) { marksOk = false; wrong.Add($"[{start},{length}] outside the text"); continue; }
                string marked = Plain(t.Text.Substring(start, length));
                if (!words.Any(w => SameWord(marked, w))) { marksOk = false; wrong.Add(marked); }
            }
            if (!marksOk) { badMarks++; if (badMarks <= 2) Console.WriteLine($"SNIPPETS {side} bad marks | {q} | line {h.LineId}: {string.Join(", ", wrong)} | {Render(t.Text, h)}"); continue; }
            good++;
            if (isLibrary && printed++ < 3)
                Console.WriteLine($"SAMPLE {q} | {book?.Title} [{string.Join(" > ", book?.CategoryPath ?? new())}] ({book?.Library}) | {(pathOfLine.TryGetValue(h.LineId, out var header) ? header : "(no TOC header)")} | line {h.LineId} | {Render(t.Text, h)}"
                                  + (t.Before.Length + t.After.Length > 0 ? $" | context {t.Before.Length}+{t.After.Length} chars" : ""));
        }
        Console.WriteLine($"SNIPPETS {side,-7} | {q,-12} | {good} of {sample.Count} sampled hits: text read, marks inside it on the query words | no text {missing} | marks on a word fragment {badMarks} | no title {noTitle} | wrong library {notLibrary} | TOC header {pathOfLine.Count} of {sample.Count} (book mismatch {tocWrongBook})");
        if (missing > 0 || noTitle > 0 || notLibrary > 0 || tocWrongBook > 0) Fail($"snippets {side} {q}");
        // Fragment marks are counted per side; the workflow log compares the two.
        if (badMarks > 2) Fail($"snippets {side} {q}: {badMarks} marks on word fragments");
    }

    /// <summary>A filter on the top folder of a library book (a main folder the library's folder joined,
    /// when the paths match) and a filter on that one book: the filtered search returns exactly the
    /// unfiltered hits inside the selection, library hits included.</summary>
    static void CheckFilters(SeforimDbFtsEngine engine, SeforimDbQueries queries, List<FtsHit> all, FtsHit libraryHit, string q)
    {
        int book = (int)libraryHit.BookId;
        var chain = queries.GetBookCategoryChains(new List<int> { book }).FirstOrDefault()?.CategoryIds;
        if (chain == null || chain.Count == 0) { Fail($"filter {q}: no category chain for library book {book}"); return; }
        int top = chain[0];
        var chains = queries.GetBookCategoryChains(all.Select(h => (int)SeforimDbNoteIdsSourceBook(h.BookId)).Distinct().ToList())
                            .ToDictionary(c => c.BookId, c => c.CategoryIds);

        var folderRules = new List<BookSelectionRule> { new() { CategoryId = SeforimDbQueries.SelectionRootId, Checked = false }, new() { CategoryId = top, Checked = true } };
        var (inFolder, _, folderMs) = Search(engine, q, SeforimDbFtsSelectionScope.FromRules(queries, folderRules));
        int expected = all.Count(h => chains.TryGetValue((int)SeforimDbNoteIdsSourceBook(h.BookId), out var c) && c.Contains(top));
        int libraryInFolder = inFolder.Count(h => IsLibraryLine(h.LineId));
        int mainInFolder = inFolder.Count - libraryInFolder;
        string kind = top < SeforimDbLibraryId_SmallIdBand ? "main folder (merged)" : "library's own folder";
        Console.WriteLine($"FILTER {q,-12} | folder {top} ({kind}) | hits {inFolder.Count:N0} (main {mainInFolder:N0}, library {libraryInFolder:N0}) | expected {expected:N0} | {folderMs:F0} ms");
        if (inFolder.Count != expected || libraryInFolder == 0) Fail($"folder filter {q}");

        var bookRules = new List<BookSelectionRule> { new() { CategoryId = SeforimDbQueries.SelectionRootId, Checked = false }, new() { BookId = book, Checked = true } };
        var (inBook, _, bookMs) = Search(engine, q, SeforimDbFtsSelectionScope.FromRules(queries, bookRules));
        int expectedBook = all.Count(h => h.BookId == book);
        bool allInBook = inBook.All(h => h.BookId == book);
        Console.WriteLine($"FILTER {q,-12} | book {book} | hits {inBook.Count:N0} | expected {expectedBook:N0} | all in the book: {allInBook} | {bookMs:F0} ms");
        if (inBook.Count != expectedBook || !allInBook || inBook.Count == 0) Fail($"book filter {q}");
    }

    /// <summary>Same word up to prefix letters and spelling (ktiv male/haser): the letters of the
    /// shorter, with ו and י dropped, appear in order in the longer one's.</summary>
    static bool SameWord(string marked, string word)
    {
        string a = Skeleton(marked), b = Skeleton(word);
        if (a.Length == 0 || b.Length == 0) return false;
        string longer = a.Length >= b.Length ? a : b, shorter = a.Length >= b.Length ? b : a;
        if (longer.Contains(shorter, StringComparison.Ordinal)) return true;
        // Prefixes on either side: compare without up to three leading letters of ובהלמשכ.
        return StripPrefix(a) == StripPrefix(b) || StripPrefix(a).Contains(StripPrefix(b), StringComparison.Ordinal)
               || StripPrefix(b).Contains(StripPrefix(a), StringComparison.Ordinal);
    }

    static string Skeleton(string s) => s.Replace("ו", "").Replace("י", "");

    static string StripPrefix(string s)
    {
        int i = 0;
        while (i < 3 && s.Length - i > 2 && "ובהלמשכ".IndexOf(s[i]) >= 0) i++;
        return s.Substring(i);
    }

    static long SeforimDbNoteIdsSourceBook(long bookId) => bookId >= NoteStart ? bookId - NoteStart : bookId;

    static List<FtsHit> Sample(List<FtsHit> hits, int n)
    {
        if (hits.Count <= n) return hits;
        var picked = new List<FtsHit>(n);
        for (int i = 0; i < n; i++) picked.Add(hits[(int)((long)i * hits.Count / n)]);
        return picked;
    }

    /// <summary>The snippet window with its marks in «», tags dropped, cut to a readable length.</summary>
    static string Render(string text, FtsHit h)
    {
        int start = Math.Clamp(h.SnippetStart, 0, text.Length), end = Math.Clamp(h.SnippetEnd, start, text.Length);
        var sb = new StringBuilder();
        var marks = new List<(int S, int E)>();
        for (int i = 0; i + 2 < h.SnippetMarks.Length; i += 3) marks.Add((h.SnippetMarks[i], h.SnippetMarks[i] + h.SnippetMarks[i + 1]));
        for (int i = start; i < end; i++)
        {
            if (marks.Any(m => m.S == i)) sb.Append('«');
            sb.Append(text[i]);
            if (marks.Any(m => m.E == i + 1)) sb.Append('»');
        }
        string shown = Regex.Replace(Regex.Replace(sb.ToString(), "<[^>]*>", ""), @"\s+", " ").Trim();
        return shown.Length > 220 ? shown.Substring(0, 220) + "…" : shown;
    }

    /// <summary>Hebrew letters only (niqqud, cantillation, tags and punctuation dropped).</summary>
    static string Plain(string s)
    {
        s = Regex.Replace(s, "<[^>]*>", "");
        var sb = new StringBuilder(s.Length);
        foreach (char c in s) if (c >= 'א' && c <= 'ת') sb.Append(c);
        return sb.ToString();
    }

    static void PrintSchema(string path)
    {
        using var c = new SqliteConnection("Data Source=" + path + ";Mode=ReadOnly");
        c.Open();
        var tables = new List<string>();
        using (var cmd = c.CreateCommand())
        {
            cmd.CommandText = "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name";
            using var r = cmd.ExecuteReader();
            while (r.Read()) tables.Add(r.GetString(0));
        }
        Console.WriteLine("SCHEMA library tables: " + string.Join(", ", tables));
        foreach (string sql in new[] { "SELECT COUNT(*) FROM book", "SELECT COUNT(*) FROM line", "SELECT MAX(id) FROM line", "SELECT COUNT(*) FROM category" })
        {
            using var cmd = c.CreateCommand();
            cmd.CommandText = sql;
            Console.WriteLine($"SCHEMA library {sql}: {cmd.ExecuteScalar()}");
        }
    }
}
