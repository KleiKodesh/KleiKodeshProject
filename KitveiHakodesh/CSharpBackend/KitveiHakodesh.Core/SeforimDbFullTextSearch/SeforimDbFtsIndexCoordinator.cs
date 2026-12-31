using KitveiHakodesh.Core.Common;
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using KitveiHakodesh.Core.SeforimDb;

namespace KitveiHakodesh.Core.SeforimDbFullTextSearch;

/// <summary>
/// Owns the LIFECYCLE of the full-text index: when to build, the background build loop, build
/// generations, reset, progress state, readiness/retry while the database is being written, and
/// the live search sessions. Moved out of the service's FullTextSearchService so the host keeps
/// only DI lifetime, logging and the RPC wire shapes.
///
/// The index builds in the background from the seforim DB and becomes searchable segment by
/// segment as it is written (partial results before the build finishes). A completed build
/// writes fts.ver so later runs skip rebuilding; every build session writes fts.src at start so
/// even an INTERRUPTED build records which DB it came from (resume is refused when that no
/// longer matches).
///
/// WHAT STAYS WITH THE HOST: where the database and the index are (supplied — the service
/// reads FTS_INDEX_PATH, Core reads no environment variables), and logging (a sink, mapped by
/// the host).
/// </summary>
public sealed partial class SeforimDbFtsIndexCoordinator
{
    /// <summary>Prefix for the fts.ver stamp. Bump when the FtsLib on-disk segment
    /// format or the indexing pipeline changes, so existing indexes rebuild even when
    /// the source DB is unchanged.</summary>
    // fts2 (2026-07-22): tokenizer change — inline tags (<b>, <small>, …) are now
    // word-transparent and HTML entities are word separators, so indexed terms
    // differ from fts1 indexes; the stamp mismatch forces a clean rebuild.
    // Core's constant, not a second copy of the string: the two legs must agree about what
    // "fts2" means or each would consider the other's index stale.
    private const string FtsVersion = SeforimDbFtsIndexer.IndexFormatVersion;

    private readonly string? _dbPath;
    private readonly string _indexPath;
    private readonly Action<FtsIndexLogLevel, string, Exception?> _log;
    /// <summary>The related-form query rewrite ('+' inflections, '=' synonyms). Null = queries pass through.</summary>
    private readonly SeforimDbFtsRelatedFormExpander? _expander;
    /// <summary>The hidden shelf's books (SeforimDbQueries.GetHiddenBookIds): their hits, and
    /// their notes' hits, are dropped from every search. Null = nothing hidden.</summary>
    private readonly Func<IReadOnlySet<int>>? _hiddenBookIds;

    /// <summary>The extra libraries the index covers beside the main one
    /// (<see cref="SeforimDbFtsLibrarySet.Current"/>), read at start and again by
    /// <see cref="RebuildIfDbChanged"/>. Empty = the main library alone, as before extra libraries.</summary>
    private IReadOnlyList<KitveiHakodesh.Core.Settings.SeforimDbAdditionalLibrary> _libraries;
    /// <summary>Where the extra libraries are read from (the configured ones; a check passes its own).</summary>
    private readonly Func<IReadOnlyList<KitveiHakodesh.Core.Settings.SeforimDbAdditionalLibrary>> _currentLibraries;

    /// <summary>Never fails a search: a provider that throws hides nothing for this search.</summary>
    private IReadOnlySet<int>? HiddenBookIds()
    {
        try { return _hiddenBookIds?.Invoke(); }
        catch (Exception) { return null; }
    }

    /// <param name="databasePath">The seforim DB to index and search; null when none was found.</param>
    /// <param name="indexPath">Where the index lives.</param>
    /// <param name="indexIsExternal">True when the host was handed an index to use as-is
    /// (the service's FTS_INDEX_PATH) — never built into, never wiped.</param>
    /// <param name="log">The host's log sink.</param>
    /// <param name="relatedFormExpander">Rewrites a query with related forms when a search asks
    /// for '+' or '='-marked words; null leaves queries unexpanded.</param>
    /// <param name="useOtzariaIndex">When the library is Otzaria's, search Otzaria's own index
    /// (<see cref="OtzariaSharedIndex"/>) instead of building one beside the app. False: always this app's own.</param>
    /// <param name="indexMove">The background job carrying the index over to <paramref name="indexPath"/>
    /// (the user chose another folder); nothing opens or wipes the index until it completes, and
    /// the status says so meanwhile. Null = no move.</param>
    public SeforimDbFtsIndexCoordinator(
        string? databasePath, string indexPath, bool indexIsExternal,
        Action<FtsIndexLogLevel, string, Exception?> log,
        SeforimDbFtsRelatedFormExpander? relatedFormExpander = null,
        Func<IReadOnlySet<int>>? hiddenBookIds = null,
        Task? indexMove = null,
        bool useOtzariaIndex = true)
        : this(databasePath, indexPath, indexIsExternal, log, relatedFormExpander, hiddenBookIds, indexMove, useOtzariaIndex, null)
    {
    }

    /// <param name="libraries">The extra libraries' source (null: the configured ones, <see cref="SeforimDbFtsLibrarySet.Current"/>).</param>
    internal SeforimDbFtsIndexCoordinator(
        string? databasePath, string indexPath, bool indexIsExternal,
        Action<FtsIndexLogLevel, string, Exception?> log,
        SeforimDbFtsRelatedFormExpander? relatedFormExpander,
        Func<IReadOnlySet<int>>? hiddenBookIds,
        Task? indexMove,
        bool useOtzariaIndex,
        Func<IReadOnlyList<KitveiHakodesh.Core.Settings.SeforimDbAdditionalLibrary>>? libraries)
    {
        _currentLibraries = libraries ?? SeforimDbFtsLibrarySet.Current;
        _expander = relatedFormExpander;
        _hiddenBookIds = hiddenBookIds;
        _dbPath = databasePath;
        _indexPath = indexPath;
        _external = indexIsExternal;
        _log = log;
        _libraries = _currentLibraries();
        _otzaria = useOtzariaIndex && !indexIsExternal ? OtzariaFor(databasePath) : null;
        if (indexMove is null || indexMove.IsCompleted)
        {
            _bookOrder = ReadSavedBookOrder();
        }
        else
        {
            // The folder holds nothing yet: the order is read once the index has arrived.
            _bookOrder = SeforimDbFtsBookOrder.Catalog;
            _indexMove = indexMove;
            _movingIndex = true;
            _isIndexing = true;         // "busy": keeps the progress stream open and the idle trimmer away
            _ = indexMove.ContinueWith(_ => FinishIndexMove(), TaskScheduler.Default);
        }
    }

    /// <summary>The index is being carried to a new folder (see the constructor's indexMove).</summary>
    private Task? _indexMove;
    private volatile bool _movingIndex;

    private void FinishIndexMove()
    {
        lock (_lock)
        {
            _bookOrder = ReadSavedBookOrder();
            _indexer = null;            // built with the placeholder order
            _movingIndex = false;
            _isIndexing = false;        // EnsureIndexing sets it again when a build starts
        }
        EnsureIndexing();               // builds, or reports ready, now that the index is in place
        NotifyProgress();
    }

    /// <summary>The build mechanics — the at-start and at-completion stamps, resume state,
    /// write-lock retry, background priority and the force merge — shared with the hosted app
    /// so both legs stamp and resume an index identically. Only built once there is a database
    /// to index; RunBuild is never reached without one.</summary>
    private SeforimDbFtsIndexer Indexer
    {
        get { lock (_lock) return _indexer ??= new SeforimDbFtsIndexer(_indexPath, _dbPath!, _bookOrder, _libraries); }
    }
    private SeforimDbFtsIndexer? _indexer;

    /// <summary>The index folder is not reachable (see EnsureIndexing). Terminal for the stream,
    /// like a failed build, but with its own flag so the UI names the real cause.</summary>
    private bool _indexFolderUnreachable;

    // ── The index's book order (SeforimDbFtsBookOrder) ─────────────────────────────
    // Results stream in index order, so the order the index is built in is the search page's
    // free order. The order is kept IN the index: its stamp (fts.src / fts.ver) carries
    // "|order=NAME", written when a build starts, so it moves, resets and uninstalls with the
    // index and there is no second record to keep in step. A new order rebuilds the index (the
    // stamp no longer matches), and the rebuild writes the new stamp.

    private string _bookOrder;

    private string ReadSavedBookOrder()
    {
        if (_external) return SeforimDbFtsBookOrder.Catalog;   // an external index is used as built
        // The old "<index folder>.order" file is dropped, never left lying around.
        try { File.Delete(_indexPath.TrimEnd('\\', '/') + ".order"); }
        catch (Exception ex) { _log(FtsIndexLogLevel.Debug, "FTS: old book-order file not removed", ex); }
        return SeforimDbFtsIndexer.ReadBuiltOrder(_indexPath);
    }

    /// <summary>The order the index is (being) built in - the order results stream in.</summary>
    public string BookOrder { get { if (_otzaria != null && !OtzariaSharedIndex.ResortsOtzariaIndex) return SeforimDbFtsBookOrder.Catalog; lock (_lock) return _bookOrder; } }

    /// <summary>
    /// Makes <paramref name="order"/> the index's order: saves it and rebuilds the index in it
    /// (in the background, progress on the status stream). The same order again does nothing.
    /// Returns the order now in force; an external index keeps its own.
    /// </summary>
    public string SetBookOrder(string? order)
    {
        if (_external) return BookOrder;
        if (_otzaria != null) return OtzariaSetBookOrder(order);
        string normalized = SeforimDbFtsBookOrder.Normalize(order);
        if (normalized == BookOrder) return normalized;
        lock (_lock)
        {
            _bookOrder = normalized;
            // The indexer and engine carry the order; DoReset replaces the engine after the wipe.
            _indexer = null;
        }
        ResetIndex("book order changed to " + normalized);
        return normalized;
    }

    /// <summary>Snippeting, the word-distance filter and short-snippet flagging — all
    /// Core's, and the same code the hosted app runs, so one query cannot come back ranked or
    /// rendered differently in the two apps.</summary>
    private SeforimDbFtsSearcher Searcher => _searcher ??= new SeforimDbFtsSearcher();
    private SeforimDbFtsSearcher? _searcher;

    // True when FTS_INDEX_PATH was supplied — use that index as-is, never build into it.
    private readonly bool _external;

    private readonly object _lock = new();
    /// <summary>Core owns the engine; this host only holds the handle. Replaced on a wipe
    /// via Invalidate, which is why it is not readonly.</summary>
    private SeforimDbFtsEngine? _engine;
    private Task? _buildTask;
    /// <summary>Cancels the background build. INVARIANT: only ResetIndex and Shutdown may
    /// cancel this, and ResetIndex must bump <see cref="_buildGeneration"/> first. A
    /// canceller that skips the bump lets the dying build's finally clear _isIndexing
    /// without setting _buildFailed, and subscribers are then stuck on a state that is
    /// neither ready, indexing, nor terminal — the hole _buildFailed was added to close.</summary>
    private CancellationTokenSource? _buildCts;

    private volatile bool _isReady;
    private volatile bool _isIndexing;
    private volatile bool _buildStarted;   // latch: build at most once per process (no colliding retries)
    private double _pct;   // progress % — plain double (atomic enough for status reads)
    private volatile int _processed;
    private volatile int _total;

    /// <summary>Set for the duration of the final force merge. That phase reports no lines,
    /// so _pct cannot move during it; without this flag the UI could only show a bar frozen
    /// at its last value for minutes and users read that as a hung build.</summary>
    private volatile bool _isMerging;
    private volatile int _mergePassesDone;
    private volatile int _mergePassesExpected;

    /// <summary>
    /// Identifies the build generation that currently owns the status fields. Bumped by
    /// every reset, so a build cancelled by that reset can be recognised as STALE.
    ///
    /// This is what makes a zombie build harmless. DoReset once waited only 30s for the old
    /// build to unwind and then deleted the directory anyway (it now waits until the build
    /// has ended, see DoReset). The zombie was still running, and its progress callbacks re-marked _isReady while its
    /// finally cleared _isIndexing — over the NEW build's state. The reset then looked
    /// finished while the index was a half-deleted directory, so EnsureIndexing early-
    /// returned on _isReady and searched a corpus that was not there. Background-priority
    /// builds made the 30s timeout easier to hit, but the hole predates them.
    ///
    /// Every write from build-owned code goes through IsCurrentBuild(myGeneration) first.
    /// </summary>
    private volatile int _buildGeneration;

    /// <summary>True when <paramref name="generation"/> still owns the status fields —
    /// i.e. no reset has superseded that build.</summary>
    private bool IsCurrentBuild(int generation) => _buildGeneration == generation;

    /// <summary>
    /// Set when a build ended without producing a searchable index and without being
    /// cancelled — it threw, or it processed nothing. This is a TERMINAL state and it has
    /// to be one: ready+idle was the only terminal condition the progress stream knew, so a
    /// failed build left every subscriber blocked forever on a state that is neither ready
    /// nor indexing. The stream stayed open (one leaked connection per page load), the UI
    /// sat at 0% with no error, and because the once-per-process latch was still armed
    /// nothing ever retried. Cleared when a build starts or a reset is requested.
    /// </summary>
    private volatile bool _buildFailed;

    /// <summary>
    /// Set once <see cref="Shutdown"/> begins, so nothing starts a NEW build afterwards.
    /// Without it a reset draining concurrently with shutdown could null out _buildTask,
    /// let Shutdown see "no build to wait for" and return, and then start a fresh build
    /// from its own finally — leaving the process to exit mid-merge, which is exactly the
    /// abrupt kill Shutdown exists to avoid.
    /// </summary>
    private volatile bool _shuttingDown;

    /// <summary>One-shot retry of EnsureIndexing while the database file is not ready to index
    /// (another app is writing it). Searches and status polls also retry; this covers a quiet
    /// app with nobody asking.</summary>
    private Timer? _notReadyRetry;
    private string? _lastNotReadyReason;
    private static readonly TimeSpan NotReadyRetryDelay = TimeSpan.FromMinutes(1);

    /// <summary>One-shot retry of EnsureIndexing while another program (another copy of the app
    /// sharing the index folder) holds the folder's update lock: the build or stale-index reset
    /// waits for it, searches go on over the index as it is. Searches and status polls also retry.</summary>
    private Timer? _busyRetry;

    /// <summary>One-shot retry of EnsureIndexing after Prepare could not read the database (see
    /// EnsureIndexing): the index is verified then.</summary>
    private Timer? _unreadableRetry;
    private static readonly TimeSpan BusyRetryDelay = TimeSpan.FromSeconds(30);

    /// <summary>Tries in a row (a build, or Prepare's read of the index before one) that ended on an
    /// engine failure that may pass (a file held open by an antivirus, a momentary I/O error) without
    /// <see cref="_committedLines"/> getting past <see cref="_passingFailedAt"/>, its value at the first
    /// of them. The engine reports a full disk as that kind too, so the
    /// third (<see cref="MaxPassingFailures"/>) failure gives up as for any other error: two retries.</summary>
    private int _passingFailures;
    private long _passingFailedAt = -1;
    /// <summary>Lines in the index's last commit, as this session's builds reported it: what a resumed
    /// build keeps. (Not <see cref="_processed"/>, which counts lines a failed commit loses.)</summary>
    private long _committedLines;
    private const int MaxPassingFailures = 3;

    /// <summary>How long DoReset waits between tries while another program updates the folder.</summary>
    private static readonly TimeSpan ResetBusyRetryDelay = TimeSpan.FromSeconds(2);

    /// <summary>A build is still needed although the index is searchable (ready): this app's build
    /// found the folder busy, or another program left the index unfinished. EnsureIndexing then
    /// checks the index again instead of returning at "ready".</summary>
    private bool _buildPending;

    /// <summary>This app's stamp and another program's, when that program's commit of a different
    /// library or index settings asked for a check of the index (see OnCommittedElsewhere); cleared
    /// by the check (EnsureIndexing).</summary>
    private (string Ours, string Theirs)? _foreignCheck;

    /// <summary>The pair of <see cref="_foreignCheck"/> for which this app last rebuilt the index.
    /// The same pair again means the two programs rebuild the folder over each other.</summary>
    private (string Ours, string Theirs)? _foreignRebuildPair;

    /// <summary>Under _lock: drops an engine opened with another book order or set of extra
    /// libraries than the coordinator's now (the next use opens one with these).</summary>
    private void DropEngineIfSettingsChanged()
    {
        if (_engine != null && (_engine.BookOrder != _bookOrder
                                || !SeforimDbFtsLibrarySet.SameLibraries(_engine.AdditionalLibraries, _libraries)))
        {
            _engine.Invalidate();
            _engine = null;
        }
    }

    /// <summary>What a build that cannot start (or go on) yet waits for (<see cref="FtsIndexStage"/>).</summary>
    private volatile string _waitingStage = FtsIndexStage.Preparing;
    private volatile bool _sharedWithOtherLibrary;
    private readonly ProgressEta _eta = new();

    private void NoteWaiting(string stage)
    {
        if (_waitingStage == stage) return;
        _waitingStage = stage;
        NotifyProgress();
    }

    private string CurrentStage() =>
        _movingIndex ? FtsIndexStage.Moving
        : _isIndexing
            ? _resetInFlight ? FtsIndexStage.Clearing
            : _isMerging ? FtsIndexStage.Merging
            : _total > 0 && _processed > 0 ? FtsIndexStage.Indexing
            : FtsIndexStage.Preparing
        : _isReady || _buildFailed || !HasDb ? ""
        : _waitingStage;

    /// <summary>Under _lock: another program keeps rebuilding the shared index folder from a
    /// different library or settings; reported as failed (no build until the next start).</summary>
    private void FailSharedWithOtherLibrary()
    {
        _sharedWithOtherLibrary = true;
        _log(FtsIndexLogLevel.Error,
            "FTS: another program keeps rebuilding this index folder from a different library or index settings"
            + " - give each program its own index folder; not rebuilding again this session", null);
        _isReady = false;
        _buildFailed = true;
        _buildPending = false;
        _buildStarted = true;   // latched: no build until the next start
        _isIndexing = false;
        NotifyProgress();
    }

    private void RetryWhenNotBusy(string waitingStage)
    {
        NoteWaiting(waitingStage);
        lock (_lock)
        {
            if (_shuttingDown) return;
            _busyRetry ??= new Timer(_ => { lock (_lock) _busyRetry = null; EnsureIndexing(); },
                                     null, BusyRetryDelay, Timeout.InfiniteTimeSpan);
        }
    }

    /// <summary>True from the moment a reset is accepted until its wipe-and-rebuild has been
    /// handed off. Guards against a second reset stacking on the first — see ResetIndex.</summary>
    private bool _resetInFlight;

    private bool HasDb => !string.IsNullOrWhiteSpace(_dbPath) && File.Exists(_dbPath);


    /// <summary>True while background work is running (index build or live search
    /// sessions) — the idle memory trimmer must not run then.</summary>
    public bool IsBusy => _isIndexing || _otzaria?.IsWorking == true || !_sessions.IsEmpty;

    /// <summary>What the FTS side keeps resident right now (diagnostics).</summary>
    public string DescribeResidentState()
    {
        lock (_lock) return $"engine={(_engine is null ? "none" : "created")} sessions={_sessions.Count}";
    }

    /// <summary>
    /// Idle memory release: drops the open engine handle (the next search reopens it lazily
    /// via <see cref="GetEngine"/>) and the search enrichment's cached catalog (reloaded on
    /// the next search). Returns true if anything was released.
    ///
    /// Skipped while a build runs (the build publishes through the SAME engine instance —
    /// see SeforimDbFtsEngine), or while any streaming or one-shot search is in flight. The
    /// check and the release happen under <c>_lock</c>, and every search registers under
    /// the same lock before it touches the engine (<see cref="BeginSearch"/>), so a release either
    /// sees it and skips, or completes first and the search then opens a fresh engine.
    ///
    /// Note: under the FTS5 engine every search opens and disposes its own SQLite
    /// connections (Pooling=false), so the engine object itself retains little; this mainly
    /// matters for engines that keep segment handles open.
    /// </summary>
    public bool ReleaseIdleResources()
    {
        lock (_lock)
        {
            if (_isIndexing || !_sessions.IsEmpty) return false;
            if (_otzaria?.IsWorking == true) return false;
            bool released = _engine?.IsOpen == true;
            _engine?.Invalidate();
            // Another program's commits are noticed only by an open engine (each reload): while it
            // is released one could land unseen, so the next search checks the index once (Prepare).
            if (released && _isReady && !_external && _otzaria == null && !_buildFailed)
            {
                _buildPending = true;
                _buildStarted = false;
            }
            return released;
        }
    }

    private bool SegmentsExist()
    {
        try { return Directory.Exists(_indexPath) && Directory.GetFiles(_indexPath, FtsLib.Index.FtsSeforimIndex.IndexFileName).Length > 0; }
        catch { return false; }
    }

    internal SeforimDbFtsEngine GetEngine()
    {
        lock (_lock)
        {
            if (_engine == null)
            {
                // An index handed to the host (FTS_INDEX_PATH) is not ours: opened read-only.
                // Otzaria's index: its folder, searched read-only through the same code (built by Otzaria's feed).
                // with extra libraries, their own index in Otzaria's format is attached to it (OtzariaExtrasIndex)
                var engine = new SeforimDbFtsEngine(_otzaria?.Folder ?? _indexPath, _dbPath!, _bookOrder, _libraries, readOnly: _external,
                                                    otzariaFormat: _otzaria != null,
                                                    otzariaExtrasFolder: _otzaria != null && _libraries.Count > 0 ? _otzaria.ExtrasFolder : null);
                engine.CommittedElsewhere += record => OnCommittedElsewhere(engine, record);
                _engine = engine;
            }
            return _engine;
        }
    }

    /// <summary>
    /// A search saw a commit another program (another copy of the app sharing the folder) made to
    /// the index. Unless it is a finished build of this app's library (trusted), the index is
    /// checked again: EnsureIndexing (Prepare: the stamps and the commit's own record) resumes a
    /// build of this library once the folder is free, and resets anything else - an index of
    /// another library or index settings, one emptied, one left unfinished - searches going on
    /// meanwhile over what is searchable. Off the searching thread. Two programs pointing one
    /// index folder at different libraries would rebuild it over each other forever: when the same
    /// pair of libraries comes back after this app rebuilt it once, the index is reported failed.
    /// </summary>
    private void OnCommittedElsewhere(SeforimDbFtsEngine engine, FtsLib.Index.CommitRecord record)
    {
        if (_external || _otzaria != null || _shuttingDown) return;   // Otzaria's index: its own step follows its commits
        _ = Task.Run(() =>
        {
            try
            {
                // this app's own build or reset holds the folder: its own commits are what it shows
                lock (_lock) { if (!ReferenceEquals(engine, _engine) || _buildTask is { IsCompleted: false } || _resetInFlight) return; }

                // An extra library added or removed meanwhile changes this app's stamp (as in RebuildIfDbChanged).
                var libraries = _currentLibraries();
                lock (_lock)
                {
                    if (!SeforimDbFtsLibrarySet.SameLibraries(libraries, _libraries))
                    {
                        _libraries = libraries;
                        _indexer = null;
                    }
                }
                string? current = null;
                try { current = Indexer.CurrentStamp(); }
                catch (KitveiHakodesh.Core.SeforimDb.SeforimDbUnreadableException) { }   // cannot tell now: checked below

                if (current != null && record.IsBuild && record.Complete
                    && string.Equals(record.Source, current, StringComparison.OrdinalIgnoreCase))
                {
                    lock (_lock) DropEngineIfSettingsChanged();   // a library set that changed: the engine reads the new one
                    return;   // a finished build of this library: trusted
                }

                string? change = current != null && record.Source != null
                    ? KitveiHakodesh.Core.SeforimDb.SeforimDbContentFingerprint.DescribeChange(record.Source, current)
                    : null;
                bool searchable = engine.HasSearchableLines();
                lock (_lock)
                {
                    // again, together with the changes: a build, reset or another check may have
                    // started meanwhile
                    if (!ReferenceEquals(engine, _engine) || _buildTask is { IsCompleted: false } || _resetInFlight || _buildFailed) return;
                    if (change != null)
                    {
                        if (_foreignCheck != (current!, record.Source!))
                            _log(FtsIndexLogLevel.Warning, "FTS: another program committed an index of a different library or index settings: " + change, null);
                        _foreignCheck = (current!, record.Source!);
                    }
                    _buildPending = true;
                    _buildStarted = false;
                    // emptied, or another library's lines (its ids are not this database's): not served
                    if (!searchable || change != null) _isReady = false;
                }
                NotifyProgress();
                EnsureIndexing();
            }
            catch (Exception ex) { _log(FtsIndexLogLevel.Error, "FTS: checking another program's commit failed", ex); }
        });
    }

    /// <summary>
    /// Reads what the first searches need into memory now, off the request path
    /// (<see cref="SeforimDbFtsEngine.Warm"/>): this app's index, each book's index positions (the in-book and
    /// commentary searches) - worked out (seconds) and stored once for an index built before the build
    /// stored them; Otzaria's, the books' scope keys (a filtered search).
    /// Low priority; a failure only means the first such search does the work instead.
    /// </summary>
    private void WarmInBackground()
    {
        var thread = new Thread(() =>
        {
            try
            {
                using var search = BeginSearch();   // it reads the index: a release waits for it
                if (search != null) GetEngine().Warm();
            }
            catch (Exception ex) { _log(FtsIndexLogLevel.Debug, "FTS: index not warmed", ex); }
        })
        { IsBackground = true, Priority = ThreadPriority.BelowNormal, Name = "FTS warm-up" };
        thread.Start();
    }

    /// <summary>
    /// Idempotent. Marks the index ready if a completed build already exists, otherwise
    /// kicks off a background build. Called at startup and lazily from search/status.
    /// </summary>
    public void EnsureIndexing()
    {
        if (_otzaria != null) { if (HasDb && !_shuttingDown) _otzaria.Start(); return; }
        if (!HasDb || (_isReady && !_buildPending) || _shuttingDown) return;
        lock (_lock)
        {
            if ((_isReady && !_buildPending) || _shuttingDown) return;

            // The index is still being carried over: touch nothing; FinishIndexMove calls back.
            if (_movingIndex) return;

            // An explicitly-provided index is used as-is — never built into. Re-check
            // cheaply each call so it flips ready once the external index has segments.
            if (_external)
            {
                if (SegmentsExist()) _isReady = true;
                return;
            }

            // The user's chosen index folder is gone (a removed drive, a disconnected share).
            // Nothing is built elsewhere in its place: the status says so (the settings page and
            // the search page tell the user) and a later call re-checks, so reconnecting the
            // drive brings the index back without a restart.
            if (!Settings.SeforimDbFtsIndexFolder.IsReachable(_indexPath))
            {
                if (!_indexFolderUnreachable)
                    _log(FtsIndexLogLevel.Warning, $"FTS: the index folder is not reachable - {_indexPath}", null);
                _indexFolderUnreachable = true;
                _buildFailed = true;
                return;
            }
            if (_indexFolderUnreachable)
            {
                _indexFolderUnreachable = false;
                _buildFailed = false;   // the drive is back: the failure was only the folder
            }

            // Build at most once per process — a failed build must not auto-restart and
            // collide with its own still-in-flight async segment writes. It resumes from
            // the progress file on the next service start.
            if (_buildStarted) return;

            // Another program holds the folder, or the database could not be read: the retry timer
            // comes back (no Prepare and no log line on every search meanwhile).
            if (_busyRetry != null || _unreadableRetry != null) return;

            // Another app may be writing the database right now (an Otzaria update, a Zayit
            // reinstall). Comparing stamps against a half-written file would wipe the index
            // and rebuild from half a library. Wait, without latching, and try again.
            if (!SeforimDbReadiness.IsReadyToIndex(_dbPath!, out string notReady))
            {
                if (notReady != _lastNotReadyReason)
                    _log(FtsIndexLogLevel.Information, $"FTS: waiting for the seforim DB — {notReady}", null);
                _lastNotReadyReason = notReady;
                // Meanwhile serve a COMPLETED index if there is one, as the catalog index does.
                // Its provenance is checked once the file is ready: the DB-change watcher keeps
                // re-checking an update in progress, and RebuildIfDbChanged wipes it if stale.
                // (not while another program's commit of a different library is still to be checked)
                if (_foreignCheck == null && Indexer.HasCompletedIndex()) _isReady = true;
                NoteWaiting(FtsIndexStage.WaitingForLibrary);
                if (!_isReady || _buildPending)
                    _notReadyRetry ??= new Timer(_ => { _notReadyRetry = null; EnsureIndexing(); },
                                                 null, NotReadyRetryDelay, Timeout.InfiniteTimeSpan);
                return;
            }
            _lastNotReadyReason = null;

            // Provenance: validate whatever is on disk against the CURRENT database and clear
            // anything that cannot be trusted. Core's, and the same check the hosted app runs —
            // resuming a watermark that belongs to a different database permanently skips every
            // line below it (the 2026-07-28 incident, where a DB swap under an incomplete build
            // left the whole chumash-parshanut corpus unsearchable).
            // Migration: the FTS5 trial kept its index in a separate "FtsIndexFts5"
            // folder; the index lives in "FtsIndex" again (an old FtsLib index there is wiped by
            // Prepare). Best effort — a folder still held open is retried next start.
            try
            {
                string trialFolder = Path.Combine(Common.AppFileLocator.DataRoot, "FtsIndexFts5");
                if (Directory.Exists(trialFolder)) Directory.Delete(trialFolder, recursive: true);
            }
            catch (Exception ex) { _log(FtsIndexLogLevel.Debug, "FTS trial folder not removed yet", ex); }

            // Another program sharing the folder rebuilt it from a different library or index
            // settings, after this app rebuilt it over the same program's index once already: they
            // would rebuild it over each other forever. Reported instead (until the next start).
            if (_foreignCheck is { } foreign && _foreignRebuildPair == foreign)
            {
                _foreignCheck = null;
                FailSharedWithOtherLibrary();
                return;
            }

            // The engine carries the book order and extra libraries it reads: one opened before
            // they changed (another program's commit noticed a new library set, a change during a
            // reset that waited) must not build or search under the new stamp.
            DropEngineIfSettingsChanged();

            SeforimDbFtsIndexPlan plan;
            try
            {
                plan = Indexer.Prepare();
            }
            catch (SeforimDbFtsIndexLockedException ex)
            {
                // Another program updates the folder (a stale index cannot be reset now, or it is
                // being replaced): nothing changed; searches go on over what is there; try again.
                _log(FtsIndexLogLevel.Information, "FTS: the index is being updated by another program - will retry", ex);
                _engine?.Invalidate();
                _buildPending = true;
                RetryWhenNotBusy(FtsIndexStage.WaitingForOtherProgram);
                return;
            }
            catch (Exception ex)
            {
                // A wipe that failed half-way (a file held open elsewhere a moment): not served,
                // tried again shortly.
                _log(FtsIndexLogLevel.Error, "FTS stale-index wipe failed - will retry", ex);
                _engine?.Invalidate();
                _isReady = false;
                _buildPending = true;
                RetryWhenNotBusy(FtsIndexStage.Retrying);
                return;
            }

            if (plan.PassingReadFailure is { } readFailure)
            {
                // The index was not checked and nothing changed: searches go on over what is served.
                // Tried again as a build that failed this way is, and given up at the same limit.
                if (MayRetryAfterPassingFailure(_buildGeneration))
                {
                    _log(FtsIndexLogLevel.Warning,
                        $"FTS: the index could not be read right now ({PassingFailureCount}) - left as it is, trying again shortly", readFailure);
                    _buildPending = true;
                    RetryWhenNotBusy(FtsIndexStage.Retrying);
                    return;
                }
                _log(FtsIndexLogLevel.Error,
                    $"FTS: the index still cannot be read ({PassingFailureCount}) - left as it is, not trying again this session", readFailure);
                _buildPending = false;
                _buildStarted = true;   // latched, as after a failed build
                if (!_isReady) _buildFailed = true;
                NotifyProgress();
                return;
            }

            if (plan.DbUnreadable)
            {
                // Cannot compare with the database now: a completed index is served unverified
                // (one already served stays served); nothing is built from a database that cannot be
                // read; checked again shortly (a quiet app too).
                _log(FtsIndexLogLevel.Warning,
                    "FTS: seforim DB could not be read right now — keeping the existing index unverified", null);
                if (plan.IsReady && !_isReady) { _isReady = true; WarmInBackground(); }
                _buildPending = true;
                NoteWaiting(FtsIndexStage.WaitingForLibrary);
                _unreadableRetry ??= new Timer(_ => { lock (_lock) _unreadableRetry = null; EnsureIndexing(); },
                                               null, NotReadyRetryDelay, Timeout.InfiniteTimeSpan);
                return;
            }

            if (plan.KeptUnverifiableCompletedIndex)
                _log(FtsIndexLogLevel.Information,
                    "FTS provenance stamp is an older format — keeping the completed index", null);

            if (plan.WipedStaleState)
            {
                _engine?.Invalidate(); // never let an already-open engine answer over the wiped directory
                NoteIndexEmptied();
            }
            _foreignCheck = null;
            if (plan.WipedSource != null && plan.CurrentStamp != null)
            {
                // The index emptied was built from another library or settings: the same pair once
                // more means two programs rebuild this folder over each other.
                if (_foreignRebuildPair == (plan.CurrentStamp, plan.WipedSource))
                {
                    FailSharedWithOtherLibrary();
                    return;
                }
                _foreignRebuildPair = (plan.CurrentStamp, plan.WipedSource);
            }

            // A completed service-owned build against the CURRENT DB → ready, no rebuild.
            if (plan.IsReady)
            {
                _isReady = true;
                _buildStarted = true;
                _buildPending = false;
                ForgetPassingFailures();
                WarmInBackground();
                return;
            }

            NoteBuildReason(_pendingBuildReason ?? plan.BuildReason ?? "build needed");
            _pendingBuildReason = null;

            _buildStarted = true;
            _buildPending = false;
            // Not ready until the build has looked: the index may have just been emptied (here, or
            // by another program). RunBuild sets it again at once when the index has lines.
            _isReady = false;
            _isIndexing = true;
            _buildFailed = false;   // a fresh attempt clears the terminal failure state
            _sharedWithOtherLibrary = false;
            _buildCts = new CancellationTokenSource();
            var token = _buildCts.Token;
            // Captured under _lock so the build carries the generation it was born into;
            // a later reset bumps the counter and every write this build attempts is
            // then recognised as stale. See _buildGeneration.
            int generation = _buildGeneration;
            _buildTask = Task.Run(() => RunBuild(token, generation));
        }
    }

    private void RunBuild(CancellationToken ct, int generation)
    {
        try
        {
            // the engine and the indexer (its stamp) for the same book order and library set
            SeforimDbFtsEngine engine;
            SeforimDbFtsIndexer indexer;
            lock (_lock)
            {
                DropEngineIfSettingsChanged();
                engine = GetEngine();
                indexer = Indexer;
            }

            // Everything mechanical about a build — the at-start and at-completion stamps, the
            // resume state, the write-lock retry, background priority, the force merge and
            // clearing the watermark — is Core's, and is the SAME code the hosted app runs.
            // What stays here is this host's own bookkeeping: the generation guard that stops a
            // superseded build writing over the one that replaced it, and the progress fields
            // the RPC stream reads.
            // Lines already in the index (a resume) are searchable. An index just emptied for a
            // rebuild has its files but no line: not yet.
            // (Another program having emptied the index makes a "ready" one not ready any more.)
            if (IsCurrentBuild(generation)) _isReady = engine.HasSearchableLines();

            _log(FtsIndexLogLevel.Information, $"FTS build starting — index={_indexPath}", null);

            // Progress lands in the log too, not only the RPC stream: a headless build (no UI
            // attached) otherwise gives no ETA. Every 5 %, so a full build logs ~20 lines.
            int lastLoggedStep = -1;
            var buildClock = System.Diagnostics.Stopwatch.StartNew();

            bool ok = indexer.Build(
                engine,
                // Core's own count, so the status stream reports a real total even on a corpus
                // too small to produce a single line tick.
                onTotalKnown: counted =>
                {
                    if (IsCurrentBuild(generation)) _total = (int)Math.Min(counted, int.MaxValue);
                },
                onProgress: (indexed, totalLines) =>
                {
                    // A reset supersedes this build while it may still be unwinding; its
                    // progress must not be written over the new build's state.
                    if (!IsCurrentBuild(generation)) return;
                    if (totalLines <= 0) return;
                    _pct = Math.Min(99.9, indexed * 100.0 / totalLines);
                    _processed = (int)Math.Min(indexed, int.MaxValue);
                    _eta.Report(indexed, totalLines);
                    if (!_isReady && engine.HasSearchableLines()) _isReady = true; // first lines → searchable
                    NotifyProgress();
                    int step = (int)(_pct / 5);
                    if (step > lastLoggedStep)
                    {
                        lastLoggedStep = step;
                        _log(FtsIndexLogLevel.Information,
                            $"FTS build {_pct:F0}% — {indexed:N0}/{totalLines:N0} lines, {buildClock.Elapsed:hh\\:mm\\:ss} elapsed", null);
                    }
                },
                onLinesCommitted: lines =>
                {
                    lock (_lock)
                    {
                        if (!IsCurrentBuild(generation)) return; // see onProgress
                        if (lines == 0) NoteIndexEmptied();
                        else _committedLines = lines;
                    }
                    if (!_isReady && engine.HasSearchableLines()) _isReady = true;
                    NotifyProgress();
                },
                onMergeProgress: (done, expected) =>
                {
                    if (!IsCurrentBuild(generation)) return; // see onProgress
                    _isMerging = true;
                    _mergePassesDone = done;
                    _mergePassesExpected = expected;
                    NotifyProgress();
                    _log(FtsIndexLogLevel.Information,
                        $"FTS merge pass {done}/{expected} — {buildClock.Elapsed:hh\\:mm\\:ss} elapsed", null);
                },
                // Core asks this before stamping completion. A superseded build answers false
                // and nothing is recorded — its segments are already gone.
                isStillCurrent: () =>
                {
                    if (IsCurrentBuild(generation)) return true;
                    _log(FtsIndexLogLevel.Information,
                        "FTS build finished after a reset superseded it — discarding its result", null);
                    return false;
                },
                cancellationToken: ct);

            if (ok && IsCurrentBuild(generation))
            {
                _pct = 100.0;
                _isMerging = false;   // the merge is part of the build; it is over too
                _isReady = true;
                ForgetPassingFailures();
                _log(FtsIndexLogLevel.Information, $"FTS build complete — {_indexPath}", null);
            }
            else if (!ok && IsCurrentBuild(generation) && !_isReady)
            {
                // Build returned false with nothing searchable: an empty corpus, or a session
                // that only replayed WAL recovery. No stamp is written and the latch stays
                // armed, so nothing here will retry — terminal, not "still working".
                _log(FtsIndexLogLevel.Information,
                    "FTS build processed no lines and produced no searchable index — reporting terminal", null);
                _buildFailed = true;
            }
        }
        catch (OperationCanceledException)
        {
            _log(FtsIndexLogLevel.Information, "FTS build cancelled (reset)", null);
        }
        catch (SeforimDbFtsIndexLockedException ex)
        {
            // Retries exhausted — the folder's update lock is still held (a slow-exiting prior
            // instance, or another program sharing the folder updating it). Re-arm the build latch so a later
            // EnsureIndexing() (search / status poll / next start) can resume, rather than
            // abandoning the index permanently and leaving every restart to re-resume a
            // never-finishing build.
            _log(FtsIndexLogLevel.Warning, "FTS index is being updated by another program (update lock held after retries) — will resume later", ex);
            // Only if this build still owns the state: re-arming a latch that a concurrent
            // reset is holding on purpose would let a search's EnsureIndexing start a build
            // into the index that reset is still emptying.
            // Pending: EnsureIndexing must not stop at "ready" (the index may be searchable, unfinished).
            // Searches go on over the index as it is; a quiet app retries on its own too (the timer
            // armed in the same lock, so no EnsureIndexing in between starts a second build).
            RetryBuildLater(generation, FtsIndexStage.WaitingForOtherProgram);
        }
        catch (KitveiHakodesh.Search.SeforimEngineException ex)
            when (ex.Kind == KitveiHakodesh.Search.EngineErrorKind.Passing && MayRetryAfterPassingFailure(generation))
        {
            // A read, a commit or the final merge hit a failure that may pass. The failed writer is not
            // used again (see FtsSeforimIndex.LinesPerCommit): a new build goes on from the last commit.
            // Not covered: an indexing thread's I/O error between commits, which the engine reports as
            // Other (no cause): the generic catch below, no retry.
            _log(FtsIndexLogLevel.Warning,
                $"FTS index build stopped by a failure that may pass ({PassingFailureCount}) — will go on from the last commit shortly", ex);
            RetryBuildLater(generation, FtsIndexStage.Retrying);
        }
        catch (Exception ex)
        {
            _log(FtsIndexLogLevel.Error, "FTS index build failed", ex);
            // Terminal, unless a segment already made the index searchable: nothing retries
            // (the latch stays armed), so subscribers must be told this is the end rather
            // than waiting for progress that will never come. See _buildFailed.
            if (IsCurrentBuild(generation) && !_isReady) _buildFailed = true;
        }
        finally
        {
            // A superseded build must not clear _isIndexing — that flag now belongs to the
            // rebuild the reset started, and clearing it made the progress stream hit its
            // terminal state (idle) and close while that rebuild was still running.
            if (IsCurrentBuild(generation))
            {
                _isIndexing = false;
                // Whatever ended this build — success, cancellation, or a throw out of the
                // merge itself — the merge phase is not running any more. Leaving this set
                // would strand the UI on "finishing" after the stream has closed.
                _isMerging = false;
                NotifyProgress();   // terminal (or failed) state — wake subscribers so streams close
            }
        }
    }

    /// <summary>Re-arms the build latch of a build that ended early and starts the retry timer.</summary>
    private void RetryBuildLater(int generation, string waitingStage)
    {
        lock (_lock)
        {
            if (!IsCurrentBuild(generation)) return;
            _buildStarted = false;
            _buildPending = true;
            RetryWhenNotBusy(waitingStage);
        }
    }

    /// <summary>Counts a failure that may pass; false when it is the one that gives up
    /// (<see cref="_passingFailures"/>).</summary>
    private bool MayRetryAfterPassingFailure(int generation)
    {
        lock (_lock)
        {
            if (!IsCurrentBuild(generation)) return false;
            if (_committedLines > _passingFailedAt) { _passingFailedAt = _committedLines; _passingFailures = 0; }
            return ++_passingFailures < MaxPassingFailures;
        }
    }

    /// <summary>For the log: which failure this is, and at which one it gives up.</summary>
    private string PassingFailureCount =>
        $"failure {_passingFailures} without progress, gives up at {MaxPassingFailures}";

    /// <summary>Under _lock: the index was emptied for a build from the start. Progress is counted from
    /// 0 again, so lines the new build commits count as progress; the emptying alone does not (a build
    /// that never reaches its first commit still gives up).</summary>
    private void NoteIndexEmptied()
    {
        _pct = 0; _processed = 0; _committedLines = 0;
        if (_passingFailedAt > 0) _passingFailedAt = 0;
    }

    /// <summary>The index is finished, or reset: later failures are counted afresh.</summary>
    private void ForgetPassingFailures()
    {
        lock (_lock) { _passingFailures = 0; _passingFailedAt = -1; }
    }

    /// <summary>
    /// Called by the DB change watcher while the service runs: if the seforim DB's
    /// current change-stamp no longer matches what fts.ver recorded at build time, wipe
    /// and rebuild the index in the background. Returns true if a rebuild was started.
    /// A spurious call where nothing changed costs one cheap stamp read.
    /// </summary>
    public bool RebuildIfDbChanged()
    {
        if (_otzaria != null) return OtzariaDbChanged();
        if (_external || !HasDb || _movingIndex) return false;   // moving: FinishIndexMove checks the stamp itself
        // Not now: a file still being written reads as "changed". The watcher asks again.
        if (!SeforimDbReadiness.IsReadyToIndex(_dbPath!, out _)) return false;

        // An extra library added or removed: the stamp of the new set no longer matches the
        // index's, so the check below rebuilds it.
        var libraries = _currentLibraries();
        lock (_lock)
        {
            if (!SeforimDbFtsLibrarySet.SameLibraries(libraries, _libraries))
            {
                _libraries = libraries;
                _indexer = null;
            }
        }

        // Core's check, read-only and cheap: fts.ver (completed) or fts.src (in progress) —
        // either is a valid provenance record to invalidate, because a DB swapped MID-BUILD
        // must cancel and restart rather than append the new DB's lines onto the old DB's
        // segments. No stamp means nothing built yet, and an older-format stamp is not
        // comparable; both answer "not stale" so a live index is never wiped over them.
        string? staleBecause;
        try { staleBecause = Indexer.WhyIndexIsStale(); } catch { return false; }
        if (staleBecause == null)
        {
            lock (_lock) DropEngineIfSettingsChanged();   // a library set that changed: the engine reads the new one
            return false;
        }

        // cancels the in-flight build, wipes, re-arms, and rebuilds - unless, once the folder is
        // free, the index is by now a finished build of this database (another copy of the app
        // sharing the folder rebuilt it first)
        ResetIndex("changed while running: " + staleBecause, onlyIfStale: true);
        return true;
    }

    /// <summary>Wipe the FTS index and rebuild it from scratch (dev "reset search index").
    /// Runs on a background thread and returns immediately — progress is streamed.</summary>
    /// <param name="reason">Why, for the log and the status (<see cref="LastBuildReason"/>).</param>
    public void ResetIndex(string reason = "reset requested") => ResetIndex(reason, onlyIfStale: false);

    /// <param name="onlyIfStale">The reset is because the index went stale: kept when, once the
    /// folder's update lock is held, it is a finished build of the current database.</param>
    private void ResetIndex(string reason, bool onlyIfStale)
    {
        if (_external) return; // an externally-supplied index (FTS_INDEX_PATH) isn't ours to wipe
        if (_shuttingDown) return; // a late watcher callback must not wipe the index on the way out
        if (_otzaria != null) { OtzariaReset(reason, onlyIfStale); return; }

        // One reset at a time. A second DoReset running concurrently would cancel the
        // rebuild the first one just started, and the two finallys would race to null
        // _buildTask/_buildCts — leaving a live build that no later reset or shutdown could
        // cancel, to be hard-killed mid-merge at process exit. Reachable without any user
        // action: the DB-change watcher calls RebuildIfDbChanged on every settle, and a DB
        // written in bursts settles repeatedly. Dropping the extra request is right because
        // the reset already in flight ends in a full rebuild from the current DB.
        lock (_lock)
        {
            if (_resetInFlight)
            {
                // an explicit reset during a stale-only one: that one empties the index whatever it finds
                if (!onlyIfStale) _resetOnlyIfStale = false;
                _log(FtsIndexLogLevel.Information, "FTS reset already in progress — ignoring the duplicate request", null);
                return;
            }
            _resetInFlight = true;
            _resetOnlyIfStale = onlyIfStale;
            _pendingBuildReason = reason;
        }

        // Report "indexing, 0%" from the moment the reset is REQUESTED, not from whenever the
        // background wipe finishes draining. The flags used to stay ready+idle until DoReset's
        // final step, and ready+idle is a progress stream's TERMINAL state — so a stream opened
        // between the reset RPC and that step (the app reset reloads the page right after the
        // call) closed on its first snapshot and the UI never showed the rebuild.
        //
        // _buildStarted is latched here and held through the whole wipe so no concurrent
        // EnsureIndexing (every search, status call, and stream open runs it) can start a build
        // into the directory the wipe is about to delete; DoReset re-arms it at the end.
        lock (_lock)
        {
            // Supersede the running build FIRST: from here its callbacks and its finally
            // are recognised as stale and stop writing these fields, so the state set
            // below cannot be clobbered by a superseded build still unwinding.
            _buildGeneration++;
            _isReady = false;
            _isIndexing = true;
            _buildStarted = true;
            _buildFailed = false;   // a reset is a fresh attempt, not the old failure
            _sharedWithOtherLibrary = false;
            _pct = 0; _processed = 0; _total = 0;
            _isMerging = false; _mergePassesDone = 0; _mergePassesExpected = 0;
        }
        NotifyProgress();

        _ = Task.Run(() =>
        {
            // Fire-and-forget: without this catch a failure is an unobserved task exception and
            // the reset half-completes (index dropped, nothing rebuilding) with nothing logged.
            try { DoReset(); }
            catch (Exception ex) { _log(FtsIndexLogLevel.Error, "FTS index reset failed", ex); }
        });
    }

    /// <summary>
    /// Stops the searches running now and returns once every one has let go of the engine, so it can be closed.
    /// Cancelling is not releasing: a search that is mid-fetch still reads the index files. None waits on the page
    /// (<see cref="FrameWriter"/>), so each ends within the engine step or database read it is in; one that takes
    /// long is logged and still waited for - closing under it, or emptying the folder while it has the files open,
    /// fails. The caller first made sure no new search starts on this engine, and does not hold <c>_lock</c> (a
    /// search takes it to unwind).
    /// </summary>
    private void StopSearches()
    {
        List<SearchSession> running;
        lock (_lock) running = _sessions.Values.ToList();
        foreach (var search in running) search.Stop();
        var clock = System.Diagnostics.Stopwatch.StartNew();
        Task ended = Task.WhenAll(running.ConvertAll(search => search.Ended));
        for (var wait = TimeSpan.FromSeconds(5); !ended.Wait(wait); wait = TimeSpan.FromMinutes(1))
            _log(FtsIndexLogLevel.Warning, "FTS: " + running.Count(search => !search.Ended.IsCompleted) + " search(es) still read the index "
                + (int)clock.Elapsed.TotalSeconds + " s after they were stopped; it is closed once they end", null);
        CloseCompletionSessions();
    }

    private void DoReset()
    {
        bool resetSkipped = false, explicitAfterSkip = false;
        // A reset asked for while the index is still arriving waits for it: wiping the folder now
        // would delete a half-copied index (this runs on a background thread, never a request's).
        try { _indexMove?.Wait(); }
        catch (Exception ex) { _log(FtsIndexLogLevel.Warning, "FTS reset: the index move had failed", ex); }
        try
        {
            // 1) Stop the running build (its update lock hold releases on return) and wait.
            Task? build;
            lock (_lock)
            {
                _buildCts?.Cancel();
                build = _buildTask;
            }
            // The build MUST be gone before the index is emptied, and the wait therefore
            // escalates instead of expiring: this process's builds share one update-lock hold,
            // so only the wait keeps a zombie build from writing beside the rebuild — two
            // writers, interleaved segment writes, a corrupt index. (The 30s cap that used to
            // sit here is what made that reachable; a build wedged on a long merge simply
            // outlived it.)
            //
            // A cancelled build unwinds in seconds: BuildIndex observes the token between
            // lines and IndexWriter.Dispose drains the flush+merge pipeline. Waiting the
            // whole time is safe — this already runs on a background task, so no caller is
            // blocked — and 30s is generous enough that reaching the second stage means
            // something is genuinely wedged, which is worth saying out loud rather than
            // silently corrupting the index.
            if (build != null)
            {
                if (!build.Wait(TimeSpan.FromSeconds(30)))
                    _log(FtsIndexLogLevel.Warning,
                        "FTS reset: the cancelled build has not unwound after 30s (likely a long merge) — "
                        + "still waiting; the index cannot be emptied while it writes", null);
                // Unconditional: returns at once when the wait above already completed, and
                // surfaces a build that ended in a fault rather than by cancellation.
                try { build.Wait(); }
                catch (Exception ex) { _log(FtsIndexLogLevel.Information, "FTS reset: prior build ended with an exception", ex); }
            }

            // 2) Stop the searches: deleting the directory under one is exactly what produces the
            //    "could not empty" path below.
            StopSearches();

            // 3) Detach the in-memory state, then empty the index OUTSIDE the lock. A wipe of a
            //    multi-gigabyte index takes seconds, and holding _lock through it (as this used
            //    to) blocked every status stream, Status() call, and search for the whole wipe —
            //    they all enter EnsureIndexing, which takes the lock. Nothing can repopulate
            //    _index meanwhile: searches bail on !_isReady before ever calling GetEngine, and
            //    EnsureIndexing is latched out by the _buildStarted ResetIndex set.
            lock (_lock)
            {
                // Closed now (its open lock gone), so the reset wipes the folder instead of
                // replacing the index in place.
                _engine?.Invalidate(close: true);
                // A fresh engine on next use: it carries the book order, which a SetBookOrder
                // may just have changed.
                if (_engine != null && (_engine.BookOrder != _bookOrder ||
                    !SeforimDbFtsLibrarySet.SameLibraries(_engine.AdditionalLibraries, _libraries))) _engine = null;
                // Step 1 guarantees no build is running by now, and the generation bump in
                // ResetIndex stopped a superseded one from writing these fields at all.
                // This re-asserts against the narrow case of a build that had already
                // passed its IsCurrentBuild check when the bump landed.
                _isReady = false;
                _isIndexing = true;
                _buildStarted = true;
                // _buildFailed too: it is TERMINAL, so a superseded build that set it inside
                // this window would make the rebuild's very first status snapshot terminal
                // and close every progress stream immediately — no rebuild progress shown at
                // all, the mirror image of the bug the early flag-setting fixed.
                _buildFailed = false;
            }
            // The engine's create, never a folder delete: with no handle open it wipes the folder;
            // while another program (another copy of the app) has the index open it replaces the
            // index in place, so no file is deleted under it. Another program updating the folder:
            // wait for it (this is a background task; the index is not "ready" meanwhile).
            for (bool logged = false; ; )
            {
                try
                {
                    bool onlyIfStale;
                    lock (_lock) onlyIfStale = _resetOnlyIfStale;   // per try: an explicit reset may arrive meanwhile
                    if (!Indexer.ResetIndexFolder(onlyIfStale))
                    {
                        resetSkipped = true;
                        _log(FtsIndexLogLevel.Information, "FTS reset: not needed any more - the index is a finished build of this database (another program rebuilt it)", null);
                    }
                    break;
                }
                catch (SeforimDbFtsIndexLockedException ex)
                {
                    if (_shuttingDown)
                    {
                        _log(FtsIndexLogLevel.Information, "FTS reset: shutting down while another program updates the index - the index was not reset (the next start checks it again)", ex);
                        break;
                    }
                    if (!logged) _log(FtsIndexLogLevel.Information, "FTS reset: another program is updating the index - waiting for it", ex);
                    logged = true;
                    Thread.Sleep(ResetBusyRetryDelay);
                }
                catch (Exception ex)
                {
                    _log(FtsIndexLogLevel.Error, $"FTS reset: could not empty {_indexPath}", ex);
                    break;
                }
            }
        }
        finally
        {
            // Re-arm and rebuild even when a step above failed: a partially-deleted index is
            // exactly what EnsureIndexing's provenance stamps exist to catch on the next build,
            // while bailing out with _isIndexing stuck true would freeze every status display
            // on "indexing" forever with nothing running.
            lock (_lock)
            {
                // _isIndexing deliberately stays TRUE across the handoff below. Clearing it
                // here published "not ready, not indexing" — which no longer just looked
                // idle, it is now the Failed-adjacent state a status reader can act on — for
                // the whole window until EnsureIndexing starts the rebuild (which opens
                // SQLite and stamps the DB first). It also made IsBusy false, so the idle
                // memory trimmer could fire between the wipe and the rebuild.
                _buildStarted = false;
                _pct = 0; _processed = 0; _total = 0;
                _committedLines = 0; ForgetPassingFailures();
                _isMerging = false; _mergePassesDone = 0; _mergePassesExpected = 0;
                _buildTask = null;
                _buildCts = null;
                // A busy retry left from before the reset must not hold up the rebuild below,
                // nor another program's commit seen before it count against the rebuild.
                _busyRetry?.Dispose();
                _busyRetry = null;
                _unreadableRetry?.Dispose();
                _unreadableRetry = null;
                _foreignCheck = null;
                // An explicit reset that arrived after this stale-only one found nothing to do
                // (it was dropped as a duplicate): run it now.
                explicitAfterSkip = resetSkipped && !_resetOnlyIfStale;
                if (resetSkipped) _pendingBuildReason = null;   // no build of that reason follows
                // Released HERE, before the rebuild is started — not after it. The wipe is
                // already done, so nothing is left for another reset to race. Holding the
                // flag across EnsureIndexing instead made RebuildIfDbChanged DROP a real DB
                // change that landed in that window: it would defer to "the reset already in
                // flight", while that reset had already stamped and started building from the
                // PREVIOUS database, so the new one waited for the next watcher settle.
                _resetInFlight = false;
            }
            if (!resetSkipped) _log(FtsIndexLogLevel.Information, "FTS index reset — rebuilding from scratch", null);
            EnsureIndexing();
            lock (_lock)
            {
                // EnsureIndexing either started a build (it set _isIndexing itself) or found
                // nothing to do. Only in the latter case is "not indexing" the truth.
                if (_buildTask == null) _isIndexing = false;
            }
            NotifyProgress();
            if (explicitAfterSkip) ResetIndex("reset requested");
        }
    }

    /// <summary>
    /// Graceful shutdown: cancel the in-flight build and WAIT for it to unwind so the
    /// index write lock is released and the on-disk index is left clean and resumable —
    /// never abruptly killed mid-merge (the crash-during-merge path that risks
    /// corruption). Called on host shutdown so a dev restart/stop never hard-kills a
    /// build in progress.
    /// </summary>
    public void Shutdown()
    {
        _notReadyRetry?.Dispose();
        _notReadyRetry = null;
        lock (_lock) { _busyRetry?.Dispose(); _busyRetry = null; _unreadableRetry?.Dispose(); _unreadableRetry = null; }
        Task? build;
        lock (_lock)
        {
            // Before anything else: no new build may start from here on. A reset draining
            // concurrently nulls _buildTask in its finally and then calls EnsureIndexing —
            // without this flag that call could start a build after Shutdown had already
            // decided there was nothing to wait for, and the process would exit mid-merge.
            _shuttingDown = true;
            // Also released here as a backstop: DoReset's finally is the normal owner, but if
            // ResetIndex's Task.Run were never scheduled (a saturated pool at shutdown) the
            // flag would stay true with no DoReset to clear it, and every later reset in this
            // process would be silently dropped as a duplicate.
            _resetInFlight = false;
            _buildCts?.Cancel();
            build = _buildTask;
        }
        foreach (var kv in _sessions) kv.Value.Cancel();   // stop live searches too
        try { build?.Wait(TimeSpan.FromSeconds(25)); }
        catch { /* OperationCanceledException / AggregateException on cancel */ }
        _otzaria?.Dispose();   // waits for its background step (service shutdown, never the UI thread)
        _log(FtsIndexLogLevel.Information, "FTS build stopped for graceful shutdown", null);
    }

    public FtsIndexStatus Status()
    {
        EnsureIndexing();
        return Snapshot();
    }

    /// <summary>The one-shot search (ftsSearch). Ready = false while still building (or no
    /// DB). Full-text search results are NEVER capped: <paramref name="cap"/> &lt;= 0 means
    /// unlimited; a positive cap is only honoured if a caller ever explicitly asks for one.
    /// Words marked '+' (inflections) or '=' (synonyms) are expanded first; '^' (spelling variants) is the engine's.</summary>
    public FtsSearchResult Search(
        string query, int cap, int maxWordDistance, bool requireOrdered, int contextWords)
    {
        EnsureIndexing();
        if (SeforimDbFtsRelatedFormExpander.HasRelatedMarker(query)) query = RewriteRelated(query);
        var result = new FtsSearchResult();
        if (!HasDb || !Ready)
        {
            result.Ready = false;      // still building (or no DB) — frontend shows the indexing overlay
            return result;
        }
        result.Ready = true;
        if (string.IsNullOrWhiteSpace(query)) return result;

        using var search = BeginSearch();
        if (search == null) return new FtsSearchResult { Ready = false };
        try
        {
            // Core's searcher yields finished batches; the one-shot path just collects them, so
            // it gets exactly the same parallel snippeting, short-snippet flagging and
            // enrichment as the streaming path.
            var terms = new FtsTermTable();
            var unreadable = new SeforimDbFtsUnreadableRows();
            foreach (var batch in Searcher.SearchInBatches(
                         GetEngine(), query, maxWordDistance, requireOrdered, contextWords, terms, search.Token, unreadable: unreadable,
                         hiddenBookIds: HiddenBookIds(), onSnapshot: snapshot => result.Matcher = snapshot.Matcher))
            {
                result.Results.AddRange(batch.Hits);
                result.SnippetTexts.AddRange(batch.SnippetTexts);
                if (cap > 0 && result.Results.Count >= cap) break;
            }
            if (cap > 0 && result.Results.Count > cap)
                result.Results.RemoveRange(cap, result.Results.Count - cap);
            result.Terms = terms.All();
            result.UnreadableRowCount = unreadable.Count;
            result.UnreadableLineIds = unreadable.LineIds();
            result.UnreadableError = unreadable.FirstError;
            if (unreadable.Count > 0)
                _log(FtsIndexLogLevel.Warning, "FTS search: " + unreadable.Count + " rows unreadable (" + unreadable.FirstError + ")", null);
        }
        catch (OperationCanceledException) when (search.Token.IsCancellationRequested)
        {
            return new FtsSearchResult { Ready = false };   // the index is being replaced: as before it was built
        }
        catch (Exception ex)
        {
            _log(FtsIndexLogLevel.Error, "FTS search failed", ex);
            result.Error = ex.Message;
        }
        return result;
    }

    /// <summary>
    /// Scoped substring candidates (SeforimDbLineSubstringSearch narrows with it): the lines inside <paramref name="ranges"/>
    /// that may hold <paramref name="query"/> as a substring, from the index — the book
    /// view's in-book search (one range: the book) and the commentary panel's (one range
    /// per commentator group). Not answered while the index is building or cannot answer
    /// exactly, or when more than <paramref name="maxCandidates"/> lines of the books' spans hold it
    /// (counted before any is read) — the caller then reads the lines itself.
    /// </summary>
    public FtsLinesSearchResult LinesSearch(string query, IReadOnlyList<FtsLineRange> ranges,
        long maxCandidates = long.MaxValue, CancellationToken ct = default)
    {
        EnsureIndexing();
        var result = new FtsLinesSearchResult();
        if (!HasDb || !Ready || string.IsNullOrWhiteSpace(query)) return result;
        using var search = BeginSearch(ct);
        if (search == null) return result;
        try
        {
            var lineRanges = new List<(int, int, int)>(ranges.Count);
            foreach (var range in ranges) lineRanges.Add((range.BookId, range.FirstLineIndex, range.LastLineIndex));
            var candidates = GetEngine().SubstringCandidates(query, lineRanges, search.Token, maxCandidates);
            if (candidates == null) return result;
            result.Answered = true;
            result.BookIds = new int[candidates.Count];
            result.LineIndexes = new int[candidates.Count];
            result.LineIds = new long[candidates.Count];
            for (int i = 0; i < candidates.Count; i++)
                (result.BookIds[i], result.LineIndexes[i], result.LineIds[i]) = candidates[i];
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (OperationCanceledException) when (search.Token.IsCancellationRequested) { /* the index is being replaced: not answered */ }
        catch (Exception ex)
        {
            _log(FtsIndexLogLevel.Error, "FTS scoped search failed", ex);
        }
        return result;
    }

    /// <summary>
    /// Snippet texts for the rows a page shows (ftsSnippetTexts): each line's own text, and
    /// for the lines the hit flagged short also their neighbour context — one statement
    /// (<see cref="SeforimDbFtsCorpus.FetchSnippetTexts"/>). No index, no query, no locate:
    /// the descriptor already rode on the hit. Works while the index is still building.
    /// </summary>
    public List<FtsSnippetText> SnippetTexts(IReadOnlyList<long> lineIds, IReadOnlyList<long> shortLineIds)
    {
        if (!HasDb || (lineIds.Count == 0 && shortLineIds.Count == 0)) return new List<FtsSnippetText>();
        try
        {
            using var corpus = GetEngine().OpenCorpus();
            return corpus.FetchSnippetTexts(lineIds, shortLineIds);
        }
        catch (Exception ex)
        {
            _log(FtsIndexLogLevel.Error, "FTS snippet texts failed", ex);
            return new List<FtsSnippetText>();
        }
    }

    /// <summary>Where a hit's marked words - its (start, length, termId) triples - stand in the stored line, for
    /// opening it: in the line itself, or in one of its footnotes. This app's index holds the stored line, with
    /// each footnote a hit of its own: the marks as they are. Otzaria's holds the line laid out with its
    /// footnotes (<see cref="OtzariaHitPlace"/>).</summary>
    public FtsHitPlace HitPlace(long lineId, IReadOnlyList<int> marks)
    {
        if (_otzaria == null || !HasDb || marks.Count == 0 || SeforimDbNoteIds.IsVirtual(lineId))
            return new FtsHitPlace { Marks = marks.ToArray() };
        using var corpus = GetEngine().OpenCorpus();
        return corpus.HitPlace(lineId, marks);
    }

    /// <summary>The identity of the index a search now would read (<see cref="FtsStreamChunk.IndexStamp"/>): held
    /// results with another one are out of date. Null while nothing is searchable.</summary>
    public string? IndexStamp()
    {
        EnsureIndexing();
        if (!HasDb) return null;
        using var search = BeginSearch();
        return search == null ? null : GetEngine().CurrentStamp();
    }

    /// <summary>The search's scope: its selection and '@' books, minus the scopes already
    /// searched. Null = the whole library.</summary>
    private FtsLib.FtsScope? ScopeOf(IReadOnlyList<BookSelectionRule>? selection, IReadOnlyCollection<int>? atBookIds,
                                     IReadOnlyList<FtsSearchedScope>? searchedScopes)
    {
        if (_dbPath == null) return null;
        var db = new SeforimDbQueries(_dbPath);
        var scope = SeforimDbFtsSelectionScope.FromSelection(db, selection, atBookIds);
        if (searchedScopes is not { Count: > 0 }) return scope;
        scope ??= FtsLib.FtsScope.Everything();
        foreach (var searched in searchedScopes)
            scope.Without.Add(SeforimDbFtsSelectionScope.FromSelection(db, searched.Selection, searched.AtBookIds)
                              ?? FtsLib.FtsScope.Everything());
        return scope;
    }

    /// <summary>
    /// The given lines marked with a search's saved matcher (<see cref="FtsStreamChunk.Matcher"/>), for the rows a page
    /// shows (ftsMarkLines): the lines' text only, no search and no index, so also while the index is built, replaced or
    /// closed. A line that is gone or does not match is absent. Errors are logged and rethrown to the caller.
    /// </summary>
    public FtsMarkedLines MarkLines(byte[] matcher, IReadOnlyList<long> lineIds, int contextWords)
    {
        if (matcher.Length == 0) return new FtsMarkedLines { Refused = true };
        if (!HasDb || lineIds.Count == 0) return new FtsMarkedLines();
        try
        {
            using var marker = new SeforimDbFtsMarker(matcher, contextWords);
            using var corpus = GetEngine().OpenCorpus();
            var terms = new FtsTermTable();
            // an undecodable line has no text to mark: absent (its row says so, SnippetTexts)
            using (new SeforimDbFtsUnreadableRows().Enter())
            {
                var (hits, texts) = marker.Mark(corpus, lineIds, terms);
                return new FtsMarkedLines { Hits = hits, Terms = terms.All(), SnippetTexts = texts };
            }
        }
        catch (KitveiHakodesh.Search.SeforimEngineException ex) when (ex.Kind == KitveiHakodesh.Search.EngineErrorKind.SavedMatcher)
        {
            _log(FtsIndexLogLevel.Information, "FTS: held results' matcher refused; the page searches again: " + ex.Message, null);
            return new FtsMarkedLines { Refused = true };
        }
        catch (Exception ex)
        {
            _log(FtsIndexLogLevel.Error, "FTS mark lines failed", ex);
            throw;
        }
    }

    private string RewriteRelated(string query) =>
        _expander is null ? query : _expander.RewriteQuery(query, SeforimDbFtsRelatedFormExpander.PerTermLimit);

    // ── Streaming search (ftsSearchStream) ───────────────────────────────────────
    // The service PUSHES result frames continuously over the caller's single pipe
    // connection until the search finishes — no polling, no offsets, no buffering.
    // Backpressure is inherent: each batch awaits the pipe write before the next one
    // is built. Client disconnect (broken pipe) cancels the search. Results are NEVER
    // capped — streaming is exactly what makes an uncapped search feel instant.

    /// <summary>A search, streamed or one-shot, from before it takes the engine until it has let go of all it
    /// opened there (disposed). Tracked for cancellation (supersession, reset, shutdown) and so the engine is
    /// closed under none. Results are pushed, never buffered.</summary>
    private sealed class SearchSession : IDisposable
    {
        private readonly ConcurrentDictionary<string, SearchSession> _all;
        private readonly CancellationTokenSource _cts;
        private readonly TaskCompletionSource _ended = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private volatile bool _stopped, _superseded;

        public SearchSession(ConcurrentDictionary<string, SearchSession> all, string id, CancellationToken caller)
        {
            _all = all;
            Id = id;
            _cts = CancellationTokenSource.CreateLinkedTokenSource(caller);
            Token = _cts.Token;
        }

        public string Id { get; }
        /// <summary>Cancelled when the caller leaves, a newer search supersedes this one, or it is stopped.</summary>
        public CancellationToken Token { get; }
        /// <summary>Completed once it has let go of the engine.</summary>
        public Task Ended => _ended.Task;
        /// <summary>Stopped because the index is being replaced: nobody asked for its end.</summary>
        public bool Stopped => _stopped;

        public void Stop() { _stopped = true; Cancel(); }

        /// <summary>Ended by a newer search, which may be another page's.</summary>
        public bool Superseded => _superseded;

        public void Supersede() { _superseded = true; Cancel(); }

        /// <summary>Never runs the search's own unwinding on the caller's thread.</summary>
        public void Cancel()
        {
            try { _ = _cts.CancelAsync(); }
            catch (ObjectDisposedException) { /* it ended meanwhile */ }
        }

        public void Dispose()
        {
            _all.TryRemove(Id, out _);
            _cts.Dispose();
            _ended.TrySetResult();
        }
    }

    private readonly ConcurrentDictionary<string, SearchSession> _sessions = new();

    /// <summary>Registers a search before it touches the engine; null while the index is not ready. Under
    /// <c>_lock</c>, with the readiness: whoever is about to close the engine first makes the index not ready, so
    /// <see cref="StopSearches"/> either finds this search or it does not start.</summary>
    private SearchSession? BeginSearch(CancellationToken caller = default)
    {
        lock (_lock)
        {
            if (!Ready) return null;
            var search = new SearchSession(_sessions, "s" + Interlocked.Increment(ref _searchCounter), caller);
            _sessions[search.Id] = search;
            return search;
        }
    }
    private int _searchCounter;
    private string? _currentSearchId;   // the search running; the next one supersedes it, or waits for it (afterOthers)

    /// <summary>Run a search and push each built batch through <paramref name="emit"/>,
    /// ending with a <c>Done</c> frame. The connection is the stream: the caller passes
    /// an emit that writes one frame per chunk on the client's connection.</summary>
    /// <param name="resumeAfterPosition">Resume: stream only the hits after this index position — the
    /// last one the caller already holds from an earlier, unfinished run of the same search.
    /// 0 = from the start.</param>
    /// <param name="indexStamp">The <see cref="FtsStreamChunk.IndexStamp"/> of the results the caller holds
    /// (<paramref name="resumeAfterPosition"/>, <paramref name="skipPositions"/>,
    /// <paramref name="searchedScopes"/>). The index changed since: the search runs from the start and says so
    /// (<see cref="FtsStreamChunk.Restarted"/>), <paramref name="searchedScopes"/> too. Null = nothing held.</param>
    /// <param name="selection">The search filter's book selection rules: the search looks only in
    /// the books they select, inside the index (SeforimDbFtsSelectionScope). Null or empty = all.</param>
    /// <param name="atBookIds">The search bar's '@' filter: only these books (on top of the rules).
    /// Null = no '@' filter; empty = no book.</param>
    /// <param name="searchedScopes">Scopes the caller already searched with these settings and
    /// keeps the results of (a widened filter): their books are left out, inside the index.</param>
    /// <param name="skipPositions">Index positions the caller already holds (a bitmap,
    /// <see cref="FtsLib.FtsPositionSet"/>): skipped before any fetch or check - a search whose
    /// settings were loosened only checks the lines that did not pass before.</param>
    /// <param name="afterOthers">Nobody asked for this search now (one that goes on, or runs again, by itself): it waits
    /// for the running one to end. False = it ends the running one (<see cref="FtsStreamChunk.Superseded"/>).</param>
    public async Task StreamSearch(
        string query, int maxWordDistance, bool requireOrdered, int contextWords,
        Func<FtsStreamChunk, Task> emit, CancellationToken clientCt, long resumeAfterPosition = 0,
        IReadOnlyList<BookSelectionRule>? selection = null, IReadOnlyCollection<int>? atBookIds = null,
        IReadOnlyList<FtsSearchedScope>? searchedScopes = null, byte[]? skipPositions = null,
        string? indexStamp = null, bool afterOthers = false)
    {
        // One frame at a time: the seeded hits' references frame is written from a pool thread
        // (SendSeedReferencesAsync), every other frame from the search's own flow.
        var frames = new FrameWriter(emit);
        emit = chunk => frames.Write(chunk, clientCt);
        EnsureIndexing();
        if (SeforimDbFtsRelatedFormExpander.HasRelatedMarker(query))
        {
            try { await emit(new FtsStreamChunk { Stage = "rewrite" }); } catch { /* client gone */ }
            query = RewriteRelated(query);
        }
        if (!HasDb || !Ready) { await emit(new FtsStreamChunk { Ready = false, Done = true }); return; }
        if (string.IsNullOrWhiteSpace(query)) { await emit(new FtsStreamChunk { Done = true }); return; }

        var session = BeginSearch(clientCt);
        if (session == null) { await emit(new FtsStreamChunk { Ready = false, Done = true }); return; }
        // from here a cancelled search does not wait for the page to take a frame
        emit = chunk => frames.Write(chunk, session.Token);
        bool done = false;

        // Everything from the registration on is inside the try, so no path can leave a
        // session sitting in _sessions.
        try
        {
            try
            {
                if (afterOthers)
                {
                    // Runs by itself: it takes its turn, so two tabs' such searches never end each other over and over.
                    while (Interlocked.CompareExchange(ref _currentSearchId, session.Id, null) is { } running)
                        if (_sessions.TryGetValue(running, out var before)) await before.Ended.WaitAsync(session.Token);
                }
                else
                {
                    // A new search SUPERSEDES the previous in-flight one — cancel it so the service
                    // never keeps burning cores generating snippets for results the caller has already
                    // moved on from. "Latest search wins" is a SERVICE guarantee (mirroring the hosted
                    // FtsSearchExecutor): a client only ever starts a new stream, nothing else. The
                    // atomic swap makes rapid back-to-back searches race-safe.
                    var prevId = Interlocked.Exchange(ref _currentSearchId, session.Id);
                    // Cancelled only: it still reads the index, and leaves _sessions itself once it has unwound.
                    if (prevId != null && _sessions.TryGetValue(prevId, out var prev)) prev.Supersede();
                }

                await emit(new FtsStreamChunk { Stage = "validate" });
                // Stage changes ride alone only until the first results frame: before it they
                // are all the client has to show. After it every batch would otherwise cost
                // three stage-only frames (fetch, snippets, enrich) on top of its results
                // frame, so from then on the latest stage is folded into the next results
                // frame instead. Stage hooks fire synchronously on the enumerating thread
                // (the batch loop already blocks it per MoveNext); blocking on emit keeps
                // frame order intact. The service host has no SynchronizationContext, so
                // this cannot deadlock.
                bool resultsSent = false;
                string? stageSinceLastResults = null;
                // Stage frames are written in order without blocking a pool thread on the pipe;
                // each results frame waits for the stage frames queued before it.
                Task pendingStages = Task.CompletedTask;
                var unreadable = new SeforimDbFtsUnreadableRows();
                var scope = ScopeOf(selection, atBookIds, searchedScopes);
                await RunSearchCoreAsync(query, maxWordDistance, requireOrdered, contextWords, resumeAfterPosition,
                    session.Token,
                    async (built, newTerms, snippetTexts, unreadableIds) =>
                    {
                        resultsSent = true;
                        string? stage = stageSinceLastResults;
                        stageSinceLastResults = null;
                        await pendingStages;
                        await emit(new FtsStreamChunk { Results = built, NewTerms = newTerms, SnippetTexts = snippetTexts, Stage = stage, UnreadableLineIds = unreadableIds });
                    },
                    stage =>
                    {
                        if (resultsSent) stageSinceLastResults = stage;
                        else
                        {
                            Task previous = pendingStages;
                            pendingStages = EmitAfterAsync(previous, emit, new FtsStreamChunk { Stage = stage });
                        }
                    }, unreadable, scope,
                    skipPositions is { Length: > 0 } ? new FtsLib.FtsPositionSet(skipPositions) : null,
                    (bookFlags, bookChains) => emit(new FtsStreamChunk { BookFlags = bookFlags, BookChains = bookChains }),
                    onSeedReferences: references => emit(new FtsStreamChunk { SeedReferences = references }),
                    heldStamp: indexStamp,
                    // queued with the stage frames, so out before the first results frame
                    onSnapshot: snapshot => pendingStages = EmitAfterAsync(pendingStages, emit,
                        new FtsStreamChunk { IndexStamp = snapshot.Stamp, Restarted = snapshot.Restarted, Matcher = snapshot.Matcher }));
                await pendingStages;
                if (unreadable.Count > 0)
                    _log(FtsIndexLogLevel.Warning, "FTS search: " + unreadable.Count + " rows unreadable (" + unreadable.FirstError + ")", null);
                await emit(new FtsStreamChunk { Done = true, UnreadableRowCount = unreadable.Count, UnreadableError = unreadable.FirstError });
                done = true;
            }
            catch (Exception) when (session.Stopped || session.Superseded) { /* the page is told below */ }
            catch (OperationCanceledException) { /* client left */ }
            catch (IOException) { /* client disconnected mid-stream — that IS the cancel signal */ }
            catch (Exception ex)
            {
                _log(FtsIndexLogLevel.Error, "FTS streaming search failed", ex);
                try { await emit(new FtsStreamChunk { Done = true, Error = ex.Message }); } catch { /* client gone */ }
            }
        }
        finally
        {
            // Here rather than in an inner finally so it covers every path in, including a throw
            // out of the supersede block above — a session left in _sessions would make
            // StopSearches wait for a search that is already gone.
            Interlocked.CompareExchange(ref _currentSearchId, null, session.Id);
            session.Dispose();
        }
        // The engine is free; what is left waits only for the page: a stopped or superseded search says that it was, and
        // the connection is handed back with no frame half written.
        try
        {
            if (session.Stopped && !done) await frames.Write(new FtsStreamChunk { Stopped = true }, clientCt);
            else if (session.Superseded && !done) await frames.Write(new FtsStreamChunk { Superseded = true }, clientCt);
            else await frames.Idle(clientCt);
        }
        catch (Exception) { /* client gone */ }
    }

    /// <summary>The search pipeline shared by streaming and one-shot paths: content fetch
    /// STREAMS from one SQLite reader (sequential I/O, overlaps with snippeting); snippet
    /// generation — the dominant CPU cost — runs per-batch across all cores; each finished,
    /// enriched batch is handed to <paramref name="onBatch"/> in order.</summary>
    private async Task RunSearchCoreAsync(
        string query, int maxWordDistance, bool requireOrdered, int contextWords, long afterPosition,
        CancellationToken ct, Func<List<FtsHit>, List<string>, List<FtsSnippetText>, List<long>, Task> onBatch,
        Action<string>? onStage = null, SeforimDbFtsUnreadableRows? unreadable = null,
        FtsLib.FtsScope? scope = null, FtsLib.FtsPositionSet? skipPositions = null,
        Func<List<int>, List<BookCategoryChain>?, Task>? onBookFlags = null,
        Func<List<FtsSnippetText>, Task>? onSeedReferences = null,
        string? heldStamp = null, Action<FtsLib.FtsSnapshot>? onSnapshot = null)
    {
        // Backpressure is why this awaits per batch rather than collecting: each batch is
        // written to the caller's pipe before the next one is built. Each batch goes out with
        // the matched-term strings it introduced (hits carry ids into the search's table), and
        // the leading SeedSnippetTextHitCount hits of the search with their snippet texts,
        // so the first screen paints without a fetch. Frames past that carry no texts.
        var terms = new FtsTermTable();
        // Issue #403: where a search's time goes, one log line per search - ms per stage (the
        // time from a stage's start to the next), ms writing frames to the caller, hits sent.
        var clock = System.Diagnostics.Stopwatch.StartNew();
        var stageMs = new Dictionary<string, long>(StringComparer.Ordinal);
        string currentStage = "start";
        long stageStart = 0, sendMs = 0;
        int hits = 0, batches = 0;
        void Mark(string next)
        {
            long now = clock.ElapsedMilliseconds;
            stageMs[currentStage] = stageMs.GetValueOrDefault(currentStage) + now - stageStart;
            currentStage = next;
            stageStart = now;
        }
        Action<string> timedStage = s => { Mark(s); onStage?.Invoke(s); };
        // The books' flags: read and sent AFTER their hits frame, off this thread, one batch after
        // the other (a chain), so no hits batch waits for them; all out before Done
        // (SeforimDbFtsHitBookMarker).
        var bookMarks = onBookFlags == null ? null : NewBookMarker();
        Task bookFlagsChain = Task.CompletedTask;
        List<Task>? seedReferences = null;
        try
        {
            var source = Searcher.SearchInBatches(
                         GetEngine(), query, maxWordDistance, requireOrdered, contextWords, terms, ct, timedStage, afterPosition, unreadable,
                         HiddenBookIds(), scope, skipPositions, heldStamp, onSnapshot);
            foreach (var batch in source)
            {
                Mark("send");
                await onBatch(batch.Hits, terms.TakeNewTerms(), batch.SnippetTexts, batch.UnreadableLineIds);
                // The seeded hits' title + TOC path: read and sent AFTER their hits frame, off this thread.
                if (onSeedReferences != null && batch.SnippetTexts.Count > 0)
                    (seedReferences ??= new List<Task>()).Add(SendSeedReferencesAsync(batch, onSeedReferences, ct));
                hits += batch.Hits.Count;
                batches++;
                if (bookMarks != null) bookFlagsChain = SendBookFlagsAsync(bookFlagsChain, bookMarks, batch.Hits, onBookFlags!, ct);
                Mark("fetch");
            }
            // Every flags frame is out before the caller's Done frame.
            await bookFlagsChain;
        }
        finally
        {
            // A search that stops early (cancel, error) lets its flags frames finish or drop
            // before its caller sends Done/Error: no frame after Done.
            if (!bookFlagsChain.IsCompleted) try { await bookFlagsChain; } catch { /* dropped with the search */ }
            // Every references frame is out (or dropped with a cancelled search) before the caller
            // sends Done or Error; their failures are observed here (a lost client ends the stream).
            if (seedReferences != null) try { await Task.WhenAll(seedReferences); } catch { /* dropped with the search */ }
        }
        Mark("end");
        SearchTimingLog.Log("FTS search timing: " + clock.ElapsedMilliseconds + " ms, " + hits + " hits in " + batches
            + " batches; ms per stage: " + string.Join(", ", stageMs.Select(kv => kv.Key + " " + kv.Value)));
    }

    /// <summary>One batch's book flags, read on a pool thread once the previous batch's are sent,
    /// then sent as one follow-up frame. A failed read is logged and still sends the batch's new
    /// books, flagged unknown (the page then keeps nothing of the search); a cancel drops it.</summary>
    private Task SendBookFlagsAsync(Task previous, SeforimDbFtsHitBookMarker marks, List<FtsHit> hits,
                                    Func<List<int>, List<BookCategoryChain>?, Task> onBookFlags, CancellationToken ct) =>
        Task.Run(async () =>
        {
            await previous;
            ct.ThrowIfCancellationRequested();
            var flags = marks.TakeNewBookFlags(hits, out var chains);
            if (marks.ReadError is { } error) _log(FtsIndexLogLevel.Error, "FTS book flags/chains failed", error);
            if (flags != null) await onBookFlags(flags, chains);
        }, ct);

    /// <summary>One search's book marker (<see cref="SeforimDbFtsHitBookMarker"/>); null without a DB.</summary>
    private SeforimDbFtsHitBookMarker? NewBookMarker() =>
        _dbPath == null ? null : new SeforimDbFtsHitBookMarker(new SeforimDbQueries(_dbPath));

    /// <summary>
    /// The seeded hits' TOC paths and books, read on a pool thread after their hits frame went
    /// out (<see cref="FtsResultRows.AttachReferences"/>: two batched indexed reads over those ~100
    /// rows only) and sent as one follow-up frame: per seeded line its <see cref="FtsSnippetText.TocPath"/>
    /// and, on the first row of each book, <see cref="FtsSnippetText.Book"/> (no text). A failed
    /// read still sends the rows, with TocPath null: the page then asks ftsResultRows for them.
    /// </summary>
    private Task SendSeedReferencesAsync(SeforimDbFtsHitBatch batch, Func<List<FtsSnippetText>, Task> onSeedReferences, CancellationToken ct)
    {
        var rows = batch.SnippetTexts.ConvertAll(t => new FtsSnippetText { LineId = t.LineId });
        var bookOfLine = new Dictionary<long, long>(rows.Count);
        foreach (var hit in batch.Hits) bookOfLine.TryAdd(hit.LineId, hit.BookId);
        return Task.Run(async () =>
        {
            try
            {
                if (_dbPath != null) FtsResultRows.AttachReferences(new SeforimDbQueries(_dbPath), rows, bookOfLine);
            }
            catch (Exception ex)
            {
                _log(FtsIndexLogLevel.Error, "FTS seed references failed", ex);
                foreach (var row in rows) { row.TocPath = null; row.Book = null; }
            }
            if (!ct.IsCancellationRequested) await onSeedReferences(rows);
        });
    }

    /// <summary>The caller's emit, one frame at a time (frames may come from more than one thread). A write whose
    /// token is cancelled is left to end by itself, so a page that takes no frames does not hold the search; the
    /// next frame still waits for it, so no two are ever written at once.</summary>
    private sealed class FrameWriter
    {
        private readonly Func<FtsStreamChunk, Task> _emit;
        private readonly SemaphoreSlim _gate = new(1, 1);

        public FrameWriter(Func<FtsStreamChunk, Task> emit) => _emit = emit;

        public async Task Write(FtsStreamChunk chunk, CancellationToken ct)
        {
            await _gate.WaitAsync(ct).ConfigureAwait(false);
            Task write = WriteAndRelease(chunk);
            // left behind and failing (the client left): observed here
            _ = write.ContinueWith(failed => failed.Exception, CancellationToken.None,
                                   TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
            await write.WaitAsync(ct).ConfigureAwait(false);
        }

        /// <summary>Once no frame is being written.</summary>
        public async Task Idle(CancellationToken ct)
        {
            await _gate.WaitAsync(ct).ConfigureAwait(false);
            _gate.Release();
        }

        private async Task WriteAndRelease(FtsStreamChunk chunk)
        {
            try { await _emit(chunk).ConfigureAwait(false); }
            finally { _gate.Release(); }
        }
    }

    /// <summary>logs\fts-search.log beside the app: the service's own log goes to the console only.</summary>
    private static readonly FileLogger SearchTimingLog = FileLogger.InLogsFolder("fts-search.log");

    // ── Indexing-progress stream (ftsIndexProgressStream) ────────────────────────
    // Event-driven push: the build's progress callback signals every subscriber, and
    // each subscriber's stream emits a fresh snapshot per signal — no polling on the
    // wire and none inside the service. The stream ends (connection closes) when the
    // build reaches a terminal state (ready, or no DB to index), so an idle service
    // carries no open progress streams. One exception: another program's update of a shared
    // index gives no signal, so while one runs the snapshot is taken again every so often.
    private static readonly TimeSpan UpdatingLookAgain = TimeSpan.FromSeconds(2);

    private readonly List<System.Threading.Channels.Channel<bool>> _progressSubs = new();

    /// <summary>Wake every progress subscriber. Cheap (TryWrite on a capacity-1 channel
    /// that drops when full — a pending signal already guarantees a fresh snapshot).</summary>
    private void NotifyProgress()
    {
        lock (_progressSubs)
            foreach (var ch in _progressSubs) ch.Writer.TryWrite(true);
    }

    /// <summary>Why the index last started building, and when; null until a build starts.</summary>
    public IndexBuildReason? LastBuildReason => _lastBuildReason;
    private volatile IndexBuildReason? _lastBuildReason;

    /// <summary>A reset's reason, carried to the build EnsureIndexing starts after the wipe
    /// (whose own plan would only say "no index yet").</summary>
    private string? _pendingBuildReason;

    /// <summary>The reset in flight is because the index went stale (see ResetIndex).</summary>
    private bool _resetOnlyIfStale;

    private void NoteBuildReason(string reason)
    {
        _lastBuildReason = IndexBuildReason.Now(reason);
        _log(FtsIndexLogLevel.Information, "FTS index building: " + reason, null);
    }

    private FtsIndexStatus Snapshot()
    {
        if (_otzaria != null) return OtzariaSnapshot();
        string stage = CurrentStage();
        return new()
        {
            Stage = stage,
            EtaSeconds = stage == FtsIndexStage.Indexing ? _eta.SecondsLeft : null,
            SharedWithOtherLibrary = _buildFailed && _sharedWithOtherLibrary,
            BuildReason = _lastBuildReason,
            IsReady = _isReady,
            IsIndexing = _isIndexing,
            Percentage = Math.Round(_pct, 1),
            ProcessedChunks = _processed,
            TotalChunks = _total,
            DbMissing = !HasDb,
            Failed = _buildFailed,
            IndexFolderUnreachable = _indexFolderUnreachable,
            IsMovingIndex = _movingIndex,
            IndexFolder = _indexPath,
            IsMerging = _isMerging,
            MergePassesDone = _mergePassesDone,
            MergePassesExpected = _mergePassesExpected,
            BookOrder = BookOrder,
        };
    }

    /// <summary>Writes <paramref name="chunk"/> once <paramref name="previous"/> is written.</summary>
    private static async Task EmitAfterAsync(Task previous, Func<FtsStreamChunk, Task> emit, FtsStreamChunk chunk)
    {
        await previous.ConfigureAwait(false);
        await emit(chunk).ConfigureAwait(false);
    }

    /// <summary>Push the current status immediately, then a fresh snapshot on every
    /// progress signal, until the build reaches a terminal state.</summary>
    public async Task StreamIndexingProgress(Func<FtsIndexStatus, Task> emit, CancellationToken ct)
    {
        EnsureIndexing();

        var ch = System.Threading.Channels.Channel.CreateBounded<bool>(
            new System.Threading.Channels.BoundedChannelOptions(1)
            {
                FullMode = System.Threading.Channels.BoundedChannelFullMode.DropWrite,
            });
        lock (_progressSubs) _progressSubs.Add(ch);
        try
        {
            var last = Snapshot();
            await emit(last);
            // Terminal: nothing left to report — ready, not building and not updated, or no DB at all.
            // Failed is terminal too — see FtsIndexStatus.Failed. Leaving it out is what let
            // a thrown build hold every subscriber open on a state nothing would ever change.
            while (!((last.IsReady && !last.IsIndexing && !last.IsUpdating) || last.DbMissing || last.Failed))
            {
                using (var wait = CancellationTokenSource.CreateLinkedTokenSource(ct))
                {
                    // another program's update of a shared index ends without a signal: looked at again
                    if (last.IsUpdating) wait.CancelAfter(UpdatingLookAgain);
                    try { await ch.Reader.ReadAsync(wait.Token); }
                    catch (OperationCanceledException) when (!ct.IsCancellationRequested) { }
                }
                last = Snapshot();
                await emit(last);
            }
        }
        catch (OperationCanceledException) { /* client left */ }
        catch (IOException) { /* client disconnected mid-stream */ }
        catch (Exception ex)
        {
            // A frame write can also fail as ObjectDisposedException (connection torn down
            // under us) or from serialization. Those are this subscriber's problem, not the
            // dispatcher's: letting them escape pushes an exception into the connection
            // handler for what is only a dead progress stream.
            _log(FtsIndexLogLevel.Debug, "FTS progress stream ended on an unexpected error", ex);
        }
        finally
        {
            lock (_progressSubs) _progressSubs.Remove(ch);
        }
    }
}

/// <summary>How serious a coordinator message is. Core does not know what a logger looks like,
/// so it says this much and lets the host map it.</summary>
public enum FtsIndexLogLevel
{
    Debug,
    Information,
    Warning,
    Error,
}
