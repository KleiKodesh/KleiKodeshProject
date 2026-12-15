using System;
using System.Collections.Generic;
using System.Linq;
using KitveiHakodesh.Core.Common;
using Microsoft.Data.Sqlite;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>One link of an extra library to a main-library line, as the back-link index stores it.</summary>
    internal readonly record struct LibraryBackLinkRow(int TargetBookId, int TargetLineIndex, int SourceBookId, int SourceLineIndex, string Type);

    /// <summary>
    /// SQL strings and calls of the BACK-LINK INDEX of an extra library: its own small SQLite file
    /// beside the app (SeforimDbLibraryBackLinks.cs says where and when it is built). One file per
    /// database, so its SQL lives here, not in the seforim.db strings/calls files (Core/CLAUDE.md 5).
    ///
    /// back_link: an extra library's links whose target is a MAIN-library book, with the target
    /// title already resolved to its book id; keyed by the target, so a main book's lines read only
    /// their own rows. sourceBookId / sourceLineIndex are the library's LOCAL ids; type is the
    /// panel's canonical type as seen FROM the main book.
    /// </summary>
    internal static class SeforimDbLibraryBackLinkQueries
    {
        private const string CreateSql = @"
            CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE back_link (
              targetBookId INTEGER NOT NULL, targetLineIndex INTEGER NOT NULL,
              sourceBookId INTEGER NOT NULL, type TEXT NOT NULL, sourceLineIndex INTEGER NOT NULL,
              PRIMARY KEY (targetBookId, targetLineIndex, sourceBookId, type, sourceLineIndex)) WITHOUT ROWID;";

        private const string InsertSql =
            "INSERT OR IGNORE INTO back_link (targetBookId, targetLineIndex, sourceBookId, type, sourceLineIndex) VALUES (@tb, @tl, @sb, @ty, @sl)";

        private const string InsertMetaSql = "INSERT OR REPLACE INTO meta (key, value) VALUES (@k, @v)";
        private const string ReadMetaSql = "SELECT value FROM meta WHERE key = @k";

        /// <summary>Distinct types of one target book: a key-range read of that book's rows only.</summary>
        private const string TypesOfTargetSql = "SELECT DISTINCT type FROM back_link WHERE targetBookId = @bookId";

        /// <summary>The target lines of a read: bound line indexes (@p{i}) of @bookId, or its range [@from, @to).</summary>
        private static string TargetLines(int indexCount) => indexCount > 0
            ? $"targetBookId = @bookId AND targetLineIndex IN ({string.Join(", ", Enumerable.Range(0, indexCount).Select(i => "@p" + i))})"
            : "targetBookId = @bookId AND targetLineIndex >= @from AND targetLineIndex < @to";

        private static string GroupCountsSql(int indexCount) => $@"
            SELECT sourceBookId, type, COUNT(DISTINCT sourceLineIndex) FROM back_link
            WHERE {TargetLines(indexCount)} GROUP BY 1, 2";

        private static string GroupWindowSql(int indexCount) => $@"
            SELECT DISTINCT sourceLineIndex FROM back_link
            WHERE {TargetLines(indexCount)} AND sourceBookId = @sb AND type = @ty
            ORDER BY 1 LIMIT @limit OFFSET @offset";

        private static string GroupRunsSql(int indexCount) => $@"
            WITH g AS (SELECT DISTINCT sourceLineIndex AS li FROM back_link
                       WHERE {TargetLines(indexCount)} AND sourceBookId = @sb AND type = @ty),
            r AS (SELECT li, ROW_NUMBER() OVER (ORDER BY li) - 1 AS pos FROM g)
            SELECT MIN(li), MAX(li), MIN(pos) FROM r GROUP BY li - pos ORDER BY 3";

        /// <summary>Writes a new index file at <paramref name="path"/> (which must not exist) in one transaction.</summary>
        internal static void Write(string path, IEnumerable<LibraryBackLinkRow> rows, string stamp)
        {
            using var conn = SqliteConnectionFactory.OpenSegmentWrite(path);
            using (var create = conn.CreateCommand()) { create.CommandText = CreateSql; create.ExecuteNonQuery(); }
            using var tx = conn.BeginTransaction();
            using (var insert = conn.CreateCommand())
            {
                insert.Transaction = tx;
                insert.CommandText = InsertSql;
                var tb = insert.Parameters.Add("@tb", SqliteType.Integer);
                var tl = insert.Parameters.Add("@tl", SqliteType.Integer);
                var sb = insert.Parameters.Add("@sb", SqliteType.Integer);
                var ty = insert.Parameters.Add("@ty", SqliteType.Text);
                var sl = insert.Parameters.Add("@sl", SqliteType.Integer);
                insert.Prepare();
                foreach (var row in rows)
                {
                    tb.Value = row.TargetBookId; tl.Value = row.TargetLineIndex;
                    sb.Value = row.SourceBookId; ty.Value = row.Type; sl.Value = row.SourceLineIndex;
                    insert.ExecuteNonQuery();
                }
            }
            using (var meta = conn.CreateCommand())
            {
                meta.Transaction = tx;
                meta.CommandText = InsertMetaSql;
                meta.Parameters.AddWithValue("@k", "stamp");
                meta.Parameters.AddWithValue("@v", stamp);
                meta.ExecuteNonQuery();
            }
            tx.Commit();
        }

        /// <summary>The stamp the file was built for; null when it has none or cannot be read.</summary>
        internal static string? ReadStamp(string path)
        {
            try
            {
                using var conn = SqliteConnectionFactory.OpenCorpusProbe(path);
                using var cmd = conn.CreateCommand();
                cmd.CommandText = ReadMetaSql;
                cmd.Parameters.AddWithValue("@k", "stamp");
                return cmd.ExecuteScalar() as string;
            }
            catch (SqliteException) { return null; }
        }

        private static void BindTarget(SqliteCommand cmd, int bookId, IReadOnlyList<int>? lineIndexes, int from, int to)
        {
            cmd.Parameters.AddWithValue("@bookId", bookId);
            if (lineIndexes is { Count: > 0 })
                for (int i = 0; i < lineIndexes.Count; i++) cmd.Parameters.AddWithValue("@p" + i, lineIndexes[i]);
            else
            {
                cmd.Parameters.AddWithValue("@from", from);
                cmd.Parameters.AddWithValue("@to", to);
            }
        }

        /// <summary>The types of the library's links to a main book (its "has links" flags).</summary>
        internal static List<string> ReadTypesOfTarget(string path, int bookId)
        {
            var list = new List<string>();
            using var conn = SqliteConnectionFactory.OpenCorpusProbe(path);
            using var cmd = conn.CreateCommand();
            cmd.CommandText = TypesOfTargetSql;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add(r.GetString(0));
            return list;
        }

        /// <summary>(library book, type) -> distinct library lines linking to the target lines; aggregated in SQLite.</summary>
        internal static List<(int SourceBookId, string Type, int Count)> ReadGroupCounts(string path, int bookId, IReadOnlyList<int>? lineIndexes, int from, int to)
        {
            var list = new List<(int, string, int)>();
            using var conn = SqliteConnectionFactory.OpenCorpusProbe(path);
            using var cmd = conn.CreateCommand();
            cmd.CommandText = GroupCountsSql(lineIndexes?.Count ?? 0);
            BindTarget(cmd, bookId, lineIndexes, from, to);
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add((r.GetInt32(0), r.GetString(1), r.GetInt32(2)));
            return list;
        }

        /// <summary>Positions [offset, offset + limit) of one group: its library line indexes, in order.</summary>
        internal static List<int> ReadGroupWindow(string path, int bookId, IReadOnlyList<int>? lineIndexes, int from, int to,
            int sourceBookId, string type, int offset, int limit)
        {
            var list = new List<int>();
            if (limit <= 0) return list;
            using var conn = SqliteConnectionFactory.OpenCorpusProbe(path);
            using var cmd = conn.CreateCommand();
            cmd.CommandText = GroupWindowSql(lineIndexes?.Count ?? 0);
            BindTarget(cmd, bookId, lineIndexes, from, to);
            cmd.Parameters.AddWithValue("@sb", sourceBookId);
            cmd.Parameters.AddWithValue("@ty", type);
            cmd.Parameters.AddWithValue("@offset", offset);
            cmd.Parameters.AddWithValue("@limit", limit);
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add(r.GetInt32(0));
            return list;
        }

        /// <summary>One group's runs of consecutive library lines: (first, last, position of the first).</summary>
        internal static List<(int First, int Last, int Position)> ReadGroupRuns(string path, int bookId, IReadOnlyList<int>? lineIndexes, int from, int to,
            int sourceBookId, string type)
        {
            var list = new List<(int, int, int)>();
            using var conn = SqliteConnectionFactory.OpenCorpusProbe(path);
            using var cmd = conn.CreateCommand();
            cmd.CommandText = GroupRunsSql(lineIndexes?.Count ?? 0);
            BindTarget(cmd, bookId, lineIndexes, from, to);
            cmd.Parameters.AddWithValue("@sb", sourceBookId);
            cmd.Parameters.AddWithValue("@ty", type);
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add((r.GetInt32(0), r.GetInt32(1), r.GetInt32(2)));
            return list;
        }
    }
}
