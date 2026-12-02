using System.Collections.Concurrent;
using KitveiHakodesh.Core.Common;
using SeforimSearch.Engine;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// The user's folder indexes (the indexed full-text search of computer folders): ONE engine user index per folder the user added,
/// under <see cref="UserSpaceFolderIndexPaths.IndexesRoot"/>, searched together as one search.
/// <list type="bullet">
/// <item><b>Open first.</b> Every index is opened before any is written (<see cref="Start"/>): the engine keeps documents' internal
/// numbers unique only across the indexes open in the process.</item>
/// <item><b>Nested folders.</b> A folder inside an indexed folder reuses that index (the search filters by path prefix). A folder
/// added AROUND indexed folders gets its own index without their files (they stay in theirs); removing an inner one makes the outer
/// list its folder again so those files move in.</item>
/// <item><b>Kept current.</b> On start and on each search (queued, never waited for), each index takes in only the files that changed (USN journal / size and
/// write time, <see cref="UserSpaceFolderIndexPass"/>).</item>
/// <item><b>Background.</b> Passes run one at a time on one below-normal thread (the engine's OS background mode inside); progress
/// streams to the page (<see cref="StreamStatusAsync"/>); removing a folder cancels its pass and deletes its whole directory.</item>
/// <item><b>PDFs.</b> A pass lists new and changed PDFs as waiting; after it their page texts are extracted in the background with the
/// app's pdf.js (<see cref="UserSpaceFolderIndexPdfText"/>).</item>
/// </list>
/// </summary>
public sealed class UserSpaceFolderIndexes : IDisposable
{
    private readonly object _gate = new();
    private readonly List<UserSpaceFolderIndexEntry> _entries = new();
    /// <summary>Index directories that could not be opened: shown as failed, removable.</summary>
    private readonly List<(string Folder, string Directory, string Error)> _unopenable = new();
    private readonly SemaphoreSlim _membershipGate = new(1, 1);
    /// <summary>One search at a time: a search attaches its set's indexes to its lead index, which a second set would replace.</summary>
    private readonly SemaphoreSlim _searchGate = new(1, 1);
    /// <summary>The last search, kept for the snippets of the rows the page shows (closed under the search gate by the next search,
    /// a removal and the shutdown).</summary>
    private UserSpaceFolderIndexSearch.Live? _live;
    private readonly BlockingCollection<UserSpaceFolderIndexEntry> _passQueue = new();
    private readonly CancellationTokenSource _shutdown = new();
    private readonly List<System.Threading.Channels.Channel<bool>> _statusSubscribers = new();
    private Task? _opening;
    private Thread? _passThread;
    private readonly UserSpaceFolderIndexPdfText _pdfText;
    private int _disposed;

    public UserSpaceFolderIndexes() => _pdfText = new UserSpaceFolderIndexPdfText(NotifyStatus);

    /// <summary>Opens every folder index (in the background) and then brings each one up to date. Idempotent; every other call
    /// waits for the opening first.</summary>
    public void Start()
    {
        lock (_gate)
        {
            if (_opening is not null) return;
            _opening = Task.Run(OpenAllAndQueuePasses);
            _passThread = new Thread(RunPasses) { IsBackground = true, Priority = ThreadPriority.BelowNormal, Name = "UserSpace folder indexes" };
            _passThread.Start();
        }
    }

    private Task Opened()
    {
        Start();
        return _opening!;
    }

    private void OpenAllAndQueuePasses()
    {
        string root = UserSpaceFolderIndexPaths.IndexesRoot;
        if (Directory.Exists(root))
        {
            foreach (string directory in Directory.EnumerateDirectories(root))
            {
                UserSpaceFolderIndexMeta? meta;
                try { meta = UserSpaceFolderIndexMeta.TryRead(directory); }
                catch (Exception exception)
                {
                    HandledErrorLog.Report($"Folder index: could not read the meta file in {directory}", exception);
                    lock (_gate) _unopenable.Add(("", directory, exception.ToString()));
                    continue;
                }
                if (meta is null)
                {
                    // the meta file is written right after the engine index is created: a directory without one is an add that crashed
                    DeleteDirectoryReporting(directory);
                    continue;
                }
                try
                {
                    SeforimUserIndex engine = SeforimUserIndex.Open(UserSpaceFolderIndexPaths.EngineDirectory(directory));
                    var entry = new UserSpaceFolderIndexEntry(meta.Folder, directory, engine, meta);
                    lock (entry.State) entry.State.Documents = engine.Index.Documents().Count;
                    lock (_gate) _entries.Add(entry);
                }
                catch (Exception exception)
                {
                    HandledErrorLog.Report($"Folder index: could not open the index of {meta.Folder} ({directory})", exception);
                    lock (_gate) _unopenable.Add((meta.Folder, directory, exception.ToString()));
                }
            }
        }
        foreach (UserSpaceFolderIndexEntry entry in Entries()) QueuePass(entry);
        NotifyStatus();
    }

    private List<UserSpaceFolderIndexEntry> Entries()
    {
        lock (_gate) return _entries.ToList();
    }

    // ── folders ────────────────────────────────────────────────────────────

    /// <summary>Indexes <paramref name="folder"/>: a new index (built in the background), or the indexed folder that already holds it.</summary>
    public async Task<UserSpaceFolderIndexAddResult> AddFolderAsync(string folder)
    {
        await Opened().ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(folder) || !Path.IsPathRooted(folder) || !Directory.Exists(folder))
            throw new DirectoryNotFoundException($"Not a folder on this computer: {folder}");
        string real = UserSpaceFolderIndexPaths.RealCasing(folder);
        await _membershipGate.WaitAsync().ConfigureAwait(false);
        try
        {
            UserSpaceFolderIndexEntry? holder = Entries().Where(e => UserSpaceFolderIndexPaths.IsSameOrUnder(real, e.Folder)).MaxBy(e => e.Folder.Length);
            if (holder is not null) return new UserSpaceFolderIndexAddResult { Folder = real, IndexFolder = holder.Folder };
            lock (_gate)
                if (_unopenable.Any(u => string.Equals(u.Folder, real, StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException($"The index of {real} could not be opened; remove it first (see the earlier error).");

            string directory = UserSpaceFolderIndexPaths.DirectoryOf(real);
            if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true);   // a leftover no meta file claims
            SeforimUserIndex engine = SeforimUserIndex.Create(UserSpaceFolderIndexPaths.EngineDirectory(directory));
            var meta = new UserSpaceFolderIndexMeta { Folder = real };
            try { meta.Write(directory); }
            catch
            {
                engine.Dispose();
                DeleteDirectoryReporting(directory);
                throw;
            }
            var entry = new UserSpaceFolderIndexEntry(real, directory, engine, meta);
            lock (_gate) _entries.Add(entry);
            QueuePass(entry);
            NotifyStatus();
            return new UserSpaceFolderIndexAddResult { Folder = real, IndexFolder = real, Created = true };
        }
        finally { _membershipGate.Release(); }
    }

    /// <summary>Removes the folder's own index: its pass is cancelled, the index closed and its whole directory deleted (the
    /// result names what could not be deleted). An indexed folder around it lists its folder again to take its files in.</summary>
    public async Task<UserSpaceFolderIndexRemoveResult> RemoveFolderAsync(string folder)
    {
        await Opened().ConfigureAwait(false);
        string real = UserSpaceFolderIndexPaths.RealCasing(folder);
        await _membershipGate.WaitAsync().ConfigureAwait(false);
        try
        {
            UserSpaceFolderIndexEntry? entry;
            lock (_gate)
            {
                entry = _entries.FirstOrDefault(e => string.Equals(e.Folder, real, StringComparison.OrdinalIgnoreCase));
                if (entry is null)
                {
                    int broken = _unopenable.FindIndex(u => string.Equals(u.Folder, real, StringComparison.OrdinalIgnoreCase));
                    if (broken < 0) return new UserSpaceFolderIndexRemoveResult();
                    string brokenDirectory = _unopenable[broken].Directory;
                    _unopenable.RemoveAt(broken);
                    return new UserSpaceFolderIndexRemoveResult { Removed = true, Directory = brokenDirectory, DeleteError = DeleteDirectoryReporting(brokenDirectory) };
                }
                _entries.Remove(entry);
            }
            entry.IsRemoved = true;
            entry.Cancellation.Cancel();
            _pdfText.CancelFor(entry);
            await entry.WriteGate.WaitAsync().ConfigureAwait(false);   // its pass (or PDF put) has stopped
            await _searchGate.WaitAsync().ConfigureAwait(false);      // no search reads it now
            try
            {
                CloseLive();
                foreach (UserSpaceFolderIndexEntry other in Entries()) other.Engine.Index.AttachUserIndexes(Array.Empty<SeforimUserIndex>());
                entry.Engine.Index.AttachUserIndexes(Array.Empty<SeforimUserIndex>());
                entry.Engine.Dispose();
            }
            finally { _searchGate.Release(); }
            string error = DeleteDirectoryReporting(entry.Directory);

            foreach (UserSpaceFolderIndexEntry outer in Entries().Where(e => UserSpaceFolderIndexPaths.IsSameOrUnder(entry.Folder, e.Folder)))
            {
                // its next pass lists the whole folder (the removed folder's files are not in it yet); not set here: a pass of it
                // running now would overwrite the marker when it ends
                Interlocked.Exchange(ref outer.RelistRequested, 1);
                QueuePass(outer);
            }
            NotifyStatus();
            return new UserSpaceFolderIndexRemoveResult { Removed = true, Directory = entry.Directory, DeleteError = error };
        }
        finally { _membershipGate.Release(); }
    }

    /// <summary>Deletes a directory tree; a file still held a moment is tried again. Returns "" or the full error (also reported).</summary>
    private static string DeleteDirectoryReporting(string directory)
    {
        Exception? last = null;
        for (int attempt = 0; attempt < 5 && Directory.Exists(directory); attempt++)
        {
            try { Directory.Delete(directory, recursive: true); return ""; }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                last = exception;
                Thread.Sleep(200);
            }
        }
        if (last is null || !Directory.Exists(directory)) return "";
        HandledErrorLog.Report($"Folder index: could not delete {directory}; files are left there", last);
        return last.ToString();
    }

    // ── passes ─────────────────────────────────────────────────────────────

    private void QueuePass(UserSpaceFolderIndexEntry entry)
    {
        lock (entry.State)
        {
            if (entry.State.Phase == "queued") return;
            if (entry.State.Phase != "building") entry.State.Phase = "queued";
        }
        try { _passQueue.Add(entry); }
        catch (InvalidOperationException) when (_passQueue.IsAddingCompleted) { }   // shutting down: the next start passes it
    }

    private void RunPasses()
    {
        try
        {
            foreach (UserSpaceFolderIndexEntry entry in _passQueue.GetConsumingEnumerable(_shutdown.Token))
            {
                if (entry.IsRemoved) continue;
                try { entry.WriteGate.Wait(entry.Cancellation.Token); }
                catch (OperationCanceledException) { continue; }
                try { RunPassHoldingGate(entry); }
                finally { entry.WriteGate.Release(); }
            }
        }
        catch (OperationCanceledException) { }
    }

    /// <summary>One pass on <paramref name="entry"/>; the caller holds its write gate.</summary>
    private void RunPassHoldingGate(UserSpaceFolderIndexEntry entry)
    {
        lock (entry.State)
        {
            entry.State.Phase = "building";
            entry.State.FilesChecked = 0; entry.State.FilesToCheck = -1; entry.State.FilesIndexed = 0; entry.State.FilesFailed = 0;
            entry.State.Error = "";
        }
        NotifyStatus();
        using var token = CancellationTokenSource.CreateLinkedTokenSource(entry.Cancellation.Token, _shutdown.Token);
        try
        {
            List<string> inner = Entries().Where(e => e != entry && UserSpaceFolderIndexPaths.IsSameOrUnder(e.Folder, entry.Folder)).Select(e => e.Folder).ToList();
            UserSpaceFolderIndexPass.Run(entry, inner, NotifyStatus, token.Token);
            lock (entry.State) entry.State.Phase = "ready";
            _pdfText.QueueWaiting(entry);
        }
        catch (OperationCanceledException)
        {
            lock (entry.State) entry.State.Phase = "ready";   // stopped (removed or shutting down): what was committed stays
        }
        catch (Exception exception)
        {
            lock (entry.State) { entry.State.Phase = "failed"; entry.State.Error = exception.ToString(); }
            HandledErrorLog.Report($"Folder index {entry.Folder}: the pass over the folder failed", exception);
        }
        NotifyStatus();
    }

    // ── search ─────────────────────────────────────────────────────────────

    /// <summary>
    /// Searches the indexes holding <paramref name="folders"/> as ONE search, filtered to those folders, streaming frames of located
    /// hits in arrival order until a frame with Done. The search starts at once on the indexes as they are; each index involved
    /// takes in its changed files in the background queue meanwhile (a hit in a file changed since its pass is counted unreadable).
    /// </summary>
    public async Task SearchAsync(UserSpaceFolderIndexSearchOptions options, IReadOnlyList<string> folders,
        Func<UserSpaceFolderIndexSearchFrame, Task> emit, CancellationToken token)
    {
        await Opened().ConfigureAwait(false);
        (List<UserSpaceFolderIndexEntry> involved, List<string> prefixes, List<string> notIndexed) = Involved(folders);
        if (involved.Count == 0)
        {
            await emit(new UserSpaceFolderIndexSearchFrame { Done = true, NotIndexedFolders = notIndexed }).ConfigureAwait(false);
            return;
        }

        QueueUpdatesForSearch(involved);   // never waited for: the search reads the indexes as they are
        await _searchGate.WaitAsync(token).ConfigureAwait(false);
        try
        {
            List<UserSpaceFolderIndexEntry> open = involved.Where(e => !e.IsRemoved).ToList();
            if (open.Count == 0)
            {
                await emit(new UserSpaceFolderIndexSearchFrame { Done = true, NotIndexedFolders = notIndexed }).ConfigureAwait(false);
                return;
            }
            // the shutdown stops it too: Dispose waits for the search gate
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(token, _shutdown.Token);
            CloseLive();
            UserSpaceFolderIndexSearch.Live live = await Task.Run(() => UserSpaceFolderIndexSearch.Live.Open(open, prefixes, options, CancellationToken.None), linked.Token).ConfigureAwait(false);
            _live = live;
            await Task.Run(() => UserSpaceFolderIndexSearch.RunAsync(live, notIndexed, emit, linked.Token), linked.Token).ConfigureAwait(false);
        }
        finally { _searchGate.Release(); }
    }

    /// <summary>
    /// The snippets of hits the page shows (its rows on screen), from the live search when <paramref name="request"/> names it; else
    /// (a restored tab, or a search since) the request's options and folders open a new live search for them (its id is returned).
    /// A hit whose text cannot be read now comes back with an empty text.
    /// </summary>
    public async Task<UserSpaceFolderIndexSnippetsResult> SnippetsAsync(UserSpaceFolderIndexSnippetsRequest request, CancellationToken token)
    {
        await Opened().ConfigureAwait(false);
        if (request.HitIndexes.Length != request.LineIdHighs.Length || request.HitIndexes.Length != request.LineIdLows.Length) throw new ArgumentException("HitIndexes and the line id halves differ in length.");
        UserSpaceFolderIndexSearch.Live? live = Volatile.Read(ref _live);
        if (live is null || live.Id != request.SearchId)
        {
            await _searchGate.WaitAsync(token).ConfigureAwait(false);
            try
            {
                live = _live;
                if (live is null || live.Id != request.SearchId)
                {
                    (List<UserSpaceFolderIndexEntry> involved, List<string> prefixes, _) = Involved(request.Folders);
                    List<UserSpaceFolderIndexEntry> open = involved.Where(e => !e.IsRemoved).ToList();
                    if (open.Count == 0) return new UserSpaceFolderIndexSnippetsResult();
                    CloseLive();
                    live = await Task.Run(() => UserSpaceFolderIndexSearch.Live.Open(open, prefixes, request.Options, CancellationToken.None), token).ConfigureAwait(false);
                    _live = live;
                }
            }
            finally { _searchGate.Release(); }
        }
        UserSpaceFolderIndexSearch.Live chosen = live;
        return await Task.Run(() =>
        {
            lock (chosen.Lock)
            {
                if (chosen.Disposed) return new UserSpaceFolderIndexSnippetsResult();
                return new UserSpaceFolderIndexSnippetsResult { SearchId = chosen.Id, Chunk = UserSpaceFolderIndexSearch.Snippets(chosen, request.HitIndexes, Enumerable.Range(0, request.HitIndexes.Length).Select(request.LineId).ToArray()) };
            }
        }, token).ConfigureAwait(false);
    }

    /// <summary>The indexes holding <paramref name="folders"/> (and indexed folders inside them), the path prefixes to filter by, and
    /// the folders no index covers.</summary>
    private (List<UserSpaceFolderIndexEntry> Involved, List<string> Prefixes, List<string> NotIndexed) Involved(IReadOnlyList<string> folders)
    {
        var prefixes = new List<string>();
        var involved = new List<UserSpaceFolderIndexEntry>();
        var notIndexed = new List<string>();
        List<UserSpaceFolderIndexEntry> all = Entries();
        foreach (string folder in folders.Where(f => !string.IsNullOrWhiteSpace(f) && Path.IsPathRooted(f)))
        {
            string real = UserSpaceFolderIndexPaths.RealCasing(folder);
            // the index holding the folder, and indexed folders inside it (their files are in their own indexes)
            List<UserSpaceFolderIndexEntry> holding = all.Where(e => UserSpaceFolderIndexPaths.IsSameOrUnder(real, e.Folder)
                                                                 || UserSpaceFolderIndexPaths.IsSameOrUnder(e.Folder, real)).ToList();
            if (holding.Count == 0) { notIndexed.Add(real); continue; }
            prefixes.Add(UserSpaceFolderIndexPaths.EngineForm(real));
            foreach (UserSpaceFolderIndexEntry entry in holding) if (!involved.Contains(entry)) involved.Add(entry);
        }
        return (involved, prefixes, notIndexed);
    }

    /// <summary>Closes the live search. Under the search gate.</summary>
    private void CloseLive()
    {
        _live?.Dispose();
        _live = null;
    }

    /// <summary>Each index whose first build finished takes in its changed files in the background queue (below normal, reported in
    /// the status stream); a search does not wait for it. An index still on its first build is already queued.</summary>
    private void QueueUpdatesForSearch(List<UserSpaceFolderIndexEntry> entries)
    {
        bool queued = false;
        foreach (UserSpaceFolderIndexEntry entry in entries)
        {
            if (entry.IsRemoved || entry.Meta.Marker is null) continue;
            lock (entry.State) if (entry.State.Phase is "queued" or "building") continue;   // a pass is on its way or running
            QueuePass(entry);
            queued = true;
        }
        if (queued) NotifyStatus();
    }

    // ── status ─────────────────────────────────────────────────────────────

    public async Task<UserSpaceFolderIndexStatus> StatusAsync()
    {
        await Opened().ConfigureAwait(false);
        return Snapshot();
    }

    private UserSpaceFolderIndexStatus Snapshot()
    {
        var status = new UserSpaceFolderIndexStatus();
        foreach (UserSpaceFolderIndexEntry entry in Entries()) status.Indexes.Add(entry.Snapshot());
        lock (_gate)
            foreach ((string folder, string directory, string error) in _unopenable)
                status.Indexes.Add(new UserSpaceFolderIndexState { Folder = folder.Length > 0 ? folder : directory, Phase = "failed", Error = error });
        return status;
    }

    /// <summary>The current status at once, then a fresh one on every change, until no index is queued or building (or the caller leaves).</summary>
    public async Task StreamStatusAsync(Func<UserSpaceFolderIndexStatus, Task> emit, CancellationToken token)
    {
        await Opened().ConfigureAwait(false);
        var channel = System.Threading.Channels.Channel.CreateBounded<bool>(
            new System.Threading.Channels.BoundedChannelOptions(1) { FullMode = System.Threading.Channels.BoundedChannelFullMode.DropWrite });
        lock (_statusSubscribers) _statusSubscribers.Add(channel);
        try
        {
            UserSpaceFolderIndexStatus last = Snapshot();
            await emit(last).ConfigureAwait(false);
            while (last.Indexes.Any(i => i.Phase is "queued" or "building" or "opening") || _pdfText.IsBusy)
            {
                await channel.Reader.ReadAsync(token).ConfigureAwait(false);
                last = Snapshot();
                await emit(last).ConfigureAwait(false);
            }
        }
        finally
        {
            lock (_statusSubscribers) _statusSubscribers.Remove(channel);
        }
    }

    private void NotifyStatus()
    {
        lock (_statusSubscribers)
            foreach (var channel in _statusSubscribers) channel.Writer.TryWrite(true);
    }

    /// <summary>Stops the passes (what each committed stays; an interrupted build resumes next start) and closes every index.</summary>
    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) == 1) return;   // the host's stop and the container both dispose it
        _shutdown.Cancel();
        // the opening adds entries and queues passes: let it finish first (its error, if any, reached every caller of Opened)
        if (_opening is { } opening) Task.WhenAny(opening).Wait();
        _passQueue.CompleteAdding();
        _passThread?.Join();
        _pdfText.Dispose();
        List<UserSpaceFolderIndexEntry> entries = Entries();
        foreach (UserSpaceFolderIndexEntry entry in entries)
        {
            entry.Cancellation.Cancel();
            entry.WriteGate.Wait();
        }
        _searchGate.Wait();
        CloseLive();
        foreach (UserSpaceFolderIndexEntry entry in entries) entry.Engine.Index.AttachUserIndexes(Array.Empty<SeforimUserIndex>());
        foreach (UserSpaceFolderIndexEntry entry in entries) entry.Engine.Dispose();
    }
}
