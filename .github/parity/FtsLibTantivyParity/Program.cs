// Core's full-text path (SeforimDbFtsIndexer / SeforimDbFtsEngine / SeforimDbFtsSearcher) on the
// real library: builds the index, then runs a fixed search set and writes, per search, the hit
// count, a hash of every hit field (line, book, position, score, word distance, snippet window,
// flags, marks with their terms) and its times. Built once against FtsLib and once against
// FtsLib.Tantivy; the outputs must match line for line except the times.
//
// The search words are taken from the library itself (no Hebrew in this file): word
// frequencies over a sample of lines, then words at fixed frequency ranks, so both runs pick
// the same words. Output holds no Hebrew either (terms are written as hex).
//
// Usage: FtsLibTantivyParity <seforim.db> <index dir> <out file> [label]
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;

string db = args[0], index = args[1], outFile = args[2], label = args.Length > 3 ? args[3] : "run";
var log = new StringBuilder();
File.WriteAllText(outFile, "");
void Out(string line) { Console.WriteLine(line); log.Append(line).Append('\n'); File.AppendAllText(outFile, line + "\n"); }

// ── build ──
if (Directory.Exists(index)) Directory.Delete(index, true);
using var engine = new SeforimDbFtsEngine(index, db, SeforimDbFtsBookOrder.Catalog);
var indexer = new SeforimDbFtsIndexer(index, db, SeforimDbFtsBookOrder.Catalog);
indexer.Prepare();
var sw = Stopwatch.StartNew();
long lastShown = 0;
bool built = indexer.Build(engine, onProgress: (done, total) =>
{
    if (done - lastShown >= 500_000) { lastShown = done; Console.WriteLine($"  build {done:N0} / {total:N0} ({sw.Elapsed.TotalMinutes:F1} min)"); }
});
Out($"BUILD {label} ok={built} {sw.Elapsed.TotalMinutes:F2} min");
long size = Directory.GetFiles(index, "*", SearchOption.AllDirectories).Sum(f => new FileInfo(f).Length);
Out($"SIZE {label} {size / 1048576.0:F1} MB");

// ── the words: frequency ranks over a sample of the library ──
var freq = new Dictionary<string, int>(StringComparer.Ordinal);
var pairs = new List<(string A, string B)>();
using (var corpus = new SeforimDbFtsCorpus(db))
{
    long n = 0;
    foreach (var (_, text) in corpus.ReadDocumentsInResultOrder(0))
    {
        if (++n % 25 != 0) continue;            // every 25th line across the whole library
        string? prev = null;
        foreach (string raw in text.Split(new[] { ' ', ',', '.', ':', ';', '(', ')', '\t' }, StringSplitOptions.RemoveEmptyEntries))
        {
            string w = raw;
            bool hebrew = w.Length >= 2 && w.All(c => c >= '\u05D0' && c <= '\u05EA');
            if (!hebrew) { prev = null; continue; }
            freq[w] = freq.TryGetValue(w, out int c) ? c + 1 : 1;
            if (prev != null && pairs.Count < 200_000 && n % 100 == 0) pairs.Add((prev, w));
            prev = w;
        }
    }
}
var ranked = freq.OrderByDescending(kv => kv.Value).ThenBy(kv => kv.Key, StringComparer.Ordinal).Select(kv => kv.Key).ToList();
string R(int rank) => ranked[Math.Min(rank, ranked.Count - 1)];
string Long(int rank)
{
    rank = Math.Min(rank, ranked.Count - 1);
    for (int i = rank; i < ranked.Count; i++) if (ranked[i].Length >= 4) return ranked[i];
    for (int i = rank; i >= 0; i--) if (ranked[i].Length >= 4) return ranked[i];
    return R(rank) + R(rank);   // a tiny library: any 4+ letter string
}
Out($"WORDS {label} distinct={ranked.Count}");
// a phrase that occurs: the most frequent adjacent pair among sampled lines
var pairCount = new Dictionary<(string, string), int>();
foreach (var p in pairs) pairCount[p] = pairCount.TryGetValue(p, out int c) ? c + 1 : 1;
var topPairs = pairCount.OrderByDescending(kv => kv.Value).ThenBy(kv => kv.Key.Item1, StringComparer.Ordinal)
                        .ThenBy(kv => kv.Key.Item2, StringComparer.Ordinal).Select(kv => kv.Key).ToList();
(string, string) Pair(int i) => topPairs.Count == 0 ? (R(1), R(2)) : topPairs[Math.Min(i, topPairs.Count - 1)];

var queries = new List<(string Name, string Query)>
{
    ("common", R(3)), ("medium", R(300)), ("rare", R(30000)), ("very-rare", R(150000)),
    ("and-common", R(3) + " " + R(10)), ("and-medium", R(200) + " " + R(400)), ("and3", R(5) + " " + R(50) + " " + R(500)),
    ("phrase-common", "\"" + Pair(0).Item1 + " " + Pair(0).Item2 + "\""), ("phrase-medium", "\"" + Pair(200).Item1 + " " + Pair(200).Item2 + "\""),
    ("phrase+word", "\"" + Pair(20).Item1 + " " + Pair(20).Item2 + "\" " + R(40)),
    ("or", R(100) + "|" + R(1000)), ("or+and", R(20) + " " + R(700) + "|" + R(7000)),
    ("prefix", Long(500).Substring(0, 3) + "*"), ("prefix-word", Long(80) + "*"),
    ("suffix", "*" + Long(400).Substring(Long(400).Length - 3)), ("infix", "*" + Long(2000).Substring(1, 3) + "*"),
    ("optional", Long(900) + "?"), ("fuzzy1", Long(150) + "~1"), ("fuzzy2", Long(3000) + "~2"),
    ("grammar-pre", "%" + Long(250)), ("grammar-suf", Long(350) + "%"), ("grammar-both", "%" + Long(800) + "%"),
    ("ketiv", "^" + Long(120)), ("ketiv+word", "^" + Long(600) + " " + R(30)),
    ("negation", R(15) + " -" + R(60)),
};
var settings = new (int Dist, bool Ordered, int Ctx)[] { (int.MaxValue, false, 8), (3, false, 8), (5, true, 5), (0, false, 8) };

static string Hex(string s) => string.Join("", s.Select(ch => ((int)ch).ToString("x4")));

(List<FtsHit> Hits, List<string> Terms, double FirstMs, double TotalMs) Run(string query, int dist, bool ordered, int ctx,
    global::FtsLib.FtsScope? scope = null, global::FtsLib.FtsPositionSet? skip = null, long after = 0)
{
    var hits = new List<FtsHit>();
    var terms = new FtsTermTable();
    var list = new List<string>();
    var t = Stopwatch.StartNew();
    double first = -1;
    foreach (var batch in new SeforimDbFtsSearcher().SearchInBatches(engine, query, dist, ordered, ctx, terms,
                 afterPosition: after, scope: scope, skipPositions: skip))
    {
        if (first < 0) first = t.Elapsed.TotalMilliseconds;
        hits.AddRange(batch.Hits);
        list.AddRange(terms.TakeNewTerms());
    }
    double total = t.Elapsed.TotalMilliseconds;
    return (hits, list, first < 0 ? total : first, total);
}

string Digest(List<FtsHit> hits, List<string> terms, out string firstLine)
{
    using var sha = SHA256.Create();
    var sb = new StringBuilder();
    firstLine = "";
    foreach (var h in hits)
    {
        sb.Clear();
        sb.Append(h.LineId).Append(" b").Append(h.BookId).Append(" p").Append(h.IndexPosition)
          .Append(" s").Append(h.Score).Append(" d").Append(h.WordDistance)
          .Append(" [").Append(h.SnippetStart).Append(',').Append(h.SnippetEnd).Append(']');
        foreach (var prop in typeof(FtsHit).GetProperties())
        {
            if (prop.Name is "LineId" or "BookId" or "IndexPosition" or "Score" or "WordDistance" or "SnippetStart" or "SnippetEnd" or "SnippetMarks") continue;
            var v = prop.GetValue(h);
            sb.Append(' ').Append(prop.Name).Append('=').Append(v is System.Collections.IEnumerable e && v is not string
                ? string.Join(",", e.Cast<object>()) : v);
        }
        var m = h.SnippetMarks;
        for (int i = 0; i + 2 < m.Length; i += 3)
            sb.Append(' ').Append(m[i]).Append('+').Append(m[i + 1]).Append('=')
              .Append(m[i + 2] >= 0 && m[i + 2] < terms.Count ? Hex(terms[m[i + 2]]) : "#" + m[i + 2]);
        sb.Append('\n');
        var bytes = Encoding.UTF8.GetBytes(sb.ToString());
        sha.TransformBlock(bytes, 0, bytes.Length, null, 0);
        if (firstLine.Length == 0) firstLine = sb.ToString().TrimEnd();
    }
    sha.TransformFinalBlock(Array.Empty<byte>(), 0, 0);
    return Convert.ToHexString(sha.Hash!).Substring(0, 16);
}

// Per search: RESULT <key> <count> <digest> and TIME <key> <first ms> <total ms>. Each search
// runs twice: the first warms the caches, the second is timed (both are hashed; they must agree).
var details = new StringBuilder();
void Report(string key, Func<(List<FtsHit>, List<string>, double, double)> run)
{
    var (h2, t2, first, total) = run();
    string d2 = Digest(h2, t2, out string firstHit);
    Out($"RESULT {key} {h2.Count} {d2}");
    Out($"TIME {key} {first:F1} {total:F1}");
    // the distinct words the snippets marked (an expansion's words, as hex), sorted
    var marked = new SortedSet<string>(StringComparer.Ordinal);
    foreach (var h in h2)
        for (int i = 2; i < h.SnippetMarks.Length; i += 3)
            if (h.SnippetMarks[i] >= 0 && h.SnippetMarks[i] < t2.Count) marked.Add(Hex(t2[h.SnippetMarks[i]]));
    using (var sha = SHA256.Create())
        Out($"TERMS {key} {marked.Count} {Convert.ToHexString(sha.ComputeHash(Encoding.UTF8.GetBytes(string.Join("\n", marked)))).Substring(0, 16)}");
    details.Append("### terms ").Append(key).Append('\n');
    foreach (var t in marked) details.Append(t).Append('\n');
    // the first 30 hits in full, so a difference can be located
    details.Append("## ").Append(key).Append('\n');
    foreach (var line in DigestLines(h2, t2).Take(30)) details.Append(line).Append('\n');
    File.WriteAllText(outFile + ".details", details.ToString());
}
IEnumerable<string> DigestLines(List<FtsHit> hits, List<string> terms)
{
    foreach (var h in hits)
    {
        Digest(new List<FtsHit> { h }, terms, out string line);
        yield return line;
    }
}

// The distance / order / context settings change the snippets of multi-word searches; the
// huge single-term searches (hundreds of thousands of hits, each with its snippet) run once.
var oneSetting = new HashSet<string> { "common", "medium", "very-rare", "and-common", "or", "prefix", "prefix-word",
    "suffix", "infix", "optional", "fuzzy1", "fuzzy2", "grammar-pre", "grammar-suf", "grammar-both", "ketiv", "phrase-common", "negation" };
foreach (var (name, q) in queries)
    foreach (var (d, o, c) in oneSetting.Contains(name) ? settings.Take(1) : settings)
        Report($"{name}|d{(d == int.MaxValue ? "-" : d.ToString())}|o{(o ? 1 : 0)}|c{c}", () => { var r = Run(q, d, o, c); return (r.Hits, r.Terms, r.FirstMs, r.TotalMs); });

// scopes from the catalog: the category chains of books at fixed points of the result order
var queriesDb = new SeforimDbQueries(db);
List<long> blocks;
using (var corpus = new SeforimDbFtsCorpus(db)) blocks = corpus.BlocksInResultOrder().Select(b => b.BlockId).Where(b => b < int.MaxValue).ToList();
var probe = new[] { 0.05, 0.3, 0.6, 0.9 }.Select(f => (int)blocks[(int)(f * (blocks.Count - 1))]).ToList();
var chains = queriesDb.GetBookCategoryChains(probe).ToDictionary(c => c.BookId, c => c.CategoryIds);
BookSelectionRule Cat(int id, bool on) => new() { CategoryId = id, Checked = on };
BookSelectionRule Book(int id, bool on) => new() { BookId = id, Checked = on };
var scopeSets = new List<(string Name, BookSelectionRule[] Rules, int[]? At)>();
foreach (int book in probe)
{
    if (!chains.TryGetValue(book, out var chain) || chain.Count == 0) continue;
    int top = chain[0], leaf = chain[^1];
    scopeSets.Add(($"top{top}", new[] { Cat(-1, false), Cat(top, true) }, null));
    scopeSets.Add(($"leaf{leaf}", new[] { Cat(-1, false), Cat(leaf, true) }, null));
    scopeSets.Add(($"top{top}-leaf{leaf}+book{book}", new[] { Cat(-1, false), Cat(top, true), Cat(leaf, false), Book(book, true) }, null));
    scopeSets.Add(($"not-top{top}", new[] { Cat(top, false) }, null));
    scopeSets.Add(($"book{book}", new[] { Cat(-1, false), Book(book, true) }, null));
}
scopeSets.Add(("at-probe", Array.Empty<BookSelectionRule>(), probe.ToArray()));
foreach (var (name, rules, at) in scopeSets)
    foreach (var (qn, q) in new[] { ("common", R(3)), ("and-medium", R(200) + " " + R(400)), ("prefix", Long(500).Substring(0, 3) + "*") })
    {
        var scope = SeforimDbFtsSelectionScope.FromSelection(queriesDb, rules, at);
        Report($"scope-{name}|{qn}", () => { var r = Run(q, int.MaxValue, false, 8, scope); return (r.Hits, r.Terms, r.FirstMs, r.TotalMs); });
    }
if (probe.Count > 0 && chains.TryGetValue(probe[0], out var c0) && c0.Count > 0)
{
    var delta = SeforimDbFtsSelectionScope.FromSelection(queriesDb, null, null) ?? global::FtsLib.FtsScope.Everything();
    delta.Without.Add(SeforimDbFtsSelectionScope.FromSelection(queriesDb, new[] { Cat(-1, false), Cat(c0[0], true) }, null)!);
    Report("scope-library-minus-searched|common", () => { var r = Run(R(3), int.MaxValue, false, 8, delta); return (r.Hits, r.Terms, r.FirstMs, r.TotalMs); });
}

// skip held positions, resume, evaluate held lines
{
    var all = Run(R(300), int.MaxValue, false, 8).Hits;
    if (all.Count > 10)
    {
        var bits = new byte[1 + all.Max(h => h.IndexPosition) / 8];
        foreach (var h in all.Where((_, i) => i % 3 == 0)) bits[h.IndexPosition >> 3] |= (byte)(1 << (int)(h.IndexPosition & 7));
        var skip = new global::FtsLib.FtsPositionSet(bits);
        Report("skip-every-third|medium", () => { var r = Run(R(300), int.MaxValue, false, 8, null, skip); return (r.Hits, r.Terms, r.FirstMs, r.TotalMs); });
        long after = all[all.Count / 2].IndexPosition;
        Report("resume-half|medium", () => { var r = Run(R(300), int.MaxValue, false, 8, null, null, after); return (r.Hits, r.Terms, r.FirstMs, r.TotalMs); });
        var ids = all.Take(2000).Select(h => h.LineId).ToList();
        foreach (var (d, o, c) in settings)
            Report($"evaluate|d{(d == int.MaxValue ? "-" : d.ToString())}|o{(o ? 1 : 0)}|c{c}", () =>
            {
                var terms = new FtsTermTable();
                var t = Stopwatch.StartNew();
                var hits = new SeforimDbFtsSearcher().EvaluateLines(engine, R(300) + " " + R(10), ids, d, o, c, terms);
                double ms = t.Elapsed.TotalMilliseconds;
                return (hits, terms.TakeNewTerms(), ms, ms);
            });
    }
}

File.WriteAllText(outFile + ".details", details.ToString());
Console.WriteLine("wrote " + outFile);
