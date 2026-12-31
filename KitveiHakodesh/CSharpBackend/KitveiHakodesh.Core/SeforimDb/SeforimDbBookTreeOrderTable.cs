using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using KitveiHakodesh.Core.Common;
using Microsoft.Data.Sqlite;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Each book's precedence (<see cref="SeforimDbBookTreeOrder"/>) SAVED, so ordering a handful of
    /// books is a primary-key lookup instead of loading every category and book to walk the tree.
    ///
    /// It lives in the COMPANION database: a sidecar SQLite file of ours, in the app's own folder
    /// (AppFileLocator, never beside the library), attached to every library connection as schema
    /// "companion" - so SQL joins it like part of the library while the library file is never
    /// written. (Writing DDL into the library file moved its schema version, which the search-index
    /// stamps read, and would have rebuilt both indexes for every user.)
    ///
    /// THINKING only (see Core/CLAUDE.md 5a): where the file is, when to rebuild, what counts as
    /// stale. The SQL is in SeforimDbSqlStrings.cs, the calls (ReadBookTreeOrderState,
    /// WriteBookTreeOrder, AttachCompanionIfPresent, ...) in SeforimDbQueries.cs.
    ///
    /// Two small tables in the companion:
    ///   book_tree_order(bookId PRIMARY KEY, treeOrder)   - the numbers
    ///   book_tree_order_state(signature)                 - what library content they were built from
    ///
    /// ONE companion file, for the library that is open. Rebuilt whenever the library changes: a
    /// switch to another library, an Otzaria or Zayit update, a patch or a whole new download of
    /// our own library. The library's file-changed stamp tells us to look again; the signature (the
    /// library's path and totals over the rows the walk reads) tells us whether the numbers are
    /// still right.
    ///
    /// NO FALLBACK: when the companion cannot be written (the app folder is read-only) there is no
    /// treeOrder - the readers answer nothing, nothing computes the order in memory instead.
    /// <see cref="BookTreeOrderUnavailableReason"/> says why.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private readonly object _treeOrderLock = new();
        /// <summary>The LIBRARY file stamp the companion was last verified (or failed) for.</summary>
        private (long Length, long Ticks) _treeOrderStamp;
        private bool _treeOrderReady;
        private string? _treeOrderUnavailableReason;

        /// <summary>Why the stored tree order is not available (null when it is, or not tried yet).</summary>
        public string? BookTreeOrderUnavailableReason
        {
            get { lock (_treeOrderLock) return _treeOrderUnavailableReason; }
        }

        /// <summary>
        /// The companion database file: ONE file, `seforim-db-companion.db`, inside the app folder. Named
        /// for what it is (the seforim db's companion), not for the tree order, because it can hold any
        /// other data derived from the library.
        /// It describes the library that is open now; switching library makes the signature differ (it
        /// names the library), so the tables are dropped and rebuilt for the new one - the file never
        /// mixes two libraries.
        /// </summary>
        private string CompanionDatabasePath() =>
            AppFileLocator.ResolveWritablePath(_isAdditionalLibrary ? AdditionalLibraryCompanionFileName(_databasePath!) : "seforim-db-companion.db");

        /// <summary>
        /// An additional library's OWN companion file (its stored related-book pairs, tree order, ...),
        /// one per library file, named by its full path. Never the main library's: each reader builds
        /// and reads only its own, so the two never overwrite each other. Its content is checked against
        /// the library file's stamp like the main one (a replaced file rebuilds it).
        /// </summary>
        internal static string AdditionalLibraryCompanionFileName(string libraryPath)
        {
            string key = Path.GetFullPath(libraryPath).ToLowerInvariant();
            byte[] hash = System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(key));
            return "seforim-db-companion-lib-" + Convert.ToHexString(hash, 0, 8).ToLowerInvariant() + ".db";
        }

        /// <summary>
        /// Makes sure the stored tree order exists and matches the library, building it when it
        /// does not. Cheap when nothing changed (a stat of the library file). A failure to write is
        /// not thrown: it returns false and keeps the reason, and is not retried until the library
        /// file changes.
        /// </summary>
        public bool EnsureBookTreeOrder()
        {
            if (!IsAvailable) return false;
            lock (_treeOrderLock)
            {
                (long Length, long Ticks) stamp = default;
                try
                {
                    stamp = DatabaseFileStamp();
                    if (stamp == _treeOrderStamp) return _treeOrderReady;
                    BuildBookTreeOrderIfStale();
                    _treeOrderReady = true;
                    _treeOrderUnavailableReason = null;
                }
                catch (Exception e) when (e is SqliteException or IOException or UnauthorizedAccessException)
                {
                    _treeOrderReady = false;
                    _treeOrderUnavailableReason = e.Message;
                }
                _treeOrderStamp = stamp;
                return _treeOrderReady;
            }
        }

        /// <summary>bookId -> tree order for the given books. Empty when the stored order is not
        /// available (see the class remarks); a book the library does not have is absent.</summary>
        public Dictionary<int, int> GetBookTreeOrders(List<int> bookIds)
        {
            if (bookIds is null || bookIds.Count == 0 || !EnsureBookTreeOrder()) return new Dictionary<int, int>();
            return ReadBookTreeOrders(bookIds);
        }

        private (long Length, long Ticks) DatabaseFileStamp()
        {
            var file = new FileInfo(_databasePath!);
            return (file.Length, file.LastWriteTimeUtc.Ticks);
        }

        /// <summary>The walk and the write, only when the companion's tables are missing or were built
        /// from other library content. The walk is the one whole-library read, once per library change.</summary>
        private void BuildBookTreeOrderIfStale()
        {
            var state = ReadBookTreeOrderState();
            string signature = LibraryOrderSignature(state, Path.GetFullPath(_databasePath!));
            if (state.TablesExist && string.Equals(state.StoredSignature, signature, StringComparison.Ordinal)) return;

            string companionPath = CompanionDatabasePath();
            Directory.CreateDirectory(Path.GetDirectoryName(companionPath)!);
            var (categories, books) = ReadBookTreeOrderInputs();
            WriteBookTreeOrder(SeforimDbBookTreeOrder.Compute(categories, books), signature, companionPath);
        }

        /// <summary>
        /// Which library this is (its path) and its totals over exactly what the walk reads - which
        /// categories exist, under which parent, in which sibling order; which books, in which
        /// category, in which order, which are base texts - written as one string. Weighted by id
        /// (in the SQL), so swapping two rows' positions changes it. A different library path is a
        /// different signature: a library switch rebuilds the companion.
        /// </summary>
        private static string LibraryOrderSignature(BookTreeOrderState state, string libraryPath) =>
            "v2;lib:" + libraryPath.ToLowerInvariant()
            + ";c:" + string.Join(",", Array.ConvertAll(state.CategoryTotals, n => n.ToString(CultureInfo.InvariantCulture)))
            + ";b:" + string.Join(",", Array.ConvertAll(state.BookTotals, n => n.ToString(CultureInfo.InvariantCulture)));
    }
}
