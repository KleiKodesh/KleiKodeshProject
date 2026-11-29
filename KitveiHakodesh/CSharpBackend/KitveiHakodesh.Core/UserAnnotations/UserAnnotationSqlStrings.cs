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

        internal const string InsertNote = @"
            INSERT INTO user_notes (bookId, lineId, startOffset, endOffset, note, quote, createdAt, updatedAt)
            VALUES (@bookId, @lineId, @startOffset, @endOffset, @note, @quote, @createdAt, @updatedAt)";

        internal const string UpdateNoteText = "UPDATE user_notes SET note = @note, updatedAt = @updatedAt WHERE id = @id";

        internal const string DeleteNote = "DELETE FROM user_notes WHERE id = @id";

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
    }
}
