using System;
using Microsoft.Data.Sqlite;

namespace KitveiHakodesh.Core.Common
{
    /// <summary>
    /// Opens SQLite connections with the right policy for what the caller is doing.
    ///
    /// There is no single correct connection string here, and picking the wrong one is
    /// silent rather than loud — hence one place that knows all three cases:
    ///
    ///   CorpusRead    the shipped, read-only databases (seforim, dictionary, catalog).
    ///                 MUST be Mode=ReadOnly. Pooled, with a page cache and mmap, because
    ///                 these are large and read constantly.
    ///   CorpusProbe   the same databases, when the point is to touch them as little as
    ///                 possible: read-only, unpooled, NO pragmas. Used by provenance
    ///                 fingerprinting, which exists to survive incidental churn and must not
    ///                 cause any.
    ///   BundledWrite  a shipped database being updated in place (the HebrewBooks catalog).
    ///                 Read-write and unpooled, and deliberately does NOT set WAL — see the
    ///                 warning on that method.
    ///   SegmentWrite  FtsLib's index segments. Pooling MUST be off — the writer does
    ///                 File.Move on a just-written file and a pooled handle blocks it.
    ///   UserData      user_settings.db (highlights and notes). WAL, no pooling, and a busy
    ///                 timeout, because another process (Zayit, a second instance) may be
    ///                 writing at the same time.
    ///
    /// PROVIDER-SWAP TRAP (MIGRATION-PLAN gotcha 5): System.Data.SQLite spelled read-only as
    /// "Read Only=True" / ReadOnly=true. Microsoft.Data.Sqlite does NOT recognise either — it
    /// silently ignores them and opens read-write. A corpus opened read-write grows -wal/-shm
    /// sidecars beside the user's database and fails outright on read-only media. The only
    /// spelling that works is Mode = SqliteOpenMode.ReadOnly, below.
    /// Likewise "Version=3" has no meaning here, and PageSize/CacheSize are PRAGMAs rather
    /// than connection-string options.
    /// </summary>
    public static class SqliteConnectionFactory
    {
        /// <summary>Page cache per connection, in KiB (negative = KiB, SQLite convention).
        /// 8 MB matches the pool the hosted app has been running with.</summary>
        private const int CorpusCacheSizeKib = -8192;

        /// <summary>Memory-mapped I/O window: 256 MB. The OS shares the mapping between
        /// connections, so this is cheap to repeat per connection.</summary>
        private const long CorpusMmapSizeBytes = 268435456;

        /// <summary>How long a writer waits for a competing writer before giving up.
        /// WAL allows many readers and ONE writer; without this, a second writer fails
        /// instantly with SQLITE_BUSY instead of waiting the moment out.</summary>
        private const int UserDataBusyTimeoutSeconds = 5;

        /// <summary>
        /// How long a write to a SHIPPED database waits for a reader to finish.
        ///
        /// Longer than the user-data timeout because the contention is different in kind. A
        /// search streams its rows while building results, which holds a read transaction for
        /// as long as that takes; a catalog update writing underneath it gets "database is
        /// locked" (verified — a reader that is merely OPEN does not block, one that is
        /// mid-enumeration does). The update is a slow background job that nobody is waiting
        /// on, so waiting out a search is exactly the right trade.
        /// </summary>
        private const int BundledWriteBusyTimeoutSeconds = 15;

        /// <summary>
        /// A shipped, read-only database. Opens read-only and applies the read pragmas.
        /// </summary>
        public static SqliteConnection OpenCorpusRead(string dbPath)
        {
            if (string.IsNullOrWhiteSpace(dbPath))
                throw new ArgumentException("dbPath is required", nameof(dbPath));

            var connectionString = new SqliteConnectionStringBuilder
            {
                DataSource = dbPath,
                Mode = SqliteOpenMode.ReadOnly,   // see PROVIDER-SWAP TRAP above
                Pooling = true,
            }.ConnectionString;

            var connection = new SqliteConnection(connectionString);
            connection.Open();

            // Per-connection, and only meaningful once open.
            Execute(connection,
                "PRAGMA cache_size=" + CorpusCacheSizeKib + ";" +
                "PRAGMA mmap_size=" + CorpusMmapSizeBytes + ";");

            return connection;
        }

        /// <summary>
        /// Puts a corpus-read connection back on the standard read policy before it returns to
        /// the pool. For a caller that tuned its own connection (the search corpus raises the
        /// page cache): pragmas live on the pooled handle, so the next borrower would inherit them.
        /// </summary>
        public static void RestoreCorpusReadPragmas(SqliteConnection connection)
        {
            Execute(connection,
                "PRAGMA cache_size=" + CorpusCacheSizeKib + ";" +
                "PRAGMA temp_store=DEFAULT;");
        }

        /// <summary>
        /// A shipped database, opened to be looked at rather than read from: read-only,
        /// unpooled, and no pragmas at all.
        ///
        /// The pragmas the read policy applies are per-connection and harmless, but the
        /// caller here is provenance fingerprinting — code whose whole purpose is to NOT
        /// react to incidental churn in the file. Opening it with the same policy as a
        /// hot read path invites exactly the sort of header or sidecar activity it is
        /// trying to see through. Unpooled so no handle outlives the check.
        /// </summary>
        public static SqliteConnection OpenCorpusProbe(string dbPath)
        {
            if (string.IsNullOrWhiteSpace(dbPath))
                throw new ArgumentException("dbPath is required", nameof(dbPath));

            var connectionString = new SqliteConnectionStringBuilder
            {
                DataSource = dbPath,
                Mode = SqliteOpenMode.ReadOnly,   // see PROVIDER-SWAP TRAP above
                Pooling = false,
            }.ConnectionString;

            var connection = new SqliteConnection(connectionString);
            connection.Open();
            return connection;
        }

        /// <summary>
        /// A database that SHIPS with the app, being updated in place — today only the
        /// HebrewBooks catalog.
        ///
        /// ⚠ DO NOT ADD journal_mode=WAL HERE. journal_mode is a persistent property of the
        /// FILE, so setting it once converts the shipped database for good, leaving -wal and
        /// -shm sidecars beside it. Every later reader then needs write access to the -shm
        /// file: on read-only media, or a per-machine install a user cannot write, the
        /// database stops being readable at all. WAL is right for user data, which is why it
        /// lives on that method and not this one.
        /// </summary>
        public static SqliteConnection OpenBundledWrite(string dbPath)
        {
            if (string.IsNullOrWhiteSpace(dbPath))
                throw new ArgumentException("dbPath is required", nameof(dbPath));

            var connectionString = new SqliteConnectionStringBuilder
            {
                DataSource = dbPath,
                Mode = SqliteOpenMode.ReadWrite,  // never Create: a missing catalog is a bug, not a blank one
                Pooling = false,
                DefaultTimeout = BundledWriteBusyTimeoutSeconds,
            }.ConnectionString;

            var connection = new SqliteConnection(connectionString);
            connection.Open();

            // WAIT for a reader rather than failing against it. Without this a catalog update
            // that lands while a search is streaming its rows throws "database is locked" and
            // loses that book. Covers one writer against readers, not writer against writer —
            // see the timeout constant's remarks. NOT journal_mode: see this method's remarks
            // for why WAL must never be set here.
            //
            // Belt and braces, deliberately: DefaultTimeout above already drives the provider's
            // own SQLITE_BUSY retry loop and seeds sqlite3_busy_timeout at Open. Setting the
            // PRAGMA explicitly costs nothing and keeps the intent visible at the call site.
            Execute(connection,
                "PRAGMA busy_timeout=" + (BundledWriteBusyTimeoutSeconds * 1000) + ";");

            return connection;
        }

        /// <summary>
        /// The COMPANION database of a library: derived data of ours (the stored tree order) kept in
        /// its own file beside the app and attached to the library's read connections as schema
        /// "companion" (SeforimDbQueries.AttachCompanionIfPresent), so SQL can join it like part of
        /// the library while the library file itself is never written. Opened here to be rebuilt:
        /// read-write, created when missing, unpooled, waiting out readers. Its own file, so DDL here
        /// cannot touch the library's schema version (which the search-index stamps read).
        /// </summary>
        public static SqliteConnection OpenCompanionWrite(string dbPath)
        {
            if (string.IsNullOrWhiteSpace(dbPath))
                throw new ArgumentException("dbPath is required", nameof(dbPath));

            var connectionString = new SqliteConnectionStringBuilder
            {
                DataSource = dbPath,
                Mode = SqliteOpenMode.ReadWriteCreate,
                Pooling = false,
                DefaultTimeout = BundledWriteBusyTimeoutSeconds,
            }.ConnectionString;

            var connection = new SqliteConnection(connectionString);
            connection.Open();
            Execute(connection, "PRAGMA busy_timeout=" + (BundledWriteBusyTimeoutSeconds * 1000) + ";");
            return connection;
        }

        /// <summary>
        /// An FtsLib index segment being written. Pooling off — see the class remarks.
        /// </summary>
        public static SqliteConnection OpenSegmentWrite(string dbPath)
        {
            if (string.IsNullOrWhiteSpace(dbPath))
                throw new ArgumentException("dbPath is required", nameof(dbPath));

            var connectionString = new SqliteConnectionStringBuilder
            {
                DataSource = dbPath,
                Mode = SqliteOpenMode.ReadWriteCreate,
                Pooling = false,                  // File.Move follows; a pooled handle blocks it
            }.ConnectionString;

            var connection = new SqliteConnection(connectionString);
            connection.Open();
            return connection;
        }

        /// <summary>
        /// The user annotations database. WAL so other processes can read and write
        /// concurrently, no pooling so no handle is held between calls, and a busy timeout
        /// so a competing writer waits rather than failing instantly.
        /// </summary>
        public static SqliteConnection OpenUserData(string dbPath)
        {
            if (string.IsNullOrWhiteSpace(dbPath))
                throw new ArgumentException("dbPath is required", nameof(dbPath));

            var connectionString = new SqliteConnectionStringBuilder
            {
                DataSource = dbPath,
                Mode = SqliteOpenMode.ReadWriteCreate,
                Pooling = false,
                DefaultTimeout = UserDataBusyTimeoutSeconds,
            }.ConnectionString;

            var connection = new SqliteConnection(connectionString);
            connection.Open();

            // journal_mode is a persistent property of the FILE, so setting it repeatedly is
            // harmless; busy_timeout is per-connection and must be set every time.
            Execute(connection,
                "PRAGMA journal_mode=WAL;" +
                "PRAGMA busy_timeout=" + (UserDataBusyTimeoutSeconds * 1000) + ";");

            return connection;
        }

        /// <summary>
        /// Another app's user database that we read and write in place - today Otzaria's
        /// personal_notes.db. Never created (ReadWrite, not ReadWriteCreate): no file, no open.
        /// No journal_mode pragma: the file's owner sets it (WAL in Otzaria). Unpooled, busy
        /// timeout, as <see cref="OpenUserData"/>: the owner app may be writing it right now.
        /// </summary>
        public static SqliteConnection OpenForeignUserData(string dbPath)
        {
            if (string.IsNullOrWhiteSpace(dbPath))
                throw new ArgumentException("dbPath is required", nameof(dbPath));

            var connectionString = new SqliteConnectionStringBuilder
            {
                DataSource = dbPath,
                Mode = SqliteOpenMode.ReadWrite,
                Pooling = false,
                DefaultTimeout = UserDataBusyTimeoutSeconds,
            }.ConnectionString;

            var connection = new SqliteConnection(connectionString);
            connection.Open();
            Execute(connection, "PRAGMA busy_timeout=" + (UserDataBusyTimeoutSeconds * 1000) + ";");
            return connection;
        }

        private static void Execute(SqliteConnection connection, string sql)
        {
            using var command = connection.CreateCommand();
            command.CommandText = sql;
            command.ExecuteNonQuery();
        }
    }
}
