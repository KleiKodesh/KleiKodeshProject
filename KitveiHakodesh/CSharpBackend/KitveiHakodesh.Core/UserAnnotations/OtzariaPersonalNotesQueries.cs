using System;
using System.Collections.Generic;
using System.Globalization;
using KitveiHakodesh.Core.Common;
using Microsoft.Data.Sqlite;
using S = KitveiHakodesh.Core.UserAnnotations.OtzariaPersonalNotesSqlStrings;

namespace KitveiHakodesh.Core.UserAnnotations
{
    /// <summary>A note row of Otzaria's file, as read.</summary>
    internal sealed class OtzariaPersonalNoteRow
    {
        public long RowId { get; set; }
        public long LineNumber { get; set; }
        public string AnchorText { get; set; } = "";
        public string DisplayTitle { get; set; } = "";
        public string Content { get; set; } = "";
        public string CreatedAt { get; set; } = "";
        public string UpdatedAt { get; set; } = "";
        /// <summary>Only from <see cref="OtzariaPersonalNotesQueries.ReadPlacedNotes"/>.</summary>
        public string BookKey { get; set; } = "";
    }

    /// <summary>A note to write into Otzaria's file.</summary>
    internal sealed class OtzariaPersonalNoteInsert
    {
        public string Id { get; set; } = "";
        public string BookKey { get; set; } = "";
        public long LineNumber { get; set; }
        public string DisplayTitle { get; set; } = "";
        public string? AnchorText { get; set; }
        public string Content { get; set; } = "";
        public string CreatedAt { get; set; } = "";
        public string UpdatedAt { get; set; } = "";
    }

    /// <summary>The SQL calls on Otzaria's personal_notes.db: connect, bind, run, read rows.
    /// One connection per call (no handle held: Otzaria writes the file too).</summary>
    internal sealed class OtzariaPersonalNotesQueries
    {
        private readonly string _path;

        public OtzariaPersonalNotesQueries(string path) => _path = path;

        public List<OtzariaPersonalNoteRow> ReadNotesOfBookLines(string bookKey, long firstLine, long lastLine)
        {
            using var connection = SqliteConnectionFactory.OpenForeignUserData(_path);
            using var cmd = connection.CreateCommand();
            cmd.CommandText = S.NotesOfBookLines;
            cmd.Parameters.AddWithValue("@b", bookKey);
            cmd.Parameters.AddWithValue("@lo", firstLine);
            cmd.Parameters.AddWithValue("@hi", lastLine);
            return ReadRows(cmd);
        }

        /// <summary>The placed notes of every book.</summary>
        public List<OtzariaPersonalNoteRow> ReadPlacedNotes()
        {
            using var connection = SqliteConnectionFactory.OpenForeignUserData(_path);
            using var cmd = connection.CreateCommand();
            cmd.CommandText = S.PlacedNotes;
            return ReadRows(cmd);
        }

        /// <summary>
        /// Adds each of <paramref name="columns"/> the note table lacks. A plain read first: with nothing missing
        /// (almost always) no lock is taken. Otherwise one BEGIN IMMEDIATE transaction that re-reads the columns
        /// inside it (as Otzaria's own migration does), so Otzaria adding them at the same moment cannot make an
        /// ALTER fail. On an error the connection's disposal rolls the transaction back and the error goes up as
        /// it was. Returns the columns added.
        /// </summary>
        public List<string> AddMissingNoteColumns(IReadOnlyList<(string Name, string Type)> columns)
        {
            using var connection = SqliteConnectionFactory.OpenForeignUserData(_path);
            var added = new List<string>();
            if (Missing(ReadColumnNames(connection), columns).Count == 0) return added;
            Run(connection, S.BeginImmediate);
            foreach (var (name, type) in Missing(ReadColumnNames(connection), columns))
            {
                Run(connection, S.AddNoteColumn(name, type));
                added.Add(name);
            }
            Run(connection, S.Commit);
            return added;
        }

        private static HashSet<string> ReadColumnNames(SqliteConnection connection)
        {
            using var read = connection.CreateCommand();
            read.CommandText = S.NoteColumnNames;
            var have = new HashSet<string>(StringComparer.Ordinal);
            using var reader = read.ExecuteReader();
            while (reader.Read()) have.Add(reader.GetString(0));
            return have;
        }

        private static List<(string Name, string Type)> Missing(HashSet<string> have, IReadOnlyList<(string Name, string Type)> columns)
        {
            var missing = new List<(string, string)>();
            foreach (var column in columns) if (!have.Contains(column.Name)) missing.Add(column);
            return missing;
        }

        private static void Run(SqliteConnection connection, string sql)
        {
            using var cmd = connection.CreateCommand();
            cmd.CommandText = sql;
            cmd.ExecuteNonQuery();
        }

        public OtzariaPersonalNoteRow? ReadNote(long rowId)
        {
            using var connection = SqliteConnectionFactory.OpenForeignUserData(_path);
            using var cmd = connection.CreateCommand();
            cmd.CommandText = S.NoteByRowId;
            cmd.Parameters.AddWithValue("@r", rowId);
            var rows = ReadRows(cmd);
            return rows.Count > 0 ? rows[0] : null;
        }

        public long CountNotes()
        {
            using var connection = SqliteConnectionFactory.OpenForeignUserData(_path);
            using var cmd = connection.CreateCommand();
            cmd.CommandText = S.CountNotes;
            return Convert.ToInt64(cmd.ExecuteScalar() ?? 0L, CultureInfo.InvariantCulture);
        }

        /// <summary>Inserts one note; returns its rowid.</summary>
        public long InsertNote(OtzariaPersonalNoteInsert note)
        {
            using var connection = SqliteConnectionFactory.OpenForeignUserData(_path);
            return Insert(connection, null, note);
        }

        /// <summary>Inserts, in ONE transaction, each note that is not there yet (the same book,
        /// line, words and text). Counted per key: two equal notes of ours make two rows, and a
        /// second run after an interrupted one adds none.</summary>
        public void InsertNotesNotThere(IReadOnlyList<OtzariaPersonalNoteInsert> notes)
        {
            using var connection = SqliteConnectionFactory.OpenForeignUserData(_path);
            using var tx = connection.BeginTransaction();
            var seen = new Dictionary<(string, long, string?, string), long>();
            foreach (var note in notes)
            {
                var key = (note.BookKey, note.LineNumber, note.AnchorText, note.Content);
                seen[key] = seen.TryGetValue(key, out long n) ? n + 1 : 1;
                using (var exists = connection.CreateCommand())
                {
                    exists.Transaction = tx;
                    exists.CommandText = S.SameNoteExists;
                    exists.Parameters.AddWithValue("@b", note.BookKey);
                    exists.Parameters.AddWithValue("@l", note.LineNumber);
                    exists.Parameters.AddWithValue("@a", (object?)note.AnchorText ?? DBNull.Value);
                    exists.Parameters.AddWithValue("@c", note.Content);
                    if (Convert.ToInt64(exists.ExecuteScalar() ?? 0L, CultureInfo.InvariantCulture) >= seen[key]) continue;
                }
                Insert(connection, tx, note);
            }
            tx.Commit();
        }

        public void UpdateText(long rowId, string text, string updatedAt)
        {
            using var connection = SqliteConnectionFactory.OpenForeignUserData(_path);
            using var cmd = connection.CreateCommand();
            cmd.CommandText = S.UpdateText;
            cmd.Parameters.AddWithValue("@r", rowId);
            cmd.Parameters.AddWithValue("@t", text);
            cmd.Parameters.AddWithValue("@u", updatedAt);
            cmd.ExecuteNonQuery();
        }

        public void Delete(long rowId)
        {
            using var connection = SqliteConnectionFactory.OpenForeignUserData(_path);
            using var cmd = connection.CreateCommand();
            cmd.CommandText = S.DeleteByRowId;
            cmd.Parameters.AddWithValue("@r", rowId);
            cmd.ExecuteNonQuery();
        }

        private static long Insert(SqliteConnection connection, SqliteTransaction? tx, OtzariaPersonalNoteInsert note)
        {
            using var cmd = connection.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = S.InsertNote;
            cmd.Parameters.AddWithValue("@id", note.Id);
            cmd.Parameters.AddWithValue("@b", note.BookKey);
            cmd.Parameters.AddWithValue("@l", note.LineNumber);
            cmd.Parameters.AddWithValue("@t", note.DisplayTitle);
            cmd.Parameters.AddWithValue("@a", (object?)note.AnchorText ?? DBNull.Value);
            cmd.Parameters.AddWithValue("@c", note.Content);
            cmd.Parameters.AddWithValue("@cr", note.CreatedAt);
            cmd.Parameters.AddWithValue("@up", note.UpdatedAt);
            cmd.ExecuteNonQuery();
            using var last = connection.CreateCommand();
            last.Transaction = tx;
            last.CommandText = S.LastRowId;
            return Convert.ToInt64(last.ExecuteScalar(), CultureInfo.InvariantCulture);
        }

        private static List<OtzariaPersonalNoteRow> ReadRows(SqliteCommand cmd)
        {
            var list = new List<OtzariaPersonalNoteRow>();
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add(new OtzariaPersonalNoteRow
                {
                    RowId = r.GetInt64(0),
                    LineNumber = r.IsDBNull(1) ? 0 : r.GetInt64(1),
                    AnchorText = r.IsDBNull(2) ? "" : r.GetString(2),
                    DisplayTitle = r.IsDBNull(3) ? "" : r.GetString(3),
                    Content = r.IsDBNull(4) ? "" : r.GetString(4),
                    CreatedAt = r.IsDBNull(5) ? "" : r.GetString(5),
                    UpdatedAt = r.IsDBNull(6) ? "" : r.GetString(6),
                    BookKey = r.FieldCount > 7 && !r.IsDBNull(7) ? r.GetString(7) : "",
                });
            return list;
        }
    }
}
