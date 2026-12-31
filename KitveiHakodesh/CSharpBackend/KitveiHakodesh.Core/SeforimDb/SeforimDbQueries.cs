using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Microsoft.Data.Sqlite;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Every read of the user's seforim.db — the large Torah-library content database.
    ///
    /// The database is NOT bundled: it is the user's own file, found by
    /// <see cref="SeforimDbPathResolver"/>. When there is none, these methods throw
    /// <see cref="SeforimDbUnavailableException"/> rather than returning empty. An empty
    /// result and a missing library are different answers, and the caller shows different
    /// things for them — the version this replaced logged a warning and returned empty for
    /// both, which is how a missing database came to look like an empty one.
    ///
    /// SQL errors are not caught either. A malformed query or a corrupt file is a fault, and
    /// swallowing it here would leave the caller with an empty list and no way to know.
    ///
    /// SQL strings live in <see cref="SeforimDbSqlStrings"/>; this file binds parameters and
    /// reads rows.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        // ── Book + lines ──────────────────────────────────────────────────────────

        /// <summary>The file of a book with no text in the library, or null (see GetBookSourceFile).</summary>
        private string? ReadBookSourceFile(int bookId)
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetBookSourceFile;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            return cmd.ExecuteScalar() as string;
        }

        /// <summary>One book's own rows: its metadata row, its category chain, and the raw protection
        /// level and banner text (SeforimDbBookInfo.cs turns those into the answer). The level /
        /// banner are read only when the caller says those tables exist (SeforimDbSchema).</summary>
        internal BookInfoData? ReadBookInfo(int id, bool readProtectionLevel, bool readBanner)
        {
            BookInfo? book = null;
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetBookById(SchemaOf(conn));
            cmd.Parameters.AddWithValue("@id", id);
            using var r = cmd.ExecuteReader();
            if (r.Read())
            {
                book = new BookInfo
                {
                    TotalLines = r.IsDBNull(0) ? 0 : r.GetInt32(0),
                    HasTeamim = r.IsDBNull(1) ? 0 : r.GetInt32(1),
                    HasTargumConnection = r.IsDBNull(2) ? 0 : r.GetInt32(2),
                    HasReferenceConnection = r.IsDBNull(3) ? 0 : r.GetInt32(3),
                    HasSourceConnection = r.IsDBNull(4) ? 0 : r.GetInt32(4),
                    HasCommentaryConnection = r.IsDBNull(5) ? 0 : r.GetInt32(5),
                    HasOtherConnection = r.IsDBNull(6) ? 0 : r.GetInt32(6),
                    IsCommentary = r.IsDBNull(7) ? 0 : r.GetInt32(7),
                    Title = r.IsDBNull(8) ? "" : r.GetString(8),
                };
            }
            int? categoryId = book != null && !r.IsDBNull(9) ? r.GetInt32(9) : null;
            r.Close();
            if (book == null) return null;
            if (categoryId != null) book.CategoryPath = CategoryPathOf(conn, categoryId.Value);

            // Library schema 7+: the publisher's copy limit and credit line; older libraries have neither.
            int? level = null;
            string? bannerText = null, bannerBookTitle = null;
            if (readProtectionLevel)
            {
                using var levelCmd = conn.CreateCommand();
                levelCmd.CommandText = SeforimDbSqlStrings.GetBookProtectionLevel;
                levelCmd.Parameters.AddWithValue("@bookId", id);
                if (levelCmd.ExecuteScalar() is long stored) level = (int)stored;
            }
            if (readBanner)
            {
                using var bannerCmd = conn.CreateCommand();
                bannerCmd.CommandText = SeforimDbSqlStrings.GetBookBannerOf;
                bannerCmd.Parameters.AddWithValue("@bookId", id);
                using var bannerReader = bannerCmd.ExecuteReader();
                if (bannerReader.Read() && !bannerReader.IsDBNull(0) && !bannerReader.IsDBNull(1))
                {
                    bannerBookTitle = bannerReader.GetString(0);
                    bannerText = bannerReader.GetString(1);
                }
            }
            return new BookInfoData(book, level, bannerText, bannerBookTitle);
        }

        /// <summary>The (id, line) of the book's TOC entries titled exactly <paramref name="title"/> (FindTocEntriesByExactTitle).</summary>
        internal List<(int Id, int LineIndex)> ReadTocEntriesByExactTitle(int bookId, string title)
        {
            var rows = new List<(int, int)>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.FindTocEntriesByExactTitle;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            cmd.Parameters.AddWithValue("@title", title);
            using var reader = cmd.ExecuteReader();
            while (reader.Read()) rows.Add((reader.GetInt32(0), reader.GetInt32(1)));
            return rows;
        }

        /// <summary>The titles of the book's TOC entries just before and just after entry <paramref name="id"/> (null at either end).</summary>
        internal (string? Previous, string? Next) ReadTocNeighbourTitles(int bookId, int id)
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.Parameters.AddWithValue("@bookId", bookId);
            cmd.Parameters.AddWithValue("@id", id);
            cmd.CommandText = SeforimDbSqlStrings.GetPreviousTocTitle;
            var previous = cmd.ExecuteScalar() as string;
            cmd.CommandText = SeforimDbSqlStrings.GetNextTocTitle;
            var next = cmd.ExecuteScalar() as string;
            return (previous, next);
        }

        /// <summary>The summed character count of each [from, to) range of a book's lines, at most
        /// <paramref name="maxRows"/> rows each (needs <c>line.charCount</c>; GetLineCharSums checks).</summary>
        internal long[] ReadLineCharSums(int bookId, int[] fromIndexes, int[] toIndexes, int maxRows)
        {
            var sums = new long[fromIndexes.Length];
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetLineCharSum;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            cmd.Parameters.AddWithValue("@maxRows", maxRows);
            var from = cmd.Parameters.Add("@fromIndex", SqliteType.Integer);
            var to = cmd.Parameters.Add("@toIndex", SqliteType.Integer);
            for (int i = 0; i < sums.Length; i++)
            {
                from.Value = fromIndexes[i];
                to.Value = toIndexes[i];
                sums[i] = Convert.ToInt64(cmd.ExecuteScalar(), System.Globalization.CultureInfo.InvariantCulture);
            }
            return sums;
        }

        /// <summary>
        /// The ids of the lines in [fromIndex, toIndex), placed by lineIndex (0 where a
        /// lineIndex has no row), with no text. A TOC section's commentary needs its line
        /// ids only; reading the section's text for them cost a whole section per click.
        /// </summary>
        public int[] GetLineIds(int bookId, int fromIndex, int toIndex)
        {
            if (toIndex <= fromIndex) return Array.Empty<int>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetLineIds;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            cmd.Parameters.AddWithValue("@fromIndex", fromIndex);
            cmd.Parameters.AddWithValue("@toIndex", toIndex);
            using var r = cmd.ExecuteReader();
            var ids = new int[toIndex - fromIndex];
            while (r.Read())
            {
                if (r.IsDBNull(0)) continue;
                int slot = r.GetInt32(0) - fromIndex;
                if (slot >= 0 && slot < ids.Length) ids[slot] = r.GetInt32(1);
            }
            return ids;
        }

        /// <param name="versionId">0 for the book's own text; a book_version id to read the
        /// page through that version's overlay instead. See
        /// <see cref="SeforimDbSqlStrings.GetVersionLinesPaged"/> for what an overlay does and
        /// does not replace.</param>
        /// <param name="fromLineIndex">first lineIndex to return (a range start, not a row offset).</param>
        public List<LineRow> GetLinesPaged(int bookId, int limit, int fromLineIndex, int versionId = 0)
        {
            if (bookId >= SeforimDbLibraryId.SmallIdBand) return GetLinesPagedOfAdditionalLibrary(bookId, limit, fromLineIndex, versionId);
            var list = new List<LineRow>();
            using var conn = Open();
            using var codec = CodecFor(conn);
            using var cmd = conn.CreateCommand();
            var schema = SchemaOf(conn);
            bool isVersionRead = versionId > 0;
            cmd.CommandText = isVersionRead
                ? SeforimDbSqlStrings.GetVersionLinesPaged(schema)
                : SeforimDbSqlStrings.GetLinesPaged(schema);
            if (isVersionRead) cmd.Parameters.AddWithValue("@versionId", versionId);
            cmd.Parameters.AddWithValue("@bookId", bookId);
            cmd.Parameters.AddWithValue("@limit", limit);
            cmd.Parameters.AddWithValue("@fromIndex", fromLineIndex);
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                list.Add(new LineRow
                {
                    Id = r.GetInt64(0),
                    LineIndex = r.IsDBNull(1) ? 0 : r.GetInt32(1),
                    Content = isVersionRead
                        ? ReadVersionLineContent(r, codec)
                        : codec.DecodeColumnOrEmpty(r, 2),
                });
            }
            return list;
        }

        /// <summary>
        /// Hands each line of [firstLineIndex, lastLineIndex] (through a version's overlay when
        /// versionId > 0) to <paramref name="onLine"/> as it is read — nothing is collected, so
        /// a scan over a whole book holds one line at a time.
        /// </summary>
        public void ForEachLineInIndexRange(int bookId, int firstLineIndex, int lastLineIndex, int versionId, Action<int, int, string> onLine)
        {
            var (librarySlot, localBook) = SeforimDbLibraryId.ResolveSmall(bookId);
            if (librarySlot > 0)
            {
                // A book of an extra library: read from that library's file (the line ids it hands back are its own).
                ReaderOfLibrary(librarySlot)?.ForEachLineInIndexRange(localBook, firstLineIndex, lastLineIndex, versionId, onLine);
                return;
            }
            using var conn = Open();
            using var codec = CodecFor(conn);
            using var cmd = conn.CreateCommand();
            var schema = SchemaOf(conn);
            bool isVersionRead = versionId > 0;
            cmd.CommandText = isVersionRead
                ? SeforimDbSqlStrings.GetVersionLinesInIndexRange(schema)
                : SeforimDbSqlStrings.GetLinesInIndexRange(schema);
            if (isVersionRead) cmd.Parameters.AddWithValue("@versionId", versionId);
            cmd.Parameters.AddWithValue("@bookId", bookId);
            cmd.Parameters.AddWithValue("@from", firstLineIndex);
            cmd.Parameters.AddWithValue("@to", lastLineIndex);
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                string content = isVersionRead ? ReadVersionLineContent(r, codec) : codec.DecodeColumnOrEmpty(r, 2);
                onLine(unchecked((int)r.GetInt64(0)), r.IsDBNull(1) ? 0 : r.GetInt32(1), content);
            }
        }

        /// <summary>
        /// Like <see cref="ForEachLineInIndexRange"/> for a sparse set of line indexes — read in
        /// batches of at most 900 (SQLite's bound-parameter limit), each in reading order.
        /// </summary>
        /// <summary>Where each of these lines sits in its book: (line id, book id, line index), for the ids that exist.
        /// Ids and books are this file's own. No text is read.</summary>
        internal List<(long LineId, int BookId, int LineIndex)> ReadLineAnchors(IReadOnlyList<long> lineIds)
        {
            const int Batch = 900;
            var anchors = new List<(long, int, int)>(lineIds.Count);
            using var conn = Open();
            for (int at = 0; at < lineIds.Count; at += Batch)
            {
                int n = Math.Min(Batch, lineIds.Count - at);
                var names = new string[n];
                for (int i = 0; i < n; i++) names[i] = "@i" + i;
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetLineAnchorsByIdList(string.Join(",", names));
                for (int i = 0; i < n; i++) cmd.Parameters.AddWithValue(names[i], lineIds[at + i]);
                using var r = cmd.ExecuteReader();
                while (r.Read()) anchors.Add((r.GetInt64(0), r.GetInt32(1), r.GetInt32(2)));
            }
            return anchors;
        }

        /// <summary>The id of the line at each (book id, line index), for the positions that exist in this file.</summary>
        internal Dictionary<(int BookId, int LineIndex), long> ReadLineIdsAtAnchors(IReadOnlyList<(int BookId, int LineIndex)> positions)
        {
            const int BatchPairs = 450;
            var ids = new Dictionary<(int, int), long>(positions.Count);
            using var conn = Open();
            for (int at = 0; at < positions.Count; at += BatchPairs)
            {
                int n = Math.Min(BatchPairs, positions.Count - at);
                var pairs = new string[n];
                for (int i = 0; i < n; i++) pairs[i] = $"(@b{i},@i{i})";
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetLineIdsByBookIndexPairs(string.Join(",", pairs));
                for (int i = 0; i < n; i++)
                {
                    cmd.Parameters.AddWithValue("@b" + i, positions[at + i].BookId);
                    cmd.Parameters.AddWithValue("@i" + i, positions[at + i].LineIndex);
                }
                using var r = cmd.ExecuteReader();
                while (r.Read()) ids[(r.GetInt32(1), r.GetInt32(2))] = r.GetInt64(0);
            }
            return ids;
        }

        /// <summary>
        /// Lines by id, whatever book each is in - (id, bookId, lineIndex, content) - on ONE
        /// connection, batched under SQLite's variable limit. The merged text only. Rows come in
        /// no particular order.
        /// </summary>
        public void ForEachLineByIds(IReadOnlyList<long> lineIds, Action<long, int, int, string> onLine)
        {
            const int Batch = 900;
            if (lineIds.Count == 0) return;
            if (lineIds.Any(id => id >= SeforimDbLibraryId.ToGlobalLarge(1, 0)))
            {
                // Lines of extra libraries (slot in the high bits): each library's lines are read from its file and
                // handed back under their global ids; the main library's lines go the normal way below.
                var mainIds = new List<long>();
                foreach (var group in lineIds.GroupBy(id => SeforimDbLibraryId.ResolveLarge(id).Slot))
                {
                    if (group.Key == 0) { mainIds.AddRange(group); continue; }
                    int slot = group.Key;
                    ReaderOfLibrary(slot)?.ForEachLineByIds(group.Select(id => SeforimDbLibraryId.ResolveLarge(id).LocalId).ToList(),
                        (id, bookId, lineIndex, content) =>
                            onLine(SeforimDbLibraryId.ToGlobalLarge(slot, id), SeforimDbLibraryId.ToGlobalSmall(slot, bookId), lineIndex, content));
                }
                if (mainIds.Count > 0) ForEachLineByIds(mainIds, onLine);
                return;
            }
            using var conn = Open();
            using var codec = CodecFor(conn);
            var schema = SchemaOf(conn);
            for (int at = 0; at < lineIds.Count; at += Batch)
            {
                int n = Math.Min(Batch, lineIds.Count - at);
                var names = new string[n];
                for (int i = 0; i < n; i++) names[i] = "@i" + i;
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetLinesByIdList(schema, string.Join(",", names));
                for (int i = 0; i < n; i++) cmd.Parameters.AddWithValue(names[i], lineIds[at + i]);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    onLine(r.GetInt64(0), r.GetInt32(1), r.IsDBNull(2) ? 0 : r.GetInt32(2), codec.DecodeColumnOrEmpty(r, 3));
            }
        }

        /// <summary>
        /// Lines by (book, lineIndex), across books - (id, bookId, lineIndex, content) - on ONE
        /// connection, batched: a commentary panel's few hundred lines spread over a hundred
        /// books are one query, not one per book. The merged text only; rows in no particular order.
        /// </summary>
        public void ForEachLineByBookIndexes(IReadOnlyList<(int BookId, int LineIndex)> lines, Action<long, int, int, string> onLine)
        {
            const int BatchPairs = 450;   // two variables a pair, under SQLite's 999
            if (lines.Count == 0) return;
            if (lines.Any(l => l.BookId >= SeforimDbLibraryId.SmallIdBand))
            {
                // Books of extra libraries: each library's lines are read from its file (book ids handed back global;
                // the line id is the library's own, which the in-book search does not use).
                var mainLines = new List<(int BookId, int LineIndex)>();
                foreach (var group in lines.GroupBy(l => SeforimDbLibraryId.ResolveSmall(l.BookId).Slot))
                {
                    if (group.Key == 0) { mainLines.AddRange(group); continue; }
                    int slot = group.Key;
                    ReaderOfLibrary(slot)?.ForEachLineByBookIndexes(
                        group.Select(l => (SeforimDbLibraryId.ResolveSmall(l.BookId).LocalId, l.LineIndex)).ToList(),
                        (id, bookId, lineIndex, content) => onLine(id, SeforimDbLibraryId.ToGlobalSmall(slot, bookId), lineIndex, content));
                }
                if (mainLines.Count > 0) ForEachLineByBookIndexes(mainLines, onLine);
                return;
            }
            using var conn = Open();
            using var codec = CodecFor(conn);
            var schema = SchemaOf(conn);
            for (int at = 0; at < lines.Count; at += BatchPairs)
            {
                int n = Math.Min(BatchPairs, lines.Count - at);
                var pairs = new string[n];
                for (int i = 0; i < n; i++) pairs[i] = $"(@b{i},@i{i})";
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetLinesByBookIndexPairs(schema, string.Join(",", pairs));
                for (int i = 0; i < n; i++)
                {
                    cmd.Parameters.AddWithValue("@b" + i, lines[at + i].BookId);
                    cmd.Parameters.AddWithValue("@i" + i, lines[at + i].LineIndex);
                }
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    onLine(r.GetInt64(0), r.GetInt32(1), r.IsDBNull(2) ? 0 : r.GetInt32(2), codec.DecodeColumnOrEmpty(r, 3));
            }
        }

        /// <summary><see cref="ForEachLineByBookIndexes"/> as rows; no particular order.</summary>
        public List<BookLineRow> GetLinesByBookIndexes(IReadOnlyList<(int BookId, int LineIndex)> lines)
        {
            var list = new List<BookLineRow>();
            ForEachLineByBookIndexes(lines, (id, bookId, lineIndex, content) =>
                list.Add(new BookLineRow { Id = (int)id, BookId = bookId, LineIndex = lineIndex, Content = content }));
            return list;
        }

        /// <summary><see cref="ForEachLineByIndexes"/> as rows; no particular order.</summary>
        public List<LineRow> GetLinesByIndexes(int bookId, IReadOnlyList<int> lineIndexes, int versionId)
        {
            var list = new List<LineRow>(lineIndexes.Count);
            if (lineIndexes.Count > 0)
                ForEachLineByIndexes(bookId, lineIndexes, versionId, (id, lineIndex, content) =>
                    list.Add(new LineRow { Id = id, LineIndex = lineIndex, Content = content }));
            return list;
        }

        public void ForEachLineByIndexes(int bookId, IReadOnlyList<int> lineIndexes, int versionId, Action<int, int, string> onLine)
        {
            var (librarySlot, localBook) = SeforimDbLibraryId.ResolveSmall(bookId);
            if (librarySlot > 0)
            {
                ReaderOfLibrary(librarySlot)?.ForEachLineByIndexes(localBook, lineIndexes, versionId, onLine);
                return;
            }
            const int Batch = 900;
            using var conn = Open();
            using var codec = CodecFor(conn);
            var schema = SchemaOf(conn);
            bool isVersionRead = versionId > 0;
            for (int at = 0; at < lineIndexes.Count; at += Batch)
            {
                int n = Math.Min(Batch, lineIndexes.Count - at);
                var names = new string[n];
                for (int i = 0; i < n; i++) names[i] = "@i" + i;
                string list = string.Join(",", names);
                using var cmd = conn.CreateCommand();
                cmd.CommandText = isVersionRead
                    ? SeforimDbSqlStrings.GetVersionLinesByIndexList(schema, list)
                    : SeforimDbSqlStrings.GetLinesByIndexList(schema, list);
                if (isVersionRead) cmd.Parameters.AddWithValue("@versionId", versionId);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                for (int i = 0; i < n; i++) cmd.Parameters.AddWithValue(names[i], lineIndexes[at + i]);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    string content = isVersionRead ? ReadVersionLineContent(r, codec) : codec.DecodeColumnOrEmpty(r, 2);
                    onLine(unchecked((int)r.GetInt64(0)), r.IsDBNull(1) ? 0 : r.GetInt32(1), content);
                }
            }
        }

        /// <summary>
        /// The text of one row of <see cref="SeforimDbSqlStrings.GetVersionLinesPaged"/>.
        ///
        /// That statement hands back BOTH candidate columns plus a discriminator rather than
        /// choosing in SQL, because a CASE that mixes a BLOB arm with a text arm makes SQLite
        /// coerce the blob to TEXT and the compressed frame arrives as unreadable bytes. The
        /// choice is made here instead, where each column keeps its own type and goes through
        /// the codec intact.
        /// </summary>
        private static string ReadVersionLineContent(SqliteDataReader r, SeforimDbLineContentCodec codec)
        {
            const int BaseContentOrdinal = 2;
            const int VersionContentOrdinal = 3;
            const int ContentSourceOrdinal = 4;

            int contentSource = r.IsDBNull(ContentSourceOrdinal)
                ? SeforimDbSqlStrings.VersionLineContentSource.Uncovered
                : r.GetInt32(ContentSourceOrdinal);

            return contentSource switch
            {
                SeforimDbSqlStrings.VersionLineContentSource.Base
                    => codec.DecodeColumnOrEmpty(r, BaseContentOrdinal),
                SeforimDbSqlStrings.VersionLineContentSource.Version
                    => codec.DecodeColumnOrEmpty(r, VersionContentOrdinal),
                _ => string.Empty,
            };
        }

        // ── TOC ──────────────────────────────────────────────────────────────────

        // ── TOC (the Seifim merge and the LIKE rules live in SeforimDbTocEntries.cs) ──────

        internal List<TocEntryRow> ReadMainTocEntries(int bookId) =>
            ReadTocEntries(SeforimDbSqlStrings.GetAllTocEntries, ("@bookId", bookId));

        /// <summary>The book's "Seifim" alt structure id, or null when it has none.</summary>
        internal int? ReadSeifimStructureId(int bookId)
        {
            using var conn = Open();
            using var find = conn.CreateCommand();
            find.CommandText = SeforimDbSqlStrings.GetSeifimStructureId;
            find.Parameters.AddWithValue("@bookId", bookId);
            var found = find.ExecuteScalar();
            if (found == null || found is DBNull) return null;
            return Convert.ToInt32(found, System.Globalization.CultureInfo.InvariantCulture);
        }

        /// <summary>SeforimDbSqlStrings.SeifimTwinHasChildren's flag (1 = true).</summary>
        internal bool ReadSeifimTwinHasChildren(int bookId, int structureId)
        {
            using var conn = Open();
            using var deeper = conn.CreateCommand();
            deeper.CommandText = SeforimDbSqlStrings.SeifimTwinHasChildren;
            deeper.Parameters.AddWithValue("@bookId", bookId);
            deeper.Parameters.AddWithValue("@structureId", structureId);
            return Convert.ToInt32(deeper.ExecuteScalar(), System.Globalization.CultureInfo.InvariantCulture) == 1;
        }

        /// <summary>SeforimDbSqlStrings.IsSeifimStructureMergeable's flag (1 = true).</summary>
        internal bool ReadSeifimStructureMergeable(int bookId, int structureId)
        {
            using var conn = Open();
            using var check = conn.CreateCommand();
            check.CommandText = SeforimDbSqlStrings.IsSeifimStructureMergeable;
            check.Parameters.AddWithValue("@bookId", bookId);
            check.Parameters.AddWithValue("@structureId", structureId);
            return Convert.ToInt32(check.ExecuteScalar(), System.Globalization.CultureInfo.InvariantCulture) == 1;
        }

        public List<TocEntryRow> GetAllAltTocEntries(int structureId) =>
            ReadTocEntries(SeforimDbSqlStrings.GetAllAltTocEntries, ("@structureId", structureId));

        /// <summary>The alt entries of several structures, read in one query: per structure id its
        /// rows in id order (a structure with no rows is absent).</summary>
        internal Dictionary<int, List<TocEntryRow>> ReadAltTocEntriesForStructures(List<int> structureIds)
        {
            var byStructure = new Dictionary<int, List<TocEntryRow>>();
            if (structureIds.Count == 0) return byStructure;
            using var conn = Open();
            foreach (var part in structureIds.Chunk(900))   // under SQLite's 999 variables
            {
                var ids = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetAllAltTocEntriesForStructures(ids.Count);
                BindList(cmd, "p", ids);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    int structureId = r.GetInt32(7);
                    if (!byStructure.TryGetValue(structureId, out var list)) byStructure[structureId] = list = new List<TocEntryRow>();
                    list.Add(new TocEntryRow
                    {
                        Id = r.GetInt32(0),
                        ParentId = r.IsDBNull(1) ? null : r.GetInt32(1),
                        Level = r.IsDBNull(2) ? 0 : r.GetInt32(2),
                        LineId = r.IsDBNull(3) ? null : r.GetInt32(3),
                        HasChildren = r.IsDBNull(4) ? 0 : r.GetInt32(4),
                        Text = r.IsDBNull(5) ? "" : r.GetString(5),
                        LineIndex = r.IsDBNull(6) ? null : r.GetInt32(6),
                    });
                }
            }
            return byStructure;
        }

        private List<TocEntryRow> ReadTocEntries(string sql, params (string, object)[] ps)
        {
            var list = new List<TocEntryRow>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = sql;
            foreach (var (n, v) in ps) cmd.Parameters.AddWithValue(n, v);
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                list.Add(new TocEntryRow
                {
                    Id = r.GetInt64(0),
                    ParentId = r.IsDBNull(1) ? null : r.GetInt64(1),
                    Level = r.IsDBNull(2) ? 0 : r.GetInt32(2),
                    LineId = r.IsDBNull(3) ? null : r.GetInt64(3),
                    HasChildren = r.IsDBNull(4) ? 0 : r.GetInt32(4),
                    Text = r.IsDBNull(5) ? "" : r.GetString(5),
                    LineIndex = r.IsDBNull(6) ? null : r.GetInt32(6),
                });
            }
            return list;
        }

        /// <summary>Every alt structure of the book, as stored (a merged Seifim one included).</summary>
        internal List<AltTocStructureRow> ReadAltTocStructures(int bookId)
        {
            var list = new List<AltTocStructureRow>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetAltTocStructures;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                list.Add(new AltTocStructureRow
                {
                    Id = r.GetInt32(0),
                    Key = r.IsDBNull(1) ? "" : r.GetString(1),
                    Title = r.IsDBNull(2) ? null : r.GetString(2),
                    HeTitle = r.IsDBNull(3) ? null : r.GetString(3),
                });
            }
            return list;
        }

        // ── Commentary / links ──────────────────────────────────────────────────────

        /// <summary>The catalogue's commentary verdict for <paramref name="bookId"/> (the cache is
        /// SeforimDbCatalogCache.cs's).</summary>
        private static int[] ReadCatalogCommentaryBookIds(SqliteConnection conn, int bookId)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetCatalogCommentaryBooks;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            using var r = cmd.ExecuteReader();
            var ids = new List<int>();
            while (r.Read()) ids.Add(r.GetInt32(0));
            return ids.ToArray();
        }

        /// <summary>Word-level link anchors for a batch of source lines (needs link_anchor;
        /// GetWordLinkAnchorsForLines checks). Supported = true. When the companion's line map is of this
        /// library (signature and stamp), only the lines it marks are looked up; <paramref name="mapUsed"/>
        /// says whether it was (thinking in SeforimDbWordLinkLineMap.cs).</summary>
        private WordLinkAnchorsResult ReadWordLinkAnchors(List<int> lineIds, string mapSignature, string libraryStamp, out bool mapUsed)
        {
            var result = new WordLinkAnchorsResult { Supported = true };
            using var conn = Open();
            var map = ReadWordLinkLineMap(conn, lineIds, mapSignature, libraryStamp);
            mapUsed = map != null;
            var sourceLines = map is null ? lineIds : LinesWithWordLinks(lineIds, 0, map);
            var targetLines = map is null ? lineIds : LinesWithWordLinks(lineIds, 1, map);
            if (sourceLines.Count > 0)
            {
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetWordLinkAnchorsForLines(sourceLines.Count, SchemaOf(conn).LinkHasTargetLineIndex);
                BindList(cmd, "p", sourceLines);
                AddWordLinkAnchorRows(cmd, result);
            }

            // The same lines seen from the TARGET end of a link (side-1 anchors): the letters a
            // commentary prints that point back at its base text.
            if (targetLines.Count > 0)
            {
                using var incoming = conn.CreateCommand();
                incoming.CommandText = SeforimDbSqlStrings.GetIncomingWordLinkAnchorsForLines(SchemaOf(conn), targetLines.Count);
                BindList(incoming, "p", targetLines);
                AddWordLinkAnchorRows(incoming, result);
            }
            return result;
        }

        /// <summary>The map's chunks that hold the lines (a chunk without marks is absent), or null when the
        /// companion has no map built from this library file as it is now, or cannot be read.</summary>
        private static Dictionary<(int Chunk, int Side), byte[]>? ReadWordLinkLineMap(SqliteConnection conn, List<int> lineIds, string signature, string libraryStamp)
        {
            try
            {
                if (!CompanionHasTable(conn, SeforimDbSqlStrings.WordLinkLineMapTableName)
                    || !CompanionHasTable(conn, SeforimDbSqlStrings.WordLinkLineMapStateTableName)) return null;
                var wanted = lineIds.Select(id => id / WordLinkLineMapChunk).Distinct().ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.StoredWordLinkLineMap(wanted.Count);
                cmd.Parameters.AddWithValue("@signature", signature);
                cmd.Parameters.AddWithValue("@stamp", libraryStamp);
                BindList(cmd, "p", wanted);
                using var r = cmd.ExecuteReader();
                Dictionary<(int, int), byte[]>? chunks = null;
                while (r.Read())
                {
                    chunks ??= new();
                    if (!r.IsDBNull(0)) chunks[(r.GetInt32(0), r.GetInt32(1))] = r.GetFieldValue<byte[]>(2);
                }
                return chunks;
            }
            catch (SqliteException) { return null; }   // being rebuilt, or damaged: looked up by link
        }

        /// <summary>Link side and line of every word-link mark, streamed.</summary>
        private IEnumerable<(int Side, int LineId)> ReadWordLinkAnchorLines()
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.AllWordLinkAnchorLines;
            using var r = cmd.ExecuteReader();
            while (r.Read()) yield return (r.GetInt32(0), r.GetInt32(1));
        }

        /// <summary>Replaces the companion's word-link line map. One writer transaction; the library is not touched.</summary>
        private static void WriteWordLinkLineMap(Dictionary<(int Chunk, int Side), byte[]> chunks, string signature, string libraryStamp, string companionPath)
        {
            using var write = SqliteConnectionFactory.OpenCompanionWrite(companionPath);
            using var tx = write.BeginTransaction();
            using (var create = write.CreateCommand())
            {
                create.Transaction = tx;
                create.CommandText = SeforimDbSqlStrings.ReplaceWordLinkLineMapTables;
                create.ExecuteNonQuery();
            }
            using (var insert = write.CreateCommand())
            {
                insert.Transaction = tx;
                insert.CommandText = SeforimDbSqlStrings.InsertWordLinkLineMap;
                var chunk = insert.Parameters.Add("$chunk", SqliteType.Integer);
                var side = insert.Parameters.Add("$side", SqliteType.Integer);
                var lines = insert.Parameters.Add("$lines", SqliteType.Blob);
                foreach (var (key, bits) in chunks.OrderBy(c => c.Key))   // in key order: a smaller file, and no early lock on its readers
                {
                    chunk.Value = key.Chunk; side.Value = key.Side; lines.Value = bits;
                    insert.ExecuteNonQuery();
                }
            }
            using (var state = write.CreateCommand())
            {
                state.Transaction = tx;
                state.CommandText = SeforimDbSqlStrings.InsertWordLinkLineMapState;
                state.Parameters.AddWithValue("$signature", signature);
                state.Parameters.AddWithValue("$stamp", libraryStamp);
                state.ExecuteNonQuery();
            }
            tx.Commit();
        }

        private static void AddWordLinkAnchorRows(SqliteCommand cmd, WordLinkAnchorsResult result)
        {
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                result.Rows.Add(new WordLinkAnchorRow
                {
                    LineId = r.IsDBNull(0) ? 0 : r.GetInt32(0),
                    CharStart = r.IsDBNull(1) ? 0 : r.GetInt32(1),
                    CharEnd = r.IsDBNull(2) ? null : r.GetInt32(2),
                    Label = r.IsDBNull(3) ? null : r.GetString(3),
                    TargetBookId = r.IsDBNull(4) ? 0 : r.GetInt32(4),
                    TargetLineId = r.IsDBNull(5) ? 0 : r.GetInt32(5),
                    TargetLineIndex = r.IsDBNull(6) ? 0 : r.GetInt32(6),
                    SourceBookId = r.IsDBNull(7) ? 0 : r.GetInt32(7),
                    TargetBookTitle = r.IsDBNull(8) ? null : r.GetString(8),
                });
            }
        }

        /// <summary>Inline notes (footnotes) for a batch of lines, one query. Bodies are stored like
        /// line text (zstd frames with the line_content dictionaries) and decoded with the same codec.
        /// Needs line_note (GetLineNotesForLines checks). Supported = true.</summary>
        internal LineNotesResult ReadLineNotes(List<int> lineIds)
        {
            var result = new LineNotesResult { Supported = true };
            using var conn = Open();
            using var codec = CodecFor(conn);
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetLineNotesForLines(lineIds.Count);
            BindList(cmd, "p", lineIds);
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                result.Rows.Add(new LineNoteRow
                {
                    LineId = r.GetInt32(0),
                    NoteIndex = r.IsDBNull(1) ? 0 : r.GetInt32(1),
                    CharPos = r.IsDBNull(2) ? -1 : r.GetInt32(2),
                    HasMarker = !r.IsDBNull(3) && r.GetInt64(3) != 0,
                    Body = codec.DecodeColumnOrEmpty(r, 4),
                });
            }
            return result;
        }

        /// <summary>Distinct word-link targets (commentary book id + anchor label) for one source
        /// book (needs link_anchor; GetWordLinkAnchorTargetsForBook checks). Supported = true.</summary>
        internal WordLinkTargetsResult ReadWordLinkAnchorTargets(int bookId)
        {
            var result = new WordLinkTargetsResult { Supported = true };
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetWordLinkAnchorTargetsForBook(SchemaOf(conn));
            cmd.Parameters.AddWithValue("@bookId", bookId);
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                result.Rows.Add(new WordLinkTargetRow
                {
                    TargetBookId = r.IsDBNull(0) ? 0 : r.GetInt32(0),
                    Label = r.IsDBNull(1) ? null : r.GetString(1),
                    TargetTitle = r.IsDBNull(2) ? null : r.GetString(2),
                });
            }
            return result;
        }

        public List<LineContentRow> GetLineContents(List<long> lineIds)
        {
            var list = new List<LineContentRow>();
            if (lineIds is null || lineIds.Count == 0) return list;
            using var conn = Open();
            using var codec = CodecFor(conn);
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetLineContents(SchemaOf(conn), lineIds.Count);
            BindList(cmd, "p", lineIds);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add(new LineContentRow { Id = r.GetInt64(0), Content = codec.DecodeColumnOrEmpty(r, 1) });
            return list;
        }

        public List<ConnectionTypeRow> GetAllConnectionTypes()
        {
            var list = new List<ConnectionTypeRow>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetAllConnectionTypes;
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add(new ConnectionTypeRow { Id = r.GetInt32(0), Name = r.IsDBNull(1) ? "" : r.GetString(1) });
            return list;
        }

        public List<DefaultCommentatorRow> GetDefaultCommentators(int bookId)
        {
            var list = new List<DefaultCommentatorRow>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetDefaultCommentators;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add(new DefaultCommentatorRow { CommentatorBookId = r.GetInt32(0) });
            return list;
        }

        // ── Reverse lookups ─────────────────────────────────────────────────────────

        internal List<ReverseLineRow> GetReverseLineData(List<int> lineIds, List<int> typeIds)
        {
            var list = new List<ReverseLineRow>();
            if (lineIds is null || lineIds.Count == 0 || typeIds is null || typeIds.Count == 0) return list;
            using var conn = Open();
            using var codec = CodecFor(conn);
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetReverseLineData(SchemaOf(conn), lineIds.Count, typeIds.Count);
            BindList(cmd, "t", lineIds);
            BindList(cmd, "c", typeIds);
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                list.Add(new ReverseLineRow
                {
                    SourceBookId = r.IsDBNull(0) ? 0 : r.GetInt32(0),
                    SourceLineId = r.IsDBNull(1) ? 0 : r.GetInt32(1),
                    LineIndex = r.IsDBNull(2) ? 0 : r.GetInt32(2),
                    Content = codec.DecodeColumnOrEmpty(r, 3),
                });
            }
            return list;
        }

        internal List<ReverseBookRow> GetReverseBooks(int bookId, List<int> typeIds)
        {
            var list = new List<ReverseBookRow>();
            if (typeIds is null || typeIds.Count == 0) return list;
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetReverseBooks(SchemaOf(conn), typeIds.Count);
            cmd.Parameters.AddWithValue("@bookId", bookId);
            BindList(cmd, "c", typeIds);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add(new ReverseBookRow { SourceBookId = r.GetInt32(0) });
            return list;
        }

        internal List<StaticFilterRow> GetStaticFilterBooks(int sourceBookId, List<int> typeIds)
        {
            var list = new List<StaticFilterRow>();
            if (typeIds is null || typeIds.Count == 0) return list;
            using var conn = Open();
            return ReadStaticFilterBooks(conn, sourceBookId, typeIds);
        }

        /// <summary>GetStaticFilterBooks on an open connection (GetCommentaryFilterGroups shares it).</summary>
        private static List<StaticFilterRow> ReadStaticFilterBooks(SqliteConnection conn, int sourceBookId, List<int> typeIds)
        {
            var list = new List<StaticFilterRow>();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetStaticFilterBooks(typeIds.Count);
            cmd.Parameters.AddWithValue("@bookId", sourceBookId);
            BindList(cmd, "c", typeIds);
            using (var r = cmd.ExecuteReader())
            {
                while (r.Read())
                {
                    list.Add(new StaticFilterRow
                    {
                        TargetBookId = r.IsDBNull(0) ? 0 : r.GetInt32(0),
                        ConnectionTypeId = r.IsDBNull(1) ? 0 : r.GetInt32(1),
                    });
                }
            }

            // Commentaries the catalogue shelves under this book but whose links carry no
            // commentary type (Pilpula Charifta on the Rosh) - listed as COMMENTARY, matching
            // how the pane shows them (see SeforimDbSqlStrings.GetCatalogCommentaryBooks).
            using var typeCmd = conn.CreateCommand();
            typeCmd.CommandText = "SELECT id FROM connection_type WHERE name = 'COMMENTARY'";
            if (typeCmd.ExecuteScalar() is not long commentaryTypeId) return list;
            using var catalogCmd = conn.CreateCommand();
            catalogCmd.CommandText = SeforimDbSqlStrings.GetLinkedCatalogCommentaryBooks;
            catalogCmd.Parameters.AddWithValue("@bookId", sourceBookId);
            using var cr = catalogCmd.ExecuteReader();
            while (cr.Read())
                list.Add(new StaticFilterRow { TargetBookId = cr.GetInt32(0), ConnectionTypeId = (int)commentaryTypeId });
            return list;
        }

        // ── Commentary navigation ────────────────────────────────────────────────────

        public List<SectionNavRow> GetSectionWithCommentary(int mainBookId, int commentaryBookId, int lineIndex, bool next)
        {
            var list = new List<SectionNavRow>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetSectionWithCommentary(next);
            cmd.Parameters.AddWithValue("@mainBookId", mainBookId);
            cmd.Parameters.AddWithValue("@commentaryBookId", commentaryBookId);
            cmd.Parameters.AddWithValue("@lineIndex", lineIndex);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add(new SectionNavRow { Id = r.GetInt32(0), LineIndex = r.IsDBNull(1) ? 0 : r.GetInt32(1) });
            return list;
        }

        public List<TocSectionRow> GetTocSectionWithCommentary(int mainBookId, int commentaryBookId, List<int> rangePairs, bool next)
        {
            var list = new List<TocSectionRow>();
            if (rangePairs is null || rangePairs.Count < 2) return list;
            int count = rangePairs.Count / 2;
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetTocSectionWithCommentary(count, next);
            for (int i = 0; i < count; i++)
            {
                cmd.Parameters.AddWithValue("@s" + i, rangePairs[i * 2]);
                cmd.Parameters.AddWithValue("@e" + i, rangePairs[i * 2 + 1]);
            }
            cmd.Parameters.AddWithValue("@mainBookId", mainBookId);
            cmd.Parameters.AddWithValue("@commentaryBookId", commentaryBookId);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add(new TocSectionRow { SectionStart = r.GetInt32(0) });
            return list;
        }

        // ── TOC paths & line→book/index helpers ──────────────────────────────────────

        /// <summary>Lines → their TOC entry, plus each distinct entry's path once. Lines of one
        /// section share an entry, so the path walk (and the wire) is per entry, not per line.</summary>
        public TocPathsForLinesResult GetTocPathsForLines(List<long> lineIds)
        {
            var result = new TocPathsForLinesResult();
            if (lineIds is null || lineIds.Count == 0) return result;
            using var conn = Open();
            if (!SchemaOf(conn).HasLineTocTables) return result;
            var entryIds = new List<long>();
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = SeforimDbSqlStrings.GetTocEntryForLines(lineIds.Count);
                BindList(cmd, "p", lineIds);
                using var r = cmd.ExecuteReader();
                var seen = new HashSet<long>();
                while (r.Read())
                {
                    long entryId = r.GetInt64(2);
                    result.Lines.Add(new LineTocEntryRow
                    {
                        LineId = r.GetInt64(0),
                        BookId = r.IsDBNull(1) ? 0 : r.GetInt32(1),
                        TocEntryId = entryId,
                    });
                    if (seen.Add(entryId)) entryIds.Add(entryId);
                }
            }
            if (entryIds.Count == 0) return result;
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = SeforimDbSqlStrings.GetTocPathsForTocEntries(entryIds.Count);
                BindList(cmd, "e", entryIds);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    string? path = SeforimDbTitleRoot.PathBesideTitle(r.GetString(3), r.IsDBNull(2) ? null : r.GetString(2), r.IsDBNull(1) ? null : r.GetString(1), r.GetString(4));
                    if (path != null) result.Paths.Add(new TocEntryPathRow { TocEntryId = r.GetInt64(0), Path = path });
                }
            }
            return result;
        }

        /// <summary>For each range of lines, the deepest TOC path that encloses all of them.
        /// Three SQL variables per range, so ranges go in chunks well under SQLite's 999.</summary>
        internal List<EnclosingTocPathRow> GetEnclosingTocPathForLineRanges(IReadOnlyList<SeforimDbLineRangeGroup> ranges)
        {
            var list = new List<EnclosingTocPathRow>();
            if (ranges is null || ranges.Count == 0) return list;
            const int RangesPerStatement = 300;
            using var conn = Open();
            for (int start = 0; start < ranges.Count; start += RangesPerStatement)
            {
                int count = Math.Min(RangesPerStatement, ranges.Count - start);
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetEnclosingTocPathForLineRanges(count);
                for (int i = 0; i < count; i++)
                {
                    var range = ranges[start + i];
                    cmd.Parameters.AddWithValue("@g" + i, range.GroupKey);
                    cmd.Parameters.AddWithValue("@f" + i, range.FirstLineId);
                    cmd.Parameters.AddWithValue("@l" + i, range.LastLineId);
                }
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    string? path = SeforimDbTitleRoot.PathBesideTitle(r.GetString(4), r.IsDBNull(3) ? null : r.GetString(3), r.IsDBNull(2) ? null : r.GetString(2), r.GetString(5));
                    if (path != null) list.Add(new EnclosingTocPathRow { GroupKey = r.GetInt32(0), BookId = r.GetInt32(1), TocPath = path });
                }
            }
            return list;
        }

        /// <summary>One range of lines and the caller's key for it (GetEnclosingTocPathForLineRanges).</summary>
        internal readonly record struct SeforimDbLineRangeGroup(int GroupKey, int FirstLineId, int LastLineId);

        // ── Book facts, the commentary list, the stored tree order: calls only ────────────────────

        /// <summary>For the given books: their title and category, the folder titles of those
        /// categories (leaf first, from category_closure), and their stored tree orders (read only
        /// when <paramref name="withTreeOrders"/>: the caller's EnsureBookTreeOrder said they exist).</summary>
        internal BookFactsData ReadBookFactsData(SqliteConnection conn, IReadOnlyCollection<int> bookIds, bool withTreeOrders)
        {
            var data = new BookFactsData();
            if (bookIds.Count == 0) return data;

            foreach (var part in bookIds.Chunk(900))   // under SQLite's 999 variables
            {
                var ids = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetBookBasics(ids.Count);
                BindList(cmd, "p", ids);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    data.Books[r.GetInt32(0)] = (r.IsDBNull(1) ? "" : r.GetString(1), r.IsDBNull(2) ? null : r.GetInt32(2));
            }

            foreach (var part in data.Books.Values.Select(b => b.CategoryId).OfType<int>().Distinct().Chunk(900))
            {
                var ids = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetCategoryChainsLeafFirst(ids.Count);
                BindList(cmd, "p", ids);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    int categoryId = r.GetInt32(0);
                    if (!data.CategoryChains.TryGetValue(categoryId, out var chain)) data.CategoryChains[categoryId] = chain = new List<string>();
                    if (!r.IsDBNull(1)) chain.Add(r.GetString(1));
                }
            }

            if (withTreeOrders)
                foreach (var part in data.Books.Keys.Chunk(900))
                {
                    var ids = part.ToList();
                    using var cmd = conn.CreateCommand();
                    cmd.CommandText = SeforimDbSqlStrings.GetBookTreeOrders(ids.Count);
                    BindList(cmd, "p", ids);
                    using var r = cmd.ExecuteReader();
                    while (r.Read()) data.TreeOrders[r.GetInt32(0)] = r.GetInt32(1);
                }
            return data;
        }

        /// <summary>The SQL line set of a commentary selection and its binder: the ids (prefix "p")
        /// or the book's line range; null when nothing was asked about.</summary>
        private static (string LineSet, Action<SqliteCommand> Bind)? CommentaryLineSet(List<int>? lineIds, int bookId, int fromIndex, int toIndex)
        {
            if (lineIds is { Count: > 0 })
                return (SeforimDbSqlStrings.LineIdList("p", lineIds.Count), cmd => BindList(cmd, "p", lineIds));
            if (bookId > 0 && toIndex > fromIndex)
                return (SeforimDbSqlStrings.BookLineRangeIds, cmd => BindBookLineRange(cmd, bookId, fromIndex, toIndex));
            return null;
        }

        private static void BindCommentaryGroupMap(SqliteCommand cmd, IReadOnlyList<(int TypeId, string Canon)> typeMap, int[] catalogBookIds, List<int> dependantTypeIds)
        {
            for (int i = 0; i < typeMap.Count; i++)
            {
                cmd.Parameters.AddWithValue("@tm" + i, typeMap[i].TypeId);
                cmd.Parameters.AddWithValue("@tc" + i, typeMap[i].Canon);
            }
            BindList(cmd, "cb", catalogBookIds.ToList());
            BindList(cmd, "c", dependantTypeIds);
        }

        /// <summary>Every panel group of the lines with its line count (GetCommentaryGroupCounts):
        /// aggregated in SQLite, no link row is read here. Empty when nothing was asked about.</summary>
        internal List<CommentaryGroupCountRow> ReadCommentaryGroupCounts(List<int>? lineIds, int bookId, int fromIndex, int toIndex,
            IReadOnlyList<(int TypeId, string Canon)> typeMap, int[] catalogBookIds, List<int> dependantTypeIds)
        {
            var list = new List<CommentaryGroupCountRow>();
            if (CommentaryLineSet(lineIds, bookId, fromIndex, toIndex) is not { } set || typeMap.Count == 0) return list;
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetCommentaryGroupCounts(SchemaOf(conn), set.LineSet, typeMap.Count, catalogBookIds.Length, dependantTypeIds.Count);
            set.Bind(cmd);
            BindCommentaryGroupMap(cmd, typeMap, catalogBookIds, dependantTypeIds);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add(new CommentaryGroupCountRow(r.GetInt32(0), r.GetString(1), r.GetInt32(2), r.GetInt32(3), r.GetInt64(4), r.GetInt64(5)));
            return list;
        }

        /// <summary>The rows of the wanted groups' position ranges, plus each wanted group's
        /// position-0 row (GetCommentaryGroupRows). Only those groups' books are read.</summary>
        internal List<CommentaryGroupLineRow> ReadCommentaryGroupRows(List<int>? lineIds, int bookId, int fromIndex, int toIndex,
            IReadOnlyList<(int TypeId, string Canon)> typeMap, int[] catalogBookIds, List<int> dependantTypeIds, IReadOnlyList<CommentaryGroupWant> wants)
        {
            var list = new List<CommentaryGroupLineRow>();
            if (wants.Count == 0 || CommentaryLineSet(lineIds, bookId, fromIndex, toIndex) is not { } set || typeMap.Count == 0) return list;
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetCommentaryGroupRows(SchemaOf(conn), set.LineSet, typeMap.Count, catalogBookIds.Length, dependantTypeIds.Count, wants.Count);
            set.Bind(cmd);
            BindCommentaryGroupMap(cmd, typeMap, catalogBookIds, dependantTypeIds);
            for (int i = 0; i < wants.Count; i++)
            {
                cmd.Parameters.AddWithValue("@wb" + i, wants[i].BookId);
                cmd.Parameters.AddWithValue("@wc" + i, wants[i].Canon);
                cmd.Parameters.AddWithValue("@wf" + i, wants[i].FromPos);
                cmd.Parameters.AddWithValue("@wt" + i, wants[i].ToPos);
            }
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add(new CommentaryGroupLineRow(r.GetInt32(0), r.GetString(1), r.GetInt32(2), r.GetInt64(3), r.IsDBNull(4) ? -1 : r.GetInt32(4),
                    r.GetInt32(5), r.GetInt64(6), r.GetInt64(7)));
            return list;
        }

        /// <summary>Every panel group's runs of consecutive lines (GetCommentaryGroupRuns), computed in SQLite.</summary>
        internal List<CommentaryGroupRunRow> ReadCommentaryGroupRuns(List<int>? lineIds, int bookId, int fromIndex, int toIndex,
            IReadOnlyList<(int TypeId, string Canon)> typeMap, int[] catalogBookIds, List<int> dependantTypeIds)
        {
            var list = new List<CommentaryGroupRunRow>();
            if (CommentaryLineSet(lineIds, bookId, fromIndex, toIndex) is not { } set || typeMap.Count == 0) return list;
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetCommentaryGroupRuns(SchemaOf(conn), set.LineSet, typeMap.Count, catalogBookIds.Length, dependantTypeIds.Count);
            set.Bind(cmd);
            BindCommentaryGroupMap(cmd, typeMap, catalogBookIds, dependantTypeIds);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                if (!r.IsDBNull(2)) list.Add(new CommentaryGroupRunRow(r.GetInt32(0), r.GetString(1), r.GetInt32(2), r.GetInt32(3), r.GetInt32(4)));   // a line with no index is in no run
            return list;
        }

        // ── External links of an extra library, by panel group (SeforimDbCommentaryWindow.cs) ──

        private static void BindExternalLinkLines(SqliteCommand cmd, int bookId, IReadOnlyList<int>? lineIndexes, int fromIndex, int toIndex)
        {
            cmd.Parameters.AddWithValue("@bookId", bookId);
            if (lineIndexes is { Count: > 0 }) BindList(cmd, "p", lineIndexes.ToList());
            else
            {
                cmd.Parameters.AddWithValue("@from", fromIndex);
                cmd.Parameters.AddWithValue("@to", toIndex);
            }
        }

        private static void BindExternalLinkTriples(SqliteCommand cmd, IReadOnlyList<ExternalLinkGroupKey> triples)
        {
            for (int i = 0; i < triples.Count; i++)
            {
                cmd.Parameters.AddWithValue("@ks" + i, triples[i].TargetSource);
                cmd.Parameters.AddWithValue("@kt" + i, triples[i].TargetTitle);
                cmd.Parameters.AddWithValue("@kc" + i, triples[i].ConnectionType);
            }
        }

        /// <summary>The lines' external links per (target source, title, type) with their distinct
        /// target line counts (ExternalLinkGroupCounts): aggregated in SQLite.</summary>
        internal List<(ExternalLinkGroupKey Key, int Count)> ReadExternalLinkGroupCounts(int bookId, IReadOnlyList<int>? lineIndexes, int fromIndex, int toIndex)
        {
            var list = new List<(ExternalLinkGroupKey, int)>();
            int n = lineIndexes?.Count ?? 0;
            if (n == 0 && toIndex <= fromIndex) return list;
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.ExternalLinkGroupCounts(n);
            BindExternalLinkLines(cmd, bookId, lineIndexes, fromIndex, toIndex);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add((new ExternalLinkGroupKey(r.GetString(0), r.IsDBNull(1) ? "" : r.GetString(1), r.GetString(2)), r.GetInt32(3)));
            return list;
        }

        /// <summary>The distinct target lines of a group made of several triples.</summary>
        internal int ReadExternalLinkGroupCount(int bookId, IReadOnlyList<int>? lineIndexes, int fromIndex, int toIndex, IReadOnlyList<ExternalLinkGroupKey> triples)
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.ExternalLinkGroupCount(lineIndexes?.Count ?? 0, triples.Count);
            BindExternalLinkLines(cmd, bookId, lineIndexes, fromIndex, toIndex);
            BindExternalLinkTriples(cmd, triples);
            return Convert.ToInt32(cmd.ExecuteScalar() ?? 0);
        }

        /// <summary>Positions [offset, offset + limit) of a group: its target line indexes, in order.</summary>
        internal List<int> ReadExternalLinkGroupWindow(int bookId, IReadOnlyList<int>? lineIndexes, int fromIndex, int toIndex,
            IReadOnlyList<ExternalLinkGroupKey> triples, int offset, int limit)
        {
            var list = new List<int>();
            if (limit <= 0) return list;
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.ExternalLinkGroupWindow(lineIndexes?.Count ?? 0, triples.Count);
            BindExternalLinkLines(cmd, bookId, lineIndexes, fromIndex, toIndex);
            BindExternalLinkTriples(cmd, triples);
            cmd.Parameters.AddWithValue("@offset", offset);
            cmd.Parameters.AddWithValue("@limit", limit);
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add(r.GetInt32(0));
            return list;
        }

        /// <summary>A group's runs of consecutive target lines: (first, last, position of the first).</summary>
        internal List<(int First, int Last, int Position)> ReadExternalLinkGroupRuns(int bookId, IReadOnlyList<int>? lineIndexes, int fromIndex, int toIndex,
            IReadOnlyList<ExternalLinkGroupKey> triples)
        {
            var list = new List<(int, int, int)>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.ExternalLinkGroupRuns(lineIndexes?.Count ?? 0, triples.Count);
            BindExternalLinkLines(cmd, bookId, lineIndexes, fromIndex, toIndex);
            BindExternalLinkTriples(cmd, triples);
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add((r.GetInt32(0), r.GetInt32(1), r.GetInt32(2)));
            return list;
        }

        /// <summary>This library file's external links to the main library, streamed row by row:
        /// (source book, source line index, target title, target line index, connection type).</summary>
        internal IEnumerable<(int SourceBookId, int SourceLineIndex, string TargetTitle, int TargetLineIndex, string Type)> ReadExternalLinksToMainLibrary()
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.ExternalLinksToMainLibrary;
            cmd.Parameters.AddWithValue("@source", ExternalTargetInMainLibrary);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                yield return (r.GetInt32(0), r.GetInt32(1), r.GetString(2), r.GetInt32(3), r.GetString(4));
        }

        /// <summary>The catalogue's commentary verdict for <paramref name="bookId"/> on its own connection.</summary>
        internal int[] ReadCatalogCommentaryBookIds(int bookId)
        {
            using var conn = Open();
            return ReadCatalogCommentaryBookIds(conn, bookId);
        }

        /// <summary>The stored tree order's state next to the library's totals now.</summary>
        internal BookTreeOrderState ReadBookTreeOrderState()
        {
            using var conn = Open();
            bool tablesExist = CompanionHasTable(conn, SeforimDbSqlStrings.BookTreeOrderTableName)
                && CompanionHasTable(conn, SeforimDbSqlStrings.BookTreeOrderStateTableName);
            string? stored = null;
            if (tablesExist)
            {
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.StoredBookTreeOrderSignature;
                stored = cmd.ExecuteScalar() as string;
            }
            var schema = SchemaOf(conn);
            return new BookTreeOrderState(
                tablesExist,
                stored,
                ReadTotals(conn, SeforimDbSqlStrings.LibraryOrderTotalsOfCategories(schema.CategoryHasOrderIndex)),
                ReadTotals(conn, SeforimDbSqlStrings.LibraryOrderTotalsOfBooks(schema.BookHasOrderIndex, schema.BookHasIsBaseBook)));
        }

        private static long[] ReadTotals(SqliteConnection conn, string sql)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = sql;
            using var r = cmd.ExecuteReader();
            if (!r.Read()) return Array.Empty<long>();
            var totals = new long[r.FieldCount];
            for (int i = 0; i < totals.Length; i++) totals[i] = r.IsDBNull(i) ? 0 : r.GetInt64(i);
            return totals;
        }

        /// <summary>Every category and book row the tree-order walk reads, in load order.</summary>
        internal (List<SeforimDbBookTreeOrder.CategoryInput> Categories, List<SeforimDbBookTreeOrder.BookInput> Books) ReadBookTreeOrderInputs()
        {
            using var conn = Open();
            return ReadTreeOrderInputs(conn, SchemaOf(conn));
        }

        /// <summary>The tree-order walk's input rows (SeforimDbSqlStrings.CatalogIndexCategories /
        /// CatalogIndexBooks) on an open connection, in load order; <paramref name="schema"/> picks
        /// the statement variants.</summary>
        private static (List<SeforimDbBookTreeOrder.CategoryInput> Categories, List<SeforimDbBookTreeOrder.BookInput> Books) ReadTreeOrderInputs(SqliteConnection connection, SeforimDbSchema schema)
        {
            var categories = new List<SeforimDbBookTreeOrder.CategoryInput>();
            using (var cmd = connection.CreateCommand())
            {
                cmd.CommandText = SeforimDbSqlStrings.CatalogIndexCategories(schema.CategoryHasOrderIndex);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    categories.Add(new SeforimDbBookTreeOrder.CategoryInput(r.GetInt32(0), r.IsDBNull(1) ? null : r.GetInt32(1), r.IsDBNull(2) ? "" : r.GetString(2)));
            }
            return (categories, ReadTreeOrderBookInputs(connection, schema));
        }

        /// <summary>Every book's tree-order columns (SeforimDbSqlStrings.CatalogIndexBooks), in load order.</summary>
        private static List<SeforimDbBookTreeOrder.BookInput> ReadTreeOrderBookInputs(SqliteConnection connection, SeforimDbSchema schema)
        {
            var books = new List<SeforimDbBookTreeOrder.BookInput>();
            using var cmd = connection.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.CatalogIndexBooks(schema.BookHasIsBaseBook, schema.BookHasDependenceType);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                books.Add(new SeforimDbBookTreeOrder.BookInput(
                    r.GetInt32(0),
                    r.IsDBNull(1) ? 0 : r.GetInt32(1),
                    r.IsDBNull(2) ? "" : r.GetString(2),
                    IsBaseBook: !r.IsDBNull(4) && r.GetInt32(4) != 0,
                    IsDependent: !r.IsDBNull(5) && r.GetString(5).Trim().Length > 0));
            return books;
        }

        /// <summary>Attaches the companion database file (derived data of ours, in the app's folder) to
        /// a library connection as schema "companion", when the file exists and is not attached yet.
        /// The attached file opens with the connection's own mode, read-only here. A companion that
        /// cannot be attached (damaged) is simply absent: false, and the thinking side rebuilds it.</summary>
        internal bool AttachCompanionIfPresent(SqliteConnection conn, string companionPath)
        {
            if (CompanionAttached(conn)) return true;
            if (!File.Exists(companionPath)) return false;
            try
            {
                using var attach = conn.CreateCommand();
                attach.CommandText = SeforimDbSqlStrings.AttachCompanion;
                attach.Parameters.AddWithValue("$path", companionPath);
                attach.ExecuteNonQuery();
                return true;
            }
            catch (SqliteException)
            {
                return false;
            }
        }

        /// <summary>
        /// ATTACHes every additional library the user configured (Settings > Advanced) to a connection
        /// on the primary database, each as schema "lib{slot}". Returns the ones now attached, and
        /// reports the ones left out with the reason, so the host can show it. A library whose file is
        /// gone or damaged, or that lacks book/line, is skipped: the primary library never depends on it.
        /// </summary>
        internal List<SeforimDbAdditionalLibrary> AttachAdditionalLibraries(
            SqliteConnection conn, List<(SeforimDbAdditionalLibrary Library, string Reason)>? skipped = null)
        {
            var attached = new List<SeforimDbAdditionalLibrary>();
            foreach (var library in LibrariesInUse())
            {
                // SQLite allows 10 attached databases and the companion takes one: leave headroom.
                if (attached.Count >= MaxAttachedLibraries)
                {
                    skipped?.Add((library, "too many libraries: at most " + MaxAttachedLibraries + " are read at once"));
                    continue;
                }
                string? reason = TryAttachLibrary(conn, library);
                if (reason == null) attached.Add(library);
                else skipped?.Add((library, reason));
            }
            return attached;
        }

        private static string? TryAttachLibrary(SqliteConnection conn, SeforimDbAdditionalLibrary library)
        {
            if (!File.Exists(library.Path)) return "the file is not on disk: " + library.Path;
            try
            {
                // A pooled connection keeps the schema attached: it was probed when it was attached, and a
                // slot's file never changes (slots are never reused), so there is nothing to ask again.
                if (SchemaAttached(conn, library.Alias)) return null;

                using (var attach = conn.CreateCommand())
                {
                    attach.CommandText = SeforimDbSqlStrings.AttachLibrary(library.Alias);
                    attach.Parameters.AddWithValue("$path", library.Path);
                    attach.ExecuteNonQuery();
                }
                using var probe = conn.CreateCommand();
                probe.CommandText = SeforimDbSqlStrings.LibraryRequiredTables(library.Alias);
                int found = 0;
                using (var r = probe.ExecuteReader()) while (r.Read()) found++;
                if (found == 2) return null;

                // Not a book database: do not leave it attached, or the next open would take it for good.
                DetachSchema(conn, library.Alias);
                return "the file has no book/line tables (not a seforim database)";
            }
            catch (SqliteException e)
            {
                try { DetachSchema(conn, library.Alias); } catch (SqliteException) { /* not attached: nothing to undo */ }
                return "SQLite could not open it: " + e.Message;
            }
        }

        /// <summary>The most additional libraries attached at once (SQLite's limit is 10, the companion uses one).</summary>
        private const int MaxAttachedLibraries = 8;

        private static void DetachSchema(SqliteConnection conn, string alias)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.DetachLibrary(alias);
            cmd.ExecuteNonQuery();
        }

        /// <summary>Closes every pooled connection, so no file they hold open blocks a rename or delete
        /// (an extra library being replaced by its update).</summary>
        internal static void ReleaseAllConnections() => SqliteConnection.ClearAllPools();

        /// <summary>The schema_meta key/values of a library FILE (empty when it has no such table).</summary>
        internal static Dictionary<string, string> ReadSchemaMetaOfFile(string path)
        {
            var meta = new Dictionary<string, string>(StringComparer.Ordinal);
            using var conn = SqliteConnectionFactory.OpenCorpusRead(path);
            if (!SeforimDbSchema.TableExists(conn, "schema_meta")) return meta;
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.ReadSchemaMetaAll;
            using var r = cmd.ExecuteReader();
            while (r.Read())
                if (!r.IsDBNull(0) && !r.IsDBNull(1)) meta[r.GetString(0)] = r.GetString(1);
            return meta;
        }

        /// <summary>Null when the file opens as SQLite and has the book and line tables, else why not.</summary>
        internal static string? ProbeLibraryFile(string path)
        {
            try
            {
                using var conn = SqliteConnectionFactory.OpenCorpusRead(path);
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.LibraryRequiredTables("main");
                int found = 0;
                using var r = cmd.ExecuteReader();
                while (r.Read()) found++;
                return found == 2 ? null : "the file has no book/line tables (not a seforim database)";
            }
            catch (SqliteException e)
            {
                return "SQLite could not open it: " + e.Message;
            }
        }

        private static bool SchemaAttached(SqliteConnection conn, string name)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.IsSchemaAttached;
            cmd.Parameters.AddWithValue("@name", name);
            return cmd.ExecuteScalar() != null;
        }

        private static bool CompanionAttached(SqliteConnection conn)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.IsCompanionAttached;
            return cmd.ExecuteScalar() != null;
        }

        /// <summary>True when the companion is attached and has the table.</summary>
        private static bool CompanionHasTable(SqliteConnection conn, string table)
        {
            if (!CompanionAttached(conn)) return false;
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.CompanionHasTable;
            cmd.Parameters.AddWithValue("@t", table);
            return cmd.ExecuteScalar() != null;
        }

        /// <summary>Replaces the stored tree order (and what it was built from) in the companion file at
        /// <paramref name="companionPath"/>, creating the file when missing. One writer transaction,
        /// waiting out readers (SqliteConnectionFactory.OpenCompanionWrite). The library file is not touched.</summary>
        internal void WriteBookTreeOrder(Dictionary<int, int> order, string signature, string companionPath)
        {
            using var write = SqliteConnectionFactory.OpenCompanionWrite(companionPath);
            using var tx = write.BeginTransaction();
            using (var create = write.CreateCommand())
            {
                create.Transaction = tx;
                create.CommandText = SeforimDbSqlStrings.ReplaceBookTreeOrderTables;
                create.ExecuteNonQuery();
            }
            using (var insert = write.CreateCommand())
            {
                insert.Transaction = tx;
                insert.CommandText = SeforimDbSqlStrings.InsertBookTreeOrder;
                var id = insert.Parameters.Add("$id", SqliteType.Integer);
                var value = insert.Parameters.Add("$order", SqliteType.Integer);
                foreach (var (bookId, treeOrder) in order)
                {
                    id.Value = bookId;
                    value.Value = treeOrder;
                    insert.ExecuteNonQuery();
                }
            }
            using (var state = write.CreateCommand())
            {
                state.Transaction = tx;
                state.CommandText = SeforimDbSqlStrings.InsertBookTreeOrderState;
                state.Parameters.AddWithValue("$signature", signature);
                state.ExecuteNonQuery();
            }
            tx.Commit();
        }

        // ── Stored folded titles (thinking in SeforimDbBookFoldedTitleTable.cs) ─────────────────

        /// <summary>The library file the stored folded titles were built from, or null when the tables are missing.</summary>
        internal (string Path, long Length, long Ticks)? ReadBookFoldedTitleStamp()
        {
            using var conn = Open();
            if (!CompanionHasTable(conn, SeforimDbSqlStrings.BookFoldedTitleTableName)
                || !CompanionHasTable(conn, SeforimDbSqlStrings.BookFoldedTitleStateTableName)) return null;
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.StoredBookFoldedTitleStamp;
            using var r = cmd.ExecuteReader();
            if (!r.Read()) return null;
            return (r.GetString(0), r.GetInt64(1), r.GetInt64(2));
        }

        /// <summary>Replaces the stored folded titles (and the library file they came from) in the
        /// companion file, creating it when missing. One writer transaction; the library is not touched.</summary>
        internal void WriteBookFoldedTitles(List<(string Fold, int Id)> rows, string libraryPath, long length, long ticks, string companionPath)
        {
            using var write = SqliteConnectionFactory.OpenCompanionWrite(companionPath);
            using var tx = write.BeginTransaction();
            using (var create = write.CreateCommand())
            {
                create.Transaction = tx;
                create.CommandText = SeforimDbSqlStrings.ReplaceBookFoldedTitleTables;
                create.ExecuteNonQuery();
            }
            using (var insert = write.CreateCommand())
            {
                insert.Transaction = tx;
                insert.CommandText = SeforimDbSqlStrings.InsertBookFoldedTitle;
                var fold = insert.Parameters.Add("$fold", SqliteType.Text);
                var id = insert.Parameters.Add("$id", SqliteType.Integer);
                foreach (var row in rows)
                {
                    fold.Value = row.Fold;
                    id.Value = row.Id;
                    insert.ExecuteNonQuery();
                }
            }
            using (var state = write.CreateCommand())
            {
                state.Transaction = tx;
                state.CommandText = SeforimDbSqlStrings.InsertBookFoldedTitleState;
                state.Parameters.AddWithValue("$path", libraryPath);
                state.Parameters.AddWithValue("$length", length);
                state.Parameters.AddWithValue("$ticks", ticks);
                state.ExecuteNonQuery();
            }
            tx.Commit();
        }

        /// <summary>The books whose stored folded title is one of <paramref name="keys"/>, in book order.</summary>
        internal List<(string Fold, int Id, string Title, int CategoryId)> ReadBooksByFoldedTitles(List<string> keys)
        {
            var list = new List<(string, int, string, int)>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetBooksByFoldedTitles(keys.Count);
            for (int i = 0; i < keys.Count; i++) cmd.Parameters.AddWithValue("@k" + i, keys[i]);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add((r.GetString(0), r.GetInt32(1), r.IsDBNull(2) ? "" : r.GetString(2), r.IsDBNull(3) ? 0 : r.GetInt32(3)));
            return list;
        }

        // ── Related-book pairs (thinking in SeforimDbRelatedBookPairs.cs) ───────────────────────

        /// <summary>The companion's related-book state (signature, library stamp), or nulls when its tables are missing.</summary>
        internal (string? Signature, string? LibraryStamp) ReadRelatedBookPairState()
        {
            using var conn = Open();
            if (!CompanionHasTable(conn, SeforimDbSqlStrings.RelatedBookPairTableName)
                || !CompanionHasTable(conn, SeforimDbSqlStrings.RelatedBookCoverageTableName)
                || !CompanionHasTable(conn, SeforimDbSqlStrings.RelatedBookCatalogTableName)
                || !CompanionHasTable(conn, SeforimDbSqlStrings.RelatedBookStateTableName)) return (null, null);
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.StoredRelatedBookState;
            using var r = cmd.ExecuteReader();
            return r.Read() ? (r.GetString(0), r.GetString(1)) : (null, null);
        }

        /// <summary>The state signature of related-book tables written INTO the library file (main schema),
        /// or null when the file does not carry all four tables.</summary>
        internal string? ReadEmbeddedRelatedBookSignature()
        {
            using var conn = Open();
            foreach (var table in new[] { SeforimDbSqlStrings.RelatedBookPairTableName, SeforimDbSqlStrings.RelatedBookCoverageTableName,
                         SeforimDbSqlStrings.RelatedBookCatalogTableName, SeforimDbSqlStrings.RelatedBookStateTableName })
            {
                using var has = conn.CreateCommand();
                has.CommandText = SeforimDbSqlStrings.MainHasTable;
                has.Parameters.AddWithValue("@t", table);
                if (has.ExecuteScalar() == null) return null;
            }
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.EmbeddedRelatedBookSignature;
            return cmd.ExecuteScalar() as string;
        }

        /// <summary>The build's inputs, read from the link table in three statements (the slow part).</summary>
        internal RelatedBookPairInputs ReadRelatedBookPairInputs(List<int> pairTypeIds, List<int> dependantTypeIds)
        {
            using var conn = Open();
            var schema = SchemaOf(conn);
            var inputs = new RelatedBookPairInputs();
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = SeforimDbSqlStrings.RelatedBookPairScan(schema, string.Join(",", pairTypeIds));
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    inputs.Pairs.Add((r.GetInt32(0), r.GetInt32(1), r.GetInt32(2), r.GetInt64(3), r.GetInt64(4), r.GetInt64(5)));
            }
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = SeforimDbSqlStrings.RelatedBookCoverageScan(schema, string.Join(",", dependantTypeIds));
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    inputs.Coverage.Add((r.GetInt32(0), r.GetInt32(1), r.GetInt64(2), r.GetInt64(3)));
            }
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = SeforimDbSqlStrings.RelatedBookCatalogCandidates;
                using var r = cmd.ExecuteReader();
                while (r.Read()) inputs.CatalogCandidates.Add((r.GetInt32(0), r.GetInt32(1)));
            }
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = SeforimDbSqlStrings.RelatedBookAnyLinkPairs;
                using var r = cmd.ExecuteReader();
                while (r.Read()) inputs.AnyLinkPairs.Add(((long)r.GetInt32(0) << 32) | (uint)r.GetInt32(1));
            }
            return inputs;
        }

        internal sealed class RelatedBookPairInputs
        {
            public readonly List<(int Source, int Target, int Type, long Count, long MinLinkId, long MaxDeclared)> Pairs = new();
            public readonly List<(int Target, int Source, long Lines, long DeclaredLines)> Coverage = new();
            public readonly List<(int BookId, int CommentaryBookId)> CatalogCandidates = new();
            /// <summary>Every (source &lt;&lt; 32 | target) with at least one link.</summary>
            public readonly HashSet<long> AnyLinkPairs = new();
        }

        internal void WriteRelatedBookPairs(RelatedBookPairInputs inputs, List<(int BookId, int CommentaryBookId)> catalog,
            string signature, string libraryStamp, string companionPath)
        {
            using var write = SqliteConnectionFactory.OpenCompanionWrite(companionPath);
            using var tx = write.BeginTransaction();
            using (var create = write.CreateCommand())
            {
                create.Transaction = tx;
                create.CommandText = SeforimDbSqlStrings.ReplaceRelatedBookTables;
                create.ExecuteNonQuery();
            }
            using (var insert = write.CreateCommand())
            {
                insert.Transaction = tx;
                insert.CommandText = SeforimDbSqlStrings.InsertRelatedBookPair;
                var s = insert.Parameters.Add("$s", SqliteType.Integer);
                var t = insert.Parameters.Add("$t", SqliteType.Integer);
                var type = insert.Parameters.Add("$type", SqliteType.Integer);
                var n = insert.Parameters.Add("$n", SqliteType.Integer);
                var min = insert.Parameters.Add("$min", SqliteType.Integer);
                var decl = insert.Parameters.Add("$decl", SqliteType.Integer);
                foreach (var p in inputs.Pairs)
                {
                    s.Value = p.Source; t.Value = p.Target; type.Value = p.Type;
                    n.Value = p.Count; min.Value = p.MinLinkId; decl.Value = p.MaxDeclared;
                    insert.ExecuteNonQuery();
                }
            }
            using (var insert = write.CreateCommand())
            {
                insert.Transaction = tx;
                insert.CommandText = SeforimDbSqlStrings.InsertRelatedBookCoverage;
                var t = insert.Parameters.Add("$t", SqliteType.Integer);
                var s = insert.Parameters.Add("$s", SqliteType.Integer);
                var lines = insert.Parameters.Add("$lines", SqliteType.Integer);
                var decl = insert.Parameters.Add("$decl", SqliteType.Integer);
                foreach (var c in inputs.Coverage)
                {
                    t.Value = c.Target; s.Value = c.Source; lines.Value = c.Lines; decl.Value = c.DeclaredLines;
                    insert.ExecuteNonQuery();
                }
            }
            using (var insert = write.CreateCommand())
            {
                insert.Transaction = tx;
                insert.CommandText = SeforimDbSqlStrings.InsertRelatedBookCatalog;
                var b = insert.Parameters.Add("$b", SqliteType.Integer);
                var c = insert.Parameters.Add("$c", SqliteType.Integer);
                foreach (var row in catalog)
                {
                    b.Value = row.BookId; c.Value = row.CommentaryBookId;
                    insert.ExecuteNonQuery();
                }
            }
            using (var state = write.CreateCommand())
            {
                state.Transaction = tx;
                state.CommandText = SeforimDbSqlStrings.InsertRelatedBookState;
                state.Parameters.AddWithValue("$signature", signature);
                state.Parameters.AddWithValue("$stamp", libraryStamp);
                state.ExecuteNonQuery();
            }
            tx.Commit();
        }

        // ── Headword index (thinking in SeforimDbHeadwordIndex.cs) ─────────────────────────────

        /// <summary>Whether the library's text is compressed, and what the companion's headword
        /// index holds now: its signature and each indexed book's fingerprint.</summary>
        internal (bool Compressed, string? Signature, string? LibraryStamp, Dictionary<int, string> Books) ReadHeadwordIndexState()
        {
            using var conn = Open();
            bool compressed = SchemaOf(conn).HasCompressedContent;
            var books = new Dictionary<int, string>();
            string? signature = null, libraryStamp = null;
            if (compressed && CompanionHasTable(conn, SeforimDbSqlStrings.HeadwordTableName)
                && CompanionHasTable(conn, SeforimDbSqlStrings.HeadwordBookTableName)
                && CompanionHasTable(conn, SeforimDbSqlStrings.HeadwordStateTableName))
            {
                using (var cmd = conn.CreateCommand())
                {
                    cmd.CommandText = SeforimDbSqlStrings.StoredHeadwordState;
                    using var s = cmd.ExecuteReader();
                    if (s.Read())
                        for (int i = 0; i < s.FieldCount; i++)
                        {
                            string? value = s.IsDBNull(i) ? null : s.GetValue(i) as string;
                            if (s.GetName(i) == "signature") signature = value;
                            else if (s.GetName(i) == "libraryStamp") libraryStamp = value;
                        }
                }
                using var read = conn.CreateCommand();
                read.CommandText = SeforimDbSqlStrings.StoredHeadwordBooks;
                using var r = read.ExecuteReader();
                while (r.Read()) books[r.GetInt32(0)] = r.GetString(1);
            }
            return (compressed, signature, libraryStamp, books);
        }

        /// <summary>(id, title) of the books whose title matches.</summary>
        internal List<(int Id, string Title)> ReadHeadwordSourceBooks(string title, bool titleIsPattern)
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.HeadwordSourceBooks(titleIsPattern);
            cmd.Parameters.AddWithValue("@title", title);
            using var r = cmd.ExecuteReader();
            var list = new List<(int, string)>();
            while (r.Read()) list.Add((r.GetInt32(0), r.IsDBNull(1) ? "" : r.GetString(1)));
            return list;
        }

        /// <summary>bookId -> (line count, stored bytes, lineIndex-weighted bytes).</summary>
        internal Dictionary<int, (long Lines, double Bytes, double Weighted)> ReadHeadwordBookFingerprints(IReadOnlyList<int> bookIds)
        {
            var result = new Dictionary<int, (long, double, double)>();
            if (bookIds.Count == 0) return result;
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.HeadwordBookFingerprints(SchemaOf(conn), bookIds.Count);
            for (int i = 0; i < bookIds.Count; i++) cmd.Parameters.AddWithValue("@p" + i, bookIds[i]);
            using var r = cmd.ExecuteReader();
            while (r.Read()) result[r.GetInt32(0)] = (r.GetInt64(1), r.GetDouble(2), r.GetDouble(3));
            return result;
        }

        /// <summary>Every line of one book, in order, unpacked: (lineIndex, content).</summary>
        internal void ForEachHeadwordBookLine(int bookId, Action<int, string> onLine)
        {
            using var conn = Open();
            using var codec = CodecFor(conn);
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.HeadwordBookLines(SchemaOf(conn));
            cmd.Parameters.AddWithValue("@bookId", bookId);
            using var r = cmd.ExecuteReader();
            while (r.Read()) onLine(r.IsDBNull(0) ? 0 : r.GetInt32(0), codec.DecodeColumnOrEmpty(r, 1));
        }

        /// <summary>Updates the companion's headword index in one writer transaction: wipes it
        /// first when <paramref name="clearAll"/>, drops the given books' rows, writes the rebuilt
        /// books' rows and fingerprints, and records the signature.</summary>
        internal void WriteHeadwordIndex(string companionPath, bool clearAll, IReadOnlyCollection<int> dropBooks,
            IReadOnlyList<(int BookId, string Fingerprint)> books, IReadOnlyList<(string Source, int BookId, int LineIndex, string Word)> rows, string signature, string libraryStamp)
        {
            using var write = SqliteConnectionFactory.OpenCompanionWrite(companionPath);
            using var tx = write.BeginTransaction();
            void Run(string sql)
            {
                using var c = write.CreateCommand();
                c.Transaction = tx;
                c.CommandText = sql;
                c.ExecuteNonQuery();
            }
            if (clearAll) Run(SeforimDbSqlStrings.DropHeadwordTables);
            Run(SeforimDbSqlStrings.CreateHeadwordTables);
            using (var delRows = write.CreateCommand())
            using (var delBook = write.CreateCommand())
            {
                delRows.Transaction = tx;
                delBook.Transaction = tx;
                delRows.CommandText = SeforimDbSqlStrings.DeleteHeadwordsOfBook;
                delBook.CommandText = SeforimDbSqlStrings.DeleteHeadwordBook;
                var p1 = delRows.Parameters.Add("$bookId", SqliteType.Integer);
                var p2 = delBook.Parameters.Add("$bookId", SqliteType.Integer);
                foreach (int id in dropBooks)
                {
                    p1.Value = id; delRows.ExecuteNonQuery();
                    p2.Value = id; delBook.ExecuteNonQuery();
                }
            }
            using (var insert = write.CreateCommand())
            {
                insert.Transaction = tx;
                insert.CommandText = SeforimDbSqlStrings.InsertHeadword;
                var source = insert.Parameters.Add("$source", SqliteType.Text);
                var book = insert.Parameters.Add("$bookId", SqliteType.Integer);
                var index = insert.Parameters.Add("$lineIndex", SqliteType.Integer);
                var word = insert.Parameters.Add("$word", SqliteType.Text);
                foreach (var row in rows)
                {
                    source.Value = row.Source; book.Value = row.BookId; index.Value = row.LineIndex; word.Value = row.Word;
                    insert.ExecuteNonQuery();
                }
            }
            using (var upsert = write.CreateCommand())
            {
                upsert.Transaction = tx;
                upsert.CommandText = SeforimDbSqlStrings.UpsertHeadwordBook;
                var book = upsert.Parameters.Add("$bookId", SqliteType.Integer);
                var fp = upsert.Parameters.Add("$fingerprint", SqliteType.Text);
                foreach (var (id, fingerprint) in books)
                {
                    book.Value = id; fp.Value = fingerprint;
                    upsert.ExecuteNonQuery();
                }
            }
            using (var state = write.CreateCommand())
            {
                state.Transaction = tx;
                state.CommandText = SeforimDbSqlStrings.ReplaceHeadwordState;
                state.Parameters.AddWithValue("$signature", signature);
                state.Parameters.AddWithValue("$libraryStamp", libraryStamp);
                state.ExecuteNonQuery();
            }
            tx.Commit();
        }

        /// <summary>Indexed headword lines of one source at one tier (compressed library).
        /// <paramref name="likeTerm"/> is the term with LIKE wildcards escaped.</summary>
        internal List<SeforimDbHeadwordLine> ReadHeadwordLines(string source, string term, string likeTerm, string mode)
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.HeadwordLines(SchemaOf(conn), mode);
            cmd.Parameters.AddWithValue("@source", source);
            cmd.Parameters.AddWithValue("@term", term);
            cmd.Parameters.AddWithValue("@termEnd", term + "￿");
            cmd.Parameters.AddWithValue("@contains", "%" + likeTerm + "%");
            cmd.Parameters.AddWithValue("@prefix", likeTerm + "%");
            return ReadHeadwordLineRows(conn, cmd);
        }

        /// <summary>Plain library: candidate headword lines of one source's books holding the term.</summary>
        internal List<SeforimDbHeadwordLine> ReadHeadwordLinesLive(IReadOnlyList<int> bookIds, string lineLike, string likeTerm)
        {
            if (bookIds.Count == 0) return new List<SeforimDbHeadwordLine>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.HeadwordLinesLive(SchemaOf(conn), bookIds.Count);
            for (int i = 0; i < bookIds.Count; i++) cmd.Parameters.AddWithValue("@p" + i, bookIds[i]);
            cmd.Parameters.AddWithValue("@lineLike", lineLike);
            cmd.Parameters.AddWithValue("@contains", "%" + likeTerm + "%");
            return ReadHeadwordLineRows(conn, cmd);
        }

        private static List<SeforimDbHeadwordLine> ReadHeadwordLineRows(SqliteConnection conn, SqliteCommand cmd)
        {
            using var codec = CodecFor(conn);
            using var r = cmd.ExecuteReader();
            var list = new List<SeforimDbHeadwordLine>();
            while (r.Read())
                list.Add(new SeforimDbHeadwordLine(
                    r.IsDBNull(0) ? "" : r.GetString(0), r.IsDBNull(1) ? "" : r.GetString(1),
                    r.GetInt32(2), r.GetInt32(3), r.IsDBNull(4) ? 0 : r.GetInt32(4), codec.DecodeColumnOrEmpty(r, 5)));
            return list;
        }

        /// <summary>The stored tree orders of the given books (the thinking file checks the stored
        /// order is current first); a book the library does not have is absent.</summary>
        internal Dictionary<int, int> ReadBookTreeOrders(List<int> bookIds)
        {
            var result = new Dictionary<int, int>();
            using var conn = Open();
            foreach (var part in bookIds.Chunk(900))   // under SQLite's 999 variables
            {
                var ids = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetBookTreeOrders(ids.Count);
                BindList(cmd, "p", ids);
                using var r = cmd.ExecuteReader();
                while (r.Read()) result[r.GetInt32(0)] = r.GetInt32(1);
            }
            return result;
        }

        /// <summary>The given books this library holds and does not mark as base books. A library
        /// without the isBaseBook column marks none, so none is returned (nothing to tell apart).</summary>
        internal List<int> ReadNonBaseBookIds(List<int> bookIds)
        {
            var result = new List<int>();
            using var conn = Open();
            if (!SchemaOf(conn).BookHasIsBaseBook) return result;
            foreach (var part in bookIds.Chunk(900))   // under SQLite's 999 variables
            {
                var ids = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetNonBaseBookIds(ids.Count);
                BindList(cmd, "p", ids);
                using var r = cmd.ExecuteReader();
                while (r.Read()) result.Add(r.GetInt32(0));
            }
            return result;
        }

        /// <summary>The title of one book, or "" when the library does not have it.</summary>
        internal string ReadBookTitle(int bookId)
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetBookTitle;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            return cmd.ExecuteScalar() as string ?? "";
        }

        /// <summary>Every book id of the library (ids only - a few thousand ints).</summary>
        internal List<int> ReadAllBookIds()
        {
            var ids = new List<int>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetAllBookIds;
            using var r = cmd.ExecuteReader();
            while (r.Read()) ids.Add(r.GetInt32(0));
            return ids;
        }

        /// <summary>Title and catalog path of the given books - only their own rows and their
        /// category chains are read; ids the library does not have are absent.</summary>
        public List<BookSummaryRow> GetBookSummaries(List<int> bookIds)
        {
            var list = new List<BookSummaryRow>();
            if (bookIds is null || bookIds.Count == 0) return list;
            if (bookIds.Exists(id => id >= SeforimDbLibraryId.SmallIdBand)) return GetBookSummariesAcrossLibraries(bookIds);
            using var conn = Open();
            var byId = new Dictionary<int, BookSummaryRow>();
            foreach (var part in bookIds.Distinct().Chunk(900))   // under SQLite's 999 variables
            {
                var ids = part.ToList();
                using (var cmd = conn.CreateCommand())
                {
                    cmd.CommandText = SeforimDbSqlStrings.GetBookSummaryPaths(ids.Count);
                    BindList(cmd, "p", ids);
                    using var r = cmd.ExecuteReader();
                    // Rows come per book, root category first (category.level ascending).
                    while (r.Read())
                    {
                        int id = r.GetInt32(0);
                        if (!byId.TryGetValue(id, out var row))
                            byId[id] = row = new BookSummaryRow { Id = id, Title = r.IsDBNull(1) ? "" : r.GetString(1) };
                        if (!r.IsDBNull(2)) row.CategoryPath.Add(r.GetString(2));
                    }
                }
                using (var cmd = conn.CreateCommand())
                {
                    cmd.CommandText = SeforimDbSqlStrings.GetBookAuthors(ids.Count);
                    BindList(cmd, "p", ids);
                    using var r = cmd.ExecuteReader();
                    while (r.Read())
                        if (byId.TryGetValue(r.GetInt32(0), out var row) && !r.IsDBNull(1)) row.Authors = r.GetString(1);
                }
            }
            foreach (int id in bookIds.Distinct())
                if (byId.TryGetValue(id, out var row)) list.Add(row);
            return list;
        }

        /// <summary>Raw rows of one folder: its subcategories (id, title, subtree book count) and the
        /// ids of the books filed directly in it. categoryId null = the top level, whose "books" are
        /// the orphans (books without a category row); orphans = true reads only those.</summary>
        internal (List<CategoryFolderRow> Folders, List<int> BookIds) ReadCategoryContents(int? categoryId, bool orphans)
        {
            var folders = new List<CategoryFolderRow>();
            var bookIds = new List<int>();
            using var conn = Open();
            if (!orphans)
            {
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetCategoryChildren(SchemaOf(conn).CategoryHasOrderIndex, categoryId == null);
                if (categoryId != null) cmd.Parameters.AddWithValue("@categoryId", categoryId.Value);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    folders.Add(new CategoryFolderRow { Id = r.GetInt32(0), Title = r.IsDBNull(1) ? "" : r.GetString(1), BookCount = r.GetInt32(2), HasSubfolders = r.GetInt64(3) != 0 });
            }
            using (var cmd = conn.CreateCommand())
            {
                bool orphanRead = orphans || categoryId == null;
                cmd.CommandText = orphanRead ? SeforimDbSqlStrings.GetOrphanBookIds : SeforimDbSqlStrings.GetCategoryBookIds;
                if (!orphanRead) cmd.Parameters.AddWithValue("@categoryId", categoryId!.Value);
                using var r = cmd.ExecuteReader();
                while (r.Read()) bookIds.Add(r.GetInt32(0));
            }
            return (folders, bookIds);
        }

        /// <summary>Every category and each category's direct book count, once for the primary library
        /// (slot 0) and once for each additional library that attached. Small tables (hundreds of rows).</summary>
        internal List<SeforimDbCategorySource> ReadCategorySources()
        {
            var sources = new List<SeforimDbCategorySource>();
            using var conn = Open();
            var attached = AttachAdditionalLibraries(conn);
            sources.Add(ReadCategorySource(conn, 0, "main"));
            foreach (var library in attached) sources.Add(ReadCategorySource(conn, library.Slot, library.Alias));
            return sources;
        }

        private static SeforimDbCategorySource ReadCategorySource(SqliteConnection conn, int slot, string alias)
        {
            var source = new SeforimDbCategorySource(slot);
            bool hasOrderIndex;
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = SeforimDbSqlStrings.CategoryHasOrderIndexIn(alias);
                hasOrderIndex = cmd.ExecuteScalar() != null;
            }
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = SeforimDbSqlStrings.GetAllCategoriesIn(alias, hasOrderIndex);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    source.Categories.Add((r.GetInt32(0), r.IsDBNull(1) ? null : r.GetInt32(1), r.IsDBNull(2) ? "" : r.GetString(2)));
            }
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = SeforimDbSqlStrings.GetDirectBookCountsIn(alias);
                using var r = cmd.ExecuteReader();
                while (r.Read()) source.DirectBookCounts[r.GetInt32(0)] = r.GetInt32(1);
            }
            return source;
        }

        /// <summary>Every book of THIS file (id, title, categoryId or null): small metadata, no text.</summary>
        internal List<(int Id, string Title, int? CategoryId)> ReadAllBookTitlesAndCategories()
        {
            var rows = new List<(int, string, int?)>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.AllBookTitlesAndCategories;
            using var r = cmd.ExecuteReader();
            while (r.Read())
                rows.Add((r.GetInt32(0), r.IsDBNull(1) ? "" : r.GetString(1), r.IsDBNull(2) ? null : r.GetInt32(2)));
            return rows;
        }

        /// <summary>The book ids (library-local) filed directly in one category of the primary library
        /// (slot 0) or of an attached one, in book order.</summary>
        internal List<int> ReadCategoryBookIdsIn(int slot, int localCategoryId)
        {
            var ids = new List<int>();
            using var conn = Open();
            string alias = slot == 0 ? "main" : "lib" + slot.ToString(System.Globalization.CultureInfo.InvariantCulture);
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetCategoryBookIdsIn(alias);
            cmd.Parameters.AddWithValue("@categoryId", localCategoryId);
            using var r = cmd.ExecuteReader();
            while (r.Read()) ids.Add(r.GetInt32(0));
            return ids;
        }

        /// <summary>Title and category of each book (id, title, categoryId or null); ids the file does not
        /// have are absent. Used for an additional library's summaries.</summary>
        internal List<(int Id, string Title, int? CategoryId)> ReadBookTitlesAndCategories(List<int> bookIds)
        {
            var rows = new List<(int, string, int?)>();
            if (bookIds.Count == 0) return rows;
            using var conn = Open();
            foreach (var part in bookIds.Distinct().Chunk(900))   // under SQLite's 999 variables
            {
                var ids = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetBookTitlesAndCategories(ids.Count);
                BindList(cmd, "p", ids);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    rows.Add((r.GetInt32(0), r.IsDBNull(1) ? "" : r.GetString(1), r.IsDBNull(2) ? null : r.GetInt32(2)));
            }
            return rows;
        }

        /// <summary>Each book's authors, ', '-joined; empty when the library has no author tables.</summary>
        internal Dictionary<int, string> ReadBookAuthorsOf(List<int> bookIds)
        {
            var authors = new Dictionary<int, string>();
            if (bookIds.Count == 0) return authors;
            using var conn = Open();
            if (!SchemaOf(conn).HasBookAuthors) return authors;
            foreach (var part in bookIds.Distinct().Chunk(900))
            {
                var ids = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetBookAuthors(ids.Count);
                BindList(cmd, "p", ids);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    if (!r.IsDBNull(1)) authors[r.GetInt32(0)] = r.GetString(1);
            }
            return authors;
        }

        /// <summary>The books whose category row is missing, in every ADDITIONAL library that attached, as
        /// (slot, library-local id). One connection for all of them.</summary>
        internal List<(int Slot, int LocalId)> ReadOrphanBookIdsOfLibraries()
        {
            var ids = new List<(int, int)>();
            using var conn = Open();
            // A library that did not attach (file gone, not a book database) has no schema to ask.
            foreach (var library in AttachAdditionalLibraries(conn))
            {
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetOrphanBookIdsIn(library.Alias);
                using var r = cmd.ExecuteReader();
                while (r.Read()) ids.Add((library.Slot, r.GetInt32(0)));
            }
            return ids;
        }

        /// <summary>Raw rows of every top-level category (id, title).</summary>
        internal List<(int Id, string Title)> ReadTopLevelCategories()
        {
            var list = new List<(int, string)>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetTopLevelCategories;
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add((r.GetInt32(0), r.IsDBNull(1) ? "" : r.GetString(1)));
            return list;
        }

        /// <summary>Books whose title contains every character of at least one of
        /// <paramref name="characterSets"/>, in book order (id, title or "", categoryId or 0). One statement.</summary>
        internal List<(int Id, string Title, int CategoryId)> ReadBooksWithTitleCharacterSets(List<List<string>> characterSets)
        {
            var list = new List<(int, string, int)>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetBooksWithTitleCharacterSets(characterSets.ConvertAll(s => s.Count));
            int p = 0;
            foreach (var set in characterSets)
                foreach (string c in set) cmd.Parameters.AddWithValue("@c" + p++, c);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add((r.GetInt32(0), r.IsDBNull(1) ? "" : r.GetString(1), r.IsDBNull(2) ? 0 : r.GetInt32(2)));
            return list;
        }

        /// <summary>Raw ids of every book anywhere under the given categories.</summary>
        internal List<int> ReadBookIdsUnderCategories(List<int> categoryIds)
        {
            var list = new List<int>();
            if (categoryIds.Count == 0) return list;
            using var conn = Open();
            foreach (var part in categoryIds.Distinct().Chunk(900))
            {
                var ids = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetBookIdsUnderCategories(ids.Count);
                BindList(cmd, "p", ids);
                using var r = cmd.ExecuteReader();
                while (r.Read()) list.Add(r.GetInt32(0));
            }
            return list;
        }

        /// <summary>Raw category chains (ids, root first) of the given books; a book without a
        /// category row maps to an empty list, a book the library lacks is absent.</summary>
        internal Dictionary<int, List<int>> ReadBookCategoryChains(List<int> bookIds)
        {
            var chains = new Dictionary<int, List<int>>();
            if (bookIds is null || bookIds.Count == 0) return chains;
            using var conn = Open();
            foreach (var part in bookIds.Distinct().Chunk(900))   // under SQLite's 999 variables
            {
                var ids = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetBookCategoryChains(ids.Count);
                BindList(cmd, "p", ids);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    int bookId = r.GetInt32(0);
                    if (!chains.TryGetValue(bookId, out var chain)) chains[bookId] = chain = new List<int>();
                    if (!r.IsDBNull(1)) chain.Add(r.GetInt32(1));
                }
            }
            return chains;
        }

        /// <summary>Raw ids of a category's direct subcategories titled exactly so, in sibling order
        /// (categoryId null = the top level).</summary>
        internal List<int> ReadChildCategoryIdsByTitle(int? categoryId, string title)
        {
            var list = new List<int>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetChildCategoryIdsByTitle(SchemaOf(conn).CategoryHasOrderIndex, categoryId == null);
            if (categoryId != null) cmd.Parameters.AddWithValue("@categoryId", categoryId.Value);
            cmd.Parameters.AddWithValue("@title", title);
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add(r.GetInt32(0));
            return list;
        }

        /// <summary>Raw id of the first book titled exactly so filed directly in the category
        /// (orphans = true: among the books without a category row); null when none.</summary>
        internal int? ReadBookIdByTitleInCategory(int categoryId, bool orphans, string title)
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = orphans ? SeforimDbSqlStrings.GetOrphanBookIdByTitle : SeforimDbSqlStrings.GetCategoryBookIdByTitle;
            if (!orphans) cmd.Parameters.AddWithValue("@categoryId", categoryId);
            cmd.Parameters.AddWithValue("@title", title);
            using var r = cmd.ExecuteReader();
            return r.Read() ? r.GetInt32(0) : null;
        }

        /// <summary>The stored protection level of each given book that has one (needs
        /// book_protection, library schema 7+; the caller checks).</summary>
        internal Dictionary<int, int> ReadBookProtectionLevels(List<int> bookIds)
        {
            var levels = new Dictionary<int, int>();
            if (bookIds.Count == 0) return levels;
            using var conn = Open();
            foreach (var part in bookIds.Distinct().Chunk(900))
            {
                var ids = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetBookProtectionLevels(ids.Count);
                BindList(cmd, "p", ids);
                using var r = cmd.ExecuteReader();
                while (r.Read()) if (!r.IsDBNull(1)) levels[r.GetInt32(0)] = r.GetInt32(1);
            }
            return levels;
        }

        /// <summary>Whether some book has no category row.</summary>
        internal bool ReadHasOrphanBooks()
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.HasOrphanBooks;
            return Convert.ToInt64(cmd.ExecuteScalar(), System.Globalization.CultureInfo.InvariantCulture) != 0;
        }

        /// <summary>A category's ancestors and itself, root first.</summary>
        internal List<CategoryChainStep> ReadCategoryChain(int categoryId)
        {
            var list = new List<CategoryChainStep>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetCategoryChain;
            cmd.Parameters.AddWithValue("@categoryId", categoryId);
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add(new CategoryChainStep { Id = r.GetInt32(0), Title = r.IsDBNull(1) ? "" : r.GetString(1) });
            return list;
        }

        /// <summary>Per category id, its chain as <see cref="ReadCategoryChain"/> reads it (root first),
        /// in batched statements on ONE connection; same order as the ids.</summary>
        internal List<List<CategoryChainStep>> ReadCategoryChains(IReadOnlyList<int> categoryIds)
        {
            var chains = new List<List<CategoryChainStep>>(categoryIds.Count);
            if (categoryIds.Count == 0) return chains;
            var byCategory = new Dictionary<int, List<CategoryChainStep>>();
            using var conn = Open();
            foreach (var part in categoryIds.Distinct().Chunk(900))
            {
                var ids = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetCategoryChainsRootFirst(ids.Count);
                BindList(cmd, "p", ids);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                {
                    int categoryId = r.GetInt32(0);
                    if (!byCategory.TryGetValue(categoryId, out var list)) byCategory[categoryId] = list = new List<CategoryChainStep>();
                    list.Add(new CategoryChainStep { Id = r.GetInt32(1), Title = r.IsDBNull(2) ? "" : r.GetString(2) });
                }
            }
            foreach (int categoryId in categoryIds)
                chains.Add(byCategory.TryGetValue(categoryId, out var list) ? list : new List<CategoryChainStep>());
            return chains;
        }

        /// <summary>Raw rows (id, title) of the books whose title contains the text, in stored tree
        /// order, at most limit, minus books under the excluded root categories. Needs the companion attached.</summary>
        internal List<CatalogBookRow> ReadCatalogBooksByTitleText(string text, bool prefix, int limit, IReadOnlyCollection<int> excludedRootCategoryIds)
        {
            var list = new List<CatalogBookRow>();
            var excluded = excludedRootCategoryIds.ToList();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.FindCatalogBooksByTitleText(excluded.Count, prefix);
            cmd.Parameters.AddWithValue("@query", text);
            cmd.Parameters.AddWithValue("@limit", limit);
            BindList(cmd, "h", excluded);
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add(new CatalogBookRow { Id = r.GetInt32(0), Title = r.IsDBNull(1) ? "" : r.GetString(1) });
            return list;
        }

        /// <summary>Distinct titles of the categories starting with the text, the highest in the tree first,
        /// at most limit, minus the excluded root categories and what is under them.</summary>
        internal List<string> ReadCatalogCategoryTitles(string prefix, int limit, IReadOnlyCollection<int> excludedRootCategoryIds)
        {
            var list = new List<string>();
            var excluded = excludedRootCategoryIds.ToList();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.FindCatalogCategoryTitles(excluded.Count);
            cmd.Parameters.AddWithValue("@query", prefix);
            cmd.Parameters.AddWithValue("@limit", limit);
            BindList(cmd, "h", excluded);
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add(r.GetString(0));
            return list;
        }

        /// <summary>Raw ids of the books whose title or an author contains <paramref name="query"/>, best
        /// first, minus books under the excluded root categories.</summary>
        internal List<int> ReadBibliographyBookIds(string query, IReadOnlyCollection<int> excludedRootCategoryIds)
        {
            var excluded = excludedRootCategoryIds.ToList();
            var ids = new List<int>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.SearchBibliographyBookIds(excluded.Count);
            cmd.Parameters.AddWithValue("@query", query);
            BindList(cmd, "h", excluded);
            using var r = cmd.ExecuteReader();
            while (r.Read()) ids.Add(r.GetInt32(0));
            return ids;
        }

        /// <summary>Raw (id, name) of every author.</summary>
        internal List<(int Id, string Name)> ReadAllAuthors()
        {
            var list = new List<(int, string)>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetAllAuthors;
            using var r = cmd.ExecuteReader();
            while (r.Read()) if (!r.IsDBNull(1)) list.Add((r.GetInt32(0), r.GetString(1)));
            return list;
        }

        /// <summary>Raw ids of the books by the given authors, minus the excluded root categories.</summary>
        internal List<int> ReadBookIdsByAuthors(List<int> authorIds, IReadOnlyCollection<int> excludedRootCategoryIds)
        {
            var ids = new List<int>();
            if (authorIds.Count == 0) return ids;
            var excluded = excludedRootCategoryIds.ToList();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetBookIdsByAuthors(authorIds.Count, excluded.Count);
            BindList(cmd, "p", authorIds);
            BindList(cmd, "h", excluded);
            using var r = cmd.ExecuteReader();
            while (r.Read()) ids.Add(r.GetInt32(0));
            return ids;
        }

        /// <summary>Raw (id, title) of the books titled one of <paramref name="titles"/> (or so plus a
        /// " (...)" note), minus the excluded root categories.</summary>
        internal List<(int Id, string Title)> ReadBooksByTitles(List<string> titles, IReadOnlyCollection<int> excludedRootCategoryIds)
        {
            var list = new List<(int, string)>();
            if (titles.Count == 0) return list;
            var excluded = excludedRootCategoryIds.ToList();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetBooksByTitles(titles.Count, excluded.Count);
            for (int i = 0; i < titles.Count; i++) cmd.Parameters.AddWithValue("@t" + i, titles[i]);
            BindList(cmd, "h", excluded);
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add((r.GetInt32(0), r.IsDBNull(1) ? "" : r.GetString(1)));
            return list;
        }

        /// <summary>Raw print places and dates of the given books (900 ids per statement); books
        /// with neither are absent.</summary>
        internal Dictionary<int, BookPublicationRow> ReadBookPublications(List<int> bookIds)
        {
            var byId = new Dictionary<int, BookPublicationRow>();
            using var conn = Open();
            foreach (var part in bookIds.Distinct().Chunk(900))   // under SQLite's 999 variables
            {
                var ids = part.ToList();
                foreach (bool places in new[] { true, false })
                {
                    using var cmd = conn.CreateCommand();
                    cmd.CommandText = places
                        ? SeforimDbSqlStrings.GetBooksPublicationPlaces(ids.Count)
                        : SeforimDbSqlStrings.GetBooksPublicationDates(ids.Count);
                    BindList(cmd, "p", ids);
                    using var r = cmd.ExecuteReader();
                    while (r.Read())
                    {
                        if (r.IsDBNull(1) || string.IsNullOrWhiteSpace(r.GetString(1))) continue;
                        int id = r.GetInt32(0);
                        if (!byId.TryGetValue(id, out var row)) byId[id] = row = new BookPublicationRow { Id = id };
                        (places ? row.Places : row.Dates).Add(r.GetString(1));
                    }
                }
            }
            return byId;
        }

        /// <summary>Raw id of the first book in stored tree order titled exactly so, minus books under the
        /// excluded root categories; null when none. Needs the companion attached.</summary>
        internal int? ReadCatalogBookIdByExactTitle(string title, IReadOnlyCollection<int> excludedRootCategoryIds)
        {
            var excluded = excludedRootCategoryIds.ToList();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.FindCatalogBookIdByExactTitle(excluded.Count);
            cmd.Parameters.AddWithValue("@title", title);
            BindList(cmd, "h", excluded);
            using var r = cmd.ExecuteReader();
            return r.Read() ? r.GetInt32(0) : null;
        }

        /// <summary>Raw category rows (id, parentId, title) in load order: level, then sibling order.</summary>
        internal List<(int Id, int? ParentId, string Title)> ReadCatalogTreeCategories()
        {
            var list = new List<(int, int?, string)>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.CatalogIndexCategories(SchemaOf(conn).CategoryHasOrderIndex);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add((r.GetInt32(0), r.IsDBNull(1) ? null : r.GetInt32(1), r.IsDBNull(2) ? "" : r.GetString(2)));
            return list;
        }

        /// <summary>Raw rows (id, categoryId, title, authors or "") of the books filed directly in the
        /// given categories, in book order within each category.</summary>
        internal List<(int Id, int CategoryId, string Title, string Authors)> ReadCatalogTreeBooks(List<int> categoryIds)
        {
            var list = new List<(int, int, string, string)>();
            if (categoryIds.Count == 0) return list;
            using var conn = Open();
            foreach (var part in categoryIds.Distinct().Chunk(900))   // under SQLite's 999 variables
            {
                var ids = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetCatalogTreeBooks(ids.Count);
                BindList(cmd, "p", ids);
                using var r = cmd.ExecuteReader();
                while (r.Read()) list.Add(ReadCatalogTreeBook(r));
            }
            return list;
        }

        /// <summary>Raw rows of the books whose category row is missing, in book order.</summary>
        internal List<(int Id, int CategoryId, string Title, string Authors)> ReadCatalogTreeOrphanBooks()
        {
            var list = new List<(int, int, string, string)>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetCatalogTreeOrphanBooks;
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add(ReadCatalogTreeBook(r));
            return list;
        }

        private static (int, int, string, string) ReadCatalogTreeBook(SqliteDataReader r) =>
            (r.GetInt32(0), r.IsDBNull(1) ? 0 : r.GetInt32(1), r.IsDBNull(2) ? "" : r.GetString(2), r.IsDBNull(3) ? "" : r.GetString(3));

        /// <summary>A category's titles from the root down to it - its own chain only.</summary>
        private static List<string> CategoryPathOf(SqliteConnection conn, int categoryId)
        {
            var path = new List<string>();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetCategoryPath;
            cmd.Parameters.AddWithValue("@categoryId", categoryId);
            using var r = cmd.ExecuteReader();
            while (r.Read()) if (!r.IsDBNull(0)) path.Add(r.GetString(0));
            return path;
        }

        public List<LineIndexRow> GetLineIndexFromLineId(int lineId)
        {
            var list = new List<LineIndexRow>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetLineIndexFromLineId;
            cmd.Parameters.AddWithValue("@id", lineId);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add(new LineIndexRow { LineIndex = r.IsDBNull(0) ? 0 : r.GetInt32(0), BookId = r.IsDBNull(1) ? 0 : r.GetInt32(1) });
            return list;
        }

        /// <summary>Book and lineIndex of each line id; an id with no line is absent. No particular order.</summary>
        public List<LinePositionRow> GetLinePositions(List<int> lineIds)
        {
            var list = new List<LinePositionRow>(lineIds.Count);
            if (lineIds.Count == 0) return list;
            using var conn = Open();
            foreach (var part in lineIds.Chunk(900))   // under SQLite's 999 variables
            {
                var ids = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetLinePositions(ids.Count);
                BindList(cmd, "p", ids);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    list.Add(new LinePositionRow { LineId = r.GetInt64(0), BookId = r.IsDBNull(1) ? 0 : r.GetInt32(1), LineIndex = r.IsDBNull(2) ? 0 : r.GetInt32(2) });
            }
            return list;
        }

        // ── Dictionary sources in the seforim DB ─────────────────────────────────────

        public List<BookIdRow> GetBookIdByExactTitle(string title) =>
            ReadBookIds(SeforimDbSqlStrings.GetBookIdByExactTitle, ("@title", title));

        private List<BookIdRow> ReadBookIds(string sql, params (string, object)[] ps)
        {
            var list = new List<BookIdRow>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = sql;
            foreach (var (n, v) in ps) cmd.Parameters.AddWithValue(n, v);
            using var r = cmd.ExecuteReader();
            while (r.Read()) list.Add(new BookIdRow { Id = r.GetInt32(0) });
            return list;
        }

        // ── Book versions, provenance and schema stamp ───────────────────────────────

        /// <summary>Whether the book has a version with text (needs the version tables; HasBookVersions checks).</summary>
        internal bool ReadHasBookVersions(int bookId)
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.HasBookVersions;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            return Convert.ToInt64(cmd.ExecuteScalar(), System.Globalization.CultureInfo.InvariantCulture) != 0;
        }

        /// <summary>The alternate text versions of a book, best first (needs the version tables;
        /// GetBookVersions checks).</summary>
        internal List<BookVersionRow> ReadBookVersions(int bookId)
        {
            var list = new List<BookVersionRow>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetBookVersions;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                list.Add(new BookVersionRow
                {
                    Id = r.GetInt32(0),
                    VersionTitle = r.IsDBNull(1) ? "" : r.GetString(1),
                    HeVersionTitle = r.IsDBNull(2) ? null : r.GetString(2),
                    VersionSource = r.IsDBNull(3) ? null : r.GetString(3),
                    VersionNotes = r.IsDBNull(4) ? null : r.GetString(4),
                    HeVersionNotes = r.IsDBNull(5) ? null : r.GetString(5),
                });
            }
            return list;
        }

        /// <summary>The upstream source a book came from, for crediting a report.</summary>
        public List<BookSourceNameRow> GetBookSourceName(int bookId)
        {
            var list = new List<BookSourceNameRow>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetBookSourceName;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add(new BookSourceNameRow { SourceName = r.IsDBNull(0) ? "" : r.GetString(0) });
            return list;
        }

        /// <summary>
        /// Everything the library records about a book, for the book view's info popover.
        /// Null when the book does not exist. The optional lists are read only when
        /// <paramref name="lists"/> says their tables exist (GetBookMetadata decides).
        /// </summary>
        internal BookMetadataRow? ReadBookMetadata(int bookId, BookMetadataLists lists)
        {
            using var conn = Open();
            var schema = SchemaOf(conn);

            BookMetadataRow? metadata = null;
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = SeforimDbSqlStrings.GetBookMetadata(schema.BookHasHeDesc, schema.BookHasCollectiveTitleHe);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                using var r = cmd.ExecuteReader();
                if (r.Read())
                {
                    metadata = new BookMetadataRow
                    {
                        Title = r.IsDBNull(0) ? "" : r.GetString(0),
                        HeRef = ReadTextOrNull(r, 1),
                        ShortDescription = ReadTextOrNull(r, 2),
                        Description = ReadTextOrNull(r, 3),
                        CollectiveTitle = ReadTextOrNull(r, 4),
                        CategoryTitle = ReadTextOrNull(r, 5),
                        SourceName = ReadTextOrNull(r, 6),
                    };
                }
            }
            if (metadata == null) return null;

            if ((lists & BookMetadataLists.Authors) != 0)
                metadata.Authors = ReadBookTextList(conn, SeforimDbSqlStrings.GetBookMetadataAuthors, bookId);
            if ((lists & BookMetadataLists.PublicationPlaces) != 0)
                metadata.PublicationPlaces = ReadBookTextList(conn, SeforimDbSqlStrings.GetBookMetadataPublicationPlaces, bookId);
            if ((lists & BookMetadataLists.PublicationDates) != 0)
                metadata.PublicationDates = ReadBookTextList(conn, SeforimDbSqlStrings.GetBookMetadataPublicationDates, bookId);
            if ((lists & BookMetadataLists.Topics) != 0)
                metadata.Topics = ReadBookTextList(conn, SeforimDbSqlStrings.GetBookMetadataTopics, bookId);

            if ((lists & BookMetadataLists.LicensesFromVersions) != 0)
            {
                metadata.Licenses = ReadBookTextList(conn, SeforimDbSqlStrings.GetBookMetadataLicensesFromVersions, bookId);
                metadata.EditionSources = ReadBookTextList(conn, SeforimDbSqlStrings.GetBookMetadataEditionSourcesFromVersions, bookId);
            }
            else if ((lists & BookMetadataLists.LicensesFromEditions) != 0)
            {
                metadata.Licenses = ReadBookTextList(conn, SeforimDbSqlStrings.GetBookMetadataLicensesFromEditions, bookId);
                metadata.EditionSources = ReadBookTextList(conn, SeforimDbSqlStrings.GetBookMetadataEditionSourcesFromEditions, bookId);
            }

            return metadata;
        }

        /// <summary>A trimmed text column, or null when it is NULL or blank.</summary>
        private static string? ReadTextOrNull(SqliteDataReader reader, int ordinal)
        {
            if (reader.IsDBNull(ordinal)) return null;
            var text = Convert.ToString(reader.GetValue(ordinal))?.Trim();
            return string.IsNullOrEmpty(text) ? null : text;
        }

        /// <summary>
        /// Runs a one-column, @bookId-parameterised query and returns its non-blank values,
        /// de-duplicated in reading order.
        /// </summary>
        private static List<string> ReadBookTextList(SqliteConnection conn, string sql, int bookId)
        {
            var list = new List<string>();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = sql;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                var text = ReadTextOrNull(r, 0);
                if (text != null && !list.Contains(text)) list.Add(text);
            }
            return list;
        }

        /// <summary>The library build number rows (needs schema_meta; GetLibraryDbVersion checks).</summary>
        internal List<SchemaMetaValueRow> ReadLibraryDbVersion()
        {
            var list = new List<SchemaMetaValueRow>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetLibraryDbVersion;
            using var r = cmd.ExecuteReader();
            while (r.Read())
                list.Add(new SchemaMetaValueRow { Value = r.IsDBNull(0) ? "" : r.GetString(0) });
            return list;
        }

        /// <summary>One line's canonical reference and stored text, so a reported mistake can be
        /// checked against what the library actually holds.</summary>
        public List<LineRefRow> GetLineRefAndContent(int bookId, int lineIndex)
        {
            var list = new List<LineRefRow>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            using var codec = CodecFor(conn);
            cmd.CommandText = SeforimDbSqlStrings.GetLineRefAndContent(SchemaOf(conn));
            cmd.Parameters.AddWithValue("@bookId", bookId);
            cmd.Parameters.AddWithValue("@lineIndex", lineIndex);
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                list.Add(new LineRefRow
                {
                    Id = r.GetInt32(0),
                    LineIndex = r.IsDBNull(1) ? 0 : r.GetInt32(1),
                    HeRef = r.IsDBNull(2) ? null : r.GetString(2),
                    Content = codec.DecodeColumnOrEmpty(r, 3),
                });
            }
            return list;
        }

        /// <summary>Binds a list of ints to @{prefix}0..@{prefix}N-1 (for dynamic IN clauses).</summary>
        /// <summary>Binds SeforimDbSqlStrings.BookLineRangeIds: [fromIndex, toIndex) of bookId.</summary>
        private static void BindBookLineRange(SqliteCommand cmd, int bookId, int fromIndex, int toIndex)
        {
            cmd.Parameters.AddWithValue("@rangeBookId", bookId);
            cmd.Parameters.AddWithValue("@rangeFrom", fromIndex);
            cmd.Parameters.AddWithValue("@rangeTo", toIndex);
        }

        private static void BindList(SqliteCommand cmd, string prefix, List<int> values)
        {
            for (int i = 0; i < values.Count; i++) cmd.Parameters.AddWithValue("@" + prefix + i, values[i]);
        }

        private static void BindList(SqliteCommand cmd, string prefix, List<long> values)
        {
            for (int i = 0; i < values.Count; i++) cmd.Parameters.AddWithValue("@" + prefix + i, values[i]);
        }

        // ── Schema probes (tables and columns differ across seforim-DB schema versions) ──────

        /// <summary>The probed shape of the open library (SeforimDbSchema caches it per file).</summary>
        internal SeforimDbSchema ReadSchema()
        {
            using var conn = Open();
            return SchemaOf(conn);
        }

        /// <summary>True if the database has a table with this name (SeforimDbSchema's probe).</summary>
        internal static bool ReadTableExists(System.Data.Common.DbConnection connection, string tableName)
        {
            using var command = connection.CreateCommand();
            command.CommandText = SeforimDbSqlStrings.TableExistsByDollarName;
            var parameter = command.CreateParameter();
            parameter.ParameterName = "$name";
            parameter.Value = tableName;
            command.Parameters.Add(parameter);
            return command.ExecuteScalar() != null;
        }

        /// <summary>True if the named table has a column with this name (SeforimDbSchema's probe).</summary>
        internal static bool ReadColumnExists(System.Data.Common.DbConnection connection, string tableName, string columnName)
        {
            using var command = connection.CreateCommand();
            command.CommandText = SeforimDbSqlStrings.TableInfo(tableName);
            using var reader = command.ExecuteReader();
            while (reader.Read())
                if (string.Equals(reader.GetString(1), columnName, StringComparison.Ordinal)) return true;
            return false;
        }

        /// <summary>Every non-NULL row of zstd_dict (the caller checks the table exists).</summary>
        internal static List<byte[]> ReadZstdDictionaries(System.Data.Common.DbConnection connection)
        {
            var dictionaries = new List<byte[]>();
            using var command = connection.CreateCommand();
            command.CommandText = SeforimDbSqlStrings.ZstdDictionaries;
            using var reader = command.ExecuteReader();
            while (reader.Read())
            {
                if (reader.IsDBNull(0)) continue;
                dictionaries.Add((byte[])reader.GetValue(0));
            }
            return dictionaries;
        }

        /// <summary>max(line.id), max(book.id), max(line_note.lineId), min/max(line_note.noteIndex);
        /// null for an empty table. Call only when line_note exists.</summary>
        private static (long? MaxLineId, long? MaxBookId, long? MaxNoteLineId, long? MinNoteIndex, long? MaxNoteIndex) ReadNoteIdMaxima(SqliteConnection connection)
        {
            using var command = connection.CreateCommand();
            command.CommandText = SeforimDbSqlStrings.NoteIdMaxima;
            using var r = command.ExecuteReader();
            r.Read();
            long? At(int i) => r.IsDBNull(i) ? null : r.GetInt64(i);
            return (At(0), At(1), At(2), At(3), At(4));
        }

        // ── Content fingerprint (SeforimDbContentFingerprint) ───────────────────────────

        /// <summary>The raw values the content fingerprint is made of, read on a probe connection
        /// (read-only, unpooled, no pragmas). Throws what the open or the reads throw.</summary>
        internal sealed class ContentFingerprintParts
        {
            public object? SchemaVersion;
            public (long Min, long Max) LineIds;
            public (long Min, long Max) BookIds;
            /// <summary>The last line's STORED content length (compressed size on schema 6), or null/DBNull.</summary>
            public object? LastLineStoredLength;
            /// <summary>schema_meta.db_version, or null when the table or the row is absent.</summary>
            public string? DbVersion;
        }

        internal static ContentFingerprintParts ReadContentFingerprintParts(string databasePath)
        {
            var parts = new ContentFingerprintParts();
            using var connection = SqliteConnectionFactory.OpenCorpusProbe(databasePath);
            using var command = connection.CreateCommand();

            command.CommandText = SeforimDbSqlStrings.PragmaSchemaVersion;
            parts.SchemaVersion = command.ExecuteScalar();

            // Cached per file (path + size + write time), so a fingerprint does not re-probe.
            var schema = SeforimDbSchema.ForDatabase(connection, databasePath);
            parts.LineIds = ReadIdRange(command, "line");
            parts.BookIds = ReadIdRange(command, "book");

            command.Parameters.Clear();
            command.CommandText = SeforimDbSqlStrings.StoredLineContentLength(schema.HasSplitLineContent);
            command.Parameters.AddWithValue("$id", parts.LineIds.Max);
            parts.LastLineStoredLength = command.ExecuteScalar();

            command.Parameters.Clear();
            if (schema.HasSchemaMeta)
            {
                command.CommandText = SeforimDbSqlStrings.SchemaMetaDbVersion;
                parts.DbVersion = command.ExecuteScalar()?.ToString();
            }
            return parts;
        }

        private static (long Min, long Max) ReadIdRange(SqliteCommand command, string table)
        {
            command.Parameters.Clear();
            command.CommandText = SeforimDbSqlStrings.IdRange(table);
            using var reader = command.ExecuteReader();
            if (reader.Read() && !reader.IsDBNull(0)) return (reader.GetInt64(0), reader.GetInt64(1));
            return (0, 0);
        }

        // ── Talmud Bavli PDFs (TalmudBavliPdfLocator) ───────────────────────────────────

        /// <summary>The book's title and each folder of its chain, root first, one row per folder
        /// (none when the book is missing). Opened with the corpus read policy.</summary>
        internal static List<(string? BookTitle, string? FolderTitle)> ReadBookTitleWithFolderChain(string databasePath, int bookId)
        {
            var rows = new List<(string?, string?)>();
            using var connection = SqliteConnectionFactory.OpenCorpusRead(databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = SeforimDbSqlStrings.BookTitleWithFolderChainRootFirst;
            command.Parameters.AddWithValue("@b", bookId);
            using var reader = command.ExecuteReader();
            while (reader.Read())
                rows.Add((reader.IsDBNull(0) ? null : reader.GetString(0), reader.IsDBNull(1) ? null : reader.GetString(1)));
            return rows;
        }

        /// <summary>Whether the library has a book of exactly this title. Opened with the corpus read policy.</summary>
        internal static bool HasBookTitled(string databasePath, string title)
        {
            using var connection = SqliteConnectionFactory.OpenCorpusRead(databasePath);
            using var command = connection.CreateCommand();
            command.CommandText = SeforimDbSqlStrings.GetBookIdByExactTitle;
            command.Parameters.AddWithValue("@title", title);
            using var reader = command.ExecuteReader();
            return reader.Read();
        }

        // ── Line anchors (SeforimDbLineAnchorLookup.cs) ──────────────────────────────────

        /// <summary>The lines of bookId in [fromIndex, toIndex], in index order, streamed: (lineIndex
        /// - 0 when NULL -, decoded text). Rows are read only as the caller asks for them, so a
        /// caller that stops early reads no further (the connection closes with the enumerator).</summary>
        internal IEnumerable<(int LineIndex, string Content)> ReadLinesInIndexRange(int bookId, int fromIndex, int toIndex)
        {
            using var conn = Open();
            using var codec = CodecFor(conn);
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetLinesInIndexRange(SchemaOf(conn));
            cmd.Parameters.AddWithValue("@bookId", bookId);
            cmd.Parameters.AddWithValue("@from", fromIndex);
            cmd.Parameters.AddWithValue("@to", toIndex);
            using var r = cmd.ExecuteReader();
            while (r.Read())
                yield return (r.IsDBNull(1) ? 0 : r.GetInt32(1), codec.DecodeColumnOrEmpty(r, 2));
        }

        /// <summary>The first lineIndex of bookId whose heRef ends with <paramref name="suffix"/>
        /// (substr, exact), or null.</summary>
        internal int? ReadLineIndexByHeRefSuffix(int bookId, string suffix)
        {
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.FindLineByHeRefSuffix;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            cmd.Parameters.AddWithValue("@suffix", suffix);
            var found = cmd.ExecuteScalar();
            return found is null or DBNull ? null : Convert.ToInt32(found);
        }

        // ── Related books / commentary filter: rows on an open connection ─────────────────

        /// <summary>Connection type ids and names (a handful of rows).</summary>
        internal static Dictionary<int, string> ReadConnectionTypeNames(SqliteConnection conn)
        {
            var names = new Dictionary<int, string>();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.ConnectionTypeNames;
            using var r = cmd.ExecuteReader();
            while (r.Read()) names[r.GetInt32(0)] = r.GetString(1);
            return names;
        }

        /// <summary>What depends on a book, one row per (book, type) in first-stored order
        /// (SeforimDbSqlStrings.StaticForwardBooks), then the catalogue commentaries as COMMENTARY
        /// rows (none when the library has no COMMENTARY type).</summary>
        private static List<(int, int)> ReadStaticForward(SqliteConnection conn, int bookId, List<int> typeIds, bool stored = false, string storedSchema = "companion")
        {
            var rows = new List<(int, int)>();
            if (typeIds.Count == 0) return rows;
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = stored ? SeforimDbSqlStrings.StoredStaticForwardBooks(typeIds.Count, storedSchema) : SeforimDbSqlStrings.StaticForwardBooks(typeIds.Count);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                BindList(cmd, "c", typeIds);
                using var r = cmd.ExecuteReader();
                while (r.Read()) rows.Add((r.GetInt32(0), r.GetInt32(1)));
            }

            using var typeCmd = conn.CreateCommand();
            typeCmd.CommandText = SeforimDbSqlStrings.CommentaryConnectionTypeId;
            if (typeCmd.ExecuteScalar() is not long commentaryTypeId) return rows;
            using var catalogCmd = conn.CreateCommand();
            catalogCmd.CommandText = stored ? SeforimDbSqlStrings.StoredLinkedCatalogCommentaryBooks(storedSchema) : SeforimDbSqlStrings.GetLinkedCatalogCommentaryBooks;
            catalogCmd.Parameters.AddWithValue("@bookId", bookId);
            using var cr = catalogCmd.ExecuteReader();
            while (cr.Read()) rows.Add((cr.GetInt32(0), (int)commentaryTypeId));
            return rows;
        }

        /// <summary>GetReverseBooks' rows (same SQL, same order) on an open connection.</summary>
        private static List<int> ReadReverseBooks(SqliteConnection conn, SeforimDbSchema schema, int bookId, List<int> typeIds)
        {
            var rows = new List<int>();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetReverseBooks(schema, typeIds.Count);
            cmd.Parameters.AddWithValue("@bookId", bookId);
            BindList(cmd, "c", typeIds);
            using var r = cmd.ExecuteReader();
            while (r.Read()) rows.Add(r.GetInt32(0));
            return rows;
        }

        // ── External links of an extra library (SeforimDbLibraryLinks.cs): calls only ──────────

        /// <summary>The distinct connection types of the external links of one book.</summary>
        internal List<string> ReadExternalLinkTypesOfBook(int bookId)
        {
            var types = new List<string>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.ExternalLinkTypesOfBook;
            cmd.Parameters.AddWithValue("@bookId", bookId);
            using var r = cmd.ExecuteReader();
            while (r.Read()) if (!r.IsDBNull(0)) types.Add(r.GetString(0));
            return types;
        }

        /// <summary>Every book's id and title, by id.</summary>
        internal List<(int Id, string Title)> ReadAllBookTitles()
        {
            var books = new List<(int, string)>();
            using var conn = Open();
            using var cmd = conn.CreateCommand();
            cmd.CommandText = SeforimDbSqlStrings.GetAllBookTitles;
            using var r = cmd.ExecuteReader();
            while (r.Read()) books.Add((r.GetInt32(0), r.IsDBNull(1) ? "" : r.GetString(1)));
            return books;
        }

        /// <summary>line index -> line id of the given lines of one book (an index with no line is absent).</summary>
        internal Dictionary<int, long> ReadLineIdsByIndexes(int bookId, IReadOnlyList<int> lineIndexes)
        {
            var ids = new Dictionary<int, long>();
            if (lineIndexes.Count == 0) return ids;
            using var conn = Open();
            foreach (var part in lineIndexes.Distinct().Chunk(900))
            {
                var indexes = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetLineIdsByIndexes(indexes.Count);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                BindList(cmd, "p", indexes);
                using var r = cmd.ExecuteReader();
                while (r.Read()) if (!r.IsDBNull(1)) ids[r.GetInt32(1)] = r.GetInt64(0);
            }
            return ids;
        }

        /// <summary>Book and lineIndex of each line id, 64-bit ids (a library's own ids pass 2^31); an id with no line is absent.</summary>
        internal List<(long LineId, int BookId, int LineIndex)> ReadLinePositions(List<long> lineIds)
        {
            var list = new List<(long, int, int)>(lineIds.Count);
            if (lineIds.Count == 0) return list;
            using var conn = Open();
            foreach (var part in lineIds.Chunk(900))
            {
                var ids = part.ToList();
                using var cmd = conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetLinePositions(ids.Count);
                BindList(cmd, "p", ids);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    list.Add((r.GetInt64(0), r.IsDBNull(1) ? 0 : r.GetInt32(1), r.IsDBNull(2) ? 0 : r.GetInt32(2)));
            }
            return list;
        }

        // ── Read sessions: several reads on ONE open connection, for thinking code ────────

        /// <summary>Opens a read session on this library (closed by Dispose).</summary>
        internal ReadSession OpenReadSession() => new ReadSession(this, Open(), owns: true);

        /// <summary>
        /// An open connection with the reads the multi-step thinking code (related-books click
        /// target, TOC sections, base texts, the library id map) runs on it. The thinking code
        /// holds this, never the connection; every statement and row read is here.
        /// </summary>
        internal sealed class ReadSession : IDisposable
        {
            private readonly SeforimDbQueries? _owner;
            private readonly SqliteConnection _conn;
            private readonly bool _owns;
            private SeforimDbSchema? _schema;

            internal ReadSession(SeforimDbQueries? owner, SqliteConnection conn, bool owns)
            {
                _owner = owner;
                _conn = conn;
                _owns = owns;
            }

            /// <summary>Reads on a connection opened elsewhere (harness checks); Dispose leaves it open.</summary>
            internal static ReadSession Over(SqliteConnection conn) => new ReadSession(null, conn, owns: false);

            /// <summary>A probe-policy session (read-only, unpooled, no pragmas) on the file at
            /// <paramref name="path"/>, or null when it is missing or cannot be opened.</summary>
            internal static ReadSession? TryOpenProbe(string path)
            {
                if (!File.Exists(path)) return null;
                try { return new ReadSession(null, SqliteConnectionFactory.OpenCorpusProbe(path), owns: true); }
                catch (SqliteException) { return null; }
            }

            /// <summary>The library's shape (probed once per file).</summary>
            internal SeforimDbSchema Schema => _schema ??= _owner != null ? _owner.SchemaOf(_conn) : SeforimDbSchema.Probe(_conn);

            /// <summary>Set by the related-books list when the companion's related-book tables are
            /// current: its book-pair reads then come from them, not from the link table. A pooled
            /// connection opened before the companion file existed gets it attached here.</summary>
            internal bool UseStoredRelatedPairs
            {
                get => _useStoredRelatedPairs;
                set
                {
                    // Tables embedded in the library file itself: always there, nothing to attach.
                    if (StoredRelatedPairsSchema == "main") { _useStoredRelatedPairs = value; return; }
                    if (value && _owner != null && !CompanionAttached(_conn)) _owner.AttachCompanionIfPresent(_conn, _owner.CompanionDatabasePath());
                    _useStoredRelatedPairs = value && CompanionAttached(_conn);
                }
            }
            private bool _useStoredRelatedPairs;

            /// <summary>Where the stored related-book tables are: "companion" (built by this app) or
            /// "main" (written into the library file by its exporter). Set before UseStoredRelatedPairs.</summary>
            internal string StoredRelatedPairsSchema { get; set; } = "companion";

            public void Dispose()
            {
                if (_owns) _conn.Dispose();
            }

            // -- Shared rows ------------------------------------------------------------

            internal Dictionary<int, string> ReadConnectionTypeNames() => SeforimDbQueries.ReadConnectionTypeNames(_conn);

            /// <summary>The root categories (id, title).</summary>
            internal List<(int Id, string Title)> ReadRootCategories()
            {
                var rows = new List<(int, string)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.RootCategories;
                using var r = cmd.ExecuteReader();
                while (r.Read()) rows.Add((r.GetInt32(0), r.GetString(1)));
                return rows;
            }

            /// <summary>The base books under category <paramref name="root"/>, at any depth.</summary>
            internal List<long> ReadBooksOnBase(long baseBookId)
            {
                var ids = new List<long>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.BooksOnBase;
                cmd.Parameters.AddWithValue("@base", baseBookId);
                using var r = cmd.ExecuteReader();
                while (r.Read()) ids.Add(r.GetInt64(0));
                return ids;
            }

            internal List<long> ReadBaseBooksUnderCategory(int root)
            {
                var ids = new List<long>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.BaseBooksUnderCategory;
                cmd.Parameters.AddWithValue("@root", root);
                using var r = cmd.ExecuteReader();
                while (r.Read()) ids.Add(r.GetInt64(0));
                return ids;
            }

            internal BookFactsData ReadBookFactsData(IReadOnlyCollection<int> bookIds, bool withTreeOrders) => _owner!.ReadBookFactsData(_conn, bookIds, withTreeOrders);

            internal List<(int TargetBookId, int TypeId)> ReadStaticForward(int bookId, List<int> typeIds) =>
                SeforimDbQueries.ReadStaticForward(_conn, bookId, typeIds, UseStoredRelatedPairs, StoredRelatedPairsSchema);

            /// <summary>SeforimDbSqlStrings.ParallelWorkBooks: (book, RELATED link count), most first.</summary>
            internal List<(int BookId, int LinkCount)> ReadParallelWorkBooks(int bookId)
            {
                var rows = new List<(int, int)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = UseStoredRelatedPairs ? SeforimDbSqlStrings.StoredParallelWorkBooks(StoredRelatedPairsSchema) : SeforimDbSqlStrings.ParallelWorkBooks;
                cmd.Parameters.AddWithValue("@bookId", bookId);
                using var r = cmd.ExecuteReader();
                while (r.Read()) rows.Add((r.GetInt32(0), r.GetInt32(1)));
                return rows;
            }

            internal List<StaticFilterRow> ReadStaticFilterBooks(int bookId, List<int> typeIds) =>
                SeforimDbQueries.ReadStaticFilterBooks(_conn, bookId, typeIds);

            internal List<int> ReadReverseBooks(int bookId, List<int> typeIds) =>
                SeforimDbQueries.ReadReverseBooks(_conn, Schema, bookId, typeIds);

            // -- Related-books click target -----------------------------------------------

            internal int? ReadLineIdAt(int bookId, int lineIndex)
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.RelatedLineIdAt;
                cmd.Parameters.AddWithValue("@b", bookId);
                cmd.Parameters.AddWithValue("@i", lineIndex);
                return cmd.ExecuteScalar() is long id ? (int)id : null;
            }

            /// <summary>Base-text links (stored base -> this book) of fromBookId's lines in [lo, hi]
            /// from baseBookId; <paramref name="undeclaredOk"/> false = declared links only.</summary>
            internal List<(int ProbeLineIndex, int SourceLineId, int SourceLineIndex, int TypeId, long LinkId)> ReadBaseLinksNear(
                int fromBookId, int lo, int hi, int baseBookId, List<int> typeIds, bool undeclaredOk)
            {
                var rows = new List<(int, int, int, int, long)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.RelatedBaseLinksNear(Schema, typeIds.Count, undeclaredOk);
                cmd.Parameters.AddWithValue("@from", fromBookId);
                cmd.Parameters.AddWithValue("@lo", lo);
                cmd.Parameters.AddWithValue("@hi", hi);
                cmd.Parameters.AddWithValue("@base", baseBookId);
                for (int i = 0; i < typeIds.Count; i++) cmd.Parameters.AddWithValue("@c" + i, typeIds[i]);
                using var r = cmd.ExecuteReader();
                while (r.Read()) rows.Add((r.GetInt32(0), r.GetInt32(1), r.GetInt32(2), r.GetInt32(3), r.GetInt64(4)));
                return rows;
            }

            /// <summary>Every link target of a source line in a target book: (line id, lineIndex - 0 when NULL, reference, link type name).</summary>
            internal List<(int LineId, int LineIndex, string? HeRef, string? TypeName)> ReadLinkTargets(int sourceLineId, int targetBookId)
            {
                var list = new List<(int, int, string?, string?)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.RelatedLinkTargets;
                cmd.Parameters.AddWithValue("@sourceLineId", sourceLineId);
                cmd.Parameters.AddWithValue("@targetBookId", targetBookId);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    list.Add((r.GetInt32(0), r.IsDBNull(1) ? 0 : r.GetInt32(1), r.IsDBNull(2) ? null : r.GetString(2), r.IsDBNull(3) ? null : r.GetString(3)));
                return list;
            }

            internal string? ReadLineHeRef(int lineId)
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.RelatedLineHeRef;
                cmd.Parameters.AddWithValue("@id", lineId);
                return cmd.ExecuteScalar() as string;
            }

            /// <summary>Lines walked near the reader's place before the nearest linked line is looked up
            /// from the target's links instead (a target linked from only part of a long book: the walk
            /// would pass most of the book, 9 s on a 285k-line tractate).</summary>
            private const int NearestLinkedLineWalkWindow = 2000;

            internal int? ReadNearestLinkedLineId(int fromBookId, int targetBookId, int lineIndex, bool ahead)
            {
                // The walk near the reader first (the usual answer, a few index probes), then the
                // target's own links - the same nearest line either way.
                using (var near = _conn.CreateCommand())
                {
                    near.CommandText = SeforimDbSqlStrings.RelatedNearestLinkedLine(ahead, windowed: true);
                    near.Parameters.AddWithValue("@fromBookId", fromBookId);
                    near.Parameters.AddWithValue("@targetBookId", targetBookId);
                    near.Parameters.AddWithValue("@lineIndex", lineIndex);
                    near.Parameters.AddWithValue("@window", NearestLinkedLineWalkWindow);
                    if (near.ExecuteScalar() is long found) return (int)found;
                }
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.RelatedNearestLinkedLineByLinks(ahead);
                cmd.Parameters.AddWithValue("@fromBookId", fromBookId);
                cmd.Parameters.AddWithValue("@targetBookId", targetBookId);
                cmd.Parameters.AddWithValue("@lineIndex", lineIndex);
                return cmd.ExecuteScalar() is long id ? (int)id : null;
            }

            /// <summary>The ids of <paramref name="count"/> lines of bookId from position <paramref name="offset"/>.</summary>
            internal List<int> ReadLineIdsByPosition(int bookId, int count, int offset)
            {
                var ids = new List<int>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.RelatedLineIdsByPosition;
                cmd.Parameters.AddWithValue("@b", bookId);
                cmd.Parameters.AddWithValue("@n", count);
                cmd.Parameters.AddWithValue("@o", offset);
                using var rd = cmd.ExecuteReader();
                while (rd.Read()) ids.Add(rd.GetInt32(0));
                return ids;
            }

            /// <summary>The source lineIndex of every link from readerBookId INTO the given lines.</summary>
            internal List<int> ReadReverseLinkSourceLineIndexes(List<int> lineIds, List<int> typeIds, int readerBookId, bool undeclaredOk)
            {
                var indexes = new List<int>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.RelatedReverseLinksIntoLines(
                    Schema, string.Join(",", lineIds), string.Join(",", typeIds), undeclaredOk);
                cmd.Parameters.AddWithValue("@reader", readerBookId);
                using var rd = cmd.ExecuteReader();
                while (rd.Read()) indexes.Add(rd.GetInt32(0));
                return indexes;
            }

            /// <summary>The given lines' links into readerBookId: (source line id, type id, target lineIndex).</summary>
            internal List<(int SourceLineId, int TypeId, int LineIndex)> ReadForwardLinksIntoBook(List<int> lineIds, int readerBookId)
            {
                var rows = new List<(int, int, int)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.RelatedForwardLinksIntoBook(string.Join(",", lineIds));
                cmd.Parameters.AddWithValue("@reader", readerBookId);
                using var rd = cmd.ExecuteReader();
                while (rd.Read()) rows.Add((rd.GetInt32(0), rd.GetInt32(1), rd.GetInt32(2)));
                return rows;
            }

            // -- TOC sections ------------------------------------------------------------

            internal int? ReadSeifimStructureIdOfBook(int bookId)
            {
                using var probe = _conn.CreateCommand();
                probe.CommandText = SeforimDbSqlStrings.TocSectionSeifimStructureId;
                probe.Parameters.AddWithValue("@b", bookId);
                return probe.ExecuteScalar() is long id ? (int)id : null;
            }

            /// <summary>Lean rows of a main TOC (<paramref name="key"/> = bookId) or an alt structure
            /// (<paramref name="alt"/>, key = structureId).</summary>
            internal List<TocLeanRow> ReadTocLeanRows(bool alt, int key)
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.TocSectionLeanRows(alt);
                cmd.Parameters.AddWithValue("@k", key);
                using var r = cmd.ExecuteReader();
                var list = new List<TocLeanRow>();
                while (r.Read())
                    list.Add(new TocLeanRow
                    {
                        Id = r.GetInt32(0),
                        ParentId = r.IsDBNull(1) ? null : r.GetInt32(1),
                        LineId = r.IsDBNull(2) ? null : r.GetInt32(2),
                        TextId = r.GetInt32(3),
                        HasChildren = r.GetInt32(4),
                        Level = r.GetInt32(5),
                        LineIndex = r.IsDBNull(6) ? null : r.GetInt32(6),
                    });
                return list;
            }

            private static TocEntrySectionRow EntryRow(SqliteDataReader r) => new(
                r.GetInt32(0), r.IsDBNull(1) ? null : r.GetInt32(1), r.GetInt32(2), r.IsDBNull(3) ? null : r.GetInt32(3), r.GetString(4));

            private static TocSeifRow SeifRow(SqliteDataReader r) => new(
                r.GetInt32(0), r.GetInt32(1), r.IsDBNull(2) ? null : r.GetInt32(2), r.GetString(3));

            /// <summary>Runs a TOC-section statement bound with @b, @s (and one more when given).</summary>
            private List<T> ReadTocRows<T>(string sql, int bookId, int structureId, Func<SqliteDataReader, T> map, string? name = null, object? value = null)
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = sql;
                cmd.Parameters.AddWithValue("@b", bookId);
                cmd.Parameters.AddWithValue("@s", structureId);
                if (name != null) cmd.Parameters.AddWithValue(name, value);
                using var r = cmd.ExecuteReader();
                var list = new List<T>();
                while (r.Read()) list.Add(map(r));
                return list;
            }

            internal List<TocEntrySectionRow> ReadTocEntriesAtHeading(bool alt, int bookId, int structureId, int lineIndex) =>
                ReadTocRows(SeforimDbSqlStrings.TocSectionEntriesAtHeading(alt), bookId, structureId, EntryRow, "@L", lineIndex);

            internal List<TocSeifRow> ReadTocSeifsAtHeading(int bookId, int structureId, int lineIndex) =>
                ReadTocRows(SeforimDbSqlStrings.TocSectionSeifsAtHeading, bookId, structureId, SeifRow, "@L", lineIndex);

            internal List<TocEntrySectionRow> ReadTocEntryById(bool alt, int bookId, int structureId, int id) =>
                ReadTocRows(SeforimDbSqlStrings.TocSectionEntryById(alt), bookId, structureId, EntryRow, "@id", id);

            internal List<TocEntrySectionRow> ReadTocEntriesByIds(bool alt, int bookId, int structureId, IReadOnlyCollection<int> ids) =>
                ReadTocRows(SeforimDbSqlStrings.TocSectionEntriesByIds(alt, string.Join(",", ids)), bookId, structureId, EntryRow);

            internal List<TocSeifRow> ReadTocSeifById(int bookId, int structureId, int seifId) =>
                ReadTocRows(SeforimDbSqlStrings.TocSectionSeifById, bookId, structureId, SeifRow, "@id", seifId);

            internal List<TocEntrySectionRow> ReadTocEntriesByTextIds(bool alt, int bookId, int structureId, List<int> textIds) =>
                ReadTocRows(SeforimDbSqlStrings.TocSectionEntriesByTextIds(alt, string.Join(",", textIds)), bookId, structureId, EntryRow);

            internal List<TocSeifRow> ReadTocSeifsByTextIds(int bookId, int structureId, List<int> textIds) =>
                ReadTocRows(SeforimDbSqlStrings.TocSectionSeifsByTextIds(string.Join(",", textIds)), bookId, structureId, SeifRow);

            internal int? ReadTocEarliestDescendantLineIndex(bool alt, int entryId)
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.TocSectionEarliestDescendantLine(alt);
                cmd.Parameters.AddWithValue("@id", entryId);
                return cmd.ExecuteScalar() is long min ? (int)min : null;
            }

            internal int? ReadTocNextHeadingLineIndex(bool alt, int bookId, int structureId, int start, int level)
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.TocSectionNextHeadingLine(alt);
                cmd.Parameters.AddWithValue("@b", bookId);
                cmd.Parameters.AddWithValue("@s", structureId);
                cmd.Parameters.AddWithValue("@start", start);
                cmd.Parameters.AddWithValue("@level", level);
                return cmd.ExecuteScalar() is long next ? (int)next : null;
            }

            /// <summary>The merged seifs after <paramref name="start"/> (before <paramref name="end"/>
            /// when given) in line order, streamed: (simanId, lineIndex). Rows are read only as the
            /// caller asks for them, so a caller that stops early reads no further.</summary>
            internal IEnumerable<(int SimanId, int LineIndex)> ReadSeifStartsAfter(int bookId, int structureId, int start, int? end)
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.TocSectionSeifStartsAfter(end != null);
                cmd.Parameters.AddWithValue("@b", bookId);
                cmd.Parameters.AddWithValue("@s", structureId);
                cmd.Parameters.AddWithValue("@start", start);
                if (end != null) cmd.Parameters.AddWithValue("@end", end.Value);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    yield return (r.GetInt32(0), r.GetInt32(1));
            }

            /// <summary>The book's alt structures as stored: (id, key - "" when NULL).</summary>
            internal List<(int Id, string Key)> ReadAltTocStructureKeys(int bookId)
            {
                var list = new List<(int, string)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.GetAltTocStructures;
                cmd.Parameters.AddWithValue("@bookId", bookId);
                using var r = cmd.ExecuteReader();
                while (r.Read()) list.Add((r.GetInt32(0), r.IsDBNull(1) ? "" : r.GetString(1)));
                return list;
            }

            /// <summary>tocText rows equal to <paramref name="label"/> or inside one of <paramref name="ranges"/>.</summary>
            internal List<(int Id, string Text)> ReadTocTextsByLabel(string label, IReadOnlyList<(string Lo, string Hi)> ranges)
            {
                using var cmd = _conn.CreateCommand();
                cmd.Parameters.AddWithValue("@label", label);
                return ReadTocTexts(cmd, SeforimDbSqlStrings.TocTextsByLabel(ranges.Count), ranges);
            }

            /// <summary>tocText rows that are empty or inside one of <paramref name="ranges"/>.</summary>
            internal List<(int Id, string Text)> ReadTocTextsEmptyOrInRanges(IReadOnlyList<(string Lo, string Hi)> ranges)
            {
                using var cmd = _conn.CreateCommand();
                return ReadTocTexts(cmd, SeforimDbSqlStrings.TocTextsEmptyOrInRanges(ranges.Count), ranges);
            }

            private static List<(int, string)> ReadTocTexts(SqliteCommand cmd, string sql, IReadOnlyList<(string Lo, string Hi)> ranges)
            {
                for (int i = 0; i < ranges.Count; i++)
                {
                    cmd.Parameters.AddWithValue("@lo" + i, ranges[i].Lo);
                    cmd.Parameters.AddWithValue("@hi" + i, ranges[i].Hi);
                }
                cmd.CommandText = sql;
                using var r = cmd.ExecuteReader();
                var list = new List<(int, string)>();
                while (r.Read()) list.Add((r.GetInt32(0), r.GetString(1)));
                return list;
            }

            // -- Base texts --------------------------------------------------------------

            /// <summary>book_base_text rows (bookId, baseBookId) of the given books, self rows left out.</summary>
            internal List<(int BookId, int BaseBookId)> ReadBookBaseTextRows(IEnumerable<int> bookIds)
            {
                var rows = new List<(int, int)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.BookBaseTextRows(string.Join(",", bookIds));
                using var r = cmd.ExecuteReader();
                while (r.Read()) rows.Add((r.GetInt32(0), r.GetInt32(1)));
                return rows;
            }

            /// <summary>Per (target, source) book pair with a DECLARED base link: the highest flag.</summary>
            internal List<(int TargetBookId, int SourceBookId, long MaxDeclared)> ReadDeclaredBaseLinkBooks(List<int> bookIds, List<int> typeIds)
            {
                var rows = new List<(int, int, long)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = UseStoredRelatedPairs
                    ? SeforimDbSqlStrings.StoredDeclaredBaseLinkBooks(string.Join(",", bookIds), string.Join(",", typeIds), StoredRelatedPairsSchema)
                    : SeforimDbSqlStrings.DeclaredBaseLinkBooks(Schema, string.Join(",", bookIds), string.Join(",", typeIds));
                using var r = cmd.ExecuteReader();
                while (r.Read()) rows.Add((r.GetInt32(0), r.GetInt32(1), r.GetInt64(2)));
                return rows;
            }

            /// <summary>Per other book with dependant-type links into this one (declared or not): how many.</summary>
            internal List<(int SourceBookId, long Count)> ReadDependantLinkCountsInto(int bookId, List<int> typeIds)
            {
                var rows = new List<(int, long)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = UseStoredRelatedPairs
                    ? SeforimDbSqlStrings.StoredDependantLinkCountsInto(typeIds.Count, StoredRelatedPairsSchema)
                    : SeforimDbSqlStrings.DependantLinkCountsInto(typeIds.Count);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                for (int i = 0; i < typeIds.Count; i++) cmd.Parameters.AddWithValue("@c" + i, typeIds[i]);
                using var r = cmd.ExecuteReader();
                while (r.Read()) rows.Add((r.GetInt32(0), r.GetInt64(1)));
                return rows;
            }

            /// <summary>The books whose book_base_text row names one of the given bases, by id.</summary>
            internal List<int> ReadBooksBasedOn(IReadOnlyCollection<int> baseBookIds)
            {
                var list = new List<int>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.BooksBasedOn(string.Join(",", baseBookIds));
                using var r = cmd.ExecuteReader();
                while (r.Read()) list.Add(r.GetInt32(0));
                return list;
            }

            /// <summary>Per (target, source) pair: distinct target lines linked, and those by declared links.</summary>
            internal List<(int TargetBookId, int SourceBookId, long Count, long DeclaredCount)> ReadBaseCoverageCounts(
                List<int> targetBookIds, List<int> sourceBookIds, List<int> typeIds)
            {
                var rows = new List<(int, int, long, long)>();
                using var cmd = _conn.CreateCommand();
                // The stored coverage is over the dependant types, the only set this is called with.
                cmd.CommandText = UseStoredRelatedPairs
                    ? SeforimDbSqlStrings.StoredBaseCoverageCounts(string.Join(",", targetBookIds), string.Join(",", sourceBookIds), StoredRelatedPairsSchema)
                    : SeforimDbSqlStrings.BaseCoverageCounts(Schema,
                        string.Join(",", targetBookIds), string.Join(",", sourceBookIds), string.Join(",", typeIds));
                using var r = cmd.ExecuteReader();
                while (r.Read()) rows.Add((r.GetInt32(0), r.GetInt32(1), r.GetInt64(2), r.GetInt64(3)));
                return rows;
            }

            /// <summary>isBaseBook (0 when NULL), orderIndex (0 when NULL) and corpus (the level-0
            /// ancestor category) of the given books.</summary>
            internal List<(int Id, int IsBaseBook, int OrderIndex, long? Corpus)> ReadBaseTextBookFacts(List<int> bookIds)
            {
                var rows = new List<(int, int, int, long?)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.BaseTextBookFacts(bookIds.Count);
                for (int i = 0; i < bookIds.Count; i++) cmd.Parameters.AddWithValue("@b" + i, bookIds[i]);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    rows.Add((r.GetInt32(0), r.IsDBNull(1) ? 0 : r.GetInt32(1), r.IsDBNull(2) ? 0 : r.GetInt32(2), r.IsDBNull(3) ? null : r.GetInt64(3)));
                return rows;
            }

            // -- Library id map ------------------------------------------------------------

            private object? Scalar(string sql, object a, object? b)
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = sql;
                cmd.Parameters.AddWithValue("@a", a);
                if (b is not null) cmd.Parameters.AddWithValue("@b", b);
                object? v = cmd.ExecuteScalar();
                return v is DBNull ? null : v;
            }

            internal long? ReadLineIndexOfLine(long lineId, long bookId) => Scalar(SeforimDbSqlStrings.IdMapLineIndexOfLine, lineId, bookId) as long?;

            internal long? ReadLineIdAtIndex(long bookId, long lineIndex) => Scalar(SeforimDbSqlStrings.IdMapLineIdAt, bookId, lineIndex) as long?;

            /// <summary>(line id, book id, lineIndex) of each given line that exists.</summary>
            internal List<(long LineId, long BookId, long LineIndex)> ReadLinePlaces(IReadOnlyList<long> lineIds)
            {
                var list = new List<(long, long, long)>();
                for (int start = 0; start < lineIds.Count; start += 500)
                {
                    int count = Math.Min(500, lineIds.Count - start);
                    using var cmd = _conn.CreateCommand();
                    cmd.CommandText = SeforimDbSqlStrings.LinePlacesOf(count);
                    for (int i = 0; i < count; i++) cmd.Parameters.AddWithValue("@p" + i, lineIds[start + i]);
                    using var r = cmd.ExecuteReader();
                    while (r.Read()) list.Add((r.GetInt64(0), r.GetInt64(1), r.GetInt64(2)));
                }
                return list;
            }

            internal string? ReadBookTitleById(long bookId)
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.IdMapBookTitle;
                cmd.Parameters.AddWithValue("@a", bookId);
                return cmd.ExecuteScalar() as string;
            }

            internal long ReadBookCountByTitle(string title) => Scalar(SeforimDbSqlStrings.IdMapBookCountByTitle, title, null) as long? ?? 0;

            internal long? ReadBookIdByTitle(string title) => Scalar(SeforimDbSqlStrings.IdMapBookIdByTitle, title, null) as long?;
        }

        // ── Scan sessions (the full-text corpus and the catalog indexer) ─────────────────

        /// <summary>Opens a <see cref="ScanSession"/> on the library at <paramref name="databasePath"/>.
        /// <paramref name="scanTuning"/>: a whole-library pass (the full-text corpus) - a bigger page
        /// cache and in-memory temp store for this connection, put back on dispose.</summary>
        /// <summary>A library file opened for the update path (SeforimLibraryDownload): the patch
        /// applier's writes, the content hash's row reads, the local version. One connection; every
        /// statement from SeforimDbSqlStrings; plain values back. The update rules are the callers'.</summary>
        internal static LibraryFileSession OpenLibraryForPatch(string databasePath) => new LibraryFileSession(SqliteConnectionFactory.OpenBundledWrite(databasePath));

        /// <summary>Read-only, for the version probe and hashing a library that is not being changed.</summary>
        internal static LibraryFileSession OpenLibraryForReading(string databasePath) => new LibraryFileSession(SqliteConnectionFactory.OpenCorpusProbe(databasePath));

        internal sealed class LibraryFileSession : IDisposable
        {
            private readonly SqliteConnection _db;

            internal LibraryFileSession(SqliteConnection connection) => _db = connection;

            public void Dispose() => _db.Dispose();

            private void Execute(string sql)
            {
                using var command = _db.CreateCommand();
                command.CommandText = sql;
                command.CommandTimeout = 0;
                command.ExecuteNonQuery();
            }

            public void ApplyPatchPragmas()
            {
                foreach (string pragma in SeforimDbSqlStrings.PatchPragmas) Execute(pragma);
            }

            /// <summary>A schema_meta value (main or patch), null when absent.</summary>
            public object? ReadSchemaMeta(string key, string schema = "main")
            {
                using var command = _db.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.SchemaMetaValue(schema);
                command.Parameters.AddWithValue("$key", key);
                return command.ExecuteScalar();
            }

            public void AttachPatch(string patchPath)
            {
                using var attach = _db.CreateCommand();
                attach.CommandText = SeforimDbSqlStrings.AttachPatch;
                attach.Parameters.AddWithValue("$path", patchPath);
                attach.ExecuteNonQuery();
            }

            public void DetachPatch() => Execute(SeforimDbSqlStrings.DetachPatch);
            public void BeginImmediate() => Execute(SeforimDbSqlStrings.BeginImmediate);
            public void Commit() => Execute(SeforimDbSqlStrings.Commit);
            public void Rollback() => Execute(SeforimDbSqlStrings.Rollback);
            public void DeferForeignKeys() => Execute(SeforimDbSqlStrings.DeferForeignKeys);

            public bool HasTable(string schema, string name)
            {
                using var command = _db.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.TableExistsIn(schema);
                command.Parameters.AddWithValue("$name", name);
                return command.ExecuteScalar() != null;
            }

            public object? ReadPatchMeta(string key)
            {
                using var command = _db.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.PatchMetaValue;
                command.Parameters.AddWithValue("$key", key);
                return command.ExecuteScalar();
            }

            /// <summary>The patch's migration statements, in version order (SQL the patch ships).</summary>
            public List<string> ReadPatchMigrations()
            {
                var statements = new List<string>();
                using var command = _db.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.PatchMigrations;
                using var reader = command.ExecuteReader();
                while (reader.Read()) statements.Add(reader.GetString(0));
                return statements;
            }

            /// <summary>Runs one of the patch's own migration statements.</summary>
            public void RunPatchMigration(string sql) => Execute(sql);

            public List<string> ReadPatchTableColumns(string patchTable) => ReadColumnNames(SeforimDbSqlStrings.PatchTableInfo(patchTable));

            /// <summary>The table's column names, or empty when it has none / does not exist.</summary>
            public List<string> ReadTableColumns(string table) => ReadColumnNames(SeforimDbSqlStrings.QuotedTableInfo(table));

            private List<string> ReadColumnNames(string pragma)
            {
                using var command = _db.CreateCommand();
                command.CommandText = pragma;
                using var reader = command.ExecuteReader();
                var names = new List<string>();
                while (reader.Read()) names.Add(reader.GetString(1));
                return names;
            }

            public bool PatchHasRows(string patchTable)
            {
                using var command = _db.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.PatchHasRows(patchTable);
                return command.ExecuteScalar() != null;
            }

            public void Upsert(string table, string patchTable, IReadOnlyList<string> columns, IReadOnlyList<string> primaryKey, bool updatable) =>
                Execute(SeforimDbSqlStrings.PatchUpsert(table, patchTable, columns, primaryKey, updatable));

            public void Delete(string table, string patchTable, IReadOnlyList<string> primaryKey) =>
                Execute(SeforimDbSqlStrings.PatchDelete(table, patchTable, primaryKey));

            public void Analyze() => Execute(SeforimDbSqlStrings.AnalyzeSchema);
            public void ClearStat1() => Execute(SeforimDbSqlStrings.ClearStat1);
            public void ClearStat4() => Execute(SeforimDbSqlStrings.ClearStat4);
            public void CopyStat1(string snapshotTable) => Execute(SeforimDbSqlStrings.CopyStat1(snapshotTable));

            /// <summary>Streams the content-hash row read (SeforimDbSqlStrings.ContentHashRows) into
            /// <paramref name="onRow"/>: one reused buffer per row, the blob masks first, then each
            /// column (null for SQL NULL; text arrives as its raw bytes).</summary>
            public void ReadContentHashRows(string table, IReadOnlyList<string> columns, IReadOnlyList<string> orderBy, int columnsPerMask, Action<object?[]> onRow)
            {
                using var command = _db.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.ContentHashRows(table, columns, orderBy, columnsPerMask);
                command.CommandTimeout = 0;
                using var reader = command.ExecuteReader();
                var row = new object?[reader.FieldCount];
                while (reader.Read())
                {
                    for (int i = 0; i < row.Length; i++) row[i] = reader.IsDBNull(i) ? null : reader.GetValue(i);
                    onRow(row);
                }
            }
        }

        internal static ScanSession OpenScanSession(string databasePath, bool scanTuning) => new ScanSession(databasePath, scanTuning);

        /// <summary>
        /// ONE connection held for a long read (an index build streaming millions of rows, or a
        /// search's corpus seam), with the readers those callers need. Rows come back as plain data;
        /// line content comes back RAW (the stored value, null for NULL) and the caller decodes it
        /// with <see cref="Codec"/> - the same GetValue + Decode pair the codec's DecodeColumn makes.
        /// Streaming readers keep their reader open until the caller stops enumerating.
        /// Single-threaded, like the callers.
        /// </summary>
        internal sealed class ScanSession : IDisposable
        {
            private readonly SqliteConnection _conn;
            private readonly bool _scanTuning;
            private SqliteCommand? _bookLinesCommand, _bookNotesCommand;

            internal ScanSession(string databasePath, bool scanTuning)
            {
                _conn = SqliteConnectionFactory.OpenCorpusRead(databasePath);
                try
                {
                    Schema = SeforimDbSchema.ForDatabase(_conn, databasePath);
                    Codec = SeforimDbLineContentCodec.Create(_conn);
                    _scanTuning = scanTuning;
                    if (scanTuning)
                    {
                        using var command = _conn.CreateCommand();
                        command.CommandText = SeforimDbSqlStrings.FtsScanPragmas;
                        command.ExecuteNonQuery();
                    }
                }
                catch
                {
                    Codec?.Dispose();
                    _conn.Dispose();
                    throw;
                }
            }

            /// <summary>The library's shape (probed once per file).</summary>
            internal SeforimDbSchema Schema { get; }

            /// <summary>The decoder for this library's stored line and note content.</summary>
            internal SeforimDbLineContentCodec Codec { get; }

            private long ScalarLong(string sql)
            {
                using var command = _conn.CreateCommand();
                command.CommandText = sql;
                return (long)command.ExecuteScalar()!;
            }

            // -- Full-text corpus --

            internal long ReadLineCount() => ScalarLong(SeforimDbSqlStrings.FtsCountLines);

            internal long ReadNoteCount() => ScalarLong(SeforimDbSqlStrings.FtsCountNotes);

            internal long ReadLineCountUpTo(long upToId)
            {
                using var command = _conn.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.FtsCountLinesUpTo;
                command.Parameters.AddWithValue("@id", upToId);
                return (long)command.ExecuteScalar()!;
            }

            /// <summary>One line's stored content (ExecuteScalar's value: null when no row).</summary>
            internal object? ReadLineContent(long id)
            {
                using var command = _conn.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.FtsGetLineContent(Schema);
                command.Parameters.AddWithValue("@id", id);
                return command.ExecuteScalar();
            }

            /// <summary>Lines by id (limit 0 = all), streamed: (id, raw content).</summary>
            internal IEnumerable<(long Id, object? Content)> ReadLines(int limit)
            {
                using var command = _conn.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.FtsReadLines(Schema, limit > 0);
                if (limit > 0) command.Parameters.AddWithValue("@lim", limit);
                using var reader = command.ExecuteReader();
                while (reader.Read())
                    yield return (reader.GetInt64(0), RawValue(reader, 1));
            }

            /// <summary>Lines with id above <paramref name="afterId"/> (limit 0 = all), streamed.</summary>
            internal IEnumerable<(long Id, object? Content)> ReadLinesAfter(long afterId, int limit)
            {
                using var command = _conn.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.FtsReadLinesAfter(Schema, limit > 0);
                command.Parameters.AddWithValue("@after", afterId);
                if (limit > 0) command.Parameters.AddWithValue("@lim", limit);
                using var reader = command.ExecuteReader();
                while (reader.Read())
                    yield return (reader.GetInt64(0), RawValue(reader, 1));
            }

            /// <summary>One book's lines in reading order after skipping <paramref name="skip"/>,
            /// streamed: (id, raw content). The statement is prepared once per session.</summary>
            internal IEnumerable<(long Id, object? Content)> ReadBookLines(long bookId, long skip)
            {
                if (_bookLinesCommand == null)
                {
                    _bookLinesCommand = _conn.CreateCommand();
                    _bookLinesCommand.CommandText = SeforimDbSqlStrings.FtsReadBookLines(Schema);
                    _bookLinesCommand.Parameters.Add("@b", SqliteType.Integer);
                    _bookLinesCommand.Parameters.Add("@skip", SqliteType.Integer);
                }
                _bookLinesCommand.Parameters["@b"].Value = bookId;
                _bookLinesCommand.Parameters["@skip"].Value = skip;
                using var reader = _bookLinesCommand.ExecuteReader();
                while (reader.Read())
                    yield return (reader.GetInt64(0), RawValue(reader, 1));
            }

            /// <summary>One book's notes in source order after skipping <paramref name="skip"/>,
            /// streamed: (source line id, note index, raw body).</summary>
            internal IEnumerable<(long LineId, long NoteIndex, object? Body)> ReadBookNotes(long bookId, long skip)
            {
                if (_bookNotesCommand == null)
                {
                    _bookNotesCommand = _conn.CreateCommand();
                    _bookNotesCommand.CommandText = SeforimDbSqlStrings.FtsReadBookNotes;
                    _bookNotesCommand.Parameters.Add("@b", SqliteType.Integer);
                    _bookNotesCommand.Parameters.Add("@skip", SqliteType.Integer);
                }
                _bookNotesCommand.Parameters["@b"].Value = bookId;
                _bookNotesCommand.Parameters["@skip"].Value = skip;
                using var reader = _bookNotesCommand.ExecuteReader();
                while (reader.Read())
                    yield return (reader.GetInt64(0), reader.GetInt64(1), RawValue(reader, 2));
            }

            /// <summary>bookId -> line count, every book with lines.</summary>
            internal Dictionary<long, long> ReadLineCountsByBook() => ReadCounts(SeforimDbSqlStrings.FtsLineCountsByBook);

            /// <summary>bookId -> note count, every book with notes.</summary>
            internal Dictionary<long, long> ReadNoteCountsByBook() => ReadCounts(SeforimDbSqlStrings.FtsNoteCountsByBook);

            private Dictionary<long, long> ReadCounts(string sql)
            {
                var counts = new Dictionary<long, long>();
                using var command = _conn.CreateCommand();
                command.CommandText = sql;
                using var r = command.ExecuteReader();
                while (r.Read()) counts[r.GetInt64(0)] = r.GetInt64(1);
                return counts;
            }

            /// <summary>The largest ids the notes-book encoding must hold (needs line_note).</summary>
            internal (long? MaxLineId, long? MaxBookId, long? MaxNoteLineId, long? MinNoteIndex, long? MaxNoteIndex) ReadNoteIdMaxima()
                => SeforimDbQueries.ReadNoteIdMaxima(_conn);

            /// <summary>The tree-order walk's input rows, in load order.</summary>
            internal (List<SeforimDbBookTreeOrder.CategoryInput> Categories, List<SeforimDbBookTreeOrder.BookInput> Books) ReadTreeOrderInputs()
                => SeforimDbQueries.ReadTreeOrderInputs(_conn, Schema);

            /// <summary>Lines by id (at most 999 ids), streamed: (id, raw content).</summary>
            internal IEnumerable<(long Id, object? Content)> ReadLinesByIds(IReadOnlyList<long> ids)
            {
                using var command = _conn.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.FtsFetchLines(Schema, ids.Count);
                BindIds(command, "@p", ids);
                using var reader = command.ExecuteReader();
                while (reader.Read())
                    yield return (reader.GetInt64(0), RawValue(reader, 1));
            }

            /// <summary>Lines by id (at most 999 ids) with their placement, streamed:
            /// (id, raw content, book id - 0 when NULL, lineIndex - 0 when NULL).</summary>
            internal IEnumerable<(long Id, object? Content, long BookId, int LineIndex)> ReadPlacedLinesByIds(IReadOnlyList<long> ids)
            {
                using var command = _conn.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.FtsFetchPlacedLines(Schema, ids.Count);
                BindIds(command, "@p", ids);
                using var reader = command.ExecuteReader();
                while (reader.Read())
                    yield return (reader.GetInt64(0), RawValue(reader, 1),
                                  reader.IsDBNull(2) ? 0 : reader.GetInt64(2), reader.IsDBNull(3) ? 0 : reader.GetInt32(3));
            }

            /// <summary>The placement of each line (at most 999 ids), no text: (id, book id, lineIndex), 0 for NULL.</summary>
            internal List<(long Id, long BookId, int LineIndex)> ReadPlacements(IReadOnlyList<long> ids)
            {
                var rows = new List<(long, long, int)>(ids.Count);
                using var command = _conn.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.FtsFetchPlacements(Schema, ids.Count);
                BindIds(command, "@p", ids);
                using var reader = command.ExecuteReader();
                while (reader.Read())
                    rows.Add((reader.GetInt64(0), reader.IsDBNull(1) ? 0 : reader.GetInt64(1), reader.IsDBNull(2) ? 0 : reader.GetInt32(2)));
                return rows;
            }

            /// <summary>Snippet lines (plain + short ids together at most 998): (matched id, lineIndex
            /// delta - 0 = the line itself, raw content); short ids also bring their same-book
            /// neighbours within <paramref name="radius"/>.</summary>
            internal IEnumerable<(long Id, int Delta, object? Content)> ReadSnippetLines(
                List<long> plain, int plainStart, int plainCount, List<long> shortIds, int shortStart, int shortCount, int radius)
            {
                using var command = _conn.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.FtsFetchSnippetLines(Schema, plainCount, shortCount);
                for (int i = 0; i < plainCount; i++) command.Parameters.AddWithValue("@p" + i, plain[plainStart + i]);
                for (int i = 0; i < shortCount; i++) command.Parameters.AddWithValue("@s" + i, shortIds[shortStart + i]);
                if (shortCount > 0) command.Parameters.AddWithValue("@radius", radius);
                using var reader = command.ExecuteReader();
                while (reader.Read())
                    yield return (reader.GetInt64(0), reader.GetInt32(1), RawValue(reader, 2));
            }

            /// <summary>Same-book neighbours within <paramref name="radius"/> of each line (at most
            /// 999 ids): (matched id, lineIndex delta, raw content, neighbour id).</summary>
            internal IEnumerable<(long MatchedId, int Delta, object? Content, long NeighbourId)> ReadNeighbourLines(IReadOnlyList<long> ids, int radius)
            {
                using var command = _conn.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.FtsFetchNeighborLines(Schema, ids.Count);
                BindIds(command, "@p", ids);
                command.Parameters.AddWithValue("@radius", radius);
                using var reader = command.ExecuteReader();
                while (reader.Read())
                    yield return (reader.GetInt64(0), reader.GetInt32(1), RawValue(reader, 2), reader.GetInt64(3));
            }

            /// <summary>The notes of the given source lines (at most 999), streamed: (source line id,
            /// note index, raw body, book id - 0 when NULL, lineIndex - 0 when NULL).</summary>
            internal IEnumerable<(long LineId, long NoteIndex, object? Body, long BookId, int LineIndex)> ReadNotesOfLines(List<long> lineIds, int start, int count)
            {
                using var command = _conn.CreateCommand();
                command.CommandText = SeforimDbSqlStrings.FtsFetchNotes(count);
                for (int i = 0; i < count; i++) command.Parameters.AddWithValue("@p" + i, lineIds[start + i]);
                using var reader = command.ExecuteReader();
                while (reader.Read())
                    yield return (reader.GetInt64(0), reader.GetInt64(1), RawValue(reader, 2),
                                  reader.IsDBNull(3) ? 0 : reader.GetInt64(3), reader.IsDBNull(4) ? 0 : reader.GetInt32(4));
            }

            // -- Catalog indexer --

            /// <summary>Categories (id, parentId, title) in load order: level, then sibling order.</summary>
            internal List<(int Id, int? ParentId, string Title)> ReadCatalogIndexCategories()
            {
                var list = new List<(int, int?, string)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.CatalogIndexCategories(Schema.CategoryHasOrderIndex);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    list.Add((r.GetInt32(0), r.IsDBNull(1) ? null : r.GetInt32(1), r.IsDBNull(2) ? "" : r.GetString(2)));
                return list;
            }

            /// <summary>Every book (id, title, categoryId, authors) in load order.</summary>
            internal List<(int Id, string Title, int CategoryId, string? Authors)> ReadCatalogIndexBooks()
            {
                var list = new List<(int, string, int, string?)>();
                using var cmd = _conn.CreateCommand();
                // The tree-order columns at the tail are read by ReadTreeOrderInputs, not here.
                cmd.CommandText = SeforimDbSqlStrings.CatalogIndexBooks(hasIsBaseBook: false, hasDependenceType: false);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    list.Add((r.GetInt32(0), r.IsDBNull(2) ? "" : r.GetString(2), r.IsDBNull(1) ? 0 : r.GetInt32(1),
                        r.IsDBNull(3) ? null : r.GetString(3)));
                return list;
            }

            /// <summary>bookId -> its first line (id, lineIndex - -1 when NULL). The id is long: a library's line ids
            /// can be above int range.</summary>
            internal Dictionary<int, (long LineId, int LineIndex)> ReadCatalogIndexFirstLines()
            {
                var map = new Dictionary<int, (long, int)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.CatalogIndexFirstLines;
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    map[r.GetInt32(0)] = (r.GetInt64(1), r.IsDBNull(2) ? -1 : r.GetInt32(2));
                return map;
            }

            /// <summary>structureId -> (owning bookId, title, heTitle), every alt-TOC structure.</summary>
            internal Dictionary<int, (int BookId, string Title, string HeTitle)> ReadCatalogIndexAltStructures()
            {
                var map = new Dictionary<int, (int, string, string)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.CatalogIndexAltStructures;
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    map[r.GetInt32(0)] = (
                        r.IsDBNull(1) ? 0 : r.GetInt32(1),
                        r.IsDBNull(2) ? "" : r.GetString(2),
                        r.IsDBNull(3) ? "" : r.GetString(3));
                return map;
            }

            /// <summary>The TOC roots written differently than their book's title: (bookId, title, root).</summary>
            internal List<(int BookId, string Title, string Root)> ReadCatalogIndexTocRootsUnlikeTitle()
            {
                var rows = new List<(int, string, string)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.CatalogIndexTocRootsUnlikeTitle;
                using var r = cmd.ExecuteReader();
                while (r.Read()) rows.Add((r.GetInt32(0), r.GetString(1), r.GetString(2)));
                return rows;
            }

            /// <summary>One book's TOC rows (id, parentId, text, lineIndex - -1 when NULL).</summary>
            internal List<(int Id, int? ParentId, string Text, int LineIndex)> ReadCatalogIndexTocRowsForBook(int bookId)
            {
                var rows = new List<(int, int?, string, int)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.CatalogIndexTocRowsForBook;
                cmd.Parameters.AddWithValue("@b", bookId);
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    rows.Add((r.GetInt32(0), r.IsDBNull(1) ? null : r.GetInt32(1), r.IsDBNull(2) ? "" : r.GetString(2), r.IsDBNull(3) ? -1 : r.GetInt32(3)));
                return rows;
            }

            /// <summary>Every TOC row ordered by book, streamed: (bookId, id, parentId, text, lineIndex - -1 when NULL).</summary>
            internal IEnumerable<(int BookId, int Id, int? ParentId, string Text, int LineIndex)> ReadCatalogIndexTocRowsAllBooks()
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.CatalogIndexTocRowsAllBooks;
                using var r = cmd.ExecuteReader();
                // A TOC entry id and its parent id only have to agree WITHIN one book's tree. An extra library's ids can be
                // above int range (consecutive per book), so they are folded to int the same way on both columns:
                // the tree stays intact, and the main library's ids (always in range) come out unchanged.
                while (r.Read())
                    yield return (r.GetInt32(0), unchecked((int)r.GetInt64(1)), r.IsDBNull(2) ? null : unchecked((int)r.GetInt64(2)),
                                  r.IsDBNull(3) ? "" : r.GetString(3), r.IsDBNull(4) ? -1 : r.GetInt32(4));
            }

            /// <summary>Every alt-TOC row ordered by structure, streamed: (structureId, id, parentId,
            /// text, lineIndex - -1 when NULL, duplicates a regular TOC entry).</summary>
            internal IEnumerable<(int StructureId, int Id, int? ParentId, string Text, int LineIndex, bool DupOfRegular)> ReadCatalogIndexAltTocRowsAllStructures()
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.CatalogIndexAltTocRowsAllStructures;
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    yield return (r.GetInt32(0), r.GetInt32(1), r.IsDBNull(2) ? null : r.GetInt32(2),
                                  r.IsDBNull(3) ? "" : r.GetString(3), r.IsDBNull(4) ? -1 : r.GetInt32(4),
                                  !r.IsDBNull(5) && r.GetInt32(5) != 0);
            }

            /// <summary>One book's lines in order, streamed: (lineIndex - -1 when NULL, raw content).</summary>
            internal IEnumerable<(int LineIndex, object? Content)> ReadCatalogIndexBookLines(int bookId)
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.CatalogIndexBookLines(Schema);
                cmd.Parameters.AddWithValue("@b", bookId);
                using var reader = cmd.ExecuteReader();
                while (reader.Read())
                    yield return (reader.IsDBNull(0) ? -1 : reader.GetInt32(0), RawValue(reader, 1));
            }

            private static List<(long, long, long, bool, object?)> ReadSemanticNotes(SqliteCommand cmd)
            {
                var rows = new List<(long, long, long, bool, object?)>();
                using var reader = cmd.ExecuteReader();
                while (reader.Read())
                    rows.Add((reader.GetInt64(0), reader.GetInt64(1), reader.IsDBNull(2) ? -1 : reader.GetInt64(2),
                        !reader.IsDBNull(3) && reader.GetInt64(3) != 0, RawValue(reader, 4)));
                return rows;
            }

            /// <summary>Rows <paramref name="skip"/> .. <paramref name="skip"/> + <paramref name="count"/> of one book
            /// in reading order (<paramref name="count"/> -1: to its end): (id, raw content); only those rows read.</summary>
            internal List<(long Id, object? Content)> ReadSemanticBookLinesWindow(long bookId, long skip, long count)
            {
                var rows = new List<(long, object?)>();
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.SemanticBookLinesWindow(Schema);
                cmd.Parameters.AddWithValue("@b", bookId);
                cmd.Parameters.AddWithValue("@skip", skip);
                cmd.Parameters.AddWithValue("@n", count);
                using var reader = cmd.ExecuteReader();
                while (reader.Read()) rows.Add((reader.GetInt64(0), RawValue(reader, 1)));
                return rows;
            }

            /// <summary>The notes of the same rows as <see cref="ReadSemanticBookLinesWindow"/>: (lineId, lineIndex,
            /// charPos, hasMarker, raw body).</summary>
            internal List<(long LineId, long LineIndex, long CharPos, bool HasMarker, object? Body)> ReadSemanticBookNotesWindow(
                long bookId, long skip, long count)
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = SeforimDbSqlStrings.SemanticBookNotesWindow;
                cmd.Parameters.AddWithValue("@b", bookId);
                cmd.Parameters.AddWithValue("@skip", skip);
                cmd.Parameters.AddWithValue("@n", count);
                return ReadSemanticNotes(cmd);
            }

            private static object? RawValue(SqliteDataReader reader, int ordinal)
                => reader.IsDBNull(ordinal) ? null : reader.GetValue(ordinal);

            private static void BindIds(SqliteCommand command, string prefix, IReadOnlyList<long> ids)
            {
                for (int i = 0; i < ids.Count; i++) command.Parameters.Add(prefix + i, SqliteType.Integer).Value = ids[i];
            }

            public void Dispose()
            {
                _bookLinesCommand?.Dispose();
                _bookNotesCommand?.Dispose();
                // The codec holds the database's zstd dictionary, which is megabytes - release it
                // with the connection it belongs to rather than waiting for a collection.
                Codec.Dispose();
                // The connection goes back to the SAME pool book reads draw from, and pragmas stay
                // on the pooled handle: put back the standard read policy, or a later book read
                // inherits the scan's 64 MB page cache.
                try { if (_scanTuning) SqliteConnectionFactory.RestoreCorpusReadPragmas(_conn); }
                finally { _conn.Dispose(); }
            }
        }
    }

    /// <summary>A TOC row without its text (ReadSession.ReadTocLeanRows).</summary>
    internal sealed class TocLeanRow
    {
        public int Id, TextId, HasChildren, Level;
        public int? ParentId, LineId, LineIndex;
    }

    /// <summary>A main-TOC or alt-structure entry row as read: text untrimmed.</summary>
    internal readonly record struct TocEntrySectionRow(int Id, int? ParentId, int Level, int? LineIndex, string Text);

    /// <summary>A merged-seif row as read: its own id, its siman's id, its line, its text untrimmed.</summary>
    internal readonly record struct TocSeifRow(int Id, int SimanId, int? LineIndex, string Text);

    // ── Parallel place (thinking in SeforimDbParallelPlace.cs) ──────────────────────────────

    /// <summary>A book's stored parallel-place profile (companion.parallel_profile).</summary>
    internal sealed record ParallelProfileRow(string Fingerprint, bool HasRefs, bool RefsOrdered, bool N2IsBaseSeif, int? BaseBookId, string DefaultPart, string Parts, bool SimanInTitle, string NumberMap);

    /// <summary>A line as the parallel-place reads see it.</summary>
    internal readonly record struct ParallelLineRow(int LineIndex, int Id, string? HeRef);

    /// <summary>A link from one of the asked lines to a line of the asked book.</summary>
    internal readonly record struct ParallelLinkRow(int ReaderLineId, int OtherLineId, int OtherLineIndex, int TypeId);

    /// <summary>A TOC entry with its title and line.</summary>
    internal readonly record struct ParallelTocRow(int Id, string Text, int? LineId, int? LineIndex, int Level);

    public sealed partial class SeforimDbQueries
    {
        /// <summary>One read connection for the point reads of one resolve (dozens of index probes).</summary>
        internal ParallelReads OpenParallelReads()
        {
            var conn = Open();
            return new ParallelReads(this, conn, SchemaOf(conn).HasBookBaseText);
        }

        internal sealed class ParallelReads : IDisposable
        {
            private readonly SqliteConnection _conn;
            /// <summary>Each statement prepared once per resolve and run again with new values (a
            /// binary search runs the same probe a dozen times). Statements only, never results.</summary>
            private readonly Dictionary<string, SqliteCommand> _commands = new(StringComparer.Ordinal);
            private bool? _tablesPresent;
            private readonly SeforimDbQueries _owner;
            internal ParallelReads(SeforimDbQueries owner, SqliteConnection conn, bool hasBookBaseText)
            {
                _owner = owner;
                _conn = conn;
                HasBookBaseText = hasBookBaseText;
            }
            public void Dispose()
            {
                foreach (var cmd in _commands.Values) cmd.Dispose();
                _conn.Dispose();
            }

            private SqliteCommand Command(string sql)
            {
                if (_commands.TryGetValue(sql, out var cmd))
                {
                    cmd.Parameters.Clear();
                    return cmd;
                }
                cmd = _conn.CreateCommand();
                cmd.CommandText = sql;
                _commands[sql] = cmd;
                return cmd;
            }

            /// <summary>Both profile tables are in the attached companion (checked once per resolve).</summary>
            private bool TablesPresent() => _tablesPresent ??=
                CompanionHasTable(_conn, SeforimDbSqlStrings.ParallelStateTableName)
                && CompanionHasTable(_conn, SeforimDbSqlStrings.ParallelProfileTableName);

            /// <summary>After a write: the companion may have gained the tables.</summary>
            internal void ForgetTables()
            {
                _tablesPresent = null;
                if (!CompanionAttached(_conn)) _owner.AttachCompanionIfPresent(_conn, _owner.CompanionDatabasePath());
            }

            /// <summary>The library lists base texts in book_base_text (probed, never by app name).</summary>
            internal bool HasBookBaseText { get; }

            internal string? ReadSignature()
            {
                if (!TablesPresent()) return null;
                var cmd = Command(SeforimDbSqlStrings.StoredParallelSignature);
                return cmd.ExecuteScalar() as string;
            }

            internal ParallelProfileRow? ReadProfile(int bookId)
            {
                if (!TablesPresent()) return null;
                var cmd = Command(SeforimDbSqlStrings.StoredParallelProfile);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                using var r = cmd.ExecuteReader();
                if (!r.Read()) return null;
                return new ParallelProfileRow(r.GetString(0), r.GetInt32(1) != 0, r.GetInt32(2) != 0, r.GetInt32(3) != 0,
                    r.IsDBNull(4) ? null : r.GetInt32(4), r.GetString(5), r.GetString(6), r.GetInt32(7) != 0, r.GetString(8));
            }

            internal (long Count, double IdTotal, long MaxIndex) ReadFingerprint(int bookId)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelBookFingerprint);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                using var r = cmd.ExecuteReader();
                r.Read();
                return (r.GetInt64(0), r.IsDBNull(1) ? 0 : r.GetDouble(1), r.IsDBNull(2) ? -1 : r.GetInt64(2));
            }

            internal int ReadLastIndex(int bookId)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelBookLastIndex);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                return cmd.ExecuteScalar() is long last ? (int)last : -1;
            }

            internal List<(int Id, string HeRef)> ReadRefSample(int bookId, int step)
            {
                var rows = new List<(int, string)>();
                var cmd = Command(SeforimDbSqlStrings.ParallelBookRefSample);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                cmd.Parameters.AddWithValue("@step", step);
                using var r = cmd.ExecuteReader();
                while (r.Read()) rows.Add((r.GetInt32(0), r.GetString(1)));
                return rows;
            }

            internal List<ParallelLineRow> ReadRefsFrom(int bookId, int fromIndex, int limit)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelRefsFrom);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                cmd.Parameters.AddWithValue("@fromIndex", fromIndex);
                cmd.Parameters.AddWithValue("@limit", limit);
                return ReadLines(cmd);
            }

            internal List<ParallelLineRow> ReadLineWindow(int bookId, int fromIndex, int toIndex)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelLineWindow);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                cmd.Parameters.AddWithValue("@fromIndex", fromIndex);
                cmd.Parameters.AddWithValue("@toIndex", toIndex);
                return ReadLines(cmd);
            }

            private static List<ParallelLineRow> ReadLines(SqliteCommand cmd)
            {
                var rows = new List<ParallelLineRow>();
                using var r = cmd.ExecuteReader();
                while (r.Read()) rows.Add(new ParallelLineRow(r.GetInt32(0), r.GetInt32(1), r.IsDBNull(2) ? null : r.GetString(2)));
                return rows;
            }

            internal (int BookId, int LineIndex)? ReadLine(int lineId)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelLineById);
                cmd.Parameters.AddWithValue("@id", lineId);
                using var r = cmd.ExecuteReader();
                return r.Read() ? (r.GetInt32(0), r.GetInt32(1)) : null;
            }

            internal List<ParallelLinkRow> ReadLinksToBook(List<int> lineIds, int bookId)
            {
                var rows = new List<ParallelLinkRow>();
                if (lineIds.Count == 0) return rows;
                var cmd = Command(SeforimDbSqlStrings.ParallelLinksToBook(lineIds.Count));
                BindList(cmd, "p", lineIds);
                cmd.Parameters.AddWithValue("@b", bookId);
                using var r = cmd.ExecuteReader();
                while (r.Read()) rows.Add(new ParallelLinkRow(r.GetInt32(0), r.GetInt32(1), r.GetInt32(2), r.GetInt32(3)));
                return rows;
            }

            internal int? ReadConnectionTypeId(string name)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelConnectionTypeByName);
                cmd.Parameters.AddWithValue("@name", name);
                return cmd.ExecuteScalar() is long id ? (int)id : null;
            }

            internal int? ReadBaseByLinks(int bookId, int typeId, List<int> sampleLineIds)
            {
                if (sampleLineIds.Count == 0) return null;
                var cmd = Command(SeforimDbSqlStrings.ParallelBaseByLinks(sampleLineIds.Count));
                BindList(cmd, "p", sampleLineIds);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                cmd.Parameters.AddWithValue("@type", typeId);
                return cmd.ExecuteScalar() is long id ? (int)id : null;
            }

            internal List<int> ReadDeclaredBases(int bookId)
            {
                var ids = new List<int>();
                var cmd = Command(SeforimDbSqlStrings.ParallelDeclaredBases);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                using var r = cmd.ExecuteReader();
                while (r.Read()) ids.Add(r.GetInt32(0));
                return ids;
            }

            internal List<(string BaseRef, string BookRef)> ReadBaseLinkRefs(List<int> sampleLineIds, int baseBookId, int typeId)
            {
                var rows = new List<(string, string)>();
                if (sampleLineIds.Count == 0) return rows;
                var cmd = Command(SeforimDbSqlStrings.ParallelBaseLinkRefs(sampleLineIds.Count));
                BindList(cmd, "p", sampleLineIds);
                cmd.Parameters.AddWithValue("@base", baseBookId);
                cmd.Parameters.AddWithValue("@type", typeId);
                using var r = cmd.ExecuteReader();
                while (r.Read()) rows.Add((r.GetString(0), r.GetString(1)));
                return rows;
            }

            internal int? ReadTocHeadingAtOrBefore(int bookId, int lineIndex)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelTocHeadingAtOrBefore);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                cmd.Parameters.AddWithValue("@lineIndex", lineIndex);
                return cmd.ExecuteScalar() is long id ? (int)id : null;
            }

            internal (int? ParentId, string Text)? ReadTocEntry(int id)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelTocEntryById);
                cmd.Parameters.AddWithValue("@id", id);
                using var r = cmd.ExecuteReader();
                return r.Read() ? (r.IsDBNull(0) ? null : r.GetInt32(0), r.IsDBNull(1) ? "" : r.GetString(1)) : null;
            }

            internal int? ReadLineTocEntryId(int lineId)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelLineTocEntryId);
                cmd.Parameters.AddWithValue("@id", lineId);
                return cmd.ExecuteScalar() is long id ? (int)id : null;
            }

            internal int? ReadTocHeadingInWindow(int bookId, int fromIndex, int lineIndex)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelTocHeadingInWindow);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                cmd.Parameters.AddWithValue("@fromIndex", fromIndex);
                cmd.Parameters.AddWithValue("@lineIndex", lineIndex);
                return cmd.ExecuteScalar() is long id ? (int)id : null;
            }

            /// <summary>The first heading line after @lineIndex at @level or above; null: none.</summary>
            internal int? ReadTocSectionEnd(int bookId, int lineIndex, int level)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelTocSectionEnd);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                cmd.Parameters.AddWithValue("@lineIndex", lineIndex);
                cmd.Parameters.AddWithValue("@level", level);
                return cmd.ExecuteScalar() is long v ? (int)v : null;
            }

            /// <summary>One TOC entry with its line; null when it has no line.</summary>
            internal ParallelSection? ReadTocSection(int id)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelTocSection);
                cmd.Parameters.AddWithValue("@id", id);
                using var r = cmd.ExecuteReader();
                if (!r.Read() || r.IsDBNull(3) || r.IsDBNull(4)) return null;
                return new ParallelSection
                {
                    EntryId = id,
                    ParentId = r.IsDBNull(0) ? null : r.GetInt32(0),
                    Level = r.GetInt32(1),
                    Text = r.IsDBNull(2) ? "" : r.GetString(2),
                    LineId = r.GetInt32(3),
                    LineIndex = r.GetInt32(4),
                };
            }

            /// <summary>Diagnostics: whole-level TOC reads and the rows they returned since start (the parity
            /// rig counts them per resolve).</summary>
            internal static int TocChildrenReads, TocChildrenRows;

            internal List<ParallelTocRow> ReadTocChildren(int parentId)
            {
                System.Threading.Interlocked.Increment(ref TocChildrenReads);
                var cmd = Command(SeforimDbSqlStrings.ParallelTocChildren);
                cmd.Parameters.AddWithValue("@parentId", parentId);
                var rows = ReadToc(cmd);
                System.Threading.Interlocked.Add(ref TocChildrenRows, rows.Count);
                return rows;
            }

            internal List<ParallelTocRow> ReadTocChildByText(int parentId, int level, (int Min, int Max) ids, string text, string clean)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelTocChildByText);
                cmd.Parameters.AddWithValue("@parentId", parentId);
                cmd.Parameters.AddWithValue("@level", level);
                cmd.Parameters.AddWithValue("@minId", ids.Min);
                cmd.Parameters.AddWithValue("@maxId", ids.Max);
                cmd.Parameters.AddWithValue("@text", text);
                cmd.Parameters.AddWithValue("@clean", clean);
                return ReadToc(cmd);
            }

            /// <summary>The book's first and last TOC entry id; (0, -1) when it has none.</summary>
            internal (int Min, int Max) ReadTocIdBounds(int bookId)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelTocIdBounds);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                using var r = cmd.ExecuteReader();
                return r.Read() && !r.IsDBNull(0) && !r.IsDBNull(1) ? (r.GetInt32(0), r.GetInt32(1)) : (0, -1);
            }

            internal List<ParallelTocRow> ReadTocRoots(int bookId)
            {
                var cmd = Command(SeforimDbSqlStrings.ParallelTocRoots);
                cmd.Parameters.AddWithValue("@bookId", bookId);
                return ReadToc(cmd);
            }

            private static List<ParallelTocRow> ReadToc(SqliteCommand cmd)
            {
                var rows = new List<ParallelTocRow>();
                using var r = cmd.ExecuteReader();
                while (r.Read())
                    rows.Add(new ParallelTocRow(r.GetInt32(0), r.IsDBNull(1) ? "" : r.GetString(1),
                        r.IsDBNull(2) ? null : r.GetInt32(2), r.IsDBNull(3) ? null : r.GetInt32(3), r.GetInt32(4)));
                return rows;
            }
        }

        /// <summary>Writes one book's profile into the companion (creating its tables; dropping them first
        /// when <paramref name="clearAll"/>: another library or format) and stamps the signature.</summary>
        internal void WriteParallelProfile(string companionPath, bool clearAll, string signature, int bookId, ParallelProfileRow p)
        {
            using var write = SqliteConnectionFactory.OpenCompanionWrite(companionPath);
            using var tx = write.BeginTransaction();
            void Run(string sql)
            {
                using var c = write.CreateCommand();
                c.Transaction = tx;
                c.CommandText = sql;
                c.ExecuteNonQuery();
            }
            if (clearAll) Run(SeforimDbSqlStrings.DropParallelTables);
            Run(SeforimDbSqlStrings.CreateParallelTables);
            using (var up = write.CreateCommand())
            {
                up.Transaction = tx;
                up.CommandText = SeforimDbSqlStrings.UpsertParallelProfile;
                up.Parameters.AddWithValue("$bookId", bookId);
                up.Parameters.AddWithValue("$fingerprint", p.Fingerprint);
                up.Parameters.AddWithValue("$hasRefs", p.HasRefs ? 1 : 0);
                up.Parameters.AddWithValue("$refsOrdered", p.RefsOrdered ? 1 : 0);
                up.Parameters.AddWithValue("$n2", p.N2IsBaseSeif ? 1 : 0);
                up.Parameters.AddWithValue("$base", (object?)p.BaseBookId ?? DBNull.Value);
                up.Parameters.AddWithValue("$defaultPart", p.DefaultPart);
                up.Parameters.AddWithValue("$simanInTitle", p.SimanInTitle ? 1 : 0);
                up.Parameters.AddWithValue("$parts", p.Parts);
                up.Parameters.AddWithValue("$numberMap", p.NumberMap);
                up.ExecuteNonQuery();
            }
            using (var st = write.CreateCommand())
            {
                st.Transaction = tx;
                st.CommandText = SeforimDbSqlStrings.ReplaceParallelState;
                st.Parameters.AddWithValue("$signature", signature);
                st.ExecuteNonQuery();
            }
            tx.Commit();
        }
    }
}
