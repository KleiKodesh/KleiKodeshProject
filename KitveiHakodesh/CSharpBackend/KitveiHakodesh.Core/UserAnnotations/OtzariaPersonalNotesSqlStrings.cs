namespace KitveiHakodesh.Core.UserAnnotations
{
    /// <summary>Every SQL statement on Otzaria's personal_notes.db (its schema: otzaria
    /// lib/personal_notes/storage/personal_notes_database.dart). Calls are in
    /// <see cref="OtzariaPersonalNotesQueries"/>. Rows are read by rowid: our note id is built
    /// from it (Otzaria's own id is text).</summary>
    internal static class OtzariaPersonalNotesSqlStrings
    {
        /// <summary>content_plain, not content: a rich note (quillDelta) keeps its Delta JSON in content.</summary>
        private const string NoteColumns = "rowid, line_number, anchor_text, display_title, content_plain, created_at, updated_at";

        /// <summary>The placed notes of one book (@b = title) on lines @lo..@hi (1-based).
        /// Whole-book, PDF and 'missing' notes have no line and are left out.</summary>
        internal const string NotesOfBookLines =
            "SELECT " + NoteColumns + " FROM personal_notes " +
            "WHERE book_id = @b AND status = 'located' AND scope IS NULL AND pdf_page IS NULL " +
            "AND line_number BETWEEN @lo AND @hi ORDER BY line_number, rowid";

        /// <summary>The placed notes of every book, each with its book's key.</summary>
        internal const string PlacedNotes =
            "SELECT " + NoteColumns + ", book_id FROM personal_notes " +
            "WHERE status = 'located' AND scope IS NULL AND pdf_page IS NULL AND line_number >= 1 ORDER BY rowid";

        internal const string NoteByRowId = "SELECT " + NoteColumns + " FROM personal_notes WHERE rowid = @r";

        internal const string CountNotes = "SELECT count(*) FROM personal_notes";

        /// <summary>The note table's column names (an older Otzaria's file lacks some; Otzaria adds them on open).</summary>
        internal const string NoteColumnNames = "SELECT name FROM pragma_table_info('personal_notes')";

        /// <summary>The columns the current Otzaria adds to an older file whenever it opens it, as it adds them
        /// (name, type): _migrateSchema in otzaria lib/personal_notes/storage/personal_notes_database.dart.</summary>
        internal static readonly (string Name, string Type)[] ColumnsOtzariaAdds =
        {
            ("anchor_text", "TEXT"), ("anchor_prefix", "TEXT"), ("anchor_suffix", "TEXT"),
            ("anchor_start", "INTEGER"), ("anchor_end", "INTEGER"),
            ("pdf_page", "INTEGER"), ("pdf_x", "REAL"), ("pdf_y", "REAL"), ("pdf_document_id", "TEXT"),
            ("end_line_number", "INTEGER"), ("scope", "TEXT"),
            ("tags", "TEXT NOT NULL DEFAULT '[]'"), ("content_search", "TEXT NOT NULL DEFAULT ''"),
        };

        /// <summary>One missing column added, as Otzaria adds it (names and types from <see cref="ColumnsOtzariaAdds"/> only).</summary>
        internal static string AddNoteColumn(string name, string type) => $"ALTER TABLE personal_notes ADD COLUMN {name} {type}";

        /// <summary>A line or word note as Otzaria writes one (personal_notes_service.dart):
        /// status 'located', plain content, no tags; content_search '' (Otzaria computes it).</summary>
        internal const string InsertNote =
            "INSERT INTO personal_notes (id, book_id, line_number, end_line_number, scope, display_title, " +
            "anchor_text, anchor_prefix, anchor_suffix, anchor_start, anchor_end, last_known_line, status, " +
            "content, content_plain, content_search, content_format, tags, created_at, updated_at) " +
            "VALUES (@id, @b, @l, NULL, NULL, @t, @a, NULL, NULL, NULL, NULL, NULL, 'located', " +
            "@c, @c, '', 'plain', '[]', @cr, @up)";

        internal const string LastRowId = "SELECT last_insert_rowid()";

        /// <summary>The column adds' transaction: write-locked from the start, as Otzaria's migration.</summary>
        internal const string BeginImmediate = "BEGIN IMMEDIATE";
        internal const string Commit = "COMMIT";

        /// <summary>Plain text only: a note Otzaria saved as rich text becomes plain once edited here.</summary>
        internal const string UpdateText =
            "UPDATE personal_notes SET content = @t, content_plain = @t, content_search = '', " +
            "content_format = 'plain', updated_at = @u WHERE rowid = @r";

        internal const string DeleteByRowId = "DELETE FROM personal_notes WHERE rowid = @r";

        /// <summary>The same note already there (a move that was interrupted and run again).</summary>
        internal const string SameNoteExists =
            "SELECT count(*) FROM personal_notes WHERE book_id = @b AND line_number = @l " +
            "AND anchor_text IS @a AND content = @c AND content_format = 'plain'";
    }
}
