using System.Runtime.InteropServices;
using System.Text.Json;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using KitveiHakodesh.Core.SemanticSearch;
using KitveiHakodesh.Search.Semantic;
using Microsoft.Data.Sqlite;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Combined search (words and meaning, one list: Core SemanticSearch/CombinedSearch.cs) and the one place that picks the
/// semantic source (SemanticEngineSource, through SemanticSearchLibrary.Search).
/// <c>--combined-search-selftest</c>: no native library: the meaning text, the fusion, the stream's frames (head fused,
/// the rest without repeats, Done last), the words alone when the meaning side has nothing or fails, and no keyed set
/// found where there is none.
/// <c>--combined-search-live &lt;fixture.json&gt; &lt;native library&gt;</c>: the engine's test library (SeforimLibrarySearchEngine
/// dev/semantic-test-library: a keyed vector set, a mirror folder of what it published, mock embedding, on a native
/// library built with the semantic-test feature) through the app's own code: a seforim.db of its lines (an Otzaria
/// library) indexed by the app's coordinator; Otzaria's keyed set used in place by the app's search by meaning with no
/// step of the user's; combined search over the app's full-text stream and that search; then the install from a folder
/// (master's SemanticFolderInstall) into our folder, which the next search follows. Returns the failure count.
/// </summary>
internal static class CombinedSearchCheck
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    private static FtsHit Hit(long line, long book = 1) => new() { LineId = line, BookId = book };

    public static int Run()
    {
        _failures = 0;
        string root = Path.Combine(Path.GetTempPath(), "combined-selftest-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        Environment.SetEnvironmentVariable("KHS_APP_ROOT", Path.Combine(root, "app"));
        try
        {
            Console.WriteLine("== Meaning text");
            Check(CombinedSearch.MeaningText("\"אמר רבי\" יוחנן") == "אמר רבי יוחנן", "quotes dropped");
            Check(CombinedSearch.MeaningText("שבת* | שבתות -חול ~2 מלך~1 %ברכה% ^כתיב >3 דבר") == "שבת שבתות מלך ברכה כתיב דבר",
                "wildcards, '|', fuzzy, grammar, '^' marks and '>N' dropped, excluded words left out");
            Check(CombinedSearch.MeaningText("  ") == "", "blank");

            Console.WriteLine("== Fusion (reciprocal rank)");
            var words = new List<FtsHit> { Hit(1), Hit(2), Hit(3), Hit(4) };
            var meaning = new List<FtsHit> { Hit(3), Hit(9), Hit(1) };
            var fused = CombinedSearch.Fuse(words, meaning);
            Check(string.Join(",", fused.Select(h => h.LineId)) == "1,3,2,9,4", "order by summed 1/(60+rank): " + string.Join(",", fused.Select(h => h.LineId)));
            Check(ReferenceEquals(fused[0], words[0]) && ReferenceEquals(fused[1], words[2]), "a line in both lists keeps its full-text hit");
            Check(CombinedSearch.Fuse(words, new List<FtsHit>()).Select(h => h.LineId).SequenceEqual(new long[] { 1, 2, 3, 4 }), "no meaning hits: the words' order");
            Check(CombinedSearch.Fuse(new List<FtsHit>(), meaning).Select(h => h.LineId).SequenceEqual(new long[] { 3, 9, 1 }), "no word hits: the meaning order");
            Check(CombinedSearch.Fuse(new List<FtsHit> { Hit(5), Hit(5) }, new List<FtsHit>()).Count == 1, "a line once");

            Console.WriteLine("== Stream");
            int n = CombinedSearch.Window;
            var frames = new List<FtsStreamChunk>
            {
                new() { Stage = "validate" },
                new() { Results = Enumerable.Range(1, n - 10).Select(i => Hit(i)).ToList(), NewTerms = { "a" } },
                new() { Results = Enumerable.Range(n - 9, 20).Select(i => Hit(i)).ToList() },
                new() { Results = new List<FtsHit> { Hit(n + 11), Hit(5000) } },
                new() { Done = true },
            };
            var meaningResult = new SemanticSearchResult
            {
                Ready = true, Results = { Hit(5000), Hit(7000), Hit(2) },
                SnippetTexts = { new FtsSnippetText { LineId = 5000, Text = "x" }, new FtsSnippetText { LineId = 7000, Text = "y" }, new FtsSnippetText { LineId = 2, Text = "z" } },
            };
            var got = Run(frames, _ => meaningResult);
            var head = got.FirstOrDefault(c => c.Results.Count > 0);
            Check(got.Count == 6 && got[^1].Done && got.Take(3).All(c => c.Results.Count == 0), $"held frames go out without their hits, Done last ({got.Count} frames)");
            Check(got[1].NewTerms.SequenceEqual(new[] { "a" }), "the held frames keep their terms");
            Check(head != null && head.Results.Count == n + 10 + 2 && head.Results[0].LineId == 2 && head.Results.Any(h => h.LineId == 7000) && head.Results.Any(h => h.LineId == 5000),
                $"the head: the first {n + 10} word hits and the 2 meaning-only lines fused, line 2 (in both) first ({head?.Results.Count})");
            Check(head != null && head.SnippetTexts.Select(t => t.LineId).OrderBy(x => x).SequenceEqual(new long[] { 5000, 7000 }), "the head carries the meaning-only lines' texts");
            Check(got[4].Results.Select(h => h.LineId).SequenceEqual(new long[] { n + 11 }), "a later frame without the lines already shown (5000)");
            var lone = Run(new List<FtsStreamChunk> { new() { Results = { Hit(1), Hit(2) } }, new() { Done = true } }, _ => new SemanticSearchResult { Ready = false, Error = "x" });
            Check(lone.Count == 3 && lone[1].Results.Select(h => h.LineId).SequenceEqual(new long[] { 1, 2 }) && lone[2].Done,
                "the meaning side not ready: the words alone, in their order");
            var failing = Run(new List<FtsStreamChunk> { new() { Results = { Hit(1) } }, new() { Done = true } }, _ => throw new IOException("gone"));
            Check(failing.Count == 3 && failing[1].Results.Count == 1, "the meaning side failing: the words alone");
            var building = Run(new List<FtsStreamChunk> { new() { Ready = false, Done = true } }, _ => meaningResult);
            Check(building.Count == 1 && !building[0].Ready, "the index being built: its frame as is");
            var stopped = Run(new List<FtsStreamChunk> { new() { Results = { Hit(1) } }, new() { Stopped = true } }, _ => meaningResult);
            Check(stopped.Count == 1 && stopped[0].Stopped, "the words' search stopped by an index change: said at once, not left waiting for more hits");
            var superseded = Run(new List<FtsStreamChunk> { new() { Results = { Hit(1) } }, new() { Superseded = true } }, _ => meaningResult);
            Check(superseded.Count == 1 && superseded[0].Superseded, "the words' search ended by a newer one: said at once");

            Console.WriteLine("== The semantic source");
            using var source = new SemanticEngineSource();
            Check(source.Find(Path.Combine(root, "none", "seforim.db")) == null, "no keyed set anywhere: none found (the pack serves)");
            Directory.CreateDirectory(SemanticFolderInstall.TargetDir);
            Check(source.Find(Path.Combine(root, "none", "seforim.db")) == null, "an empty folder of ours: none found");
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(root, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
        Console.WriteLine(_failures == 0 ? "COMBINED-SEARCH: PASS" : $"COMBINED-SEARCH: FAIL ({_failures})");
        return _failures;
    }

    /// <summary>The frames a combined search sends for these full-text frames and this meaning search.</summary>
    private static List<FtsStreamChunk> Run(List<FtsStreamChunk> fullText, Func<SemanticSearchRequest, SemanticSearchResult> meaning)
    {
        var sent = new List<FtsStreamChunk>();
        CombinedSearch.StreamAsync("q", null, null, meaning,
            async emit => { foreach (var c in fullText) await emit(c); },
            c => { sent.Add(c); return Task.CompletedTask; }, default).GetAwaiter().GetResult();
        return sent;
    }

    public static int Live(string fixturePath, string native)
    {
        _failures = 0;
        string nativePath = Path.GetFullPath(native);
        NativeLibrary.SetDllImportResolver(typeof(SemanticEngine).Assembly,
            (name, _, _) => name == "seforim_search_native" ? NativeLibrary.Load(nativePath) : IntPtr.Zero);
        using var doc = JsonDocument.Parse(File.ReadAllText(fixturePath));
        var fx = doc.RootElement;
        string fixtureVectors = fx.GetProperty("vectors_dir").GetString()!;
        string mirror = fx.GetProperty("mirror_dir").GetString()!;
        long version = fx.GetProperty("library_version").GetInt64();
        var folderSource = new SemanticFolderSource
        {
            CatalogUrl = fx.GetProperty("catalog_url").GetString()!, ApiBase = fx.GetProperty("api_base").GetString()!,
        };
        // The fixture's book 1 holds a Divine Name: books 2 and 3 only, each book's lines in its order (lineIndex from 0).
        var lines = new List<(long Book, string Text)>();
        foreach (var l in fx.GetProperty("lines").EnumerateArray())
            if (l[0].GetInt64() != 1) lines.Add((l[0].GetInt64(), l[1].GetString()!));

        string root = Path.Combine(Path.GetTempPath(), "combined-live-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        Environment.SetEnvironmentVariable("KHS_APP_ROOT", Path.Combine(root, "app"));
        SeforimDbFtsIndexCoordinator? fts = null;
        try
        {
            // An Otzaria library where Otzaria keeps it: <otzaria>/books/seforim.db, its set in <otzaria>/vectors.
            string db = Path.Combine(root, "otzaria", "books", "seforim.db");
            var ids = CreateDb(Path.GetDirectoryName(db)!, version, lines);
            fts = new SeforimDbFtsIndexCoordinator(db, Path.Combine(root, "app", "FtsIndex"), indexIsExternal: false, log: (_, _, _) => { });
            Check(WaitReady(fts), "the app's full-text index built");
            using var http = new HttpClient();
            using var library = new SemanticSearchLibrary(http);
            string query = lines[0].Text;

            Console.WriteLine("== No keyed set: the words alone");
            var lexical = Combined(fts, library, db, query, null);
            Check(lexical.Count >= 1 && lexical[0] == ids[0], $"the line itself first ({lexical.Count} lines)");

            Console.WriteLine("== Otzaria's folder in the keyed format: used in place, nothing to do");
            string tandem = OtzariaSemanticPack.VectorsDir(db);
            CopyDir(fixtureVectors, tandem);
            var before = Snapshot(tandem);
            Check(library.Status(db).Ready, "the meaning tab: ready");
            var meaning = library.Search(db, new SemanticSearchRequest { Query = query, Count = 10 });
            Check(meaning.Ready && meaning.Results.Count >= 2 && meaning.Results[0].LineId == ids[0], $"search by meaning on Otzaria's set ({meaning.Results.Count} hits, {meaning.Error})");
            Check(meaning.Results.All(h => meaning.SnippetTexts.Any(t => t.LineId == h.LineId && t.Text.Length > 0 && h.SnippetEnd == t.Text.Length)), "every hit has its line's text");
            var known = new HashSet<long>(ids);
            Check(meaning.Results.All(h => known.Contains(h.LineId) && (h.BookId == 2 || h.BookId == 3)), "every hit is a line of the library");
            var both = Combined(fts, library, db, query, null);
            Check(both.Count > lexical.Count && both[0] == ids[0], $"combined: the line itself first, and lines found by meaning ({both.Count} lines)");
            Check(both.Distinct().Count() == both.Count, "no line twice");
            var filtered = Combined(fts, library, db, query, new List<int> { 3 });
            var bookOf = ids.Select((id, i) => (id, lines[i].Book)).ToDictionary(x => x.id, x => x.Book);
            Check(filtered.Count > 0 && filtered.All(id => bookOf[id] == 3), $"the '@' filter keeps book 3 only ({filtered.Count} lines)");

            Console.WriteLine("== Install from a folder into ours: the next search follows it");
            library.KeyedVectorsInstalling = true;
            string phase = "";
            SemanticFolderInstall.Install(db, mirror, p => phase = p.Phase, default, source: folderSource);
            library.KeyedVectorsInstalling = false;
            Check(phase == "installed", "installed: " + phase);
            Check(SemanticFolderInstall.SafeFormat(SemanticFolderInstall.TargetDir) == "keyed", "our folder holds a keyed set");
            Check(SameSnapshot(before, Snapshot(tandem)), "Otzaria's folder unchanged");
            using (var probe = new SemanticEngineSource())
                Check(probe.Find(db) is { } dir && Path.GetFullPath(dir) == Path.GetFullPath(SemanticFolderInstall.TargetDir), "ours is picked first");
            var after = library.Search(db, new SemanticSearchRequest { Query = query, Count = 10 });
            Check(after.Ready && after.Results.Count > 0 && after.Results[0].LineId == ids[0], "search by meaning on our set");
        }
        finally
        {
            fts?.Shutdown();
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(root, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
        Console.WriteLine(_failures == 0 ? "COMBINED-SEARCH-LIVE: PASS" : $"COMBINED-SEARCH-LIVE: FAIL ({_failures})");
        return _failures;
    }

    /// <summary>The line ids a combined search shows, in order, over the coordinator's own stream.</summary>
    private static List<long> Combined(SeforimDbFtsIndexCoordinator fts, SemanticSearchLibrary library, string db, string query, List<int>? atBookIds)
    {
        var shown = new List<long>();
        CombinedSearch.StreamAsync(query, null, atBookIds, r => library.Search(db, r),
            emit => fts.StreamSearch(query, 10, false, 8, emit, default, atBookIds: atBookIds),
            c => { shown.AddRange(c.Results.Select(h => h.LineId)); return Task.CompletedTask; }, default).GetAwaiter().GetResult();
        return shown;
    }

    /// <summary>A seforim.db of <paramref name="lines"/> (one category, a book per book id, lineIndex from 0 in each);
    /// <paramref name="version"/>: Otzaria's library version stamp (null: none). Returns the line ids in order.</summary>
    private static List<long> CreateDb(string dir, long? version, IReadOnlyList<(long Book, string Text)> lines)
    {
        Directory.CreateDirectory(dir);
        string path = Path.Combine(dir, "seforim.db");
        using var c = new SqliteConnection("Data Source=" + path + ";Pooling=False");
        c.Open();
        using (var cmd = c.CreateCommand())
        {
            cmd.CommandText = @"
                CREATE TABLE category (id INTEGER PRIMARY KEY, parentId INTEGER, title TEXT, level INTEGER, orderIndex INTEGER);
                CREATE TABLE book (id INTEGER PRIMARY KEY, categoryId INTEGER, title TEXT, orderIndex INTEGER, isBaseBook INTEGER);
                CREATE TABLE author (id INTEGER PRIMARY KEY, name TEXT);
                CREATE TABLE book_author (bookId INTEGER, authorId INTEGER);
                CREATE TABLE line (id INTEGER PRIMARY KEY, bookId INTEGER, lineIndex INTEGER, content TEXT);
                CREATE INDEX idx_line_book_index ON line(bookId, lineIndex);
                CREATE TABLE category_closure (ancestorId INTEGER, descendantId INTEGER, depth INTEGER);
                INSERT INTO category VALUES (1, NULL, 'root', 0, 0);
                INSERT INTO category_closure VALUES (1, 1, 0);
                CREATE TABLE schema_meta(key TEXT PRIMARY KEY, value TEXT);";
            cmd.ExecuteNonQuery();
        }
        if (version != null)
            Exec(c, "INSERT INTO schema_meta VALUES('db_version', $v)", ("$v", version.Value.ToString(System.Globalization.CultureInfo.InvariantCulture)));
        foreach (long book in lines.Select(l => l.Book).Distinct())
            Exec(c, "INSERT INTO book VALUES ($id, 1, $t, $id, 1)", ("$id", book), ("$t", "book " + book));
        var ids = new List<long>();
        var at = new Dictionary<long, long>();
        using (var tx = c.BeginTransaction())
        {
            foreach (var (book, text) in lines)
            {
                long index = at.TryGetValue(book, out long n) ? n : 0;
                at[book] = index + 1;
                long id = 1000 + ids.Count;
                Exec(c, "INSERT INTO line VALUES ($id, $b, $i, $t)", ("$id", id), ("$b", book), ("$i", index), ("$t", text));
                ids.Add(id);
            }
            tx.Commit();
        }
        return ids;
    }

    private static void Exec(SqliteConnection c, string sql, params (string Name, object Value)[] args)
    {
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        foreach (var (name, value) in args) cmd.Parameters.AddWithValue(name, value);
        cmd.ExecuteNonQuery();
    }

    private static bool WaitReady(SeforimDbFtsIndexCoordinator c)
    {
        var until = DateTime.UtcNow.AddSeconds(120);
        while (DateTime.UtcNow < until)
        {
            var s = c.Status();
            if (s.IsReady && !s.IsIndexing) return true;
            if (s.Failed) return false;
            Thread.Sleep(100);
        }
        return false;
    }

    private static void CopyDir(string from, string to)
    {
        foreach (string dir in Directory.EnumerateDirectories(from, "*", SearchOption.AllDirectories))
            Directory.CreateDirectory(Path.Combine(to, Path.GetRelativePath(from, dir)));
        Directory.CreateDirectory(to);
        foreach (string file in Directory.EnumerateFiles(from, "*", SearchOption.AllDirectories))
            File.Copy(file, Path.Combine(to, Path.GetRelativePath(from, file)), overwrite: true);
    }

    /// <summary>Every file under a folder with its size and write time.</summary>
    private static Dictionary<string, (long, DateTime)> Snapshot(string dir) =>
        Directory.EnumerateFiles(dir, "*", SearchOption.AllDirectories)
            .ToDictionary(f => Path.GetRelativePath(dir, f), f => (new FileInfo(f).Length, File.GetLastWriteTimeUtc(f)));

    private static bool SameSnapshot(Dictionary<string, (long, DateTime)> a, Dictionary<string, (long, DateTime)> b)
    {
        bool same = a.Count == b.Count && a.All(kv => b.TryGetValue(kv.Key, out var v) && v == kv.Value);
        if (!same)
            foreach (var k in a.Keys.Union(b.Keys))
                if (!a.TryGetValue(k, out var x) || !b.TryGetValue(k, out var y) || x != y) Console.WriteLine("    changed: " + k);
        return same;
    }
}
