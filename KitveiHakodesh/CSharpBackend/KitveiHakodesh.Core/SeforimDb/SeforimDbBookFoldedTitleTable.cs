using System;
using System.Collections.Generic;
using System.IO;
using Microsoft.Data.Sqlite;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Each book's FOLDED title (<see cref="SeforimDbQueries.FoldTitle"/>) saved in the companion
    /// database, so finding books by name (<see cref="SeforimDbQueries.FindBooksByName"/>: the
    /// daily-learning cards at every start) is an index lookup instead of a scan of every title.
    /// The scan ran up to ~160 instr() calls per book row and returned thousands of candidates
    /// (CI, 14 cards: 55-200 ms during startup).
    ///
    /// Same companion file and rules as the stored tree order (SeforimDbBookTreeOrderTable.cs).
    /// Built from every book's title - the one whole read of the book table, once per library file
    /// change: the state row keeps the library file's path, size and write time, and any difference
    /// rebuilds the table, so a changed title is never served stale.
    ///
    /// THINKING only (Core/CLAUDE.md 5): the SQL is in SeforimDbSqlStrings.cs, the calls
    /// (ReadBookFoldedTitleStamp, ReadAllBookTitles, WriteBookFoldedTitles, ReadBooksByFoldedTitles)
    /// in SeforimDbQueries.cs. When the companion cannot be written, the callers keep the scan.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private readonly object _foldedTitleLock = new();
        /// <summary>The library file stamp the stored folded titles were last verified (or failed) for.</summary>
        private (long Length, long Ticks) _foldedTitleStamp;
        private bool _foldedTitleReady;

        /// <summary>
        /// Makes sure the stored folded titles exist and were built from the library file as it is
        /// now, building them when not. Cheap when nothing changed (a stat of the library file). A
        /// failure to write returns false and is not retried until the library file changes.
        /// </summary>
        internal bool EnsureBookFoldedTitles()
        {
            if (!IsAvailable) return false;
            lock (_foldedTitleLock)
            {
                (long Length, long Ticks) stamp = default;
                try
                {
                    stamp = DatabaseFileStamp();
                    if (stamp == _foldedTitleStamp) return _foldedTitleReady;
                    string libraryPath = Path.GetFullPath(_databasePath!);
                    var stored = ReadBookFoldedTitleStamp();
                    if (stored is not { } s || !string.Equals(s.Path, libraryPath, StringComparison.OrdinalIgnoreCase)
                        || s.Length != stamp.Length || s.Ticks != stamp.Ticks)
                    {
                        string companionPath = CompanionDatabasePath();
                        Directory.CreateDirectory(Path.GetDirectoryName(companionPath)!);
                        var rows = new List<(string Fold, int Id)>();
                        foreach (var (id, title) in ReadAllBookTitles()) rows.Add((FoldTitle(title), id));
                        WriteBookFoldedTitles(rows, libraryPath, stamp.Length, stamp.Ticks, companionPath);
                    }
                    _foldedTitleReady = true;
                }
                catch (Exception e) when (e is SqliteException or IOException or UnauthorizedAccessException)
                {
                    _foldedTitleReady = false;
                }
                _foldedTitleStamp = stamp;
                return _foldedTitleReady;
            }
        }
    }
}
