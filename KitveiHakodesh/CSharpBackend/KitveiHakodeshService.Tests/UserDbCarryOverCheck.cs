using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.UserAnnotations;
using Microsoft.Data.Sqlite;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Library switch merges user_settings.db: two synthetic libraries whose book/line ids differ,
/// rows translated by title + lineIndex, destination rows untouched, duplicates skipped,
/// untranslatable rows counted, a second run adds nothing. Run: --userdb-carryover-selftest
/// </summary>
internal static class UserDbCarryOverCheck
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    public static int Run()
    {
        _failures = 0;
        string dir = Path.Combine(Path.GetTempPath(), "userdb-carryover-" + Guid.NewGuid().ToString("N"));
        try
        {
            string oldLib = Library(Path.Combine(dir, "old"), (10, "A"), (11, "B"), (12, "Dup"), (13, "Dup"));
            string newLib = Library(Path.Combine(dir, "new"), (20, "B"), (21, "A"));   // ids differ, A lineIds differ
            // old line id = book*100 + index; new line id = book*1000 + index

            // Destination missing: merged into a fresh file.
            string oldUser = UserAnnotationStore.DeriveDatabasePath(oldLib);
            new UserAnnotationStore(oldUser).EnsureCreated();
            Sql(oldUser,
                "INSERT INTO user_highlights (bookId,lineId,startOffset,endOffset,colorArgb,createdAt) VALUES (10,1003,0,5,1,1),(12,1201,0,1,1,1),(11,1102,2,4,7,1);" +
                "INSERT INTO user_notes (bookId,lineId,startOffset,endOffset,note,quote,createdAt,updatedAt) VALUES (10,1001,0,2,'n','q',1,1);" +
                "INSERT INTO user_bookmarks (owner,bookmarkId,lineId,lineIndex,label) VALUES ('10',5,1002,2,'x'),('pdf:c:/a.pdf',6,0,0,'p'),('99',7,0,0,'gone');" +
                $"INSERT INTO user_highlights (bookId,lineId,startOffset,endOffset,colorArgb,createdAt) VALUES ({SeforimDbNoteIds.EncodeBook(10)},{SeforimDbNoteIds.EncodeLine(1003, 4)},0,1,1,1);" +
                "CREATE TABLE user_editions (id INTEGER PRIMARY KEY AUTOINCREMENT, bookId INTEGER NOT NULL, kind TEXT NOT NULL, filePath TEXT NULL, hbId TEXT NULL, title TEXT NOT NULL, addedAt INTEGER NOT NULL);" +
                "INSERT INTO user_editions (bookId,kind,filePath,hbId,title,addedAt) VALUES (11,'hb',NULL,'123','t',1);");

            string newUser = UserAnnotationStore.DeriveDatabasePath(newLib);
            // Pre-existing destination row: same range on book B (new id 20), different colour.
            new UserAnnotationStore(newUser).EnsureCreated();
            Sql(newUser, "INSERT INTO user_highlights (bookId,lineId,startOffset,endOffset,colorArgb,createdAt) VALUES (20,20002,2,4,9,1);");

            var r = UserAnnotationDbCarryOver.MergeInto(oldLib, newLib)!;
            Console.WriteLine("  " + r);
            var h = r.Tables.First(t => t.Table == "user_highlights");
            Check(h.Merged == 2 && h.AlreadyThere == 1 && h.Unmatched == 1, "highlights: A + notes-book merged, B already there, Dup unmatched");
            Check(Scalar(newUser, "SELECT count(*) FROM user_highlights WHERE bookId=21 AND lineId=21003") == 1, "A line 3 remapped to new ids");
            Check(Scalar(newUser, $"SELECT count(*) FROM user_highlights WHERE bookId={SeforimDbNoteIds.EncodeBook(21)} AND lineId={SeforimDbNoteIds.EncodeLine(21003, 4)}") == 1, "notes-book ids re-encoded");
            Check(Scalar(newUser, "SELECT colorArgb FROM user_highlights WHERE bookId=20") == 9, "destination row untouched");
            Check(Scalar(newUser, "SELECT count(*) FROM user_notes WHERE bookId=21 AND lineId=21001") == 1, "note remapped");
            var b = r.Tables.First(t => t.Table == "user_bookmarks");
            Check(b.Merged == 2 && b.Unmatched == 1, "bookmarks: book + pdf merged, missing book unmatched");
            Check(Scalar(newUser, "SELECT lineId FROM user_bookmarks WHERE owner='21' AND bookmarkId=5") == 21002, "bookmark owner + lineId remapped");
            Check(Scalar(newUser, "SELECT count(*) FROM user_editions WHERE bookId=20 AND hbId='123'") == 1, "edition remapped");

            var again = UserAnnotationDbCarryOver.MergeInto(oldLib, newLib)!;
            Check(again.Tables.All(t => t.Merged == 0), "second run merges nothing");

            // Destination missing entirely.
            string fresh = Library(Path.Combine(dir, "fresh"), (30, "A"));
            var f = UserAnnotationDbCarryOver.MergeInto(oldLib, fresh)!;
            Check(f.Tables.First(t => t.Table == "user_highlights").Merged == 2, "missing destination created and merged");
            Check(UserAnnotationDbCarryOver.MergeInto(Path.Combine(dir, "none", "seforim.db"), newLib) is null, "no source file -> null");

            // An extra library's books keep their ids under any main library.
            Sql(oldUser,
                "INSERT INTO user_highlights (bookId,lineId,startOffset,endOffset,colorArgb,createdAt) VALUES (50000003,1099511627781,0,5,1,1);" +
                "INSERT INTO user_notes (bookId,lineId,startOffset,endOffset,note,quote,createdAt,updatedAt) VALUES (50000003,1099511627781,0,2,'extra','q',1,1);" +
                "INSERT INTO user_bookmarks (owner,bookmarkId,lineId,lineIndex,label) VALUES ('50000003',8,1099511627781,4,'x');");
            var extra = UserAnnotationDbCarryOver.MergeInto(oldLib, newLib)!;
            Check(extra.LibrariesRead && extra.Tables.Where(t => t.Table != "user_editions").All(t => t.Merged == 1), "an extra library's rows are copied");
            Check(Scalar(newUser, "SELECT count(*) FROM user_notes WHERE bookId=50000003 AND lineId=1099511627781") == 1
                && Scalar(newUser, "SELECT lineId FROM user_bookmarks WHERE owner='50000003'") == 1099511627781, "with their ids as they are");

            // Notes kept in Otzaria's own file beside the previous library.
            string otzariaFile = Path.Combine(dir, "databases", OtzariaPersonalNotes.FileName);
            Directory.CreateDirectory(Path.GetDirectoryName(otzariaFile)!);
            Sql(otzariaFile, OtzariaNotesCheck.OtzariaSchema +
                "INSERT INTO personal_notes (id,book_id,line_number,display_title,anchor_text,status,content,content_plain,created_at,updated_at) VALUES " +
                "('pn_1','A',3,'w','w','located','from otzaria','from otzaria','2026-12-10T10:00:00.000000','2026-12-10T10:00:00.000000')," +
                "('pn_2','Gone',1,'w','w','located','no such book','no such book','2026-12-10T10:00:00.000000','2026-12-10T10:00:00.000000');");
            OtzariaPersonalNotes? BesideOld(string library) => library == oldLib ? new OtzariaPersonalNotes(otzariaFile, oldLib) : null;
            var n = UserAnnotationDbCarryOver.MergeInto(oldLib, newLib, BesideOld)!.Tables.First(t => t.Table == "user_notes");
            Check(n.Merged == 1 && n.Unmatched == 1 && Scalar(newUser, "SELECT count(*) FROM user_notes WHERE bookId=21 AND lineId=21002 AND note='from otzaria' AND quote='w'") == 1,
                "a note in Otzaria's file comes along, by title and line; one on a missing book is counted");
            UserAnnotationDbCarryOver.MergeInto(newLib, oldLib, BesideOld);
            Check(Scalar(oldUser, "SELECT count(*) FROM user_notes WHERE note='from otzaria'") == 0, "going back: not copied beside Otzaria's own");

            // Ours deleted, its note moved into Otzaria's file (which keeps no offsets), ours downloaded again: still one note.
            string ownLib = Library(Path.Combine(dir, "own"), (40, "A"));
            string ownUser = UserAnnotationStore.DeriveDatabasePath(ownLib);
            new UserAnnotationStore(ownUser).EnsureCreated();
            const string NoteColumns = "INSERT INTO user_notes (bookId,lineId,startOffset,endOffset,note,quote,createdAt,updatedAt) VALUES ";
            Sql(ownUser, NoteColumns + "(40,40002,5,9,'from otzaria','וְ־w',1,1),(40,40002,12,15,'from otzaria','other',1,1);");
            Sql(otzariaFile, "UPDATE personal_notes SET anchor_text='ו w', display_title='ו w' WHERE id='pn_1';");
            UserAnnotationDbCarryOver.MergeInto(oldLib, ownLib, BesideOld);
            Check(Scalar(ownUser, "SELECT count(*) FROM user_notes WHERE note='from otzaria'") == 2, "a note that went to Otzaria's file and back is not doubled");
            UserAnnotationDbCarryOver.MergeInto(ownLib, oldLib, BesideOld);
            Check(Scalar(oldUser, "SELECT count(*) FROM user_notes WHERE note='from otzaria' AND quote='other'") == 1
                && Scalar(oldUser, "SELECT count(*) FROM user_notes WHERE note='from otzaria'") == 1, "the same text on other words of the line is another note");

            // Nothing of ours beside Otzaria's library yet: its notes come all the same.
            string bare = Library(Path.Combine(dir, "bare"), (10, "A"));
            string target = Library(Path.Combine(dir, "target"), (50, "A"));
            UserAnnotationDbCarryOver.MergeInto(bare, target, library => library == bare ? new OtzariaPersonalNotes(otzariaFile, bare) : null);
            Check(Scalar(UserAnnotationStore.DeriveDatabasePath(target), "SELECT count(*) FROM user_notes WHERE bookId=50") == 1, "Otzaria's notes come without a file of ours there");

            // Otzaria's file cannot be read: told, and our own rows are copied.
            string damaged = Path.Combine(dir, "damaged.db");
            File.WriteAllText(damaged, "not a database");
            string rest = Library(Path.Combine(dir, "rest"), (60, "A"));
            bool told = false;
            try { UserAnnotationDbCarryOver.MergeInto(oldLib, rest, library => library == oldLib ? new OtzariaPersonalNotes(damaged, oldLib) : null); }
            catch (IOException) { told = true; }
            Check(told && Scalar(UserAnnotationStore.DeriveDatabasePath(rest), "SELECT count(*) FROM user_highlights WHERE bookId=60") == 1, "Otzaria's notes unreadable: told, the rest is copied");

            Check(UserAnnotationDbCarryOver.MergeInto(oldLib, Path.Combine(dir, "gone", "seforim.db")) is { LibrariesRead: false }, "a library that is not there is told");
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(dir, true); } catch { /* temp */ }
        }
        Console.WriteLine(_failures == 0 ? "userdb carry-over selftest: PASS" : $"userdb carry-over selftest: {_failures} FAILURES");
        return _failures;
    }

    /// <summary>A seforim.db with the given books, each with lines 0..4 (old style ids book*100+i
    /// for ids under 20, book*1000+i otherwise, so the two libraries never share line ids).</summary>
    private static string Library(string folder, params (long Id, string Title)[] books)
    {
        Directory.CreateDirectory(folder);
        string path = Path.Combine(folder, "seforim.db");
        var sql = new System.Text.StringBuilder("CREATE TABLE book (id INTEGER PRIMARY KEY, title TEXT);CREATE TABLE line (id INTEGER PRIMARY KEY, bookId INTEGER, lineIndex INTEGER);");
        foreach (var (id, title) in books)
        {
            sql.Append($"INSERT INTO book VALUES ({id},'{title}');");
            for (int i = 0; i < 5; i++) sql.Append($"INSERT INTO line VALUES ({(id < 20 ? id * 100 : id * 1000) + i},{id},{i});");
        }
        Sql(path, sql.ToString());
        return path;
    }

    private static void Sql(string path, string sql)
    {
        using var c = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Pooling = false }.ConnectionString);
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }

    private static long Scalar(string path, string sql)
    {
        using var c = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Pooling = false }.ConnectionString);
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        return Convert.ToInt64(cmd.ExecuteScalar() ?? -1L);
    }
}
