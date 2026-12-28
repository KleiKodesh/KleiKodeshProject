// Notebook autocomplete on real quotes (.github/workflows/completion-clues-bench.yml).
// Builds the real full-text index and catalog index, reads the quoted passages of a .docx
// (text in "..." / ״...״, at least 4 words), and types each one letter by letter after the
// paragraph text before it, in two modes:
//   none: ranks = BuildCompletionRanks(Clue.None, null, baseRanks)
//   clue: the clue read from the text before the quote (SeforimDbCompletionClues), as the service does
// A shown suggestion is RIGHT when its words are the quote's next words (niqqud, quote marks and
// punctuation left out); a right one is accepted (the typing jumps past its words).
// Args: <seforim.db> <work dir> <docx>          the bench
//       <seforim.db> <work dir> <sample.txt> <part>/<parts>   a library sample, only every <parts>-th document from <part> on (0/1: all). Its counts are
//                                              one COUNTS line; sum_parts.py makes the TOTAL lines out of the parts' (a single part's too)
//       quotes <docx>                          only list the quotes found (local check)
// Log lines to read: QUOTES, CLUE, TOTAL, TIME, BOOK, WRONG.
using System.Diagnostics;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Xml.Linq;
using FtsLib.Index;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbCatalog;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using Microsoft.Data.Sqlite;
using KitveiHakodesh.Search;
using Clues = KitveiHakodesh.Core.SeforimDbFullTextSearch.SeforimDbCompletionClues;

static class CompletionCluesBench
{
    record Quote(string Before, string Body);
    record Word(int Start, int End, string Norm);

    sealed class Stats
    {
        public int Keystrokes, Shown, Right, Overrun, Wrong, WrongLead1, WrongLead3, Chars, Saved, Timeouts;
        public int ClueBookShown, InClueBook;
        public List<double> Ms = new();
        public List<string> WrongExamples = new();
    }

    static readonly string[] GroupNames = { "Tanach", "Mishna", "Tosefta", "Bavli", "Yerushalmi", "Midrash", "Halacha" };

    static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        if (args[0] == "quotes")
        {
            var qs = ReadQuotes(args[1]);
            foreach (var q in qs) Console.WriteLine($"[{Tail(q.Before, 40)}] \"{q.Body}\"  | window: {Clues.WindowOf(q.Before)}");
            Console.WriteLine($"QUOTES {qs.Count}");
            return 0;
        }
        string db = args[0], work = args[1], docx = args[2];
        // a library sample (library-sample.txt: "##<path>" per document, "@@<paragraph before>", then the paragraph)
        bool sample = docx.EndsWith(".txt", StringComparison.OrdinalIgnoreCase);
        var quotes = sample ? new List<Quote>() : ReadQuotes(docx);
        Console.WriteLine($"QUOTES {quotes.Count} quoted passages of 4+ words in {Path.GetFileName(docx)}");

        var queries = new SeforimDbQueries(db);
        // the catalog index builds in the background while the full-text index builds
        string catDir = Path.Combine(work, "catalog"), ftsDir = Path.Combine(work, "fts");
        if (Directory.Exists(work)) Directory.Delete(work, true);
        var coord = new SeforimDbCatalogIndexCoordinator(() => db, catDir,
            (level, msg, ex) => Console.WriteLine($"  [catalog {level}] {msg}{(ex == null ? "" : " | " + ex.Message)}"),
            () => queries.GetHiddenCategoryIds());
        coord.EnsureIndex();

        var sw = Stopwatch.StartNew();
        using var engine = new SeforimDbFtsEngine(ftsDir, db, SeforimDbFtsBookOrder.Catalog);
        var indexer = new SeforimDbFtsIndexer(ftsDir, db, SeforimDbFtsBookOrder.Catalog);
        indexer.Prepare();
        long last = 0;
        if (!indexer.Build(engine, onProgress: (done, total) =>
            {
                if (done - last < 2_000_000) return;
                last = done;
                Console.WriteLine($"  fts: {done:N0} / {total:N0} lines, {sw.Elapsed.TotalMinutes:F1} min");
            }))
        { Console.WriteLine("BUILD FAILED"); return 1; }
        Console.WriteLine($"BUILD fts index {sw.Elapsed.TotalMinutes:F1} min");
        while (coord.IsIndexing) Thread.Sleep(1000);
        Console.WriteLine($"BUILD catalog index done at {sw.Elapsed.TotalMinutes:F1} min, books {coord.BuiltBooks} / {coord.TotalBooks}");
        if (!coord.TryGetSearchableIndex(out var catalog)) { Console.WriteLine("BUILD catalog index not searchable"); return 1; }
        SqliteConnection.ClearAllPools();

        var index = engine.Index;   // internal: Core grants this rig its internals
        var bases = queries.ReadCompletionBaseRanks();
        Console.WriteLine("BASE ranks: " + string.Join(", ", bases.Select((b, i) => $"{(i < GroupNames.Length ? GroupNames[i] : i.ToString())} {b.Count}")));

        using var con = new SqliteConnection($"Data Source={db};Mode=ReadOnly");
        con.Open();

        if (sample) return LibrarySample(index, catalog, queries, bases, docx, args[3]);
        var none = new Stats(); var withClue = new Stats();
        // warm-up: first open/search pays file loads
        using (var warm = index.OpenCompletion(new CompletionOptions { Ranks = SeforimDbFtsIndexCoordinator.BuildCompletionRanks(Clues.Clue.None, null, bases) }))
            warm?.Complete("אמר רבי יהודה אמר");

        int qn = 0;
        foreach (var q in quotes)
        {
            qn++;
            Run(index, catalog, queries, bases, con, q, qn, false, none);
            Run(index, catalog, queries, bases, con, q, qn, true, withClue);
        }

        Console.WriteLine();
        Report("none", none);
        Report("clue", withClue);
        Console.WriteLine($"BOOK clue | suggestions shown while the clue named a book: {withClue.ClueBookShown}, line in a clue book: {withClue.InClueBook}");
        foreach (var (name, s) in new[] { ("none", none), ("clue", withClue) })
            foreach (var w in s.WrongExamples.Take(30)) Console.WriteLine($"WRONG {name} | {w}");
        return 0;
    }

    /// <summary>
    /// Every quote of the sample typed letter by letter as the app does: the document's book from its
    /// path, the paragraph before as context, the clue read before each quote. Documents run in parallel.
    /// Only the documents of this part ("1/4": the 2nd, 6th, 10th ...). Prints per quote whether the first suggestion was right (F+), wrong (F-) or none came (-).
    /// </summary>
    static int LibrarySample(FtsSeforimIndex index, SeforimDbCatalogIndex catalog, SeforimDbQueries queries, List<List<long>> bases, string file, string part)
    {
        var baseSet = new HashSet<long>(bases.SelectMany(b => b));
        List<long> CommentariesOf(long b) { lock (queries) return queries.ReadCompletionCommentaries(b); }   // one reader for all threads
        var docs = new List<(string Path, List<(string Prev, string Para)> Paras)>();
        string prevPara = "";
        foreach (var line in File.ReadAllLines(file))
        {
            if (line.StartsWith("##")) docs.Add((line[2..], new()));
            else if (line.StartsWith("@@")) prevPara = line[2..];
            else if (docs.Count > 0) docs[^1].Paras.Add((prevPara.Length > 400 ? prevPara[^400..] : prevPara, line));
        }
        var partOf = part.Split('/').Select(int.Parse).ToArray(); int all = docs.Count;
        if (partOf is not [>= 0, > 0] || partOf[0] >= partOf[1]) throw new ArgumentException("part: " + part);
        docs = docs.Where((_, i) => i % partOf[1] == partOf[0]).ToList();
        static string Loose(string w) => new string(w.Where(c => c != 'י' && c != 'ו').Select(c => c switch { 'ך' => 'כ', 'ם' => 'מ', 'ן' => 'נ', 'ף' => 'פ', 'ץ' => 'צ', _ => c }).ToArray());
        static bool SamePassage(List<string> got, List<string> expect)
        {
            int n = Math.Min(got.Count, expect.Count); if (n == 0) return false;
            if (Loose(got[0]) != Loose(expect[0])) return false;
            var e = expect.Take(n + 2).Select(Loose).ToHashSet();
            return got.Take(n).Count(g => e.Contains(Loose(g))) * 2 >= n + 1;
        }
        // what kind of rank offered it: right / wrong passage per kind (clue, clue group, notebook, its commentaries, base group, library)
        var byKind = new System.Collections.Concurrent.ConcurrentDictionary<string, long[]>();
        static List<string> KindsOf(Clues.Clue clue, List<long> nb, List<List<long>> bases)
        {
            var k = new List<string>();
            if (clue.Books.Count > 0) k.Add("clue books");
            foreach (int g in clue.Groups) if (g < bases.Count && bases[g].Count > 0) k.Add($"clue group {g}");
            if (nb is { Count: > 0 }) { k.Add("notebook book"); if (nb.Count > 1) k.Add("notebook commentaries"); }
            for (int g = 0; g < bases.Count; g++) if (bases[g].Count > 0) k.Add($"base group {g}");
            k.Add("library");
            return k;
        }
        string order = Environment.GetEnvironmentVariable("BENCH_RANK_ORDER") ?? "default";
        Console.WriteLine($"MODE rank order: {order}");
        List<T> Reorder<T>(List<T> items, List<string> kinds)
        {
            int c = kinds.IndexOf("notebook commentaries");
            if (c < 0 || order == "default") return items;
            var list = items.ToList(); var item = list[c]; list.RemoveAt(c);
            if (order == "commlast") list.Insert(list.Count - 1, item);   // after the base groups, before the library
            return list;                                                   // "nocomm": left to the library rank
        }
        long passageShown = 0, passageQuotes = 0, keysToPassage = 0, quoteKeys = 0;
        static string Norm(string w) => new string(w.Where(char.IsLetter).ToArray());
        var lines = new string[docs.Count];
        long[] okAt = new long[9];   // [n]: shown keystrokes whose first n offered words are all right (offer cut to n words)
        long[] byR = new long[7], byW = new long[7], fR = new long[7], fW = new long[7];   // by quote words already typed (6 = 6+): every shown keystroke, and the first one
        long keys = 0, shown = 0, right = 0, wrong = 0, firstRight = 0, firstWrong = 0, firstWord = 0, none = 0, withBook = 0;
        bool anchorQuote = Environment.GetEnvironmentVariable("BENCH_ANCHOR_QUOTE") == "1";
        Console.WriteLine($"MODE anchor at quote start: {anchorQuote}");
        var sw = Stopwatch.StartNew();
        Parallel.For(0, docs.Count, new ParallelOptions { MaxDegreeOfParallelism = Environment.ProcessorCount }, d =>
        {
            var (path, paras) = docs[d];
            var outText = new StringBuilder();
            long bk = Clues.BookOfDocumentPath(path, catalog, bases, default) ?? 0;
            if (bk > 0) Interlocked.Increment(ref withBook);
            List<long> nb; lock (queries) nb = bk > 0 ? queries.ReadCompletionNotebookRank((int)bk) : null;
            IReadOnlyCollection<long> nbComm = bk > 0 ? CommentariesOf(bk) : new List<long>();
            outText.AppendLine($"DOC {bk} {path}");
            foreach (var (prev, para) in paras)
                for (int open = para.IndexOf('"'); open >= 0; open = para.IndexOf('"', open + 1))
                {
                    if (open > 0 && !char.IsWhiteSpace(para[open - 1])) continue;
                    int close = para.IndexOf('"', open + 1);
                    while (close > 0 && close + 1 < para.Length && char.IsLetter(para[close + 1])) close = para.IndexOf('"', close + 1);
                    if (close < 0) break;
                    string body = string.Join(" ", para[(open + 1)..close].Split(' ', StringSplitOptions.RemoveEmptyEntries));   // one space between words: the advance counts them so
                    if (body.Split(' ', StringSplitOptions.RemoveEmptyEntries).Length < 4) { open = close; continue; }
                    string ctx = para[..(open + 1)];
                    var words = body.Split(' ', StringSplitOptions.RemoveEmptyEntries).Select(Norm).ToList();
                    bool passageSeen = false; Interlocked.Add(ref quoteKeys, body.Length); string first = "-", detail = ""; int qr = 0, qw = 0; LibraryCompletion session = null; string key = "";
                    for (int pos = 1; pos <= body.Length; pos++)
                    {
                        string text = ctx + body[..pos]; Interlocked.Increment(ref keys);
                        string full = (prev + " " + text).Trim();
                        var (earlier, window) = Clues.ContextOf(full);
                        var clue = Clues.Read(window, earlier, catalog, CommentariesOf, baseSet.Contains, default);
                        if (clue.Books.Count == 0 && Clues.CommentatorNamed(full, nbComm, catalog, default) is long named) clue = clue with { Books = new[] { named } };
                        // BENCH_ANCHOR_QUOTE=1: the phrase must start at the quote's start (min words = the quote's finished words)
                        int typedWords = body[..pos].Split(' ', StringSplitOptions.RemoveEmptyEntries).Length - (char.IsWhiteSpace(body[pos - 1]) ? 0 : 1);
                        int minWords = anchorQuote ? Math.Max(2, typedWords) : 2;
                        string want = clue.Key + "#" + minWords;
                        if (session == null || key != want) { session?.Dispose(); session = index.OpenCompletion(new CompletionOptions { Ranks = Reorder(SeforimDbFtsIndexCoordinator.BuildCompletionRanks(clue, nb, bases), KindsOf(clue, nb, bases)), MinWords = minWords }); key = want; }
                        if (session == null) break;   // no index
                        var r = session.Complete(text);
                        if (r == null || r.Words.Count == 0) continue;
                        Interlocked.Increment(ref shown);
                        int done = body[..pos].Split(' ', StringSplitOptions.RemoveEmptyEntries).Length - (char.IsWhiteSpace(body[pos - 1]) ? 0 : 1);
                        var expect = words.Skip(done).ToList();
                        var got = r.Words.Select(Norm).ToList();
                        int k = 0; while (k < got.Count && k < expect.Count && got[k] == expect[k]) k++;
                        bool ok = k == got.Count || k == expect.Count;
                        var kinds = Reorder(KindsOf(clue, nb, bases), KindsOf(clue, nb, bases));
                        string kind = r.Rank >= 0 && r.Rank < kinds.Count ? kinds[r.Rank] : "rank " + r.Rank;
                        bool samePassage = SamePassage(got, expect);
                        var tally = byKind.GetOrAdd((passageSeen ? "later " : "before right ") + kind, _ => new long[2]);
                        Interlocked.Increment(ref tally[samePassage ? 0 : 1]);
                        if (samePassage) { Interlocked.Increment(ref passageShown); if (!passageSeen) { passageSeen = true; Interlocked.Increment(ref passageQuotes); Interlocked.Add(ref keysToPassage, pos); } }
                        for (int n = 1; n <= 8; n++) if (k >= Math.Min(n, Math.Min(got.Count, expect.Count))) Interlocked.Increment(ref okAt[n]);
                        int b = Math.Min(done, 6);
                        Interlocked.Increment(ref (ok ? byR : byW)[b]);
                        if (first == "-") Interlocked.Increment(ref (ok ? fR : fW)[b]);
                        if (first == "-")
                        {
                            first = ok ? "F+" : "F-";
                            if (!ok && k > 0) Interlocked.Increment(ref firstWord);
                            if (!ok) detail = $" | offered: {string.Join(" ", r.Words.Take(8))} | quote: {string.Join(" ", expect.Take(8))}";
                        }
                        if (ok) { qr++; int adv = string.Join(" ", body.Split(' ').Skip(done).Take(k)).Length; pos = Math.Min(body.Length, pos + Math.Max(0, adv - (pos - string.Join(" ", body.Split(' ').Take(done)).Length - (done > 0 ? 1 : 0)))); }
                        else qw++;
                    }
                    session?.Dispose();
                    Interlocked.Add(ref right, qr); Interlocked.Add(ref wrong, qw);
                    if (first == "F+") Interlocked.Increment(ref firstRight); else if (first == "F-") Interlocked.Increment(ref firstWrong); else Interlocked.Increment(ref none);
                    outText.AppendLine($"QUOTE {first} r{qr} w{qw} | clue {key} | ctx {ctx[Math.Max(0, ctx.Length - 50)..]} | {body[..Math.Min(60, body.Length)]}{detail}");
                    open = close;
                }
            lines[d] = outText.ToString();
        });
        foreach (var l in lines) Console.Write(l);
        Console.WriteLine();
        var counts = new Dictionary<string, object>   // sums over the documents: the parts' add up to the whole's
        {
            ["documents"] = docs.Count, ["withBook"] = withBook, ["firstRight"] = firstRight, ["firstWrong"] = firstWrong, ["firstWord"] = firstWord, ["none"] = none,
            ["keys"] = keys, ["shown"] = shown, ["right"] = right, ["wrong"] = wrong,
            ["fR"] = fR, ["fW"] = fW, ["byR"] = byR, ["byW"] = byW, ["okAt"] = okAt,
            ["passageShown"] = passageShown, ["passageQuotes"] = passageQuotes, ["keysToPassage"] = keysToPassage, ["quoteKeys"] = quoteKeys,
            ["byKind"] = new SortedDictionary<string, long[]>(byKind, StringComparer.Ordinal),
        };
        Console.WriteLine("COUNTS " + JsonSerializer.Serialize(new { part = partOf[0], parts = partOf[1], sampleDocuments = all, counts }));
        Console.WriteLine($"TIME typing {sw.Elapsed.TotalMinutes:F1} min");
        return 0;
    }

    static void Run(FtsSeforimIndex index, SeforimDbCatalogIndex catalog, SeforimDbQueries queries, List<List<long>> bases, SqliteConnection con,
                    Quote q, int qn, bool useClue, Stats s)
    {
        var baseSet = new HashSet<long>(bases.SelectMany(b => b));
        var words = Words(q.Body);
        string prefix = Tail(q.Before, 2000);
        LibraryCompletion session = null;
        string openKey = null, lastWindow = null;
        var clue = Clues.Clue.None;
        bool cluePrinted = false;
        int pos = 0;
        s.Chars += q.Body.Length;
        try
        {
            while (pos < q.Body.Length)
            {
                pos++;
                s.Keystrokes++;
                string text = prefix + q.Body[..pos];
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
                var t = Stopwatch.StartNew();
                Completion c;
                try
                {
                    if (useClue)
                    {
                        var (earlier, window) = Clues.ContextOf(text);
                        if (window != lastWindow) { clue = Clues.Read(window, earlier, catalog, queries.ReadCompletionCommentaries, baseSet.Contains, cts.Token); lastWindow = window; }
                    }
                    if (clue.Key != openKey)
                    {
                        session?.Dispose();
                        session = index.OpenCompletion(new CompletionOptions { Ranks = SeforimDbFtsIndexCoordinator.BuildCompletionRanks(clue, null, bases) });
                        openKey = clue.Key;
                    }
                    c = session.Complete(text, cts.Token);
                }
                catch (OperationCanceledException) { s.Timeouts++; c = null; }
                s.Ms.Add(t.Elapsed.TotalMilliseconds);
                if (useClue && !cluePrinted)
                {
                    cluePrinted = true;
                    Console.WriteLine($"CLUE #{qn} | books: {string.Join(" ; ", clue.Books.Select(b => BookTitle(con, b)))} | groups: {string.Join(",", clue.Groups.Select(g => g < GroupNames.Length ? GroupNames[g] : g.ToString()))} | window: {clue.Window} | quote: {Head(q.Body, 50)}");
                }
                var got = c?.Words.Select(Norm).Where(w => w.Length > 0).ToList();
                if (got == null || got.Count == 0) continue;
                s.Shown++;
                long book = LineBook(con, c.LineId);
                bool clueBook = useClue && clue.Books.Count > 0;
                if (clueBook) { s.ClueBookShown++; if (clue.Books.Contains(book)) s.InClueBook++; }

                // the half-typed word (the caret right after a letter), else the next word
                int cur = char.IsWhiteSpace(q.Body[pos - 1]) ? -1 : words.FindIndex(w => w.Start < pos && pos <= w.End);
                int next = words.FindIndex(w => w.Start >= pos);
                int matchedFrom = -1, matched = 0; bool overrun = false;
                foreach (int start in new[] { cur, next })
                {
                    if (start < 0) continue;
                    int k = 0;
                    while (k < got.Count && start + k < words.Count && words[start + k].Norm == got[k]) k++;
                    if (k == got.Count || (k > 0 && start + k == words.Count))
                    { matchedFrom = start; matched = k; overrun = k < got.Count; break; }
                }
                if (matchedFrom >= 0)
                {
                    if (overrun) s.Overrun++; else s.Right++;
                    int end = words[matchedFrom + matched - 1].End;
                    if (end > pos) { s.Saved += end - pos; pos = end; }
                }
                else
                {
                    s.Wrong++;
                    // how many leading words were right (what Ctrl+Right would accept word by word)
                    int lead = 0;
                    foreach (int start in new[] { cur, next })
                    {
                        if (start < 0) continue;
                        int k = 0;
                        while (k < got.Count && start + k < words.Count && words[start + k].Norm == got[k]) k++;
                        lead = Math.Max(lead, k);
                    }
                    if (lead >= 1) s.WrongLead1++;
                    if (lead >= 3) s.WrongLead3++;
                    var expected = words.Skip(cur >= 0 ? cur : Math.Max(next, 0)).Take(got.Count + 1).Select(w => w.Norm);
                    s.WrongExamples.Add($"#{qn} typed: …{Tail(text, 40)} | offered: {string.Join(" ", got)} | quote goes on: {string.Join(" ", expected)} | from: {BookTitle(con, book)}");
                }
            }
        }
        finally { session?.Dispose(); }
    }

    static void Report(string name, Stats s)
    {
        var ms = s.Ms.OrderBy(x => x).ToList();
        double P(double p) => ms.Count == 0 ? 0 : ms[Math.Min(ms.Count - 1, (int)(p * ms.Count))];
        Console.WriteLine($"TOTAL {name} | keystrokes {s.Keystrokes} | shown {s.Shown} | right {s.Right} | right but runs past the quote {s.Overrun} | wrong {s.Wrong} (first word right {s.WrongLead1}, first 3 right {s.WrongLead3}) | keystrokes saved {s.Saved} / {s.Chars} chars = {(s.Chars == 0 ? 0 : 100.0 * s.Saved / s.Chars):F1}% | timeouts {s.Timeouts}");
        Console.WriteLine($"TIME {name} | per keystroke (clue read + open + Complete): p50 {P(0.5):F1} ms | p95 {P(0.95):F1} ms | max {(ms.Count == 0 ? 0 : ms[^1]):F1} ms");
    }

    // ───────── the document ─────────

    static List<Quote> ReadQuotes(string docx)
    {
        XNamespace w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
        using var zip = ZipFile.OpenRead(docx);
        XDocument doc;
        using (var st = zip.GetEntry("word/document.xml")!.Open()) doc = XDocument.Load(st);
        var list = new List<Quote>();
        foreach (var p in doc.Descendants(w + "p"))
        {
            var sb = new StringBuilder();
            foreach (var e in p.Descendants())
                if (e.Name == w + "t") sb.Append(e.Value);
                else if (e.Name == w + "tab" || e.Name == w + "br") sb.Append(' ');
            string text = sb.ToString();
            int open = -1;
            for (int i = 0; i < text.Length; i++)
            {
                if (!IsMark(text[i])) continue;
                if (open < 0)
                {
                    bool opening = (i == 0 || char.IsWhiteSpace(text[i - 1]) || "([:".IndexOf(text[i - 1]) >= 0)
                                   && i + 1 < text.Length && char.IsLetter(text[i + 1]);
                    if (opening) open = i;
                }
                else if ((i + 1 == text.Length || !char.IsLetter(text[i + 1])) && !char.IsWhiteSpace(text[i - 1]))
                {
                    string body = text[(open + 1)..i];
                    if (Words(body).Count >= 4) list.Add(new Quote(text[..(open + 1)], body));
                    open = -1;
                }
            }
        }
        return list;
    }

    static bool IsMark(char c) => c == '"' || c == '״' || c == '“' || c == '”' || c == '„';

    static List<Word> Words(string s)
    {
        var list = new List<Word>();
        int i = 0;
        while (i < s.Length)
        {
            while (i < s.Length && char.IsWhiteSpace(s[i])) i++;
            int start = i;
            while (i < s.Length && !char.IsWhiteSpace(s[i])) i++;
            if (i > start)
            {
                string n = Norm(s[start..i]);
                if (n.Length > 0) list.Add(new Word(start, i, n));
            }
        }
        return list;
    }

    /// <summary>Letters and digits only: niqqud, cantillation, quote marks and punctuation left out.</summary>
    static string Norm(string w) => new string(w.Where(char.IsLetterOrDigit).ToArray());

    static string Tail(string s, int n) => s.Length <= n ? s : s[^n..];
    static string Head(string s, int n) => s.Length <= n ? s : s[..n] + "…";

    // ───────── the library ─────────

    static readonly Dictionary<long, string> Titles = new();
    static string BookTitle(SqliteConnection con, long id)
    {
        if (id < 0) return "?";
        if (Titles.TryGetValue(id, out var t)) return t;
        using var cmd = con.CreateCommand();
        cmd.CommandText = "SELECT title FROM book WHERE id = $id";
        cmd.Parameters.AddWithValue("$id", id);
        return Titles[id] = $"{cmd.ExecuteScalar() as string ?? "?"} ({id})";
    }

    static long LineBook(SqliteConnection con, long lineId)
    {
        using var cmd = con.CreateCommand();
        cmd.CommandText = "SELECT bookId FROM line WHERE id = $id";
        cmd.Parameters.AddWithValue("$id", lineId);
        return cmd.ExecuteScalar() is long b ? b : -1;
    }
}
