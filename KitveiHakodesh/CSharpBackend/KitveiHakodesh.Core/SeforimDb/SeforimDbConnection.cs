using System;
using System.IO;
using Microsoft.Data.Sqlite;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Finding, opening and schema-probing the seforim database — the plumbing every query in
    /// <see cref="SeforimDbQueries"/> sits on. Same class, split across two files: this one is
    /// how the queries reach the database, the other is what they ask it.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private readonly string? _databasePath;

        /// <summary>Finds the user's database the way the app does — the saved setting first,
        /// then the known install locations.</summary>
        public SeforimDbQueries()
            : this(SeforimDbPathResolver.Resolve().Path)
        {
        }

        /// <param name="databasePath">An explicit path, or null for "no database configured".</param>
        public SeforimDbQueries(string? databasePath)
        {
            _databasePath = databasePath;
        }

        /// <summary>The resolved path, or null when none was found. A non-null value is not a
        /// promise the file is still there — see <see cref="IsAvailable"/>.</summary>
        public string? DatabasePath => _databasePath;

        /// <summary>Whether there is a database to read. False means the user has not chosen
        /// one, or the one they chose has moved.</summary>
        public bool IsAvailable => !string.IsNullOrWhiteSpace(_databasePath) && File.Exists(_databasePath);

        /// <summary>
        /// Warms the cold paths so the user's first real query does not pay for them: loading
        /// the SQLite native library, opening the first pooled connection, and running the hot read
        /// paths once (the catalog's top level - the page holds no catalog, it loads folders lazily).
        ///
        /// Runs SYNCHRONOUSLY and throws what it hits. Deciding to do this on a background
        /// thread, and what to do when it fails, is the host's call — the version this replaces
        /// made both decisions itself with a fire-and-forget Task.Run and an empty catch.
        /// </summary>
        public void Warmup()
        {
            if (!IsAvailable) return;

            GetCategoryContents(null);
            EnsureBookTreeOrder();
            GetBookById(1);
            GetLinesPaged(1, 1, 0);
        }

        /// <summary>Opens a read-only connection, or throws if there is nothing to open.</summary>
        private SqliteConnection Open()
        {
            if (string.IsNullOrWhiteSpace(_databasePath))
                throw SeforimDbUnavailableException.NotConfigured();

            var file = new FileInfo(_databasePath!);
            if (!file.Exists)
                throw SeforimDbUnavailableException.NotOnDisk(_databasePath!);

            ForgetShapeIfFileChanged(file);
            var connection = SqliteConnectionFactory.OpenCorpusRead(_databasePath!);
            // The companion (our derived data, in the app folder) joins the library as schema "companion".
            AttachCompanionIfPresent(connection, CompanionDatabasePath());
            return connection;
        }

        /// <summary>Size + last-write of the file the remembered shape and catalog came from.</summary>
        private (long Length, long Ticks) _shapeFileStamp;
        private readonly object _shapeLock = new();

        /// <summary>
        /// The database can be replaced or updated IN PLACE (an Otzaria update, the user
        /// copying in another library) - same path, different tables. Everything this
        /// instance remembers about the file (what tables/columns it has, the catalog) is
        /// dropped when the file's size or last-write changes, so the next query probes the
        /// new file. A stat per open: microseconds. SeforimDbSchema keys its own cache the same way.
        /// </summary>
        /// <summary>The same stat check Open() makes, for caches served without opening (the
        /// hidden shelf): a changed file drops them first.</summary>
        private void ForgetIfLibraryFileChanged()
        {
            if (string.IsNullOrWhiteSpace(_databasePath)) return;
            var file = new FileInfo(_databasePath!);
            if (file.Exists) ForgetShapeIfFileChanged(file);
        }

        private void ForgetShapeIfFileChanged(FileInfo file)
        {
            var stamp = (file.Length, file.LastWriteTimeUtc.Ticks);
            lock (_shapeLock)
            {
                if (stamp == _shapeFileStamp) return;
                bool firstOpen = _shapeFileStamp == default;
                _shapeFileStamp = stamp;
                if (firstOpen) return;
                _bookHasDependenceType = null;
                _lineHasCharCount = null;
                _linkHasTargetLineIndex = null;
                _hasLinkAnchorTable = null;
                _hasLineNoteTable = null;
                _hasBookVersionTables = null;
            }
            ClearCatalogCache();
        }

        /// <summary>
        /// The shape of the database behind an open connection: whether line text sits in the
        /// `line_content` sidecar, whether it is compressed, whether alternate versions exist.
        /// Probed once per database file and cached, so asking per query is free.
        ///
        /// Every query that reads line text needs this, because the SQL itself differs - on a
        /// schema-6 database `line` has no `content` column at all, so the old statements do
        /// not merely return compressed bytes, they fail outright.
        /// </summary>
        private SeforimDbSchema SchemaOf(SqliteConnection connection)
            => SeforimDbSchema.ForDatabase(connection, _databasePath!);

        /// <summary>
        /// A codec for decoding line content read over this connection.
        ///
        /// Built per connection rather than cached on the instance: it holds a zstd
        /// decompressor with a reusable buffer and is NOT safe to share across threads, and
        /// these query methods are called concurrently. A legacy database gets the shared
        /// no-op codec, so the only real cost is on compressed databases, where it is loading
        /// the dictionary once per connection.
        /// </summary>
        private static SeforimDbLineContentCodec CodecFor(SqliteConnection connection)
            => SeforimDbLineContentCodec.Create(connection);

        /// <summary>The probed shape of this database (harness use).</summary>
        internal SeforimDbSchema ProbeSchemaForTests()
        {
            using var conn = Open();
            return SchemaOf(conn);
        }

        /// <summary>True if <paramref name="table"/> has a column named <paramref name="column"/>.</summary>
        private static bool ColumnExists(SqliteConnection connection, string table, string column)
        {
            using var command = connection.CreateCommand();
            command.CommandText = $"PRAGMA table_info({table})";
            using var reader = command.ExecuteReader();
            while (reader.Read())
                if (string.Equals(reader.GetString(1), column, StringComparison.Ordinal)) return true;
            return false;
        }

        /// <summary>True if the database has a table named <paramref name="table"/>. Whole
        /// tables, not just columns, differ across seforim-DB schema versions — link_anchor
        /// only exists from SeforimLibrary schema v2 on.</summary>
        private static bool TableExists(SqliteConnection connection, string table)
        {
            using var command = connection.CreateCommand();
            command.CommandText = "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = @t LIMIT 1";
            command.Parameters.AddWithValue("@t", table);
            return command.ExecuteScalar() != null;
        }
    }
}
