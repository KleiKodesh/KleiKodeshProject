using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading;
using Microsoft.Data.Sqlite;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// The related-books list's book-level facts, stored in the companion DB so opening the list
    /// never scans the 7M-row link table: every book pair of the dependant types and RELATED (links,
    /// first link, highest declared flag), the base-text coverage of each dependant pair, and each
    /// book's catalogue commentaries that have any link with it. About 0.5 MB.
    ///
    /// Built in the BACKGROUND (one low-priority thread, ~20-30 s, once per library version) the first
    /// time the list is opened with a library it was not built from - the library's path, size and
    /// last write (any app writing to the file: Otzaria, Zayit, Pardes, this app) or a new format.
    /// Until it is ready the list reads the link table live, as before; never waits for it.
    ///
    /// THINKING only (Core/CLAUDE.md 5): the SQL is in SeforimDbSqlStrings.cs, the calls in SeforimDbQueries.cs.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>Bump when what is stored changes: forces one rebuild.</summary>
        private const string RelatedBookPairsFormat = "rb1";

        private readonly object _relatedPairsLock = new();
        private (long Length, long Ticks) _relatedPairsStamp;
        private bool _relatedPairsReady;
        private bool _relatedPairsBuilding;
        /// <summary>The library stamp a build failed on: not retried until the file changes.</summary>
        private (long Length, long Ticks) _relatedPairsFailedStamp;
        private string? _relatedPairsUnavailableReason;

        /// <summary>Why the stored related-book pairs could not be built (null when fine).</summary>
        public string? RelatedBookPairsUnavailableReason
        {
            get { lock (_relatedPairsLock) return _relatedPairsUnavailableReason; }
        }

        /// <summary>
        /// Whether the companion's related-book tables match the library now. When they do not,
        /// starts their build in the background (once) and returns false: the caller reads live.
        /// Costs a file stat when nothing changed.
        /// </summary>
        /// <summary>Harness checks only: always read live (the baseline to compare the stored reads with).</summary>
        internal bool RelatedBookPairsDisabled { get; set; }

        internal bool RelatedBookPairsReady()
        {
            if (!IsAvailable || RelatedBookPairsDisabled) return false;
            lock (_relatedPairsLock)
            {
                (long Length, long Ticks) stamp;
                try { stamp = DatabaseFileStamp(); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return false; }
                if (stamp == _relatedPairsStamp && _relatedPairsReady) return true;
                if (_relatedPairsBuilding || stamp == _relatedPairsFailedStamp) return false;

                string signature = RelatedBookPairsSignature();
                string libraryStamp = LibraryStampText(stamp);
                try
                {
                    var (storedSignature, storedStamp) = ReadRelatedBookPairState();
                    if (string.Equals(storedSignature, signature, StringComparison.Ordinal)
                        && string.Equals(storedStamp, libraryStamp, StringComparison.Ordinal))
                    {
                        _relatedPairsStamp = stamp;
                        _relatedPairsReady = true;
                        return true;
                    }
                }
                catch (SqliteException) { /* unreadable companion: rebuilt below */ }

                _relatedPairsReady = false;
                _relatedPairsBuilding = true;
                var thread = new Thread(() => BuildRelatedBookPairs(stamp, signature, libraryStamp))
                {
                    IsBackground = true,
                    Priority = ThreadPriority.BelowNormal,
                    Name = "Related-book pairs build",
                };
                thread.Start();
                return false;
            }
        }

        /// <summary>Builds the tables now, on this thread (harness checks). True when written.</summary>
        internal bool BuildRelatedBookPairsNow()
        {
            var stamp = DatabaseFileStamp();
            lock (_relatedPairsLock)
            {
                if (_relatedPairsBuilding) return false;   // a background build is running
                _relatedPairsBuilding = true;
            }
            BuildRelatedBookPairs(stamp, RelatedBookPairsSignature(), LibraryStampText(stamp));
            lock (_relatedPairsLock) return _relatedPairsReady;
        }

        private string RelatedBookPairsSignature() =>
            RelatedBookPairsFormat + ";lib:" + Path.GetFullPath(_databasePath!).ToLowerInvariant();

        private static string LibraryStampText((long Length, long Ticks) stamp) =>
            string.Create(CultureInfo.InvariantCulture, $"{stamp.Length}:{stamp.Ticks}");

        private void BuildRelatedBookPairs((long Length, long Ticks) stamp, string signature, string libraryStamp)
        {
            try
            {
                List<int> dependantTypeIds, pairTypeIds;
                using (var db = OpenReadSession())
                {
                    var typeNames = db.ReadConnectionTypeNames();
                    dependantTypeIds = DependantTypeIds(typeNames);
                    pairTypeIds = new List<int>(dependantTypeIds);
                    foreach (var kv in typeNames)
                        if (kv.Value == "RELATED") pairTypeIds.Add(kv.Key);
                }

                var inputs = ReadRelatedBookPairInputs(pairTypeIds, dependantTypeIds);

                // GetLinkedCatalogCommentaryBooks for every book: its catalogue commentaries with
                // at least one link with it, either way.
                var catalog = inputs.CatalogCandidates
                    .Where(c => inputs.AnyLinkPairs.Contains(((long)c.BookId << 32) | (uint)c.CommentaryBookId)
                             || inputs.AnyLinkPairs.Contains(((long)c.CommentaryBookId << 32) | (uint)c.BookId))
                    .Distinct()
                    .ToList();

                string companionPath = CompanionDatabasePath();
                Directory.CreateDirectory(Path.GetDirectoryName(companionPath)!);
                WriteRelatedBookPairs(inputs, catalog, signature, libraryStamp, companionPath);

                lock (_relatedPairsLock)
                {
                    _relatedPairsStamp = stamp;
                    _relatedPairsReady = true;
                    _relatedPairsUnavailableReason = null;
                }
            }
            catch (Exception e)
            {
                // ANY failure: this runs on its own thread, where an escaping exception ends the app.
                // The list keeps reading live; retried when the library file changes.
                lock (_relatedPairsLock)
                {
                    _relatedPairsFailedStamp = stamp;
                    _relatedPairsUnavailableReason = "Related-book pairs could not be built: " + e;
                }
            }
            finally
            {
                lock (_relatedPairsLock) _relatedPairsBuilding = false;
            }
        }
    }
}
