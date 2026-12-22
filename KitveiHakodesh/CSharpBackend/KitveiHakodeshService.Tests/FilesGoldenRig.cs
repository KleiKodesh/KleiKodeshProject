using System.Diagnostics;
using System.Text;
using KitveiHakodesh.Core.LocalFiles;
using KitveiHakodesh.Core.UserSpace;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Golden-result rig for the local-file searches, the file-index twin of <see cref="GoldenRig"/>:
/// opens an existing file index (build one with --userspace-copyindex), runs a fixed query set
/// through the unscoped search (as LocateAsync orders it) and the folder-scoped search (as the
/// UserSpace search orders it) under the index's three largest top folders, and writes the
/// full ordered paths to &lt;outDir&gt;/results-&lt;tag&gt;.txt (diff two tags by file). The query
/// set is generated once (queries.txt, deterministic seed) from the index's own paths, then
/// reused by every later tag.
///
///   --files-golden &lt;indexDir&gt; &lt;outDir&gt; &lt;tag&gt;
///   --files-golden-synth &lt;workDir&gt; &lt;tag&gt;   (no crawler, any OS: a fresh index at
///     &lt;workDir&gt;/index-&lt;tag&gt; built through RebuildFrom from a deterministic synthetic
///     path list, &lt;workDir&gt;/paths.txt, written once and reused; then the rig above).
///     The Lucene baseline is committed in golden/files (paths, queries, folders, results-lucene;
///     paths.txt regenerates byte-identical from the seed): copy it into a workDir and run a new tag.
/// </summary>
internal static class FilesGoldenRig
{
    private const int MaxListed = 300;   // per query and search: enough to see every reorder that matters

    public static int Run(string indexDir, string outDir, string tag)
    {
        Directory.CreateDirectory(outDir);
        using var index = new LocalFileIndex(indexDir);
        var paths = AllPaths(index);
        Console.WriteLine($"docs: {paths.Count}");
        return RunQueries(paths, outDir, tag, (q, folders) => (index.Search(q, null, folders, 0, out int total), total));
    }

    /// <summary>The rig's query loop over any search with LocalFileIndex.Search's contract
    /// (folders null = unscoped): the Lucene index or the engine port.</summary>
    private static int RunQueries(List<string> paths, string outDir, string tag,
        Func<string, IReadOnlyCollection<string>?, (List<PathEntry> Entries, int Total)> search)
    {

        string folderFile = Path.Combine(outDir, "folders.txt");
        if (!File.Exists(folderFile))
            File.WriteAllLines(folderFile, LargestTopFolders(paths, 3), new UTF8Encoding(false));
        var folders = File.ReadAllLines(folderFile, Encoding.UTF8);

        string queryFile = Path.Combine(outDir, "queries.txt");
        if (!File.Exists(queryFile))
            File.WriteAllLines(queryFile, GenerateQueries(paths), new UTF8Encoding(false));
        var queries = File.ReadAllLines(queryFile, Encoding.UTF8);
        Console.WriteLine($"queries: {queries.Length}  folders: {string.Join(" | ", folders)}");

        var roots = folders.Select(f => new UserSpaceRoot(null, f)).ToList();
        var sb = new StringBuilder();
        var unscopedMs = new List<double>();
        var scopedMs = new List<double>();
        for (int q = 0; q < queries.Length; q++)
        {
            var sw = Stopwatch.StartNew();
            var (entries, total) = search(queries[q], null);
            unscopedMs.Add(sw.Elapsed.TotalMilliseconds);
            sb.Append(q).Append("\tU\t").Append(total).Append('\t');
            AppendPaths(sb, entries.Select(e => e.DateMs == "0" ? e.Path : e.Path + "@" + e.DateMs));   // a real file's date with it

            sw.Restart();
            var (scoped, scopedTotal) = search(queries[q], folders);
            var ranked = UserSpaceSearch.Rank(queries[q], roots, null, scoped, CancellationToken.None);
            scopedMs.Add(sw.Elapsed.TotalMilliseconds);
            sb.Append(q).Append("\tF\t").Append(scopedTotal).Append('\t');
            AppendPaths(sb, ranked.Select(h => h.FilePath));
        }
        File.WriteAllText(Path.Combine(outDir, "results-" + tag + ".txt"), sb.ToString(), new UTF8Encoding(false));
        Console.WriteLine($"unscoped ms: {Stats(unscopedMs)}");
        Console.WriteLine($"scoped   ms: {Stats(scopedMs)}");
        Slowest("unscoped", unscopedMs, queries);
        Slowest("scoped", scopedMs, queries);
        return 0;
    }

    /// <summary>--files-engine-smoke &lt;dir&gt;: the engine's documents API from this host (native
    /// library loads, create / add / commit with payload / wildcard search / fast column /
    /// positions / reopen). Exit 0 when every check holds.</summary>
    public static int EngineSmoke(string dir)
    {
        if (Directory.Exists(dir)) Directory.Delete(dir, true);
        int failures = 0;
        void Check(bool ok, string what) { if (!ok) failures++; Console.WriteLine((ok ? "  ok:   " : "  FAIL: ") + what); }
        const string spec = """
            {"fields":[
              {"name":"path","type":"text","indexed":true,"fast":true,"stored":true},
              {"name":"date","type":"u64","fast":true,"stored":true},
              {"name":"name_seq","type":"text","indexed":true,"positions":true}]}
            """;
        using (var index = global::KitveiHakodesh.Search.DocumentsIndex.Create(dir, spec))
        {
            using (var w = index.OpenWriter(50L << 20, 1))
            {
                w.Add("""
                    [{"path":"c:\\a\\one two.pdf","date":5,"name_seq":{"text":"one two","tokens":[{"text":"one","position":0},{"text":"two","position":1}]}},
                     {"path":"c:\\b\\two two.txt","date":7,"name_seq":{"text":"two two","tokens":[{"text":"two","position":0},{"text":"two","position":1}]}}]
                    """);
                w.Commit("format=7");
            }
            index.Reload();
            Check(index.Info().NumDocs == 2 && index.Info().Payload == "format=7", "two docs, payload kept");
            using var m = index.Search("""{"type":"wildcard","field":"path","pattern":"*two*"}""",
                """{"fast":["path","date"],"positions":[{"field":"name_seq","value":"two"}]}""");
            Check(m.Count == 2, "wildcard *two* on path: 2 matches");
            var paths = m.Strings(0);
            var dates = m.Numbers(1);
            var pos = m.Positions(0);
            Check(paths.Length == 2 && paths[1][0] == "c:\\b\\two two.txt", "path fast column");
            Check(dates.Values.Length == 2 && dates.Values[1] == 7, "date fast column");
            Check(pos.Counts.Length == 2 && pos.Counts[0] == 1 && pos.Counts[1] == 2, "name_seq positions per match");
        }
        using (var again = global::KitveiHakodesh.Search.DocumentsIndex.Open(dir))
            Check(again.Info().NumDocs == 2, "reopened");
        Console.WriteLine(failures == 0 ? "engine smoke: ok" : $"engine smoke: {failures} failure(s)");
        return failures == 0 ? 0 : 1;
    }

    /// <summary>Dates: a few hundred of the paths exist as REAL files with set mtimes while
    /// <paramref name="build"/> runs. Off Windows a file name may hold ':' and '\', so each
    /// Windows-shaped path is one file name in &lt;workDir&gt;/dated, and the build runs with that
    /// folder as the current directory (the index reads a date through the path as given). On
    /// Windows the subset is skipped.</summary>
    private static void WithDatedFiles(string workDir, IReadOnlyList<string> paths, Action build)
    {
        string datedDir = Path.Combine(workDir, "dated");
        string oldCwd = Environment.CurrentDirectory;
        if (!OperatingSystem.IsWindows())
        {
            if (Directory.Exists(datedDir)) Directory.Delete(datedDir, true);
            Directory.CreateDirectory(datedDir);
            var dated = paths.Where(p => p.LastIndexOf('.') > p.LastIndexOf('\\') && Encoding.UTF8.GetByteCount(p) <= 200).ToList();
            var epoch = new DateTime(2015, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            for (int i = 0; i < dated.Count; i += Math.Max(1, dated.Count / 300))
            {
                string f = Path.Combine(datedDir, dated[i]);
                File.WriteAllBytes(f, Array.Empty<byte>());
                File.SetLastWriteTimeUtc(f, epoch.AddMinutes(i * 7919L % 5_000_000));
            }
            Environment.CurrentDirectory = datedDir;
        }
        try { build(); }
        finally { Environment.CurrentDirectory = oldCwd; }
    }

    /// <summary>--files-addin-check &lt;workDir&gt;: the live index's Otzaria add-in enrichment on
    /// Windows paths, on any OS. Builds a LocalFileIndex over two plugin folders (one nested as
    /// installed\{id}\current with an "entrypoint", one dropped straight in plugins\ with none),
    /// runs the enrichment and checks each entry point is found by its add-in name. Off Windows
    /// each Windows path is one file name in the current folder (as WithDatedFiles). Also checks
    /// ParentFolder / JoinPath against Path.GetDirectoryName / Path.Combine's Windows results.</summary>
    public static int AddinCheck(string workDir)
    {
        int failures = 0;
        void Check(bool ok, string name) { Console.WriteLine((ok ? "ok   " : "FAIL ") + name); if (!ok) failures++; }

        Check(LocalFileIndex.ParentFolder(@"c:\a\b.txt") == @"c:\a", @"ParentFolder c:\a\b.txt");
        Check(LocalFileIndex.ParentFolder(@"c:\a") == @"c:\", @"ParentFolder c:\a");
        Check(LocalFileIndex.ParentFolder(@"c:\") == null, @"ParentFolder c:\ (root)");
        Check(LocalFileIndex.ParentFolder(@"c:\a\b\") == @"c:\a\b", @"ParentFolder trailing separator");
        Check(LocalFileIndex.ParentFolder("name.txt") == null, "ParentFolder bare name");
        Check(LocalFileIndex.JoinPath(@"c:\a", "m.json") == @"c:\a\m.json", "JoinPath Windows folder");
        Check(LocalFileIndex.JoinPath(@"c:\", "m.json") == @"c:\m.json", "JoinPath root");

        Directory.CreateDirectory(workDir);
        string filesDir = Path.Combine(workDir, "addin-files");
        if (Directory.Exists(filesDir)) Directory.Delete(filesDir, true);
        Directory.CreateDirectory(filesDir);
        string root = OperatingSystem.IsWindows() ? Path.GetFullPath(filesDir).ToLowerInvariant() + "\\" : @"c:\";
        string nested = root + @"otzaria\plugins\installed\zebra-id\current";
        string dropped = root + @"otzaria\plugins\quaggatool";
        var files = new Dictionary<string, string>
        {
            [nested + @"\manifest.json"] = "{\"name\": \"Zebra Viewer\", \"entrypoint\": \"dist/app.html\"}",
            [nested + @"\dist\app.html"] = "<html/>",
            [nested + @"\readme.txt"] = "x",
            [dropped + @"\manifest.json"] = "{\"name\":\"Quagga Tool\"}",
            [dropped + @"\index.html"] = "<html/>",
            [root + @"other\zebra notes.txt"] = "x",
        };
        foreach (var (path, text) in files)
        {
            string onDisk = OperatingSystem.IsWindows() ? path : Path.Combine(filesDir, path);
            if (OperatingSystem.IsWindows()) Directory.CreateDirectory(Path.GetDirectoryName(onDisk)!);
            File.WriteAllText(onDisk, text);
        }

        string indexDir = Path.Combine(workDir, "addin-index");
        if (Directory.Exists(indexDir)) Directory.Delete(indexDir, true);
        string oldCwd = Environment.CurrentDirectory;
        if (!OperatingSystem.IsWindows()) Environment.CurrentDirectory = filesDir;
        try
        {
            using var index = new LocalFileIndex(indexDir);
            index.RebuildFrom(files.Keys);
            index.EnrichOtzariaAddins(null);
            Check(index.Count() == files.Count, $"enrichment updates in place ({index.Count()} docs)");
            var zebra = index.Search("viewer", null, 0, out _);
            Check(zebra.Count == 1 && zebra[0].Path == (nested + @"\dist\app.html").ToLowerInvariant()
                  && zebra[0].AddinName.EndsWith("Zebra Viewer", StringComparison.Ordinal),
                "nested plugin: entry point found by its add-in name (original case)");
            var quagga = index.Search("quagga tool", null, 0, out _);
            Check(quagga.Count >= 1 && quagga[0].Path == (dropped + @"\index.html").ToLowerInvariant()
                  && quagga[0].AddinName.EndsWith("Quagga Tool", StringComparison.Ordinal),
                "plugin in plugins\\ without entrypoint: index.html carries the name");
            var notes = index.Search("zebra", null, 0, out _);
            Check(notes.Any(e => e.Path.EndsWith("zebra notes.txt", StringComparison.Ordinal) && e.AddinName == ""),
                "a file outside the plugins folder gets no add-in name");
        }
        finally { Environment.CurrentDirectory = oldCwd; }
        Console.WriteLine(failures == 0 ? "addin check: all passed" : $"addin check: {failures} failed");
        return failures == 0 ? 0 : 1;
    }

    /// <summary>--files-golden-engine &lt;workDir&gt; &lt;tag&gt;: the search port's check. Builds the
    /// engine index from &lt;workDir&gt;/paths.txt (with the dated subset) through EngineWriter and
    /// runs the rig's queries (&lt;workDir&gt;/queries.txt, folders.txt) through
    /// LocalFileIndex.EngineSearchView.SearchUnderFolders into results-&lt;tag&gt;.txt, to diff against the
    /// Lucene baseline (golden/files/results-lucene.txt).</summary>
    public static int RunEngine(string workDir, string tag)
    {
        var paths = File.ReadAllLines(Path.Combine(workDir, "paths.txt"), Encoding.UTF8);
        string indexDir = Path.Combine(workDir, "engine-" + tag);
        if (Directory.Exists(indexDir)) Directory.Delete(indexDir, true);
        var sw = Stopwatch.StartNew();
        using var engine = global::KitveiHakodesh.Search.DocumentsIndex.Create(indexDir, LocalFileIndex.EngineSchemaSpec);
        WithDatedFiles(workDir, paths, () =>
        {
            using var w = new LocalFileIndex.EngineWriter(engine.OpenWriter(64L << 20, 1));
            foreach (var p in paths) w.AddDocument(LocalFileIndex.DocumentParts.Of(p, null));
        });
        engine.Reload();
        Console.WriteLine($"engine build: {paths.Length} paths in {sw.ElapsedMilliseconds} ms");
        var indexed = paths.Select(p => p.ToLowerInvariant()).ToList();
        using var view = new LocalFileIndex.EngineSearchView(engine);
        return RunQueries(indexed, workDir, tag, (q, folders) =>
            (view.SearchUnderFolders(q, null, folders, null, 0, out int total), total));
    }

    public static int RunSynthetic(string workDir, string tag)
    {
        Directory.CreateDirectory(workDir);
        string pathFile = Path.Combine(workDir, "paths.txt");
        if (!File.Exists(pathFile))
            File.WriteAllLines(pathFile, SyntheticPaths(), new UTF8Encoding(false));
        var paths = File.ReadAllLines(pathFile, Encoding.UTF8);
        string indexDir = Path.Combine(workDir, "index-" + tag);
        if (Directory.Exists(indexDir)) Directory.Delete(indexDir, true);
        var sw = Stopwatch.StartNew();
        WithDatedFiles(workDir, paths, () =>
        {
            using var index = new LocalFileIndex(indexDir);
            index.RebuildFrom(paths);
        });
        Console.WriteLine($"synthetic build: {paths.Length} paths in {sw.ElapsedMilliseconds} ms");

        string queryFile = Path.Combine(workDir, "queries.txt");
        if (!File.Exists(queryFile))
        {
            // The standard set, plus queries that reach the alias fields (Torat Emet titles) and
            // quoted acronyms, which random queries would rarely hit.
            var rnd = new Random(7);
            var qs = GenerateQueries(paths.Select(p => p.ToLowerInvariant()).ToList());
            var titles = paths.SelectMany(p => global::KitveiHakodesh.Core.LocalFiles.ToratEmet.ToratEmetNames.OwnNameSearchTerms(p))
                .Distinct(StringComparer.Ordinal).OrderBy(t => t, StringComparer.Ordinal).ToList();
            for (int i = 0; i < 20 && titles.Count > 0; i++)
            {
                var t = titles[rnd.Next(titles.Count)].Split(' ', StringSplitOptions.RemoveEmptyEntries);
                if (t.Length == 0) continue;
                qs.Add(t[0]);
                if (t.Length > 1) qs.Add(t[0] + " " + t[^1]);
            }
            var quoted = paths.SelectMany(p => p.Substring(p.LastIndexOf('\\') + 1).Split(' ', '_', '-', '.'))
                .Where(w => w.Contains('"') || w.Contains('\'')).Distinct(StringComparer.Ordinal).OrderBy(w => w, StringComparer.Ordinal).ToList();
            for (int i = 0; i < 15 && quoted.Count > 0; i++)
            {
                string w = quoted[rnd.Next(quoted.Count)];
                qs.Add(w);
                qs.Add(w.Replace("\"", "").Replace("'", ""));
            }
            // Words cut from real file names (the standard set leans on whole-path tokens): one
            // word, two in typed and reversed order, a word prefix, a folder word + a name word.
            var files = paths.Where(p => p.LastIndexOf('.') > p.LastIndexOf('\\')).ToList();
            string[] Parts(string p) => p.Substring(p.LastIndexOf('\\') + 1).Split(new[] { ' ', '_', '-', '.', '(', ')' }, StringSplitOptions.RemoveEmptyEntries);
            for (int i = 0; i < 80; i++)
            {
                string p = files[rnd.Next(files.Count)];
                var w = Parts(p);
                if (w.Length == 0) continue;
                switch (i % 5)
                {
                    case 0: qs.Add(w[0]); break;
                    case 1: qs.Add(w[0] + " " + w[^1]); break;
                    case 2: qs.Add(w[^1] + " " + w[0]); break;
                    case 3: qs.Add(w[0].Length > 3 ? w[0].Substring(0, 3) : w[0]); break;
                    case 4:
                        var dirs = p.Split('\\');
                        qs.Add(dirs[rnd.Next(1, dirs.Length - 1)].Split(' ')[0] + " " + w[0]);
                        break;
                }
            }
            File.WriteAllLines(queryFile, qs.Distinct(StringComparer.Ordinal), new UTF8Encoding(false));
        }
        return Run(indexDir, workDir, tag);
    }

    /// <summary>A deterministic, Windows-shaped list of files and folders on three drives: Hebrew
    /// (letters, a few marks, quoted acronyms with " and '), Latin in mixed case, numbers, repeated
    /// words, several separators, deep and shallow folders, one name in many folders, and real
    /// Torat Emet book paths (alias fields). Hebrew is built from code points only.</summary>
    private static List<string> SyntheticPaths()
    {
        var rnd = new Random(20261207);
        string HebWord(int min, int max)
        {
            var sb = new StringBuilder();
            int n = rnd.Next(min, max + 1);
            for (int i = 0; i < n; i++)
            {
                sb.Append((char)(0x05D0 + rnd.Next(27)));
                if (rnd.Next(40) == 0) sb.Append((char)(0x05B0 + rnd.Next(13)));   // a vowel mark now and then
            }
            return sb.ToString();
        }
        string[] syll = { "ka", "to", "rah", "she", "vet", "mi", "dor", "lev", "an", "ot", "zar", "ia", "tal", "mud", "be", "ra" };
        string LatWord()
        {
            var sb = new StringBuilder();
            int n = rnd.Next(1, 4);
            for (int i = 0; i < n; i++) sb.Append(syll[rnd.Next(syll.Length)]);
            string w = sb.ToString();
            return rnd.Next(5) switch { 0 => w.ToUpperInvariant(), 1 => char.ToUpperInvariant(w[0]) + w.Substring(1), _ => w };
        }
        string Acronym() => HebWord(1, 3) + (rnd.Next(3) == 0 ? "'" : "\"") + HebWord(1, 1);

        var vocab = new List<string>();
        for (int i = 0; i < 400; i++) vocab.Add(HebWord(2, 7));
        for (int i = 0; i < 250; i++) vocab.Add(LatWord());
        for (int i = 0; i < 60; i++) vocab.Add(Acronym());
        for (int i = 0; i < 40; i++) vocab.Add(rnd.Next(1, 2000).ToString(System.Globalization.CultureInfo.InvariantCulture));
        // Real acronyms (the catalog's abbreviation keys, one word) with the quote put back, so
        // quoted_keys and the quoted-form ranking key get documents.
        var abbrev = global::KitveiHakodesh.Core.SeforimDbCatalog.SeforimDbCatalogTextNormalizer.AbbreviationEntries
            .Select(e => e.Key).Where(k => k.Length >= 2 && !k.Contains(' ')).OrderBy(k => k, StringComparer.Ordinal).ToList();
        for (int i = 0; i < 40 && abbrev.Count > 0; i++)
        {
            string k = abbrev[rnd.Next(abbrev.Count)];
            vocab.Add(k.Substring(0, k.Length - 1) + (rnd.Next(4) == 0 ? "'" : "\"") + k[^1]);
        }
        string V() => vocab[rnd.Next(vocab.Count)];
        string[] seps = { " ", " ", " ", "_", "-", ".", " - " };
        string Name(int words)
        {
            var parts = new List<string>();
            for (int i = 0; i < words; i++) parts.Add(parts.Count > 0 && rnd.Next(12) == 0 ? parts[rnd.Next(parts.Count)] : V());
            var sb = new StringBuilder(parts[0]);
            for (int i = 1; i < parts.Count; i++) sb.Append(seps[rnd.Next(seps.Length)]).Append(parts[i]);
            if (rnd.Next(10) == 0) sb.Append(" (").Append(rnd.Next(1, 9)).Append(')');
            return sb.ToString();
        }
        string[] exts = { ".pdf", ".pdf", ".docx", ".doc", ".txt", ".html", ".jpg", ".log", "" };
        string[] tops =
        {
            @"c:\users\admin\documents", @"c:\users\admin\downloads", @"c:\program files", @"c:\otzaria\books",
            @"d:\seforim", @"d:\archive\2019", @"e:\backup", @"c:\kitvei hakodesh",
        };
        var outPaths = new SortedSet<string>(StringComparer.Ordinal);
        for (int f = 0; f < 2500; f++)
        {
            string folder = tops[rnd.Next(tops.Length)];
            int depth = rnd.Next(0, 6);
            for (int d = 0; d < depth; d++) { folder += "\\" + Name(rnd.Next(1, 4)); outPaths.Add(folder); }
            int files = rnd.Next(1, 12);
            for (int i = 0; i < files; i++) outPaths.Add(folder + "\\" + Name(rnd.Next(1, 7)) + exts[rnd.Next(exts.Length)]);
        }
        var books = global::KitveiHakodesh.Core.LocalFiles.ToratEmet.ToratEmetNames.Data.Value.BookTitles.Keys
            .OrderBy(k => k, StringComparer.Ordinal).ToList();
        for (int i = 0; i < books.Count; i += Math.Max(1, books.Count / 400)) outPaths.Add(@"c:\ToratEmetInstall\Books\" + books[i]);
        outPaths.Add(@"c:\readme.txt"); outPaths.Add(@"d:\.gitignore"); outPaths.Add(@"e:\" + Name(30) + ".pdf");
        string same = Name(3) + ".pdf";
        foreach (var t in tops) outPaths.Add(t + "\\" + same);
        return outPaths.ToList();
    }

    private static void Slowest(string kind, List<double> ms, string[] queries)
    {
        var worst = Enumerable.Range(0, ms.Count).OrderByDescending(i => ms[i]).Take(5);
        Console.WriteLine($"slowest {kind}: " + string.Join("  ", worst.Select(i => $"q{i} [{queries[i]}] {ms[i]:F0} ms")));
    }

    private static void AppendPaths(StringBuilder sb, IEnumerable<string> paths)
    {
        int n = 0;
        foreach (var p in paths)
        {
            if (n++ == MaxListed) break;
            if (n > 1) sb.Append('|');
            sb.Append(p);
        }
        sb.Append('\n');
    }

    private static List<string> AllPaths(LocalFileIndex index)
    {
        // Every path, in index order: a search for the drive separator matches them all.
        var all = index.Search(":\\", null, 0, out _);
        return all.Select(e => e.Path).ToList();
    }

    /// <summary>The <paramref name="count"/> three-level folders ("c:\users\admin") holding the most files.</summary>
    private static IEnumerable<string> LargestTopFolders(List<string> paths, int count)
    {
        var counts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in paths)
        {
            var parts = p.Split('\\');
            if (parts.Length < 4) continue;
            string key = string.Join('\\', parts, 0, 3);
            counts[key] = counts.GetValueOrDefault(key) + 1;
        }
        return counts.OrderByDescending(kv => kv.Value).ThenBy(kv => kv.Key, StringComparer.Ordinal).Take(count).Select(kv => kv.Key);
    }

    private static List<string> GenerateQueries(List<string> paths)
    {
        var rnd = new Random(42);
        T Pick<T>(List<T> list) => list[rnd.Next(list.Count)];
        var names = paths.Select(p => LocalFileNameWords.NameTokens(p)).Where(t => t.Count > 0).ToList();
        var words = names.SelectMany(t => t).Where(w => w.Length >= 3).Distinct(StringComparer.Ordinal).OrderBy(w => w, StringComparer.Ordinal).ToList();
        var hebWords = words.Where(w => w.All(c => c is >= 'א' and <= 'ת')).ToList();
        var multi = names.Where(t => t.Count >= 2).ToList();

        var qs = new List<string>
        {
            "pdf", "doc", "otzaria", "program files", "users admin", "kitvei hakodesh", "readme", "log",
            "שבת", "תורה", "הלכות שבת", "ספר", "משנה ברורה", "a", "xy", "in\\",
        };
        for (int i = 0; i < 40; i++) qs.Add(Pick(words));                                    // one whole word
        for (int i = 0; i < 20; i++) qs.Add(Pick(hebWords));                                 // one Hebrew word
        for (int i = 0; i < 40; i++) { var t = Pick(multi); qs.Add(t[0] + " " + t[^1]); }  // first + last word of one name, typed order
        for (int i = 0; i < 20; i++) { var t = Pick(multi); qs.Add(t[^1] + " " + t[0]); }  // same words, reversed
        for (int i = 0; i < 20; i++) { var t = Pick(multi); qs.Add(string.Join(' ', t)); } // the whole name
        for (int i = 0; i < 20; i++) { var w = Pick(words.Where(w => w.Length >= 6).ToList()); qs.Add(w.Substring(1, w.Length - 2)); } // mid-word substring
        for (int i = 0; i < 20; i++) qs.Add(Pick(words) + " " + Pick(words));               // two unrelated words
        return qs.Distinct(StringComparer.Ordinal).ToList();
    }

    private static string Stats(List<double> ms)
    {
        var s = ms.OrderBy(x => x).ToList();
        return $"total {s.Sum():F0} median {s[s.Count / 2]:F2} p95 {s[(int)(s.Count * 0.95)]:F2} max {s[^1]:F1}";
    }
}
