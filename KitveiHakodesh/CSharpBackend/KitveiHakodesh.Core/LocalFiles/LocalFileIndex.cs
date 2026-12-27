// Written before nullable annotations (ported from the DocumentLocator library, which built
// with these warnings suppressed); not annotated yet.
#nullable disable

using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using KitveiHakodesh.Core.SeforimDbCatalog;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Search;

namespace KitveiHakodesh.Core.LocalFiles
{
    /// <summary>
    /// On-disk index over full file paths from the NTFS MFT, on the search engine's generic
    /// documents API (schema: <see cref="EngineSchemaSpec"/>).
    ///
    /// Each document holds the full path lowercased plus the word fields the ranking reads.
    ///
    /// Searching splits the query on whitespace and requires every word to appear
    /// somewhere in the path as a substring — equivalent to:
    ///   paths.Where(p => p.Contains(word1) && p.Contains(word2) && ...)
    /// Each word is looked up by its trigrams (path_trigrams), and candidates are re-checked
    /// against the path from doc-values, so mid-word matches are included without a term scan.
    /// </summary>
    public sealed partial class LocalFileIndex : IDisposable
    {
        private const string        FLD_PATH      = "path";
        private const string        FLD_DATE      = "date";       // last-write time as Unix ms (stored, not indexed)
        private const string        FLD_ALIAS_TERMS = "alias_terms"; // indexed only: extra search words of a path (Torat Emet Hebrew names), one term each, lower-cased
        private const string        FLD_NAME_ALIAS_TERMS = "name_alias_terms"; // indexed only: the alias_terms that name the file ITSELF (its Torat Emet Hebrew title), not a folder above it
        private const string        FLD_ADDIN_NAME = "addin_name"; // optional: "תוסף אוצריא: {name}" (indexed + stored, lower-cased)
        private const string        FLD_ADDIN_NAME_DISPLAY = "addin_name_display"; // same value, original case, stored only

        // Ordering fields for the folder-scoped (UserSpace) search - see SearchUnderFolders.
        // Indexed only, never stored; written by MakeEngineDocument, so every writer carries them.
        private const string FLD_NAME_WORDS   = "name_words";    // file-name words (LocalFileNameWords), one term each, DOCS_ONLY
        private const string FLD_FOLDER_WORDS = "folder_words";  // every folder name's words on the path, one term each
        private const string FLD_PATH_TRIGRAMS = "path_trigrams"; // every distinct 3-char piece of the lower-cased path, one term each (see PathTrigrams)
        private const string FLD_NAME_SEQ     = "name_seq";       // the file-name words in order, WITH frequencies and positions (repeats, typed order, proximity)
        private const string FLD_QUOTED_KEYS  = "quoted_keys";    // every quoted acronym key the file name carries, one term each (QuotedFormMatch)
        private const long   ShapeStoredRead  = 1L << 32;        // name_shape flag: window reads stored fields

        // The on-disk document format is EngineIndexFormatVersion, stamped in every commit's
        // payload (LocalFileIndex.Engine.cs). The Lucene stamps v2-v6 lived in format-version.txt;
        // a folder without a current stamp (an old Lucene index too) starts over.

        /// <summary>
        /// How many folder-scoped hits are MATERIALIZED (stored fields read). A PERFORMANCE
        /// bound and nothing more: matching and ordering run over EVERY match and the total is
        /// the full count; only the ordered top this-many become entries. Same idea and size as
        /// the catalog searcher's MaterializeCap.
        /// </summary>
        internal const int MaterializeCap = 1000;

        /// <summary>
        /// If the USN journal delta for a drive contains more than this fraction
        /// of the current indexed document count, skip incremental update and do
        /// a full MFT rebuild instead — it's cheaper at that point.
        /// 0.20 = 20% of indexed paths changed → full rebuild.
        /// </summary>
        private const double RebuildThresholdFraction = 0.20;

        /// <summary>
        /// Default index location: a "filesystemindex" subfolder of the data root (beside the exe,
        /// or KHS_DATA_DIR — see <see cref="Common.AppFileLocator.DataRoot"/>).
        ///
        /// This is typically the folder where the executing assembly (service exe or library caller)
        /// lives. When the service is deployed alongside the demo, both see the same path.
        /// </summary>
        public static readonly string DefaultIndexPath =
            System.IO.Path.Combine(
                Common.AppFileLocator.DataRoot,
                // the hosted rig's test index (KHS_TEST_INDEX_FOLDER) lives apart: it must never touch a real index
                string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("KHS_TEST_INDEX_FOLDER")) ? "filesystemindex" : "filesystemindex-rig-test");

        private readonly string            _indexPath;
        private readonly DocumentsIndex    _docs;
        private EngineWriter              _writerOpen;
        private readonly object            _writerLock = new object();
        /// <summary>The writer, opened on the first write (a per-volume index opens it only for its catch-up job and closes it
        /// after with <see cref="ReleaseWriter"/>: the engine's writer holds its memory budget while open).</summary>
        private EngineWriter _writer
        {
            get
            {
                lock (_writerLock)
                    return _writerOpen ??= new EngineWriter(_docs.OpenWriter(WriterHeapBytes, WriterThreads));
            }
        }

        /// <summary>Commits and closes the writer; the next write opens it again. Searches go on through the reader.</summary>
        internal void ReleaseWriter()
        {
            EngineWriter closing;
            lock (_writerLock) { closing = _writerOpen; _writerOpen = null; }
            closing?.Dispose();
        }
        private readonly EngineSearchView  _view;

        // Indexing memory of the one writer (the engine needs at least 15 MB per thread).
        private const long WriterHeapBytes = 64L << 20;
        private const int  WriterThreads   = 2;

        // ── Live update threads ───────────────────────────────────────────────────
        // One thread per NTFS drive, each blocking on FSCTL_READ_USN_JOURNAL with
        // BytesToWaitFor=1. The kernel parks the thread in kernel-wait (zero CPU,
        // negligible memory) until a new USN record arrives, then the thread wakes,
        // applies the delta to the index, and blocks again. CancellationToken
        // cancellation wakes the thread, which cancels its own request and exits.
        private readonly List<Thread> _liveThreads = new List<Thread>();
        private volatile bool _liveUpdatesStopped;

        // Cancelled by Dispose: ends every live thread's wait and wakes the rescan loop, so a disposed index leaves no thread
        // behind. Linked with the caller's token in StartLiveUpdates/StartPeriodicRescan.
        private readonly CancellationTokenSource _stopCts = new CancellationTokenSource();

        // Number of background writers (a live USN delta or a periodic rescan) in flight.
        // Read by IsWriting so an idle release never closes the index under them.
        private int _backgroundWrites;

        /// <summary>True while a live USN delta or a periodic rescan is writing the index.</summary>
        public bool IsWriting => Volatile.Read(ref _backgroundWrites) > 0;

        // While Build runs, searches keep the snapshot from before the build (_view.Frozen, see Build).

        // Drives indexed WITHOUT a live USN watcher (volume handle refused — not elevated).
        // Guarded by the _liveThreads lock, which already serialises live-update state.
        private readonly HashSet<char> _unwatchedDrives = new HashSet<char>();

        // Folder watchers for the unwatched drives (see LocalFileIndexFolderWatcher).
        // Guarded by the _liveThreads lock; disposed with the index.
        private readonly List<LocalFileIndexFolderWatcher> _folderWatchers = new List<LocalFileIndexFolderWatcher>();

        // Serialises whole-drive rebuilds after startup (periodic rescan, watcher overflow).
        // RebuildDrive deletes then ADDS, so two interleaved rebuilds would index every file twice.
        private readonly object _rebuildLock = new object();

        // Periodic-rescan state (the unelevated staleness mitigation). Guarded by _rescanLock.
        private readonly object _rescanLock = new object();
        private Thread _rescanThread;
        private DateTime _lastRescanUtc = DateTime.MinValue;

        // ── Construction ──────────────────────────────────────────────────────────

        public LocalFileIndex(string indexPath)
        {
            _indexPath = indexPath;
            System.IO.Directory.CreateDirectory(indexPath);

            // The user's exclusions first: a legacy excluded_folders.json inside the index folder is
            // moved beside it before any reset can touch the folder.
            try { LocalFileIndexExcludedFolders.Load(indexPath); }
            catch (Exception ex) { HandledErrorLog.Report("LocalFileIndex.ExcludedFoldersMigration", ex); }

            // The engine index lives in its own subfolder (Create empties the folder it is given),
            // beside the USN cursors. It starts over only when there is no engine index there
            // (first run, or an old Lucene index) or its stamp is another format; any other open
            // error propagates, so a transient failure never wipes the index.
            string engineDir = System.IO.Path.Combine(indexPath, EngineSubfolder);
            DocumentsIndex docs = null;
            if (File.Exists(System.IO.Path.Combine(engineDir, EngineSchemaFile)))
            {
                docs = DocumentsIndex.Open(engineDir);
                if (docs.Info().Payload != EnginePayload) { docs.Dispose(); docs = null; }
            }
            bool formatCurrent = docs != null;
            if (!formatCurrent)
            {
                // Without the cursors Build crawls every drive in full (see EngineIndexFormatVersion).
                RequireFullCrawl(indexPath);
                DeleteLuceneFiles(indexPath);
                docs = DocumentsIndex.Create(engineDir, EngineSchemaSpec);
            }
            _docs = docs;
            try
            {
                _writerOpen = new EngineWriter(_docs.OpenWriter(WriterHeapBytes, WriterThreads));
                // Stamped once the emptied index is committed. A build interrupted after this
                // point is safe: drives without a saved cursor are re-crawled in full next time.
                if (!formatCurrent) _writer.Commit();
            }
            catch
            {
                _writerOpen?.Dispose();
                _docs.Dispose();
                throw;
            }
            _view = new EngineSearchView(_docs);
        }

        private const string EngineSubfolder = "engine";
        private const string EngineSchemaFile = "schema_spec.json";   // written by the engine's Create

        /// <summary>True when a crawled index can be reopened cheaply: the engine index plus at
        /// least one drive's USN cursor (saved once that drive is crawled; the reopen then replays
        /// only the changes). A copy without journal access has no cursors and reads as not built, so
        /// the starter opens it at once and its Build walks (resumes) whatever pass is due. Cheap file checks only.</summary>
        public static bool IsBuilt(string indexPath) =>
            File.Exists(System.IO.Path.Combine(indexPath, EngineSubfolder, EngineSchemaFile))
            && System.IO.Directory.Exists(indexPath)
            && System.IO.Directory.EnumerateFiles(indexPath, "usn_cursor_*.bin").Any(LocalFileIndexUsnJournal.IsCursorFileCurrent);

        /// <summary>Forgets how far every drive was followed, so the next <see cref="Build"/> crawls each in full. The indexed
        /// files stay searchable until then. The files are emptied, not deleted: their names still say which letters are in the
        /// index (<see cref="DropLettersNotCrawled"/>).</summary>
        internal static void RequireFullCrawl(string indexPath)
        {
            if (!System.IO.Directory.Exists(indexPath)) return;
            foreach (string pattern in new[] { "usn_cursor_*.bin", "walk_state_*.txt" })
                foreach (string file in System.IO.Directory.GetFiles(indexPath, pattern))
                    File.WriteAllBytes(file, Array.Empty<byte>());
        }

        /// <summary>Deletes an old Lucene index's own files from <paramref name="indexPath"/> (its
        /// segments files, write lock, codec files "_N.ext"), never anything else there.</summary>
        private static void DeleteLuceneFiles(string indexPath)
        {
            foreach (var file in System.IO.Directory.GetFiles(indexPath))
            {
                string name = System.IO.Path.GetFileName(file);
                bool lucene = name.StartsWith("segments", StringComparison.Ordinal)
                              || name == "write.lock"
                              || name == "format-version.txt"
                              || (name.StartsWith("_", StringComparison.Ordinal) && name.IndexOf('.') > 1);
                if (!lucene) continue;
                try { File.Delete(file); }
                catch (Exception ex) { HandledErrorLog.Report("LocalFileIndex.DeleteLuceneFiles", ex); }
            }
        }

        // ── Build / Update ────────────────────────────────────────────────────────

        /// <summary>KHS_TEST_INDEX_FOLDER: the one folder the hosted rig indexes instead of the drives (null when unset).</summary>
        private static string TestIndexFolder
        {
            get
            {
                string v = Environment.GetEnvironmentVariable("KHS_TEST_INDEX_FOLDER");
                return string.IsNullOrWhiteSpace(v) ? null : v;
            }
        }

        /// <summary>
        /// Smart startup: if a USN cursor exists for every drive, applies only the
        /// delta since the last run (fast — seconds). Falls back to a full MFT
        /// rebuild for any drive whose cursor is missing or stale.
        /// <paramref name="progress"/> receives a status string at each milestone;
        /// <paramref name="fullCrawlReason"/> says, per drive, why it was crawled in full.
        /// <paramref name="progressPercent"/> receives an estimated 0-99 while building and 100
        /// at the end. No pre-count pass: the estimate's total is the entry count the index
        /// already held from its previous run, against the entries crawled so far; drives done
        /// / total is the floor (and the only measure when there is no previous index). The
        /// larger of the two is reported, never decreasing, capped at 99 until done.
        /// </summary>
        public void Build(Action<string> progress = null, CancellationToken ct = default,
                          Action<string> fullCrawlReason = null,
                          Action<int> progressPercent = null)
        {
            // The build runs in the background while searches go on: they keep reading the
            // snapshot the index had when Build started (a drive rebuild deletes then re-adds,
            // so a mid-build refresh would show it half empty). Build's own blocking refresh at
            // the end swaps every search to the finished index at once.
            _view.Frozen = true;
            try { BuildCore(progress, ct, fullCrawlReason, progressPercent); }
            finally { _view.Frozen = false; }
        }

        private void BuildCore(Action<string> progress, CancellationToken ct,
                               Action<string> fullCrawlReason, Action<int> progressPercent)
        {
            // Test seam (hosted rig): index only this folder tree, never the drives; no live updates then.
            string onlyFolder = TestIndexFolder;
            if (onlyFolder != null && string.Equals(_indexPath, DefaultIndexPath, StringComparison.OrdinalIgnoreCase))
            {
                _writer.DeleteAll();
                foreach (var path in LocalFileIndexDirectoryCrawler.EnumeratePathsUnder(onlyFolder, null, ct))
                    _writer.AddDocument(DocumentParts.Of(path, null));
                progressPercent?.Invoke(100);
                _writer.Commit();
                _view.RefreshBlocking();
                progress?.Invoke($"Index ready - {Count():N0} total paths (test folder)");
                return;
            }

            var drives = LocalFileIndexMftCrawler.GetNtfsDrives();
            if (drives.Count == 0)
            {
                // No NTFS volume detected — index whatever fixed drives exist
                // through the recursive directory walk instead of giving up.
                drives = LocalFileIndexDirectoryCrawler.GetFallbackDrives();
                if (drives.Count == 0)
                    throw new InvalidOperationException("No indexable drives found.");
            }
            // A letter this index crawled before (it has a USN cursor or walk state for it) that it does not crawl now - a removable
            // or hot-pluggable drive (only user-space folders on those are indexed, per volume), or a letter gone - leaves the index
            // with its cursor and walk state, so a drive that comes back under it is crawled afresh, never caught up from a stale cursor.
            DropLettersNotCrawled(drives.Select(d => char.ToUpperInvariant(d.Name[0])).ToHashSet());

            int previousEntryCount;
            try { previousEntryCount = Count(); } catch { previousEntryCount = 0; }
            int drivesDone = 0;
            long entriesInFinishedDrives = 0;
            int lastReportedPercent = -1;
            void ReportProgress(long entriesInCurrentDrive)
            {
                if (progressPercent == null) return;
                int byDrives = (int)(drivesDone * 100L / drives.Count);
                int byEntries = previousEntryCount > 0
                    ? (int)Math.Min(100L, (entriesInFinishedDrives + entriesInCurrentDrive) * 100L / previousEntryCount)
                    : 0;
                int percent = Math.Min(99, Math.Max(byDrives, byEntries));
                if (percent <= lastReportedPercent) return;
                lastReportedPercent = percent;
                progressPercent(percent);
            }

            // A drive's USN cursor is saved only once its changes are committed (as ApplyDelta
            // does): a cursor saved before the commit would skip those changes after a crash.
            var pendingCursors = new List<(char Letter, LocalFileIndexUsnJournal.Cursor Cursor, LocalFileIndexUsnJournal.CursorState State)>();
            var mftRebuiltDrives = new List<char>();
            ReportProgress(0);
            foreach (var drive in drives)
            {
                ct.ThrowIfCancellationRequested();
                char letter = drive.Name[0];

                LocalFileIndexUsnJournal.Cursor cursor;
                bool hasCursor = LocalFileIndexUsnJournal.TryLoadCursor(_indexPath, letter, out cursor, out var state);
                // Files of a folder that could not be listed are missing: only a crawl of the drive has them, once a day at most (as
                // the pass over a drive without a journal), so a folder that is always refused does not bring one with every start.
                bool crawlWhenMissing = WalkNeedOf(letter, previousEntryCount == 0) != DriveWalkNeed.None;

                if (hasCursor && crawlWhenMissing && state.HasFlag(LocalFileIndexUsnJournal.CursorState.CrawlDue))
                {
                    fullCrawlReason?.Invoke($"{letter}: a folder could not be listed, and the last full crawl is a day old");
                }
                else if (hasCursor)
                {
                    progress?.Invoke($"Updating index for {letter}: via USN journal…");
                    LocalFileIndexUsnJournal.Cursor advancedCursor = default;
                    bool ok;
                    try
                    {
                        ok = UpdateFromJournal(letter, cursor, ref state, crawlWhenMissing, out advancedCursor, progress, ct);
                    }
                    catch (OperationCanceledException) { throw; }
                    catch (Exception ex)
                    {
                        // Journal read blocked (e.g. cursor saved by an elevated run,
                        // now running without admin) — fall through to a full rebuild.
                        ok = false;
                        progress?.Invoke($"{letter}: journal read failed ({ex.Message}), rebuilding…");
                    }

                    if (ok)
                    {
                        pendingCursors.Add((letter, advancedCursor, state));   // saved after the commit
                        progress?.Invoke($"✓ {letter}: updated incrementally");
                        drivesDone++;
                        ReportProgress(0);
                        continue;
                    }

                    progress?.Invoke($"{letter}: journal cursor stale, rebuilding…");
                    fullCrawlReason?.Invoke($"{letter}: journal cursor stale or unreadable");
                }
                else
                {
                    fullCrawlReason?.Invoke($"{letter}: no saved journal cursor (first build, or an earlier run had no journal access)");
                }
                // The cursor of a full crawl is taken BEFORE it reads: a file changed while the crawl runs is replayed
                // from the journal afterwards. That also puts right the paths the crawl made up of a folder's name from before a
                // rename and another's from after it (LocalFileIndexJournalBatch, for an index that may be further).
                LocalFileIndexUsnJournal.Cursor? cursorBeforeCrawl = null;
                try { cursorBeforeCrawl = LocalFileIndexUsnJournal.GetCurrentCursor(letter); }
                catch { /* no USN access (non-admin / non-NTFS): the folder watcher and the daily walk keep the drive current */ }

                // Full rebuild for this drive: the MFT crawl when it can be read (elevated); else
                // the resumable folder walk, and only when it is due (LocalFileIndex.ResumableWalk.cs).
                if (!LocalFileIndexDirectoryCrawler.TryEnumerateMftPaths(
                        letter,
                        msg => progress?.Invoke(msg),
                        count =>
                        {
                            progress?.Invoke($"Crawling {letter}:… {count:N0} entries");
                            ReportProgress(count);
                        },
                        ct,
                        out var paths))
                {
                    DriveWalkNeed need = WalkNeedOf(letter, previousEntryCount == 0);
                    if (need == DriveWalkNeed.None)
                    {
                        progress?.Invoke($"✓ {letter}: folder walk done less than {FullRescanInterval.TotalHours:0} h ago — kept (the folder watcher follows changes)");
                    }
                    else
                    {
                        long nextReport = 1000;
                        long walked = WalkDriveResumable(letter, need == DriveWalkNeed.NewPass, progress, count =>
                        {
                            if (count < nextReport) return;
                            nextReport = count + 1000;
                            progress?.Invoke($"Walking {letter}:… {count:N0} entries");
                            ReportProgress(count);
                        }, ct);
                        entriesInFinishedDrives += walked;
                        // a cursor only with a walk: one saved after a skipped walk would hide what changed while closed
                        if (cursorBeforeCrawl is { } walkCursor) pendingCursors.Add((letter, walkCursor, LocalFileIndexUsnJournal.CursorState.None));
                    }
                    drivesDone++;
                    ReportProgress(0);
                    continue;
                }

                ct.ThrowIfCancellationRequested();
                progress?.Invoke($"Writing {paths.Count:N0} paths for {letter}:…");
                // Closing the program midway commits a half-written drive: no older cursor may then pass for its state.
                LocalFileIndexUsnJournal.ForgetCursor(_indexPath, letter);
                RebuildDrive(letter, paths);
                mftRebuiltDrives.Add(letter);

                // No USN access: the drive is unwatched; its completed pass is recorded after the commit, so the daily walk
                // counts from now.
                if (cursorBeforeCrawl is { } crawlCursor) pendingCursors.Add((letter, crawlCursor, LocalFileIndexUsnJournal.CursorState.None));   // saved after the commit
                progress?.Invoke($"✓ {letter}: full rebuild done ({paths.Count:N0} paths)");
                entriesInFinishedDrives += paths.Count;
                drivesDone++;
                ReportProgress(0);
            }

            progressPercent?.Invoke(100);
            _writer.Commit();
            foreach (var (letter, cursor, state) in pendingCursors)
            {
                try { LocalFileIndexUsnJournal.SaveCursor(_indexPath, letter, cursor, state); }
                catch (Exception ex) { HandledErrorLog.Report("LocalFileIndex.SaveCursor", ex); }
            }
            foreach (var letter in mftRebuiltDrives) MarkWalkCompleted(letter);
            _view.RefreshBlocking();
            progress?.Invoke($"Index ready — {Count():N0} total paths");

            // Post-build: enrich Otzaria addin entry points with their display names.
            // This is a best-effort step — failures are logged but never abort the build.
            try { EnrichOtzariaAddins(progress); }
            catch (Exception ex) { progress?.Invoke($"Addin enrichment skipped: {ex.Message}"); }
        }

        private bool UpdateFromJournal(
            char driveLetter, LocalFileIndexUsnJournal.Cursor cursor,
            ref LocalFileIndexUsnJournal.CursorState state, bool crawlWhenMissing,
            out LocalFileIndexUsnJournal.Cursor advancedCursor,
            Action<string> progress, CancellationToken ct)
        {
            var changes = new List<LocalFileIndexUsnJournal.ChangeRecord>(
                LocalFileIndexUsnJournal.ReadChanges(driveLetter, cursor, out var readResult));
            advancedCursor = readResult.AdvancedCursor;
            if (!readResult.Ok) return false;
            if (!ApplyJournalChanges(driveLetter, changes, cursor, advancedCursor, state, out var plan, progress, ct)) return false;
            state |= LocalFileIndexUsnJournal.CursorState.Exact;
            if (plan.NotListed.Count + plan.OnlineOnly.Count == 0) return true;
            ReportNotListed(driveLetter, plan);
            state |= LocalFileIndexUsnJournal.CursorState.CrawlDue;
            return !crawlWhenMissing;   // only a full crawl has those files
        }

        /// <summary>The service takes no more rights than it has (no backup privilege), so a folder may be refused to it.</summary>
        private static void ReportNotListed(char driveLetter, LocalFileIndexJournalBatch.Plan plan)
        {
            foreach (string folder in plan.NotListed)
                HandledErrorLog.Report("LocalFileIndex.JournalChanges", new UnauthorizedAccessException(
                    $"{folder} came from a place that is not indexed and cannot be listed: its files are missing until {char.ToUpper(driveLetter)}: is crawled in full (at a start, once a day at most)"));
            foreach (string folder in plan.OnlineOnly)
                HandledErrorLog.Report("LocalFileIndex.JournalChanges", new IOException(
                    $"{folder} was moved and is only online: it is not listed, and its files are missing until {char.ToUpper(driveLetter)}: is crawled in full (at a start, once a day at most)"));
        }

        /// <summary>
        /// Applies the journal records from <paramref name="position"/> to <paramref name="end"/> (oldest first) to the index, without committing: the startup
        /// catch-up and the live updates.
        /// Returns false when they exceed <see cref="RebuildThresholdFraction"/> of the index (a full crawl is cheaper).
        /// <para>What they change is worked out by <see cref="LocalFileIndexJournalBatch"/>, by work that follows the records and
        /// never the drive. Before the first write the saved position is marked: until the next one is saved, the index may be further
        /// than it (the program may stop at any moment).</para>
        /// </summary>
        private bool ApplyJournalChanges(
            char driveLetter, List<LocalFileIndexUsnJournal.ChangeRecord> changes,
            LocalFileIndexUsnJournal.Cursor position, LocalFileIndexUsnJournal.Cursor end, LocalFileIndexUsnJournal.CursorState state, out LocalFileIndexJournalBatch.Plan plan,
            Action<string> progress, CancellationToken ct)
        {
            bool exact = state.HasFlag(LocalFileIndexUsnJournal.CursorState.Exact);
            plan = new LocalFileIndexJournalBatch.Plan();
            var distinctChanges = new HashSet<ulong>();
            foreach (var rec in changes)
            {
                // a new folder is not a change of its own, and nothing under a skipped folder is indexed
                if (rec.IsDirectory && (rec.Reason == LocalFileIndexUsnJournal.ChangeReason.Created
                                        || rec.Reason != LocalFileIndexUsnJournal.ChangeReason.RenamedNewName && LocalFileIndexMftCrawler.IsSkippedDirectoryName(rec.Name))) continue;
                distinctChanges.Add(rec.Frn);
            }
            if (distinctChanges.Count == 0) return true;

            // Counts the work the update really does, not raw journal records: each file once (created, renamed and deleted
            // is one change). Raw records from browser caches and temp-file churn would push a normal day over the threshold.
            int currentCount = Count();
            if (currentCount > 0 && distinctChanges.Count > currentCount * RebuildThresholdFraction)
            {
                progress?.Invoke(
                    $"{driveLetter}: {distinctChanges.Count:N0} changes ({distinctChanges.Count * 100L / currentCount}% of index) " +
                    "— full rebuild is cheaper than incremental update");
                return false;
            }

            progress?.Invoke($"Applying {distinctChanges.Count:N0} change(s) for {driveLetter}:…");

            using (var source = new JournalBatchSource(this, $@"\\.\{char.ToUpperInvariant(driveLetter)}:", () =>
                   {
                       var later = new List<LocalFileIndexUsnJournal.ChangeRecord>(LocalFileIndexUsnJournal.ReadChanges(driveLetter, end, out var result));
                       return result.Ok ? later : throw new InvalidOperationException($"{driveLetter}: the USN journal cannot be read on");
                   }))
                plan = LocalFileIndexJournalBatch.Work(char.ToLowerInvariant(driveLetter) + ":", changes, exact, source, scope: null, ct);

            // on the disk before the index's own files: a power cut keeps no order. Files that go with an online-only folder are not found out again: that too.
            var before = state & ~LocalFileIndexUsnJournal.CursorState.Exact;
            if (plan.OnlineOnly.Count > 0) before |= LocalFileIndexUsnJournal.CursorState.CrawlDue;
            if (before != state && !plan.IsEmpty) LocalFileIndexUsnJournal.SaveCursor(_indexPath, driveLetter, position, before, toDisk: true);
            Write(plan, ct);
            return true;
        }

        /// <summary>
        /// A per-volume index: applies its volume's journal records (oldest first, to the journal's end) and commits. The index may hold
        /// some of the changes already (a walk read them, or its last job stopped before it saved how far it came).
        /// </summary>
        /// <param name="aliasRoot">"\\?\Volume{...}\": how the stored paths begin.</param>
        /// <param name="folders">The folders that the index holds (lower case, no trailing separator).</param>
        /// <param name="readOn">The journal's records after those.</param>
        /// <param name="walkOwed">Called before anything is written when files go with a folder that is only online now: only the walk tells whether they are there.</param>
        internal void ApplyVolumeJournalChanges(string aliasRoot, IReadOnlyCollection<string> folders, List<LocalFileIndexUsnJournal.ChangeRecord> changes,
            Func<IReadOnlyList<LocalFileIndexUsnJournal.ChangeRecord>> readOn, Action walkOwed, CancellationToken ct)
        {
            Interlocked.Increment(ref _backgroundWrites);
            try
            {
                string device = aliasRoot.TrimEnd('\\');
                LocalFileIndexJournalBatch.Plan plan;
                using (var source = new JournalBatchSource(this, device, readOn))
                    plan = LocalFileIndexJournalBatch.Work(device.ToLowerInvariant(), changes, exact: false, source, folders, ct);
                // no walk for these: it lists folders with the same rights
                foreach (string folder in plan.NotListed)
                    HandledErrorLog.Report("LocalFileIndex.VolumeJournalChanges", new UnauthorizedAccessException($"{folder} was moved and cannot be listed"));
                if (plan.IsEmpty) return;   // the writer is closed (and commits) after each job, so it holds nothing from before
                if (plan.OnlineOnly.Count > 0) walkOwed();
                Write(plan, ct);
                _writer.Commit();
                _view.RefreshBlocking();
            }
            finally { Interlocked.Decrement(ref _backgroundWrites); }
        }

        private void Write(LocalFileIndexJournalBatch.Plan plan, CancellationToken ct)
        {
            foreach (string folder in plan.GoneFolders) _writer.DeleteQuery(FolderRangeQuery(folder));
            foreach (string path in plan.GoneFiles) _writer.DeletePath(path);
            foreach (string path in plan.Files)
            {
                ct.ThrowIfCancellationRequested();
                _writer.UpdateDocument(path, DocumentParts.Of(path, null));
            }
        }

        /// <summary>What <see cref="LocalFileIndexJournalBatch"/> asks: the drive entry by entry, its journal, and the index as of the
        /// last commit.</summary>
        private sealed class JournalBatchSource : LocalFileIndexJournalBatch.ISource, IDisposable
        {
            private readonly LocalFileIndex _index;
            private readonly LocalFileIndexNtfsEntries _entries;
            private readonly Func<IReadOnlyList<LocalFileIndexUsnJournal.ChangeRecord>> _readOn;

            public JournalBatchSource(LocalFileIndex index, string device, Func<IReadOnlyList<LocalFileIndexUsnJournal.ChangeRecord>> readOn)
            {
                _index = index;
                _readOn = readOn;
                _entries = new LocalFileIndexNtfsEntries(device);
            }

            public void Dispose() => _entries.Dispose();

            public LocalFileIndexJournalBatch.Entry? Now(ulong frn) => _entries.Now(frn);

            public IReadOnlyList<LocalFileIndexJournalBatch.Child> ChildrenNow(ulong folder) => _entries.ChildrenNow(folder);

            public bool IsOnlineOnly(ulong folder) => _entries.IsOnlineOnly(folder);

            public IReadOnlyList<LocalFileIndexUsnJournal.ChangeRecord> ReadOn() => _readOn();

            public bool AnyIndexed(string folder)
            {
                using (var found = _index._view.Index.Search(FolderRangeQuery(folder))) return found.Count > 0;
            }

            public IEnumerable<string> Indexed(string folder)
            {
                foreach (var (path, _) in _index.IndexedPathsAndDates(FolderRangeQuery(folder))) yield return path;
            }
        }

        // ── Write ─────────────────────────────────────────────────────────────────

        /// <summary>
        /// Replaces the entire index with a fresh set of paths.
        /// Used for first-time builds or forced full rebuilds.
        /// </summary>
        public void RebuildFrom(IEnumerable<string> paths)
        {
            _writer.DeleteAll();
            foreach (var path in paths)
                _writer.AddDocument(DocumentParts.Of(path, null));
            _writer.Commit();
            _view.RefreshBlocking();
        }

        /// <summary>
        /// Replaces all documents for a single drive letter with a fresh set of paths.
        /// Used when one drive needs a full rebuild while others are updated incrementally.
        /// </summary>
        private void RebuildDrive(char driveLetter, IEnumerable<string> paths)
        {
            // Delete everything on this drive: paths start with "c:\" etc.
            string prefix = char.ToLower(driveLetter) + ":";
            _writer.DeleteWildcard(prefix + "*");
            foreach (var path in paths)
                _writer.AddDocument(DocumentParts.Of(path, null));
            // Caller commits after all drives are processed
        }

        /// <summary>Drops the documents, USN cursor and walk state of every letter with a cursor or walk state that is not in
        /// <paramref name="crawled"/> - when that letter is truly not crawled now: no drive has it any more, or its drive is ready and
        /// is not one this index crawls (removable, hot-pluggable, not NTFS). A letter whose drive is there but not ready (BitLocker
        /// still locked, a disk waking up) is kept: it is crawled again, caught up from its cursor, once it answers.</summary>
        private void DropLettersNotCrawled(HashSet<char> crawled)
        {
            var known = new HashSet<char>();
            foreach (string file in System.IO.Directory.EnumerateFiles(_indexPath, "usn_cursor_*.bin").Concat(System.IO.Directory.EnumerateFiles(_indexPath, "walk_state_*.txt")))
            {
                string name = System.IO.Path.GetFileNameWithoutExtension(file);
                if (name.Length > 0 && char.IsAsciiLetter(name[^1])) known.Add(char.ToUpperInvariant(name[^1]));
            }
            bool dropped = false;
            foreach (char letter in known)
            {
                if (crawled.Contains(letter) || IsAssignedButNotReady(letter)) continue;
                _writer.DeleteQuery(FolderRangeQuery(char.ToLowerInvariant(letter) + ":"));
                File.Delete(LocalFileIndexUsnJournal.CursorPath(_indexPath, letter));
                File.Delete(WalkStatePath(_indexPath, letter));
                dropped = true;
            }
            if (dropped) _writer.Commit();
        }

        [System.Runtime.InteropServices.DllImport("kernel32.dll")] private static extern uint GetLogicalDrives();

        /// <summary>The letter is assigned (GetLogicalDrives, no disk access) but its drive does not answer now.</summary>
        internal static bool IsAssignedButNotReady(char letter)
        {
            if ((GetLogicalDrives() & (1u << (char.ToUpperInvariant(letter) - 'A'))) == 0) return false;   // gone
            try { return !new DriveInfo(letter.ToString()).IsReady; }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or ArgumentException) { return true; }
        }

        /// <summary>Deletes every document that is not under one of <paramref name="lowerFolders"/> (lower case, no trailing
        /// separator) and commits: a per-volume index whose user-space folders changed. An empty list empties the index.</summary>
        internal void DeleteOutsideFolders(IReadOnlyList<string> lowerFolders)
        {
            if (lowerFolders.Count == 0) _writer.DeleteAll();
            else
            {
                var sb = new System.Text.StringBuilder("{\"type\":\"bool\",\"must\":[{\"type\":\"all\"}],\"must_not\":[");
                for (int i = 0; i < lowerFolders.Count; i++)
                {
                    if (i > 0) sb.Append(',');
                    sb.Append(FolderRangeQuery(lowerFolders[i]));
                }
                _writer.DeleteQuery(sb.Append("]}").ToString());
            }
            _writer.Commit();
            _view.RefreshBlocking();
        }

        /// <summary>Adds or updates a single path (used by USN journal upsert).</summary>
        public void AddOrUpdate(string fullPath)
        {
            _writer.UpdateDocument(fullPath.ToLowerInvariant(), DocumentParts.Of(fullPath, null));
            _writer.Commit();
            _view.RefreshBlocking();
        }

        /// <summary>Removes a path (used by USN journal delete).</summary>
        public void Remove(string fullPath)
        {
            _writer.DeletePath(fullPath.ToLowerInvariant());
            _writer.Commit();
            _view.RefreshBlocking();
        }

        /// <summary>
        /// Escapes a literal string for use inside a path wildcard
        /// pattern: backslash is the escape character and <c>*</c>/<c>?</c> are wildcards,
        /// so all three must be prefixed with a backslash to match literally.
        /// </summary>
        private static string EscapeWildcard(string literal)
        {
            if (string.IsNullOrEmpty(literal)) return literal;
            var sb = new System.Text.StringBuilder(literal.Length + 8);
            foreach (char c in literal)
            {
                if (c == '\\' || c == '*' || c == '?') sb.Append('\\');
                sb.Append(c);
            }
            return sb.ToString();
        }

        private static readonly DateTime UnixEpoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

        private static string GetLastWriteUnixMs(string fullPath)
        {
            try
            {
                var info = new FileInfo(fullPath);
                if (info.Exists)
                {
                    long ms = (long)(info.LastWriteTimeUtc - UnixEpoch).TotalMilliseconds;
                    return ms.ToString();
                }
            }
            catch (Exception swallowed) { HandledErrorLog.Report("LocalFileIndex.GetLastWriteUnixMs", swallowed); }
            return "0";
        }

        /// <summary>Every distinct 3-char piece of <paramref name="text"/>. A path holding a word
        /// of 3+ chars holds all of the word's pieces, so requiring them all finds every match
        /// by exact term lookups (a *word* wildcard walks every path in the index instead).
        /// Words longer than 3 can still give false candidates ("abcd" vs "abc..bcd");
        /// the path check (EngineFolderRanker.PathContains) drops those.</summary>
        private static HashSet<string> PathTrigrams(string text)
        {
            var set = new HashSet<string>(StringComparer.Ordinal);
            for (int i = 0; i + 3 <= text.Length; i++) set.Add(text.Substring(i, 3));
            return set;
        }

        /// <summary>Everything a document of one path holds, computed once (the engine document is
        /// written from it, <see cref="MakeEngineDocument"/>).</summary>
        internal sealed class DocumentParts
        {
            public string LowerPath = "";
            public string DateMs = "0";
            public long Date;
            /// <summary>The file-name words (the SAME ones the UserSpace ranking measures,
            /// LocalFileNameWords, from the lower-cased path it is handed), in order.</summary>
            public List<string> NameTokens = new();
            public HashSet<string> NameWords = new(StringComparer.Ordinal);
            public HashSet<string> FolderWords = new(StringComparer.Ordinal);
            public IReadOnlyList<string> AliasTerms = Array.Empty<string>();
            public IReadOnlyList<string> NameAliasTerms = Array.Empty<string>();
            public HashSet<string> Trigrams = new(StringComparer.Ordinal);
            /// <summary>The quoted acronyms the ORIGINAL file name carries (the indexed words have
            /// the quote glyphs stripped).</summary>
            public IReadOnlyCollection<string> QuotedKeys = Array.Empty<string>();
            /// <summary>name_shape: name word count | distinct count &lt;&lt; 16 | ShapeStoredRead.</summary>
            public long Shape;
            public string AddinName;

            /// <summary>The path as the sort key spells it, read back (UTF-8 round trip).</summary>
            internal static string SortKeyText(string lowerPath)
                => System.Text.Encoding.UTF8.GetString(System.Text.Encoding.UTF8.GetBytes(lowerPath.ToUpperInvariant()));

            /// <summary>The part of a lower-cased path its words are taken from: without a letter-free volume root.</summary>
            internal static string TermPath(string lowerPath)
            {
                if (!LocalVolumes.IsAliasPath(lowerPath)) return lowerPath;
                int close = lowerPath.IndexOf('}');
                return close < 0 ? lowerPath : lowerPath.Substring(close + 1);
            }

            public static DocumentParts Of(string fullPath, string addinName)
            {
                var p = new DocumentParts { AddinName = addinName };
                p.LowerPath = fullPath.ToLowerInvariant();
                p.DateMs = GetLastWriteUnixMs(fullPath);
                p.Date = long.TryParse(p.DateMs, out long ms) ? ms : 0;
                p.NameTokens = LocalFileNameWords.NameTokens(p.LowerPath);
                p.NameWords = new HashSet<string>(p.NameTokens, StringComparer.Ordinal);
                // a per-volume index stores letter-free paths (\\?\volume{guid}\...): its root is not words of the file's path
                string termPath = TermPath(p.LowerPath);
                int lastSep = termPath.LastIndexOf('\\');
                if (lastSep > 0)
                    p.FolderWords = new HashSet<string>(LocalFileNameWords.FolderTokens(termPath.Substring(0, lastSep)), StringComparer.Ordinal);
                p.AliasTerms = ToratEmet.ToratEmetNames.SearchTerms(fullPath);
                p.NameAliasTerms = ToratEmet.ToratEmetNames.OwnNameSearchTerms(fullPath);
                p.Trigrams = PathTrigrams(termPath);
                var quotedKeys = SeforimDbCatalogTextNormalizer.GetQuotedAbbreviationKeys(
                    LocalFileNameWords.SeparatorsToSpaces(LocalFileNameWords.FileStem(fullPath)));
                if (quotedKeys != null) p.QuotedKeys = quotedKeys.ToList();
                // The window reads the path back from the sort key (lower-casing it again) unless
                // that would not give this exact path back, or the doc has an add-in name: then it
                // reads the stored fields (ShapeStoredRead).
                bool storedRead = !string.IsNullOrEmpty(addinName)
                                  || SortKeyText(p.LowerPath).ToLowerInvariant() != p.LowerPath;
                p.Shape = (long)Math.Min(p.NameTokens.Count, 0xFFFF)
                          | ((long)Math.Min(p.NameWords.Count, 0xFFFF) << 16)
                          | (storedRead ? ShapeStoredRead : 0);
                return p;
            }
        }

        // ── Search ────────────────────────────────────────────────────────────────

        /// <summary>
        /// Files whose path holds EVERY word of <paramref name="input"/> as a substring (typed file types: any of them, see <see cref="LocalFileTypeWords"/>) —
        /// equivalent to paths.Where(p => p.Contains(word1) &amp;&amp; p.Contains(word2) &amp;&amp; ...) — or
        /// matches it through the add-in name / alias terms, optionally on one drive. Ordered by
        /// the catalog's ranking keys (<see cref="EngineFolderRanker"/>), then the path.
        ///
        /// <paramref name="limit"/> caps the entries returned (0 = every match); <paramref name="total"/>
        /// is always the full match count, so callers can say "showing X of Y".
        /// </summary>
        public List<PathEntry> Search(string input, char? drive, int limit, out int total)
            => Search(input, drive, folders: null, limit, out total);

        /// <summary><see cref="Search(string, char?, int, out int)"/> over <paramref name="candidatePaths"/>
        /// only (lower-cased paths, the matches of a search this one narrows): the same matches and order.</summary>
        public List<PathEntry> SearchWithin(string input, IReadOnlyCollection<string> candidatePaths, int limit, out int total)
            => _view.SearchUnderFolders(input, drive: null, folders: null, excludedFolders: null, limit, out total, candidatePaths);

        /// <summary><see cref="Search(string, char?, int, out int)"/> scoped to files under any of
        /// <paramref name="folders"/> (null = unscoped; an empty list matches nothing).</summary>
        public List<PathEntry> Search(string input, char? drive, IReadOnlyCollection<string> folders, int limit, out int total)
            => SearchUnderFolders(input, drive, folders, excludedFolders: null, limit, out total);

        /// <summary>
        /// The search: files under any of <paramref name="folders"/> (null = unscoped; an empty
        /// list matches nothing) whose path holds every word (of several file types, any) of <paramref name="input"/> as a
        /// substring, minus files under <paramref name="excludedFolders"/> (applied in the query,
        /// so the total and the window below are already exclusion-free).
        ///
        /// Matching is index-level throughout: each folder is a PrefixQuery on "folder\" (the
        /// path field is the whole lower-cased path as ONE term), each word a trigram lookup on
        /// the path (<see cref="PathSubstringQuery"/>) or a wildcard over the small add-in-name
        /// / alias-term fields. The word may sit anywhere on the path, the folder's own name and
        /// its parents included — as a catalog category's whole chain matches a scoped catalog
        /// search.
        ///
        /// UNCAPPED matching and ordering: <see cref="EngineFolderRanker"/> visits EVERY match
        /// (dropping the trigram false candidates) and orders it by the catalog's ranking keys,
        /// read from index data alone: literal (every query token a whole word of the name or of
        /// a folder on the path), every token in the name, name covered by the query (then more
        /// distinct query words, then the length gap), more query words in the name (with
        /// repeats), the quoted acronym as typed, and for a 2+ word query the words found, in
        /// typed order, closest together; then the first matching folder in the caller's order,
        /// then the path (OrdinalIgnoreCase). <paramref name="total"/> is the FULL match count.
        ///
        /// Only MATERIALIZATION is bounded: the ordered top <paramref name="limit"/> (0 = every
        /// match for the unscoped search; the folder-scoped UserSpace search passes 0 and takes
        /// <see cref="MaterializeCap"/>) are returned, best first, each with its keys.
        /// </summary>
        public List<PathEntry> SearchUnderFolders(
            string input, char? drive, IReadOnlyCollection<string> folders, IList<string> excludedFolders,
            int limit, out int total)
            => _view.SearchUnderFolders(input, drive, folders, excludedFolders, limit, out total);

        /// <summary>A folder as a path prefix (the form <see cref="SearchUnderFolders"/> matches):
        /// lower-cased, one trailing backslash.</summary>
        internal static string FolderPrefix(string folder)
            => folder.ToLowerInvariant().Replace('/', '\\').TrimEnd('\\') + "\\";

        /// <summary>
        /// Convenience overload — no limit, no total output.
        /// Keeps existing callers (tests, USN update code) compiling unchanged.
        /// </summary>
        public List<string> Search(string input, char? drive = null)
        {
            int ignored;
            var entries = Search(input, drive, limit: int.MaxValue, out ignored);
            var paths = new List<string>(entries.Count);
            foreach (var entry in entries)
                paths.Add(entry.Path);
            return paths;
        }

        /// <summary>Returns all ready NTFS drives on the system.</summary>
        public static List<DriveInfo> GetNtfsDrives() => LocalFileIndexMftCrawler.GetNtfsDrives();

        /// <summary>Returns the number of documents currently in the index.</summary>
        public int Count() => _view.Count();

        // ── Otzaria addin enrichment ──────────────────────────────────────────────

        /// <summary>
        /// After the normal index build, finds all Otzaria plugin entry-point files and
        /// stamps them with an <c>addin_name</c> field so users can search by display name.
        ///
        /// Strategy:
        ///   1. Search the just-built index for "otzaria\plugins" — returns all already-indexed
        ///      files (html, txt, …) that live inside the plugins folder tree.
        ///   2. For each hit, walk UP from the file's own directory towards "plugins\" looking
        ///      for a manifest.json. Plugin folders are NOT necessarily direct children of
        ///      "plugins\" — the real Otzaria layout nests them as
        ///      "plugins\installed\{id}\current\", so a fixed depth would never find them.
        ///   3. Parse the manifest's "name" and entry-point fields (simple hand-rolled parse —
        ///      no System.Text.Json to keep the DocumentLocator library dependency-free).
        ///   4. Resolve the entry point: "entrypoint" (the key Otzaria actually emits), with
        ///      "main" accepted as a fallback, defaulting to "index.html" when neither is set.
        ///   5. Re-index that document (UpdateDocument) with addin_name =
        ///      "תוסף אוצריא: {name}" so the prefix is baked into the indexed value and
        ///      users can find addins by searching any word in that string.
        ///   6. Commit once after all updates so the enriched documents are visible.
        /// </summary>
        internal void EnrichOtzariaAddins(Action<string> progress)
        {
            // The index stores paths lower-cased; search for the plugins folder segment.
            int ignored;
            var hits = Search("otzaria\\plugins", null, int.MaxValue, out ignored);
            if (hits.Count == 0) return;

            // Collect the unique folders that actually contain a manifest.json.
            //
            // The plugin folder is NOT at a predictable depth below "plugins\": the real
            // Otzaria layout is "plugins\installed\{plugin-id}\current\manifest.json", while
            // a hand-dropped plugin may sit directly in "plugins\{name}\". So instead of
            // slicing a fixed number of segments, walk up from each indexed file towards
            // "plugins\" and take the first directory that has a manifest.json in it.
            var pluginFolders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var hit in hits)
            {
                // hit.Path is the full lowercased path of an indexed file inside the tree.
                string fullPath = hit.Path;
                int pluginsIdx = fullPath.IndexOf("\\plugins\\", StringComparison.OrdinalIgnoreCase);
                if (pluginsIdx < 0) continue;

                // Everything at or below "plugins\" is fair game; stop once we walk past it.
                string stopAt = fullPath.Substring(0, pluginsIdx + "\\plugins".Length);

                string dir;
                try { dir = ParentFolder(fullPath); }
                catch { continue; }

                while (!string.IsNullOrEmpty(dir) &&
                       dir.Length > stopAt.Length &&
                       dir.StartsWith(stopAt, StringComparison.OrdinalIgnoreCase))
                {
                    if (System.IO.File.Exists(JoinPath(dir, "manifest.json")))
                    {
                        pluginFolders.Add(dir);
                        break;
                    }
                    try { dir = ParentFolder(dir); }
                    catch { break; }
                }
            }

            int enriched = 0;
            foreach (var pluginFolder in pluginFolders)
            {
                string manifestPath = JoinPath(pluginFolder, "manifest.json");
                if (!System.IO.File.Exists(manifestPath)) continue;

                string json;
                // Detect the encoding instead of assuming UTF-8: a Windows-1255 manifest read
                // as UTF-8 turns the Hebrew addin name into U+FFFD replacement chars, and that
                // garbage is what gets indexed and shown in search results.
                try { json = KitveiHakodesh.Core.Common.TextEncodingDetector.ReadAllText(manifestPath); }
                catch { continue; }

                string name = ReadJsonStringField(json, "name");
                // Otzaria manifests declare the entry point as "entrypoint"; accept "main"
                // as a fallback for plugins following the more common JS convention.
                string entry = ReadJsonStringField(json, "entrypoint")
                            ?? ReadJsonStringField(json, "main");

                if (string.IsNullOrWhiteSpace(name)) continue;

                // Resolve the entry-point file. The value may be a relative path like
                // "dist/app.html" or just "index.html". Normalise separators.
                string entryPointRelative = string.IsNullOrWhiteSpace(entry)
                    ? "index.html"
                    : entry.Replace('/', '\\').TrimStart('\\');

                string entryPointPath = JoinPath(pluginFolder, entryPointRelative)
                                                       .ToLowerInvariant();

                // The addin_name value is baked with the prefix so every word is searchable.
                string addinName = "תוסף אוצריא: " + name;

                // UpdateDocument replaces the existing document for this path (keyed on the
                // path field term) — adding the addin_name field to it. If the entry point
                // was not previously indexed (rare: extension not in AllowedExtensions) we
                // skip rather than adding an unreachable document.
                if (!System.IO.File.Exists(entryPointPath) &&
                    !System.IO.File.Exists(entryPointPath.Replace('/', '\\')))
                    continue;

                _writer.UpdateDocument(entryPointPath, DocumentParts.Of(entryPointPath, addinName));

                enriched++;
            }

            if (enriched > 0)
            {
                _writer.Commit();
                _view.RefreshBlocking();
                progress?.Invoke($"Otzaria addins enriched: {enriched}");
            }
        }

        /// <summary>The folder holding <paramref name="path"/>, cut at the last '\' or '/' on every
        /// OS (indexed paths are Windows paths; Path.GetDirectoryName splits only on '/' off
        /// Windows). Null at a root ("c:\", "c:") or for a bare name, as GetDirectoryName gives.</summary>
        internal static string ParentFolder(string path)
        {
            if (string.IsNullOrEmpty(path)) return null;
            int cut = path.LastIndexOfAny(new[] { '\\', '/' });
            if (cut < 0) return null;
            if (cut == path.Length - 1 && (cut == 0 || (cut == 2 && path[1] == ':'))) return null;   // a root
            if (cut == 2 && path[1] == ':') return path.Substring(0, 3);   // "c:\x" -> "c:\"
            if (cut == 0) return path.Substring(0, 1);
            return path.Substring(0, cut);
        }

        /// <summary><paramref name="folder"/> + <paramref name="name"/> with the folder's own
        /// separator ('\' for a Windows path on every OS; Path.Combine would put '/' off Windows).</summary>
        internal static string JoinPath(string folder, string name)
        {
            char sep = folder.IndexOf('\\') >= 0 ? '\\' : System.IO.Path.DirectorySeparatorChar;
            return folder.Length > 0 && (folder[folder.Length - 1] == '\\' || folder[folder.Length - 1] == '/')
                ? folder + name
                : folder + sep + name;
        }

        /// <summary>
        /// Minimal hand-rolled JSON string-field reader — avoids adding a JSON library
        /// dependency to the DocumentLocator library. Reads the first occurrence of
        /// <c>"fieldName": "value"</c> (with or without spaces around the colon).
        /// Returns null when the field is absent.
        /// </summary>
        private static string ReadJsonStringField(string json, string fieldName)
        {
            string key = "\"" + fieldName + "\"";
            int keyIdx = json.IndexOf(key, StringComparison.Ordinal);
            if (keyIdx < 0) return null;

            int colonIdx = json.IndexOf(':', keyIdx + key.Length);
            if (colonIdx < 0) return null;

            int quoteStart = json.IndexOf('"', colonIdx + 1);
            if (quoteStart < 0) return null;

            var sb = new System.Text.StringBuilder();
            int i = quoteStart + 1;
            while (i < json.Length)
            {
                char c = json[i];
                if (c == '\\' && i + 1 < json.Length)
                {
                    char next = json[i + 1];
                    switch (next)
                    {
                        case '"':  sb.Append('"');  i += 2; continue;
                        case '\\': sb.Append('\\'); i += 2; continue;
                        case '/':  sb.Append('/');  i += 2; continue;
                        case 'n':  sb.Append('\n'); i += 2; continue;
                        case 'r':  sb.Append('\r'); i += 2; continue;
                        case 't':  sb.Append('\t'); i += 2; continue;
                        default:   sb.Append(next); i += 2; continue;
                    }
                }
                if (c == '"') break;
                sb.Append(c);
                i++;
            }
            return sb.ToString();
        }

        // ── Live USN journal updates ──────────────────────────────────────────────

        /// <summary>
        /// Starts one background thread per NTFS drive that blocks on
        /// <c>FSCTL_READ_USN_JOURNAL</c> with <c>BytesToWaitFor=1</c>. The kernel
        /// parks each thread in kernel-wait — zero CPU, negligible RAM — until a new
        /// change record arrives, then the thread applies the delta and blocks again.
        ///
        /// Call once after <see cref="Build"/> completes. Idempotent: a second call
        /// while threads are already running does nothing.
        ///
        /// <paramref name="onError"/> is called on the thread when a non-recoverable
        /// error occurs (journal recreated → cursor stale → need rebuild). The caller
        /// should trigger a full <see cref="Build"/> in response.
        /// </summary>
        public void StartLiveUpdates(CancellationToken ct, Action<string, Exception> onError = null)
        {
            if (_liveUpdatesStopped || (TestIndexFolder != null && string.Equals(_indexPath, DefaultIndexPath, StringComparison.OrdinalIgnoreCase))) return;
            ct = CancellationTokenSource.CreateLinkedTokenSource(ct, _stopCts.Token).Token;
            lock (_liveThreads)
            {
                if (_liveThreads.Count > 0) return; // already running

                var drives = LocalFileIndexMftCrawler.GetNtfsDrives();
                if (drives.Count == 0)
                {
                    // No NTFS volume: Build indexed the fallback drives by directory walk,
                    // and nothing can watch those, so they are all unwatched.
                    foreach (var drive in LocalFileIndexDirectoryCrawler.GetFallbackDrives())
                        _unwatchedDrives.Add(drive.Name[0]);
                    StartFolderWatchers(ct, onError);
                    return;
                }
                foreach (var drive in drives)
                {
                    char letter = drive.Name[0];
                    // Only start a thread for drives whose cursor we saved during Build.
                    // No cursor means Build had no journal access (not elevated): the drive
                    // is unwatched too, or the idle trimmer would close the index and the
                    // next search would crawl the whole drive again.
                    LocalFileIndexUsnJournal.Cursor cursor;
                    if (!LocalFileIndexUsnJournal.TryLoadCursor(_indexPath, letter, out cursor, out var state))
                    {
                        _unwatchedDrives.Add(letter);
                        continue;
                    }

                    // Probe here, not just inside the loop, so callers can tell whether
                    // the USN watcher is actually live on this drive. Without this the
                    // thread starts, returns immediately, and the index silently goes
                    // stale with nothing reporting that it happened.
                    if (!LocalFileIndexUsnJournal.CanOpenVolume(letter))
                    {
                        _unwatchedDrives.Add(letter);
                        continue;
                    }

                    var thread = new Thread(() => LiveUpdateLoop(letter, cursor, state, ct, onError))
                    {
                        IsBackground = true,
                        Name = $"pathindex-live-{char.ToUpper(letter)}",
                    };
                    _liveThreads.Add(thread);
                    thread.Start();
                }
                StartFolderWatchers(ct, onError);
            }
        }

        /// <summary>
        /// Watches every unwatched drive for changes the way Everything's "Folder Indexing"
        /// does without its service: no admin rights, changes applied as they happen, a
        /// rescan when the change buffer overflows, and the daily rescan as a safety net.
        /// Caller holds the _liveThreads lock.
        /// </summary>
        private void StartFolderWatchers(CancellationToken ct, Action<string, Exception> onError)
        {
            if (_folderWatchers.Count > 0) return; // already running
            foreach (char letter in _unwatchedDrives)
            {
                try
                {
                    _folderWatchers.Add(new LocalFileIndexFolderWatcher(
                        letter, ApplyFolderChanges, RescanDrive, ct, onError));
                }
                catch (Exception ex)
                {
                    // No watcher on this drive: the daily rescan still bounds staleness.
                    onError?.Invoke($"Folder watcher on {char.ToUpper(letter)}: could not start", ex);
                }
            }
        }

        /// <summary>Applies one batch of folder-watcher changes and commits once.</summary>
        internal void ApplyFolderChanges(List<LocalFileIndexFolderWatcher.Change> changes, CancellationToken ct)
        {
            Interlocked.Increment(ref _backgroundWrites);
            try
            {
                foreach (var change in changes)
                {
                    if (change.Kind == LocalFileIndexFolderWatcher.ChangeKind.Removed)
                    {
                        // The watcher cannot tell whether a deleted path was a file or a
                        // folder, so drop both the path itself and anything under it.
                        string lower = change.Path.ToLowerInvariant();
                        _writer.DeletePath(lower);
                        _writer.DeleteWildcard(EscapeWildcard(lower + "\\") + "*");
                    }
                    else if (System.IO.Directory.Exists(change.Path))
                    {
                        // A folder created or moved in: its files raise no events of their own.
                        foreach (var path in LocalFileIndexDirectoryCrawler.EnumeratePathsUnder(change.Path, ct: ct))
                            _writer.UpdateDocument(path.ToLowerInvariant(), DocumentParts.Of(path, null));
                    }
                    else if (File.Exists(change.Path)
                             && LocalFileIndexMftCrawler.IsAllowedExtension(Path.GetFileName(change.Path))
                             && !LocalFileIndexMftCrawler.IsInSkippedDirectory(change.Path))
                    {
                        _writer.UpdateDocument(change.Path.ToLowerInvariant(), DocumentParts.Of(change.Path, null));
                    }
                }
                _writer.Commit();
                _view.RefreshBlocking();
            }
            finally { Interlocked.Decrement(ref _backgroundWrites); }
        }

        /// <summary>Re-crawls one drive in full: the watcher's buffer overflowed, so some
        /// changes were lost.</summary>
        private void RescanDrive(char driveLetter, CancellationToken ct)
        {
            Interlocked.Increment(ref _backgroundWrites);
            try
            {
                lock (_rebuildLock) RescanDriveLocked(driveLetter, newPass: true, ct);
            }
            finally { Interlocked.Decrement(ref _backgroundWrites); }
        }

        /// <summary>One drive in full, under <c>_rebuildLock</c>: from the MFT when it can be read (elevated, as before), else the
        /// resumable folder walk (a new pass, or the one in progress unless <paramref name="newPass"/>).</summary>
        private void RescanDriveLocked(char driveLetter, bool newPass, CancellationToken ct)
        {
            if (LocalFileIndexDirectoryCrawler.TryEnumerateMftPaths(driveLetter, null, null, ct, out var paths))
            {
                ct.ThrowIfCancellationRequested();
                RebuildDrive(driveLetter, paths);
                _writer.Commit();
                _view.RefreshBlocking();
                MarkWalkCompleted(driveLetter);
                return;
            }
            WalkDriveResumable(driveLetter, newPass, null, null, ct);
        }

        /// <summary>
        /// Drives that were indexed but have no live USN watcher (process not elevated, or
        /// not NTFS). A folder watcher follows their changes instead, and
        /// <see cref="StartPeriodicRescan"/> catches whatever it missed.
        /// </summary>
        public bool HasUnwatchedDrives
        {
            get { lock (_liveThreads) return _unwatchedDrives.Count > 0; }
        }

        /// <summary>
        /// Starts a background timer that periodically rebuilds the index, to recover the
        /// changes a missing USN watcher cannot see.
        ///
        /// This is the mitigation for running unelevated, and it is the same design the
        /// Everything search engine uses for its no-NTFS "Folder Indexing" mode, whose
        /// documented behaviour is worth restating because it sets the honest expectation:
        ///   * "Almost all changes are detected, but changes can be missed if too many
        ///     occur in a short time."
        ///   * It rescans when its change buffer overflows ("Rescan on full buffer").
        ///   * It rescans folder indexes daily (Everything uses 3 AM), and if the machine
        ///     was off at that time, on the next run instead.
        ///
        /// So a rescan is a correctness backstop, not a nicety: without it an unelevated
        /// index is frozen at build time forever. With it, staleness is bounded by
        /// <paramref name="interval"/>.
        ///
        /// No-ops when every indexed drive already has a live USN watcher — an elevated
        /// process gets exact deltas and must not pay for whole-drive rescans. Also
        /// no-ops if called twice.
        ///
        /// Production registers this indexer as a LocalSystem service, so the no-op branch
        /// is the normal one there. This is NOT dead code: it carries the dev rig (spawned
        /// from an ordinary terminal) and any run where elevation was declined or lost.
        /// Note it bounds staleness only — it cannot restore COVERAGE, since an unelevated
        /// crawl never sees ACL-protected trees in the first place.
        ///
        /// <paramref name="interval"/> bounds how stale the index can get. Daily is a
        /// reasonable default: a rescan is a full crawl, so it is far too expensive to run
        /// often. <paramref name="onRescan"/> is invoked (on the rescan thread) before each
        /// pass so callers can log it; exceptions from the rebuild are passed to
        /// <paramref name="onError"/> and the loop continues.
        /// </summary>
        public void StartPeriodicRescan(
            TimeSpan interval,
            CancellationToken ct,
            Action<string> onRescan = null,
            Action<string, Exception> onError = null)
        {
            if (_liveUpdatesStopped) return;

            // Elevated (or nothing indexed) — deltas are exact, a rescan would be waste.
            if (!HasUnwatchedDrives) return;

            if (interval <= TimeSpan.Zero) return;

            ct = CancellationTokenSource.CreateLinkedTokenSource(ct, _stopCts.Token).Token;
            lock (_rescanLock)
            {
                if (_rescanThread != null) return; // already running

                _rescanThread = new Thread(() => RescanLoop(interval, ct, onRescan, onError))
                {
                    IsBackground = true,
                    Name = "pathindex-rescan",
                };
                _rescanThread.Start();
            }
        }

        /// <summary>
        /// Sleeps in short slices so cancellation is responsive, and rebuilds whenever a
        /// full interval has elapsed since the last rescan.
        ///
        /// Each drive's due time comes from its walk state on disk (last completed pass +
        /// interval), so it holds across program runs; a pass cut short resumes.
        /// </summary>
        private void RescanLoop(
            TimeSpan interval,
            CancellationToken ct,
            Action<string> onRescan,
            Action<string, Exception> onError)
        {
            // The walk's progress and the last completed pass are kept per drive on disk
            // (LocalFileIndex.ResumableWalk.cs), so the interval counts across program runs: a
            // pass is due when the drive's last completed one is older than the interval, and a
            // pass cut short resumes. Build has just walked whatever was due at startup.
            // _lastRescanUtc holds the last FAILED attempt: a failing walk waits an hour.
            lock (_rescanLock) _lastRescanUtc = DateTime.MinValue;

            // Poll in slices rather than one long sleep: a machine that suspends and
            // resumes must not skip a rescan, and cancellation must not wait a full day.
            var slice = TimeSpan.FromMinutes(1);

            while (!ct.IsCancellationRequested && !_liveUpdatesStopped)
            {
                try
                {
                    if (ct.WaitHandle.WaitOne(slice)) return; // cancelled
                }
                catch (ObjectDisposedException) { return; }

                if (ct.IsCancellationRequested || _liveUpdatesStopped) return;

                DateTime lastFailure;
                lock (_rescanLock) lastFailure = _lastRescanUtc;
                if (DateTime.UtcNow - lastFailure < WalkRetryAfterFailure) continue;

                List<char> unwatched;
                lock (_liveThreads) unwatched = _unwatchedDrives.ToList();
                foreach (char letter in unwatched)
                {
                    if (ct.IsCancellationRequested || _liveUpdatesStopped) return;
                    DriveWalkNeed need = WalkNeedOf(letter, indexEmpty: false);
                    if (need == DriveWalkNeed.None) continue;
                    try
                    {
                        onRescan?.Invoke(need == DriveWalkNeed.Resume
                            ? $"Resuming the folder walk of {letter}: (no live USN watcher)"
                            : $"Rescanning {letter}: (no live USN watcher; last full pass over {interval.TotalHours:0} h ago)");

                        Interlocked.Increment(ref _backgroundWrites);
                        try { lock (_rebuildLock) RescanDriveLocked(letter, need == DriveWalkNeed.NewPass, ct); }
                        finally { Interlocked.Decrement(ref _backgroundWrites); }
                    }
                    catch (OperationCanceledException) { return; }
                    catch (Exception ex)
                    {
                        lock (_rescanLock) _lastRescanUtc = DateTime.UtcNow;
                        onError?.Invoke($"Periodic index rescan of {letter}: failed", ex);
                        break;
                    }
                }
            }
        }

        /// <summary>
        /// The per-drive live-update loop. Blocks on FSCTL_READ_USN_JOURNAL (kernel
        /// wait, zero CPU) until records arrive, then applies the delta. Exits cleanly
        /// when the CancellationToken is cancelled (which ends the
        /// wait at once).
        ///
        /// Exits silently (no error callback) when the volume cannot be opened — which
        /// happens when the process is not elevated. <see cref="StartLiveUpdates"/>
        /// pre-screens for that and skips starting this loop at all, so reaching the check
        /// here means access was lost after the pre-screen. The re-check is kept because it
        /// is cheap and this loop must never hammer onError on an inaccessible volume.
        ///
        /// Note the index is NOT self-maintaining without this loop: the build still
        /// happens (via LocalFileIndexDirectoryCrawler), but nothing tracks changes afterwards. See
        /// <see cref="StartPeriodicRescan"/> for the fallback that bounds staleness.
        /// </summary>
        private void LiveUpdateLoop(
            char driveLetter, LocalFileIndexUsnJournal.Cursor cursor, LocalFileIndexUsnJournal.CursorState state,
            CancellationToken ct, Action<string, Exception> onError)
        {
            // Probe admin access first. OpenVolume throws when not elevated;
            // exit the loop silently rather than hammering onError repeatedly.
            if (!LocalFileIndexUsnJournal.CanOpenVolume(driveLetter)) return;

            while (!ct.IsCancellationRequested && !_liveUpdatesStopped)
            {
                try
                {
                    // Block until at least one new record is available on this drive.
                    // LocalFileIndexUsnJournal.WaitForChanges parks the thread in the kernel; when
                    // the token fires it cancels its request and returns.
                    var waitResult = LocalFileIndexUsnJournal.WaitForChanges(driveLetter, cursor, ct);
                    if (ct.IsCancellationRequested || _liveUpdatesStopped) return;

                    if (!waitResult.Ok)
                    {
                        // Journal was recreated or cursor is too old — need full rebuild.
                        onError?.Invoke(
                            $"Live update on {char.ToUpper(driveLetter)}: USN journal cursor stale — full rebuild needed",
                            null);
                        return;
                    }

                    // Now drain all available records (non-blocking, same as startup).
                    LocalFileIndexUsnJournal.ReadChangesResult readResult;
                    var changes = LocalFileIndexUsnJournal.ReadChanges(driveLetter, cursor, out readResult);

                    if (!readResult.Ok)
                    {
                        onError?.Invoke(
                            $"Live update on {char.ToUpper(driveLetter)}: ReadChanges failed — full rebuild needed",
                            null);
                        return;
                    }

                    if (changes != null)
                    {
                        var changeList = new List<LocalFileIndexUsnJournal.ChangeRecord>(changes);
                        if (changeList.Count > 0)
                        {
                            bool ok;
                            LocalFileIndexJournalBatch.Plan plan;
                            // after a batch that failed, perhaps half written, the index may be further than the cursor
                            var before = state;
                            state &= ~LocalFileIndexUsnJournal.CursorState.Exact;
                            Interlocked.Increment(ref _backgroundWrites);
                            try { ok = ApplyDelta(driveLetter, changeList, cursor, readResult.AdvancedCursor, before, out plan, ct); }
                            finally { Interlocked.Decrement(ref _backgroundWrites); }
                            if (!ok)
                            {
                                // Delta too large — full rebuild needed.
                                onError?.Invoke(
                                    $"Live update on {char.ToUpper(driveLetter)}: delta too large — full rebuild needed",
                                    null);
                                return;
                            }
                            state |= LocalFileIndexUsnJournal.CursorState.Exact;
                            if (plan.NotListed.Count + plan.OnlineOnly.Count > 0)
                            {
                                ReportNotListed(driveLetter, plan);
                                state |= LocalFileIndexUsnJournal.CursorState.CrawlDue;
                            }
                        }
                    }

                    // Stopped meanwhile (a reset, shutdown): the saved cursor is no longer this thread's to write.
                    if (ct.IsCancellationRequested || _liveUpdatesStopped) return;
                    cursor = readResult.AdvancedCursor;
                    LocalFileIndexUsnJournal.SaveCursor(_indexPath, driveLetter, cursor, state);
                }
                catch (OperationCanceledException)
                {
                    return;
                }
                catch (Exception ex)
                {
                    if (ct.IsCancellationRequested || _liveUpdatesStopped) return;
                    onError?.Invoke(
                        $"Live update on {char.ToUpper(driveLetter)}: unexpected error", ex);
                    // Back off briefly before retrying so we don't spin on a persistent error.
                    Thread.Sleep(5_000);
                }
            }
        }

        /// <summary>Applies the live updates' journal records and commits; false = too many, a full rebuild is needed.</summary>
        private bool ApplyDelta(
            char driveLetter, List<LocalFileIndexUsnJournal.ChangeRecord> changes,
            LocalFileIndexUsnJournal.Cursor position, LocalFileIndexUsnJournal.Cursor end, LocalFileIndexUsnJournal.CursorState state,
            out LocalFileIndexJournalBatch.Plan plan, CancellationToken ct)
        {
            if (!ApplyJournalChanges(driveLetter, changes, position, end, state, out plan, null, ct)) return false;
            // Most batches have nothing of the index in them, so no commit. If the index is not known to stand at the position, the
            // writer may hold what an earlier commit failed with.
            if (plan.IsEmpty && state.HasFlag(LocalFileIndexUsnJournal.CursorState.Exact)) return true;
            _writer.Commit();
            _view.RefreshBlocking();
            return true;
        }

        // ── Dispose ───────────────────────────────────────────────────────────────

        public void Dispose()
        {
            // Also stops the periodic-rescan loop, which polls this flag between slices.
            _liveUpdatesStopped = true;
            try { _stopCts.Cancel(); } catch (ObjectDisposedException) { }

            // Let the live threads see the cancellation and exit before the writer closes, so
            // none is mid-delta against a disposed writer. Their wait ends at once
            // with the cancellation; the timeout only bounds a thread stuck applying a
            // large delta (it then fails on the closed writer, and since its cursor was not
            // saved, that delta is simply replayed from the journal by the next Build).
            Thread[] live;
            LocalFileIndexFolderWatcher[] watchers;
            lock (_liveThreads)
            {
                live = _liveThreads.ToArray();
                watchers = _folderWatchers.ToArray();
            }
            foreach (var w in watchers) w.Dispose();
            foreach (var t in live)
            {
                if (t != Thread.CurrentThread) t.Join(TimeSpan.FromSeconds(2));
            }
            // The rescan too: it writes the walk state, which a reset empties next.
            Thread rescan;
            lock (_rescanLock) rescan = _rescanThread;
            if (rescan != null && rescan != Thread.CurrentThread) rescan.Join(TimeSpan.FromSeconds(2));

            try
            {
                try { _view?.Dispose(); }
                finally
                {
                    EngineWriter closing;
                    lock (_writerLock) { closing = _writerOpen; _writerOpen = null; }
                    closing?.Dispose();   // commits what is pending, as Lucene's writer did on close
                }
            }
            finally { _docs?.Dispose(); }
        }
    }

    // ── PathEntry ─────────────────────────────────────────────────────────────
    // Carries a full path and its last-write time (Unix ms as a string) out of
    // the index. The string representation avoids a long→string conversion
    // at every layer — callers embed it directly into JSON.

    public sealed class PathEntry
    {
        public string Path { get; }
        /// <summary>Last-write time as Unix milliseconds (string), e.g. "1720000000000". "0" if unknown.</summary>
        public string DateMs { get; }
        /// <summary>
        /// Non-empty only for Otzaria addin entry-point files. Value is the lowercased
        /// form of "תוסף אוצריא: {name from manifest.json}" as stored in the index.
        /// Empty string for all other documents.
        /// </summary>
        public string AddinName { get; }
        public PathEntry(string path, string dateMs, string addinName = "")
        { Path = path; DateMs = dateMs; AddinName = addinName ?? ""; }
        /// <summary>The entry's catalog ranking keys, read from the index while collecting
        /// (the order the search returned it in; the UserSpace merge reuses them).</summary>
        internal RankKeys Keys { get; set; }
    }
}
