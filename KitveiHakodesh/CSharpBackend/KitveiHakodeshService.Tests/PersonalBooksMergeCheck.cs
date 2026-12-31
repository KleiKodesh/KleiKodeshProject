using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// --personal-books-selftest: the library Otzaria generates from the user's own books (everything under
/// "ספרים אישיים") joins the main catalog's folders (issue #427).
/// </summary>
public static class PersonalBooksMergeCheck
{
    public static int Run()
    {
        int failures = 0;
        void Expect(string what, string? actual, string? expected)
        {
            bool ok = actual == expected;
            if (!ok) failures++;
            Console.WriteLine($"  {(ok ? "ok:  " : "FAIL:")} {what}: {actual ?? "(none)"}{(ok ? "" : $"  expected {expected ?? "(none)"}")}");
        }
        static SeforimDbCategorySource Source(int slot, params (int Id, int? Parent, string Title, int Books)[] rows)
        {
            var source = new SeforimDbCategorySource(slot);
            foreach (var (id, parent, title, books) in rows)
            {
                source.Categories.Add((id, parent, title));
                if (books > 0) source.DirectBookCounts[id] = books;
            }
            return source;
        }
        static string? Path(SeforimDbCategoryGraph graph, int slot, int id) =>
            graph.PathTitles(slot, id) is { } titles ? string.Join("/", titles) : null;
        static string Names(SeforimDbCategoryGraph graph, int? id) =>
            string.Join(",", graph.ChildFolders(id)!.ConvertAll(f => $"{f.Title}={f.BookCount}"));

        var main = Source(0, (1, null, "תלמוד", 0), (2, 1, "בבלי", 5), (3, null, "הלכה", 2), (4, 3, "שו\"ת", 1), (5, null, "חסידות", 1));

        var personal = Source(1,
            (1, null, "ספרים אישיים", 0),
            (2, 1, "הלכה", 1), (3, 2, "שו״ת", 1), (4, 1, "תלמוד בבלי", 1),
            (5, 1, "צדיק וטוב לו", 0), (6, 5, "הלכה", 1), (7, 5, "חסידות", 1), (8, 5, "תלמוד בבלי", 1),
            (9, 2, "חדש", 1), (10, 6, "חדש", 1),
            (11, 1, "שונות", 1), (12, 11, "פנימי", 0), (13, 12, "הלכה", 1));
        var graph = SeforimDbCategoryGraph.Build([main, personal]);
        Expect("folder in the wrapper", Path(graph, 1, 2), "הלכה");
        Expect("its subfolder", Path(graph, 1, 3), "הלכה/שו\"ת");
        Expect("split name", Path(graph, 1, 4), "תלמוד/בבלי");
        Expect("own folder's halacha", Path(graph, 1, 6), "הלכה");
        Expect("own folder's chassidus", Path(graph, 1, 7), "חסידות");
        Expect("own folder's split name", Path(graph, 1, 8), "תלמוד/בבלי");
        Expect("no counterpart stays", Path(graph, 1, 11), "ספרים אישיים/שונות");
        Expect("deeper folders stay", Path(graph, 1, 13), "ספרים אישיים/שונות/פנימי/הלכה");
        Expect("emptied own folder is gone", Path(graph, 1, 5), null);
        Expect("top level", Names(graph, null), "תלמוד=7,הלכה=8,חסידות=2,ספרים אישיים=2");
        Expect("one new subfolder for both", Names(graph, 3), "שו\"ת=2,חדש=2");

        var allMatch = SeforimDbCategoryGraph.Build([main, Source(1, (1, null, "ספרים אישיים", 0), (2, 1, "הלכה", 1))]);
        Expect("emptied wrapper is gone", Names(allMatch, null), "תלמוד=5,הלכה=4,חסידות=1");

        var plain = SeforimDbCategoryGraph.Build([main, Source(1, (1, null, "אוסף", 0), (2, 1, "הלכה", 1))]);
        Expect("any other library is as before", Path(plain, 1, 2), "אוסף/הלכה");

        // Two wrapped libraries, and a wrapper whose folders form a loop.
        var two = SeforimDbCategoryGraph.Build([main, personal, Source(2, (1, null, "ספרים אישיים", 0), (2, 1, "שונות", 1), (3, 1, "הלכה", 1), (4, 5, "א", 0), (5, 4, "ב", 1))]);
        Expect("second library, same own folder", Path(two, 2, 2), "ספרים אישיים/שונות");
        Expect("second library, main folder", Path(two, 2, 3), "הלכה");

        // The index stamp: marked only for a library with the wrapper; a file that is no library is skipped.
        string folder = System.IO.Path.Combine(AppContext.BaseDirectory, "personal-books-check");
        Directory.CreateDirectory(folder);
        try
        {
            bool HasRoot(string name, string title)
            {
                string file = System.IO.Path.Combine(folder, name);
                using (var conn = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={file};Pooling=False"))
                {
                    conn.Open();
                    using var cmd = conn.CreateCommand();
                    cmd.CommandText = "CREATE TABLE category(id INTEGER PRIMARY KEY, parentId INTEGER, title TEXT); INSERT INTO category VALUES(1, NULL, $title)";
                    cmd.Parameters.AddWithValue("$title", title);
                    cmd.ExecuteNonQuery();
                }
                return SeforimDbQueries.HasPersonalBooksRoot(file);
            }
            Expect("wrapped file", HasRoot("wrapped.db", "ספרים אישיים").ToString(), "True");
            Expect("ordinary file", HasRoot("plain.db", "הלכה").ToString(), "False");

            // A book Otzaria keeps as a file: its path is told only when the library has no text of it, and only in its own library.
            string? FileOf(string name, string root, string? path, string? type, bool withLine)
            {
                string file = System.IO.Path.Combine(folder, name);
                using (var conn = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={file};Pooling=False"))
                {
                    conn.Open();
                    using var cmd = conn.CreateCommand();
                    cmd.CommandText = @"
                        CREATE TABLE category(id INTEGER PRIMARY KEY, parentId INTEGER, title TEXT);
                        CREATE TABLE book(id INTEGER PRIMARY KEY, categoryId INTEGER, title TEXT, totalLines INTEGER, filePath TEXT, fileType TEXT);
                        CREATE TABLE line(id INTEGER PRIMARY KEY, bookId INTEGER, lineIndex INTEGER, content TEXT);
                        INSERT INTO category VALUES(1, NULL, $root), (2, 1, 'my folder');
                        INSERT INTO book VALUES(1, 2, 'my book', 0, $path, $type);" + (withLine ? "INSERT INTO line VALUES(1, 1, 0, 'text')" : "");
                    cmd.Parameters.AddWithValue("$root", root);
                    cmd.Parameters.AddWithValue("$path", (object?)path ?? DBNull.Value);
                    cmd.Parameters.AddWithValue("$type", (object?)type ?? DBNull.Value);
                    cmd.ExecuteNonQuery();
                }
                var reader = SeforimDbQueries.ForAdditionalLibrary(file);
                return reader.SourceFileOf(reader.GetBookById(1)!, 1);
            }
            const string Personal = "ספרים אישיים", Doc = @"C:\books\my book.docx";
            Expect("a personal book kept as a file", FileOf("file.db", Personal, Doc, "docx", false), Doc);
            Expect("its text is in the library", FileOf("lines.db", Personal, Doc, "txt", true), null);
            Expect("no file", FileOf("nofile.db", Personal, null, "txt", false), null);
            Expect("a web address", FileOf("link.db", Personal, "https://example.com", "link", false), null);
            Expect("another library's path", FileOf("other.db", "הלכה", Doc, "docx", false), null);
            string junk = System.IO.Path.Combine(folder, "junk.db");
            File.WriteAllText(junk, new string('x', 5000));
            Expect("not a database", SeforimDbQueries.HasPersonalBooksRoot(junk).ToString(), "False");
        }
        finally
        {
            GC.Collect();   // the failed open of the junk file holds it until its connection is finalized
            GC.WaitForPendingFinalizers();
            Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
            Directory.Delete(folder, recursive: true);
        }

        Console.WriteLine(failures == 0 ? "personal books selftest: PASS" : $"{failures} FAILED");
        return failures;
    }
}
