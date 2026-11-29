using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Data.Sqlite;
using KitveiHakodesh.Core.Common;
using S = KitveiHakodesh.Core.UserAnnotations.UserAnnotationSqlStrings;

namespace KitveiHakodesh.Core.UserAnnotations
{
    /// <summary>
    /// The SQL calls of the user annotations database: connect, bind, run, read rows into plain
    /// data. No decisions here (see <see cref="UserAnnotationStore"/>); the statements are in
    /// <see cref="UserAnnotationSqlStrings"/>.
    ///
    /// Cross-process safety: the database is WAL, so another process (Zayit, a second instance of
    /// this app) can read and write at the same time. No connection is held between calls;
    /// SqliteConnectionFactory.OpenUserData sets the busy timeout that makes a competing writer
    /// wait rather than fail instantly.
    /// </summary>
    internal sealed class UserAnnotationQueries
    {
        /// <summary>SQLite's bound-variable limit is 999; one IN list stays well under it.</summary>
        private const int IdsPerStatement = 400;

        private readonly string _databasePath;

        public UserAnnotationQueries(string databasePath) => _databasePath = databasePath;

        public void CreateSchema()
        {
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = S.Schema;
            command.ExecuteNonQuery();
        }

        // ── highlights ──

        public List<UserHighlight> ReadHighlights(IReadOnlyList<long> bookIds)
        {
            var list = new List<UserHighlight>();
            if (bookIds.Count == 0) return list;
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            foreach (var part in bookIds.Distinct().Chunk(IdsPerStatement))
            {
                using var command = connection.CreateCommand();
                command.CommandText = S.HighlightsForBooks(part.Length);
                Bind(command, "b", part);
                using var r = command.ExecuteReader();
                while (r.Read())
                    list.Add(new UserHighlight
                    {
                        Id = r.GetInt64(0), BookId = r.GetInt64(1), LineId = r.GetInt64(2),
                        StartOffset = r.GetInt64(3), EndOffset = r.GetInt64(4), ColorArgb = r.GetInt64(5), CreatedAt = r.GetInt64(6),
                    });
            }
            return list;
        }

        /// <summary>The highlights on the given lines of the given books (line ids are global).</summary>
        public List<UserHighlight> ReadHighlightsForLines(IReadOnlyList<long> bookIds, IReadOnlyList<long> lineIds)
        {
            var list = new List<UserHighlight>();
            if (bookIds.Count == 0 || lineIds.Count == 0) return list;
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            ReadHighlightsForLines(connection, bookIds, lineIds, list);
            return list;
        }

        private static void ReadHighlightsForLines(SqliteConnection connection, IReadOnlyList<long> bookIds, IReadOnlyList<long> lineIds, List<UserHighlight> list)
        {
            var books = bookIds.Distinct().ToArray();
            if (books.Length > IdsPerStatement) throw new ArgumentException("Too many books in one highlights read: " + books.Length);
            foreach (var part in lineIds.Distinct().Chunk(IdsPerStatement))
            {
                using var command = connection.CreateCommand();
                command.CommandText = S.HighlightsForBooksLines(books.Length, part.Length);
                Bind(command, "b", books);
                Bind(command, "l", part);
                using var r = command.ExecuteReader();
                while (r.Read())
                    list.Add(new UserHighlight
                    {
                        Id = r.GetInt64(0), BookId = r.GetInt64(1), LineId = r.GetInt64(2),
                        StartOffset = r.GetInt64(3), EndOffset = r.GetInt64(4), ColorArgb = r.GetInt64(5), CreatedAt = r.GetInt64(6),
                    });
            }
        }

        /// <summary>All edits in ONE transaction (all or none). Per edit, the new row id of an
        /// insert, 0 otherwise.</summary>
        public List<long> WriteHighlightEdits(IReadOnlyList<UserHighlightEdit> edits)
        {
            var ids = new List<long>(edits.Count);
            if (edits.Count == 0) return ids;
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var transaction = connection.BeginTransaction();
            foreach (var e in edits)
            {
                using var command = connection.CreateCommand();
                command.Transaction = transaction;
                switch (e.Kind)
                {
                    case "insert":
                        command.CommandText = S.InsertHighlight;
                        command.Parameters.AddWithValue("@bookId", e.BookId);
                        command.Parameters.AddWithValue("@lineId", e.LineId);
                        command.Parameters.AddWithValue("@startOffset", e.StartOffset);
                        command.Parameters.AddWithValue("@endOffset", e.EndOffset);
                        command.Parameters.AddWithValue("@colorArgb", e.ColorArgb);
                        command.Parameters.AddWithValue("@createdAt", e.CreatedAt);
                        command.ExecuteNonQuery();
                        ids.Add(LastInsertId(connection, transaction));
                        continue;
                    case "update":
                        command.CommandText = S.UpdateHighlight;
                        command.Parameters.AddWithValue("@startOffset", e.StartOffset);
                        command.Parameters.AddWithValue("@endOffset", e.EndOffset);
                        command.Parameters.AddWithValue("@colorArgb", e.ColorArgb);
                        command.Parameters.AddWithValue("@id", e.Id);
                        break;
                    case "delete":
                        command.CommandText = S.DeleteHighlight;
                        command.Parameters.AddWithValue("@id", e.Id);
                        break;
                    default:
                        throw new ArgumentException("Unknown highlight edit kind: " + e.Kind);
                }
                command.ExecuteNonQuery();
                ids.Add(0);
            }
            transaction.Commit();
            return ids;
        }

        // ── notes ──

        /// <summary>The notes on the given lines of the given books (line ids are global).</summary>
        public List<UserNote> ReadNotes(IReadOnlyList<long> bookIds, IReadOnlyList<long> lineIds)
        {
            var list = new List<UserNote>();
            if (bookIds.Count == 0 || lineIds.Count == 0) return list;
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            ReadNotes(connection, bookIds, lineIds, list);
            return list;
        }

        /// <summary>The notes and the highlights on the given lines, on ONE connection.</summary>
        public (List<UserNote> Notes, List<UserHighlight> Highlights) ReadNotesAndHighlightsForLines(IReadOnlyList<long> bookIds, IReadOnlyList<long> lineIds)
        {
            var notes = new List<UserNote>();
            var highlights = new List<UserHighlight>();
            if (bookIds.Count == 0 || lineIds.Count == 0) return (notes, highlights);
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            ReadNotes(connection, bookIds, lineIds, notes);
            ReadHighlightsForLines(connection, bookIds, lineIds, highlights);
            return (notes, highlights);
        }

        /// <summary>The notes and highlights on the given lines, whatever their books (line ids
        /// are global), on ONE connection.</summary>
        public (List<UserNote> Notes, List<UserHighlight> Highlights) ReadNotesAndHighlightsOfLines(IReadOnlyList<long> lineIds)
        {
            var notes = new List<UserNote>();
            var highlights = new List<UserHighlight>();
            if (lineIds.Count == 0) return (notes, highlights);
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            foreach (var part in lineIds.Distinct().Chunk(IdsPerStatement))
            {
                using (var command = connection.CreateCommand())
                {
                    command.CommandText = S.NotesOfLines(part.Length);
                    Bind(command, "l", part);
                    using var r = command.ExecuteReader();
                    while (r.Read())
                        notes.Add(new UserNote
                        {
                            Id = r.GetInt64(0), BookId = r.GetInt64(1), LineId = r.GetInt64(2),
                            StartOffset = r.GetInt64(3), EndOffset = r.GetInt64(4),
                            Note = r.GetString(5), Quote = r.GetString(6), CreatedAt = r.GetInt64(7), UpdatedAt = r.GetInt64(8),
                        });
                }
                using (var command = connection.CreateCommand())
                {
                    command.CommandText = S.HighlightsOfLines(part.Length);
                    Bind(command, "l", part);
                    using var r = command.ExecuteReader();
                    while (r.Read())
                        highlights.Add(new UserHighlight
                        {
                            Id = r.GetInt64(0), BookId = r.GetInt64(1), LineId = r.GetInt64(2),
                            StartOffset = r.GetInt64(3), EndOffset = r.GetInt64(4), ColorArgb = r.GetInt64(5), CreatedAt = r.GetInt64(6),
                        });
                }
            }
            return (notes, highlights);
        }

        private static void ReadNotes(SqliteConnection connection, IReadOnlyList<long> bookIds, IReadOnlyList<long> lineIds, List<UserNote> list)
        {
            var books = bookIds.Distinct().ToArray();
            if (books.Length > IdsPerStatement) throw new ArgumentException("Too many books in one notes read: " + books.Length);
            foreach (var part in lineIds.Distinct().Chunk(IdsPerStatement))
            {
                using var command = connection.CreateCommand();
                command.CommandText = S.NotesForBooksLines(books.Length, part.Length);
                Bind(command, "b", books);
                Bind(command, "l", part);
                using var r = command.ExecuteReader();
                while (r.Read())
                    list.Add(new UserNote
                    {
                        Id = r.GetInt64(0), BookId = r.GetInt64(1), LineId = r.GetInt64(2),
                        StartOffset = r.GetInt64(3), EndOffset = r.GetInt64(4),
                        Note = r.GetString(5), Quote = r.GetString(6), CreatedAt = r.GetInt64(7), UpdatedAt = r.GetInt64(8),
                    });
            }
        }

        public long InsertNote(UserNote note)
        {
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = S.InsertNote;
            command.Parameters.AddWithValue("@bookId", note.BookId);
            command.Parameters.AddWithValue("@lineId", note.LineId);
            command.Parameters.AddWithValue("@startOffset", note.StartOffset);
            command.Parameters.AddWithValue("@endOffset", note.EndOffset);
            command.Parameters.AddWithValue("@note", note.Note);
            command.Parameters.AddWithValue("@quote", note.Quote);
            command.Parameters.AddWithValue("@createdAt", note.CreatedAt);
            command.Parameters.AddWithValue("@updatedAt", note.UpdatedAt);
            command.ExecuteNonQuery();
            return LastInsertId(connection, null);
        }

        public void UpdateNoteText(long id, string text, long updatedAt)
        {
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = S.UpdateNoteText;
            command.Parameters.AddWithValue("@note", text);
            command.Parameters.AddWithValue("@updatedAt", updatedAt);
            command.Parameters.AddWithValue("@id", id);
            command.ExecuteNonQuery();
        }

        public void DeleteNote(long id)
        {
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = S.DeleteNote;
            command.Parameters.AddWithValue("@id", id);
            command.ExecuteNonQuery();
        }

        // ── bookmarks ──

        public List<UserBookmark> ReadBookmarks(string owner)
        {
            var list = new List<UserBookmark>();
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = S.BookmarksOfOwner;
            command.Parameters.AddWithValue("@owner", owner);
            using var r = command.ExecuteReader();
            while (r.Read())
                list.Add(new UserBookmark
                {
                    BookmarkId = r.GetInt64(0), LineId = r.GetInt64(1), LineIndex = r.GetInt64(2),
                    LetterOffset = r.IsDBNull(3) ? null : r.GetInt64(3),
                    SelectionLetterCount = r.IsDBNull(4) ? null : r.GetInt64(4),
                    Label = r.GetString(5),
                    TocPath = r.IsDBNull(6) ? null : r.GetString(6),
                    Snippet = r.IsDBNull(7) ? null : r.GetString(7),
                    PdfTop = r.IsDBNull(8) ? null : r.GetDouble(8),
                });
            return list;
        }

        /// <summary>Deletes and upserts of one owner's bookmarks in ONE transaction.</summary>
        public void WriteBookmarkEdits(string owner, IReadOnlyList<long> deleteIds, IReadOnlyList<UserBookmark> upserts)
        {
            if (deleteIds.Count == 0 && upserts.Count == 0) return;
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var transaction = connection.BeginTransaction();
            foreach (long id in deleteIds)
            {
                using var command = connection.CreateCommand();
                command.Transaction = transaction;
                command.CommandText = S.DeleteBookmark;
                command.Parameters.AddWithValue("@owner", owner);
                command.Parameters.AddWithValue("@bookmarkId", id);
                command.ExecuteNonQuery();
            }
            foreach (var b in upserts)
            {
                using var command = connection.CreateCommand();
                command.Transaction = transaction;
                command.CommandText = S.UpsertBookmark;
                command.Parameters.AddWithValue("@owner", owner);
                command.Parameters.AddWithValue("@bookmarkId", b.BookmarkId);
                command.Parameters.AddWithValue("@lineId", b.LineId);
                command.Parameters.AddWithValue("@lineIndex", b.LineIndex);
                command.Parameters.AddWithValue("@letterOffset", (object?)b.LetterOffset ?? DBNull.Value);
                command.Parameters.AddWithValue("@selectionLetterCount", (object?)b.SelectionLetterCount ?? DBNull.Value);
                command.Parameters.AddWithValue("@label", b.Label);
                command.Parameters.AddWithValue("@tocPath", (object?)b.TocPath ?? DBNull.Value);
                command.Parameters.AddWithValue("@snippet", (object?)b.Snippet ?? DBNull.Value);
                command.Parameters.AddWithValue("@pdfTop", (object?)b.PdfTop ?? DBNull.Value);
                command.ExecuteNonQuery();
            }
            transaction.Commit();
        }

        private static void Bind(SqliteCommand command, string prefix, IReadOnlyList<long> ids)
        {
            for (int i = 0; i < ids.Count; i++) command.Parameters.AddWithValue("@" + prefix + i, ids[i]);
        }

        private static long LastInsertId(SqliteConnection connection, SqliteTransaction? transaction)
        {
            using var command = connection.CreateCommand();
            command.Transaction = transaction;
            command.CommandText = S.LastInsertId;
            return command.ExecuteScalar() is long id ? id : 0L;
        }
    }
}
