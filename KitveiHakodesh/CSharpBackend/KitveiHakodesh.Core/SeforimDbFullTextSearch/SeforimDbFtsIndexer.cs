using System;
using System.IO;
using System.Threading;
using FtsLib.Indexing;
using FtsLib.SeforimDb;
using FtsLib.Index;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// FEEDS the full-text index and owns its build PROVENANCE — the proof of which seforim
    /// database, and which index format, the on-disk index came from. Searching is
    /// <see cref="SeforimDbFtsSearcher"/>'s job; the engine algorithms are FtsLib's.
    ///
    /// PROVENANCE IS PART OF BUILDING, which is why there is no separate stamps class. Two
    /// stamp files, written at two moments:
    ///
    ///   fts.src   at build START — so even an INTERRUPTED build records which database it was
    ///             reading. Without it, a database swapped under an incomplete build leaves a
    ///             resume watermark that silently skips every line below it in the NEW database
    ///             (the 2026-07-28 incident: an entire corpus section unsearchable, no error).
    ///   fts.ver   at build COMPLETION — the "this index is finished and belongs to this
    ///             database" claim later launches check before trusting the segments.
    ///
    /// Both hold <see cref="SeforimDbContentFingerprint"/> values prefixed with
    /// <see cref="IndexFormatVersion"/> — the CONTENT fingerprint, deliberately not the file
    /// one: rebuilding must follow changed ROWS, not journal churn (see that class).
    ///
    /// THE INDEX IS THE ONLY RESUME RECORD. This class keeps no counters, no state files of
    /// its own; the resume point is read back from the engine's progress bookkeeping, so there
    /// is no second copy of state to disagree with the segments.
    ///
    /// Threading, latches, status flags, progress streams and logging all belong to the
    /// orchestrator — this class does the work synchronously and reports through callbacks and
    /// return values.
    /// </summary>
    public sealed class SeforimDbFtsIndexer
    {
        /// <summary>
        /// Prefix for both stamps. BUMP THIS whenever the engine's on-disk segment format or
        /// the indexing pipeline changes what gets indexed — the stamp mismatch is what forces
        /// existing indexes to rebuild even though their source database is unchanged.
        /// </summary>
        // fts2 (2026-07-22): tokenizer change — inline tags (<b>, <small>, …) became
        // word-transparent and HTML entities word separators, so terms indexed under fts1
        // differ and a clean rebuild is required.
        // fts3 (2026-10-12): the index is SQLite FTS5 (FtsLib/Fts5) instead of FtsLib's own
        // segments — a different on-disk format, so every fts2 index rebuilds.
        // fts4 (2026-10-12): lines are stored in catalog tree order (rowid = position), so
        // results stream in the order the app shows the library; fts3 rowids were line ids.
        // fts5 (2026-10-14): tree order walks a category's subcategories before its own books,
        // as the catalog view lists them — fts4 positions are in the old order.
        // fts6 (2026-10-19): tree order puts a folder's BASE texts ahead of its subfolders and
        // negative-orderIndex ("mefarshim") folders after their siblings, so a text's lines
        // come before its commentaries' — fts5 positions are in the folders-first order.
        // fts7 (2026-10-21): Otzaria's word model: every word is indexed (one letter, digit runs
        // such as 12 or ב5, any length; a term over 128 UTF-8 bytes is left out) — fts6 indexed
        // only words of 2..29 letters and treated digits as separators.
        // fts8 (2026-10-21): Otzaria's remaining tokenizer rules: . [ ] and bidi/zero-width chars
        // join a word, letters of every script are word chars (no Hebrew/Latin split, Unicode
        // lowercase), a trailing geresh belongs to its word, typographic quotes and presentation
        // forms fold, and a term of 128 UTF-8 bytes or more (quotes included) is left out.
        // fts9 (2026-10-22): an unterminated '<' (no '>' after it) is a plain separator, as in
        // Otzaria; fts8 treated it as a tag and dropped the rest of the line.
        // fts10 (2026-10-28): a <sup> holding a vocalized Hebrew letter mid-word (letters + at least
        // one mark, Hebrew letter or mark on both sides) is transparent; other sups still end the word.
        // fts11 (2026-11-01): catalog order (= rowid) counts a book as a base text only by its
        // isBaseBook flag; a book titled like its folder is no longer moved ahead of the subfolders.
        // fts12 (2026-11-08): footnotes (line_note, schema 7) are indexed as virtual notes books, one
        // right after each book with notes (ids >= R, SeforimDbNoteIds); a leading U+FEFF is stripped.
        // fts13 (2026-11-08): notes ids are 64-bit and JS-safe (R = 2^52, lineId << 16, SeforimDbNoteIds);
        // line_position stores the new virtual line ids.
        // fts14 (2026-11-15): a one-letter <sup> / <sub> between letters is transparent without a mark
        // (presentation forms count, bidi / CGJ / inline tags skipped); footnote-marker always splits (issue #37).
        // fts15 (2026-11-30): each line also carries its book's scope keys (the book and every
        // category above it, IFtsScopedCorpus), so the search filter runs inside FTS5.
        // fts16 (2026-12-02): the index is SeforimLibrarySearchEngine's (FtsLib.Tantivy: FtsLib's API
        // over the tantivy engine) instead of SQLite FTS5; an fts15 folder is reset and rebuilt.
        // fts17 (2026-12-08): the engine now requires engine_options.json in the index folder; an fts16
        // index built before that has none and every search failed ("cannot read the index options").
        // fts18 (2026-12-08): each book's Otzaria chunk keys (the map from Otzaria's semantic vectors
        // to lines), written with its lines.
        // fts19 (2026-12-09): every window past a line's first (window_keys): a semantic hit on a long
        // line's later window resolves without reading its book.
        public const string IndexFormatVersion = "fts19";

        private const string CompletedStampFileName = "fts.ver";
        private const string StartedStampFileName = "fts.src";
        private const string ResumeWatermarkFileName = "build.progress";
        private const string SegmentFilePattern = FtsSeforimIndex.IndexFileName;
        // The OLD engine's segment files (FtsLib's own engine, removed). Finding one means the
        // folder holds an index of the old engine, whatever its stamps say — see Prepare.
        private const string FtsLibSegmentFilePattern = "seg_*.dat";

        /// <summary>Progress is reported every this-many lines — often enough for a live
        /// percentage, rare enough that the callback never becomes the build's cost.</summary>
        private const int ProgressReportInterval = 5000;

        /// <summary>
        /// A fast restart can begin the new build before the previous process has fully exited
        /// and released the OS write lock; the stale lock clears the moment that process dies.
        /// So: wait and retry briefly instead of abandoning a build that would have worked a
        /// second later.
        /// </summary>
        private const int WriteLockRetries = 8;
        private static readonly TimeSpan WriteLockRetryDelay = TimeSpan.FromMilliseconds(500);

        private readonly string _indexPath;
        private readonly string _seforimDbPath;

        /// <summary>The stamp prefix: the format version plus the book order the index is built
        /// in (<see cref="SeforimDbFtsBookOrder.StampPrefix"/>), so a new default order rebuilds.</summary>
        private readonly string _bookOrderPrefix;

        /// <summary>The extra libraries the index covers (empty = the main library alone).</summary>
        private readonly System.Collections.Generic.IReadOnlyList<SeforimDbAdditionalLibrary> _libraries;

        /// <summary>The stamp prefix as of now: the format and book order, plus the extra libraries'
        /// identity (<see cref="SeforimDbFtsLibrarySet.StampSuffix"/>; nothing when there are none,
        /// so an index without extra libraries keeps its stamp). Read per use: a library file that
        /// changes on disk changes it.</summary>
        private string StampPrefix => _bookOrderPrefix + MergedStampSuffix(_libraries);

        /// <summary>The extra libraries' stamp, plus "|keyed" with any: the main library's books carry
        /// Otzaria's chunk keys. A combined index built before the composite corpus gave semantic rows
        /// has none, so each semantic search read the whole library's text (minutes): it rebuilds once.</summary>
        private static string MergedStampSuffix(System.Collections.Generic.IReadOnlyList<SeforimDbAdditionalLibrary> libraries)
        {
            string suffix = SeforimDbFtsLibrarySet.StampSuffix(libraries);
            return suffix.Length == 0 ? suffix : suffix + "|keyed";
        }

        /// <param name="bookOrder">The order the index stores its books in; must match the
        /// engine's (<see cref="SeforimDbFtsEngine.BookOrder"/>). Null = catalog order.</param>
        /// <param name="additionalLibraries">The extra libraries the index covers; must match the
        /// engine's (<see cref="SeforimDbFtsEngine.AdditionalLibraries"/>). Null = none.</param>
        public SeforimDbFtsIndexer(string indexPath, string seforimDbPath, string? bookOrder = null,
                                   System.Collections.Generic.IReadOnlyList<SeforimDbAdditionalLibrary>? additionalLibraries = null)
        {
            if (string.IsNullOrWhiteSpace(indexPath))
                throw new ArgumentException("indexPath is required", nameof(indexPath));
            if (string.IsNullOrWhiteSpace(seforimDbPath))
                throw new ArgumentException("seforimDbPath is required", nameof(seforimDbPath));

            _indexPath = indexPath;
            _seforimDbPath = seforimDbPath;
            _bookOrderPrefix = SeforimDbFtsBookOrder.StampPrefix(IndexFormatVersion, bookOrder);
            _libraries = additionalLibraries ?? Array.Empty<SeforimDbAdditionalLibrary>();
        }

        public string IndexPath => _indexPath;

        private bool HasFtsLibSegments()
        {
            try
            {
                return Directory.Exists(_indexPath)
                    && Directory.GetFiles(_indexPath, FtsLibSegmentFilePattern).Length > 0;
            }
            catch (Exception)
            {
                return false;
            }
        }

        /// <summary>Whether any searchable segment exists yet — what "results before the build
        /// finishes" is gated on.</summary>
        /// <summary>A finished build is on disk (its completion stamp and its index file) — whether
        /// it still matches the database is <see cref="IsIndexStale"/>'s question.</summary>
        public bool HasCompletedIndex() =>
            File.Exists(Path.Combine(_indexPath, CompletedStampFileName)) && SegmentsExist();

        public bool SegmentsExist()
        {
            try
            {
                return Directory.Exists(_indexPath)
                    && Directory.GetFiles(_indexPath, SegmentFilePattern).Length > 0;
            }
            catch (Exception)
            {
                return false;   // an unreadable directory has no searchable segments
            }
        }

        /// <summary>
        /// Validates the on-disk index against the CURRENT database and clears anything that
        /// cannot be trusted. Call BEFORE constructing the engine over this directory — never
        /// with one open, since clearing stale state deletes the files under it.
        ///
        /// The rules, in order:
        ///   • A recorded stamp in an older STAMP FORMAT cannot be compared at all. For a
        ///     COMPLETED build that is not evidence of a different database, so the index is
        ///     kept (it re-stamps on its next build). Anything RESUMABLE is still wiped —
        ///     resuming needs positive proof the watermark belongs to this database.
        ///     This covers only an unreadable format, never a bumped
        ///     <see cref="IndexFormatVersion"/>: a bump means the segment format changed and
        ///     MUST rebuild, so it falls through to the mismatch below.
        ///   • Any index state whose stamp does not match the current database — or that has
        ///     no stamp at all — is wiped. Resuming it would permanently skip every line below
        ///     a watermark that belongs to some other database.
        ///   • A completed build whose stamp matches is ready as it stands.
        ///
        /// A failed wipe THROWS rather than continuing: building over unverifiable state is
        /// exactly the poisoned-resume this method exists to prevent.
        /// </summary>
        public SeforimDbFtsIndexPlan Prepare()
        {
            var plan = new SeforimDbFtsIndexPlan();

            // Migration: an index built by FtsLib's old segment engine is unusable here,
            // whatever its stamps claim. The format bump to fts4 catches every stamped one; this
            // catches the rest — no stamp, a legacy stamp, or a half-built FtsLib index — which
            // the checks below would not even see as index state, because SegmentFilePattern
            // now names the FTS5 file. Left in place it would also hold ~650 MB of dead segments.
            if (HasFtsLibSegments())
            {
                Directory.Delete(_indexPath, recursive: true);
                plan.WipedStaleState = true;
                plan.IsReady = false;
                plan.BuildReason = "an index from the old FtsLib engine was found";
                return plan;
            }

            string completedStampPath = Path.Combine(_indexPath, CompletedStampFileName);
            string? recordedStamp = ReadStamp(completedStampPath)
                                 ?? ReadStamp(Path.Combine(_indexPath, StartedStampFileName));

            bool hasResumeWatermark = File.Exists(Path.Combine(_indexPath, ResumeWatermarkFileName));
            bool hasIndexState = SegmentsExist() || hasResumeWatermark;
            bool completedBuild = File.Exists(completedStampPath) && SegmentsExist() && !hasResumeWatermark;

            string currentStamp;
            try { currentStamp = SeforimDbContentFingerprint.Compute(_seforimDbPath, StampPrefix); }
            catch (SeforimDbUnreadableException)
            {
                // Cannot tell whether the DB changed — a momentary lock is not evidence that it
                // did. Keep whatever is on disk: a completed index stays ready, an incomplete one
                // waits for a later check rather than being wiped.
                plan.DbUnreadable = true;
                plan.IsReady = completedBuild;
                return plan;
            }

            string? change = SeforimDbContentFingerprint.DescribeChange(recordedStamp, currentStamp);
            if (SeforimDbContentFingerprint.IsLegacy(recordedStamp) && completedBuild)
            {
                plan.KeptUnverifiableCompletedIndex = true;
                recordedStamp = currentStamp;   // unverifiable — but not evidence of a different DB
            }

            if (hasIndexState && !string.Equals(recordedStamp, currentStamp, StringComparison.OrdinalIgnoreCase))
            {
                Directory.Delete(_indexPath, recursive: true);
                plan.WipedStaleState = true;
                plan.BuildReason = change;
            }

            plan.IsReady = File.Exists(completedStampPath) && SegmentsExist();
            if (!plan.IsReady && plan.BuildReason == null)
                plan.BuildReason = hasIndexState ? "resuming an interrupted build" : "no index yet";
            return plan;
        }

        /// <summary>
        /// Builds — or resumes — the index, SYNCHRONOUSLY, until done or cancelled. The caller
        /// decides what thread this occupies.
        ///
        /// Resume comes from the engine's own progress bookkeeping; when a prior session was
        /// interrupted, this continues from its watermark without rescanning the database.
        /// <see cref="Prepare"/> must have validated that watermark's provenance first.
        ///
        /// Returns true when the build completed (and stamped fts.ver), false when the engine
        /// stopped early — cancellation surfaces as <see cref="OperationCanceledException"/>
        /// instead. <see cref="IndexWriteLockException"/> propagates once the retries are
        /// exhausted; whether to re-arm and try again later is host policy.
        /// </summary>
        /// <param name="index">The engine over <see cref="IndexPath"/>. Passed in, not owned:
        /// one engine instance serves both this build and concurrent searches, and its owner
        /// is the orchestrator.</param>
        /// <param name="onProgress">(linesIndexedSoFar, totalLines) — already resume-adjusted,
        /// reported every <see cref="ProgressReportInterval"/> lines.</param>
        /// <param name="onTotalKnown">The corpus size, as soon as it is known and BEFORE any
        /// indexing starts. A host that draws a progress bar needs it even when no line tick
        /// ever fires — a corpus smaller than <see cref="ProgressReportInterval"/> finishes
        /// without one, and the merge phase would then report a total of zero.</param>
        /// <param name="onSegmentFlushed">A segment just reached disk — from the first of
        /// these on, the index answers searches.</param>
        /// <param name="isStillCurrent">Asked once, after the build succeeds and BEFORE the
        /// completion stamp is written. A host that can supersede a build — an app reset
        /// starting a replacement — answers false for the old one, and nothing is recorded.
        /// Writing the stamp anyway would mark the NEW build's directory as a finished index of
        /// the OLD build's content, and the next launch would skip the rebuild entirely.
        /// Defaults to "always current", which is correct for a host that never supersedes.</param>
        /// <param name="onMergeProgress">(passesDone, passesExpected) during the final phase
        /// after the last line (a force merge, or FTS5's compaction and term dictionary). That
        /// phase reports no LINES, so without these ticks a host can only hold its last line
        /// percentage for minutes and the build reads as hung. passesDone = 0 is the
        /// phase-start signal, sent before any work; FtsLib's merger sends (0, 0) and an
        /// estimate that moves as it learns how much is left, FTS5 sends 0..2 of 2.</param>
        public bool Build(
            SeforimDbFtsEngine engine,
            Action<long, long>? onProgress = null,
            Action? onSegmentFlushed = null,
            Action<int, int>? onMergeProgress = null,
            Action<long>? onTotalKnown = null,
            Func<bool>? isStillCurrent = null,
            CancellationToken cancellationToken = default)
        {
            if (engine == null) throw new ArgumentNullException(nameof(engine));
            var index = engine.Index;

            Directory.CreateDirectory(_indexPath);

            // The at-START stamp — before any segment or watermark exists, so an interrupted
            // build is attributable to its database on the next launch. A resume session
            // rewrites the same value; Prepare already proved it matches.
            File.WriteAllText(
                Path.Combine(_indexPath, StartedStampFileName),
                SeforimDbContentFingerprint.Compute(_seforimDbPath, StampPrefix));

            // Resume state lives in the engine; the total is cached there from the prior
            // session so resuming never rescans the corpus just to size the progress bar.
            index.GetResumeState(out _, out long cachedTotal, out long resumeOffset);
            long total = cachedTotal > 0 ? cachedTotal : index.CountLines();
            onTotalKnown?.Invoke(total);

            bool completed;
            for (int attempt = 0; ; attempt++)
            {
                cancellationToken.ThrowIfCancellationRequested();
                try
                {
                    completed = index.BuildIndex(
                        limit: 0,
                        onProgress: sessionCount =>
                        {
                            if (total > 0 && sessionCount % ProgressReportInterval == 0)
                                onProgress?.Invoke(resumeOffset + sessionCount, total);
                        },
                        onFlush: onSegmentFlushed,
                        totalLines: total,
                        resumeOffset: resumeOffset,
                        forceMergeOnComplete: true,
                        ct: cancellationToken,
                        // Normal priority. Background mode (lowest CPU + very-low I/O) made the
                        // build ~2x slower on an idle PC and starved it for hours on a busy one
                        // (CI fts-build-speed: 3.4 min -> 4.8 h with the CPU kept busy).
                        backgroundPriority: false,
                        onMergeProgress: onMergeProgress);
                    break;
                }
                catch (IndexWriteLockException) when (attempt < WriteLockRetries)
                {
                    Thread.Sleep(WriteLockRetryDelay);
                }
                catch (IndexWriteLockException ex)
                {
                    // Retries exhausted. Rethrown as Core's own type so a host can decide what
                    // to do — re-arm and resume later, typically — without having to reference
                    // the engine library to name the exception.
                    throw new SeforimDbFtsIndexLockedException(
                        "The full-text index write lock is still held after " + WriteLockRetries
                        + " retries.", ex);
                }
            }

            // A superseded build has had its segments deleted by whatever replaced it, so there
            // is nothing left of it to record — and recording it would be actively wrong.
            if (completed && isStillCurrent != null && !isStillCurrent())
                return completed;

            if (completed)
            {
                // The at-COMPLETION stamp: from here on, launches trust these segments for
                // this database, and any later database change invalidates them.
                File.WriteAllText(
                    Path.Combine(_indexPath, CompletedStampFileName),
                    SeforimDbContentFingerprint.Compute(_seforimDbPath, StampPrefix));

                // The watermark has served its purpose. If this delete fails the leftover is
                // benign — its stamp matches, so the next launch "resumes" past the last line
                // and finds nothing to do — which is why this is not worth failing a
                // successful build over.
                try { index.DeleteBuildProgressFile(); }
                catch { /* see above */ }
            }

            return completed;
        }

        /// <summary>
        /// Why the index no longer matches the database, in words; null when it still does — the live-change check the DB
        /// watcher calls while the app runs. READ-ONLY and cheap (two file reads and a
        /// fingerprint); acting on an answer — cancelling a build, wiping, rebuilding —
        /// is the orchestrator's move.
        ///
        /// Checks fts.ver first and falls back to fts.src, because a database swapped
        /// MID-BUILD must count as changed: the interrupted build's segments came from the old
        /// database and appending the new one's lines onto them would interleave two corpora.
        /// No stamp at all means nothing built yet — nothing to be stale. A legacy-format
        /// stamp is not comparable, and calling it "changed" would wipe a live index over a
        /// format change, so it reads as not-stale; the next build re-stamps it.
        /// </summary>
        public string? WhyIndexIsStale()
        {
            string? builtFrom = ReadStamp(Path.Combine(_indexPath, CompletedStampFileName))
                             ?? ReadStamp(Path.Combine(_indexPath, StartedStampFileName));
            if (builtFrom == null) return null;
            if (SeforimDbContentFingerprint.IsLegacy(builtFrom)) return null;

            string current;
            try { current = SeforimDbContentFingerprint.Compute(_seforimDbPath, StampPrefix); }
            catch (SeforimDbUnreadableException) { return null; }   // cannot tell — not stale
            return SeforimDbContentFingerprint.DescribeChange(builtFrom, current);
        }

        /// <summary>
        /// Deletes the whole index — the reset feature. The caller must have stopped the build
        /// and released every engine instance over this directory first; files that are still
        /// open surface here as the exception they cause.
        /// </summary>
        public void Wipe()
        {
            if (Directory.Exists(_indexPath))
                Directory.Delete(_indexPath, recursive: true);
        }

        /// <summary>
        /// The book order the index in <paramref name="indexPath"/> is (being) built in, read back
        /// from its own stamp (<see cref="SeforimDbFtsBookOrder.StampPrefix"/>: "|order=NAME"; none
        /// for catalog order) - the order is kept IN the index, so it moves, resets and uninstalls
        /// with it and no second record exists. Catalog order when there is no stamp.
        /// </summary>
        public static string ReadBuiltOrder(string indexPath)
        {
            string? stamp = ReadStamp(Path.Combine(indexPath, StartedStampFileName))
                         ?? ReadStamp(Path.Combine(indexPath, CompletedStampFileName));
            const string marker = "|order=";
            int at = stamp?.IndexOf(marker, StringComparison.Ordinal) ?? -1;
            if (stamp is null || at < 0) return SeforimDbFtsBookOrder.Catalog;
            string rest = stamp.Substring(at + marker.Length);
            foreach (string known in SeforimDbFtsBookOrder.All)
                if (rest.StartsWith(known, StringComparison.Ordinal)) return known;
            return SeforimDbFtsBookOrder.Catalog;
        }

        /// <summary>A stamp file's content, or null when absent or unreadable — for provenance,
        /// "cannot read the claim" and "no claim" both mean unverified.</summary>
        private static string? ReadStamp(string path)
        {
            try { return File.Exists(path) ? File.ReadAllText(path).Trim() : null; }
            catch (Exception) { return null; }
        }
    }

    /// <summary>What <see cref="SeforimDbFtsIndexer.Prepare"/> found and did — returned as data
    /// so the orchestrator can log it; Core does not write the log line.</summary>
    public sealed class SeforimDbFtsIndexPlan
    {
        /// <summary>A completed, provenance-matching index exists — no build needed.</summary>
        public bool IsReady { get; set; }

        /// <summary>Stale or unverifiable index state was deleted; the next build starts clean.</summary>
        public bool WipedStaleState { get; set; }

        /// <summary>A completed index carried a stamp too old to verify and was kept anyway —
        /// worth a log line, since its provenance is trust rather than proof until it next
        /// rebuilds.</summary>
        public bool KeptUnverifiableCompletedIndex { get; set; }

        /// <summary>The seforim DB could not be read at the moment of the check, so its stamp
        /// could not be compared. Nothing was wiped; a completed index is still ready.</summary>
        public bool DbUnreadable { get; set; }

        /// <summary>Why a build follows (stale stamp in words, an interrupted build, no index
        /// yet); null when the index is ready.</summary>
        public string? BuildReason { get; set; }
    }
}
