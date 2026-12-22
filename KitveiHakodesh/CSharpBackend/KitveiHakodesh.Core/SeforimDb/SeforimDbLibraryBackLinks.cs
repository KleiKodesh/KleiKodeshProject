using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.Settings;
using Microsoft.Data.Sqlite;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Links of an EXTRA library seen from the MAIN library: a main book's commentary panel lists the
    /// library's books whose lines link to it (e.g. a library commentary whose lines name a Gemara
    /// line as their SOURCE).
    ///
    /// The library's <c>external_link</c> is indexed by SOURCE only and names its targets by title, so
    /// the reverse read needs an index of our own: per library, ONE small SQLite file beside the app
    /// (<c>seforim-db-library-links/&lt;library file name&gt;-&lt;stamp hash&gt;.db</c>) holding only the links whose target
    /// is a main-library book, titles resolved to book ids, keyed by (target book, target line). Built
    /// on the first panel read that needs it - one read of the library's links to the main library
    /// (314K rows for Otzarya-Unofficial-Books v53, ~7 MB of index) - and rebuilt when the library file
    /// changes or the main library changes (path, size and last-write of both files are the stamp). A panel read then reads only the rows
    /// of the lines on screen, aggregated and windowed in SQL.
    ///
    /// Types, as the main book sees them: SOURCE (the library line is based on the main line) shows the
    /// library book as a COMMENTARY; COMMENTARY / FOOTNOTES / TARGUM (the main line comments on the
    /// library line) show it as a SOURCE; REFERENCE and OTHER stay.
    ///
    /// NO FALLBACK: when the index cannot be written, the main books show no links of that library
    /// (the reason is kept per library: <see cref="LibraryBackLinkUnavailableReason"/>).
    /// THINKING only (Core/CLAUDE.md 5): the SQL is in SeforimDbLibraryBackLinkQueries.cs and
    /// SeforimDbSqlStrings.cs (ExternalLinksToMainLibrary).
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        private const string BackLinkFolder = "seforim-db-library-links";
        /// <summary>Raised when the index's layout or build rules change, so old files are rebuilt.</summary>
        private const int BackLinkFormat = 1;

        private readonly object _backLinkLock = new();
        /// <summary>slot -> (the stamp last checked, the ready index file or null, why not).</summary>
        private readonly Dictionary<int, (string Stamp, string? Path, string? Reason)> _backLinkIndexes = new();
        /// <summary>Slots whose index a thread is building now.</summary>
        private readonly HashSet<int> _backLinkBuilding = new();
        /// <summary>slot -> its last failed build: for which stamp, when, and why. The same stamp is
        /// tried again only after <see cref="BackLinkRetryAfter"/>, so a failing build does not rerun on every read.</summary>
        private readonly Dictionary<int, (string Stamp, DateTime AtUtc, string Reason)> _backLinkFailures = new();
        private static readonly TimeSpan BackLinkRetryAfter = TimeSpan.FromMinutes(10);

        /// <summary>The main-library lines a selection names, for the reverse read.</summary>
        private sealed record BackLinkTarget(int BookId, List<int>? LineIndexes, int From, int To);

        /// <summary>Why library <paramref name="slot"/>'s back-link index is not available (null when it is, or not tried yet).</summary>
        public string? LibraryBackLinkUnavailableReason(int slot)
        {
            lock (_backLinkLock)
                return _backLinkIndexes.TryGetValue(slot, out var known) ? known.Reason : (_backLinkFailures.TryGetValue(slot, out var failed) ? failed.Reason : null);
        }

        /// <summary>
        /// Builds every configured library's back-link index that is missing or stale, on the calling
        /// thread (seconds per library, once per library version). The host calls it in the background:
        /// at warm-up, after a library is added and after a library update is installed.
        /// </summary>
        public void PrepareAdditionalLibraryLinks()
        {
            foreach (var library in SeforimDbAdditionalLibraries.GetAll()) EnsureBackLinkIndex(library, build: true);
        }

        /// <summary>The configured extra libraries whose back-link index is ready: (slot, index file). A read
        /// never builds: a missing or stale index starts building in the background and is left out until ready.</summary>
        private List<(int Slot, string Path)> ReadyBackLinkIndexes()
        {
            var ready = new List<(int, string)>();
            foreach (var library in SeforimDbAdditionalLibraries.GetAll())
                if (EnsureBackLinkIndex(library, build: false) is { } path) ready.Add((library.Slot, path));
            return ready;
        }

        /// <summary>The "has links" flags a main book gets from the extra libraries' links to it: a book
        /// whose only links come from a library still shows its commentary panel. One key-prefix read per library.</summary>
        private void SetBackLinkFlags(BookInfo book, int mainBookId)
        {
            foreach (var (_, path) in ReadyBackLinkIndexes())
                foreach (string type in SeforimDbLibraryBackLinkQueries.ReadTypesOfTarget(path, mainBookId))
                    switch (type)
                    {
                        case "SOURCE": book.HasSourceConnection = 1; break;
                        case "REFERENCE": book.HasReferenceConnection = 1; break;
                        case "COMMENTARY": book.HasCommentaryConnection = 1; break;
                        case "OTHER": book.HasOtherConnection = 1; break;
                    }
        }

        /// <summary>Deletes a removed library's index files (those not open right now go at once; the rest
        /// on its next build, if it is added again) and forgets them.</summary>
        private void DeleteBackLinkIndexes(SeforimDbAdditionalLibrary library)
        {
            lock (_backLinkLock)
            {
                _backLinkIndexes.Remove(library.Slot);
                _backLinkFailures.Remove(library.Slot);
            }
            DeleteBackLinkFiles(library, keep: null);
        }

        /// <summary>
        /// The library's back-link index file when it is ready; null when the library has no external
        /// links, the index cannot be built, or it is being built. <paramref name="build"/>: build a missing
        /// or stale index on this thread; else start that build in the background (a read never waits).
        /// Cheap when nothing changed (two stats). The build runs OUTSIDE the lock.
        /// </summary>
        private string? EnsureBackLinkIndex(SeforimDbAdditionalLibrary library, bool build)
        {
            var file = new FileInfo(library.Path);
            if (!file.Exists || string.IsNullOrEmpty(_databasePath)) return null;
            var main = new FileInfo(_databasePath!);
            // The targets are main-library book ids: a changed main library rebuilds the index too.
            string stamp = string.Join("|", BackLinkFormat, Path.GetFullPath(library.Path), file.Length, file.LastWriteTimeUtc.Ticks,
                Path.GetFullPath(_databasePath!), main.Exists ? main.Length : 0, main.Exists ? main.LastWriteTimeUtc.Ticks : 0);
            lock (_backLinkLock)
            {
                // The file itself too: deleted by hand or by a removal, it is built again instead of failing every read.
                if (_backLinkIndexes.TryGetValue(library.Slot, out var known) && known.Stamp == stamp
                    && (known.Path == null || File.Exists(known.Path))) return known.Path;
                if (_backLinkFailures.TryGetValue(library.Slot, out var failed) && failed.Stamp == stamp
                    && DateTime.UtcNow - failed.AtUtc < BackLinkRetryAfter) return null;
                if (!_backLinkBuilding.Add(library.Slot)) return null;
            }
            if (!build)
            {
                // Not ready: built in the background, so no read waits seconds for it. A failure is kept
                // as the reason (LibraryBackLinkUnavailableReason) and tried again on a later read.
                System.Threading.Tasks.Task.Run(() => BuildBackLinkIndex(library, stamp));
                return null;
            }
            return BuildBackLinkIndex(library, stamp);
        }

        /// <summary>Builds the index for <paramref name="stamp"/> (the caller holds the slot's building mark) and records the outcome.</summary>
        private string? BuildBackLinkIndex(SeforimDbAdditionalLibrary library, string stamp)
        {
            string? path = null;
            string? reason = null;
            bool keep = false;
            try
            {
                path = BuildBackLinkIndexIfStale(library, stamp);
                if (path == null) reason = "the library has no external links";
                keep = true;
            }
            catch (Exception e)
            {
                // Kept as the reason (LibraryBackLinkUnavailableReason), not thrown: one library's broken file
                // must not stop the others' builds or the read that started this one.
                reason = e.GetType().Name + ": " + e.Message;
            }
            finally
            {
                bool stillConfigured = SeforimDbAdditionalLibraries.GetAllIncludingDisabled()
                    .Any(l => l.Slot == library.Slot && string.Equals(l.Path, library.Path, StringComparison.OrdinalIgnoreCase));
                lock (_backLinkLock)
                {
                    _backLinkBuilding.Remove(library.Slot);
                    if (!stillConfigured) { }   // removed while building: record nothing, its file goes below
                    else if (keep) { _backLinkIndexes[library.Slot] = (stamp, path, reason); _backLinkFailures.Remove(library.Slot); }
                    else _backLinkFailures[library.Slot] = (stamp, DateTime.UtcNow, reason ?? "the build stopped with an unexpected error");
                }
                if (!stillConfigured) { DeleteBackLinkFiles(library, keep: null); path = null; }
            }
            return path;
        }

        /// <summary>The index file of <paramref name="stamp"/>: one name per stamp, so a new build never
        /// replaces a file a read may have open; older files of the library are removed when free.</summary>
        private static string BackLinkIndexPath(SeforimDbAdditionalLibrary library, string stamp, out string prefix)
        {
            var name = new StringBuilder();
            foreach (char c in Path.GetFileNameWithoutExtension(library.Path))
                name.Append(Array.IndexOf(Path.GetInvalidFileNameChars(), c) >= 0 ? '_' : c);
            // The library's full path in the name too: two libraries with the same file name never share files.
            string ofPath = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
                Encoding.UTF8.GetBytes(Path.GetFullPath(library.Path).ToUpperInvariant())), 0, 4);
            prefix = name + "-" + ofPath + "-";
            string hash = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(stamp)), 0, 6);
            return Path.Combine(AppFileLocator.ResolveWritablePath(BackLinkFolder), prefix + hash + ".db");
        }

        /// <summary>The index file for <paramref name="stamp"/>: the one on disk when it was built for it,
        /// else a new one (written beside it, then renamed: a file of that name is always complete).</summary>
        private string? BuildBackLinkIndexIfStale(SeforimDbAdditionalLibrary library, string stamp)
        {
            var reader = ReaderOfLibrary(library.Slot);
            if (reader == null || !reader.CurrentSchema().HasExternalLinkTable) return null;
            string path = BackLinkIndexPath(library, stamp, out string prefix);
            if (!File.Exists(path) || SeforimDbLibraryBackLinkQueries.ReadStamp(path) != stamp)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                string building = path + ".building";
                if (File.Exists(building)) File.Delete(building);
                SeforimDbLibraryBackLinkQueries.Write(building, BackLinkRowsOf(reader), stamp);
                File.Move(building, path, overwrite: true);
            }
            DeleteBackLinkFiles(library, keep: path);
            return path;
        }

        /// <summary>This library's index files other than <paramref name="keep"/>: removed now when nothing
        /// has them open, else on a later build. Only names of its builds (prefix + 12 hex digits + ".db...").</summary>
        private static void DeleteBackLinkFiles(SeforimDbAdditionalLibrary library, string? keep)
        {
            string any = BackLinkIndexPath(library, "", out string prefix);
            string folder = Path.GetDirectoryName(any)!;
            if (!Directory.Exists(folder)) return;
            foreach (string old in Directory.GetFiles(folder, prefix + "*"))
            {
                if (keep != null && string.Equals(old, keep, StringComparison.OrdinalIgnoreCase)) continue;
                string rest = Path.GetFileName(old).Substring(prefix.Length);
                if (rest.Length < 12 || !rest[..12].All(Uri.IsHexDigit) || !rest[12..].StartsWith(".db", StringComparison.Ordinal)) continue;
                try { File.Delete(old); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
        }

        /// <summary>The library's links to main-library books, targets resolved to book ids (each distinct
        /// title once), types as the main book sees them.</summary>
        private IEnumerable<LibraryBackLinkRow> BackLinkRowsOf(SeforimDbQueries reader)
        {
            var bookOfTitle = new Dictionary<string, int>(StringComparer.Ordinal);
            foreach (var (sourceBook, sourceLine, title, targetLine, type) in reader.ReadExternalLinksToMainLibrary())
            {
                if (ReverseExternalConnectionType(type) is not { } seen) continue;
                if (!bookOfTitle.TryGetValue(title, out int targetBook))
                    bookOfTitle[title] = targetBook = FindBookByTitle(title).BookId;
                if (targetBook == 0) continue;
                yield return new LibraryBackLinkRow(targetBook, targetLine, sourceBook, sourceLine, seen);
            }
        }

        /// <summary>The panel type a main book shows a library link to it as; null for one it does not show.</summary>
        private static string? ReverseExternalConnectionType(string type) => CanonicalExternalConnectionType(type) switch
        {
            "SOURCE" => "COMMENTARY",
            "COMMENTARY" or "TARGUM" => "SOURCE",
            "REFERENCE" => "REFERENCE",
            "OTHER" => "OTHER",
            _ => null,
        };

        /// <summary>The main-library lines of a selection: its line ids' book and indexes, else its book's range.</summary>
        private BackLinkTarget? BackLinkTargetOf(List<int> lineIds, int bookId, int from, int to)
        {
            if (lineIds.Count > 0)
            {
                var positions = ReadLinePositions(lineIds.ConvertAll(id => (long)id));
                if (positions.Count == 0) return null;
                int book = positions[0].BookId;
                return new BackLinkTarget(book, positions.Where(p => p.BookId == book).Select(p => p.LineIndex).Distinct().ToList(), 0, 0);
            }
            return bookId > 0 && to > from ? new BackLinkTarget(bookId, null, from, to) : null;
        }

        /// <summary>The panel groups of the extra libraries' links to the target lines: (global book id,
        /// type, line count, direction - 2 for a base text, as the main library's reverse lookup).</summary>
        private List<CountedGroup> BackLinkGroupCounts(CommentaryReadContext context)
        {
            var groups = new List<CountedGroup>();
            if (context.BackTarget is not { } target) return groups;
            foreach (var (slot, path) in context.BackIndexes)
                foreach (var (sourceBook, type, count) in SeforimDbLibraryBackLinkQueries.ReadGroupCounts(path, target.BookId, target.LineIndexes, target.From, target.To))
                    groups.Add(new CountedGroup(SeforimDbLibraryId.ToGlobalSmall(slot, sourceBook), type, count,
                        type == "SOURCE" ? 2 : 1, new List<ExternalLinkGroupKey>()));
            return groups;
        }

        /// <summary>The back-link index of a library book's group in this selection; null when none.</summary>
        private static (string Path, int LocalBookId)? BackLinkIndexOfGroup(CommentaryReadContext context, int globalBookId)
        {
            if (context.BackTarget == null || globalBookId < SeforimDbLibraryId.SmallIdBand) return null;
            var (slot, local) = SeforimDbLibraryId.ResolveSmall(globalBookId);
            foreach (var (s, path) in context.BackIndexes) if (s == slot) return (path, local);
            return null;
        }

        /// <summary>Positions [offset, offset + limit) of a library book's group: its line indexes, in order.</summary>
        private static List<int> BackLinkGroupWindow(CommentaryReadContext context, int globalBookId, string type, int offset, int limit)
        {
            if (BackLinkIndexOfGroup(context, globalBookId) is not { } index) return new List<int>();
            var t = context.BackTarget!;
            return SeforimDbLibraryBackLinkQueries.ReadGroupWindow(index.Path, t.BookId, t.LineIndexes, t.From, t.To, index.LocalBookId, type, offset, limit);
        }

        /// <summary>A library book's group's runs of consecutive lines.</summary>
        private static List<(int First, int Last, int Position)> BackLinkGroupRuns(CommentaryReadContext context, int globalBookId, string type)
        {
            if (BackLinkIndexOfGroup(context, globalBookId) is not { } index) return new List<(int, int, int)>();
            var t = context.BackTarget!;
            return SeforimDbLibraryBackLinkQueries.ReadGroupRuns(index.Path, t.BookId, t.LineIndexes, t.From, t.To, index.LocalBookId, type);
        }
    }
}
