// ParallelPlaceCheck <seforim.db>: Core's ResolveParallelPlace against link ground truth. ASCII output only
// (book ids, counts, percentages, ms). KHS_APP_ROOT should point at an empty folder: the companion DB
// (per-book profiles) is built there, so the cold numbers are real.
using System.Diagnostics;
using KitveiHakodesh.Core.SeforimDb;
using Microsoft.Data.Sqlite;

string dbPath = args[0];
// Optional 2nd arg: only pairs whose name contains one of these comma-separated parts (e.g. "EH->,->EH").
string[]? pairFilter = args.Length > 1 && args[1].Length > 0 ? args[1].Split(',') : null;
var db = new SeforimDbQueries(dbPath);
using var c = new SqliteConnection($"Data Source={dbPath};Mode=ReadOnly");
c.Open();

object? Scalar(string sql, params (string, object)[] ps)
{
    using var q = c.CreateCommand(); q.CommandText = sql;
    foreach (var (n, v) in ps) q.Parameters.AddWithValue(n, v);
    return q.ExecuteScalar();
}
List<int[]> Rows(string sql, params (string, object)[] ps)
{
    using var q = c.CreateCommand(); q.CommandText = sql;
    foreach (var (n, v) in ps) q.Parameters.AddWithValue(n, v);
    var list = new List<int[]>();
    using var r = q.ExecuteReader();
    while (r.Read()) { var a = new int[r.FieldCount]; for (int i = 0; i < a.Length; i++) a[i] = r.GetInt32(i); list.Add(a); }
    return list;
}
int TypeId(string name) => Scalar("select id from connection_type where name=$n", ("$n", name)) is long v ? (int)v : -1;
int commentary = TypeId("COMMENTARY"), related = TypeId("RELATED");
Console.WriteLine($"TYPES commentary={commentary} related={related}");

// Bases by exact title (Hebrew as escapes): Shulchan Aruch's four parts and the Tur.
const string SA = "\u05e9\u05d5\u05dc\u05d7\u05df \u05e2\u05e8\u05d5\u05da, ";
var baseTitles = new (string Label, string Title)[]
{
    ("OC", SA + "\u05d0\u05d5\u05e8\u05d7 \u05d7\u05d9\u05d9\u05dd"),
    ("YD", SA + "\u05d9\u05d5\u05e8\u05d4 \u05d3\u05e2\u05d4"),
    ("EH", SA + "\u05d0\u05d1\u05df \u05d4\u05e2\u05d6\u05e8"),
    ("CM", SA + "\u05d7\u05d5\u05e9\u05df \u05de\u05e9\u05e4\u05d8"),
    ("Tur", "\u05d8\u05d5\u05e8"),
};
var label = new Dictionary<int, string>();
var bases = new List<int>();
foreach (var (lab, title) in baseTitles)
{
    var id = Scalar("select id from book where title=$t order by id limit 1", ("$t", title));
    Console.WriteLine($"BASE {lab} id={(id is long l ? l : -1)}");
    if (id is long b) { bases.Add((int)b); label[(int)b] = lab; }
}
string L(int b) => label.TryGetValue(b, out var s) ? s : "c" + b;
string Mask(string? heRef) => heRef == null ? "null" : string.Join(",", heRef.Split(',').Select(f =>
{
    var words = f.Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries);
    return string.Concat(words.Select(w => ParallelRef.HebrewNumeral(ParallelRef.Clean(w)) > 0 ? "N" : "t"));
}));
// Which fields of the two citations share a word: "readerField-truthField:count", fields from 0.
string Shared(string? a, string? b)
{
    if (a == null || b == null) return "-";
    var fa = a.Split(',').Select(f => ParallelRef.Clean(f).Split(' ', StringSplitOptions.RemoveEmptyEntries).ToHashSet()).ToList();
    var fb = b.Split(',').Select(f => ParallelRef.Clean(f).Split(' ', StringSplitOptions.RemoveEmptyEntries).ToHashSet()).ToList();
    var o = new List<string>();
    for (int i = 0; i < fa.Count; i++) for (int j = 0; j < fb.Count; j++)
    {
        int n = fa[i].Count(w => fb[j].Contains(w));
        if (n > 0) o.Add($"{i}-{j}:{n}/{fa[i].Count}/{fb[j].Count}");
    }
    return o.Count == 0 ? "none" : string.Join(" ", o);
}
string? HeRef(int id) => Scalar("select heRef from line where id=$i", ("$i", id)) as string;
// A line's citation read the way Core reads its book (siman in the title field per the stored profile).
var simanInTitle = new Dictionary<int, bool>();
SqliteConnection? profiles = null;
bool SimanInTitleOf(int bookId)
{
    if (simanInTitle.TryGetValue(bookId, out bool v)) return v;
    string path = Path.Combine(Environment.GetEnvironmentVariable("KHS_APP_ROOT") ?? "", "seforim-db-companion.db");
    if (profiles == null)
    {
        if (!File.Exists(path)) return false;
        profiles = new SqliteConnection($"Data Source={path};Mode=ReadOnly");
        profiles.Open();
    }
    using var q = profiles.CreateCommand();
    q.CommandText = "select simanInTitle from parallel_profile where bookId=$b";
    q.Parameters.AddWithValue("$b", bookId);
    // No profile yet: not cached (the resolve builds it).
    if (q.ExecuteScalar() is not long flag) return false;
    return simanInTitle[bookId] = flag != 0;
}
ParallelRef? Cite(int lineId) => Scalar("select bookId from line where id=$i", ("$i", lineId)) is long book
    ? ParallelRef.Parse(HeRef(lineId), SimanInTitleOf((int)book)) : null;

ParallelRef? CiteAfter(int lineId)
{
    foreach (var r in Rows("select l2.id from line l1 join line l2 on l2.bookId = l1.bookId and l2.lineIndex > l1.lineIndex and l2.lineIndex <= l1.lineIndex + 6 where l1.id=$i order by l2.lineIndex", ("$i", lineId)))
        if (Cite(r[0]) is { } x) return x;
    return null;
}

var commentariesOf = new Dictionary<int, List<int>>();
foreach (int b in bases)
{
    commentariesOf[b] = Rows("select targetBookId, count(*) from link where sourceBookId=$b and connectionTypeId=$t and targetBookId!=$b group by targetBookId order by 2 desc limit 6",
        ("$b", b), ("$t", commentary)).Select(r => r[0]).ToList();
    Console.WriteLine($"FAMILY {L(b)}: {string.Join(" ", commentariesOf[b].Select(L))}");
}

// Cold: the first profile build of each book (empty companion), then warm.
var cold = new List<(int, double)>();
foreach (int b in bases.Concat(commentariesOf.Values.SelectMany(x => x)).Distinct())
{
    var t0 = Stopwatch.GetTimestamp();
    var res = db.PrepareParallelPlace(new[] { b });
    cold.Add((b, Stopwatch.GetElapsedTime(t0).TotalMilliseconds));
    if (res.Warning != null) Console.WriteLine($"WARN prepare {b} len={res.Warning.Length}");
}
var coldMs = cold.Select(x => x.Item2).OrderBy(x => x).ToList();
if (coldMs.Count == 0) { Console.WriteLine("COLD no books found"); return; }
Console.WriteLine($"COLD profile per book (incl. its base when new): n={coldMs.Count} median={coldMs[coldMs.Count / 2]:F1}ms max={coldMs[^1]:F1}ms worst={L(cold.MaxBy(x => x.Item2).Item1)}");
Console.WriteLine($"COLD slowest: {string.Join(" ", cold.OrderByDescending(x => x.Item2).Take(6).Select(x => $"{L(x.Item1)}={x.Item2:F0}ms"))}");

// The stored profiles (companion DB in KHS_APP_ROOT), ASCII only: parts by count, the default part by
// its index in the parts (-1 = none of them) and its length.
string? appRoot = Environment.GetEnvironmentVariable("KHS_APP_ROOT");
string companion = Path.Combine(appRoot ?? "", "seforim-db-companion.db");
if (appRoot != null && File.Exists(companion))
{
    using var cc = new SqliteConnection($"Data Source={companion};Mode=ReadOnly");
    cc.Open();
    using var q = cc.CreateCommand();
    q.CommandText = "select bookId, hasRefs, refsOrdered, n2IsBaseSeif, baseBookId, defaultPart, parts, simanInTitle, numberMap from parallel_profile order by bookId";
    using var r = q.ExecuteReader();
    while (r.Read())
    {
        string[] parts = r.GetString(6).Split('\u001F');
        string def = r.GetString(5);
        Console.WriteLine($"PROFILE {L(r.GetInt32(0)),-6} simanInTitle={r.GetInt64(7)} refs={r.GetInt64(1)} ordered={r.GetInt64(2)} n2Seif={r.GetInt64(3)} base={(r.IsDBNull(4) ? "-" : L(r.GetInt32(4)))} parts={parts.Length} emptyPart={Array.IndexOf(parts, "")} defaultIdx={Array.IndexOf(parts, def)} defaultLen={def.Length} ownNumbered={string.Join("|", r.GetString(8).Split(';', StringSplitOptions.RemoveEmptyEntries).Select(x => x.Split(':')[0] + "x" + x.Split(',').Length))}");
    }
}

List<(int A, int B)> Truth(int a, int b) =>
    Rows("select sourceBookId, sourceLineId, targetLineId from link where ((sourceBookId=$a and targetBookId=$b) or (sourceBookId=$b and targetBookId=$a)) and connectionTypeId in ($c,$r) order by id",
        ("$a", a), ("$b", b), ("$c", commentary), ("$r", related))
    .Select(r => r[0] == a ? (r[1], r[2]) : (r[2], r[1])).ToList();

var rnd = new Random(7);
var timesRefs = new List<double>(); var timesFull = new List<double>(); var timesPath = new List<double>(); var tocChildrenPath = new List<int>(); int sectionsChecked = 0, sectionsDiffer = 0; var tocChildrenRowsPath = new List<int>();
// Reader line, target book: the statement timings below rerun the resolver's statements on these.
var stmtSamples = new List<(int Line, int Target)>();
// The part's index in the book's stored profile (-1 = not there, -2 = no profile).
var partsOf = new Dictionary<int, string[]>();
int PartIdx(int bookId, ParallelRef r)
{
    if (!partsOf.TryGetValue(bookId, out var parts))
    {
        string path = Path.Combine(Environment.GetEnvironmentVariable("KHS_APP_ROOT") ?? "", "seforim-db-companion.db");
        if (!File.Exists(path)) return -2;
        using var pc = new SqliteConnection($"Data Source={path};Mode=ReadOnly");
        pc.Open();
        using var q = pc.CreateCommand();
        q.CommandText = "select parts, defaultPart from parallel_profile where bookId=$b";
        q.Parameters.AddWithValue("$b", bookId);
        using var rr = q.ExecuteReader();
        if (!rr.Read()) return -2;
        parts = rr.GetString(0).Split('\u001F').Append("\u0000" + rr.GetString(1)).ToArray();
        partsOf[bookId] = parts;
    }
    string part = r.Part.Length > 0 ? r.Part : parts[^1][1..];
    return Array.IndexOf(parts, part, 0, parts.Length - 1);
}
// The title path a PDF outline / document heading host sends for a line (PdfReaderPage outlinePlace,
// FastDocViewPage headingPlace): the last heading at or before the line - of several on one line the
// last in TOC order, the deepest - and its parents, root first, the root included, texts as stored.
List<string>? HostTitlePath(int lineId)
{
    using var q = c.CreateCommand();
    q.CommandText = @"select e.id from line l join tocEntry e on e.lineId = l.id
        where l.bookId = (select bookId from line where id=$i) and l.lineIndex <= (select lineIndex from line where id=$i)
        order by l.lineIndex desc, e.level desc, e.id desc limit 1";
    q.Parameters.AddWithValue("$i", lineId);
    if (q.ExecuteScalar() is not long id) return null;
    var path = new List<string>();
    for (long? e = id; e is long cur && path.Count < 32;)
    {
        using var t = c.CreateCommand();
        t.CommandText = "select tt.text, te.parentId from tocEntry te join tocText tt on tt.id = te.textId where te.id=$e";
        t.Parameters.AddWithValue("$e", cur);
        using var r = t.ExecuteReader();
        if (!r.Read()) break;
        path.Insert(0, r.GetString(0));
        e = r.IsDBNull(1) ? null : r.GetInt64(1);
    }
    return path;
}
string K(int bookId, ParallelRef? r) => r is { } x ? $"{PartIdx(bookId, x)}/{x.Siman}/{x.Seif}" : "null";
void Score(string name, int A, int B, List<(int A, int B)> truth)
{
    int wrongMasked = 0;
    // Every line the reader's line is linked to counts as right ("inLinks"): a base seif links to
    // several comments, so one sampled link is not the only right answer.
    var linkedTo = truth.GroupBy(p => p.A).ToDictionary(g => g.Key, g => g.Select(p => p.B).ToHashSet());
    var sample = truth.GroupBy(p => p.A).Select(g => g.First()).OrderBy(_ => rnd.Next()).Take(200).ToList();
    // A filtered-out pair still draws its sample: the other pairs' samples stay those of a full run.
    if (pairFilter != null && !pairFilter.Any(f => name.Contains(f))) return;
    foreach (string mode in new[] { "refs", "full", "path" })
    {
        bool links = mode == "full", byPath = mode == "path";
        int n = 0, siman = 0, seif = 0, line = 0, none = 0, sameN2 = 0, inLinks = 0, masked = 0;
        var mix = new SortedDictionary<string, int>(StringComparer.Ordinal);
        foreach (var (ra, tb) in sample)
        {
            if (links && stmtSamples.Count < 4000) stmtSamples.Add((ra, B));
            // The host's path is built before the clock starts (only the resolve is timed).
            var hp = byPath ? HostTitlePath(ra) : null;
            int reads0 = SeforimDbQueries.ParallelReads.TocChildrenReads, rows0 = SeforimDbQueries.ParallelReads.TocChildrenRows;
            var t0 = Stopwatch.GetTimestamp();
            var res = byPath
                ? (hp is { Count: > 0 } ? db.ResolveParallelPlace(A, null, B, hp, false) : new ParallelPlaceResult())
                : db.ResolveParallelPlace(A, ra, B, null, links);
            (byPath ? timesPath : links ? timesFull : timesRefs).Add(Stopwatch.GetElapsedTime(t0).TotalMilliseconds);
            if (byPath)
            {
                if (res.Section is { } sec && res.TargetLineId is not null)
                {
                    sectionsChecked++;
                    if (SiblingEnd(B, sec) != sec.EndIndex) sectionsDiffer++;
                }
                tocChildrenPath.Add(SeforimDbQueries.ParallelReads.TocChildrenReads - reads0);
                tocChildrenRowsPath.Add(SeforimDbQueries.ParallelReads.TocChildrenRows - rows0);
            }
            var pt = Cite(tb); var pa = Cite(ra);
            if (pt == null) continue;
            n++;
            if (pa != null && pa.Value.Seif == pt.Value.Seif) sameN2++;
            mix[res.Method] = mix.GetValueOrDefault(res.Method) + 1;
            // A citation lookup that fell to the TOC: the two citations' shapes (per field, one letter per
            // word: t = text, N = numeral) and which fields share words.
            if (mode == "refs" && res.Method == "toc" && masked++ < 3)
            {
                string? hr = HeRef(ra), ht = HeRef(tb);
                Console.WriteLine($"MASK {name,-16} reader={Mask(hr)} truth={Mask(ht)} shared={Shared(hr, ht)}");
            }
            if (res.TargetLineId == null) { none++; continue; }
            if (res.TargetLineId == tb) line++;
            // Right siman / seif = that of ANY line the reader's line links to (as inLinks), not only the first.
            bool linked = linkedTo[ra].Contains(res.TargetLineId.Value);
            if (linked) inLinks++;
            // A heading line (a TOC result) has no citation: the first cited line of its section stands for it.
            var pr = Cite(res.TargetLineId.Value) ?? CiteAfter(res.TargetLineId.Value);
            if (pr == null) { if (linked) { siman++; seif++; } continue; }
            var rights = linkedTo[ra].Select(id => Cite(id)).Where(x => x != null).Select(x => x!.Value).ToList();
            if (linked || rights.Any(x => x.Siman == pr.Value.Siman)) siman++;
            else if (wrongMasked++ < 8)
            {
                // Wrong siman: field shapes and keys (part index in its book's profile / siman / seif).
                Console.WriteLine($"WRONG {name,-16} {mode} {res.Method} reader={Mask(HeRef(ra))} found={Mask(HeRef(res.TargetLineId.Value))} truth={Mask(HeRef(tb))} keys reader={K(A, pa)} found={K(B, pr)} truth={K(B, pt)} lines r={ra} f={res.TargetLineId} t={tb}");
            }
            if (linked || rights.Any(x => x.Siman == pr.Value.Siman && x.Seif == pr.Value.Seif)) seif++;
        }
        if (n == 0) { Console.WriteLine($"PAIR {name} no cited truth"); return; }
        Console.WriteLine($"PAIR {name,-16} {mode} n={n,4} siman={100.0 * siman / n,5:F1}% seif={100.0 * seif / n,5:F1}% line={100.0 * line / n,5:F1}% inLinks={100.0 * inLinks / n,5:F1}% none={100.0 * none / n,5:F1}% truthSameN2={100.0 * sameN2 / n,5:F1}% {string.Join(" ", mix.Select(kv => kv.Key + ":" + kv.Value))}");
    }
}

foreach (int b in bases)
    foreach (int x in commentariesOf[b])
    {
        var t = Truth(b, x);
        if (t.Count == 0) continue;
        Score($"{L(b)}->{L(x)}", b, x, t);
        Score($"{L(x)}->{L(b)}", x, b, t.Select(p => (p.B, p.A)).ToList());
    }

// Commentary to commentary of one base (OC and Tur): truth = the two lines one base line links to.
foreach (int b in bases.Where(b => label[b] is "OC" or "Tur"))
{
    var top = commentariesOf[b].Take(4).ToList();
    var firstOf = top.ToDictionary(x => x, x => Truth(b, x).GroupBy(p => p.A).ToDictionary(g => g.Key, g => g.First().B));
    foreach (int x in top) foreach (int y in top)
    {
        if (x == y) continue;
        var t = firstOf[x].Where(kv => firstOf[y].ContainsKey(kv.Key)).Select(kv => (kv.Value, firstOf[y][kv.Key])).ToList();
        if (t.Count > 0) Score($"{L(x)}->{L(y)}", x, y, t);
    }
}

string Stats(List<double> t) { t.Sort(); return t.Count == 0 ? "n=0" : $"n={t.Count} median={t[t.Count / 2]:F2}ms p95={t[(int)(t.Count * 0.95)]:F2}ms max={t[^1]:F2}ms"; }
Console.WriteLine($"TIMING refs-only warm {Stats(timesRefs)}");
Console.WriteLine($"TIMING full warm {Stats(timesFull)}");
Console.WriteLine($"TIMING title path warm {Stats(timesPath)}");
Console.WriteLine($"TOCREADS title path whole-level TocChildren reads per call {Stats(tocChildrenPath.Select(x => (double)x).ToList()).Replace("ms", "")}");
Console.WriteLine($"SECTIONEND title path sections={sectionsChecked} differ from the sibling method={sectionsDiffer}");
Console.WriteLine($"TOCREADS title path rows those reads returned per call {Stats(tocChildrenRowsPath.Select(x => (double)x).ToList()).Replace("ms", "")}");

// Each resolver statement on its own (the same SQL strings Core runs): its query plan once, then its
// time over the sampled reader lines. ASCII only (plans name tables and indexes).
void Stmt(string name, string sql, Func<(int Line, int Target), (string, object)[]?> args)
{
    var times = new List<double>();
    bool planned = false;
    foreach (var smp in stmtSamples.Take(600))
    {
        var ps = args(smp);
        if (ps == null) continue;
        if (!planned)
        {
            using var e = c.CreateCommand(); e.CommandText = "EXPLAIN QUERY PLAN " + sql;
            foreach (var (n, v) in ps) e.Parameters.AddWithValue(n, v);
            using var r = e.ExecuteReader();
            while (r.Read()) Console.WriteLine($"PLAN {name}: {r.GetString(3)}");
            planned = true;
        }
        using var q = c.CreateCommand(); q.CommandText = sql;
        foreach (var (n, v) in ps) q.Parameters.AddWithValue(n, v);
        var t0 = Stopwatch.GetTimestamp();
        using (var r = q.ExecuteReader()) while (r.Read()) { }
        times.Add(Stopwatch.GetElapsedTime(t0).TotalMilliseconds);
    }
    Console.WriteLine($"STMT {name,-22} {Stats(times)}");
}
(int Book, int Index)? LineOf(int id) => Rows("select bookId, lineIndex from line where id=$i", ("$i", id)) is { Count: > 0 } r ? (r[0][0], r[0][1]) : null;
List<int> Window(int id)
{
    if (LineOf(id) is not { } l) return new List<int> { id };
    return Rows("select id from line where bookId=$b and lineIndex between $f and $t order by lineIndex desc", ("$b", l.Book), ("$f", Math.Max(0, l.Index - 6)), ("$t", l.Index)).Select(r => r[0]).ToList();
}
(string, object)[] ListArgs(List<int> ids, params (string, object)[] more) => ids.Select((v, i) => ("@p" + i, (object)v)).Concat(more).ToArray();

Stmt("LineById", SeforimDbSqlStrings.ParallelLineById, s => new[] { ("@id", (object)s.Line) });
Stmt("LineWindow", SeforimDbSqlStrings.ParallelLineWindow, s => LineOf(s.Line) is { } l ? new[] { ("@bookId", (object)l.Book), ("@fromIndex", Math.Max(0, l.Index - 40)), ("@toIndex", l.Index + 6) } : null);
Stmt("LinksToBook(7)", SeforimDbSqlStrings.ParallelLinksToBook(7), s => { var w = Window(s.Line); while (w.Count < 7) w.Add(w[^1]); return ListArgs(w.Take(7).ToList(), ("@b", s.Target)); });
Stmt("LinksToBook(1)", SeforimDbSqlStrings.ParallelLinksToBook(1), s => ListArgs(new List<int> { s.Line }, ("@b", s.Target)));
Stmt("BookLastIndex", SeforimDbSqlStrings.ParallelBookLastIndex, s => new[] { ("@bookId", (object)s.Target) });
Stmt("RefsFrom", SeforimDbSqlStrings.ParallelRefsFrom, s => new[] { ("@bookId", (object)s.Target), ("@fromIndex", Scalar("select max(lineIndex) from line where bookId=$b", ("$b", s.Target)) is long last ? (int)(last / 2) : 0), ("@limit", 6) });
Stmt("TocHeadingAtOrBefore", SeforimDbSqlStrings.ParallelTocHeadingAtOrBefore, s => LineOf(s.Line) is { } l ? new[] { ("@bookId", (object)l.Book), ("@lineIndex", l.Index) } : null);
Stmt("TocHeadingInWindow", SeforimDbSqlStrings.ParallelTocHeadingInWindow, s => LineOf(s.Line) is { } l ? new[] { ("@bookId", (object)l.Book), ("@fromIndex", Math.Max(0, l.Index - 512)), ("@lineIndex", l.Index) } : null);
Stmt("LineTocEntryId", SeforimDbSqlStrings.ParallelLineTocEntryId, s => new[] { ("@id", (object)s.Line) });
// The title-path walk's statements (TocWalk / SectionOf), on the reader line's own TOC entry.
long? EntryOf(int lineId) => Scalar(@"select e.id from line l join tocEntry e on e.lineId = l.id
    where l.bookId = (select bookId from line where id=$i) and l.lineIndex <= (select lineIndex from line where id=$i)
    order by l.lineIndex desc, e.level desc, e.id desc limit 1", ("$i", lineId)) as long?;
Stmt("TocChildren", SeforimDbSqlStrings.ParallelTocChildren, s => EntryOf(s.Line) is long e && Scalar("select parentId from tocEntry where id=$e", ("$e", e)) is long p ? new[] { ("@parentId", (object)p) } : null);
// The exact-text step: the reader entry's own text under its own parent (a hit, as in the walk).
Stmt("TocChildByText", SeforimDbSqlStrings.ParallelTocChildByText, s => EntryOf(s.Line) is long e && Rows("select parentId, level, bookId from tocEntry where id=$e and parentId is not null", ("$e", e)) is { Count: > 0 } pr && EntryText(e) is string t
    && Rows("select min(id), max(id) from tocEntry where bookId=$b", ("$b", pr[0][2])) is { Count: > 0 } bd
    ? new[] { ("@parentId", (object)pr[0][0]), ("@level", pr[0][1]), ("@minId", bd[0][0]), ("@maxId", bd[0][1]), ("@text", t), ("@clean", ParallelRef.Clean(t)) } : null);
Stmt("TocIdBounds", SeforimDbSqlStrings.ParallelTocIdBounds, s => new[] { ("@bookId", (object)s.Target) });
string? EntryText(long e) { using var q = c.CreateCommand(); q.CommandText = "select t.text from tocEntry e join tocText t on t.id = e.textId where e.id = $e"; q.Parameters.AddWithValue("$e", e); return q.ExecuteScalar() as string; }
Stmt("TocSectionEnd", SeforimDbSqlStrings.ParallelTocSectionEnd, s => EntryOf(s.Line) is long e && Rows("select e.bookId, l.lineIndex, e.level from tocEntry e join line l on l.id=e.lineId where e.id=$e", ("$e", e)) is { Count: > 0 } r
    ? new[] { ("@bookId", (object)r[0][0]), ("@lineIndex", r[0][1]), ("@level", r[0][2]) } : null);
Stmt("TocSection", SeforimDbSqlStrings.ParallelTocSection, s => EntryOf(s.Line) is long e ? new[] { ("@id", (object)e) } : null);
Stmt("TocEntryById", SeforimDbSqlStrings.ParallelTocEntryById, s => EntryOf(s.Line) is long e ? new[] { ("@id", (object)e) } : null);
Stmt("TocRoots", SeforimDbSqlStrings.ParallelTocRoots, s => new[] { ("@bookId", (object)s.Target) });
Stmt("BaseByLinks(40)", SeforimDbSqlStrings.ParallelBaseByLinks(40), s => LineOf(s.Line) is { } l
    ? ListArgs(Rows("select id from line where bookId=$b and lineIndex >= $f order by lineIndex limit 40", ("$b", l.Book), ("$f", l.Index)).Select(r => r[0]).Concat(Enumerable.Repeat(s.Line, 40)).Take(40).ToList(), ("@bookId", l.Book), ("@type", commentary))
    : null);

// The section end as the sibling read found it (before the line-order query): the nearest sibling start
// after the entry's line, else the parent's siblings', up to the roots; else the book's end.
int SiblingEnd(int book, ParallelSection sec)
{
    long? id = sec.EntryId;
    for (int depth = 0; id is long cur && depth < 32; depth++)
    {
        var parent = Scalar("select parentId from tocEntry where id=$e", ("$e", cur));
        var next = parent is long p
            ? Scalar("select min(l.lineIndex) from tocEntry e join line l on l.id=e.lineId where e.parentId=$p and l.lineIndex>$i", ("$p", p), ("$i", sec.LineIndex))
            : Scalar("select min(l.lineIndex) from tocEntry e join line l on l.id=e.lineId where e.bookId=$b and e.parentId is null and e.level=0 and l.lineIndex>$i", ("$b", book), ("$i", sec.LineIndex));
        if (next is long n) return Math.Max((int)n, sec.LineIndex + 1);
        id = parent as long?;
    }
    return Math.Max((Scalar("select max(lineIndex) from line where bookId=$b", ("$b", book)) is long last ? (int)last : 0) + 1, sec.LineIndex + 1);
}

// A commentary's context menu (issue #431), the page's own sequence of calls (useParagraphLinksMenu.ts): the line's
// groups -> its source's first line -> the source's section -> the section's commentators -> one opened at its place.
// Tosafot on the Bavli ("tosafot al ..."), 25 linked lines of each of 6 books.
{
    var tosafot = Rows("select b.id from book b where b.title like $t and exists (select 1 from link l where l.targetBookId=b.id and l.connectionTypeId=$c) order by b.id limit 6",
        ("$t", "\u05ea\u05d5\u05e1\u05e4\u05d5\u05ea \u05e2\u05dc %"), ("$c", commentary)).Select(r => r[0]).ToList();
    int asked = 0, sourced = 0, placed = 0, sectioned = 0, listed = 0, opened = 0, byLink = 0, inSection = 0;
    var sectionLines = new List<int>(); var moreCounts = new List<int>();
    var menuMs = new List<double>(); var moreMs = new List<double>(); var openMs = new List<double>();
    CommentaryGroupRange First(CommentaryGroupDetails g) => new() { GroupIndex = g.GroupIndex, BookId = g.BookId, Type = g.Type, FromPos = 0, ToPos = 1, BookTypes = g.ConnectionTypes.ToList() };
    foreach (int book in tosafot)
    {
        int last = Scalar("select max(lineIndex) from line where bookId=$b", ("$b", book)) is long x ? (int)x : 0;
        for (int i = 1; i <= 25; i++)
        {
            var at = Rows("select l.id, l.lineIndex from line l where l.bookId=$b and l.lineIndex >= $i and exists (select 1 from link k where k.targetLineId=l.id and k.connectionTypeId=$c) order by l.lineIndex limit 1",
                ("$b", book), ("$i", last * i / 27), ("$c", commentary));
            if (at.Count == 0) continue;
            asked++;
            var ids = new List<long> { at[0][0] };
            var t = Stopwatch.GetTimestamp();
            var groups = db.GetCommentaryGroupDetails(new CommentaryPanelListRequest { LineIds = ids, BookId = book, FromIndex = at[0][1], ToIndex = at[0][1] }).Groups;
            menuMs.Add(Stopwatch.GetElapsedTime(t).TotalMilliseconds);
            if (groups.FirstOrDefault(g => g.Type == "SOURCE") is not { } source) continue;
            sourced++;
            t = Stopwatch.GetTimestamp();
            var line = db.GetCommentaryRows(new CommentaryRowsRequest { LineIds = ids, BookId = book, FromIndex = at[0][1], ToIndex = at[0][1], Ranges = { First(source) } }).Rows.FirstOrDefault(r => r.Position == 0);
            if (line == null) continue;
            if (Scalar("select count(*) from link where sourceLineId=$s and targetLineId=$t", ("$s", line.LineId), ("$t", at[0][0])) is > 0L) placed++;
            var section = db.ResolveParallelPlace(source.BookId, (int)line.LineId, source.BookId, null).Section;
            if (section == null) continue;
            sectioned++; sectionLines.Add(section.EndIndex - section.LineIndex);
            var list = db.GetCommentaryGroupDetails(new CommentaryPanelListRequest { BookId = source.BookId, FromIndex = section.LineIndex, ToIndex = section.EndIndex }).Groups;
            moreMs.Add(Stopwatch.GetElapsedTime(t).TotalMilliseconds);
            var more = list.Where(g => g.Type is "COMMENTARY" or "TARGUM" && !g.Placeholder && g.BookId != book).ToList();
            if (list.Any(g => g.BookId == book) && more.Count > 0) listed++;
            moreCounts.Add(more.Count);
            foreach (var pick in more.Take(6))
            {
                t = Stopwatch.GetTimestamp();
                var place = db.ResolveParallelPlace(source.BookId, (int)line.LineId, pick.BookId, null);
                int? index = place.Method == "link" ? place.TargetLineIndex
                    : db.GetCommentaryRows(new CommentaryRowsRequest { BookId = source.BookId, FromIndex = section.LineIndex, ToIndex = section.EndIndex, Ranges = { First(pick) } }).Rows.FirstOrDefault(r => r.Position == 0)?.LineIndex;
                openMs.Add(Stopwatch.GetElapsedTime(t).TotalMilliseconds);
                opened++;
                if (place.Method == "link") byLink++;
                if (index is int target && Scalar(@"select count(*) from line o join link k on k.targetLineId=o.id join line s on s.id=k.sourceLineId
                        where o.bookId=$o and o.lineIndex=$i and s.bookId=$s and s.lineIndex>=$f and s.lineIndex<$e",
                        ("$o", pick.BookId), ("$i", target), ("$s", source.BookId), ("$f", section.LineIndex), ("$e", section.EndIndex)) is > 0L) inSection++;
            }
        }
    }
    string Mid(IEnumerable<double> v) { var o = v.OrderBy(x => x).ToList(); return o.Count == 0 ? "-" : $"median={o[o.Count / 2]:F1} max={o[^1]:F1}"; }
    Console.WriteLine($"MENU books={tosafot.Count} asked={asked} sourced={sourced} sourceLineLinked={placed} sectioned={sectioned} listed={listed} opened={opened} byLink={byLink} onThePage={inSection}");
    Console.WriteLine($"MENU sectionLines {Mid(sectionLines.Select(v => (double)v))}; moreCommentaries {Mid(moreCounts.Select(v => (double)v))}");
    Console.WriteLine($"MENU ms: menu {Mid(menuMs)}; submenu {Mid(moreMs)}; open {Mid(openMs)}");
    if (asked == 0 || sourced < asked * 0.9 || placed < sourced * 0.9 || listed < sourced * 0.9 || opened == 0 || inSection < opened * 0.9) { Console.WriteLine("MENU FAILED"); Environment.ExitCode = 1; }
}
