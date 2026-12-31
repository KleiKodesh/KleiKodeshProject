using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;

namespace KitveiHakodesh.Core.SeforimDb
{
    /// <summary>
    /// Which lines have a word-link mark (link_anchor), stored in the companion DB: one bit per line
    /// and link side, 1.4 MB for Otzaria's library. link_anchor knows only the link, never the line,
    /// so finding a window's marks read every link of its lines (200 lines of בראשית: 56,000 links,
    /// no mark). With the map only the lines that have a mark are looked up: בראשית 111 -> 3 ms cold,
    /// 45 windows over the library 25 -> 9 ms on average, same rows (issue #403,
    /// .github/scripts/word-link-marks-companion-probe.py). To be removed when the library's own
    /// link_anchor has the line (https://github.com/Otzaria/SeforimLibrary/issues/342).
    ///
    /// Built in the BACKGROUND (one low-priority thread, about 2 s, once per library file) after the
    /// first window that found no map of this library; until it is written the marks are looked up by
    /// link. Every lookup checks the map's library path, size and last write (its -wal file's too: another app's
    /// changes wait there first) in the read itself, so a changed library, or a companion another window rebuilt for another library, is never trusted.
    ///
    /// THINKING only (Core/CLAUDE.md 5): the SQL is in SeforimDbSqlStrings.cs, the calls in SeforimDbQueries.cs.
    /// </summary>
    public sealed partial class SeforimDbQueries
    {
        /// <summary>Bump when what is stored changes: forces one rebuild.</summary>
        private const string WordLinkLineMapFormat = "wl1";
        /// <summary>Lines per stored row: 512 bytes of bits.</summary>
        internal const int WordLinkLineMapChunk = 4096;

        private readonly object _wordLinkLineMapLock = new();
        private bool _wordLinkLineMapBuilding;
        /// <summary>The library stamp a build failed on: not retried until the file changes.</summary>
        private string? _wordLinkLineMapFailedStamp;
        /// <summary>Builds made for one library stamp. More than a few means the map does not last (two apps in
        /// one folder with different libraries, a companion that cannot be read): then it is left.</summary>
        private (string Stamp, int Count) _wordLinkLineMapBuilds = ("", 0);
        private const int MaxWordLinkLineMapBuildsPerStamp = 3;
        private string? _wordLinkLineMapUnavailableReason;

        /// <summary>Why the map could not be built (null when fine).</summary>
        public string? WordLinkLineMapUnavailableReason
        {
            get { lock (_wordLinkLineMapLock) return _wordLinkLineMapUnavailableReason; }
        }

        /// <summary>The marks of the lines, through the map when it is this library's; when it is not,
        /// by link, and the map's build starts after the read (never beside it).</summary>
        private WordLinkAnchorsResult WordLinkAnchorsThroughMap(List<int> lineIds)
        {
            string stamp = WordLinkLineMapStamp();
            var result = ReadWordLinkAnchors(lineIds, WordLinkLineMapSignature(), stamp, out bool mapUsed);
            if (!mapUsed && stamp.Length > 0) StartWordLinkLineMapBuild(stamp);
            return result;
        }

        /// <summary>Size and last write of the library file and of its -wal; "" when they cannot be read
        /// (the open that follows says why).</summary>
        private string WordLinkLineMapStamp()
        {
            try
            {
                string stamp = LibraryStampText(DatabaseFileStamp());
                var wal = new FileInfo(_databasePath + "-wal");
                return wal.Exists && wal.Length > 0 ? stamp + ";wal:" + LibraryStampText((wal.Length, wal.LastWriteTimeUtc.Ticks)) : stamp;
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException) { return ""; }
        }

        private string WordLinkLineMapSignature() =>
            WordLinkLineMapFormat + ";lib:" + Path.GetFullPath(_databasePath!).ToLowerInvariant();

        private void StartWordLinkLineMapBuild(string stamp)
        {
            lock (_wordLinkLineMapLock)
            {
                if (_wordLinkLineMapBuilding || stamp == _wordLinkLineMapFailedStamp) return;
                int builds = _wordLinkLineMapBuilds.Stamp == stamp ? _wordLinkLineMapBuilds.Count : 0;
                if (builds >= MaxWordLinkLineMapBuildsPerStamp) return;
                _wordLinkLineMapBuilds = (stamp, builds + 1);
                _wordLinkLineMapBuilding = true;
            }
            new Thread(() => BuildWordLinkLineMap(stamp))
            {
                IsBackground = true,
                Priority = ThreadPriority.BelowNormal,
                Name = "Word-link line map build",
            }.Start();
        }

        /// <summary>Waits for a build that is running (selftest). False when it is still running after the time.</summary>
        internal bool WaitForWordLinkLineMap(int milliseconds) => SpinWait.SpinUntil(() =>
        {
            lock (_wordLinkLineMapLock) return !_wordLinkLineMapBuilding;
        }, milliseconds);

        private void BuildWordLinkLineMap(string stamp)
        {
            try
            {
                var chunks = new Dictionary<(int Chunk, int Side), byte[]>();
                foreach (var (side, lineId) in ReadWordLinkAnchorLines())
                {
                    var key = (lineId / WordLinkLineMapChunk, side);
                    if (!chunks.TryGetValue(key, out var bits)) chunks[key] = bits = new byte[WordLinkLineMapChunk / 8];
                    int bit = lineId % WordLinkLineMapChunk;
                    bits[bit >> 3] |= (byte)(1 << (bit & 7));
                }
                string companionPath = CompanionDatabasePath();
                Directory.CreateDirectory(Path.GetDirectoryName(companionPath)!);
                WriteWordLinkLineMap(chunks, WordLinkLineMapSignature(), stamp, companionPath);
                lock (_wordLinkLineMapLock) _wordLinkLineMapUnavailableReason = null;
            }
            catch (Exception e)
            {
                // ANY failure: this runs on its own thread, where an escaping exception ends the app.
                // The marks stay looked up by link; retried when the library file changes.
                lock (_wordLinkLineMapLock)
                {
                    _wordLinkLineMapFailedStamp = stamp;
                    _wordLinkLineMapUnavailableReason = "The word-link line map could not be built: " + e;
                }
            }
            finally
            {
                lock (_wordLinkLineMapLock) _wordLinkLineMapBuilding = false;
            }
        }

        /// <summary>The lines whose bit is set for the side, in their order.</summary>
        private static List<int> LinesWithWordLinks(List<int> lineIds, int side, Dictionary<(int Chunk, int Side), byte[]> chunks)
        {
            var marked = new List<int>();
            foreach (int id in lineIds)
            {
                int bit = id % WordLinkLineMapChunk;
                if (id >= 0 && chunks.TryGetValue((id / WordLinkLineMapChunk, side), out var bits) && (bits[bit >> 3] >> (bit & 7) & 1) != 0) marked.Add(id);
            }
            return marked;
        }
    }
}
