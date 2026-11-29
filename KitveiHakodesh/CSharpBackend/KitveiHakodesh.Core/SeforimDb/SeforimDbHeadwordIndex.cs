using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using Microsoft.Data.Sqlite;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>One headword line found for a lookup: the indexed word it matched on (empty on a
    /// live search), the book, and the line with its text.</summary>
    public sealed record SeforimDbHeadwordLine(string Word, string BookTitle, int LineId, int BookId, int LineIndex, string Content);

    /// <summary>
    /// Finds the dictionary's reference-work entries (SeforimDbHeadwordSources) in the library.
    ///
    /// PLAIN library (Zayit, older Otzaria): the text is searched live with LIKE - no index.
    ///
    /// COMPRESSED library: LIKE cannot see into compressed text, so the headwords are extracted
    /// into the companion DB (tables headword, headword_book, headword_state) and looked up there.
    /// Built when missing: on first launch with a library the user already has, after a download.
    /// Kept current PER BOOK: each indexed book stores a fingerprint of its stored line bytes
    /// (read without unpacking); when the library file changes, only books whose fingerprint
    /// moved are re-read, new books are added, gone books dropped. Nothing changed = no write.
    /// The library file stamp (size + last write, saved with the index) gates even the fingerprint
    /// check, so an unchanged library costs a stat - also on the next launch.
    ///
    /// THINKING only (Core/CLAUDE.md 5): the SQL is in SeforimDbSqlStrings.cs, the calls in SeforimDbQueries.cs.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>Bump when extraction or tokenising changes: forces one full rebuild.</summary>
        private const string HeadwordIndexFormat = "h2";

        private readonly object _headwordLock = new();
        private (long Length, long Ticks) _headwordStamp;
        private bool _headwordCompressed;
        private bool _headwordReady;
        private string? _headwordUnavailableReason;

        /// <summary>Why the headword index could not be built (null when fine, or not needed).</summary>
        public string? HeadwordIndexUnavailableReason
        {
            get { lock (_headwordLock) return _headwordUnavailableReason; }
        }

        /// <summary>
        /// Makes sure lookups can run: on a compressed library, builds or updates the companion's
        /// headword index. Cheap when the library file did not change. False when a compressed
        /// library's index could not be written (reason kept, retried after the next library change).
        /// </summary>
        public bool EnsureHeadwordIndex()
        {
            if (!IsAvailable) return false;
            lock (_headwordLock)
            {
                (long Length, long Ticks) stamp = default;
                try
                {
                    stamp = DatabaseFileStamp();
                    if (stamp == _headwordStamp) return _headwordReady;
                    _headwordCompressed = UpdateHeadwordIndex(stamp);
                    _headwordReady = true;
                    _headwordUnavailableReason = null;
                }
                catch (Exception e) when (e is SqliteException or IOException or UnauthorizedAccessException)
                {
                    _headwordReady = false;
                    _headwordUnavailableReason = e.Message;
                }
                _headwordStamp = stamp;
                return _headwordReady;
            }
        }

        /// <summary>
        /// Headword lines of one reference work (<paramref name="source"/>, a SeforimDbHeadwordSources
        /// name) whose headword answers <paramref name="term"/> at one tier: "exact", "prefix"
        /// (starts with, not equal) or "contains" (contains, not starting with). At most 50, one per line.
        /// </summary>
        public List<SeforimDbHeadwordLine> FindHeadwordLines(string source, string term, string mode)
        {
            var found = new List<SeforimDbHeadwordLine>();
            var src = SeforimDbHeadwordSources.ByName(source);
            if (src is null || string.IsNullOrEmpty(term) || !EnsureHeadwordIndex()) return found;

            bool compressed;
            lock (_headwordLock) compressed = _headwordCompressed;
            string likeTerm = EscapeLike(term);
            var seen = new HashSet<(int, int)>();

            if (compressed)
            {
                foreach (var line in ReadHeadwordLines(source, term, likeTerm, mode))
                    if (seen.Add((line.BookId, line.LineIndex))) found.Add(line);
                return found;
            }

            var bookIds = ReadHeadwordSourceBooks(src.Title, src.TitleIsPattern).Select(b => b.Id).ToList();
            var candidates = ReadHeadwordLinesLive(bookIds, src.LineLike, likeTerm);
            var matched = new List<(string Word, SeforimDbHeadwordLine Line)>();
            foreach (var line in candidates)
            {
                string? word = SeforimDbHeadwordSources.HeadwordWords(src, line.Content)
                    .Where(w => SeforimDbHeadwordSources.Matches(w, term, mode))
                    .OrderBy(w => w, StringComparer.Ordinal).FirstOrDefault();
                if (word != null) matched.Add((word, line));
            }
            // Same order as the index answers in: exact by book, the other tiers by matched word.
            var ordered = mode == "exact"
                ? matched.OrderBy(m => m.Line.BookTitle, StringComparer.Ordinal).ThenBy(m => m.Line.LineIndex)
                : matched.OrderBy(m => m.Word, StringComparer.Ordinal).ThenBy(m => m.Line.BookTitle, StringComparer.Ordinal).ThenBy(m => m.Line.LineIndex);
            foreach (var (word, line) in ordered)
            {
                if (found.Count == 50) break;
                if (seen.Add((line.BookId, line.LineIndex))) found.Add(line with { Word = word });
            }
            return found;
        }

        private static string EscapeLike(string term) =>
            term.Replace("\\", "\\\\", StringComparison.Ordinal).Replace("%", "\\%", StringComparison.Ordinal).Replace("_", "\\_", StringComparison.Ordinal);

        /// <summary>Brings the index in line with the library; returns whether the library is
        /// compressed (a plain one needs no index and gets none).</summary>
        private bool UpdateHeadwordIndex((long Length, long Ticks) fileStamp)
        {
            var state = ReadHeadwordIndexState();
            if (!state.Compressed) return false;

            string signature = HeadwordIndexFormat + ";lib:" + Path.GetFullPath(_databasePath!).ToLowerInvariant();
            string libraryStamp = string.Create(CultureInfo.InvariantCulture, $"{fileStamp.Length}:{fileStamp.Ticks}");
            bool clearAll = !string.Equals(state.Signature, signature, StringComparison.Ordinal);
            if (!clearAll && string.Equals(state.LibraryStamp, libraryStamp, StringComparison.Ordinal)) return true;
            var stored = clearAll ? new Dictionary<int, string>() : state.Books;

            // Which books each source is now.
            var sourcesOfBook = new Dictionary<int, List<SeforimDbHeadwordSources.Source>>();
            foreach (var src in SeforimDbHeadwordSources.All)
                foreach (var (id, _) in ReadHeadwordSourceBooks(src.Title, src.TitleIsPattern))
                {
                    if (!sourcesOfBook.TryGetValue(id, out var list)) sourcesOfBook[id] = list = new();
                    list.Add(src);
                }

            var fingerprints = ReadHeadwordBookFingerprints(sourcesOfBook.Keys.ToList())
                .ToDictionary(kv => kv.Key, kv => string.Create(CultureInfo.InvariantCulture,
                    $"{kv.Value.Lines}:{kv.Value.Bytes:R}:{kv.Value.Weighted:R}"));

            var changed = sourcesOfBook.Keys
                .Where(id => !stored.TryGetValue(id, out var fp) || !fingerprints.TryGetValue(id, out var now) || fp != now)
                .ToList();
            var gone = stored.Keys.Where(id => !sourcesOfBook.ContainsKey(id)).ToList();
            // Nothing to re-read: still save the new file stamp, so the next launch skips the check.
            if (!clearAll && changed.Count == 0 && gone.Count == 0)
            {
                string companion = CompanionDatabasePath();
                WriteHeadwordIndex(companion, false, Array.Empty<int>(), Array.Empty<(int, string)>(), Array.Empty<(string, int, int, string)>(), signature, libraryStamp);
                return true;
            }

            var rows = new List<(string, int, int, string)>();
            foreach (int bookId in changed)
            {
                var sources = sourcesOfBook[bookId];
                ForEachHeadwordBookLine(bookId, (lineIndex, content) =>
                {
                    foreach (var src in sources)
                        foreach (var word in SeforimDbHeadwordSources.HeadwordWords(src, content))
                            rows.Add((src.Name, bookId, lineIndex, word));
                });
            }

            string companionPath = CompanionDatabasePath();
            Directory.CreateDirectory(Path.GetDirectoryName(companionPath)!);
            WriteHeadwordIndex(companionPath, clearAll, changed.Concat(gone).ToList(),
                changed.Select(id => (id, fingerprints.TryGetValue(id, out var fp) ? fp : "0")).ToList(),
                rows, signature, libraryStamp);
            return true;
        }
    }
}
