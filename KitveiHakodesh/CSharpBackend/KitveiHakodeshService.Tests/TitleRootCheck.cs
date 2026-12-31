using System.Text.Json;
using KitveiHakodesh.Core.SeforimDb;
using Microsoft.Data.Sqlite;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// A TOC path shown beside its book's title has of its root only what it adds to the title (SeforimDbTitleRoot): the cases
/// the page's TOC tree is tested with (titleRoot.test.ts), then each case as a book, through both path queries.
/// Run: --title-root-selftest &lt;titleRoot.cases.json&gt;; with a seforim.db after it, lists instead every root of that
/// library that differs from its title, and what the service does with it.
/// </summary>
internal static class TitleRootCheck
{
    public static int Run(string casesFile)
    {
        int failures = 0;
        void Check(bool ok, string what) { if (!ok) { failures++; Console.Error.WriteLine("  FAIL " + what); } }

        using var cases = JsonDocument.Parse(File.ReadAllText(casesFile));
        var books = cases.RootElement.EnumerateArray().Select(c =>
            (Title: c.GetProperty("title").GetString()!, Root: c.GetProperty("root").GetString()!, Added: c.GetProperty("added").GetString()!)).ToList();
        string folder = Path.Combine(AppContext.BaseDirectory, "test-work", "title-root-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        try
        {
            string file = Path.Combine(folder, "library.db");
            CreateLibrary(file, books);
            var queries = new SeforimDbQueries(file);
            for (int i = 0; i < books.Count; i++)
            {
                var (title, root, added) = books[i];
                string got = SeforimDbTitleRoot.AddedToTitle(title, root);
                Check(got == added, $"{title} / {root}: added '{got}', should be '{added}'");
                // Lines of the book: under the root itself, under chapter 1 section 1, under chapter 1 section 2.
                int rootLine = i * 3 + 1;
                string before = added == "" ? "" : added + " ";
                var paths = SeforimDbQueries.TocPathOfLines(queries.GetTocPathsForLines([rootLine, rootLine + 1]));
                Check(paths.GetValueOrDefault(rootLine) == (added == "" ? null : added), $"{title} / {root}: path of a line under the root");
                Check(paths.GetValueOrDefault(rootLine + 1) == before + "c1 s1", $"{title} / {root}: path of a line");
                var range = queries.GetEnclosingTocPathForLineRanges([new(7, rootLine + 1, rootLine + 2), new(8, rootLine, rootLine + 2)]);
                Check(range.Single(r => r.GroupKey == 7).TocPath == before + "c1", $"{title} / {root}: path of a range");
                Check(range.SingleOrDefault(r => r.GroupKey == 8)?.TocPath == (added == "" ? null : added), $"{title} / {root}: path of a range under the root");
            }
            // The book's name once more under a root that is left out; a siman number written like it is not that.
            Check(SeforimDbTitleRoot.PathBesideTitle("ספר עטרת מנחם", "עטרת מנחם", "s1", "עטרת מנחם") == "s1", "the name again under the root");
            Check(SeforimDbTitleRoot.PathBesideTitle("עטרת מנחם", "עטרת מנחם", null, "עטרת מנחם") == null, "nothing but the name");
            Check(SeforimDbTitleRoot.PathBesideTitle("רי\"ף", "רף", "s1", "שו״ת הרי״ף") == "רף s1", "a siman number like the name");
        }
        finally { SqliteConnection.ClearAllPools(); Directory.Delete(folder, recursive: true); }
        Console.WriteLine($"title root selftest: {(failures == 0 ? "PASS" : failures + " FAILED")}");
        return failures;
    }

    private static void CreateLibrary(string file, List<(string Title, string Root, string Added)> books)
    {
        using var connection = new SqliteConnection("Data Source=" + file);
        connection.Open();
        void Execute(string sql, params object[] values)
        {
            using var command = connection.CreateCommand();
            command.CommandText = sql;
            for (int i = 0; i < values.Length; i++) command.Parameters.AddWithValue("@" + i, values[i]);
            command.ExecuteNonQuery();
        }
        Execute(@"CREATE TABLE book (id INTEGER PRIMARY KEY, title TEXT NOT NULL);
                  CREATE TABLE line (id INTEGER PRIMARY KEY, bookId INTEGER NOT NULL, lineIndex INTEGER NOT NULL, content TEXT);
                  CREATE TABLE tocText (id INTEGER PRIMARY KEY, text TEXT NOT NULL);
                  CREATE TABLE tocEntry (id INTEGER PRIMARY KEY, bookId INTEGER NOT NULL, parentId INTEGER, textId INTEGER NOT NULL, level INTEGER NOT NULL, lineId INTEGER);
                  CREATE TABLE line_toc (lineId INTEGER PRIMARY KEY, tocEntryId INTEGER NOT NULL);");
        for (int i = 0; i < books.Count; i++)
        {
            int book = i + 1, id = i * 4 + 1, line = i * 3 + 1;
            Execute("INSERT INTO book VALUES (@0, @1)", book, books[i].Title);
            string[] texts = [books[i].Root, "c1", "s1", "s2"];
            object[] parents = [DBNull.Value, id, id + 1, id + 1];
            for (int e = 0; e < 4; e++)
            {
                Execute("INSERT INTO tocText VALUES (@0, @1)", id + e, texts[e]);
                Execute("INSERT INTO tocEntry VALUES (@0, @1, @2, @0, @3, NULL)", id + e, book, parents[e], Math.Min(e, 2));
            }
            int[] entries = [id, id + 2, id + 3];
            for (int l = 0; l < 3; l++)
            {
                Execute("INSERT INTO line VALUES (@0, @1, @2, '')", line + l, book, l);
                Execute("INSERT INTO line_toc VALUES (@0, @1)", line + l, entries[l]);
            }
        }
    }

    public static int ScanLibrary(string file)
    {
        using var connection = new SqliteConnection($"Data Source={file};Mode=ReadOnly");
        connection.Open();
        using var command = connection.CreateCommand();
        command.CommandText = @"SELECT b.id, b.title, tt.text FROM tocEntry te JOIN tocText tt ON tt.id = te.textId JOIN book b ON b.id = te.bookId
                                WHERE te.parentId IS NULL ORDER BY b.id, te.id";
        int same = 0, leftOut = 0, shortened = 0, kept = 0;
        using var reader = command.ExecuteReader();
        while (reader.Read())
        {
            string title = reader.GetString(1), root = reader.GetString(2);
            if (title == root) { same++; continue; }
            string added = SeforimDbTitleRoot.AddedToTitle(title, root);
            if (added == "") leftOut++; else if (added != root) shortened++; else kept++;
            Console.WriteLine($"{(added == "" ? "LEFT-OUT" : added != root ? "SHORT" : "KEPT")} | {reader.GetInt32(0)} | {title} | {root} | {added}");
        }
        Console.WriteLine($"roots: {same} same as the title, {leftOut} written differently and left out, {shortened} shortened to what they add, {kept} kept");
        return 0;
    }
}
