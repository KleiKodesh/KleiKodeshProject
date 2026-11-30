// The book filter run by FTS5 two ways on the same fts15 index: the scope tokens in the MATCH
// (production, SeforimDbFtsSelectionScope) against rowid ranges (rowid = catalog position, a book
// = one run of positions in block_position). Times only the FTS5 pass (rowids read, nothing
// else), so the two filter mechanisms are compared and nothing more. Every way must return the
// same rows as the tokens: the RANGES lines say so.
#if SCOPED
using System.Diagnostics;
using FtsLib;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.SeforimDbFullTextSearch;
using Microsoft.Data.Sqlite;

static class FtsRangeBench
{
    const int Runs = 5;

    public static void Run(string db, string dir, string label)
    {
        // block id -> its first position and count, in position order
        var blocks = new List<(long Block, long First, long Last)>();
        using (var c = Open(Path.Combine(dir, "lines.fts5.db")))
        using (var cmd = c.CreateCommand())
        {
            cmd.CommandText = "SELECT block_id, first_position, count FROM block_position ORDER BY first_position";
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                long count = r.GetInt64(2);
                if (count > 0) blocks.Add((r.GetInt64(0), r.GetInt64(1), r.GetInt64(1) + count - 1));
            }
        }
        var corpus = new SeforimDbFtsCorpus(db, SeforimDbFtsBookOrder.Catalog);
        var keysOfBlock = corpus.BlockScopeKeys();
        (corpus as IDisposable)?.Dispose();
        Console.WriteLine($"RANGES {label} | {blocks.Count:N0} blocks in block_position");

        var queries = new SeforimDbQueries(db);
        int tanach = ScalarInt(db, "SELECT id FROM category WHERE parentId IS NULL AND title LIKE 'תנ%' ORDER BY orderIndex LIMIT 1");
        int tanachChild = ScalarInt(db, $"SELECT id FROM category WHERE parentId = {tanach} ORDER BY orderIndex LIMIT 1");
        int rashi = ScalarInt(db, "SELECT id FROM book WHERE title LIKE 'רש\"י על בראשית%' ORDER BY id LIMIT 1");
        var realBooks = blocks.Where(b => !SeforimDbNoteIds.IsVirtual(b.Block)).Select(b => (int)b.Block).ToList();
        List<int> Spread(int n) => Enumerable.Range(0, n).Select(i => realBooks[(int)((long)i * realBooks.Count / n)]).ToList();
        BookSelectionRule Root(bool on) => new() { CategoryId = SeforimDbQueries.SelectionRootId, Checked = on };

        var scopes = new (string Name, FtsScope Scope, bool PerBookToo)[]
        {
            ("book Rashi Bereshit", SeforimDbFtsSelectionScope.FromRules(queries, new List<BookSelectionRule> { Root(false), new() { BookId = rashi, Checked = true } }), false),
            ("category Tanach", SeforimDbFtsSelectionScope.FromRules(queries, new List<BookSelectionRule> { Root(false), new() { CategoryId = tanach, Checked = true } }), true),
            ("Tanach minus child", SeforimDbFtsSelectionScope.FromRules(queries, new List<BookSelectionRule> { Root(false), new() { CategoryId = tanach, Checked = true }, new() { CategoryId = tanachChild, Checked = false } }), false),
            ("@ 50 spread books", SeforimDbFtsSelectionScope.FromSelection(queries, null, Spread(50)), false),
            ("@ 500 spread books", SeforimDbFtsSelectionScope.FromSelection(queries, null, Spread(500)), false),
        };

        using var conn = Open(Path.Combine(dir, "lines.fts5.db"));
        foreach (string[] words in new[]
                 {
                     new[] { "אמר" },
                     new[] { "משה" },
                     new[] { "רבי", "יהודה" },
                 })
        {
            string expr = string.Join(" AND ", words.Select(w => "(\"" + w + "\")"));
            string q = string.Join(" ", words).Replace("אמר", "amar").Replace("משה", "moshe")
                .Replace("רבי יהודה", "rabbi yehuda");
            var (all, tAll) = Time(() => Rows(conn, expr, null));
            Console.WriteLine($"RANGES {label} | {q,-12} | {"whole library",-20} | rows {all,9:N0} | no filter {tAll,8:F1} ms");
            foreach (var (name, scope, perBookToo) in scopes)
            {
                var inScope = blocks.Where(b => Admits(scope, keysOfBlock.TryGetValue(b.Block, out var k) ? k : Array.Empty<string>())).ToList();
                var ranges = Merge(inScope);
                var (tokRows, tTok) = Time(() => Rows(conn, FtsScopeTokens.Restrict(expr, scope), null));
                var (perRows, tPer) = Time(() => PerRange(conn, expr, ranges));
                var (spanRows, tSpan) = Time(() => Span(conn, expr, ranges));
                string orPart = "";
                if (ranges.Count <= 500)   // SQLite's expression depth limit (1000) nests each OR
                {
                    try
                    {
                        var (orRows, tOr) = Time(() => Rows(conn, expr, ranges));
                        orPart = $" | ORed {tOr,8:F1} ms" + (orRows == tokRows ? "" : $" (rows {orRows:N0} DIFFER)");
                    }
                    catch (SqliteException e) { orPart = " | ORed failed: " + e.SqliteErrorCode; }
                }
                bool same = perRows == tokRows && spanRows == tokRows;
                Console.WriteLine($"RANGES {label} | {q,-12} | {name,-20} | rows {tokRows,9:N0} | ranges {ranges.Count,5} | tokens {tTok,8:F1} ms | per range {tPer,8:F1} ms | one span {tSpan,8:F1} ms{orPart} | {(same ? "same rows" : $"ROWS DIFFER per {perRows:N0} span {spanRows:N0}")}");
                if (perBookToo)
                {
                    // Another book order keeps each book whole but scatters a category's books:
                    // one range per book, unmerged, stands in for it.
                    var perBook = inScope.Select(b => (b.First, b.Last)).ToList();
                    var (pbRows, tPb) = Time(() => PerRange(conn, expr, perBook));
                    var (pbSpanRows, tPbSpan) = Time(() => Span(conn, expr, perBook));
                    Console.WriteLine($"RANGES {label} | {q,-12} | {name + " per book",-20} | rows {pbRows,9:N0} | ranges {perBook.Count,5} | tokens {tTok,8:F1} ms | per range {tPb,8:F1} ms | one span {tPbSpan,8:F1} ms | {(pbRows == tokRows && pbSpanRows == tokRows ? "same rows" : "ROWS DIFFER")} (simulated scattered order)");
                }
            }
        }
    }

    // FtsScope's meaning (FtsScopeTokens.Restrict) on one block's keys. Without is not used here.
    static bool Admits(FtsScope scope, IReadOnlyList<string> keys)
    {
        if (scope == null) return true;
        bool any = scope.AnyOf.Any(c => (c.Key == null || keys.Contains(c.Key)) && !c.Except.Any(keys.Contains));
        return any && (scope.RequireAny == null || scope.RequireAny.Any(keys.Contains));
    }

    static List<(long First, long Last)> Merge(List<(long Block, long First, long Last)> inScope)
    {
        var ranges = new List<(long First, long Last)>();
        foreach (var b in inScope)
        {
            if (ranges.Count > 0 && ranges[^1].Last + 1 == b.First) ranges[^1] = (ranges[^1].First, b.Last);
            else ranges.Add((b.First, b.Last));
        }
        return ranges;
    }

    // One MATCH; ranges (if any) ORed into the WHERE clause.
    static long Rows(SqliteConnection conn, string match, List<(long First, long Last)> ranges)
    {
        if (match == null) return 0;
        using var cmd = conn.CreateCommand();
        string where = ranges == null ? "" : ranges.Count == 0 ? " AND 0"
            : " AND (" + string.Join(" OR ", ranges.Select(r => $"rowid BETWEEN {r.First} AND {r.Last}")) + ")";
        cmd.CommandText = "SELECT rowid FROM line_fts WHERE line_fts MATCH $q" + where;
        cmd.Parameters.AddWithValue("$q", match);
        return Drain(cmd, null);
    }

    // One prepared MATCH run once per range (rowid BETWEEN is handed to FTS5, a seek).
    static long PerRange(SqliteConnection conn, string match, List<(long First, long Last)> ranges)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT rowid FROM line_fts WHERE line_fts MATCH $q AND rowid BETWEEN $a AND $b";
        cmd.Parameters.AddWithValue("$q", match);
        var a = cmd.Parameters.Add("$a", SqliteType.Integer);
        var b = cmd.Parameters.Add("$b", SqliteType.Integer);
        long n = 0;
        foreach (var r in ranges) { a.Value = r.First; b.Value = r.Last; n += Drain(cmd, null); }
        return n;
    }

    // FtsLib's many-ranges way (FindSubstringCandidates): one MATCH over the whole span, rows
    // between the ranges dropped here.
    static long Span(SqliteConnection conn, string match, List<(long First, long Last)> ranges)
    {
        if (ranges.Count == 0) return 0;
        var sorted = ranges.OrderBy(r => r.First).ToList();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT rowid FROM line_fts WHERE line_fts MATCH $q AND rowid BETWEEN $a AND $b ORDER BY rowid";
        cmd.Parameters.AddWithValue("$q", match);
        cmd.Parameters.AddWithValue("$a", sorted[0].First);
        cmd.Parameters.AddWithValue("$b", sorted.Max(r => r.Last));
        int at = 0;
        return Drain(cmd, rowid =>
        {
            while (at < sorted.Count && sorted[at].Last < rowid) at++;
            return at < sorted.Count && sorted[at].First <= rowid;
        });
    }

    static long Drain(SqliteCommand cmd, Func<long, bool> keep)
    {
        long n = 0;
        using var r = cmd.ExecuteReader();
        while (r.Read()) if (keep == null || keep(r.GetInt64(0))) n++;
        return n;
    }

    // One warm-up, then the median of Runs.
    static (long Rows, double Ms) Time(Func<long> run)
    {
        long rows = run();
        var times = new List<double>();
        for (int i = 0; i < Runs; i++)
        {
            var sw = Stopwatch.StartNew();
            long again = run();
            times.Add(sw.Elapsed.TotalMilliseconds);
            if (again != rows) throw new InvalidOperationException("rows changed between runs");
        }
        times.Sort();
        return (rows, times[Runs / 2]);
    }

    static SqliteConnection Open(string path)
    {
        var c = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Mode = SqliteOpenMode.ReadOnly }.ToString());
        c.Open();
        return c;
    }

    static int ScalarInt(string db, string sql)
    {
        using var c = Open(db);
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        return Convert.ToInt32(cmd.ExecuteScalar());
    }
}
#endif
