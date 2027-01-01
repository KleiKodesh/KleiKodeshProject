using KitveiHakodesh.Core.UserAnnotations;
using Microsoft.Data.Sqlite;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// Notes shared with Otzaria's personal_notes.db (issue #412): a synthetic library + an Otzaria
/// notes file with Otzaria's schema. New notes go there (book = title, line = lineIndex + 1,
/// Otzaria's row shape), its notes read back on our line ids, edit and delete by our id, our
/// older notes move there (a second move adds nothing), extra-library notes stay ours.
/// Run: --otzaria-notes-selftest
/// </summary>
internal static class OtzariaNotesCheck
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
        string dir = Path.Combine(AppContext.BaseDirectory, "otzaria-notes-selftest-" + Guid.NewGuid().ToString("N"));
        try
        {
            string library = Path.Combine(dir, "books", "seforim.db");
            Directory.CreateDirectory(Path.GetDirectoryName(library)!);
            Sql(library, "CREATE TABLE book (id INTEGER PRIMARY KEY, title TEXT);CREATE TABLE line (id INTEGER PRIMARY KEY, bookId INTEGER, lineIndex INTEGER);" +
                "INSERT INTO book VALUES (7,'בראשית');" +
                "INSERT INTO line VALUES (700,7,0),(701,7,1),(702,7,2);");
            string notesPath = Path.Combine(dir, "databases", OtzariaPersonalNotes.FileName);
            Directory.CreateDirectory(Path.GetDirectoryName(notesPath)!);
            Sql(notesPath, OtzariaSchema +
                "INSERT INTO personal_notes (id,book_id,line_number,display_title,anchor_text,status,content,content_plain,created_at,updated_at) " +
                "VALUES ('pn_1','בראשית',3,'ויאמר','ויאמר','located','מאוצריא','מאוצריא','2026-12-10T10:00:00.000000','2026-12-10T10:00:00.000000')," +
                "('pn_2','בראשית',NULL,NULL,NULL,'missing','כל הספר','כל הספר','2026-12-10T10:00:00.000000','2026-12-10T10:00:00.000000');");

            string ours = UserAnnotationStore.DeriveDatabasePath(library);
            var store = new UserAnnotationStore(ours, new OtzariaPersonalNotes(notesPath, library));
            store.EnsureCreated();

            // Older notes of ours: one on the main library (moves), one on an extra library (stays).
            Sql(ours, "INSERT INTO user_notes (bookId,lineId,startOffset,endOffset,note,quote,createdAt,updatedAt) VALUES " +
                "(7,700,0,4,'ישנה','בְּרֵאשִׁית',1,1),(7,700,0,4,'כפולה','בראשית',1,1),(7,700,0,4,'כפולה','בראשית',1,1)," +
                "(7,799,0,1,'שורה שאיננה','x',1,1),(50000001,9,0,1,'אחרת','x',1,1);");

            var fromOtzaria = store.GetNotesAndHighlightsForLines([7], [700, 701, 702]).Notes.Where(n => OtzariaPersonalNotes.IsOtzariaNoteId(n.Id)).ToList();
            Check(fromOtzaria.Count == 1 && fromOtzaria[0].LineId == 702 && fromOtzaria[0].Quote == "ויאמר" && fromOtzaria[0].Note == "מאוצריא",
                "Otzaria's line-3 note read on line id 702; its whole-book note left out");

            var added = store.AddNote(7, 701, 2, 6, "אֱלֹהִים\nשורה הבאה");
            Check(OtzariaPersonalNotes.IsOtzariaNoteId(added.Id), "a new note goes to Otzaria's file");
            Check(Text(notesPath, "SELECT book_id||'|'||line_number||'|'||anchor_text||'|'||status||'|'||content_format||'|'||tags FROM personal_notes WHERE id LIKE 'pn_%' AND content=''")
                == "בראשית|2|אלהים|located|plain|[]", "Otzaria's row: title, lineIndex+1, words without nikud, first line only");
            store.UpdateNoteText(added.Id, "חדש");
            Check(Text(notesPath, $"SELECT content||'|'||content_plain FROM personal_notes WHERE rowid={added.Id - OtzariaPersonalNotes.IdBase}") == "חדש|חדש", "edit by our id");
            Check(store.GetBookNotes(7).Notes.Count == 6, "book notes: our four + Otzaria's two placed");

            var state = store.GetOtzariaNotesState();
            Check(state.Shared && state.NotesToMove == 3, "three older notes to move (a note on a line not in the library is not counted)");
            Check(store.MoveNotesToOtzaria() == 3, "moved three");
            Check(Scalar(notesPath, "SELECT count(*) FROM personal_notes WHERE content='כפולה'") == 2, "two equal notes stay two");
            Check(Scalar(ours, "SELECT count(*) FROM user_notes WHERE bookId=7") == 1, "moved notes gone from ours; the unplaced one stays");
            Check(store.GetOtzariaNotesState().NotesToMove == 0, "nothing left to ask about");
            Check(Scalar(ours, "SELECT count(*) FROM user_notes WHERE bookId=50000001") == 1, "extra-library note stays ours");
            Check(Scalar(notesPath, "SELECT count(*) FROM personal_notes WHERE content='ישנה' AND line_number=1 AND anchor_text='בראשית'") == 1, "moved note in Otzaria's file");

            // Interrupted move: the note is there already - it is only deleted here, not written twice.
            Sql(ours, "INSERT INTO user_notes (bookId,lineId,startOffset,endOffset,note,quote,createdAt,updatedAt) VALUES (7,700,0,4,'ישנה','בְּרֵאשִׁית',1,1);");
            Check(store.MoveNotesToOtzaria() == 1 && Scalar(notesPath, "SELECT count(*) FROM personal_notes WHERE content='ישנה'") == 1, "second move writes no duplicate");

            store.DeleteNote(added.Id);
            Check(Scalar(notesPath, $"SELECT count(*) FROM personal_notes WHERE rowid={added.Id - OtzariaPersonalNotes.IdBase}") == 0, "delete by our id");
            Check(Scalar(notesPath, "SELECT CAST(value AS INTEGER) FROM personal_notes_meta WHERE key='notes_search_revision'") > 0, "Otzaria's search revision moved (its triggers ran)");

            Check(OtzariaPersonalNotes.Locate(library) is null, "a library that is not Otzaria's: not located");
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            try { Directory.Delete(dir, true); } catch { /* test folder */ }
        }
        Console.WriteLine(_failures == 0 ? "otzaria notes selftest: PASS" : $"otzaria notes selftest: {_failures} FAILURES");
        return _failures;
    }

    /// <summary>Otzaria's schema (lib/personal_notes/storage/personal_notes_database.dart).</summary>
    internal const string OtzariaSchema = @"
        PRAGMA journal_mode=WAL;
        CREATE TABLE personal_notes_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO personal_notes_meta VALUES ('notes_search_revision','0');
        CREATE TABLE personal_notes (
          id TEXT PRIMARY KEY, book_id TEXT NOT NULL, line_number INTEGER, end_line_number INTEGER, scope TEXT,
          display_title TEXT, anchor_text TEXT, anchor_prefix TEXT, anchor_suffix TEXT, anchor_start INTEGER, anchor_end INTEGER,
          pdf_page INTEGER, pdf_x REAL, pdf_y REAL, pdf_document_id TEXT, last_known_line INTEGER,
          status TEXT NOT NULL, content TEXT NOT NULL, content_plain TEXT NOT NULL DEFAULT '', content_search TEXT NOT NULL DEFAULT '',
          content_format TEXT NOT NULL DEFAULT 'plain', tags TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE INDEX idx_book_id ON personal_notes(book_id);
        CREATE INDEX idx_book_line ON personal_notes(book_id, line_number);
        CREATE TRIGGER notes_search_revision_insert AFTER INSERT ON personal_notes
          BEGIN UPDATE personal_notes_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'notes_search_revision'; END;
        CREATE TRIGGER notes_search_revision_update AFTER UPDATE ON personal_notes
          BEGIN UPDATE personal_notes_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'notes_search_revision'; END;
        CREATE TRIGGER notes_search_revision_delete AFTER DELETE ON personal_notes
          BEGIN UPDATE personal_notes_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'notes_search_revision'; END;
        UPDATE personal_notes_meta SET value='0';";

    private static void Sql(string path, string sql)
    {
        using var c = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Pooling = false }.ConnectionString);
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }

    private static long Scalar(string path, string sql) => Convert.ToInt64(Query(path, sql) ?? -1L);

    private static string Text(string path, string sql) => Query(path, sql) as string ?? "";

    private static object? Query(string path, string sql)
    {
        using var c = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = path, Pooling = false }.ConnectionString);
        c.Open();
        using var cmd = c.CreateCommand();
        cmd.CommandText = sql;
        return cmd.ExecuteScalar();
    }
}
