using System.Linq;

namespace KitveiHakodesh.Core.UserAnnotations
{
    /// <summary>Every SQL statement of the user annotations database (user_settings.db):
    /// highlights, notes, bookmarks. Calls are in <see cref="UserAnnotationQueries"/>.</summary>
    internal static class UserAnnotationSqlStrings
    {
        /// <summary>Highlights, notes and bookmarks. Highlights and notes anchor to a line and a
        /// character range within it, so a single line can carry several of either.</summary>
        internal const string Schema = @"
            CREATE TABLE IF NOT EXISTS user_highlights (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                bookId      INTEGER NOT NULL,
                lineId      INTEGER NOT NULL,
                startOffset INTEGER NOT NULL,
                endOffset   INTEGER NOT NULL,
                colorArgb   INTEGER NOT NULL,
                createdAt   INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_user_highlights_book_line
                ON user_highlights (bookId, lineId);
            -- By line alone: the commentary panel asks for lines of many books at once.
            CREATE INDEX IF NOT EXISTS idx_user_highlights_line
                ON user_highlights (lineId);

            CREATE TABLE IF NOT EXISTS user_notes (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                bookId      INTEGER NOT NULL,
                lineId      INTEGER NOT NULL,
                startOffset INTEGER NOT NULL,
                endOffset   INTEGER NOT NULL,
                note        TEXT    NOT NULL,
                quote       TEXT    NOT NULL,
                createdAt   INTEGER NOT NULL,
                updatedAt   INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_user_notes_book_line
                ON user_notes (bookId, lineId);
            CREATE INDEX IF NOT EXISTS idx_user_notes_line
                ON user_notes (lineId);
            -- By creation time: the notes and highlights list (newest first, by pages).
            CREATE INDEX IF NOT EXISTS idx_user_notes_created
                ON user_notes (createdAt);
            CREATE INDEX IF NOT EXISTS idx_user_highlights_created
                ON user_highlights (createdAt);

            -- Bookmarks: owner = a library book id as text ('123') or 'pdf:<file path>'.
            -- bookmarkId is the frontend's id (creation time), unique within its owner.
            CREATE TABLE IF NOT EXISTS user_bookmarks (
                id                   INTEGER PRIMARY KEY AUTOINCREMENT,
                owner                TEXT    NOT NULL,
                bookmarkId           INTEGER NOT NULL,
                lineId               INTEGER NOT NULL,
                lineIndex            INTEGER NOT NULL,
                letterOffset         INTEGER,
                selectionLetterCount INTEGER,
                label                TEXT    NOT NULL,
                tocPath              TEXT,
                snippet              TEXT,
                pdfTop               REAL,
                UNIQUE (owner, bookmarkId)
            );
        ";

        internal const string LastInsertId = "SELECT last_insert_rowid()";

        private static string In(string prefix, int count) =>
            string.Join(",", Enumerable.Range(0, count).Select(i => "@" + prefix + i));

        // ── highlights ──

        internal static string HighlightsForBooks(int bookCount) => $@"
            SELECT id, bookId, lineId, startOffset, endOffset, colorArgb, createdAt
            FROM user_highlights
            WHERE bookId IN ({In("b", bookCount)})
            ORDER BY lineId, startOffset";

        internal static string HighlightsForBooksLines(int bookCount, int lineCount) => $@"
            SELECT id, bookId, lineId, startOffset, endOffset, colorArgb, createdAt
            FROM user_highlights
            WHERE bookId IN ({In("b", bookCount)}) AND lineId IN ({In("l", lineCount)})
            ORDER BY lineId, startOffset";

        internal static string HighlightsOfLines(int lineCount) => $@"
            SELECT id, bookId, lineId, startOffset, endOffset, colorArgb, createdAt
            FROM user_highlights
            WHERE lineId IN ({In("l", lineCount)})
            ORDER BY lineId, startOffset";

        internal static string NotesOfLines(int lineCount) => $@"
            SELECT id, bookId, lineId, startOffset, endOffset, note, quote, createdAt, updatedAt
            FROM user_notes
            WHERE lineId IN ({In("l", lineCount)})
            ORDER BY lineId, startOffset";

        internal const string InsertHighlight = @"
            INSERT INTO user_highlights (bookId, lineId, startOffset, endOffset, colorArgb, createdAt)
            VALUES (@bookId, @lineId, @startOffset, @endOffset, @colorArgb, @createdAt)";

        internal const string UpdateHighlight = @"
            UPDATE user_highlights SET startOffset = @startOffset, endOffset = @endOffset, colorArgb = @colorArgb
            WHERE id = @id";

        internal const string DeleteHighlight = "DELETE FROM user_highlights WHERE id = @id";

        // ── notes ──

        internal static string NotesForBooksLines(int bookCount, int lineCount) => $@"
            SELECT id, bookId, lineId, startOffset, endOffset, note, quote, createdAt, updatedAt
            FROM user_notes
            WHERE bookId IN ({In("b", bookCount)}) AND lineId IN ({In("l", lineCount)})
            ORDER BY lineId, startOffset";

        /// <summary>Every note of one book, in reading order (line ids rise with the text).</summary>
        internal const string NotesOfBook = @"
            SELECT id, bookId, lineId, startOffset, endOffset, note, quote, createdAt, updatedAt
            FROM user_notes
            WHERE bookId = @b
            ORDER BY lineId, startOffset";

        internal const string InsertNote = @"
            INSERT INTO user_notes (bookId, lineId, startOffset, endOffset, note, quote, createdAt, updatedAt)
            VALUES (@bookId, @lineId, @startOffset, @endOffset, @note, @quote, @createdAt, @updatedAt)";

        internal const string UpdateNoteText = "UPDATE user_notes SET note = @note, updatedAt = @updatedAt WHERE id = @id";

        internal const string DeleteNote = "DELETE FROM user_notes WHERE id = @id";

        /// <summary>The notes on books of one id range (the main library: 1..SmallIdBand-1).</summary>
        internal const string NotesInBookRange = @"
            SELECT id, bookId, lineId, startOffset, endOffset, note, quote, createdAt, updatedAt
            FROM user_notes
            WHERE bookId BETWEEN @lo AND @hi
            ORDER BY bookId, lineId, startOffset";

        // ── the notes and highlights list (all books, newest first, one page at a time) ──

        /// <summary>@from..@to = creation time (ms); @like = '%text%' or NULL for no search.</summary>
        private const string NotesListWhere =
            "WHERE createdAt BETWEEN @from AND @to " +
            "AND (@like IS NULL OR note LIKE @like ESCAPE '\\' OR quote LIKE @like ESCAPE '\\')";

        internal const string NotesListPage =
            "SELECT id, bookId, lineId, startOffset, endOffset, note, quote, createdAt, updatedAt FROM user_notes " +
            NotesListWhere + " ORDER BY createdAt DESC, id DESC LIMIT @limit OFFSET @offset";

        internal const string NotesListCount = "SELECT count(*) FROM user_notes " + NotesListWhere;

        /// <summary>@color = one color (ARGB) or NULL for every color.</summary>
        private const string HighlightsListWhere =
            "WHERE createdAt BETWEEN @from AND @to AND (@color IS NULL OR colorArgb = @color)";

        internal const string HighlightsListPage =
            "SELECT id, bookId, lineId, startOffset, endOffset, colorArgb, createdAt FROM user_highlights " +
            HighlightsListWhere + " ORDER BY createdAt DESC, id DESC LIMIT @limit OFFSET @offset";

        internal const string HighlightsListCount = "SELECT count(*) FROM user_highlights " + HighlightsListWhere;

        /// <summary>The colors in use, for the list's color filter.</summary>
        internal const string HighlightColors = "SELECT DISTINCT colorArgb FROM user_highlights ORDER BY colorArgb";

        // ── bookmarks ──

        internal const string BookmarksOfOwner = @"
            SELECT bookmarkId, lineId, lineIndex, letterOffset, selectionLetterCount, label, tocPath, snippet, pdfTop
            FROM user_bookmarks
            WHERE owner = @owner";

        internal const string UpsertBookmark = @"
            INSERT OR REPLACE INTO user_bookmarks
              (owner, bookmarkId, lineId, lineIndex, letterOffset, selectionLetterCount, label, tocPath, snippet, pdfTop)
            VALUES (@owner, @bookmarkId, @lineId, @lineIndex, @letterOffset, @selectionLetterCount, @label, @tocPath, @snippet, @pdfTop)";

        internal const string DeleteBookmark = "DELETE FROM user_bookmarks WHERE owner = @owner AND bookmarkId = @bookmarkId";

        // ── editions (UserEditionStore) ──

        internal const string EditionsSchema = @"
            CREATE TABLE IF NOT EXISTS user_editions (
                id       INTEGER PRIMARY KEY AUTOINCREMENT,
                bookId   INTEGER NOT NULL,
                kind     TEXT    NOT NULL,
                filePath TEXT    NULL,
                hbId     TEXT    NULL,
                title    TEXT    NOT NULL,
                addedAt  INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_user_editions_book ON user_editions (bookId);
        ";

        private const string EditionColumns = "id, bookId, kind, filePath, hbId, title, addedAt";

        internal const string EditionsOfBook =
            "SELECT " + EditionColumns + " FROM user_editions WHERE bookId = @b ORDER BY addedAt DESC, id DESC";

        internal const string EditionByFile =
            "SELECT " + EditionColumns + " FROM user_editions WHERE bookId = @b AND kind = @k AND filePath = @v COLLATE NOCASE LIMIT 1";

        internal const string EditionByHebrewBooksId =
            "SELECT " + EditionColumns + " FROM user_editions WHERE bookId = @b AND kind = @k AND hbId = @v LIMIT 1";

        /// <summary>The books an edition was attached to: by its file path (@f) or HebrewBooks id (@h), either may be NULL.</summary>
        internal const string BooksOfEdition =
            "SELECT bookId FROM user_editions WHERE (kind = 'file' AND filePath = @f COLLATE NOCASE) OR (kind = 'hb' AND hbId = @h) " +
            "GROUP BY bookId ORDER BY MAX(addedAt) DESC";

        internal const string InsertEdition =
            "INSERT INTO user_editions (bookId, kind, filePath, hbId, title, addedAt) VALUES (@b, @k, @f, @h, @t, @a); SELECT last_insert_rowid();";

        internal const string DeleteEdition = "DELETE FROM user_editions WHERE id = @id";

        // ── a removed library: the user's own data on its books (ids of one slot are one numeric range) ──

        internal const string CountInBookRange = @"
            SELECT (SELECT COUNT(*) FROM user_highlights WHERE bookId BETWEEN @lo AND @hi),
                   (SELECT COUNT(*) FROM user_notes      WHERE bookId BETWEEN @lo AND @hi),
                   (SELECT COUNT(*) FROM user_bookmarks  WHERE owner GLOB '[0-9]*' AND CAST(owner AS INTEGER) BETWEEN @lo AND @hi),
                   (SELECT COUNT(*) FROM user_editions   WHERE bookId BETWEEN @lo AND @hi)";

        internal static readonly string[] DeleteInBookRange =
        {
            "DELETE FROM user_highlights WHERE bookId BETWEEN @lo AND @hi",
            "DELETE FROM user_notes WHERE bookId BETWEEN @lo AND @hi",
            "DELETE FROM user_bookmarks WHERE owner GLOB '[0-9]*' AND CAST(owner AS INTEGER) BETWEEN @lo AND @hi",
            "DELETE FROM user_editions WHERE bookId BETWEEN @lo AND @hi",
        };

        internal static readonly string[] DeleteAllUserData =
        {
            "DELETE FROM user_highlights",
            "DELETE FROM user_notes",
            "DELETE FROM user_bookmarks",
            "DELETE FROM user_editions",
        };

        // ── an updated library: its lines got new ids, the user's rows follow them (UserAnnotationLineMigration) ──

        internal const string LineIdsInBookRange = @"
            SELECT lineId FROM user_highlights WHERE bookId BETWEEN @lo AND @hi
            UNION SELECT lineId FROM user_notes WHERE bookId BETWEEN @lo AND @hi
            UNION SELECT lineId FROM user_bookmarks WHERE owner GLOB '[0-9]*' AND CAST(owner AS INTEGER) BETWEEN @lo AND @hi";

        internal const string CreateLineMap = "CREATE TEMP TABLE library_line_map (oldId INTEGER PRIMARY KEY, newId INTEGER NOT NULL)";
        internal const string InsertLineMap = "INSERT OR REPLACE INTO library_line_map (oldId, newId) VALUES (@o, @n)";
        internal const string DropLineMap = "DROP TABLE IF EXISTS temp.library_line_map";

        // One statement per table reads every row's OLD line id before any is changed, so a new id that equals
        // another row's old id is never mapped twice.
        internal static readonly string[] RemapLines =
        {
            "UPDATE user_highlights SET lineId = (SELECT newId FROM library_line_map WHERE oldId = user_highlights.lineId) WHERE bookId BETWEEN @lo AND @hi AND lineId IN (SELECT oldId FROM library_line_map)",
            "UPDATE user_notes SET lineId = (SELECT newId FROM library_line_map WHERE oldId = user_notes.lineId) WHERE bookId BETWEEN @lo AND @hi AND lineId IN (SELECT oldId FROM library_line_map)",
            "UPDATE user_bookmarks SET lineId = (SELECT newId FROM library_line_map WHERE oldId = user_bookmarks.lineId) WHERE owner GLOB '[0-9]*' AND CAST(owner AS INTEGER) BETWEEN @lo AND @hi AND lineId IN (SELECT oldId FROM library_line_map)",
        };

        // ── carry-over: merging a previous library's file (attached as src) into this one ──

        internal const string AttachSource = "ATTACH DATABASE @path AS src";
        internal const string DetachSource = "DETACH DATABASE src";
        internal const string SourceTables = "SELECT name FROM src.sqlite_master WHERE type = 'table'";

        internal const string SourceHighlights =
            "SELECT bookId, lineId, startOffset, endOffset, colorArgb, createdAt FROM src.user_highlights ORDER BY id";
        internal const string HighlightExistsAt =
            "SELECT 1 FROM main.user_highlights WHERE bookId=@b AND lineId=@l AND startOffset=@s AND endOffset=@e";
        internal const string CarryHighlight =
            "INSERT INTO main.user_highlights (bookId, lineId, startOffset, endOffset, colorArgb, createdAt) VALUES (@b,@l,@s,@e,@c,@t)";

        internal const string SourceNotes =
            "SELECT bookId, lineId, startOffset, endOffset, note, quote, createdAt, updatedAt FROM src.user_notes ORDER BY id";
        internal const string NoteExistsAt =
            "SELECT 1 FROM main.user_notes WHERE bookId=@b AND lineId=@l AND startOffset=@s AND endOffset=@e AND note=@n";
        internal const string CarryNote =
            "INSERT INTO main.user_notes (bookId, lineId, startOffset, endOffset, note, quote, createdAt, updatedAt) VALUES (@b,@l,@s,@e,@n,@q,@c,@u)";

        internal const string SourceBookmarks =
            "SELECT owner, bookmarkId, lineId, lineIndex, letterOffset, selectionLetterCount, label, tocPath, snippet, pdfTop FROM src.user_bookmarks ORDER BY id";
        internal const string BookmarkExistsAt =
            "SELECT 1 FROM main.user_bookmarks WHERE owner=@o AND bookmarkId=@k";
        internal const string CarryBookmark =
            "INSERT INTO main.user_bookmarks (owner, bookmarkId, lineId, lineIndex, letterOffset, selectionLetterCount, label, tocPath, snippet, pdfTop) " +
            "VALUES (@o,@k,@l,@i,@lo,@sc,@la,@tp,@sn,@pt)";

        internal const string SourceEditions =
            "SELECT bookId, kind, filePath, hbId, title, addedAt FROM src.user_editions ORDER BY id";
        internal const string EditionExistsAt =
            "SELECT 1 FROM main.user_editions WHERE bookId=@b AND kind=@k AND filePath IS @f AND hbId IS @h";
        internal const string CarryEdition =
            "INSERT INTO main.user_editions (bookId, kind, filePath, hbId, title, addedAt) VALUES (@b,@k,@f,@h,@t,@a)";
    }
}
