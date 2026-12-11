// CI-only rig (.github/workflows/book-toc-bench.yml): times every book TOC service op on the
// books with the biggest TOCs in the real seforim.db. Prints one line per book, then the worst case.
using System.Diagnostics;
using KitveiHakodesh.Core.SeforimDb;
using Microsoft.Data.Sqlite;

var dbPath = args[0];
int top = args.Length > 1 ? int.Parse(args[1]) : 30;
var books = new List<(int Id, int Count)>();
using (var c = new SqliteConnection($"Data Source={dbPath};Mode=ReadOnly"))
{
    c.Open();
    using var cmd = c.CreateCommand();
    cmd.CommandText = "SELECT bookId, COUNT(*) n FROM tocEntry GROUP BY bookId ORDER BY n DESC LIMIT $n";
    cmd.Parameters.AddWithValue("$n", top);
    using var r = cmd.ExecuteReader();
    while (r.Read()) books.Add((r.GetInt32(0), r.GetInt32(1)));
}
var worst = new Dictionary<string, double>();
var warm = true; // the first pass (books[0] untimed) pays JIT and SQLite start-up
void Note(string op, double ms) { if (warm) return; if (!worst.TryGetValue(op, out var w) || ms > w) worst[op] = ms; }
double Time(string op, Action a) { var sw = Stopwatch.StartNew(); a(); var ms = sw.Elapsed.TotalMilliseconds; Note(op, ms); return ms; }

var none = new HashSet<long>();
foreach (var (id, count) in books.Take(1).Concat(books))
{
    var db = new SeforimDbQueries(dbPath);
    BookTocView view = null;
    var open = Time("open (cold)", () => view = db.GetBookTocView(id, null));
    var db2 = new SeforimDbQueries(dbPath); db2.GetBookById(id);
    List<TocEntryRow> mainRows = null; List<AltTocStructureWithEntries> altRows = null;
    var readMain = Time("open: read main rows", () => mainRows = db2.GetAllTocEntries(id));
    var readAlt = Time("open: read alt rows", () => altRows = db2.GetAltTocForBook(id));
    var build = Time("open: build view", () => BookTocView.Build(id, "x", mainRows, altRows, s => s.Key));
    var reopen = Time("reopen (cached)", () => db.GetBookTocView(id, null));
    var all = new HashSet<long>();
    var queue = new Queue<long?>(); queue.Enqueue(null);
    while (queue.Count > 0) foreach (var x in view.Main.Children(queue.Dequeue())) if (x.HasChildren && all.Add(x.Id)) queue.Enqueue(x.Id);
    var rows = Time("first window", () => view.Main.VisibleRows(none, 0, 200));
    var total = view.Main.VisibleRows(all, 0, 0).Total;
    var mid = Time("window mid (all open)", () => view.Main.VisibleRows(all, total / 2, total / 2 + 200));
    var spans = Time("expand spans", () => view.Main.ChangedSpans(none, all));
    var lastLine = 0; foreach (var n in view.Main.RowsInLineRange(0, int.MaxValue)) lastLine = Math.Max(lastLine, n.LineIndex ?? 0);
    var at = Time("at line", () => { view.Main.EntryAtLineInRowOrder(lastLine / 2); BookTocLookups.SectionAt(view, lastLine / 2, null, null); });
    double search = 0;
    foreach (var q in new[] { "א", "פרק", "הלכות שבת", "סימן ק" }) search = Math.Max(search, Time("search", () => view.Search(q, 100)));
    var land = Time("landmarks", () => BookTocLookups.Landmarks(view));
    if (warm) { warm = false; continue; }
    Console.WriteLine($"BOOK {id} toc={count} open={open:F1}ms (main {readMain:F1} alt {readAlt:F1} build {build:F1}) reopen={reopen:F2}ms window={rows:F2}ms mid={mid:F2}ms spans={spans:F2}ms atLine={at:F2}ms search={search:F1}ms landmarks={land:F1}ms");
}
Console.WriteLine();
foreach (var kv in worst) Console.WriteLine($"WORST {kv.Key}: {kv.Value:F2} ms");
