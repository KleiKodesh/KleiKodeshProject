// CI rig for the catalog (folder tree + catalog search) over extra libraries
// (.github/workflows/library-catalog-check.yml).
//
// Args: <seforim.db> <index dir> <library .db> main     <out dir>
//       <seforim.db> <index dir> <library .db> combined <out dir>
//
// main: the primary library alone. combined: the library is registered the way the settings page does
// (SeforimDbQueries.AddAdditionalLibrary). The folder tree is read with GetCategoryContents (the merged
// graph when a library is registered), the search with the app's own SeforimDbCatalogIndexCoordinator
// (Search = TOC + title hits, SearchTitles = book titles). Written to <out dir>: tree-<mode>.tsv and
// search-<mode>.tsv, which compare.py diffs across the two modes (ORDER a).
// Lines to read in the log start with TREE, SEARCH, ORDER, TIMING, RESULT.
using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbCatalog;
using KitveiHakodesh.Core.Settings;
using Microsoft.Data.Sqlite;

static class LibraryCatalogCheck
{
    const int Band = 50_000_000;
    static bool IsLib(long id) => id >= Band;
    static bool IsLib(int id) => id >= Band;
    static string Side(long id) => IsLib(id) ? "LIB " : "MAIN";

    static int failures;
    static void Fail(string what) { failures++; Console.WriteLine("RESULT FAIL " + what); }

    static readonly Regex Quotes = new("[\"'`׳״‘’“”]");
    static readonly Regex Spaces = new(@"\s+");
    static string Key(string t) => Spaces.Replace(Quotes.Replace(t ?? "", ""), " ").Trim();

    record Cat(int Id, int? Parent, string Title);
    record Bk(int Id, int? Cat, string Title);

    static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        string db = args[0], dir = args[1], libPath = Path.GetFullPath(args[2]), mode = args[3], outDir = args[4];
        bool combined = mode == "combined";
        Directory.CreateDirectory(outDir);

        var queries = new SeforimDbQueries(db);
        int slot = 0;
        if (combined)
        {
            queries.AddAdditionalLibrary(libPath, "community");
            foreach (var l in SeforimDbAdditionalLibraries.GetAll()) { Console.WriteLine($"TREE library slot {l.Slot}: {l.Label} = {l.Path}"); slot = l.Slot; }
            if (SeforimDbAdditionalLibraries.GetAll().Count == 0) { Fail("the library was not registered"); return 1; }
        }
        else if (SeforimDbAdditionalLibraries.GetAll().Count > 0) { Fail("main-only run but a library is configured"); return 1; }

        var mainCats = ReadCats(db); var mainBooks = ReadBooks(db);
        var libCats = ReadCats(libPath); var libBooks = ReadBooks(libPath);
        Console.WriteLine($"TREE source | main: {mainCats.Count} categories, {mainBooks.Count} books | library: {libCats.Count} categories, {libBooks.Count} books");

        CheckTree(queries, mode, combined, slot, outDir, mainCats, mainBooks, libCats, libBooks);
        CheckSearch(queries, db, dir, mode, combined, outDir, mainBooks, libBooks);

        Console.WriteLine(failures == 0 ? $"RESULT {mode} | ALL CHECKS PASSED" : $"RESULT {mode} | {failures} CHECK(S) FAILED");
        return failures == 0 ? 0 : 1;
    }

    // ───────────────────────── TREE ─────────────────────────

    static void CheckTree(SeforimDbQueries q, string mode, bool combined, int slot, string outDir,
                          List<Cat> mainCats, List<Bk> mainBooks, List<Cat> libCats, List<Bk> libBooks)
    {
        var sw = Stopwatch.StartNew();
        var root = q.GetCategoryContents(null);
        Console.WriteLine($"TREE {mode} | root: {root.Folders.Count} folders ({root.Folders.Count(f => IsLib(f.Id))} library-only), {root.BookIds.Count} direct books | {sw.ElapsedMilliseconds} ms");

        // Full walk: every folder once.
        sw.Restart();
        var seenFolders = new HashSet<int>(); var allBooks = new HashSet<int>();
        int folderCalls = 0, dupTitles = 0;
        var stack = new Stack<int>();
        foreach (var f in root.Folders) if (seenFolders.Add(f.Id)) stack.Push(f.Id);
        while (stack.Count > 0)
        {
            int id = stack.Pop();
            var c = q.GetCategoryContents(id); folderCalls++;
            foreach (int b in c.BookIds) allBooks.Add(b);
            var titles = new Dictionary<string, int>();
            foreach (var f in c.Folders)
            {
                if (seenFolders.Add(f.Id)) stack.Push(f.Id);
                titles[Key(f.Title)] = titles.GetValueOrDefault(Key(f.Title)) + 1;
            }
            foreach (var f in c.Folders)
                if (IsLib(f.Id) && titles[Key(f.Title)] > 1) { dupTitles++; if (dupTitles <= 3) Console.WriteLine($"TREE {mode} | duplicate folder title under {id}: {f.Title}"); }
        }
        int libBooksSeen = allBooks.Count(IsLib), mainBooksSeen = allBooks.Count - libBooksSeen;
        Console.WriteLine($"TREE {mode} | walk: {seenFolders.Count} folders ({seenFolders.Count(IsLib)} library ids), {mainBooksSeen} main books, {libBooksSeen} library books reachable | {folderCalls} calls, {sw.Elapsed.TotalSeconds:F1} s");

        // Root listing + 5 sample folders, written for the cross-mode comparison.
        var samples = root.Folders.Where(f => f.Id > 0 && !IsLib(f.Id) && f.BookCount > 0).OrderBy(f => f.Id).Take(5).ToList();
        using (var w = new StreamWriter(Path.Combine(outDir, $"tree-{mode}.tsv"), false, new UTF8Encoding(false)))
        {
            foreach (var f in root.Folders) w.WriteLine($"ROOT\tF\t{f.Id}");
            foreach (int b in root.BookIds) w.WriteLine($"ROOT\tB\t{b}");
            foreach (var s in samples)
            {
                var c = q.GetCategoryContents(s.Id);
                foreach (var f in c.Folders) w.WriteLine($"F{s.Id}\tF\t{f.Id}");
                foreach (int b in c.BookIds) w.WriteLine($"F{s.Id}\tB\t{b}");
            }
        }
        Console.WriteLine($"TREE {mode} | sample folders written: {string.Join(", ", samples.Select(s => $"{s.Id} ({s.Title})"))}");

        if (!combined)
        {
            int libIds = seenFolders.Count(IsLib) + libBooksSeen;
            Console.WriteLine($"TREE main | library ids in the tree: {libIds}");
            if (libIds > 0) Fail("main mode: library ids appear in the tree");
            return;
        }

        // Combined: the library's books and categories.
        var libCatIds = libCats.Select(c => c.Id).ToHashSet();
        var mainCatIds = mainCats.Select(c => c.Id).ToHashSet();
        var libRoots = libCats.Where(c => c.Parent == null || !libCatIds.Contains(c.Parent.Value)).ToList();
        var mainRootKeys = mainCats.Where(c => c.Parent == null || !mainCatIds.Contains(c.Parent.Value)).Select(c => Key(c.Title)).ToHashSet();
        int mergedRoots = libRoots.Count(r => mainRootKeys.Contains(Key(r.Title)));
        int ownRootsListed = root.Folders.Count(f => IsLib(f.Id));
        Console.WriteLine($"TREE combined | library root categories: {libRoots.Count} in its DB; {mergedRoots} share a main root's title (merged); {ownRootsListed} listed as own root folders (ids >= {Band:N0}); the rest joined a main folder by path");
        Console.WriteLine($"TREE combined | root listing: {root.Folders.Count} folders = {root.Folders.Count - ownRootsListed} main-id + {ownRootsListed} library-id");
        int expectedBooks = libBooks.Count(b => b.Cat != null && libCatIds.Contains(b.Cat.Value));
        Console.WriteLine($"TREE combined | library books reachable in the tree: {libBooksSeen} of {libBooks.Count} in the DB ({expectedBooks} with a category row)");
        if (libBooksSeen != expectedBooks) Fail($"tree: {libBooksSeen} library books reachable, expected {expectedBooks}");
        if (libBooksSeen == 0 || ownRootsListed + mergedRoots == 0) Fail("tree: nothing of the library shows in the merged tree");
        if (dupTitles > 0) Fail($"tree: {dupTitles} library folders listed next to a same-titled sibling (not merged)");

        // Merged nodes: a library category whose FULL path equals a main category's path is one node.
        var mainPath = PathKeys(mainCats); var libPath = PathKeys(libCats);
        var mainByPath = mainPath.GroupBy(p => p.Value).ToDictionary(g => g.Key, g => g.Select(x => x.Key).ToList());
        var libByPath = libPath.GroupBy(p => p.Value).ToDictionary(g => g.Key, g => g.Select(x => x.Key).ToList());
        var pairs = libByPath.Where(kv => kv.Value.Count == 1 && mainByPath.TryGetValue(kv.Key, out var m) && m.Count == 1)
                             .Select(kv => (Path: kv.Key, Main: mainByPath[kv.Key][0], Lib: kv.Value[0])).ToList();
        Console.WriteLine($"TREE combined | library categories whose full path equals a main category's path: {pairs.Count}");
        int Sub(List<Cat> cats, int id) => cats.Count(c => c.Parent == id);
        int Direct(List<Bk> bks, int id) => bks.Count(b => b.Cat == id);
        var ranked = pairs.Select(p => (p, lb: Direct(libBooks, p.Lib), lf: Sub(libCats, p.Lib)))
                          .Where(x => x.lb + x.lf > 0 && x.p.Path.Contains('/'))
                          .OrderByDescending(x => x.lb + x.lf).ThenBy(x => x.p.Lib).ToList();
        if (ranked.Count == 0) ranked = pairs.Select(p => (p, lb: Direct(libBooks, p.Lib), lf: Sub(libCats, p.Lib))).Where(x => x.lb + x.lf > 0).OrderByDescending(x => x.lb + x.lf).ToList();
        int shown = 0, badNodes = 0, checkedNodes = 0;
        foreach (var (p, lb, lf) in ranked.Take(100))
        {
            checkedNodes++;
            // The merged node is the main category's id; its parent's listing holds it once.
            var node = q.GetCategoryContents(p.Main);
            var mainCat = mainCats.First(c => c.Id == p.Main);
            var siblings = q.GetCategoryContents(mainCat.Parent).Folders;
            int sameTitle = siblings.Count(f => Key(f.Title) == Key(mainCat.Title));
            bool libSibling = siblings.Any(f => IsLib(f.Id) && Key(f.Title) == Key(mainCat.Title));
            int mb = Direct(mainBooks, p.Main), mf = Sub(mainCats, p.Main);
            var libGlobalBooks = libBooks.Where(b => b.Cat == p.Lib).Select(b => slot * Band + b.Id).ToList();
            int libBooksInNode = libGlobalBooks.Count(node.BookIds.Contains);
            bool ok = sameTitle >= 1 && !libSibling && libBooksInNode == lb && node.BookIds.Count(i => !IsLib(i)) == mb
                      && node.Folders.Count >= Math.Max(mf, lf) && node.Folders.Count <= mf + lf;
            if (shown < 3 || !ok)
            {
                Console.WriteLine($"TREE merged node | {p.Path} | main id {p.Main}: {mf} folders + {mb} books | library id {p.Lib}: {lf} folders + {lb} books | merged: {node.Folders.Count} folders + {node.BookIds.Count} books ({node.BookIds.Count(IsLib)} library) | listed in parent {sameTitle}x, library twin listed: {libSibling} | {(ok ? "OK" : "BAD")}");
                if (shown < 3) shown++;
            }
            if (!ok) { badNodes++; if (badNodes >= 3) break; }
        }
        Console.WriteLine($"TREE combined | merged nodes checked: {checkedNodes} | bad: {badNodes}");
        if (pairs.Count == 0) Fail("tree: no library category merged into a main category (no equal full paths)");
        if (badNodes > 0) Fail($"tree: {badNodes}+ merged nodes wrong");
    }

    static Dictionary<int, string> PathKeys(List<Cat> cats)
    {
        var byId = cats.ToDictionary(c => c.Id); var memo = new Dictionary<int, string>();
        string Of(int id, int depth)
        {
            if (memo.TryGetValue(id, out var m)) return m;
            var c = byId[id];
            string p = c.Parent is int pa && byId.ContainsKey(pa) && depth < 50 ? Of(pa, depth + 1) + "/" + Key(c.Title) : Key(c.Title);
            return memo[id] = p;
        }
        foreach (var c in cats) Of(c.Id, 0);
        return memo;
    }

    // ───────────────────────── SEARCH + ORDER ─────────────────────────

    record Hit(int BookId, int Level, int LineIndex, string FullPath, string TocPath, int[] Ancestors);

    static void CheckSearch(SeforimDbQueries q, string db, string dir, string mode, bool combined, string outDir, List<Bk> mainBooks, List<Bk> libBooks)
    {
        if (Directory.Exists(dir)) Directory.Delete(dir, true);
        var coord = new SeforimDbCatalogIndexCoordinator(() => db, dir,
            (level, msg, ex) => Console.WriteLine($"  [{level}] {msg}{(ex == null ? "" : " | " + ex.Message)}"),
            () => q.GetHiddenCategoryIds());
        var sw = Stopwatch.StartNew();
        coord.EnsureIndex();
        long lastPrint = 0;
        while (coord.IsIndexing)
        {
            Thread.Sleep(1000);
            if (sw.ElapsedMilliseconds - lastPrint > 30_000) { lastPrint = sw.ElapsedMilliseconds; Console.WriteLine($"  {mode}: indexing {coord.BuiltBooks} / {coord.TotalBooks} books, {sw.Elapsed.TotalSeconds:F0} s"); }
        }
        SqliteConnection.ClearAllPools();
        Console.WriteLine($"TIMING {mode} | catalog index build {sw.Elapsed.TotalSeconds:F1} s | built books {coord.BuiltBooks} / {coord.TotalBooks}");
        if (coord.LastBuildFailure != null) { Fail("catalog index build failed: " + coord.LastBuildFailure); return; }
        if (!coord.TryGetSearchableIndex(out var index)) { Fail("catalog index not searchable after the build"); return; }
        Console.WriteLine($"SEARCH {mode} | index documents: {index.DocCount():N0}");

        // The queries. Main and library titles are picked the same way in both modes.
        var libTitleSet = libBooks.Select(b => Key(b.Title)).GroupBy(t => t).ToDictionary(g => g.Key, g => g.Count());
        var mainTitleSet = mainBooks.Select(b => Key(b.Title)).GroupBy(t => t).ToDictionary(g => g.Key, g => g.Count());
        string mainTitle = new[] { "אורח חיים", "קצות החושן", "ספר החינוך", "משנה תורה", "תניא" }
            .FirstOrDefault(t => mainTitleSet.GetValueOrDefault(t) == 1 && !libTitleSet.ContainsKey(t))
            ?? mainBooks.OrderBy(b => b.Id).Select(b => Key(b.Title)).First(t => t.Contains(' ') && t.Length >= 8 && mainTitleSet[t] == 1 && !libTitleSet.ContainsKey(t));
        string libTitle = libBooks.OrderBy(b => b.Id).Select(b => Key(b.Title))
            .First(t => t.Split(' ').Length >= 2 && t.Length >= 8 && t.Length <= 40 && libTitleSet[t] == 1 && !mainTitleSet.ContainsKey(t));
        var queryList = new List<string> { mainTitle, libTitle,
            "מדרש", "תלמוד", "שולחן ערוך", "רמב\"ם",
            "פרק ראשון", "בית המקדש", "בראשית רבה",
            "הלכות שבת", "אורח חיים", "אהבת ישראל" };
        queryList = queryList.Distinct().ToList();
        Console.WriteLine($"SEARCH {mode} | main title query: {mainTitle} | library-only title query: {libTitle}");

        var tocByQuery = new Dictionary<string, List<Hit>>(); var titleByQuery = new Dictionary<string, List<int>>();
        using var w = new StreamWriter(Path.Combine(outDir, $"search-{mode}.tsv"), false, new UTF8Encoding(false));
        var allIds = new HashSet<int>();
        foreach (string qu in queryList)
        {
            var tocTimes = new List<double>(); var titleTimes = new List<double>();
            List<Hit> toc = null; List<int> titles = null;
            for (int run = 0; run < 3; run++)
            {
                var t = Stopwatch.StartNew();
                var r = coord.Search(qu);
                tocTimes.Add(t.Elapsed.TotalMilliseconds);
                if (!r.Ready || r.Error != null) { Fail($"Search '{qu}' not ok: ready={r.Ready} error={r.Error}"); return; }
                toc = r.Results.Select(h => new Hit(h.BookId, h.Level, h.LineIndex, h.FullTocPath, h.TocPath, h.CategoryAncestors)).ToList();
                t.Restart();
                var tr = coord.SearchTitles(qu);
                titleTimes.Add(t.Elapsed.TotalMilliseconds);
                if (!tr.Ready || tr.Error != null) { Fail($"SearchTitles '{qu}' not ok: ready={tr.Ready} error={tr.Error}"); return; }
                titles = tr.BookIds.ToList();
            }
            tocTimes.Sort(); titleTimes.Sort();
            tocByQuery[qu] = toc; titleByQuery[qu] = titles;
            foreach (var h in toc) { allIds.Add(h.BookId); w.WriteLine($"TOC\t{qu}\t{h.BookId}\t{h.Level}\t{h.LineIndex}\t{h.FullPath}"); }
            foreach (int b in titles) { allIds.Add(b); w.WriteLine($"TITLE\t{qu}\t{b}"); }
            Console.WriteLine($"TIMING {mode} | {qu,-22} | Search {tocTimes[1]:F1} ms ({toc.Count} results) | SearchTitles {titleTimes[1]:F1} ms ({titles.Count} results)");
        }

        // Book info for every id seen (dangling ids = missing rows).
        var info = new Dictionary<int, BookSummaryRow>();
        foreach (var chunk in allIds.Chunk(400))
            foreach (var row in q.GetBookSummaries(chunk.ToList())) info[row.Id] = row;
        string TitleOf(int id) => info.TryGetValue(id, out var r) ? r.Title : "(MISSING)";

        foreach (string qu in queryList)
        {
            var toc = tocByQuery[qu]; var titles = titleByQuery[qu];
            Console.WriteLine($"SEARCH {mode} | query '{qu}' | Search: {toc.Count} results ({toc.Count(h => IsLib(h.BookId))} library) | SearchTitles: {titles.Count} results ({titles.Count(IsLib)} library)");
            int rank = 0;
            foreach (var h in toc.Take(10))
                Console.WriteLine($"SEARCH {mode} |   toc #{++rank} | {Side(h.BookId)} | level {h.Level} | book {h.BookId} {TitleOf(h.BookId)} | {h.TocPath}");
            rank = 0;
            foreach (int b in titles.Take(10))
                Console.WriteLine($"SEARCH {mode} |   title #{++rank} | {Side(b)} | book {b} {TitleOf(b)} | {(info.TryGetValue(b, out var r) ? string.Join(" > ", r.CategoryPath) : "")}");
        }

        // ORDER b: an exact-title query ranks that book first.
        var exactTitles = new List<string> { mainTitle };
        if (combined) exactTitles.Add(libTitle);
        foreach (var title in exactTitles)
        {
            int exactId = info.Values.Where(r => Key(r.Title) == title).Select(r => r.Id).DefaultIfEmpty(0).First();
            var titles = titleByQuery[title]; var toc = tocByQuery[title];
            int titleRank = exactId == 0 ? -1 : titles.IndexOf(exactId) + 1;
            int tocRank = exactId == 0 ? -1 : toc.FindIndex(h => h.BookId == exactId && h.Level == 0) + 1;
            bool titleFirst = titles.Count > 0 && Key(TitleOf(titles[0])) == title;
            bool tocFirst = toc.Count > 0 && Key(TitleOf(toc[0].BookId)) == title && toc[0].Level == 0;
            Console.WriteLine($"ORDER b {mode} | exact title '{title}' ({(IsLib(exactId) ? "library" : "main")} book {exactId}) | SearchTitles rank {titleRank} -> {(titleFirst ? "PASS" : "FAIL")} | Search level-0 rank {tocRank} -> {(tocFirst ? "PASS" : "FAIL")}");
            if (!titleFirst) Fail($"order b {mode}: SearchTitles '{title}': first is {(titles.Count > 0 ? titles[0] + " " + TitleOf(titles[0]) : "none")}");
            if (!tocFirst) Fail($"order b {mode}: Search '{title}': first is {(toc.Count > 0 ? toc[0].BookId + " " + TitleOf(toc[0].BookId) + " level " + toc[0].Level : "none")}");
        }

        // ORDER c: every id resolves; the stored folder ids of sampled hits equal the merged tree chain.
        int dangling = allIds.Count(id => !info.ContainsKey(id));
        Console.WriteLine($"ORDER c {mode} | result book ids resolved: {allIds.Count - dangling} of {allIds.Count} (dangling {dangling}) -> {(dangling == 0 ? "PASS" : "FAIL")}");
        if (dangling > 0) Fail($"order c {mode}: {dangling} dangling book ids, e.g. {string.Join(",", allIds.Where(id => !info.ContainsKey(id)).Take(5))}");

        int checkedHits = 0, badPath = 0;
        foreach (string qu in queryList)
        {
            var picks = new List<Hit>();
            var toc = tocByQuery[qu];
            picks.AddRange(toc.Where(h => !IsLib(h.BookId)).Take(2));
            picks.AddRange(toc.Where(h => IsLib(h.BookId)).Take(2));
            foreach (var h in picks)
            {
                checkedHits++;
                var chain = q.GetBookCategoryChains(new List<int> { h.BookId }).FirstOrDefault()?.CategoryIds;
                if (chain == null || chain.Count == 0) { badPath++; Console.WriteLine($"ORDER c {mode} | '{qu}' book {h.BookId}: no tree chain"); continue; }
                var scoped = coord.Search(qu, new[] { chain[^1] });
                var same = scoped.Results.FirstOrDefault(s => s.BookId == h.BookId);
                var expected = Enumerable.Reverse(chain).ToArray();   // own first, then each parent
                if (same == null || !same.CategoryAncestors.SequenceEqual(expected))
                {
                    badPath++;
                    if (badPath <= 5) Console.WriteLine($"ORDER c {mode} | '{qu}' book {h.BookId} {TitleOf(h.BookId)}: stored folders [{(same == null ? "book not found in scoped search" : string.Join(",", same.CategoryAncestors))}] != tree chain [{string.Join(",", expected)}]");
                }
            }
        }
        Console.WriteLine($"ORDER c {mode} | stored folder ids = merged tree chain for {checkedHits - badPath} of {checkedHits} sampled hits -> {(badPath == 0 ? "PASS" : "FAIL")}");
        if (badPath > 0) Fail($"order c {mode}: {badPath} hits whose stored folders differ from the tree");
        if (combined && !(tocByQuery.Values.Any(l => l.Any(h => IsLib(h.BookId))) && titleByQuery.Values.Any(l => l.Any(IsLib))))
            Fail("no query returned a library book");
    }

    // ───────────────────────── DB reading ─────────────────────────

    static List<Cat> ReadCats(string path)
    {
        var list = new List<Cat>();
        using var c = new SqliteConnection("Data Source=" + path + ";Mode=ReadOnly"); c.Open();
        using var cmd = c.CreateCommand(); cmd.CommandText = "SELECT id, parentId, title FROM category";
        using var r = cmd.ExecuteReader();
        while (r.Read()) list.Add(new Cat(r.GetInt32(0), r.IsDBNull(1) ? null : r.GetInt32(1), r.IsDBNull(2) ? "" : r.GetString(2)));
        return list;
    }

    static List<Bk> ReadBooks(string path)
    {
        var list = new List<Bk>();
        using var c = new SqliteConnection("Data Source=" + path + ";Mode=ReadOnly"); c.Open();
        using var cmd = c.CreateCommand(); cmd.CommandText = "SELECT id, categoryId, title FROM book";
        using var r = cmd.ExecuteReader();
        while (r.Read()) list.Add(new Bk(r.GetInt32(0), r.IsDBNull(1) ? null : r.GetInt32(1), r.IsDBNull(2) ? "" : r.GetString(2)));
        return list;
    }
}
