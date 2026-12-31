using System;
using System.IO;
using Microsoft.Data.Sqlite;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Finding and opening the seforim database, and forgetting what was learnt about a file
    /// that changed — the plumbing every query in <see cref="SeforimDbQueries"/> sits on. Same
    /// class, split across files: this one is how the queries reach the database, SeforimDbQueries.cs
    /// is what they ask it (the table/column probes included). No SQL text here.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private readonly string? _databasePath;

        /// <summary>True for an instance that reads ONE additional library file on its own, as if it were
        /// the primary: it joins no companion and attaches no other library (see
        /// <see cref="ForAdditionalLibrary"/>).</summary>
        private readonly bool _isAdditionalLibrary;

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

        private SeforimDbQueries(string databasePath, bool isAdditionalLibrary)
            : this(databasePath)
        {
            _isAdditionalLibrary = isAdditionalLibrary;
        }

        /// <summary>The reader of one additional library file. Every query of this class works on it
        /// unchanged, with that file's own schema probe and compression dictionary; ids it returns are
        /// the library's LOCAL ids (the routing code lifts them into the global id space).</summary>
        internal static SeforimDbQueries ForAdditionalLibrary(string libraryPath) => new(libraryPath, true);

        /// <summary>A reader for building the search indexes: it sees every added library, switched off ones too,
        /// so an index built while a library is off still holds that library's books in the right order and folders
        /// (the searches hide them at query time, SeforimDbLibraryBookFilter.cs; switching never rebuilds an index).</summary>
        internal static SeforimDbQueries ForIndexBuild(string databasePath) => new(databasePath) { _includeDisabledLibraries = true };

        private bool _includeDisabledLibraries;

        /// <summary>The added libraries this reader works with: the switched-on ones, or all of them for an index build.</summary>
        internal System.Collections.Generic.IReadOnlyList<KitveiHakodesh.Core.Settings.SeforimDbAdditionalLibrary> LibrariesInUse() =>
            _includeDisabledLibraries
                ? KitveiHakodesh.Core.Settings.SeforimDbAdditionalLibraries.GetAllIncludingDisabled()
                : KitveiHakodesh.Core.Settings.SeforimDbAdditionalLibraries.GetAll();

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
            EnsureHeadwordIndex();
            GetBookById(1);
            GetLinesPaged(1, 1, 0);
            PrepareAdditionalLibraryLinks();   // extra libraries' links to main books (seconds, once per library version)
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
            // The companion (our derived data, in the app folder) joins the library as schema "companion";
            // an additional library's reader joins its own companion (CompanionDatabasePath) and no other library.
            AttachCompanionIfPresent(connection, CompanionDatabasePath());
            if (_isAdditionalLibrary) return connection;
            // Extra libraries the user added join as schemas lib1, lib2, ... (none configured: nothing happens).
            AttachAdditionalLibraries(connection);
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
                _schemaFacts = null;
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
        internal SeforimDbSchema ProbeSchemaForTests() => ReadSchema();
    }
}
