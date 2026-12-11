// CI-only rig (.github/workflows/book-toc-bench.yml) over the real seforim.db:
// 1. times the book view's TOC ops read by index (BookTocLazyView) on the books with the biggest TOCs,
//    each on a fresh SeforimDbQueries (first open = nothing of the book read yet);
// 2. checks every by-index answer against the whole-TOC view (BookTocView) on those books plus books
//    with a merged Seifim structure, books with several alt structures and random books;
// 3. checks library-wide that every book's roots share one level (the roots' index read).
using System.Diagnostics;
using System.Text;
using KitveiHakodesh.Core.SeforimDb;
using Microsoft.Data.Sqlite;

var dbPath = args[0];
int top = args.Length > 1 ? int.Parse(args[1]) : 30;

List<int> Ids(string sql)
{
    var list = new List<int>();
    using var c = new SqliteConnection($"Data Source={dbPath};Mode=ReadOnly");
    c.Open();
    using var cmd = c.CreateCommand();
    cmd.CommandText = sql;
    using var r = cmd.ExecuteReader();
    while (r.Read()) list.Add(r.GetInt32(0));
    return list;
}

var mixedRootLevels = Ids("SELECT bookId FROM tocEntry WHERE parentId IS NULL GROUP BY bookId HAVING MIN(level) != MAX(level)");
Console.WriteLine($"LIBRARY books whose roots are not all at one level: {mixedRootLevels.Count} {string.Join(",", mixedRootLevels.Take(20))}");

var biggest = Ids($"SELECT bookId FROM tocEntry GROUP BY bookId ORDER BY COUNT(*) DESC LIMIT {top}");
var seifim = Ids("SELECT DISTINCT bookId FROM alt_toc_structure WHERE key = 'Seifim' ORDER BY bookId LIMIT 15");
var multiAlt = Ids("SELECT bookId FROM alt_toc_structure GROUP BY bookId HAVING COUNT(*) > 1 ORDER BY bookId LIMIT 15");
var random = Ids("SELECT DISTINCT bookId FROM tocEntry ORDER BY (bookId * 7919) % 10007 LIMIT 40");

// ── 1. Timings ─────────────────────────────────────────────────────────────────────
var worst = new Dictionary<string, double>();
double Time(string op, Action a)
{
    var sw = Stopwatch.StartNew(); a(); var ms = sw.Elapsed.TotalMilliseconds;
    if (!worst.TryGetValue(op, out var w) || ms > w) worst[op] = ms;
    return ms;
}
var none = new HashSet<long>();
bool warm = true;   // one untimed pass first: JIT and SQLite start-up
foreach (var id in biggest.Take(1).Concat(biggest))
{
    var db = new SeforimDbQueries(dbPath);
    BookTocLazyView view = null;
    var open = Time("open (outline)", () => view = db.GetBookTocLazyView(id, null));
    var window = Time("first window (200 rows)", () => view.Main.VisibleRows(none, 0, 200));
    int mid = (view.MainAtLine(int.MaxValue)?.LineIndex ?? 0) / 2;
    BookTocNode at = null;
    var atLine = Time("at line", () => at = view.MainAtLine(mid));
    var expanded = new HashSet<long>();
    var reveal = Time("reveal + window", () =>
    {
        if (at == null) return;
        int index = view.Main.RevealIndex(at.Id, expanded);
        int from = Math.Max(0, index - 100);
        view.Main.VisibleRows(expanded, from, from + 200);
    });
    var header = Time("header path", () => view.Main.AncestorsOfRow(expanded, Math.Max(0, view.Main.VisibleRows(expanded, 0, 0).Total / 2)));
    var root = view.Main.Children(null).FirstOrDefault(n => n.HasChildren);
    var expand = Time("expand (spans + window)", () =>
    {
        if (root == null) return;
        var after = new HashSet<long>(expanded) { root.Id };
        view.Main.ChangedSpans(expanded, after);
        view.Main.VisibleRows(after, 0, 200);
    });
    var landmarks = Time("landmarks (ints)", () => view.Landmarks());
    var crumb = Time("breadcrumb", () => view.Breadcrumb(at == null ? new List<string>() : view.Main.Chain(at.Id).ConvertAll(n => n.Text)));
    var labels = Time("labels (alt structures read whole)", () => db.GetBookTocLabels(view, 0, int.MaxValue));
    if (warm) { warm = false; worst.Clear(); continue; }
    Console.WriteLine($"BOOK {id} rows={view.MainCount} open={open:F1}ms window={window:F2}ms atLine={atLine:F2}ms reveal={reveal:F2}ms header={header:F2}ms expand={expand:F2}ms landmarks={landmarks:F1}ms breadcrumb={crumb:F2}ms labels={labels:F1}ms");
}
Console.WriteLine();
foreach (var kv in worst) Console.WriteLine($"WORST {kv.Key}: {kv.Value:F2} ms");

// ── 2. Same answers as the whole-TOC view ───────────────────────────────────────────
int ok = 0, bad = 0, notTreeOrder = 0, books = 0;
var badBooks = new SortedSet<int>();
void Check(int book, string what, string expected, string got)
{
    if (expected == got) { ok++; return; }
    bad++;
    badBooks.Add(book);
    if (bad <= 15) Console.WriteLine($"MISMATCH book {book} {what}\n exp {Cut(expected)}\n got {Cut(got)}");
}
string Cut(string s) => s.Length > 300 ? s[..300] + "..." : s;
string Rows(List<BookTocPane.VisibleRow> rows)
{
    var sb = new StringBuilder();
    foreach (var r in rows) sb.Append(r.Node.Id).Append(r.Expanded ? "+" : "").Append(',');
    return sb.ToString();
}
string Node(BookTocNode n) => n == null ? "null" : $"{n.Id}|{n.ParentId}|{n.Level}|{n.Text}|{n.LineId}|{n.LineIndex}|{n.HasChildren}|{n.StructureId}";
string Nodes(IEnumerable<BookTocNode> ns) => string.Join(";", ns.Select(Node));
string Spans(List<BookTocPane.RowSpan> s) => string.Join(";", s.Select(x => $"{x.At}/{x.Removed}/{x.Inserted}"));

var checkedBooks = new List<int>();
foreach (var id in biggest.Concat(seifim).Concat(multiAlt).Concat(random)) if (!checkedBooks.Contains(id)) checkedBooks.Add(id);
var shared = new SeforimDbQueries(dbPath);
foreach (var id in checkedBooks)
{
    books++;
    var whole = shared.GetBookTocView(id, null);
    var lazy = new SeforimDbQueries(dbPath).GetBookTocLazyView(id, null);
    var rng = new Random(id);
    Check(id, "counts", $"{whole.Main.Count}/{whole.Alt?.Count ?? 0}/{whole.AltLevelOffset}/{string.Join(",", whole.AltStructures.Select(s => s.Id))}",
        $"{lazy.MainCount}/{lazy.AltCount}/{lazy.AltLevelOffset}/{string.Join(",", lazy.AltStructures.Select(s => s.Id))}");
    foreach (var (name, w, l) in new[] { ("main", whole.Main, lazy.Main), ("alt", whole.Alt, lazy.Alt) })
    {
        if (w == null || l == null) { Check(id, name + " pane", w == null ? "none" : "some", l == null ? "none" : "some"); continue; }
        var parents = w.Nodes.Where(n => n.HasChildren).Select(n => n.Id).ToList();
        var all = new HashSet<long>(parents);
        if (Rows(w.VisibleRows(all, 0, int.MaxValue).Rows) != Rows(l.VisibleRows(all, 0, int.MaxValue).Rows))
        {
            notTreeOrder++;
            Console.WriteLine($"NOT-TREE-ORDER book {id} {name}");
            continue;
        }
        var states = new List<HashSet<long>> { new(), all };
        for (int k = 0; k < 3; k++) states.Add(new HashSet<long>(parents.Where(_ => rng.NextDouble() < (k + 1) / 4.0)));
        foreach (var s in states)
        {
            var (wt, wr) = w.VisibleRows(s, 0, int.MaxValue);
            var (lt, lr) = l.VisibleRows(s, 0, int.MaxValue);
            Check(id, name + " rows", wt + ":" + Rows(wr), lt + ":" + Rows(lr));
            Check(id, name + " nodes", Nodes(wr.Take(300).Select(r => r.Node)), Nodes(lr.Take(300).Select(r => r.Node)));
            for (int k = 0; k < 4 && wt > 0; k++)
            {
                int from = rng.Next(wt);
                Check(id, $"{name} window {from}", Rows(w.VisibleRows(s, from, from + 200).Rows), Rows(l.VisibleRows(s, from, from + 200).Rows));
                int row = rng.Next(wt);
                Check(id, $"{name} ancestors {row}", string.Join(",", w.AncestorsOfRow(s, row).Select(p => $"{p.Node.Id}@{p.Index}")),
                    string.Join(",", l.AncestorsOfRow(s, row).Select(p => $"{p.Node.Id}@{p.Index}")));
            }
            foreach (var o in states) Check(id, name + " spans", Spans(w.ChangedSpans(s, o)), Spans(l.ChangedSpans(s, o)));
            for (int k = 0; k < 5 && w.Count > 0; k++)
            {
                var target = w.Nodes[rng.Next(w.Count)].Id;
                var we = new HashSet<long>(s);
                var le = new HashSet<long>(s);
                Check(id, $"{name} reveal {target}", w.RevealIndex(target, we) + ":" + string.Join(",", we.Order()), l.RevealIndex(target, le) + ":" + string.Join(",", le.Order()));
            }
        }
        for (int k = 0; k < 30 && w.Count > 0; k++)
        {
            var n = w.Nodes[rng.Next(w.Count)];
            Check(id, $"{name} node {n.Id}", Node(w.NodeById(n.Id)), Node(l.NodeById(n.Id)));
            Check(id, $"{name} chain {n.Id}", Nodes(w.Chain(n.Id)), Nodes(l.Chain(n.Id)));
            Check(id, $"{name} path {n.Id}", w.DisplayPath(n.Id) ?? "null", l.DisplayPath(n.Id) ?? "null");
            Check(id, $"{name} children {n.Id}", Nodes(w.Children(n.Id)), Nodes(l.Children(n.Id)));
        }
        Check(id, name + " roots", Nodes(w.Children(null)), Nodes(l.Children(null)));
    }
    // The whole view's entry at a line is a binary search over the rows in row order: on a book whose
    // lines are not in row order it is not "the last heading at or before the line" (skipped).
    bool linesInOrder = true;
    int previousLine = int.MinValue;
    foreach (var n in whole.Main.Nodes)
    {
        if (n.LineIndex is not int li) continue;
        if (li < previousLine) { linesInOrder = false; break; }
        previousLine = li;
    }
    if (!linesInOrder) Console.WriteLine($"LINES-NOT-IN-ROW-ORDER book {id} (main entry at a line not compared)");
    int lastLine = whole.Main.Nodes.Concat(whole.AltSections.SelectMany(s => s.Nodes)).Select(n => n.LineIndex ?? 0).DefaultIfEmpty(0).Max();
    for (int k = 0; k < 40; k++)
    {
        int line = k == 0 ? -1 : k == 1 ? lastLine + 5 : rng.Next(lastLine + 1);
        if (linesInOrder) Check(id, $"atLine {line}", Node(whole.Main.EntryAtLineInRowOrder(line)), Node(lazy.MainAtLine(line)));
        for (int s = 0; s < whole.AltSections.Count; s++)
        {
            var we = whole.AltSections[s].EntryAtLineSorted(line);
            var le = lazy.AltSectionAtLine(s, line);
            Check(id, $"alt {s} atLine {line}", Node(we), Node(le));
            if (we != null) Check(id, $"alt {s} chain", Nodes(whole.AltSections[s].Chain(we.Id)), le == null ? "-" : Nodes(lazy.AltSectionChain(s, le.Id)));
            Check(id, $"alt {s} range {line}", Nodes(whole.AltSections[s].RowsInLineRange(line, line + 300)), Nodes(lazy.AltSectionInLineRange(s, line, line + 300)));
        }
        Check(id, $"range {line}", Nodes(whole.Main.RowsInLineRange(line, line + 300)), Nodes(lazy.MainInLineRange(line, line + 300)));
        var onLine = whole.Main.Nodes.Where(n => n.LineId != null).Skip(rng.Next(Math.Max(1, whole.Main.Count))).FirstOrDefault();
        if (onLine != null) Check(id, $"byLineId {onLine.LineId}", Node(BookTocLookups.EntryByLineId(whole, onLine.LineId!.Value)), Node(lazy.MainOnLine(onLine.LineId!.Value)));
    }
    Check(id, "landmarks", string.Join("|", BookTocLookups.Landmarks(whole).Select(t => t.Level + ":" + string.Join(",", t.LineIndexes))),
        string.Join("|", lazy.Landmarks().Select(t => t.Level + ":" + string.Join(",", t.LineIndexes))));
    for (int k = 0; k < 5 && whole.Main.Count > 0; k++)
    {
        var n = whole.Main.Nodes[rng.Next(whole.Main.Count)];
        var labels = whole.Main.Chain(n.Id).ConvertAll(x => x.Text);
        if (k == 4) labels.Add("no such label");
        Check(id, "breadcrumb", string.Join("|", BookTocLookups.Breadcrumb(whole, labels).Select(x => $"{x.Label}/{x.Entry?.Id}/{string.Join(",", x.Siblings.Select(y => y.Id))}/{string.Join(",", x.Children.Select(y => y.Id))}/{x.IsActive}")),
            string.Join("|", lazy.Breadcrumb(labels).Select(x => $"{x.Label}/{x.Entry?.Id}/{string.Join(",", x.Siblings.Select(y => y.Id))}/{string.Join(",", x.Children.Select(y => y.Id))}/{x.IsActive}")));
    }
    Check(id, "roots", Nodes(BookTocLookups.Roots(whole)), Nodes(lazy.Roots()));
    string Labels(List<BookTocLineLabels> ls) => string.Join("|", ls.Select(l => $"{l.LineIndex}:{string.Join(",", l.Breaks)}/{string.Join(",", l.Inlines)}"));
    Check(id, "labels", Labels(shared.GetBookTocLabels(whole, int.MinValue, int.MaxValue)), Labels(shared.GetBookTocLabels(lazy, int.MinValue, int.MaxValue)));
}
Console.WriteLine($"PARITY {ok} identical, {bad} different, {books} books ({notTreeOrder} panes not in tree order, skipped); books with a difference: {string.Join(",", badBooks)}");
return bad == 0 ? 0 : 1;
