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

        // ── the notes and highlights list ──

        private static void BindListFilter(SqliteCommand command, long from, long to)
        {
            command.Parameters.AddWithValue("@from", from);
            command.Parameters.AddWithValue("@to", to);
        }

        /// <summary>One page of notes of every book, newest first, and how many match.</summary>
        public (List<UserNote> Rows, long Total) ReadNotesListPage(string? search, long from, long to, int offset, int limit)
        {
            var rows = new List<UserNote>();
            object like = string.IsNullOrEmpty(search) ? DBNull.Value
                : "%" + search!.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            long total;
            using (var count = connection.CreateCommand())
            {
                count.CommandText = S.NotesListCount;
                BindListFilter(count, from, to);
                count.Parameters.AddWithValue("@like", like);
                total = Convert.ToInt64(count.ExecuteScalar());
            }
            using var command = connection.CreateCommand();
            command.CommandText = S.NotesListPage;
            BindListFilter(command, from, to);
            command.Parameters.AddWithValue("@like", like);
            command.Parameters.AddWithValue("@limit", limit);
            command.Parameters.AddWithValue("@offset", offset);
            using var r = command.ExecuteReader();
            while (r.Read())
                rows.Add(new UserNote
                {
                    Id = r.GetInt64(0), BookId = r.GetInt64(1), LineId = r.GetInt64(2),
                    StartOffset = r.GetInt64(3), EndOffset = r.GetInt64(4),
                    Note = r.GetString(5), Quote = r.GetString(6), CreatedAt = r.GetInt64(7), UpdatedAt = r.GetInt64(8),
                });
            return (rows, total);
        }

        /// <summary>One page of highlights of every book, newest first, and how many match.</summary>
        public (List<UserHighlight> Rows, long Total) ReadHighlightsListPage(long? color, long from, long to, int offset, int limit)
        {
            var rows = new List<UserHighlight>();
            object colorValue = color is long c ? c : DBNull.Value;
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            long total;
            using (var count = connection.CreateCommand())
            {
                count.CommandText = S.HighlightsListCount;
                BindListFilter(count, from, to);
                count.Parameters.AddWithValue("@color", colorValue);
                total = Convert.ToInt64(count.ExecuteScalar());
            }
            using var command = connection.CreateCommand();
            command.CommandText = S.HighlightsListPage;
            BindListFilter(command, from, to);
            command.Parameters.AddWithValue("@color", colorValue);
            command.Parameters.AddWithValue("@limit", limit);
            command.Parameters.AddWithValue("@offset", offset);
            using var r = command.ExecuteReader();
            while (r.Read())
                rows.Add(new UserHighlight
                {
                    Id = r.GetInt64(0), BookId = r.GetInt64(1), LineId = r.GetInt64(2),
                    StartOffset = r.GetInt64(3), EndOffset = r.GetInt64(4), ColorArgb = r.GetInt64(5), CreatedAt = r.GetInt64(6),
                });
            return (rows, total);
        }

        public List<long> ReadHighlightColors()
        {
            var list = new List<long>();
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = S.HighlightColors;
            using var r = command.ExecuteReader();
            while (r.Read()) list.Add(r.GetInt64(0));
            return list;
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

        /// <summary>Every note of one book (a user's own notes: few), in reading order.</summary>
        public List<UserNote> ReadNotesOfBook(long bookId)
        {
            var list = new List<UserNote>();
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = S.NotesOfBook;
            command.Parameters.AddWithValue("@b", bookId);
            using var r = command.ExecuteReader();
            while (r.Read())
                list.Add(new UserNote
                {
                    Id = r.GetInt64(0), BookId = r.GetInt64(1), LineId = r.GetInt64(2),
                    StartOffset = r.GetInt64(3), EndOffset = r.GetInt64(4),
                    Note = r.GetString(5), Quote = r.GetString(6), CreatedAt = r.GetInt64(7), UpdatedAt = r.GetInt64(8),
                });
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

        public List<UserNote> ReadNotesInBookRange(long lo, long hi)
        {
            var list = new List<UserNote>();
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = S.NotesInBookRange;
            command.Parameters.AddWithValue("@lo", lo);
            command.Parameters.AddWithValue("@hi", hi);
            using var r = command.ExecuteReader();
            while (r.Read())
                list.Add(new UserNote
                {
                    Id = r.GetInt64(0), BookId = r.GetInt64(1), LineId = r.GetInt64(2),
                    StartOffset = r.GetInt64(3), EndOffset = r.GetInt64(4),
                    Note = r.GetString(5), Quote = r.GetString(6), CreatedAt = r.GetInt64(7), UpdatedAt = r.GetInt64(8),
                });
            return list;
        }

        /// <summary>Deletes the given notes in ONE transaction.</summary>
        public void DeleteNotes(IReadOnlyList<long> ids)
        {
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var tx = connection.BeginTransaction();
            foreach (long id in ids)
            {
                using var command = connection.CreateCommand();
                command.Transaction = tx;
                command.CommandText = S.DeleteNote;
                command.Parameters.AddWithValue("@id", id);
                command.ExecuteNonQuery();
            }
            tx.Commit();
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

        // ── editions (UserEditionStore holds the rules) ──

        public void CreateEditionsSchema()
        {
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = S.EditionsSchema;
            command.ExecuteNonQuery();
        }

        public List<UserEditions.UserEdition> ReadEditions(int bookId)
        {
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = S.EditionsOfBook;
            command.Parameters.AddWithValue("@b", bookId);
            var rows = new List<UserEditions.UserEdition>();
            using var reader = command.ExecuteReader();
            while (reader.Read()) rows.Add(ReadEdition(reader));
            return rows;
        }

        /// <summary>The edition of the book with this kind and file path (byFile) or HebrewBooks id; null when none.</summary>
        public UserEditions.UserEdition? FindEdition(int bookId, string kind, bool byFile, string key)
        {
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = byFile ? S.EditionByFile : S.EditionByHebrewBooksId;
            command.Parameters.AddWithValue("@b", bookId);
            command.Parameters.AddWithValue("@k", kind);
            command.Parameters.AddWithValue("@v", key);
            using var reader = command.ExecuteReader();
            return reader.Read() ? ReadEdition(reader) : null;
        }

        /// <summary>The books this file or HebrewBooks id was attached to, latest first.</summary>
        public List<int> ReadBooksOfEdition(string? filePath, string? hbId)
        {
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = S.BooksOfEdition;
            command.Parameters.AddWithValue("@f", (object?)filePath ?? DBNull.Value);
            command.Parameters.AddWithValue("@h", (object?)hbId ?? DBNull.Value);
            var ids = new List<int>();
            using var reader = command.ExecuteReader();
            while (reader.Read()) ids.Add(reader.GetInt32(0));
            return ids;
        }

        /// <summary>Inserts the row; returns its new id.</summary>
        public long InsertEdition(UserEditions.UserEdition row)
        {
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = S.InsertEdition;
            command.Parameters.AddWithValue("@b", row.BookId);
            command.Parameters.AddWithValue("@k", row.Kind);
            command.Parameters.AddWithValue("@f", (object?)row.FilePath ?? DBNull.Value);
            command.Parameters.AddWithValue("@h", (object?)row.HbId ?? DBNull.Value);
            command.Parameters.AddWithValue("@t", row.Title);
            command.Parameters.AddWithValue("@a", row.AddedAt);
            return Convert.ToInt64(command.ExecuteScalar(), System.Globalization.CultureInfo.InvariantCulture);
        }

        /// <summary>Deletes one edition; whether a row was there.</summary>
        public bool DeleteEdition(long id)
        {
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = S.DeleteEdition;
            command.Parameters.AddWithValue("@id", id);
            return command.ExecuteNonQuery() > 0;
        }

        /// <summary>Highlights, notes, bookmarks, editions on books whose id is in [lo, hi].</summary>
        public (long Highlights, long Notes, long Bookmarks, long Editions) CountInBookRange(long lo, long hi)
        {
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = S.CountInBookRange;
            command.Parameters.AddWithValue("@lo", lo);
            command.Parameters.AddWithValue("@hi", hi);
            using var r = command.ExecuteReader();
            r.Read();
            return (r.GetInt64(0), r.GetInt64(1), r.GetInt64(2), r.GetInt64(3));
        }

        /// <summary>Deletes all four kinds on books whose id is in [lo, hi], in one transaction.</summary>
        public void DeleteInBookRange(long lo, long hi)
        {
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var transaction = connection.BeginTransaction();
            foreach (string sql in S.DeleteInBookRange)
            {
                using var command = connection.CreateCommand();
                command.Transaction = transaction;
                command.CommandText = sql;
                command.Parameters.AddWithValue("@lo", lo);
                command.Parameters.AddWithValue("@hi", hi);
                command.ExecuteNonQuery();
            }
            transaction.Commit();
        }

        /// <summary>Deletes every highlight, note, bookmark and edition, in one transaction.</summary>
        public void DeleteAllUserData()
        {
            using var connection = SqliteConnectionFactory.OpenUserData(_databasePath);
            using var transaction = connection.BeginTransaction();
            foreach (string sql in S.DeleteAllUserData)
            {
                using var command = connection.CreateCommand();
                command.Transaction = transaction;
                command.CommandText = sql;
                command.ExecuteNonQuery();
            }
            transaction.Commit();
        }

        private static UserEditions.UserEdition ReadEdition(SqliteDataReader r) => new()
        {
            Id = r.GetInt64(0),
            BookId = r.GetInt32(1),
            Kind = r.GetString(2),
            FilePath = r.IsDBNull(3) ? null : r.GetString(3),
            HbId = r.IsDBNull(4) ? null : r.GetString(4),
            Title = r.IsDBNull(5) ? "" : r.GetString(5),
            AddedAt = r.GetInt64(6),
        };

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

    /// <summary>
    /// The user's rows on the books of one extra library follow its lines to their new ids, in ONE transaction that
    /// stays open until <see cref="Commit"/> (the library file is swapped meanwhile: both or neither). Disposed
    /// without a commit it rolls back. Rows come back as plain numbers; the rules are in the caller.
    /// </summary>
    internal sealed class UserAnnotationLineMigration : IDisposable
    {
        private readonly SqliteConnection _connection;
        private readonly SqliteTransaction _transaction;
        private bool _done;

        public UserAnnotationLineMigration(string databasePath)
        {
            _connection = SqliteConnectionFactory.OpenUserData(databasePath);
            _transaction = _connection.BeginTransaction();
        }

        /// <summary>The distinct line ids the user has highlights, notes and bookmarks on, on books in [lo, hi].</summary>
        public List<long> LineIdsInBookRange(long lo, long hi)
        {
            var ids = new List<long>();
            using var command = _connection.CreateCommand();
            command.Transaction = _transaction;
            command.CommandText = S.LineIdsInBookRange;
            command.Parameters.AddWithValue("@lo", lo);
            command.Parameters.AddWithValue("@hi", hi);
            using var r = command.ExecuteReader();
            while (r.Read()) ids.Add(r.GetInt64(0));
            return ids;
        }

        /// <summary>Changes each old line id to its new one on the rows of books in [lo, hi].</summary>
        public void Remap(long lo, long hi, IReadOnlyDictionary<long, long> oldToNew)
        {
            Exec(S.DropLineMap);
            Exec(S.CreateLineMap);
            foreach (var (oldId, newId) in oldToNew)
            {
                using var insert = _connection.CreateCommand();
                insert.Transaction = _transaction;
                insert.CommandText = S.InsertLineMap;
                insert.Parameters.AddWithValue("@o", oldId);
                insert.Parameters.AddWithValue("@n", newId);
                insert.ExecuteNonQuery();
            }
            foreach (string sql in S.RemapLines)
            {
                using var update = _connection.CreateCommand();
                update.Transaction = _transaction;
                update.CommandText = sql;
                update.Parameters.AddWithValue("@lo", lo);
                update.Parameters.AddWithValue("@hi", hi);
                update.ExecuteNonQuery();
            }
            Exec(S.DropLineMap);
        }

        private void Exec(string sql)
        {
            using var command = _connection.CreateCommand();
            command.Transaction = _transaction;
            command.CommandText = sql;
            command.ExecuteNonQuery();
        }

        public void Commit() { _transaction.Commit(); _done = true; }

        public void Dispose()
        {
            if (!_done) { try { _transaction.Rollback(); } catch (SqliteException) { } }
            _transaction.Dispose();
            _connection.Dispose();
        }
    }

    /// <summary>
    /// SQL calls of a carry-over (see <see cref="UserAnnotationDbCarryOver"/>, which holds the
    /// merge rules): the new library's user database open, the previous one attached as
    /// <c>src</c>, ONE transaction. Rows come back as plain values; nothing is decided here.
    /// Part of the user database's queries (statements in <see cref="UserAnnotationSqlStrings"/>).
    /// </summary>
    internal sealed class UserAnnotationCarryOverSession : IDisposable
    {
        private readonly SqliteConnection _connection;
        private readonly SqliteTransaction _transaction;
        private bool _committed;

        public UserAnnotationCarryOverSession(string destinationPath, string sourcePath)
        {
            _connection = SqliteConnectionFactory.OpenUserData(destinationPath);
            Exec(S.EditionsSchema);
            using (var attach = _connection.CreateCommand())
            {
                attach.CommandText = S.AttachSource;
                attach.Parameters.AddWithValue("@path", sourcePath);
                attach.ExecuteNonQuery();
            }
            SourceTableNames = ReadSourceTableNames();
            _transaction = _connection.BeginTransaction();
        }

        /// <summary>The tables the previous file has.</summary>
        public HashSet<string> SourceTableNames { get; }

        public List<object?[]> SourceHighlights() => ReadAll(S.SourceHighlights);
        public List<object?[]> SourceNotes() => ReadAll(S.SourceNotes);
        public List<object?[]> SourceBookmarks() => ReadAll(S.SourceBookmarks);
        public List<object?[]> SourceEditions() => ReadAll(S.SourceEditions);

        public bool HighlightExists(long book, long line, object? start, object? end) =>
            Exists(S.HighlightExistsAt, ("@b", book), ("@l", line), ("@s", start), ("@e", end));

        public void InsertHighlight(long book, long line, object?[] row) =>
            Run(S.CarryHighlight, ("@b", book), ("@l", line), ("@s", row[2]), ("@e", row[3]), ("@c", row[4]), ("@t", row[5]));

        /// <summary>The new library's notes with this text on this line: start, end, quote.</summary>
        public List<object?[]> NotesAt(long book, long line, object? text) =>
            ReadAll(S.NotesWithTextAt, ("@b", book), ("@l", line), ("@n", text));

        public void InsertNote(long book, long line, object?[] row) =>
            Run(S.CarryNote, ("@b", book), ("@l", line), ("@s", row[2]), ("@e", row[3]), ("@n", row[4]), ("@q", row[5]), ("@c", row[6]), ("@u", row[7]));

        public bool BookmarkExists(string owner, object? bookmarkId) =>
            Exists(S.BookmarkExistsAt, ("@o", owner), ("@k", bookmarkId));

        public void InsertBookmark(string owner, object? lineId, object?[] row) =>
            Run(S.CarryBookmark, ("@o", owner), ("@k", row[1]), ("@l", lineId), ("@i", row[3]), ("@lo", row[4]), ("@sc", row[5]),
                ("@la", row[6]), ("@tp", row[7]), ("@sn", row[8]), ("@pt", row[9]));

        public bool EditionExists(long book, object?[] row) =>
            Exists(S.EditionExistsAt, ("@b", book), ("@k", row[1]), ("@f", row[2]), ("@h", row[3]));

        public void InsertEdition(long book, object?[] row) =>
            Run(S.CarryEdition, ("@b", book), ("@k", row[1]), ("@f", row[2]), ("@h", row[3]), ("@t", row[4]), ("@a", row[5]));

        public void Commit()
        {
            _transaction.Commit();
            _committed = true;
        }

        public void Dispose()
        {
            if (!_committed) _transaction.Rollback();
            _transaction.Dispose();
            Exec(S.DetachSource);
            _connection.Dispose();
        }

        private HashSet<string> ReadSourceTableNames()
        {
            var set = new HashSet<string>(StringComparer.Ordinal);
            using var cmd = _connection.CreateCommand();
            cmd.CommandText = S.SourceTables;
            using var r = cmd.ExecuteReader();
            while (r.Read()) set.Add(r.GetString(0));
            return set;
        }

        private List<object?[]> ReadAll(string sql, params (string Name, object? Value)[] ps)
        {
            using var cmd = Prepare(sql, ps);
            var rows = new List<object?[]>();
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                var row = new object?[r.FieldCount];
                for (int i = 0; i < row.Length; i++) row[i] = r.IsDBNull(i) ? null : r.GetValue(i);
                rows.Add(row);
            }
            return rows;
        }

        private bool Exists(string sql, params (string Name, object? Value)[] ps)
        {
            using var cmd = Prepare(sql, ps);
            return cmd.ExecuteScalar() is not null;
        }

        private void Run(string sql, params (string Name, object? Value)[] ps)
        {
            using var cmd = Prepare(sql, ps);
            cmd.ExecuteNonQuery();
        }

        private SqliteCommand Prepare(string sql, (string Name, object? Value)[] ps)
        {
            var cmd = _connection.CreateCommand();
            cmd.Transaction = _transaction;
            cmd.CommandText = sql;
            foreach (var (name, value) in ps) cmd.Parameters.AddWithValue(name, value ?? DBNull.Value);
            return cmd;
        }

        private void Exec(string sql)
        {
            using var cmd = _connection.CreateCommand();
            cmd.CommandText = sql;
            cmd.ExecuteNonQuery();
        }
    }
}
