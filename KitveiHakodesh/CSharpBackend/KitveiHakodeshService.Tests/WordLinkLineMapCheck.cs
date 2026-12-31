using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.SeforimDb;
using Microsoft.Data.Sqlite;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// The companion's map of the lines that have a word-link mark (SeforimDbWordLinkLineMap): on a
/// synthetic library with random links and marks, windows read through the map have exactly the marks
/// expected from the written links, as they do before the map is there; a changed library and a
/// companion built for another library are not trusted and are rebuilt; a library without marks works.
/// Run: --word-link-map-selftest
/// </summary>
internal static class WordLinkLineMapCheck
{
    private const int Lines = 20000;   // five chunks of the map
    private static int _failures;

    private sealed record Mark(int Side, int SourceLine, int TargetLine, int CharStart, bool SameBook, bool Hidden);

    public static int Run()
    {
        _failures = 0;
        string dir = Path.Combine(AppContext.BaseDirectory, "test-work", "word-link-map-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            string first = Path.Combine(dir, "first.db"), second = Path.Combine(dir, "second.db"), empty = Path.Combine(dir, "empty.db");
            var firstMarks = CreateDb(first, 1, 3000);
            var secondMarks = CreateDb(second, 2, 3000);
            CreateDb(empty, 3, 0);

            var queries = new SeforimDbQueries(first);
            Compare(queries, firstMarks, "before the map (by link)", 1);
            Built(queries, "first library");
            Compare(queries, firstMarks, "through the map", 60);
            Check(StoredSignature().EndsWith("first.db", StringComparison.Ordinal), "the map is of the first library");
            long rows = Rows();
            Check(rows is > 0 and <= 10, $"at most one row a chunk and side ({rows})");

            // A new mark on a line that had none, written to the library file: the old map must not hide it.
            int unmarked = Enumerable.Range(1, Lines).First(id => firstMarks.All(m => m.SourceLine != id && m.TargetLine != id));
            var added = new Mark(0, unmarked, unmarked == 1 ? 2 : 1, 3, false, false);
            using (var write = OpenWrite(first)) AddMark(write, 900001, added);
            File.SetLastWriteTimeUtc(first, DateTime.UtcNow.AddMinutes(1));
            firstMarks.Add(added);
            Check(queries.GetWordLinkAnchorsForLines(new List<int> { unmarked }).Rows.Count == 1, "a mark added to the library is found at once");
            Built(queries, "changed library");
            Compare(queries, firstMarks, "through the rebuilt map", 60);

            // The same in WAL mode, not yet in the library file itself: size and last write stay as they were.
            using (var wal = OpenWrite(first))
            {
                Execute(wal, "PRAGMA journal_mode=WAL");
                queries.GetWordLinkAnchorsForLines(new List<int> { 1 });
                Built(queries, "library in WAL mode");
                Compare(queries, firstMarks, "WAL mode, through the map", 5);
                var before = new FileInfo(first);
                (long, DateTime) stamp = (before.Length, before.LastWriteTimeUtc);
                int bare = Enumerable.Range(1, Lines).First(id => firstMarks.All(m => m.SourceLine != id && m.TargetLine != id));
                added = new Mark(0, bare, 1, 4, false, false);
                AddMark(wal, 900002, added);
                firstMarks.Add(added);
                var after = new FileInfo(first);
                Check(stamp == (after.Length, after.LastWriteTimeUtc), "the library file itself has not changed");
                Check(queries.GetWordLinkAnchorsForLines(new List<int> { bare }).Rows.Count == 1, "a mark still in the -wal file is found at once");
                Built(queries, "changed library in WAL mode");
                Compare(queries, firstMarks, "WAL mode, through the rebuilt map", 60);
                Execute(wal, "PRAGMA wal_checkpoint(TRUNCATE)");
            }
            Compare(queries, firstMarks, "after the checkpoint", 1);
            Built(queries, "after the checkpoint");

            // Another library takes the companion over, and back, while both stay open.
            var other = new SeforimDbQueries(second);
            Compare(other, secondMarks, "second library, the companion is the first's", 1);
            Built(other, "second library");
            Compare(other, secondMarks, "second library through its map", 60);
            Compare(queries, firstMarks, "first library, the companion is the second's", 1);
            Built(queries, "first library again");
            Compare(queries, firstMarks, "first library through its map again", 60);

            string gone = Path.Combine(dir, "gone.db");
            File.Copy(empty, gone);
            var missing = new SeforimDbQueries(gone);
            missing.GetWordLinkAnchorsForLines(new List<int> { 1 });
            Built(missing, "library about to go");
            SqliteConnection.ClearAllPools();
            File.Delete(gone);
            try { missing.GetWordLinkAnchorsForLines(new List<int> { 1 }); Check(false, "a missing library is said"); }
            catch (Exception e) { Check(e is SeforimDbUnavailableException, "a missing library is said: " + e.GetType().Name); }

            var none = new SeforimDbQueries(empty);
            Compare(none, new List<Mark>(), "library without marks", 1);
            Built(none, "library without marks");
            Compare(none, new List<Mark>(), "library without marks, through its map", 5);
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(dir, true); } catch (IOException) { }
        }
        Console.WriteLine(_failures == 0 ? "word-link map selftest: PASS" : $"word-link map selftest: {_failures} FAILED");
        return _failures;
    }

    private static void Built(SeforimDbQueries queries, string what)
    {
        Check(queries.WaitForWordLinkLineMap(30000) && queries.WordLinkLineMapUnavailableReason is null,
              $"built: {what} {queries.WordLinkLineMapUnavailableReason}");
    }

    /// <summary>Random windows (and one of scattered lines): the rows are the written marks.</summary>
    private static void Compare(SeforimDbQueries queries, List<Mark> marks, string what, int windows)
    {
        var random = new Random(403);
        int wrong = 0, found = 0;
        for (int i = 0; i <= windows; i++)
        {
            int start = random.Next(1, Lines - 200);
            var ids = i == windows ? Enumerable.Range(0, 100).Select(_ => random.Next(1, Lines + 1)).Distinct().ToList()
                                   : Enumerable.Range(start, 200).ToList();
            var set = ids.ToHashSet();
            var expected = marks.Where(m => m.Side == 0 ? set.Contains(m.SourceLine) : set.Contains(m.TargetLine) && !m.SameBook && !m.Hidden)
                .Select(m => m.Side == 0 ? (m.SourceLine, m.CharStart, m.TargetLine) : (m.TargetLine, m.CharStart, m.SourceLine)).Order().ToList();
            var got = queries.GetWordLinkAnchorsForLines(ids).Rows.Select(r => (r.LineId, r.CharStart, r.TargetLineId)).Order().ToList();
            found += got.Count;
            if (!got.SequenceEqual(expected)) wrong++;
        }
        Check(wrong == 0 && (marks.Count == 0 || found > 0), $"{what}: {windows + 1} windows, {found} marks, {wrong} wrong");
    }

    private static string CompanionPath => AppFileLocator.ResolveWritablePath("seforim-db-companion.db");
    private static string StoredSignature() => (string)Scalar("SELECT signature FROM word_link_line_map_state")!;
    private static long Rows() => (long)Scalar("SELECT count(*) FROM word_link_line_map")!;
    private static object? Scalar(string sql)
    {
        using var conn = new SqliteConnection($"Data Source={CompanionPath};Mode=ReadOnly;Pooling=False");
        conn.Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        return cmd.ExecuteScalar();
    }

    private static SqliteConnection OpenWrite(string path)
    {
        var conn = new SqliteConnection($"Data Source={path};Pooling=False");
        conn.Open();
        return conn;
    }

    private static void Execute(SqliteConnection conn, string sql)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }

    /// <summary>Two books of 10,000 lines each; links with a mark on either side, links without one, links
    /// inside one book and links hidden on their target side.</summary>
    private static List<Mark> CreateDb(string path, int seed, int links)
    {
        var random = new Random(seed);
        var marks = new List<Mark>();
        using var conn = OpenWrite(path);
        Execute(conn, @"
            CREATE TABLE category (id INTEGER PRIMARY KEY, parentId INTEGER, title TEXT, level INTEGER, orderIndex INTEGER);
            CREATE TABLE book (id INTEGER PRIMARY KEY, categoryId INTEGER, title TEXT, orderIndex INTEGER);
            CREATE TABLE line (id INTEGER PRIMARY KEY, bookId INTEGER, lineIndex INTEGER, content TEXT);
            CREATE TABLE connection_type (id INTEGER PRIMARY KEY, name TEXT);
            CREATE TABLE link (id INTEGER PRIMARY KEY, sourceBookId INTEGER, targetBookId INTEGER, sourceLineId INTEGER, targetLineId INTEGER, targetLineIndex INTEGER, connectionTypeId INTEGER);
            CREATE INDEX idx_link_source ON link(sourceLineId);
            CREATE INDEX idx_link_target ON link(targetLineId);
            CREATE TABLE link_anchor (linkId INTEGER NOT NULL, side INTEGER NOT NULL, charStart INTEGER NOT NULL, charEnd INTEGER, label TEXT, PRIMARY KEY (linkId, side, charStart));
            CREATE TABLE link_suppressed_side (linkId INTEGER NOT NULL, side INTEGER NOT NULL, PRIMARY KEY (linkId, side));
            INSERT INTO category VALUES (1, NULL, 'root', 0, 0);
            INSERT INTO book VALUES (1, 1, 'one', 0), (2, 1, 'two', 1);
            INSERT INTO connection_type VALUES (1, 'COMMENTARY');
            WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20000)
            INSERT INTO line SELECT i, 1 + (i - 1) / 10000, (i - 1) % 10000, 'text' FROM n;");
        using var tx = conn.BeginTransaction();
        for (int id = 1; id <= links; id++)
        {
            int source = random.Next(1, Lines + 1), target = random.Next(1, Lines + 1), kind = random.Next(4);
            var mark = new Mark(kind == 0 ? 0 : 1, source, target, random.Next(50), Book(source) == Book(target), kind == 2);
            if (kind == 3) AddLink(conn, id, mark);
            else { AddMark(conn, id, mark); marks.Add(mark); }
        }
        tx.Commit();
        return marks;
    }

    private static int Book(int line) => 1 + (line - 1) / 10000;

    private static void AddLink(SqliteConnection conn, int id, Mark m) => Execute(conn,
        $"INSERT INTO link VALUES ({id}, {Book(m.SourceLine)}, {Book(m.TargetLine)}, {m.SourceLine}, {m.TargetLine}, {(m.TargetLine - 1) % 10000}, 1)");

    private static void AddMark(SqliteConnection conn, int id, Mark m)
    {
        AddLink(conn, id, m);
        Execute(conn, $"INSERT INTO link_anchor VALUES ({id}, {m.Side}, {m.CharStart}, NULL, 'a')");
        if (m.Hidden) Execute(conn, $"INSERT INTO link_suppressed_side VALUES ({id}, 1)");
    }

    private static void Check(bool ok, string what)
    {
        if (!ok) _failures++;
        Console.WriteLine($"  {(ok ? "ok  " : "FAIL")} {what}");
    }
}
