using System;
using System.Collections.Concurrent;
using System.Data.Common;
using System.IO;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Which shape of seforim database we are talking to, decided by looking at the file
    /// rather than by trusting a version number.
    ///
    /// Three shapes are in the wild, and all three must keep working:
    ///
    ///   Zayit            line.content is TEXT. No version_line table at all.
    ///   Otzaria, pre-6   line.content is TEXT. version_line.content is NOT NULL.
    ///   Otzaria, 6+      line has NO content column; the text lives in line_content,
    ///                    compressed with a dictionary from zstd_dict, and
    ///                    version_line.content is NULLABLE.
    ///
    /// WHY NOT READ schema_meta: the databases do carry a `db_schema_version` row (1, 2 and
    /// 6 respectively), but it is written by the external library builder and Otzaria itself
    /// never reads it. Trusting it would make us the only consumer that breaks when a
    /// rebuild forgets to bump it, and it tells us nothing a direct look at the tables does
    /// not. The two structural questions below are independent of each other and of any
    /// version number, which is also how Otzaria asks them.
    /// </summary>
    public sealed class SeforimDbSchema
    {
        /// <summary>
        /// One schema per database file. The shape cannot change while the file is open, and
        /// every connection to the same path sees the same answer, so probing once per path
        /// keeps the cost off the hot read paths. Keyed by full path, case-insensitively.
        /// </summary>
        private static readonly ConcurrentDictionary<string, Lazy<SeforimDbSchema>> SchemasByDatabasePath =
            new ConcurrentDictionary<string, Lazy<SeforimDbSchema>>(StringComparer.OrdinalIgnoreCase);

        /// <summary>
        /// Name of the column flagging a link as a DECLARED base-text relationship. The two
        /// seforim-DB schemas spell the same idea differently: Zayit's own database has
        /// <c>isDeclaredBase</c> (0/1), the newer otzaria build has <c>baseProvenance</c>
        /// (0 = none, 1 = inferred from the title, 2 = declared by Sefaria). Both mean
        /// "> 0 means the data asserts this relationship", so a caller only needs the name.
        /// </summary>
        public const string DeclaredBaseColumnOtzaria = "baseProvenance";
        public const string DeclaredBaseColumnZayit = "isDeclaredBase";

        private SeforimDbSchema() { }

        /// <summary>
        /// The column this database uses for the declared-base flag (see
        /// <see cref="DeclaredBaseColumnOtzaria"/>), or null when <c>link</c> has neither - an
        /// older library. Queries test the flag through <see cref="DeclaredBaseExpr"/>, which
        /// reads 0 (nothing declared) then, so no statement names a missing column.
        /// </summary>
        public string? DeclaredBaseColumn { get; private init; }

        /// <summary>
        /// True when the library lists each book's base texts in <c>book_base_text(bookId,
        /// baseBookId)</c>. Decided by probing the table, never by which app built the file.
        /// </summary>
        public bool HasBookBaseText { get; private init; }

        /// <summary>True when <c>link</c> carries a declared-base column (either name).</summary>
        public bool HasDeclaredBaseColumn => DeclaredBaseColumn != null;

        /// <summary>The declared-base flag of link alias <paramref name="alias"/> as a SQL
        /// expression: the column when there is one, else 0 (nothing declared).</summary>
        public string DeclaredBaseExpr(string alias) => HasDeclaredBaseColumn ? alias + "." + DeclaredBaseColumn : "0";

        /// <summary>
        /// True when line text lives in the `line_content` sidecar and `line` itself has no
        /// `content` column. Decides the SHAPE OF EVERY QUERY that reads line text: those
        /// queries must join line_content instead of selecting line.content.
        ///
        /// Both halves matter. A database part-way through a rebuild could have the sidecar
        /// while `line` still carries the old column, and then the old queries are still the
        /// correct ones to run.
        /// </summary>
        public bool HasSplitLineContent { get; private init; }

        /// <summary>
        /// True when the database ships zstd dictionaries, meaning stored content is
        /// compressed. Decides how a VALUE IS READ, and is deliberately separate from
        /// <see cref="HasSplitLineContent"/>: the two travel together in today's releases,
        /// but nothing in the format ties them, and the codec copes with either alone.
        /// </summary>
        public bool HasCompressedContent { get; private init; }

        /// <summary>
        /// True when the database has a `version_line` table, i.e. alternate editions of a
        /// book. Zayit databases have none, so every version-aware query must be guarded by
        /// this rather than assuming the table exists.
        /// </summary>
        public bool HasVersionLines { get; private init; }

        /// <summary>
        /// True when the database has a `link_suppressed_side` table (SeforimLibrary schema 3,
        /// the current otzaria build). In that schema every link is stored ONCE and is meant
        /// to be shown from BOTH of its ends, except where this table lists a (linkId, side)
        /// to hide: side 0 = do not show in the source book, 1 = do not show in the target
        /// book. The rows mirror Sefaria's own "do not surface this side" rules (anchor is a
        /// whole perek/parasha, not a single segment, ...); its reasonMask is diagnostic
        /// only and no reader - Otzaria included - looks at it. Older databases (Zayit) store
        /// each direction as its own link row and have no such table.
        /// </summary>
        public bool HasLinkSuppressedSide { get; private init; }

        /// <summary>
        /// The schema of the database behind <paramref name="connection"/>, probed once per
        /// file and cached. <paramref name="databasePath"/> is only the cache key; the
        /// connection is what gets read.
        /// </summary>
        public static SeforimDbSchema ForDatabase(DbConnection connection, string databasePath)
        {
            if (connection == null) throw new ArgumentNullException(nameof(connection));

            string? cacheKey = BuildCacheKey(databasePath);

            // No usable key - an in-memory database, or a caller that did not supply a path.
            // Probe every time rather than risk handing one database's shape to another.
            if (cacheKey == null) return Probe(connection);

            // Lazy: requests arriving together share one probe instead of each running it.
            var lazy = SchemasByDatabasePath.GetOrAdd(cacheKey, _ => new Lazy<SeforimDbSchema>(() => Probe(connection)));
            try { return lazy.Value; }
            catch
            {
                // A failed probe (locked DB, mid-switch) must not stay cached - the next call probes again.
                SchemasByDatabasePath.TryRemove(new KeyValuePair<string, Lazy<SeforimDbSchema>>(cacheKey, lazy));
                throw;
            }
        }

        /// <summary>
        /// The cache key for a database path, or null when the path cannot identify a file.
        ///
        /// Two different spellings of one path must not probe twice, and - far more
        /// importantly - two DIFFERENT databases must never share a key. In-memory databases
        /// are the trap: every one of them is a distinct database, yet they all spell their
        /// path ":memory:", so caching on that string would hand the first one's schema to
        /// every other. Those are never cached.
        /// </summary>
        private static string? BuildCacheKey(string databasePath)
        {
            if (string.IsNullOrWhiteSpace(databasePath)) return null;

            if (databasePath.IndexOf(":memory:", StringComparison.OrdinalIgnoreCase) >= 0)
                return null;

            // A URI filename can ask for an in-memory database too (file:x?mode=memory), and
            // a shared-cache one is still per-name rather than per-file.
            if (databasePath.StartsWith("file:", StringComparison.OrdinalIgnoreCase))
            {
                if (databasePath.IndexOf("mode=memory", StringComparison.OrdinalIgnoreCase) >= 0)
                    return null;
                return databasePath;
            }

            try
            {
                // Collapses "a\.", "a/b" and relative paths onto one spelling.
                // The file's write time and size join the key: a library replaced at the same
                // path is probed afresh, never handed the old file's shape.
                string full = Path.GetFullPath(databasePath);
                var info = new FileInfo(full);
                return info.Exists ? $"{full}|{info.LastWriteTimeUtc.Ticks}|{info.Length}" : full;
            }
            catch
            {
                // Not a path we can canonicalise (invalid characters, too long). Use it
                // verbatim rather than failing the query that asked for the schema.
                return databasePath;
            }
        }

        /// <summary>Reads the shape straight from the connection, with no caching.</summary>
        public static SeforimDbSchema Probe(DbConnection connection)
        {
            if (connection == null) throw new ArgumentNullException(nameof(connection));

            bool hasLineContentTable = TableExists(connection, "line_content");
            bool lineStillHasContentColumn = ColumnExists(connection, "line", "content");
            bool HasTables(params string[] tables)
            {
                foreach (string table in tables)
                    if (!TableExists(connection, table)) return false;
                return true;
            }
            bool HasColumns(string table, params string[] columns)
            {
                if (!TableExists(connection, table)) return false;
                foreach (string column in columns)
                    if (!ColumnExists(connection, table, column)) return false;
                return true;
            }

            return new SeforimDbSchema
            {
                HasSplitLineContent = hasLineContentTable && !lineStillHasContentColumn,
                HasCompressedContent = TableExists(connection, "zstd_dict"),
                HasVersionLines = TableExists(connection, "version_line"),
                HasLinkSuppressedSide = TableExists(connection, "link_suppressed_side"),
                DeclaredBaseColumn = ColumnExists(connection, "link", DeclaredBaseColumnOtzaria) ? DeclaredBaseColumnOtzaria
                    : ColumnExists(connection, "link", DeclaredBaseColumnZayit) ? DeclaredBaseColumnZayit
                    : null,
                HasBookBaseText = TableExists(connection, "book_base_text"),
                CategoryHasOrderIndex = ColumnExists(connection, "category", "orderIndex"),
                BookHasOrderIndex = ColumnExists(connection, "book", "orderIndex"),
                BookHasIsBaseBook = ColumnExists(connection, "book", "isBaseBook"),
                BookHasDependenceType = ColumnExists(connection, "book", "dependenceType"),
                BookColumns = new System.Collections.Generic.HashSet<string>(
                    System.Linq.Enumerable.Where(OptionalBookColumns, column => ColumnExists(connection, "book", column)),
                    StringComparer.Ordinal),
                BookHasHeDesc = ColumnExists(connection, "book", "heDesc"),
                BookHasCollectiveTitleHe = ColumnExists(connection, "book", "collectiveTitleHe"),
                LineHasCharCount = ColumnExists(connection, "line", "charCount"),
                LinkHasTargetLineIndex = ColumnExists(connection, "link", "targetLineIndex"),
                HasLinkAnchorTable = TableExists(connection, "link_anchor"),
                HasLineNoteTable = TableExists(connection, "line_note"),
                HasExternalLinkTable = TableExists(connection, "external_link"),
                HasLineTocTables = HasTables("line_toc", "tocEntry", "tocText"),
                HasBookVersionTables = HasTables("book_version", "version_line"),
                HasSchemaMeta = TableExists(connection, "schema_meta"),
                HasBookProtectionLevels = HasColumns("book_protection", "bookId", "level"),
                HasBookBanners = HasColumns("book_banner", "bookId", "bannerId") && HasColumns("banner", "id", "text"),
                HasBookAuthors = HasTables("book_author", "author"),
                HasBookPublicationPlaces = HasTables("book_pub_place", "pub_place"),
                HasBookPublicationDates = HasTables("book_pub_date", "pub_date"),
                HasBookTopics = HasTables("book_topic", "topic"),
                // The licence lives in a different place in each library schema.
                LicenseSource = HasColumns("book_version", "license") ? SeforimDbLicenseSource.Versions
                    : HasTables("book_edition", "license", "edition") ? SeforimDbLicenseSource.Editions
                    : SeforimDbLicenseSource.None,
            };
        }

        // Optional columns and tables (each library schema has its own set), probed with the rest.

        /// <summary><c>category.orderIndex</c> (sibling order) exists.</summary>
        public bool CategoryHasOrderIndex { get; private init; }
        /// <summary><c>book.orderIndex</c> exists.</summary>
        public bool BookHasOrderIndex { get; private init; }
        /// <summary><c>book.isBaseBook</c> exists.</summary>
        public bool BookHasIsBaseBook { get; private init; }
        /// <summary><c>book.dependenceType</c> exists.</summary>
        public bool BookHasDependenceType { get; private init; }
        /// <summary>The book columns the book-info query selects that a library may lack (a library
        /// built without link data has no connection flags), and Otzaria's own columns for a book kept as a file.</summary>
        private static readonly string[] OptionalBookColumns =
        {
            "totalLines", "hasTeamim", "hasTargumConnection", "hasReferenceConnection",
            "hasSourceConnection", "hasCommentaryConnection", "hasOtherConnection",
            "filePath", "fileType",
        };

        private System.Collections.Generic.HashSet<string> BookColumns { get; init; } = new();

        /// <summary>One of the optional <c>book</c> columns exists (see <see cref="OptionalBookColumns"/>).</summary>
        public bool BookHas(string column) => BookColumns.Contains(column);

        /// <summary><c>book.heDesc</c> exists.</summary>
        public bool BookHasHeDesc { get; private init; }
        /// <summary><c>book.collectiveTitleHe</c> exists.</summary>
        public bool BookHasCollectiveTitleHe { get; private init; }
        /// <summary><c>line.charCount</c> exists.</summary>
        public bool LineHasCharCount { get; private init; }
        /// <summary><c>link.targetLineIndex</c> exists (Zayit: yes, Otzaria: no).</summary>
        public bool LinkHasTargetLineIndex { get; private init; }
        /// <summary><c>link_anchor</c> exists (SeforimLibrary schema v2+).</summary>
        public bool HasLinkAnchorTable { get; private init; }
        /// <summary><c>line_note</c> exists (Otzaria schema 7+).</summary>
        public bool HasLineNoteTable { get; private init; }
        /// <summary><c>external_link</c> exists (an extra library's cross references, by target title).</summary>
        public bool HasExternalLinkTable { get; private init; }
        /// <summary><c>line_toc</c>, <c>tocEntry</c> and <c>tocText</c> exist (a line's TOC path can be read).</summary>
        public bool HasLineTocTables { get; private init; }
        /// <summary><c>book_version</c> and <c>version_line</c> both exist.</summary>
        public bool HasBookVersionTables { get; private init; }
        /// <summary><c>schema_meta</c> exists.</summary>
        public bool HasSchemaMeta { get; private init; }
        /// <summary><c>book_protection(bookId, level)</c> exists with those columns (schema 7+).</summary>
        public bool HasBookProtectionLevels { get; private init; }
        /// <summary><c>book_banner(bookId, bannerId)</c> and <c>banner(id, text)</c> exist with those columns.</summary>
        public bool HasBookBanners { get; private init; }
        /// <summary><c>book_author</c> + <c>author</c> exist.</summary>
        public bool HasBookAuthors { get; private init; }
        /// <summary><c>book_pub_place</c> + <c>pub_place</c> exist.</summary>
        public bool HasBookPublicationPlaces { get; private init; }
        /// <summary><c>book_pub_date</c> + <c>pub_date</c> exist.</summary>
        public bool HasBookPublicationDates { get; private init; }
        /// <summary><c>book_topic</c> + <c>topic</c> exist.</summary>
        public bool HasBookTopics { get; private init; }
        /// <summary>Where this schema keeps a book's licence and edition sources.</summary>
        public SeforimDbLicenseSource LicenseSource { get; private init; }

        /// <summary>Forgets every cached probe. For tests, and for a database swapped at runtime.</summary>
        public static void ClearCache() => SchemasByDatabasePath.Clear();

        /// <summary>True if the database has a table with this name (read by SeforimDbQueries).</summary>
        public static bool TableExists(DbConnection connection, string tableName)
            => SeforimDbQueries.ReadTableExists(connection, tableName);

        /// <summary>True if the named table has a column with this name (read by SeforimDbQueries).
        /// The table name is always one of our own literals, never caller input.</summary>
        public static bool ColumnExists(DbConnection connection, string tableName, string columnName)
            => SeforimDbQueries.ReadColumnExists(connection, tableName, columnName);
    }

    /// <summary>Where a library schema keeps book licences (<see cref="SeforimDbSchema.LicenseSource"/>).</summary>
    public enum SeforimDbLicenseSource
    {
        None,
        /// <summary><c>book_version.license</c>.</summary>
        Versions,
        /// <summary><c>book_edition</c> + <c>license</c> + <c>edition</c>.</summary>
        Editions,
    }
}
