using System;
using System.Collections.Generic;
using System.IO;
using KitveiHakodesh.Core.Settings;
using KitveiHakodesh.Core.UserAnnotations;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// A newer version of an extra library can give its lines new ids (version 54 of the community library
    /// numbered every line again). The user's highlights, notes and bookmarks on its books hold line ids, so
    /// without this they would point at lines that no longer exist or, worse, at other lines.
    ///
    /// A line keeps its place in its book (the same book id, the same line index) even when its id changes, so
    /// each row follows its line there: old id -> (book, line index) in the OLD file -> id at that place in the NEW
    /// file. Done in ONE database transaction that is committed only after the new file has replaced the old one
    /// (<see cref="Commit"/>), so a failed swap leaves the rows as they were. A row whose line has no place in the
    /// new file (its book was removed) is left as it is, and counted.
    /// THINKING only: the rows and lines are read by the user-annotation and library calls.
    /// </summary>
    internal sealed class SeforimDbLibraryAnnotationMigration : IDisposable
    {
        private readonly UserAnnotationLineMigration _session;

        private SeforimDbLibraryAnnotationMigration(UserAnnotationLineMigration session, int moved, int unchanged, int unmatched)
        {
            _session = session;
            Moved = moved; Unchanged = unchanged; Unmatched = unmatched;
        }

        /// <summary>Lines whose rows (highlights, notes, bookmarks) now point at the line's new id.</summary>
        public int Moved { get; }
        /// <summary>Lines whose id is the same in both versions.</summary>
        public int Unchanged { get; }
        /// <summary>Lines the new file has no place for (their book was removed): their rows were left alone.</summary>
        public int Unmatched { get; }

        /// <summary>A sentence for the settings page, or empty when nothing needed moving.</summary>
        public string Notice => Moved == 0 && Unmatched == 0 ? "" :
            "Your highlights, notes and bookmarks on " + Moved + " lines of this library followed them to the new version" +
            (Unmatched > 0 ? "; those on " + Unmatched + " lines of a book that is no longer in it were left as they were." : ".");

        /// <summary>
        /// Prepares the move for the library in <paramref name="slot"/> going from <paramref name="oldPath"/> to
        /// <paramref name="newPath"/>: null when the user has no rows on its books. The rows are changed inside an
        /// open transaction; call <see cref="Commit"/> once the new file is in place, else dispose to roll back.
        /// </summary>
        public static SeforimDbLibraryAnnotationMigration? Begin(int slot, string oldPath, string newPath)
        {
            string? main = SeforimDbPathResolver.Resolve().Path;
            if (string.IsNullOrWhiteSpace(main)) return null;
            string userDatabase = UserAnnotationStore.DeriveDatabasePath(main!);
            if (!File.Exists(userDatabase)) return null;

            long lo = (long)slot * SeforimDbLibraryId.SmallIdBand, hi = lo + SeforimDbLibraryId.SmallIdBand - 1;
            var session = new UserAnnotationLineMigration(userDatabase);
            try
            {
                var wanted = session.LineIdsInBookRange(lo, hi);
                var locals = new List<long>(wanted.Count);
                foreach (long id in wanted)
                {
                    var (idSlot, local) = SeforimDbLibraryId.ResolveLarge(id);
                    if (idSlot == slot) locals.Add(local);
                }
                if (locals.Count == 0) { session.Dispose(); return null; }

                var anchors = SeforimDbQueries.ForAdditionalLibrary(oldPath).ReadLineAnchors(locals);
                var positions = new List<(int BookId, int LineIndex)>(anchors.Count);
                foreach (var a in anchors) positions.Add((a.BookId, a.LineIndex));
                var atNewIds = SeforimDbQueries.ForAdditionalLibrary(newPath).ReadLineIdsAtAnchors(positions);

                var map = new Dictionary<long, long>();
                int unchanged = 0, unmatched = locals.Count - anchors.Count;
                foreach (var a in anchors)
                {
                    if (!atNewIds.TryGetValue((a.BookId, a.LineIndex), out long newLocal)) { unmatched++; continue; }
                    if (newLocal == a.LineId) { unchanged++; continue; }
                    map[SeforimDbLibraryId.ToGlobalLarge(slot, a.LineId)] = SeforimDbLibraryId.ToGlobalLarge(slot, newLocal);
                }
                if (map.Count > 0) session.Remap(lo, hi, map);
                return new SeforimDbLibraryAnnotationMigration(session, map.Count, unchanged, unmatched);
            }
            catch
            {
                session.Dispose();
                throw;
            }
        }

        /// <summary>Keeps the moved rows (the new file is in place).</summary>
        public void Commit() => _session.Commit();

        public void Dispose() => _session.Dispose();
    }
}
