// Times what the book view asks Core for when a book opens (useBookViewLinesTable.load + first window):
// GetBookById, GetLineCharCounts, GetBookVersions, then BookLineWindow.Read(200 lines, with decorations).
// Per book: the first call (cold, this process) and the median of 7 repeats (warm). Books: by size rank.
// Args: <seforim.db>
using System.Diagnostics;
using System.Text;
using KitveiHakodesh.Core.BookView;
using KitveiHakodesh.Core.SeforimDb;
using Microsoft.Data.Sqlite;

static class BookOpenBench
{
    static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        string db = args[0];
        var picks = new List<(int Id, string Title, int Lines)>();
        using (var c = new SqliteConnection($"Data Source={db};Mode=ReadOnly"))
        {
            c.Open();
            var all = new List<(int, string, int)>();
            using (var cmd = c.CreateCommand())
            {
                cmd.CommandText = "SELECT id, title, totalLines FROM book WHERE totalLines > 0 ORDER BY totalLines";
                using var r = cmd.ExecuteReader();
                while (r.Read()) all.Add((r.GetInt32(0), r.GetString(1), r.GetInt32(2)));
            }
            Console.WriteLine($"INFO books with text: {all.Count}");
            foreach (double p in new[] { 0.10, 0.50, 0.90, 0.99, 1.0 })
                picks.Add(all[Math.Min(all.Count - 1, (int)(p * all.Count))]);
        }
        var q = new SeforimDbQueries(db);
        foreach (var (id, title, lines) in picks)
        {
            Console.WriteLine($"BOOK {id} \"{title}\" lines={lines}");
            Time("GetBookById", () => q.GetBookById(id));
            Time("GetLineCharCounts", () => q.GetLineCharCounts(id));
            Time("GetBookVersions", () => q.GetBookVersions(id));
            Time("GetLinesPaged(200)", () => q.GetLinesPaged(id, 200, 0, 0));
            Time("BookLineWindow(200,deco)", () => BookLineWindow.Read(q, null, id, 200, 0, 0, true));
            Time("BookLineWindow(200,deco,mid)", () => BookLineWindow.Read(q, null, id, 200, lines / 2, 0, true));
            Time("BookLineWindow(800,deco)", () => BookLineWindow.Read(q, null, id, 800, 0, 0, true));
        }
        return 0;
    }

    static void Time(string name, Func<object> f)
    {
        var sw = Stopwatch.StartNew();
        f();
        double cold = sw.Elapsed.TotalMilliseconds;
        var warm = new List<double>();
        for (int i = 0; i < 7; i++) { sw.Restart(); f(); warm.Add(sw.Elapsed.TotalMilliseconds); }
        warm.Sort();
        Console.WriteLine($"  TIME {name,-30} first {cold,9:F2} ms | warm median {warm[3],9:F2} ms (min {warm[0]:F2}, max {warm[^1]:F2})");
    }
}
