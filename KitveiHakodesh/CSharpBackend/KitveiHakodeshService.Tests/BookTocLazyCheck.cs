using System.Text;
using System.Text.Json;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// --book-toc-lazy-selftest [golden.json]: the TOC tree read by index (BookTocLazyPane over its
/// rows) must answer as the whole-TOC pane (BookTocPane) does: visible rows, windows, changed
/// spans, reveal, header path, chain, path, children - on the golden books of
/// bookTocConsumers.golden.json, for many expand states. A pane whose rows are not in tree order
/// (a child after a later sibling of its parent) is counted apart: there the by-index tree shows
/// children under their parent, the whole-list one at their row.
/// </summary>
public static class BookTocLazyCheck
{
    public static int Run(string? goldenPath)
    {
        goldenPath ??= BookTocConsumersCheck.FindGolden();
        var doc = JsonDocument.Parse(File.ReadAllText(goldenPath));
        int ok = 0, bad = 0, panes = 0, notTreeOrder = 0;
        void Check(string what, string expected, string got)
        {
            if (expected == got) { ok++; return; }
            bad++;
            if (bad <= 8) Console.WriteLine($"MISMATCH {what}\n exp {Cut(expected)}\n got {Cut(got)}");
        }
        foreach (var c in doc.RootElement.EnumerateArray())
        {
            int bookId = c.GetProperty("bookId").GetInt32();
            var main = c.GetProperty("main").EnumerateArray().Select(BookTocConsumersCheck.Row).ToList();
            var alt = c.GetProperty("alt").EnumerateArray().Select(s =>
            {
                var st = s.GetProperty("structure");
                return new AltTocStructureWithEntries
                {
                    Structure = new AltTocStructureRow { Id = st.GetProperty("id").GetInt32(), Key = st.GetProperty("key").GetString()! },
                    Entries = s.GetProperty("entries").EnumerateArray().Select(BookTocConsumersCheck.Row).ToList(),
                };
            }).ToList();
            var view = BookTocView.Build(bookId, c.GetProperty("bookTitle").GetString(), main, alt, s => s.Key);
            foreach (var (name, whole) in new[] { ("main", view.Main), ("alt", view.Alt) })
            {
                if (whole == null) continue;
                panes++;
                var lazy = new BookTocLazyPane(new BookTocListRows(whole.Nodes), new object());
                var parents = whole.Nodes.Where(n => n.HasChildren).Select(n => n.Id).ToList();
                var all = new HashSet<long>(parents);
                if (Rows(whole.VisibleRows(all, 0, int.MaxValue).Rows) != Rows(lazy.VisibleRows(all, 0, int.MaxValue).Rows)) { notTreeOrder++; continue; }
                string tag = $"book {bookId} {name}";
                var rng = new Random(bookId * 31 + name.Length);
                var states = new List<HashSet<long>> { new(), all };
                for (int k = 0; k < 6; k++) states.Add(new HashSet<long>(parents.Where(_ => rng.NextDouble() < (k + 1) / 7.0)));
                foreach (var state in states)
                {
                    var (wt, wr) = whole.VisibleRows(state, 0, int.MaxValue);
                    var (lt, lr) = lazy.VisibleRows(state, 0, int.MaxValue);
                    Check($"{tag} rows", wt + ":" + Rows(wr), lt + ":" + Rows(lr));
                    for (int w = 0; w < 5 && wt > 0; w++)
                    {
                        int from = rng.Next(wt), to = from + rng.Next(1, 60);
                        Check($"{tag} window {from}-{to}", Rows(whole.VisibleRows(state, from, to).Rows), Rows(lazy.VisibleRows(state, from, to).Rows));
                        int row = rng.Next(wt);
                        Check($"{tag} ancestors {row}", Path(whole.AncestorsOfRow(state, row)), Path(lazy.AncestorsOfRow(state, row)));
                    }
                    foreach (var other in states)
                        Check($"{tag} spans", Spans(whole.ChangedSpans(state, other)), Spans(lazy.ChangedSpans(state, other)));
                    if (parents.Count > 0)
                    {
                        var toggled = new HashSet<long>(state);
                        var x = parents[rng.Next(parents.Count)];
                        if (!toggled.Add(x)) toggled.Remove(x);
                        Check($"{tag} toggle spans", Spans(whole.ChangedSpans(state, toggled)), Spans(lazy.ChangedSpans(state, toggled)));
                        Check($"{tag} toggle back", Spans(whole.ChangedSpans(toggled, state)), Spans(lazy.ChangedSpans(toggled, state)));
                    }
                    for (int r = 0; r < 5 && whole.Count > 0; r++)
                    {
                        var id = whole.Nodes[rng.Next(whole.Count)].Id;
                        var we = new HashSet<long>(state);
                        var le = new HashSet<long>(state);
                        Check($"{tag} reveal {id}", whole.RevealIndex(id, we) + ":" + string.Join(",", we.Order()), lazy.RevealIndex(id, le) + ":" + string.Join(",", le.Order()));
                    }
                }
                foreach (var n in whole.Nodes.Take(200))
                {
                    Check($"{tag} chain {n.Id}", string.Join(",", whole.Chain(n.Id).Select(x => x.Id)), string.Join(",", lazy.Chain(n.Id).Select(x => x.Id)));
                    Check($"{tag} path {n.Id}", whole.DisplayPath(n.Id) ?? "null", lazy.DisplayPath(n.Id) ?? "null");
                    Check($"{tag} children {n.Id}", string.Join(",", whole.Children(n.Id).Select(x => x.Id)), string.Join(",", lazy.Children(n.Id).Select(x => x.Id)));
                }
                Check($"{tag} roots", string.Join(",", whole.Children(null).Select(x => x.Id)), string.Join(",", lazy.Children(null).Select(x => x.Id)));
            }
        }
        Console.WriteLine($"book TOC by index vs whole: {ok} identical, {bad} different ({panes} panes, {notTreeOrder} not in tree order, skipped)");
        return bad == 0 && ok > 0 ? 0 : 1;
    }

    private static string Rows(List<BookTocPane.VisibleRow> rows)
    {
        var sb = new StringBuilder();
        foreach (var r in rows) sb.Append(r.Node.Id).Append(r.Expanded ? "+" : "").Append(',');
        return sb.ToString();
    }

    private static string Path(List<(BookTocNode Node, int Index)> path) => string.Join(",", path.Select(p => $"{p.Node.Id}@{p.Index}"));

    private static string Spans(List<BookTocPane.RowSpan> spans) => string.Join(";", spans.Select(s => $"{s.At}/{s.Removed}/{s.Inserted}"));

    private static string Cut(string s) => s.Length > 300 ? s[..300] + "..." : s;
}
