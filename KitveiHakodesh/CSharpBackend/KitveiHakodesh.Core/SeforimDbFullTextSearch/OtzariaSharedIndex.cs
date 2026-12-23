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
    /// Searching: one read-only handle, reloaded when a program commits (meta.json's write, else every
    /// <see cref="ChangeCheckEvery"/>). The engine decides the hits from the index positions (word distance,
    /// order, phrases); a hit's snippet window is located from its session for the rows shown only
    /// (<see cref="Windows"/>), over the line's text as Otzaria's index holds it
    /// (<see cref="OtzariaNoteLayout.LaidOutText"/>).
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

        /// <summary>How often a search asks the engine whether a program committed (the engine's
        /// ReloadIfChanged); a meta.json write seen sooner reloads at once.</summary>
        public static readonly TimeSpan ChangeCheckEvery = TimeSpan.FromSeconds(2);

        /// <summary>The cached search sessions windows are located from (the latest searches').</summary>
        private const int MaxWindowSessions = 4;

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
        private volatile bool _built, _working, _failed;
        private volatile string _stage = "";
        private long _done, _total;

        private SeforimIndex? _reader;
        private string _readerMeta = "";
        private readonly Stopwatch _sinceCheck = new Stopwatch();
        private int _readerGeneration;
        private Dictionary<long, string[]>? _blockKeys;
        private readonly List<WindowSession> _windowSessions = new List<WindowSession>();

        /// <param name="databasePath">Otzaria's seforim.db.</param>
        /// <param name="folder">Its library index folder (<see cref="FolderFor"/>).</param>
        /// <param name="log">The coordinator's log sink.</param>
        /// <param name="changed">Called when the status changed (the progress stream's signal).</param>
        public OtzariaSharedIndex(string databasePath, string folder, Action<FtsIndexLogLevel, string, Exception?> log, Action changed)
        {
            _db = databasePath ?? throw new ArgumentNullException(nameof(databasePath));
            _dir = folder ?? throw new ArgumentNullException(nameof(folder));
            _log = log;
            _changed = changed;
        }

        /// <summary>The shared index folder.</summary>
        public string Folder => _dir;

        /// <summary>A finished build of Otzaria's format is in the folder: searches are served.</summary>
        public bool IsReady => _built && !_disposed;

        /// <summary>The background thread is building, updating or waiting for the other program.</summary>
        public bool IsWorking => _working;

        /// <summary>The last attempt failed and nothing is searchable.</summary>
        public bool Failed => _failed && !_built;

        /// <summary>The background step's stage (<see cref="OtzariaBuildProgress.Stage"/>), "" when idle.</summary>
        public string Stage => _stage;

        public long Done => Interlocked.Read(ref _done);
        public long Total => Interlocked.Read(ref _total);

        /// <summary>Test hook: lines whose snippet window was located (<see cref="Windows"/> and the search's
        /// seeded first hits), since the process started.</summary>
        public static long WindowsLocated;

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
                _blockKeys = null;
                _started = true;
                if (_worker != null) { _again = true; return; }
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
                if (_worker != null) { _again = true; return; }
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
            while (true)
            {
                bool rebuild;
                lock (_lock)
                {
                    rebuild = _rebuild;
                    _rebuild = false;
                    _again = false;
                }
                try
                {
                    _built = !OtzariaIndexFormat.NeedsBuild(_dir);
                    Changed();
                    // another program writing the database right now: not read half-written
                    while (!SeforimDbReadiness.IsReadyToIndex(_db, out string why))
                    {
                        _stage = "waiting";
                        Changed();
                        _log(FtsIndexLogLevel.Information, "FTS (Otzaria's index): waiting for the seforim DB - " + why, null);
                        if (ct.WaitHandle.WaitOne(TimeSpan.FromMinutes(1))) return;
                    }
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
                        OtzariaIndexBuilder.Build(_db, _dir, progress, ct, SeforimDbFtsEngine.UpdateOwner);
                    }
                    else
                    {
                        var result = OtzariaIndexBuilder.Ensure(_db, _dir, progress, ct, SeforimDbFtsEngine.UpdateOwner,
                            m => _log(FtsIndexLogLevel.Debug, "FTS (Otzaria's index): " + m, null));
                        _log(FtsIndexLogLevel.Information, "FTS (Otzaria's index) " + _dir + ": " + result, null);
                    }
#pragma warning disable CS0162 // the maintainer's switch (ResortsOtzariaIndex)
                    if (ResortsOtzariaIndex) ResortToSavedOrder(ct);
#pragma warning restore CS0162
                    }
                    _built = !OtzariaIndexFormat.NeedsBuild(_dir);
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
                    _failed = true;
                }
                finally
                {
                    _stage = "";
                    lock (_lock) { _readerGeneration++; }
                }
                lock (_lock)
                {
                    if (!_again || _disposed)
                    {
                        _worker = null;
                        _working = false;
                        break;
                    }
                }
            }
            Changed();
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
                // a full build empties the index first: not searchable until it is done
                if (p.Stage == "indexing" && p.Done == 0) { _owner._built = false; _owner.DropReader(); }
                _owner.Changed();
            }
        }

        private void Changed()
        {
            try { _changed(); }
            catch (Exception ex) { _log(FtsIndexLogLevel.Debug, "FTS (Otzaria's index): progress signal failed", ex); }
        }

        // ── Searching ────────────────────────────────────────────────────────────

        /// <summary>The read-only handle over the folder, following other programs' commits; null while no
        /// finished build is there.</summary>
        private SeforimIndex? Reader()
        {
            lock (_lock)
            {
                if (!_built || _disposed) return null;
                string meta = Path.Combine(_dir, FtsSeforimIndex.IndexFileName);
                string stamp = File.Exists(meta) ? File.GetLastWriteTimeUtc(meta).Ticks.ToString(CultureInfo.InvariantCulture) : "";
                if (_reader == null)
                {
                    _reader = SeforimIndex.OpenReadOnly(_dir);
                    _readerMeta = stamp;
                    _sinceCheck.Restart();
                    _readerGeneration++;
                }
                else if (_readerMeta != stamp || _sinceCheck.Elapsed >= ChangeCheckEvery)
                {
                    _sinceCheck.Restart();
                    try
                    {
                        if (_reader.ReloadIfChanged()) _readerGeneration++;
                        _readerMeta = stamp;
                    }
                    catch (SeforimEngineException e)
                    {
                        // the snapshot in hand still answers; the next search asks again
                        _log(FtsIndexLogLevel.Debug, "FTS (Otzaria's index): reload failed, keeping the snapshot: " + e.Message, null);
                    }
                }
                return _reader;
            }
        }

        /// <summary>Closes the read handle and the cached sessions (a full build empties the folder; idle).</summary>
        private void DropReader()
        {
            List<WindowSession> sessions;
            SeforimIndex? reader;
            lock (_lock)
            {
                sessions = new List<WindowSession>(_windowSessions);
                _windowSessions.Clear();
                reader = _reader;
                _reader = null;
                _readerGeneration++;
            }
            foreach (var s in sessions) s.Dispose();
            reader?.Dispose();
        }

        /// <summary>Idle: the read handle and the sessions are closed (opened again by the next search).</summary>
        public void ReleaseIdle() => DropReader();

        /// <summary>The engine request of an app query (FtsLib's syntax: <see cref="FtsQuerySyntax"/>) with the
        /// page's settings. Unlike the app's own index (no positions: the words checked on the text), the
        /// engine decides word distance, order and quoted phrases from the positions.</summary>
        private static SearchOptions Options(string query, int maxWordDistance, bool requireOrdered, int contextWords)
        {
            var words = FtsQuerySyntax.Terms(query);
            // A query that is one quoted phrase: the engine's Otzaria literal phrase lets it cross into the next
            // line; this app's phrase is inside one line (FtsLib), so it goes as the same adjacency, in order,
            // per line (Otzaria's proximity with no gaps).
            Proximity? phrase = null;
            if (words.Count > 1 && words[0].Options.Phrase is int id && words.TrueForAll(w => w.Options.Phrase == id && w.Options.Exclude != true))
            {
                foreach (var w in words) w.Options.Phrase = null;
                phrase = Proximity.Ordered(new int[words.Count - 1]);
            }
            return new SearchOptions(words)
            {
                Proximity = phrase,
                IgnoreQuotes = true,
                KtivRules = KtivRules.FtsLib,
                MaxWordDistance = maxWordDistance,
                RequireOrdered = requireOrdered,
                ContextWords = contextWords,
                WordWindows = true,
            };
        }

        /// <summary>The books a scope takes (real books: a footnote is a part of its line here, so a notes
        /// book taken takes its book). Null scope = every book.</summary>
        internal List<long>? BooksIn(FtsLib.FtsScope? scope)
        {
            if (scope == null || scope.IsEverything && scope.Without.Count == 0) return null;
            Dictionary<long, string[]> keys;
            lock (_lock) keys = _blockKeys!;
            if (keys == null)
            {
                using (var corpus = new SeforimDbFtsCorpus(_db)) keys = FtsSeforimIndex.BlockKeysOf(corpus);
                lock (_lock) _blockKeys = keys;
            }
            var books = new List<long>();
            var seen = new HashSet<long>();
            foreach (long b in FtsSeforimIndex.BlocksIn(scope, keys))
            {
                long book = SeforimDbNoteIds.SourceBookOf(b);
                if (seen.Add(book)) books.Add(book);
            }
            return books;
        }

        /// <summary>
        /// A search's hits in batches (the plan of <see cref="SeforimDbFtsSearcher.BatchSizeAt"/>, a batch going
        /// out once its first hit waited <see cref="SeforimDbFtsSearcher.FlushAfterMs"/>), each hit its line,
        /// book and index position from the engine (no text read, no window): the hit carries
        /// <see cref="FtsHit.SnippetFlagPending"/> and its window is located when its row is shown
        /// (<see cref="Windows"/>). Only the search's first <see cref="SeforimDbFtsSearcher.SeedSnippetTextHitCount"/>
        /// hits - the first screen - get their windows and texts now. Null when nothing is searchable.
        /// </summary>
        internal IEnumerable<SeforimDbFtsHitBatch>? Search(string query, int maxWordDistance, bool requireOrdered, int contextWords,
            FtsTermTable terms, List<long>? books, IReadOnlySet<int>? hiddenBookIds, FtsLib.FtsPositionSet? skipPositions,
            Action<string>? onStage, bool seed, CancellationToken ct)
        {
            var reader = Reader();
            if (reader == null) return null;
            return SearchIterator(reader, query, maxWordDistance, requireOrdered, contextWords, terms, books, hiddenBookIds,
                skipPositions, onStage, seed, ct);
        }

        private IEnumerable<SeforimDbFtsHitBatch> SearchIterator(SeforimIndex reader, string query, int maxWordDistance,
            bool requireOrdered, int contextWords, FtsTermTable terms, List<long>? books, IReadOnlySet<int>? hiddenBookIds,
            FtsLib.FtsPositionSet? skipPositions, Action<string>? onStage, bool seed, CancellationToken ct)
        {
            if (hiddenBookIds is { Count: 0 }) hiddenBookIds = null;
            var options = Options(query, maxWordDistance, requireOrdered, contextWords);
            if (books != null) options.Books = books;
            onStage?.Invoke("lookup");
            int generation;
            lock (_lock) generation = _readerGeneration;
            var window = new WindowSession(Key(query, maxWordDistance, requireOrdered, contextWords), reader.SearchStreaming(options, ct), generation);
            Register(window);
            int seedLeft = seed ? SeforimDbFtsSearcher.SeedSnippetTextHitCount : 0;
            int batchIndex = 0;
            long taken = 0;
            var batch = new List<(FtsHit Hit, long HitIndex)>(SeforimDbFtsSearcher.FirstBatchSize);
            var age = new Stopwatch();
            while (true)
            {
                ct.ThrowIfCancellationRequested();
                int want = SeforimDbFtsSearcher.BatchSizeAt(batchIndex);
                bool complete;
                PlacedHit[] hits;
                lock (window.Gate)
                {
                    int wait = batch.Count == 0 ? 1000 : (int)Math.Max(0, SeforimDbFtsSearcher.FlushAfterMs - age.ElapsedMilliseconds);
                    complete = window.Session.Pull(taken + want - batch.Count, wait);
                    long available = window.Session.HitCount - taken;
                    hits = available <= 0 ? Array.Empty<PlacedHit>()
                        : window.Session.GetHits(taken, (int)Math.Min(available, want - batch.Count));
                }
                foreach (var hit in hits)
                {
                    long hitIndex = taken++;
                    long position = hit.Position + 1;
                    if (hiddenBookIds != null && hiddenBookIds.Contains((int)hit.BookId)) continue;
                    if (skipPositions != null && skipPositions.Contains(position)) continue;
                    if (batch.Count == 0) age.Restart();
                    batch.Add((new FtsHit
                    {
                        LineId = hit.LineId,
                        BookId = hit.BookId,
                        IndexPosition = position,
                        SnippetFlags = FtsHit.SnippetFlagPending,
                    }, hitIndex));
                }
                bool flush = batch.Count >= want || batch.Count > 0 && (complete || age.ElapsedMilliseconds >= SeforimDbFtsSearcher.FlushAfterMs);
                if (flush)
                {
                    var texts = new List<FtsSnippetText>();
                    if (seedLeft > 0)
                    {
                        onStage?.Invoke("snippets");
                        int n = Math.Min(seedLeft, batch.Count);
                        var seeded = batch.GetRange(0, n);
                        texts = LocateAndText(window, seeded, terms, contextWords);
                        seedLeft -= n;
                    }
                    var list = new List<FtsHit>(batch.Count);
                    foreach (var (h, _) in batch) list.Add(h);
                    batch.Clear();
                    batchIndex++;
                    yield return new SeforimDbFtsHitBatch(list, texts);
                    onStage?.Invoke("fetch");
                }
                if (complete && taken >= window.Session.HitCount && batch.Count == 0) yield break;
            }
        }

        /// <summary>
        /// The windows of the given hits under a search's settings, for the rows a page shows: each hit's
        /// window from the search's own session (its positions, <see cref="SearchSession.LocateLines"/>), over
        /// the line's text as the index holds it. <paramref name="positions"/>: each line's index position
        /// (<see cref="FtsHit.IndexPosition"/>), which finds the hit in the session; without it (or for a line
        /// the session does not hold) the engine locates the window on the text. A line that is gone, or no
        /// longer matches, is absent.
        /// </summary>
        internal List<FtsHit> Windows(string query, IReadOnlyList<long> lineIds, IReadOnlyList<long>? positions,
            int maxWordDistance, bool requireOrdered, int contextWords, FtsTermTable terms)
        {
            var reader = Reader();
            var result = new List<FtsHit>();
            if (reader == null || lineIds.Count == 0) return result;
            var window = SessionFor(reader, query, maxWordDistance, requireOrdered, contextWords);
            var asked = new List<(FtsHit Hit, long HitIndex)>(lineIds.Count);
            for (int i = 0; i < lineIds.Count; i++)
            {
                long position = positions != null && i < positions.Count ? positions[i] : 0;
                long hitIndex = position > 0 ? window.HitIndexOf(position - 1, lineIds[i]) : -1;
                asked.Add((new FtsHit { LineId = lineIds[i], IndexPosition = position }, hitIndex));
            }
            LocateAndText(window, asked, terms, contextWords, keepText: false);
            foreach (var (hit, _) in asked)
                if ((hit.SnippetFlags & FtsHit.SnippetFlagPending) == 0 && hit.SnippetEnd > 0) result.Add(hit);
            return result;
        }

        /// <summary>
        /// Locates the windows of <paramref name="hits"/> (their index in the session's hits, -1 = unknown)
        /// from the session over the lines' texts as the index holds them (read for these lines only), sets each
        /// hit's descriptor and clears its pending flag; returns their snippet texts (for the page's cache).
        /// A hit whose line is gone keeps its pending flag.
        /// </summary>
        private static List<FtsSnippetText> LocateAndText(WindowSession window, List<(FtsHit Hit, long HitIndex)> hits,
            FtsTermTable terms, int contextWords, bool keepText = true)
        {
            var ids = new List<long>(hits.Count);
            foreach (var (h, _) in hits) ids.Add(h.LineId);
            Dictionary<long, string> texts;
            using (var source = new OtzariaSeforimSource(window.DatabasePath ?? throw new InvalidOperationException("no database")))
                texts = source.LaidOutTexts(ids);
            var lines = new List<HitLines>(hits.Count);
            var located = new List<FtsHit>(hits.Count);
            foreach (var (h, index) in hits)
            {
                if (!texts.TryGetValue(h.LineId, out string? text)) continue;
                lines.Add(new HitLines(index, new[] { (h.LineId, text) }));
                located.Add(h);
            }
            Snippet?[] snippets;
            List<string> allTerms;
            lock (window.Gate)
            {
                snippets = window.Session.LocateLines(lines);
                window.Terms.AddRange(window.Session.TakeNewTerms());
                allTerms = window.Terms;
                Interlocked.Add(ref WindowsLocated, lines.Count);
            }
            var result = new List<FtsSnippetText>(located.Count);
            for (int i = 0; i < located.Count; i++)
            {
                var hit = located[i];
                var s = snippets[i];
                if (s == null) continue;
                hit.SnippetStart = s.Start;
                hit.SnippetEnd = s.End;
                hit.Score = s.Score;
                hit.WordDistance = s.WordDistance;
                var marks = new int[s.Marks.Length];
                for (int m = 0; m + 2 < marks.Length; m += 3)
                {
                    marks[m] = s.Marks[m];
                    marks[m + 1] = s.Marks[m + 1];
                    int term = s.Marks[m + 2];
                    marks[m + 2] = terms.IdOf(term >= 0 && term < allTerms.Count ? allTerms[term] : "");
                }
                hit.SnippetMarks = marks;
                hit.SnippetFlags = (s.LeadingEllipsis ? FtsHit.SnippetFlagLeadingEllipsis : 0)
                                 | (s.TrailingEllipsis ? FtsHit.SnippetFlagTrailingEllipsis : 0)
                                 | (s.IsShort(contextWords) ? FtsHit.SnippetFlagShort : 0);
                if (keepText) result.Add(new FtsSnippetText { LineId = hit.LineId, Text = DisplayText(texts[hit.LineId]) });
            }
            return result;
        }

        /// <summary>A text as the index holds it, shown: the part breaks (U+001F between the line and its
        /// footnotes) as spaces - the same length, so the window's offsets hold.</summary>
        internal static string DisplayText(string laidOut) => laidOut.Replace(LineParts.Break, ' ');

        /// <summary>The lines' texts as the index holds them (shown), read for exactly these lines.</summary>
        internal Dictionary<long, string> DisplayTexts(IReadOnlyList<long> lineIds)
        {
            Dictionary<long, string> texts;
            using (var source = new OtzariaSeforimSource(_db)) texts = source.LaidOutTexts(lineIds);
            var shown = new Dictionary<long, string>(texts.Count);
            foreach (var kv in texts) shown[kv.Key] = DisplayText(kv.Value);
            return shown;
        }

        private static string Key(string query, int maxWordDistance, bool requireOrdered, int contextWords) =>
            maxWordDistance.ToString(CultureInfo.InvariantCulture) + "|" + (requireOrdered ? "1" : "0") + "|"
            + contextWords.ToString(CultureInfo.InvariantCulture) + "|" + query;

        private void Register(WindowSession window)
        {
            window.DatabasePath = _db;
            WindowSession? evicted = null;
            lock (_lock)
            {
                _windowSessions.Insert(0, window);
                if (_windowSessions.Count > MaxWindowSessions)
                {
                    evicted = _windowSessions[_windowSessions.Count - 1];
                    _windowSessions.RemoveAt(_windowSessions.Count - 1);
                }
            }
            evicted?.Dispose();
        }

        /// <summary>The latest session of this search on the current snapshot, else a new one (streamed: its hits
        /// come in as a window lookup needs them).</summary>
        private WindowSession SessionFor(SeforimIndex reader, string query, int maxWordDistance, bool requireOrdered, int contextWords)
        {
            string key = Key(query, maxWordDistance, requireOrdered, contextWords);
            lock (_lock)
            {
                foreach (var s in _windowSessions)
                    if (s.Key == key && s.Generation == _readerGeneration && !s.Cancelled)
                    {
                        _windowSessions.Remove(s);
                        _windowSessions.Insert(0, s);
                        return s;
                    }
            }
            int generation;
            lock (_lock) generation = _readerGeneration;
            var made = new WindowSession(key, reader.SearchStreaming(Options(query, maxWordDistance, requireOrdered, contextWords)), generation);
            Register(made);
            return made;
        }

        /// <summary>One search session kept for locating its hits' windows. Not thread-safe: every call holds
        /// <see cref="Gate"/>.</summary>
        private sealed class WindowSession : IDisposable
        {
            public WindowSession(string key, SearchSession session, int generation)
            {
                Key = key; Session = session; Generation = generation;
            }

            public readonly string Key;
            public readonly SearchSession Session;
            public readonly int Generation;
            public readonly object Gate = new object();
            /// <summary>The session's term table so far (its marks' term ids index it).</summary>
            public readonly List<string> Terms = new List<string>();
            public string? DatabasePath;
            /// <summary>The search that made it was stopped: its hits may be partial.</summary>
            public bool Cancelled;

            /// <summary>The index in the session's hits of the hit at engine position <paramref name="position"/>
            /// (the hits are in position order: a binary search, pulling hits in until one is at or past it);
            /// -1 when the session does not hold it.</summary>
            public long HitIndexOf(long position, long lineId)
            {
                lock (Gate)
                {
                    try
                    {
                        while (true)
                        {
                            long count = Session.HitCount;
                            if (count > 0 && Session.GetHits(count - 1, 1)[0].Position >= position) break;
                            if (Session.Pull(count + 4096)) break;
                        }
                    }
                    catch (OperationCanceledException)
                    {
                        Cancelled = true;   // what came in is searched; a line past it is located on the text
                    }
                    long lo = 0, hi = Session.HitCount - 1;
                    while (lo <= hi)
                    {
                        long mid = lo + (hi - lo) / 2;
                        var hit = Session.GetHits(mid, 1)[0];
                        if (hit.Position == position) return hit.LineId == lineId ? mid : -1;
                        if (hit.Position < position) lo = mid + 1; else hi = mid - 1;
                    }
                    return -1;
                }
            }

            public void Dispose()
            {
                lock (Gate) Session.Dispose();
            }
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
            DropReader();
        }
    }
}
