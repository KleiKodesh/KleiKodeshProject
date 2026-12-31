using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.Settings;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>
/// Owns the LIFECYCLE of the local file index (<see cref="LocalFileIndex"/>, NTFS MFT + USN
/// journal, directory-walk fallback): build once on first use, publish build status, start the
/// live/periodic update loops, rebuild on a stale journal or a reindex, and shape search hits
/// into <see cref="LocateDocumentsResult"/>. Moved out of the service's LocalFileIndexService so
/// any host can run the same thing; the host supplies only a log sink.
///
/// One instance per host lifetime; dispose on shutdown. The index is thread-safe for reads;
/// the background build task holds the single writer lock.
/// </summary>
public sealed class LocalFileIndexCoordinator : IDisposable
{
    private readonly Action<LocalFileIndexLogLevel, string, Exception?> _log;

    public LocalFileIndexCoordinator(Action<LocalFileIndexLogLevel, string, Exception?> log)
    {
        _log = log ?? throw new ArgumentNullException(nameof(log));
    }

    // ── Index path ────────────────────────────────────────────────────────────

    /// <summary>
    /// The on-disk file index directory, and the excluded-folders list beside it:
    /// <see cref="LocalFileIndex.DefaultIndexPath"/>, i.e. "filesystemindex" beside this exe. For
    /// the installed service that is the KitveiHakodeshService folder under the install root,
    /// which the installer leaves alone on update.
    /// </summary>
    private static string IndexPath => LocalFileIndex.DefaultIndexPath;

    /// <summary>
    /// How often to rescan when there is no live USN watcher (i.e. not elevated).
    /// Bounds how stale search results can get; only used in that fallback case.
    ///
    /// Daily, matching Everything's no-NTFS "Folder Indexing" mode. A rescan is a full
    /// crawl of every indexed drive, so it is far too expensive to run frequently — and
    /// the pass is delta-based (existing entries are re-stamped, not re-analyzed), so a
    /// no-change rescan is much cheaper than the first build.
    /// </summary>
    private static readonly TimeSpan RescanInterval = LocalFileIndex.FullRescanInterval;

    // ── Excluded folders ──────────────────────────────────────────────────────
    // Storage AND filtering both live in Core's LocalFileIndexExcludedFolders. These are thin pass-throughs
    // — never re-implement the prefix test here. Read on every search (never cached) so an
    // edit takes effect immediately with no reindex.

    /// <summary>The user-defined excluded folder list, freshly read from disk.</summary>
    public List<string> GetExcludedFolders()
        => LocalFileIndexExcludedFolders.Load(IndexPath);

    /// <summary>
    /// What file search actually leaves out: the user's list PLUS the HebrewBooks folder, when one
    /// is designated (those books are searched directly on the HebrewBooks page, so a second copy
    /// of every PDF in the file results is noise). Never saved to the user's list - the settings
    /// dialog edits <see cref="GetExcludedFolders"/> only, and un-designating the folder brings
    /// its files back with no reindex.
    /// </summary>
    public List<string> GetSearchExcludedFolders()
    {
        List<string> excluded = GetExcludedFolders();
        string hebrewBooksFolder = AppSettingsRegistry.GetHebrewBooksLocalFolder();
        if (!string.IsNullOrWhiteSpace(hebrewBooksFolder)) excluded.Add(hebrewBooksFolder);
        return excluded;
    }

    /// <summary>Persist the excluded folder list. Takes effect on the next search.</summary>
    public void SetExcludedFolders(IEnumerable<string> folders)
        => LocalFileIndexExcludedFolders.Save(IndexPath, folders);

    // ── Index instance ────────────────────────────────────────────────────────

    private LocalFileIndex? _index;
    private readonly SemaphoreSlim _buildGate = new(1, 1);
    private Task<LocalFileIndex>? _buildTask;

    // The current build's "index opened" signal: searches wait on this, not on the build.
    private Task<LocalFileIndex>? _openedTask;

    // Bumped (under _useLock) by every new build and every Reindex, so a replaced build never
    // publishes itself.
    private int _generation;

    // Cancels the current build on shutdown (Dispose). Replaced with each new build, under _buildGate.
    private CancellationTokenSource? _buildCts;

    // Whether the current index already held files when it opened (a previous run's index).
    private volatile bool _indexHadFilesAtOpen;

    // Guards the hand-off between searches and an idle release: a search registers itself
    // on the CURRENT index under this lock, and ReleaseIdleResources detaches the index
    // under the same lock only when no search is registered. So a search never runs on an
    // index that is being disposed, and a release never disposes one in use.
    private readonly object _useLock = new();
    private int _activeSearches;

    // ── Build status ──────────────────────────────────────────────────────────

    /// <summary>
    /// The crawler's latest progress message. Written from the build thread, read from
    /// request threads, so it is volatile.
    /// <para>Detail ONLY: whether a build is running is answered by <c>_buildTask</c>, never
    /// by this field being non-null. Because a build can end without clearing it, and a new
    /// build can start before publishing anything, its null-ness does not track the build
    /// lifetime — treating it as a boolean is exactly the bug <see cref="GetIndexStatus"/>
    /// documents.</para>
    /// </summary>
    private volatile string? _buildStatusMessage;

    /// <summary>Why the last build attempt failed (exception message); null when it succeeded
    /// or a new attempt is running. Reported by <see cref="GetIndexStatus"/>.</summary>
    private volatile string? _lastBuildFailure;

    /// <summary>Estimated build progress 0-100 (see LocalFileIndex.Build); -1 when unknown
    /// or no build runs.</summary>
    private volatile int _buildProgressPercent = -1;

    /// <summary>Why the index last (re)built from scratch — a full crawl of a drive, or a
    /// reindex — and when; null while every start only caught up from the journal.</summary>
    public IndexBuildReason? LastBuildReason => _lastBuildReason;
    private volatile IndexBuildReason? _lastBuildReason;

    /// <summary>A reindex's reason, carried to the build that follows it.</summary>
    private string? _pendingBuildReason;

    /// <summary>
    /// Placeholder status for the window between a build being queued and the crawler
    /// emitting its first progress message. English and diagnostic, like every other
    /// message the crawler produces — the user-facing wording lives in the frontend,
    /// which treats <c>Message</c> as an optional detail, not as display text.
    /// </summary>
    private const string BuildStartingMessage = "Starting index build";

    /// <summary>
    /// Whether the index is currently being built, and the crawler's latest progress
    /// message if so. Cheap and non-blocking by design — the frontend polls it while a
    /// search is outstanding, so it must never wait on <see cref="_buildGate"/> or the
    /// build task itself.
    /// </summary>
    public LocalFileIndexStatusResult GetIndexStatus()
    {
        // Read the task ONCE: it can be replaced (by a reindex) or nulled (by a faulted
        // build being dropped) between reads, and a torn view here would be reported as a
        // state that never existed.
        var build = _buildTask;

        // An index that is open and already held files is searchable: a build running behind it
        // is a background job the user is not told about. Only an empty index (first build, or
        // a format reset) reports "building", since its searches find nothing yet.
        if (_index is not null && (build is null || build.IsCompleted || _indexHadFilesAtOpen))
            return new LocalFileIndexStatusResult { IsBuilding = false, BuildReason = _lastBuildReason };

        // The TASK is what says whether a build is running — not the progress message.
        // Deriving it from the message instead would strand the flag on when a build dies
        // before it can publish anything (the LocalFileIndex ctor can throw on a held write
        // lock), and would strand it off whenever an outgoing build's cleanup cleared a
        // message its successor had already posted.
        return new LocalFileIndexStatusResult
        {
            IsBuilding = build is not null && !build.IsCompleted,
            Message = _buildStatusMessage,
            BuildFailure = build is not null && !build.IsCompleted ? null : _lastBuildFailure,
            ProgressPercent = build is not null && !build.IsCompleted ? _buildProgressPercent : -1,
            BuildReason = _lastBuildReason,
        };
    }

    /// <summary>
    /// Ensures the index is open (searchable), then returns it; its build goes on in the background.
    /// The build is run once; subsequent calls return the already-open instance.
    /// Progress is published to <see cref="_buildStatusMessage"/> so a waiting caller can be
    /// told the index is being built rather than just watching a "searching" spinner.
    /// <para>The build is SHARED, so it deliberately carries no caller's cancellation token:
    /// whoever asks first must not be able to cancel the build every other client is waiting on
    /// by closing their tab. <paramref name="ct"/> cancels only this caller's WAIT. The index
    /// instance is owned by the build task, so an abandoned wait leaks nothing.</para>
    /// </summary>
    private async Task<LocalFileIndex> EnsureIndexAsync(CancellationToken ct)
    {
        while (true)
        {
            var current = _index;
            if (current is not null) return current;

            Task<LocalFileIndex> build;
            Task<LocalFileIndex> opened;
            await _buildGate.WaitAsync(ct);
            try
            {
                ObjectDisposedException.ThrowIf(_disposed, this);
                current = _index;
                if (current is not null) return current;
                // Run the (potentially slow) build on a thread-pool thread so we
                // don't block the host's async machinery.
                // Assigning the task is also what makes the status report "building": it covers
                // the build from the moment it is QUEUED, so a status poll landing before the
                // thread-pool actually starts it still sees a build in progress.
                if (_buildTask is null)
                {
                    var openedSource = new TaskCompletionSource<LocalFileIndex>(TaskCreationOptions.RunContinuationsAsynchronously);
                    int generation;
                    lock (_useLock) generation = ++_generation;
                    _openedTask = openedSource.Task;
                    var cts = new CancellationTokenSource();
                    _buildCts?.Dispose();
                    _buildCts = cts;
                    _buildTask = Task.Run(() => BuildIndex(generation, openedSource, cts.Token));
                }
                build = _buildTask;
                opened = _openedTask!;
            }
            finally
            {
                _buildGate.Release();
            }

            // The build is a BACKGROUND job: the caller waits only for the index to OPEN (its
            // previous contents on disk), never for the crawl. Searches during the build read
            // the snapshot from before it (see LocalFileIndex.Build).
            await Task.WhenAny(opened, build).WaitAsync(ct);
            if (opened.Status == TaskStatus.RanToCompletion)
            {
                var index = opened.Result;
                if (ReferenceEquals(_index, index)) return index;
                // Not (or no longer) the published index - a Reindex replaced it, or its build
                // failed. Loop: take the current one, or start a fresh attempt.
                if (build.IsCompleted) await DropFinishedBuildAsync(build);
                continue;
            }

            try
            {
                await build;
            }
            catch when (build.IsFaulted)
            {
                // The BUILD failed before the index opened. Drop the memo so a later search starts a
                // fresh attempt instead of replaying this exception for the rest of the process lifetime.
                await DropFinishedBuildAsync(build);
                throw;
            }
        }
    }

    /// <summary>Completes when the index is OPEN (its previous contents on disk), never for the crawl.
    /// Until then <see cref="GetIndexStatus"/> cannot tell a reopening index from a first build.
    /// An open that failed completes too: the search itself reports that failure.</summary>
    public async Task WaitUntilOpenedAsync(CancellationToken ct)
    {
        var opened = _openedTask;
        if (_index is not null || opened is null) return;
        try { await opened.WaitAsync(ct); }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception) { /* the failed open is the file search's own error */ }
    }

    /// <summary>Forgets a finished build that left no published index, so the next call starts again.</summary>
    private async Task DropFinishedBuildAsync(Task<LocalFileIndex> build)
    {
        await _buildGate.WaitAsync(CancellationToken.None);
        try
        {
            if (ReferenceEquals(_buildTask, build) && _index is null) _buildTask = null;
        }
        finally
        {
            _buildGate.Release();
        }
    }

    /// <summary>Opens the index, publishes it for searching at once, then builds it and starts
    /// the live/periodic update loops. Runs exactly once per index instance, memoized in
    /// <c>_buildTask</c>; <paramref name="generation"/> says whether a Reindex replaced it.</summary>
    private LocalFileIndex BuildIndex(int generation, TaskCompletionSource<LocalFileIndex> opened, CancellationToken ct)
    {
        _lastBuildFailure = null;
        LocalFileIndex index;
        try
        {
            index = new LocalFileIndex(IndexPath);
        }
        catch (Exception ex)
        {
            _lastBuildFailure = ex.Message;
            opened.TrySetException(ex);
            throw;
        }

        // Searchable from now on. Whether it already holds files decides if the status shows a
        // build at all: with a previous index the user never notices the background rebuild.
        bool hadFiles;
        try { hadFiles = index.Count() > 0; } catch { hadFiles = false; }
        lock (_useLock)
        {
            if (generation == _generation)
            {
                _indexHadFilesAtOpen = hadFiles;
                _index = index;
            }
        }
        opened.TrySetResult(index);

        try
        {
            BuildAndStartWatchers(index, ct);
        }
        catch (Exception ex)
        {
            // Cancelled on shutdown: not a failure.
            if (ex is not OperationCanceledException) _lastBuildFailure = ex.Message;
            // The index is already published and searches may be running on it, so a published
            // index is never disposed here: it stays searchable (without live updates), and the
            // failure is only logged. An index nobody holds is disposed, or its engine write lock
            // would be held for the process lifetime.
            bool published;
            lock (_useLock) published = ReferenceEquals(_index, index);
            if (published)
            {
                _log(LocalFileIndexLogLevel.Error, "[LocalFileIndex] Build/watcher start failed; index stays searchable", ex);
                return index;
            }
            try { index.Dispose(); } catch { /* best effort */ }
            throw;
        }

        // A Reindex replaced this instance while it was building: nobody uses it, dispose it
        // (it has its own watcher threads).
        bool orphaned;
        lock (_useLock) orphaned = generation != _generation && !ReferenceEquals(_index, index);
        if (orphaned) { try { index.Dispose(); } catch { /* best effort */ } }
        return index;
    }

    private LocalFileIndex BuildAndStartWatchers(LocalFileIndex index, CancellationToken ct)
    {
        // Publish the crawler's progress so GetIndexStatus can report "building" to the UI.
        // The flag was already raised by EnsureIndexAsync when it queued this build; here we
        // only refine it with real progress. Cleared in the finally: once the crawl is over
        // the caller is waiting on the watchers below, not on the index, and that wait is short.
        var crawlReasons = new List<string>();
        string? pending = Interlocked.Exchange(ref _pendingBuildReason, null);
        try
        {
            index.Build(
                msg =>
                {
                    _buildStatusMessage = msg;
                    _log(LocalFileIndexLogLevel.Debug, "[LocalFileIndex] " + msg, null);
                },
                ct,
                crawlReasons.Add,
                percent => _buildProgressPercent = percent);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // A failed crawl still leaves a usable (if incomplete) index — searches return
            // whatever was written. Only the failures below are fatal to the instance.
            _log(LocalFileIndexLogLevel.Error, "[LocalFileIndex] Index build failed", ex);
        }
        finally
        {
            _buildStatusMessage = null;
            _buildProgressPercent = -1;
            if (pending != null || crawlReasons.Count > 0)
            {
                string reason = pending ?? "full crawl — " + string.Join("; ", crawlReasons);
                _lastBuildReason = IndexBuildReason.Now(reason);
                _log(LocalFileIndexLogLevel.Information, "[LocalFileIndex] index built: " + reason, null);
            }
        }

        // Start the live USN journal update loop now that the initial build is done.
        // One background thread per NTFS drive, each blocked in kernel-wait — zero CPU.
        // When the journal cursor goes stale (very rare — requires the NTFS journal to
        // be recreated), the callback triggers a full rebuild automatically.
        index.StartLiveUpdates(CancellationToken.None, (message, ex) =>
        {
            if (ex != null)
                _log(LocalFileIndexLogLevel.Warning, "[LocalFileIndex] " + message, ex);
            else
                _log(LocalFileIndexLogLevel.Information, "[LocalFileIndex] " + message + " — triggering rebuild", null);

            // Reset and rebuild: dispose the stale index, clear state, kick off a fresh build.
            _ = Task.Run(async () =>
            {
                try { await ReindexAsync(CancellationToken.None, "live update failed: " + message, fullCrawl: false); }
                catch (Exception rebuildEx)
                {
                    _log(LocalFileIndexLogLevel.Error, "[LocalFileIndex] Rebuild after live-update failure failed", rebuildEx);
                }
            });
        });

        // When we're not elevated the USN watcher can't start, and without it the
        // index is frozen at build time — it never sees files the user adds, deletes,
        // or renames. Reading the USN journal needs a raw volume handle, which is
        // admin-only by design, so there is no unprivileged substitute; the only
        // mitigation is to rescan periodically and bound how stale the index can get.
        // (Same approach Everything uses for its no-NTFS "Folder Indexing" mode.)
        // No-ops entirely when every drive has a live watcher.
        index.StartPeriodicRescan(
            RescanInterval,
            CancellationToken.None,
            message => _log(LocalFileIndexLogLevel.Information, "[LocalFileIndex] " + message, null),
            (message, ex) => _log(LocalFileIndexLogLevel.Error, "[LocalFileIndex] " + message, ex));

        return index;
    }

    // ── Public API ────────────────────────────────────────────────────────────

    private readonly LocalFileSearchTypingSession _typingSession = new();

    public Task<LocateDocumentsResult> LocateAsync(string query, int max, CancellationToken ct)
        => LocateAsync(query, offset: 0, max, sort: null, ct, keepForWindows: false);

    // The last search's every match, ordered (see LocateAsync): the page asks for its rows a
    // window at a time, so only the first search of a query runs the engine.
    private readonly object _lastMatchesGate = new();
    private object? _lastMatchesIndex;
    private string? _lastMatchesKey;
    private List<PathEntry>? _lastMatches;
    private int _lastMatchesTotal;

    /// <summary>
    /// Rows <paramref name="offset"/>.. (up to <paramref name="max"/>) of the files matching
    /// <paramref name="query"/>, ordered by <paramref name="sort"/> (null / "relevance" = the
    /// index's ranking; "fileName", "fullPath", "date" newest first, "fileType"), and the FULL
    /// match count. Every match is matched and ordered; only the asked rows are shaped and sent,
    /// so a one-letter query answers as fast as a long one. The ordered matches of the last
    /// query stay for its next windows (a new query or sort replaces them). <paramref name="types"/>: only files with these
    /// extensions (".pdf"); none given = all. <paramref name="folder"/>: only files anywhere under it.
    /// </summary>
    public Task<LocateDocumentsResult> LocateAsync(string query, int offset, int max, string? sort, CancellationToken ct, IReadOnlyList<string>? types = null, string? folder = null)
        => LocateAsync(query, offset, max, sort, ct, keepForWindows: true, types, folder);

    // keepForWindows false: a one-shot caller (the quick search) leaves the file page's kept matches alone.
    private async Task<LocateDocumentsResult> LocateAsync(string query, int offset, int max, string? sort, CancellationToken ct, bool keepForWindows, IReadOnlyList<string>? types = null, string? folder = null)
    {
        if (string.IsNullOrWhiteSpace(query))
            return new LocateDocumentsResult();

        var index = await AcquireIndexAsync(ct);
        bool narrowed = types is { Count: > 0 };
        string key = (sort ?? "relevance") + "\n" + (narrowed ? string.Join(",", types!) : "") + "\n" + folder + "\n" + query;
        string[]? folders = string.IsNullOrEmpty(folder) ? null : [folder];
        List<PathEntry>? entries = null;
        int total = 0;
        lock (_lastMatchesGate)
        {
            // Offset 0 is a new search (the index may have changed since): always searched afresh.
            if (offset > 0 && ReferenceEquals(_lastMatchesIndex, index) && _lastMatchesKey == key)
            {
                entries = _lastMatches;
                total = _lastMatchesTotal;
            }
        }
        // A window of the last search: the index's own reference is enough, no search runs.
        if (entries != null) lock (_useLock) _activeSearches--;
        else
        {
            // A new relevance search wants its first window only: the index picks the best rows
            // without ordering every match (a bounded heap). A further window orders them all, once.
            bool firstWindowOnly = offset == 0 && !narrowed && sort is null or "relevance" && max < int.MaxValue;
            List<string> excludedFolders = GetSearchExcludedFolders();
            // Searched on purpose, from inside it: that exclusion does not count.
            if (folders != null) excludedFolders = excludedFolders.FindAll(one => !LocalFileIndex.FolderPrefix(folder!).StartsWith(LocalFileIndex.FolderPrefix(one), StringComparison.Ordinal));
            try
            {
                // Typing more of the last query: search only its few matches (see LocalFileSearchTypingSession),
                // all of them, and drop the excluded ones after.
                // One folder's search is not of it: the index reads only that folder's files.
                var candidates = folders != null ? null : _typingSession.CandidatesFor(index, query);
                if (candidates != null)
                {
                    entries = index.SearchWithin(query, candidates, int.MaxValue, out total);
                    _typingSession.Remember(index, query, entries);
                    entries = LocalFileIndexExcludedFolders.Filter(entries, excludedFolders, ref total);
                }
                else
                {
                    // Exclusions inside the query: a first window is full and the total exclusion-free.
                    entries = index.SearchUnderFolders(query, drive: null, folders!, excludedFolders,
                        firstWindowOnly ? max : int.MaxValue, out total);
                    // A few more matches than the window: take them all, so typing on narrows to them.
                    if (folders == null && entries.Count < total && total <= LocalFileSearchTypingSession.MaxCandidates)
                        entries = index.SearchUnderFolders(query, drive: null, folders: null!, excludedFolders, int.MaxValue, out total);
                    if (folders == null && entries.Count == total) _typingSession.Remember(index, query, entries);
                }
            }
            finally
            {
                lock (_useLock) _activeSearches--;
            }

            // the user-space folders on removable (and other non-shared) drives: their own per-volume indexes, while connected
            if (Volumes.AnyOpen)
            {
                var onVolumes = Volumes.Search(query, firstWindowOnly && folders == null ? max : 0, out int volumeTotal);
                if (folders != null)
                {
                    string under = LocalFileIndex.FolderPrefix(folder!);
                    onVolumes = onVolumes.FindAll(e => e.Path?.StartsWith(under, StringComparison.OrdinalIgnoreCase) == true);
                    volumeTotal = onVolumes.Count;
                }
                if (onVolumes.Count > 0) entries = MergeRanked(query, entries, onVolumes);
                total += volumeTotal;
            }
            // The index has no field for the type: the matches are gone over, in a list of their own (the typing session keeps the whole one).
            if (narrowed)
            {
                entries = entries.FindAll(e => types!.Any(type => e.Path?.EndsWith(type, StringComparison.OrdinalIgnoreCase) == true));
                total = entries.Count;
            }
            SortEntries(entries, sort);
            if (keepForWindows && entries.Count == total) lock (_lastMatchesGate)
            {
                _lastMatchesIndex = index;
                _lastMatchesKey = key;
                _lastMatches = entries;
                _lastMatchesTotal = total;
            }
        }

        var result = new LocateDocumentsResult { Total = total };
        int from = Math.Clamp(offset, 0, entries.Count);
        int count = (int)Math.Min((long)max, entries.Count - from);
        for (int at = from; at < from + count; at++)
        {
            ct.ThrowIfCancellationRequested();
            var entry = entries[at];

            // LocalFileIndex stores paths lower-cased; preserve that for display.
            string path = entry.Path ?? "";
            if (string.IsNullOrEmpty(path)) continue;

            int lastSep = Math.Max(path.LastIndexOf('\\'), path.LastIndexOf('/'));
            string fileName  = lastSep >= 0 ? path[(lastSep + 1)..] : path;
            string directory = lastSep >= 0 ? path[..lastSep] : "";

            long modified;
            if (!long.TryParse(entry.DateMs, out modified) || modified == 0)
            {
                try { modified = new DateTimeOffset(File.GetLastWriteTimeUtc(path)).ToUnixTimeMilliseconds(); }
                catch { modified = 0; }
            }

            result.Results.Add(new FileHit
            {
                FileName     = fileName,
                Path         = directory,
                ModifiedDate = modified,
                AddinName    = entry.AddinName,
                DisplayName  = ToratEmet.ToratEmetNames.FileTitle(path) ?? "",
                DisplayFolder = ToratEmet.ToratEmetNames.DisplayFolder(directory),
            });
        }

        if (result.Total <= 0) result.Total = result.Results.Count;
        return result;
    }

    /// <summary>Two lists each in the index's ranking order, merged into one in that order (keys, then the path).</summary>
    private static List<PathEntry> MergeRanked(string query, List<PathEntry> a, List<PathEntry> b)
    {
        var tokens = SeforimDbCatalog.SeforimDbCatalogTextNormalizer.TokenizeQuery(query);
        bool proximity = tokens.Sum(t => t.RankingWords.Length) >= 2;
        int Compare(PathEntry x, PathEntry y)
        {
            int c = SeforimDbCatalog.SeforimDbCatalogRankingKeys.Compare(x.Keys, y.Keys, proximity);
            return c != 0 ? c : string.Compare(x.Path, y.Path, StringComparison.OrdinalIgnoreCase);
        }
        b.Sort(Compare);
        var merged = new List<PathEntry>(a.Count + b.Count);
        int i = 0, j = 0;
        while (i < a.Count || j < b.Count)
            merged.Add(j >= b.Count || (i < a.Count && Compare(a[i], b[j]) <= 0) ? a[i++] : b[j++]);
        return merged;
    }

    /// <summary>The page's sort orders (relevance keeps the index's order). Stable: ties keep relevance order.</summary>
    private static void SortEntries(List<PathEntry> entries, string? sort)
    {
        static string NameOf(string path) => path[(Math.Max(path.LastIndexOf('\\'), path.LastIndexOf('/')) + 1)..];
        static string ExtensionOf(string path)
        {
            string name = NameOf(path);
            int dot = name.LastIndexOf('.');
            return dot >= 0 ? name[(dot + 1)..] : "";
        }
        static long DateOf(PathEntry e) => long.TryParse(e.DateMs, out long ms) ? ms : 0;

        Comparison<PathEntry>? compare = sort switch
        {
            "fileName" => (a, b) => string.Compare(NameOf(a.Path ?? ""), NameOf(b.Path ?? ""), StringComparison.OrdinalIgnoreCase),
            "fullPath" => (a, b) => string.Compare(a.Path, b.Path, StringComparison.OrdinalIgnoreCase),
            "date" => (a, b) => DateOf(b).CompareTo(DateOf(a)),
            "fileType" => (a, b) =>
            {
                int c = string.Compare(ExtensionOf(a.Path ?? ""), ExtensionOf(b.Path ?? ""), StringComparison.OrdinalIgnoreCase);
                return c != 0 ? c : string.Compare(NameOf(a.Path ?? ""), NameOf(b.Path ?? ""), StringComparison.OrdinalIgnoreCase);
            },
            _ => null,
        };
        if (compare == null) return;
        // List.Sort is unstable: the relevance position breaks ties.
        var rank = new Dictionary<PathEntry, int>(entries.Count, ReferenceEqualityComparer.Instance);
        for (int i = 0; i < entries.Count; i++) rank[entries[i]] = i;
        entries.Sort((a, b) => { int c = compare(a, b); return c != 0 ? c : rank[a].CompareTo(rank[b]); });
    }

    /// <summary>
    /// <see cref="LocateAsync"/>'s match set scoped to files under any of
    /// <paramref name="folders"/> (an index-level prefix filter), with the user's excluded
    /// folders applied in the query. Matching and ordering are uncapped; only the ordered
    /// top <see cref="LocalFileIndex.MaterializeCap"/> entries come back (see
    /// <see cref="LocalFileIndex.SearchUnderFolders"/>) and the caller re-ranks them. Like
    /// LocateAsync, waits for the first build when the index is not built yet.
    /// </summary>
    public async Task<List<PathEntry>> SearchUnderFoldersAsync(
        string query, IReadOnlyCollection<string> folders, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(query) || folders.Count == 0) return [];

        var index = await AcquireIndexAsync(ct);
        int total;
        List<PathEntry> entries;
        List<string> excludedFolders = GetSearchExcludedFolders();
        try
        {
            entries = index.SearchUnderFolders(query, drive: null, folders, excludedFolders, limit: 0, total: out total);
        }
        finally
        {
            lock (_useLock) _activeSearches--;
        }
        return LocalFileIndexExcludedFolders.Filter(entries, excludedFolders, ref total);
    }

    /// <summary>Of these subfolders, the ones that surely hold no file the app opens (<see cref="LocalFileIndex.FoldersWithoutFiles"/>). Waits for the index to open.</summary>
    public async Task<List<string>> FoldersWithoutFilesAsync(string folder, IReadOnlyList<string> names, CancellationToken ct)
    {
        var index = await AcquireIndexAsync(ct);
        try { return index.FoldersWithoutFiles(folder, names); }
        finally { lock (_useLock) _activeSearches--; }
    }

    /// <summary>
    /// Opens (or reopens, after an idle release) the index and registers one search on it.
    /// The caller MUST decrement <c>_activeSearches</c> under <c>_useLock</c> when done.
    /// Loops if an idle release detached the index between the open and the registration.
    /// </summary>
    private async Task<LocalFileIndex> AcquireIndexAsync(CancellationToken ct)
    {
        while (true)
        {
            var index = await EnsureIndexAsync(ct);
            lock (_useLock)
            {
                if (ReferenceEquals(_index, index))
                {
                    _activeSearches++;
                    return index;
                }
            }
            // Released (or reindexed) in between — open the current one instead.
        }
    }

    // ── Idle release ──────────────────────────────────────────────────────────

    /// <summary>
    /// True while the index is being built, a search is running on it, or a live USN delta /
    /// periodic rescan is writing it. The host's idle trimmer must not release it then.
    /// </summary>
    public bool IsBusy
    {
        get
        {
            var build = _buildTask;
            if (build is not null && !build.IsCompleted) return true;
            if (Volatile.Read(ref _activeSearches) > 0) return true;
            return _index?.IsWriting == true;
        }
    }

    /// <summary>What the local-file index keeps resident right now (diagnostics).</summary>
    public string DescribeResidentState() => _index is null ? "closed" : "open (writer + reader + live watchers)";

    /// <summary>
    /// Idle memory release: closes the engine writer + reader (segment term indexes, stored-field
    /// buffers, the writer's RAM buffer) and stops the live USN watcher threads. Returns true if
    /// an index was released.
    ///
    /// Reload: the next search goes through <see cref="EnsureIndexAsync"/>, which reopens the
    /// index and runs <see cref="LocalFileIndex.Build"/>. Build reads the per-drive USN cursor
    /// files the live threads saved after every applied delta, so it applies exactly the file
    /// changes made while the index was closed (or does a full rebuild of a drive whose journal
    /// wrapped/was recreated), then restarts the live watchers. No change is lost.
    ///
    /// Skipped (returns false) when busy (see <see cref="IsBusy"/>), or when some drive has no
    /// live USN watcher (unelevated run): there the cursor cannot be read, so reopening would
    /// mean a full drive crawl on the next search — far worse than the memory it saves.
    /// Thread safety: takes the build gate without waiting (skip if a build/reindex holds it),
    /// then detaches the index under <c>_useLock</c> only when no search is registered.
    /// </summary>
    public bool ReleaseIdleResources()
    {
        if (!_buildGate.Wait(0)) return false;
        LocalFileIndex? detached;
        try
        {
            var build = _buildTask;
            if (build is not null && !build.IsCompleted) return false;

            lock (_useLock)
            {
                var index = _index;
                if (index is null || _activeSearches > 0 || index.IsWriting || index.HasUnwatchedDrives)
                    return false;
                detached = index;
                _index = null;
                _buildTask = null;
                _buildIsFullCrawl = false;
            }

            // Disposed while still holding the build gate, so a concurrent search's rebuild
            // cannot open a new writer before this one has released the engine write lock.
            detached.Dispose();
        }
        finally
        {
            _buildGate.Release();
        }

        _log(LocalFileIndexLogLevel.Debug, "[LocalFileIndex] Released idle index (reopens on next search)", null);
        return true;
    }

    /// <summary>
    /// The user's reset: crawl every drive in full, whatever the saved journal cursors say. Fire-and-forget — the crawl
    /// runs in the background; searches meanwhile see the files indexed before.
    /// </summary>
    public Task ReindexAsync(CancellationToken ct) => ReindexAsync(ct, "reindex requested", fullCrawl: true);

    // A reset asked for while a journal catch-up was running: it starts when that build ends.
    private int _fullCrawlQueued;

    // The current build crawls everything from the start (a reset's build). Under _buildGate.
    private bool _buildIsFullCrawl;

    private volatile bool _disposed;

    /// <summary>Reopens the index and reruns its build in the background: a journal catch-up per drive (a full crawl where
    /// that is impossible), or always a full crawl when <paramref name="fullCrawl"/>.</summary>
    /// <param name="reason">Why, for the log and the status (<see cref="LastBuildReason"/>).</param>
    private async Task ReindexAsync(CancellationToken ct, string reason, bool fullCrawl)
    {
        // Dispose the current index so the writer lock is released, then rebuild.
        await _buildGate.WaitAsync(ct);
        try
        {
            if (_disposed) return;
            var oldBuild = _buildTask;
            bool buildRunning = oldBuild is not null && !oldBuild.IsCompleted;

            // A build already runs: a catch-up is what it does, so that request is dropped. Never cancelling and
            // restarting also means repeated triggers cannot loop. A reset is dropped only when that build crawls
            // everything from the start (a reset's); otherwise it runs once, after it.
            if (buildRunning)
            {
                if (fullCrawl && !_buildIsFullCrawl)
                {
                    if (Interlocked.Exchange(ref _fullCrawlQueued, 1) == 0)
                        _ = RunQueuedFullCrawlAsync(oldBuild!, reason);
                    return;
                }
                _log(LocalFileIndexLogLevel.Information, "[LocalFileIndex] build already running - reindex request ignored: " + reason, null);
                return;
            }

            Volatile.Write(ref _pendingBuildReason, reason);

            // Under _useLock so a search registering itself sees the index gone (it then
            // reopens) rather than racing the dispose.
            LocalFileIndex? old;
            lock (_useLock) { old = _index; _index = null; _generation++; }
            old?.Dispose();
            _buildTask = null;
            _buildIsFullCrawl = false;
            if (fullCrawl)
            {
                LocalFileIndex.RequireFullCrawl(IndexPath);
                _buildIsFullCrawl = true;
            }
            // Stale the moment the index it described is gone. The rebuild republishes as
            // it crawls; until then the status carries no detail, only "building".
            _buildStatusMessage = null;
        }
        finally
        {
            _buildGate.Release();
        }

        // Kick off a fresh build in the background. Fire-and-forget, but never unobserved:
        // a rebuild that fails here would otherwise leave no index and say nothing.
        _ = Task.Run(async () =>
        {
            try { await EnsureIndexAsync(CancellationToken.None); }
            catch (Exception ex) { _log(LocalFileIndexLogLevel.Error, "[LocalFileIndex] Rebuild after reindex failed", ex); }
        });
    }

    private async Task RunQueuedFullCrawlAsync(Task runningBuild, string reason)
    {
        try { await runningBuild; } catch { /* reported by the build itself */ }
        Volatile.Write(ref _fullCrawlQueued, 0);
        try { await ReindexAsync(CancellationToken.None, reason, fullCrawl: true); }
        catch (ObjectDisposedException) { /* shut down meanwhile */ }
        catch (Exception ex) { _log(LocalFileIndexLogLevel.Error, "[LocalFileIndex] Queued reset failed", ex); }
    }

    /// <summary>A crawled index is on disk (see <see cref="LocalFileIndex.IsBuilt"/>).</summary>
    public bool IsBuiltOnDisk => LocalFileIndex.IsBuilt(IndexPath);

    /// <summary>
    /// Fire-and-forget warm-up: open the index and start the build so the first
    /// real query is fast. Errors are swallowed — it's a best-effort hint.
    /// </summary>
    public void Warmup()
    {
        _ = Task.Run(async () =>
        {
            try { await EnsureIndexAsync(CancellationToken.None); }
            catch (Exception ex)
            {
                _log(LocalFileIndexLogLevel.Debug, "[LocalFileIndex] Warmup failed (non-fatal)", ex);
            }
        });
    }

    /// <summary>The per-volume indexes of user-space folders on drives this index does not crawl (removable drives...).</summary>
    public LocalVolumeFileIndexes Volumes { get; } = new();

    public void Dispose()
    {
        // First: a queued reset wakes when the build below is cancelled, and must not open the index again.
        _disposed = true;
        Volumes.Dispose();
        try { _buildCts?.Cancel(); } catch (ObjectDisposedException) { }
        // Let a running build reach its next cancellation check before the writer is closed
        // under it. Bounded: one drive's write does not check the token, and shutdown must not hang.
        try { _buildTask?.Wait(TimeSpan.FromSeconds(5)); } catch { /* cancelled or failed */ }
        _index?.Dispose();
        _index = null;
        _buildGate.Dispose();
        _typingSession.Dispose();
    }
}

/// <summary>How serious a coordinator message is; the host maps it to its logger.</summary>
public enum LocalFileIndexLogLevel
{
    Debug,
    Information,
    Warning,
    Error,
}
