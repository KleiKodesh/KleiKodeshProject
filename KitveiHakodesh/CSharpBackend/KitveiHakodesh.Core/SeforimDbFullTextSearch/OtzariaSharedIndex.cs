using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Threading;
using FtsLib.Index;
using KitveiHakodesh.Core.SeforimDb;
using KitveiHakodesh.Core.Settings;
using KitveiHakodesh.Search;
using KitveiHakodesh.SeforimDbReading.OtzariaIndex;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch
{
    /// <summary>
    /// Kitvei HaKodesh on OTZARIA'S library index, when the active seforim.db is Otzaria's: one index folder
    /// for both programs instead of a second index of the same library beside the app.
    ///
    /// When: <see cref="FolderFor"/> - the database has an Otzaria index folder where Otzaria keeps it
    /// (<c>&lt;dirname(libraryPath)&gt;/index/library</c>, Otzaria's <c>app_paths.dart</c>
    /// <c>_getDefaultIndexPath</c>; <see cref="OtzariaIndexLocation"/>), or it is the Otzaria install's own
    /// database (<see cref="SeforimDbPathResolver.OtzariaDatabasePath"/>, where the folder is created). The
    /// index then lives in Otzaria's folder, not beside the app (root CLAUDE.md's rule is for this app's own
    /// files; this folder is Otzaria's, shared on purpose). Otherwise nothing changes: the app's own index
    /// beside it, without positions.
    ///
    /// Building and updating: a background thread at background priority runs Otzaria's own start-up step
    /// (<see cref="OtzariaIndexBuilder.Ensure"/>: under the folder's update lock, waiting while Otzaria holds
    /// it; a full build in Otzaria's format when the folder needs one, else the per-book update of the changed
    /// books, <see cref="OtzariaBookUpdates"/>). Whichever program takes the lock first does the work; the
    /// other then finds nothing to do. Run at start, when the database changes (<see cref="Refresh"/>) and on a
    /// reset (<see cref="Rebuild"/>).
    ///
    /// Searching is not here: the coordinator searches this folder through the same code as its own index
    /// (<see cref="SeforimDbFtsEngine"/> otzariaFormat, read-only; the index's positions are its one difference,
    /// FtsLib.Index.FtsSeforimIndex.HasPositions).
    ///
    /// Book order: Otzaria owns its index's order (its <c>app_order.stamp</c>); this app does not re-sort it
    /// (<see cref="ResortsOtzariaIndex"/>).
    /// </summary>
    public sealed class OtzariaSharedIndex : IDisposable
    {
        /// <summary>
        /// The maintainer's decision (2026-12-23): this app does NOT re-sort Otzaria's index. Otzaria owns the
        /// order of its index (it re-sorts it to its own order, app_order.stamp), so the search page's "default
        /// book order" setting does not apply to it and results stream in Otzaria's order. Set true to apply
        /// the setting anyway: the app then re-sorts the shared index to its order after each update
        /// (<see cref="SeforimIndexWriter.ResortAndClose"/>), and Otzaria's next per-book update or start-up
        /// re-sort will move it back to Otzaria's order.
        /// </summary>
        public const bool ResortsOtzariaIndex = false;

        /// <summary>
        /// Otzaria's library index folder for <paramref name="databasePath"/>, or null when this app keeps its
        /// own index: the folder Otzaria already has for it (<see cref="OtzariaIndexLocation.FindLibraryIndex"/>),
        /// or, for the Otzaria install's own database, where Otzaria puts it.
        /// </summary>
        public static string? FolderFor(string? databasePath)
        {
            if (string.IsNullOrWhiteSpace(databasePath)) return null;
            string? found = OtzariaIndexLocation.FindLibraryIndex(databasePath!);
            if (found != null) return found;
            if (!SamePath(databasePath!, SeforimDbPathResolver.OtzariaDatabasePath)) return null;
            var roots = OtzariaIndexLocation.CandidateRoots(databasePath!);
            return roots.Count == 0 ? null : Path.Combine(roots[0], OtzariaIndexLocation.LibraryFolderName);
        }

        private static bool SamePath(string a, string b)
        {
            try { return string.Equals(Path.GetFullPath(a), Path.GetFullPath(b), StringComparison.OrdinalIgnoreCase); }
            catch (Exception) { return false; }
        }

        private readonly string _db;
        private readonly string _dir;
        private readonly Action<FtsIndexLogLevel, string, Exception?> _log;
        private readonly Action _changed;
        private readonly object _lock = new object();
        private readonly CancellationTokenSource _stop = new CancellationTokenSource();

        private Thread? _worker;
        private bool _started, _again, _rebuild, _disposed;
        /// <summary>A failed step is tried again (another program may have held a file for a moment): so many times,
        /// after 5, 10, 20, 40 and 80 seconds, or at once when a step is asked for.</summary>
        private const int MaxRetries = 5;
        private static readonly TimeSpan FirstRetryDelay = TimeSpan.FromSeconds(5);
        private readonly AutoResetEvent _asked = new AutoResetEvent(false);
        private volatile bool _built, _working, _failed;
        private volatile string _stage = "";
        private long _done, _total;

        private readonly Action _releaseReader;
        private readonly string? _extrasFolder;
        private readonly Func<IReadOnlyList<SeforimDbAdditionalLibrary>> _libraries;
        /// <summary>No extra library, or their index is current.</summary>
        private volatile bool _extrasReady = true;

        /// <summary>The extra libraries' own index folder (<see cref="OtzariaExtrasIndex"/>).</summary>
        public string? ExtrasFolder => _extrasFolder;

        /// <summary>The set of extra libraries changed: not ready until the next step (<see cref="Refresh"/>) has
        /// checked their index (or deleted it, none left), so no search reads the old index under the new set.</summary>
        public void ExtrasChanged()
        {
            if (ExtrasNeedStep()) _extrasReady = false;
            Changed();
        }

        /// <summary>Extra libraries to index, or their index left after they were removed.</summary>
        private bool ExtrasNeedStep() => _extrasFolder != null && (_libraries().Count > 0 || Directory.Exists(_extrasFolder));

        /// <param name="databasePath">Otzaria's seforim.db.</param>
        /// <param name="folder">Its library index folder (<see cref="FolderFor"/>).</param>
        /// <param name="log">The coordinator's log sink.</param>
        /// <param name="changed">Called when the status changed (the progress stream's signal).</param>
        /// <param name="releaseReader">Called when a full build is about to empty the folder: the searching handle
        /// lets go of it.</param>
        /// <param name="extrasFolder">The extra libraries' own index (<see cref="OtzariaExtrasIndex"/>), kept current after
        /// Otzaria's index by the same step.</param>
        /// <param name="libraries">The extra libraries now (none: no extras index).</param>
        public OtzariaSharedIndex(string databasePath, string folder, Action<FtsIndexLogLevel, string, Exception?> log, Action changed,
            Action releaseReader, string? extrasFolder = null, Func<IReadOnlyList<SeforimDbAdditionalLibrary>>? libraries = null)
        {
            _extrasFolder = extrasFolder;
            _libraries = libraries ?? (() => Array.Empty<SeforimDbAdditionalLibrary>());
            // not ready until the step has checked them (a search meanwhile would miss them) or deleted a left index
            _extrasReady = !ExtrasNeedStep();
            _releaseReader = releaseReader;
            _db = databasePath ?? throw new ArgumentNullException(nameof(databasePath));
            _dir = folder ?? throw new ArgumentNullException(nameof(folder));
            _log = log;
            _changed = changed;
        }

        /// <summary>The shared index folder.</summary>
        public string Folder => _dir;

        /// <summary>A finished build of Otzaria's format is in the folder: searches are served.</summary>
        public bool IsReady => _built && _extrasReady && !_disposed;

        /// <summary>The background thread is building, updating or waiting for the other program.</summary>
        public bool IsWorking => _working;

        /// <summary>The searchable index is being changed: by the background step, or by whoever holds its update lock
        /// (Otzaria's own update, a merge).</summary>
        public bool IsUpdating
        {
            get
            {
                if (!IsReady) return false;
                if (_working) return true;
                try { return UpdateLock.Owner(_dir) != null; }
                catch (Exception ex) when (ex is SeforimEngineException || ex is IOException)
                {
                    _log(FtsIndexLogLevel.Debug, "FTS (Otzaria's index): the update lock could not be read", ex);
                    return false;
                }
            }
        }

        /// <summary>The last attempt failed and nothing is searchable (the extra libraries' index missing counts:
        /// searches wait for it).</summary>
        public bool Failed => _failed && !IsReady;

        /// <summary>The background step's stage (<see cref="OtzariaBuildProgress.Stage"/>), "" when idle.</summary>
        public string Stage => _stage;

        /// <summary>Stage "waiting" is for the library's file (another program writes it), not for the index's update lock.</summary>
        public bool WaitsForLibrary => _waitsForLibrary;
        private volatile bool _waitsForLibrary;

        /// <summary>Time left of the stage "indexing"; null when it cannot be measured (yet).</summary>
        public int? EtaSeconds => _eta.SecondsLeft;
        private readonly Common.ProgressEta _eta = new Common.ProgressEta();

        public long Done => Interlocked.Read(ref _done);
        public long Total => Interlocked.Read(ref _total);

        // ── Building and updating ────────────────────────────────────────────────

        /// <summary>Starts the background step once (idempotent; cheap on every call).</summary>
        public void Start()
        {
            lock (_lock)
            {
                if (_started || _disposed) return;
                _started = true;
                Launch();
            }
        }

        /// <summary>The database changed: run the step again (the per-book update of the changed books).</summary>
        public void Refresh()
        {
            lock (_lock)
            {
                if (_disposed) return;
                _started = true;
                if (_worker != null) { _again = true; _asked.Set(); return; }
                Launch();
            }
        }

        /// <summary>A full rebuild of the shared index (the user's reset), under the update lock.</summary>
        public void Rebuild()
        {
            lock (_lock)
            {
                if (_disposed) return;
                _rebuild = true;
                _started = true;
                if (_worker != null) { _again = true; _asked.Set(); return; }
                Launch();
            }
        }

        private static readonly Dictionary<string, object> FolderGates = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);

        private static object FolderGate(string folder)
        {
            string key = Path.GetFullPath(folder);
            lock (FolderGates)
            {
                if (!FolderGates.TryGetValue(key, out var gate)) FolderGates[key] = gate = new object();
                return gate;
            }
        }

        private void Launch()
        {
            _worker = new Thread(Work) { IsBackground = true, Priority = ThreadPriority.Lowest, Name = "Otzaria shared index" };
            _working = true;
            _worker.Start();
        }

        private void Work()
        {
            using var priority = BackgroundPriority.Enter();
            var ct = _stop.Token;
            int retries = 0;
            while (true)
            {
                bool rebuild, stepFailed = false;
                lock (_lock)
                {
                    rebuild = _rebuild;
                    _rebuild = false;
                    if (_again) retries = 0;
                    _again = false;
                }
                try
                {
                    _built = !OtzariaIndexFormat.NeedsBuild(_dir);
                    Changed();
                    // another program writing the database right now: not read half-written
                    while (!SeforimDbReadiness.IsReadyToIndex(_db, out string why))
                    {
                        _waitsForLibrary = true;
                        _stage = "waiting";
                        Changed();
                        _log(FtsIndexLogLevel.Information, "FTS (Otzaria's index): waiting for the seforim DB - " + why, null);
                        if (ct.WaitHandle.WaitOne(TimeSpan.FromMinutes(1))) return;
                    }
                    _waitsForLibrary = false;
                    _stage = "";
                    Directory.CreateDirectory(_dir);
                    var progress = new Progress(this);
                    // one step per folder in this process too (the update lock is the processes' rule; two
                    // handles of one process may both hold it where the OS lock is per process)
                    lock (FolderGate(_dir))
                    {
                    if (rebuild)
                    {
                        _log(FtsIndexLogLevel.Information, "FTS (Otzaria's index): full rebuild of " + _dir, null);
                        _built = false;
                        DropReader();
                        LogSkipped(OtzariaIndexBuilder.Build(_db, _dir, progress, ct, SeforimDbFtsEngine.UpdateOwner));
                    }
                    else
                    {
                        var result = OtzariaIndexBuilder.Ensure(_db, _dir, progress, ct, SeforimDbFtsEngine.UpdateOwner,
                            m => _log(FtsIndexLogLevel.Debug, "FTS (Otzaria's index): " + m, null));
                        _log(FtsIndexLogLevel.Information, "FTS (Otzaria's index) " + _dir + ": " + result, null);
                        LogSkipped(result.Skipped);
                    }
#pragma warning disable CS0162 // the maintainer's switch (ResortsOtzariaIndex)
                    if (ResortsOtzariaIndex) ResortToSavedOrder(ct);
#pragma warning restore CS0162
                    }
                    _built = !OtzariaIndexFormat.NeedsBuild(_dir);
                    if (_built) EnsureExtras(progress, ct);
                    _failed = !_built;
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested)
                {
                    return;
                }
                catch (Exception ex)
                {
                    _log(FtsIndexLogLevel.Error, "FTS (Otzaria's index): build / update failed in " + _dir, ex);
                    try { _built = !OtzariaIndexFormat.NeedsBuild(_dir); } catch (Exception) { _built = false; }
                    _failed = stepFailed = true;
                }
                finally
                {
                    _stage = "";
                }
                lock (_lock)
                {
                    if (stepFailed) _rebuild |= rebuild;   // still asked for
                    if (_disposed || (!_again && (!stepFailed || retries == MaxRetries)))
                    {
                        _worker = null;
                        _working = false;
                        break;
                    }
                }
                if (!stepFailed) continue;
                Changed();
                var delay = TimeSpan.FromTicks(FirstRetryDelay.Ticks << retries++);
                _log(FtsIndexLogLevel.Information, "FTS (Otzaria's index): the failed step is tried again in " + (int)delay.TotalSeconds + " s", null);
                if (WaitHandle.WaitAny(new[] { ct.WaitHandle, _asked }, delay) == 0) return;
            }
            Changed();
        }

        /// <summary>The extra libraries' own index beside Otzaria's (<see cref="OtzariaExtrasIndex"/>): built again when
        /// it is not current (the set or a file changed, or Otzaria's index outgrew its base). The searching handle,
        /// which holds it as a peer, lets go of it first.</summary>
        private void EnsureExtras(IProgress<OtzariaBuildProgress> progress, CancellationToken ct)
        {
            var libraries = _libraries();
            if (_extrasFolder != null && libraries.Count == 0 && Directory.Exists(_extrasFolder))
            {
                // the extra libraries removed: their index goes, after the searching handle let go of it
                _log(FtsIndexLogLevel.Information, "FTS (Otzaria's index): no extra libraries; deleting " + _extrasFolder, null);
                DropReader();
                OtzariaExtrasIndex.Remove(_extrasFolder, ct);
            }
            if (_extrasFolder == null || libraries.Count == 0) { _extrasReady = true; return; }
            if (OtzariaExtrasIndex.IsCurrent(_extrasFolder, _dir, libraries))
            {
                _extrasReady = true;   // searchable meanwhile
                try { if (OtzariaExtrasIndex.FinishMerge(_extrasFolder, ct)) DropReader(); }
                catch (SeforimEngineException ex) { _log(FtsIndexLogLevel.Warning, "FTS (Otzaria's index): merging the extra libraries' index failed", ex); }
                return;
            }
            _extrasReady = false;
            Changed();
            _log(FtsIndexLogLevel.Information, "FTS (Otzaria's index): building the extra libraries' index in " + _extrasFolder, null);
            DropReader();
            LogSkipped(OtzariaExtrasIndex.Build(_extrasFolder, _dir, libraries, progress, ct));
            // an engine opened while it was built goes without it: the next search opens one with it
            DropReader();
            if (!OtzariaExtrasIndex.IsCurrent(_extrasFolder, _dir, libraries))
                throw new InvalidOperationException("the extra libraries' index is not current after its build: " + _extrasFolder);
            _extrasReady = true;
        }

        /// <summary>Only with <see cref="ResortsOtzariaIndex"/>: the shared index re-sorted to the app's saved
        /// book order (catalog order needs nothing), under the update lock.</summary>
        private void ResortToSavedOrder(CancellationToken ct)
        {
            string order = SeforimDbFtsIndexer.ReadBuiltOrder(SeforimDbFtsIndexFolder.Resolve());
            if (order == SeforimDbFtsBookOrder.Catalog) return;
            using var hold = OtzariaIndexBuilder.TakeUpdateLockWaiting(_dir, SeforimDbFtsEngine.UpdateOwner, ct);
            List<long> catalog;
            using (var source = new OtzariaSeforimSource(_db))
            {
                catalog = new List<long>();
                foreach (long b in source.CatalogBookOrder()) if (!SeforimDbNoteIds.IsVirtual(b)) catalog.Add(b);
            }
            var ordered = SeforimDbFtsBookOrder.Apply(new SeforimDbQueries(_db), catalog, order);
            using var index = SeforimIndex.Open(_dir);
            index.OpenWriter().ResortAndClose(ordered);
        }

        private sealed class Progress : IProgress<OtzariaBuildProgress>
        {
            private readonly OtzariaSharedIndex _owner;
            public Progress(OtzariaSharedIndex owner) { _owner = owner; }
            public void Report(OtzariaBuildProgress p)
            {
                _owner._stage = p.Stage;
                Interlocked.Exchange(ref _owner._done, p.Done);
                Interlocked.Exchange(ref _owner._total, p.Total);
                if (p.Stage == "indexing") _owner._eta.Report(p.Done, p.Total);
                // a full build empties the index first: not searchable until it is done
                if (p.Stage == "indexing" && p.Done == 0) { _owner._built = false; _owner.DropReader(); }
                _owner.Changed();
            }
        }

        /// <summary>Lines a build or update could not read: indexed empty (or without a note), never a failed build.</summary>
        private void LogSkipped(IReadOnlyList<OtzariaSkippedLine> skipped)
        {
            if (skipped.Count > 0)
                _log(FtsIndexLogLevel.Warning, "FTS (Otzaria's index): " + skipped.Count + " unreadable lines indexed without their text, first "
                    + skipped[0], null);
        }

        private void Changed()
        {
            try { _changed(); }
            catch (Exception ex) { _log(FtsIndexLogLevel.Debug, "FTS (Otzaria's index): progress signal failed", ex); }
        }

        /// <summary>Stops the background step (waits for it a while: off the UI thread) and closes the index.</summary>
        public void Dispose()
        {
            Thread? worker;
            lock (_lock)
            {
                if (_disposed) return;
                _disposed = true;
                worker = _worker;
            }
            _stop.Cancel();
            worker?.Join(TimeSpan.FromSeconds(25));
        }

        private void DropReader()
        {
            try { _releaseReader(); }
            catch (Exception ex) { _log(FtsIndexLogLevel.Warning, "FTS (Otzaria's index): releasing the search handle failed", ex); }
        }
    }
}
