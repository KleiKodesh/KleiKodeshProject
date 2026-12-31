using System.Collections.Concurrent;
using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.LocalFiles;
using KitveiHakodesh.Core.Settings;
using KitveiHakodesh.Search;
using KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch;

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
/// PDFium (<see cref="UserSpaceFolderIndexPdfText"/>).</item>
/// </list>
/// </summary>
public sealed partial class UserSpaceFolderIndexes : IDisposable
{
    private readonly object _gate = new();
    private readonly List<UserSpaceFolderIndexEntry> _entries = new();
    /// <summary>Index directories that could not be opened: shown as failed, removable.</summary>
    private readonly List<(string Folder, string Directory, string Location, string Error)> _unopenable = new();
    /// <summary>Entries of a running reset or move (under <see cref="_gate"/>): out of <see cref="_entries"/> for a moment, but an outer
    /// folder's pass still leaves their folders out.</summary>
    private List<UserSpaceFolderIndexEntry> _resetting = new();
    private readonly SemaphoreSlim _membershipGate = new(1, 1);
    /// <summary>Searches and snippet requests read side by side; a removal, a rebuild of <see cref="_set"/> and the shutdown write.</summary>
    private readonly UserSpaceFolderIndexReadWriteGate _searchGate = new();
    /// <summary>
    /// ONE set over every open index (attached to its lead once), shared by every search: a set attaches its indexes to its lead, so
    /// two sets over different indexes would replace each other's. A search reads only its folders through the path filter.
    /// Rebuilt under the write side when the indexes change (<see cref="_setEntries"/> = the indexes it was built over).
    /// </summary>
    private UserSpaceIndexSet? _set;
    private List<UserSpaceFolderIndexEntry> _setEntries = new();
    private readonly object _setLock = new();
    /// <summary>The indexed files opened for TOC paths and previews (their kept FastDocView indexes), over the entries they were
    /// opened for; replaced when the entries change.</summary>
    private UserSpaceFolderIndexSearch.OpenDocuments? _fileReads;
    private List<UserSpaceFolderIndexEntry> _fileReadEntries = [];
    /// <summary>When <see cref="_fileReads"/> was last used (Environment.TickCount64); idle past <see cref="FileReadsIdleMs"/> it is
    /// closed, so no opened file (its FastDocView index, headings) stays in memory after the reader stops looking.</summary>
    private long _fileReadsUsed;
    private Timer? _fileReadsIdle;
    private const int FileReadsIdleMs = 30_000;
    /// <summary>The indexes' files-indexed counts summed at the last status report: a change means a file was re-indexed.</summary>
    private long _filesIndexedSeen;   // the first report may drop reads once: none are open before the first search
    /// <summary>The latest searches, kept for the snippets of the rows their pages show (one per tab, a few at most); each closed when
    /// it falls out (unless still streaming), and all by a removal, a set rebuild and the shutdown.</summary>
    private readonly List<UserSpaceFolderIndexSearch.Live> _lives = new();
    private const int LivesKept = 4;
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
        LocalVolumeWatcher.Changed += OnVolumesChanged;
        LocalVolumeWatcher.Start();
    }

    // ── drives kept by identity ────────────────────────────────────────────

    /// <summary>The volume of an index kept by identity, when connected; null for one kept by its path, or a volume not connected.</summary>
    /// <remarks>By the GUID only: the index holds paths under the GUID's alias, which a volume found by serial + label alone (the same
    /// stick on another computer) does not have - such a drive counts as not connected for the full-text index.</remarks>
    private static LocalVolume? VolumeOf(UserSpaceFolderIndexEntry entry, IReadOnlyList<LocalVolume> volumes) =>
        string.IsNullOrEmpty(entry.Meta.VolumeId) ? null : LocalVolumes.FindExact(volumes, entry.Meta.VolumeId);

    /// <summary>An index kept by its path is always "connected"; one kept by identity while its volume is mounted.</summary>
    internal static bool IsConnected(UserSpaceFolderIndexEntry entry, IReadOnlyList<LocalVolume> volumes) =>
        string.IsNullOrEmpty(entry.Meta.VolumeId) || VolumeOf(entry, volumes) is not null;

    internal static bool IsConnected(UserSpaceFolderIndexEntry entry) =>
        string.IsNullOrEmpty(entry.Meta.VolumeId) || IsConnected(entry, LocalVolumeWatcher.Volumes);

    /// <summary>
    /// The guard before anything is deleted or counted as failed: asked LIVE of this one volume only - its letter-free root
    /// ("\\?\Volume{GUID}\", from the index's own volume id) answers GetVolumeInformation and can be read now; the watcher's list
    /// is not consulted and no other drive is read. An index kept by its path is always reachable.
    /// </summary>
    internal static bool IsReachable(UserSpaceFolderIndexEntry entry)
    {
        if (string.IsNullOrEmpty(entry.Meta.VolumeId)) return true;
        // selftests: simulated volumes have scratch-folder roots, found through their list
        string? aliasRoot = LocalVolumes.IsSimulated ? VolumeOf(entry, LocalVolumeWatcher.Volumes)?.AliasRoot : LocalVolumes.AliasRootOf(entry.Meta.VolumeId);
        return aliasRoot is not null && LocalVolumes.AnswersNow(aliasRoot);
    }

    /// <summary>A path from the page (under a drive's current letter) as the indexes hold it: under the volume's alias when an index
    /// kept by identity holds it (or lies inside it), else as given.</summary>
    private string Internal(string path, IReadOnlyList<LocalVolume> volumes)
    {
        if (string.IsNullOrWhiteSpace(path) || LocalVolumes.ToAlias(volumes, path) is not { } alias) return path;
        foreach (UserSpaceFolderIndexEntry entry in Entries())
            if (!string.IsNullOrEmpty(entry.Meta.VolumeId)
                && (UserSpaceFolderIndexPaths.IsSameOrUnder(alias, entry.Folder) || UserSpaceFolderIndexPaths.IsSameOrUnder(entry.Folder, alias)))
                return alias;
        return path;
    }

    /// <summary><paramref name="folder"/> (either form) in the form <paramref name="target"/> stores its paths in: under the alias for an
    /// index kept by drive identity, under the letter for one kept by its path - so indexes of both kinds on one drive compare as one.</summary>
    private static string FormOf(string folder, UserSpaceFolderIndexEntry target, IReadOnlyList<LocalVolume> volumes) =>
        string.IsNullOrEmpty(target.Meta.VolumeId) ? LocalVolumes.ToMount(volumes, folder) : LocalVolumes.ToAlias(volumes, folder) ?? folder;

    /// <summary>True when <paramref name="folder"/> (either form) is the entry's folder or under it, compared in the entry's form.</summary>
    private static bool IsInside(string folder, UserSpaceFolderIndexEntry entry, IReadOnlyList<LocalVolume> volumes) =>
        UserSpaceFolderIndexPaths.IsSameOrUnder(FormOf(folder, entry, volumes), entry.Folder);

    /// <summary>True when the entry's folder is <paramref name="folder"/> (either form) or under it.</summary>
    private static bool Holds(string folder, UserSpaceFolderIndexEntry entry, IReadOnlyList<LocalVolume> volumes) =>
        UserSpaceFolderIndexPaths.IsSameOrUnder(entry.Folder, FormOf(folder, entry, volumes));

    /// <summary>Records where an index kept by drive identity is now (shown while its drive is not connected).</summary>
    private static void RememberMount(UserSpaceFolderIndexEntry entry, IReadOnlyList<LocalVolume> volumes)
    {
        if (string.IsNullOrEmpty(entry.Meta.VolumeId) || VolumeOf(entry, volumes) is null) return;
        string mount = LocalVolumes.ToMount(volumes, entry.Folder);
        if (mount == entry.Meta.LastMountPath) return;
        lock (entry.State) entry.Meta.LastMountPath = mount;
        try { entry.Meta.Write(entry.Directory); }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) { HandledErrorLog.Report($"Folder index {entry.Folder}: could not save where it is", exception); }
    }

    /// <summary>A path as the indexes hold it, as the page spells it: under the drive's current letter.</summary>
    private static string External(string path, IReadOnlyList<LocalVolume> volumes) => LocalVolumes.ToMount(volumes, path);

    private static void ExternalPaths(UserSpaceFolderTextSearchChunk chunk, IReadOnlyList<LocalVolume> volumes)
    {
        for (int i = 0; i < chunk.Paths.Length; i++) chunk.Paths[i] = External(chunk.Paths[i], volumes);
    }

    /// <summary>Volumes came or went: an index whose drive is back catches up (a pass); one whose drive is gone stops its pass.</summary>
    private void OnVolumesChanged()
    {
        Task? opening;
        lock (_gate) opening = _opening;
        if (opening is null || !opening.IsCompletedSuccessfully) return;   // the opening queues every pass itself
        IReadOnlyList<LocalVolume> volumes = LocalVolumeWatcher.Volumes;
        bool changed = false;
        foreach (UserSpaceFolderIndexEntry entry in Entries())
        {
            if (string.IsNullOrEmpty(entry.Meta.VolumeId) || entry.IsRemoved) continue;
            bool connected = IsConnected(entry, volumes);
            bool was;
            lock (entry.State) { was = entry.State.Connected; entry.State.Connected = connected; }
            if (connected) RememberMount(entry, volumes);   // also a letter change
            if (was == connected) continue;
            changed = true;
            if (connected)
            {
                entry.VolumeStop = new CancellationTokenSource();
                QueuePass(entry);
            }
            else entry.VolumeStop.Cancel();
        }
        if (changed) { DropFileReads(); NotifyStatus(); }
    }

    /// <summary>
    /// Work a stop would cut short is running: the indexes are still being opened, an index is being imported, a folder pass is queued or running, or PDF page
    /// texts are being extracted. False before <see cref="Start"/>, and for PDFs left waiting because pdf.js is missing.
    /// </summary>
    public bool IsBusy
    {
        get
        {
            Task? opening;
            lock (_gate) opening = _opening;
            if (opening is null || Volatile.Read(ref _disposed) == 1) return false;
            // the queue itself too: a pass queued while one was building shows no phase until it is taken
            if (!opening.IsCompleted || Volatile.Read(ref _importsRunning) > 0 || _passQueue.Count > 0 || _pdfText.IsBusy) return true;
            foreach (UserSpaceFolderIndexEntry entry in Entries())
                lock (entry.State) if (entry.State.Phase is "queued" or "building") return true;
            return false;
        }
    }

    private Task Opened()
    {
        Start();
        return _opening!;
    }

    private void OpenAllAndQueuePasses()
    {
        IReadOnlyList<LocalVolume> openingVolumes = LocalVolumeWatcher.Volumes;
        var found = new List<(string Directory, UserSpaceFolderIndexMeta Meta)>();
        IReadOnlyList<string> roots = UserSpaceFolderIndexLocations.AllRoots();
        foreach (string root in roots)
        {
            bool rootExists;
            try { rootExists = Directory.Exists(root); }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) { rootExists = false; }
            if (!rootExists) continue;   // a chosen folder on a drive not connected now: its indexes open on the next start
            foreach (string directory in Directory.EnumerateDirectories(root))
            {
                // a place chosen inside another one holds indexes itself: it is not an index without its meta file
                if (roots.Any(r => UserSpaceFolderIndexLocations.SamePath(r, directory))) continue;
                // a move to another drive killed half-way leaves "<hash>.moving": never an index
                if (directory.EndsWith(UserSpaceFolderIndexLocations.MovingSuffix, StringComparison.OrdinalIgnoreCase)) { DeleteDirectoryReporting(directory); continue; }
                UserSpaceFolderIndexMeta? meta;
                try { meta = UserSpaceFolderIndexMeta.TryRead(directory); }
                catch (Exception exception)
                {
                    HandledErrorLog.Report($"Folder index: could not read the meta file in {directory}", exception);
                    lock (_gate) _unopenable.Add(("", directory, UserSpaceFolderIndexLocations.UserSpace, exception.ToString()));
                    continue;
                }
                if (meta is null)
                {
                    // the meta file is written right after the engine index is created: a directory without one is an add that crashed
                    DeleteDirectoryReporting(directory);
                    continue;
                }
                found.Add((directory, meta));
            }
        }
        foreach (var copies in found.GroupBy(f => f.Meta.Folder, StringComparer.OrdinalIgnoreCase))
        {
            // Two copies of one folder's index: a move that copied it but could not delete the original. The copy in the place the
            // index belongs to now is the one kept up to date since; the other is deleted.
            var (directory, meta) = copies.OrderByDescending(c => UserSpaceFolderIndexLocations.SamePath(
                Path.GetDirectoryName(c.Directory)!, UserSpaceFolderIndexLocations.Root(UserSpaceFolderIndexLocations.Of(c.Meta)))).First();
            foreach (var stale in copies.Where(c => c.Directory != directory)) DeleteDirectoryReporting(stale.Directory);
            // an index from before places existed is known as the HebrewBooks one only by that folder's setting: written down, so
            // that it stays so when the setting goes (an app reset clears it)
            if (meta.Location.Length == 0 && UserSpaceFolderIndexLocations.Of(meta) == UserSpaceFolderIndexLocations.HebrewBooks)
            {
                meta.Location = UserSpaceFolderIndexLocations.HebrewBooks;
                try { meta.Write(directory); }
                catch (Exception exception) { HandledErrorLog.Report($"Folder index: could not write the meta file in {directory}", exception); }
            }
            try
            {
                UserSpaceFolderIndexEntry entry = OpenEntry(directory, meta, openingVolumes);
                lock (_gate) _entries.Add(entry);
            }
            catch (Exception exception)
            {
                HandledErrorLog.Report($"Folder index: could not open the index of {meta.Folder} ({directory})", exception);
                lock (_gate) _unopenable.Add((meta.Folder, directory, UserSpaceFolderIndexLocations.Of(meta), exception.ToString()));
            }
        }
        UserSpaceFolderIndexLocations.ForgetEmptyPreviousFolders();
        foreach (UserSpaceFolderIndexEntry entry in Entries()) QueuePass(entry);
        NotifyStatus();
    }

    /// <summary>Opens one index directory as an entry (its engine, connection state, document count).</summary>
    /// <param name="created">The engine index when it was just created (a reset); null = opened from the directory.</param>
    private static UserSpaceFolderIndexEntry OpenEntry(string directory, UserSpaceFolderIndexMeta meta, IReadOnlyList<LocalVolume> volumes,
        UserSpaceIndex? created = null)
    {
        NativeAbi.UseMessagePack();   // the engine answers in MessagePack (once per process)
        UserSpaceIndex engine = created ?? OpenOrRebuild(directory, meta);
        var entry = new UserSpaceFolderIndexEntry(meta.Folder, directory, engine, meta);
        bool connected = IsConnected(entry, volumes);
        if (!connected) entry.VolumeStop.Cancel();
        else RememberMount(entry, volumes);
        if (meta.Paused) entry.PauseStop.Cancel();
        // the engine merges an index of several segments by itself from its open on. Not while the index is paused (nothing runs
        // then), nor with PDFs waiting (their first batch would stop it and its work be lost): it is merged after them
        if (entry.IsHeld || meta.PdfsWaitingForText.Count > 0) entry.StopMerging();
        lock (entry.State) { entry.State.Documents = engine.Documents().Count; entry.State.Connected = connected; entry.State.Paused = meta.Paused; }
        return entry;
    }

    /// <summary>Opens the folder's engine index. One of an older layout - one the engine no longer reads (e.g. written before the
    /// documents registry moved into the app's commit payload), or one built before a field was added to the line schema (it
    /// would open, but could not be searched together with the folder indexes built now) - is created fresh in its place (<see cref="UserSpaceIndex.OpenOrRebuild"/>), like an add: the meta is kept with
    /// its change marker cleared, so the queued pass lists the whole folder again and indexes every file (the new index holds
    /// no documents, so no stamp matches), and its PDFs are extracted again.</summary>
    internal static UserSpaceIndex OpenOrRebuild(string directory, UserSpaceFolderIndexMeta meta)
    {
        string engineDirectory = UserSpaceFolderIndexPaths.EngineDirectory(directory);
        UserSpaceIndex engine = UserSpaceIndex.OpenOrRebuild(engineDirectory, new IndexOptions(), out bool rebuilt);
        if (!rebuilt) return engine;
        HandledErrorLog.Report($"Folder index: the index of {meta.Folder} has an older layout; rebuilding it",
            new InvalidDataException("index needs rebuild: built by an older engine or before a schema field was added"));
        meta.Marker = null;
        meta.LastPassUtcMs = 0;
        meta.PdfsWaitingForText = [];
        try { meta.Write(directory); }
        catch
        {
            engine.Dispose();
            throw;
        }
        return engine;
    }

    private List<UserSpaceFolderIndexEntry> Entries()
    {
        lock (_gate) return _entries.ToList();
    }

    // ── folders ────────────────────────────────────────────────────────────

    /// <summary>Indexes <paramref name="folder"/>: a new index (built in the background), or the indexed folder that already holds it.</summary>
    /// <param name="location">Where it is kept (<see cref="UserSpaceFolderIndexLocations"/>); unknown = the user-space place.</param>
    public async Task<UserSpaceFolderIndexAddResult> AddFolderAsync(string folder, string? location = null)
    {
        if (!UserSpaceFolderIndexLocations.IsKnown(location)) location = UserSpaceFolderIndexLocations.UserSpace;
        await Opened().ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(folder) || !Path.IsPathRooted(folder) || !Directory.Exists(folder))
            throw new DirectoryNotFoundException($"Not a folder on this computer: {folder}");
        string real = UserSpaceFolderIndexPaths.RealCasing(folder);
        // a folder on a drive other than the system drive is kept by the drive's identity, under its letter-free alias
        IReadOnlyList<LocalVolume> volumes = LocalVolumeWatcher.Volumes;
        LocalVolume? volume = null;
        if (LocalVolumes.ToAlias(volumes, real) is { } alias)
        {
            volume = LocalVolumes.Containing(volumes, real);
            real = alias;
        }
        await _membershipGate.WaitAsync().ConfigureAwait(false);
        try
        {
            // compared in each index's own form: an index kept by its letter on this drive (added before) holds it too
            UserSpaceFolderIndexEntry? holder = Entries().Where(e => IsInside(real, e, volumes)).MaxBy(e => e.Folder.Length);
            if (holder is not null) return new UserSpaceFolderIndexAddResult { Folder = External(real, volumes), IndexFolder = External(holder.Folder, volumes) };
            lock (_gate)
                if (_unopenable.Any(u => string.Equals(u.Folder, real, StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException($"The index of {real} could not be opened; remove it first (see the earlier error).");

            string directory = UserSpaceFolderIndexPaths.DirectoryOf(UserSpaceFolderIndexLocations.Root(location!), real);
            if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true);   // a leftover no meta file claims
            NativeAbi.UseMessagePack();
            UserSpaceIndex engine = UserSpaceIndex.Create(UserSpaceFolderIndexPaths.EngineDirectory(directory));
            var meta = new UserSpaceFolderIndexMeta
            {
                Folder = real,
                Location = location!,
                VolumeId = volume?.Id ?? "", VolumeSerial = volume?.Serial ?? 0, VolumeLabel = volume?.Label ?? "",
                LastMountPath = volume is null ? "" : LocalVolumes.ToMount(volumes, real),
            };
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
            return new UserSpaceFolderIndexAddResult { Folder = External(real, volumes), IndexFolder = External(real, volumes), Created = true };
        }
        finally { _membershipGate.Release(); }
    }

    /// <summary>Removes the folder's own index: its pass is cancelled, the index closed and its whole directory deleted (the
    /// result names what could not be deleted). An indexed folder around it lists its folder again to take its files in.</summary>
    public async Task<UserSpaceFolderIndexRemoveResult> RemoveFolderAsync(string folder)
    {
        await Opened().ConfigureAwait(false);
        // the page names a connected folder under its current letter, a disconnected one by where it was last seen (the status's)
        IReadOnlyList<LocalVolume> removeVolumes = LocalVolumeWatcher.Volumes;
        string real = Internal(UserSpaceFolderIndexPaths.RealCasing(folder), removeVolumes);
        await _membershipGate.WaitAsync().ConfigureAwait(false);
        try
        {
            UserSpaceFolderIndexEntry? entry;
            lock (_gate)
            {
                entry = _entries.FirstOrDefault(e => string.Equals(e.Folder, real, StringComparison.OrdinalIgnoreCase))
                        ?? _entries.FirstOrDefault(e => !string.IsNullOrEmpty(e.Meta.VolumeId) && !IsConnected(e, removeVolumes)
                                                        && string.Equals(e.Meta.LastMountPath.TrimEnd('\\'), folder.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase));
                if (entry is null)
                {
                    int broken = _unopenable.FindIndex(u => string.Equals(u.Folder, real, StringComparison.OrdinalIgnoreCase));
                    if (broken < 0) return new UserSpaceFolderIndexRemoveResult();
                    string brokenDirectory = _unopenable[broken].Directory;
                    _unopenable.RemoveAt(broken);
                    RelistAround(real);
                    return new UserSpaceFolderIndexRemoveResult { Removed = true, Directory = brokenDirectory, DeleteError = DeleteDirectoryReporting(brokenDirectory) };
                }
                _entries.Remove(entry);
            }
            await CloseEntryAsync(entry).ConfigureAwait(false);
            string error = DeleteDirectoryReporting(entry.Directory);

            RelistAround(entry.Folder);
            NotifyStatus();
            return new UserSpaceFolderIndexRemoveResult { Removed = true, Directory = entry.Directory, DeleteError = error };
        }
        finally { _membershipGate.Release(); }
    }

    /// <summary>The indexes around a folder whose own index was removed list their whole folder again: its files are not in them yet.</summary>
    private void RelistAround(string folder)
    {
        IReadOnlyList<LocalVolume> volumes = LocalVolumeWatcher.Volumes;
        foreach (UserSpaceFolderIndexEntry outer in Entries().Where(e => IsInside(folder, e, volumes))) Relist(outer);
    }

    /// <summary>The index's next pass lists its whole folder. Its marker is not cleared here: a pass of it running now would overwrite
    /// that when it ends.</summary>
    private void Relist(UserSpaceFolderIndexEntry entry)
    {
        Interlocked.Exchange(ref entry.RelistRequested, 1);
        QueuePass(entry);
    }

    /// <summary>Stops an entry already taken out of the list: its pass is cancelled and waited for, no search reads it, and its
    /// engine is closed (its directory may then be deleted or moved).</summary>
    private async Task CloseEntryAsync(UserSpaceFolderIndexEntry entry)
    {
        entry.IsRemoved = true;
        entry.Cancellation.Cancel();   // also stops its PDF extraction between pages
        await entry.WriteGate.WaitAsync().ConfigureAwait(false);   // its pass (or PDF put) has stopped
        using (await _searchGate.WriteAsync(CancellationToken.None).ConfigureAwait(false))      // no search reads it now
        {
            CloseLives();
            DropFileReads();   // its files may hold the index directory
            DetachSet();
            foreach (UserSpaceFolderIndexEntry other in Entries()) UserSpaceIndex.AttachTo(other.Engine.Index, Array.Empty<UserSpaceIndex>());
            UserSpaceIndex.AttachTo(entry.Engine.Index, Array.Empty<UserSpaceIndex>());
            entry.CloseWriter();   // the gate was passed above and no work starts on a removed entry
            entry.Engine.Dispose();
        }
    }

    /// <summary>Where a place's indexes are kept now (<see cref="UserSpaceFolderIndexLocations"/>).</summary>
    public static UserSpaceFolderIndexLocationResult Location(string location) => new()
    {
        Location = location,
        Folder = UserSpaceFolderIndexLocations.SavedFolder(location) ?? "",
        Directory = UserSpaceFolderIndexLocations.Root(location),
        DefaultDirectory = UserSpaceFolderIndexLocations.DefaultRoot,
    };

    /// <summary>
    /// Keeps a place's indexes in <paramref name="folder"/> from now on ("" = beside the app) and moves its existing indexes there
    /// at once: each is stopped (its build too), its directory moved (renamed on the same drive, copied then deleted across drives)
    /// and opened again where it is now; its build goes on from where it was. An index that cannot be moved stays open where it
    /// was and the result names it; the choice is saved either way (new indexes go to the new place).
    /// </summary>
    public async Task<UserSpaceFolderIndexLocationResult> MoveLocationAsync(string location, string folder)
    {
        if (!UserSpaceFolderIndexLocations.IsKnown(location)) throw new ArgumentException($"Unknown index place: {location}");
        folder = SeforimDbFtsIndexFolder.Normalize(folder);
        if (folder.Length > 0 && !SeforimDbFtsIndexFolder.CanWriteTo(folder))
            throw new IOException($"The index cannot be kept in {folder}: the folder cannot be written to or its drive is not connected.");
        await Opened().ConfigureAwait(false);
        await _membershipGate.WaitAsync().ConfigureAwait(false);
        var errors = new List<string>();
        try
        {
            UserSpaceFolderIndexLocations.Save(location, folder);
            string root = UserSpaceFolderIndexLocations.Root(location);
            IReadOnlyList<LocalVolume> volumes = LocalVolumeWatcher.Volumes;
            List<UserSpaceFolderIndexEntry> moving;
            lock (_gate)
            {
                moving = _entries.Where(e => UserSpaceFolderIndexLocations.Of(e.Meta) == location
                                             && !UserSpaceFolderIndexLocations.SamePath(Path.GetDirectoryName(e.Directory)!, root)).ToList();
                _resetting = moving;   // a pass of an outer folder meanwhile still leaves their files out
            }
            foreach (UserSpaceFolderIndexEntry entry in moving)
            {
                lock (_gate) _entries.Remove(entry);
                await CloseEntryAsync(entry).ConfigureAwait(false);
                string target = Path.Combine(root, Path.GetFileName(entry.Directory));
                string opened = entry.Directory;
                try
                {
                    UserSpaceFolderIndexLocations.MoveDirectory(entry.Directory, target);
                    opened = target;
                }
                catch (Exception exception)
                {
                    HandledErrorLog.Report($"Folder index: could not move the index of {entry.Folder} to {target}", exception);
                    errors.Add($"{entry.Folder}: {exception.Message}");
                }
                try
                {
                    UserSpaceFolderIndexMeta meta = UserSpaceFolderIndexMeta.TryRead(opened) ?? entry.Meta;
                    meta.Location = location;   // known from now on, wherever the HebrewBooks folder setting goes
                    meta.Write(opened);
                    UserSpaceFolderIndexEntry reopened = OpenEntry(opened, meta, volumes);
                    lock (_gate) _entries.Add(reopened);
                    QueuePass(reopened);
                }
                catch (Exception exception)
                {
                    HandledErrorLog.Report($"Folder index: could not open the moved index of {entry.Folder} ({opened})", exception);
                    lock (_gate) _unopenable.Add((entry.Folder, opened, location, exception.ToString()));
                    errors.Add($"{entry.Folder}: {exception.Message}");
                }
            }
            UserSpaceFolderIndexLocations.ForgetEmptyPreviousFolders();
            NotifyStatus();
        }
        finally
        {
            lock (_gate) _resetting = new();
            _membershipGate.Release();
        }
        UserSpaceFolderIndexLocationResult result = Location(location);
        result.MoveError = string.Join("\n", errors);
        return result;
    }

    /// <summary>
    /// Deletes every index of a place and builds each again from nothing, in the same directory; one that could not be opened is
    /// made new too, and a paused one builds again. Not a remove and an add per folder: an index inside another indexed folder
    /// would not be added again (<see cref="AddFolderAsync"/> answers with the outer one). Returns "" or what went wrong, one line per index.
    /// </summary>
    public async Task<string> ResetLocationAsync(string location)
    {
        if (!UserSpaceFolderIndexLocations.IsKnown(location)) throw new ArgumentException($"Unknown index place: {location}");
        await Opened().ConfigureAwait(false);
        await _membershipGate.WaitAsync().ConfigureAwait(false);
        var errors = new List<string>();
        try
        {
            IReadOnlyList<LocalVolume> volumes = LocalVolumeWatcher.Volumes;
            List<(string Directory, UserSpaceFolderIndexEntry? Entry)> resetting;
            lock (_gate)
            {
                resetting = _entries.Where(e => UserSpaceFolderIndexLocations.Of(e.Meta) == location)
                    .Select(e => (e.Directory, (UserSpaceFolderIndexEntry?)e)).ToList();
                resetting.AddRange(_unopenable.Where(u => u.Location == location).Select(u => (u.Directory, (UserSpaceFolderIndexEntry?)null)));
                _resetting = resetting.Where(r => r.Entry is not null).Select(r => r.Entry!).ToList();
            }
            var fresh = new List<UserSpaceFolderIndexEntry>();
            foreach ((string directory, UserSpaceFolderIndexEntry? entry) in resetting)
            {
                string folder = entry?.Folder ?? "";
                UserSpaceFolderIndexMeta? old = entry?.Meta;
                UserSpaceFolderIndexMeta FreshMeta() => new()
                {
                    Folder = old!.Folder, Location = location,
                    VolumeId = old.VolumeId, VolumeSerial = old.VolumeSerial, VolumeLabel = old.VolumeLabel, LastMountPath = old.LastMountPath,
                };
                try
                {
                    // an unreadable meta file throws here, before anything is deleted: its folder is not known, so it cannot be built again
                    old ??= UserSpaceFolderIndexMeta.TryRead(directory)
                        ?? throw new InvalidDataException($"No meta file in {directory}");
                    folder = old.Folder;
                    if (entry is not null)
                    {
                        lock (_gate) _entries.Remove(entry);
                        await CloseEntryAsync(entry).ConfigureAwait(false);
                    }
                    string deleteError = DeleteDirectoryReporting(directory);
                    if (deleteError.Length > 0) throw new IOException(deleteError);
                    NativeAbi.UseMessagePack();
                    UserSpaceIndex engine = UserSpaceIndex.Create(UserSpaceFolderIndexPaths.EngineDirectory(directory));
                    UserSpaceFolderIndexMeta meta = FreshMeta();
                    try
                    {
                        meta.Write(directory);
                        UserSpaceFolderIndexEntry opened = OpenEntry(directory, meta, volumes, engine);
                        lock (_gate)
                        {
                            _unopenable.RemoveAll(u => u.Directory == directory);
                            _entries.Add(opened);
                        }
                        fresh.Add(opened);
                    }
                    catch
                    {
                        engine.Dispose();
                        throw;
                    }
                }
                catch (Exception exception)
                {
                    HandledErrorLog.Report($"Folder index: could not reset the index of {folder} ({directory})", exception);
                    errors.Add($"{(folder.Length > 0 ? folder : directory)}: {exception.Message}");
                    if (old is null) continue;   // its folder is not known and nothing was deleted
                    // what a failed delete left still names its folder, so a later reset (or remove) finds it
                    try { FreshMeta().Write(directory); }
                    catch (Exception metaException) { HandledErrorLog.Report($"Folder index: could not write the meta file in {directory}", metaException); }
                    if (entry is not null)   // else it is still listed as one that cannot be opened
                        lock (_gate) _unopenable.Add((entry.Folder, directory, location, exception.ToString()));
                }
            }
            // only once all are listed again: the pass of an outer folder leaves out the indexed folders inside it
            foreach (UserSpaceFolderIndexEntry entry in fresh) QueuePass(entry);
            NotifyStatus();
        }
        finally
        {
            lock (_gate) _resetting = new();
            _membershipGate.Release();
        }
        return string.Join("\n", errors);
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
                lock (entry.State) entry.PassesEnded = entry.PassesStarted;   // one pass at a time: the ones started are over
                NotifyStatus();
            }
        }
        catch (OperationCanceledException) { }
    }

    /// <summary>One pass on <paramref name="entry"/>; the caller holds its write gate.</summary>
    private void RunPassHoldingGate(UserSpaceFolderIndexEntry entry)
    {
        // a drive that is not connected is not passed (its files are hidden, not deleted); it catches up when it comes back
        IReadOnlyList<LocalVolume> passVolumes = LocalVolumeWatcher.CheckNow();
        // not connected, or being removed right now ("Safely remove"): no pass - it runs after the next connect
        if (!IsConnected(entry, passVolumes) || (VolumeOf(entry, passVolumes) is { } removing && LocalVolumeWatcher.IsRemovalPending(removing.AliasRoot)))
        {
            lock (entry.State) { entry.PassesStarted++; entry.State.Phase = "ready"; entry.State.Connected = false; }
            NotifyStatus();
            return;
        }
        if (entry.Meta.Paused)
        {
            lock (entry.State) { entry.PassesStarted++; entry.State.Phase = "ready"; }   // paused by the user: the resume queues the pass
            NotifyStatus();
            return;
        }
        lock (entry.State)
        {
            entry.PassesStarted++;
            entry.State.Phase = "building";
            entry.State.FilesChecked = 0; entry.State.FilesToCheck = -1; entry.State.FilesIndexed = 0; entry.State.FilesFailed = 0;
            entry.State.Error = "";
        }
        NotifyStatus();
        using var token = CancellationTokenSource.CreateLinkedTokenSource(entry.Cancellation.Token, _shutdown.Token, entry.VolumeStop.Token, entry.PauseStop.Token);
        // "Safely remove" while the pass runs: stop THIS pass and let go of the drive (never the entry's connection token: a removal
        // that is vetoed or cancelled leaves the next pass free to run)
        CancellationTokenSource passStop = token;
        using IDisposable? removalNotice = string.IsNullOrEmpty(entry.Meta.VolumeId) || VolumeOf(entry, passVolumes) is not { } passVolume ? null
            : LocalVolumeWatcher.RegisterRemovalNotice(passVolume.AliasRoot, () => { try { passStop.Cancel(); } catch (ObjectDisposedException) { } });
        try
        {
            // indexes inside this one, in this one's form (an index of the other kind on the same drive included)
            List<UserSpaceFolderIndexEntry> listed;
            lock (_gate) listed = _entries.Concat(_resetting).Distinct().ToList();
            List<UserSpaceFolderIndexEntry> innerEntries = listed.Where(e => e != entry && IsInside(e.Folder, entry, passVolumes) && !string.Equals(FormOf(e.Folder, entry, passVolumes), entry.Folder, StringComparison.OrdinalIgnoreCase)).ToList();
            List<string> inner = innerEntries.Select(e => FormOf(e.Folder, entry, passVolumes)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            using UserSpaceFolderIndexPdfText.PassHold hold = _pdfText.HoldForPass(entry);
            UserSpaceFolderIndexPass.Run(entry, inner, NotifyStatus, path => _pdfText.Queue(entry, path), token.Token,
                stillThere: () => IsReachable(entry),
                // while this one took their files in, the inner ones may have missed changes: they look through their folders once
                givesUpFiles: () => { foreach (UserSpaceFolderIndexEntry e in innerEntries.Where(e => !e.IsRemoved)) Relist(e); });
            _pdfText.QueueWaiting(entry);   // before "ready": IsBusy never reads a moment with neither the pass nor its PDFs
            lock (entry.State) entry.State.Phase = "ready";
        }
        catch (OperationCanceledException)
        {
            lock (entry.State) entry.State.Phase = "ready";   // stopped (removed or shutting down): what was committed stays
        }
        catch (Exception exception)
        {
            // asked once, outside any exception filter: unplugged in the middle is not a failure (what was committed stays and the
            // next connect goes on)
            bool reachable = IsReachable(entry);
            if (!reachable) lock (entry.State) { entry.State.Phase = "ready"; entry.State.Connected = false; }
            else
            {
                lock (entry.State) { entry.State.Phase = "failed"; entry.State.Error = exception.ToString(); }
                HandledErrorLog.Report($"Folder index {entry.Folder}: the pass over the folder failed", exception);
            }
        }

        // its commit comes after the last count change: reads opened in between hold the old stamps, so they close here
        bool reindexed;
        lock (entry.State) reindexed = entry.State.FilesIndexed > 0;
        if (reindexed) DropFileReads();
        NotifyStatus();
    }

    /// <summary>
    /// Pauses or resumes the index of <paramref name="folder"/> (the user's choice, kept in its meta across restarts). Pausing
    /// stops its running pass and PDF reading (what was committed stays, searchable); resuming queues a pass that goes on from there.
    /// False when no index holds that folder.
    /// </summary>
    public async Task<bool> SetPausedAsync(string folder, bool paused)
    {
        await Opened().ConfigureAwait(false);
        string real = Internal(UserSpaceFolderIndexPaths.RealCasing(folder), LocalVolumeWatcher.Volumes);
        UserSpaceFolderIndexEntry? entry = Entries().FirstOrDefault(e => string.Equals(e.Folder, real, StringComparison.OrdinalIgnoreCase)
                                                                   || string.Equals(e.Meta.LastMountPath.TrimEnd('\\'), folder.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase));
        if (entry is null || entry.IsRemoved) return false;
        if (paused)
        {
            lock (entry.State) { entry.Meta.Paused = true; entry.State.Paused = true; }
            entry.PauseStop.Cancel();
        }
        // the meta is written under the write gate (the pass and the PDF commits write it there too); pausing waits for the pass to stop
        try { await entry.WriteGate.WaitAsync(entry.Cancellation.Token).ConfigureAwait(false); }
        catch (OperationCanceledException) { return false; }
        try
        {
            if (paused) entry.StopMerging();
            else
            {
                lock (entry.State) { entry.Meta.Paused = false; entry.State.Paused = false; }
                // the old one is not disposed: a PDF read may still be linking its token right now
                entry.PauseStop = new CancellationTokenSource();
            }
            entry.Meta.Write(entry.Directory);
        }
        finally { entry.WriteGate.Release(); }
        if (!paused) QueuePass(entry);
        NotifyStatus();
        return true;
    }

    // ── search ─────────────────────────────────────────────────────────────

    /// <summary>
    /// Searches the indexes holding <paramref name="folders"/> as ONE search, filtered to those folders, streaming frames of located
    /// hits in arrival order until a frame with Done. The search starts at once on the indexes as they are; each index involved
    /// takes in its changed files in the background queue meanwhile (a hit in a file changed since its pass says so in its row).
    /// </summary>
    public async Task SearchAsync(UserSpaceFolderIndexSearchOptions options, IReadOnlyList<string> folders,
        Func<UserSpaceFolderIndexSearchFrame, Task> emit, CancellationToken token)
    {
        await Opened().ConfigureAwait(false);
        // a drive change the notices missed is seen before the search (and the volumes are read once for it)
        IReadOnlyList<LocalVolume> volumes = LocalVolumeWatcher.CheckNow();
        (List<UserSpaceFolderIndexEntry> involved, List<string> prefixes, List<string> notIndexed) = Involved(folders, volumes);
        // hits come out under the drives' current letters
        Func<UserSpaceFolderIndexSearchFrame, Task> page = emit;
        emit = frame =>
        {
            foreach (UserSpaceFolderTextSearchChunk chunk in frame.Chunks) ExternalPaths(chunk, volumes);
            return page(frame);
        };
        if (involved.Count == 0)
        {
            await emit(new UserSpaceFolderIndexSearchFrame { Done = true, NotIndexedFolders = notIndexed }).ConfigureAwait(false);
            return;
        }

        QueueUpdatesForSearch(involved);   // never waited for: the search reads the indexes as they are
        // the shutdown stops it too: Dispose waits for the gate's write side
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(token, _shutdown.Token);
        (IDisposable reading, UserSpaceIndexSet set, List<UserSpaceFolderIndexEntry> all) = await ReadSetAsync(linked.Token).ConfigureAwait(false);
        using (reading)
        {
            if (involved.All(e => e.IsRemoved))
            {
                await emit(new UserSpaceFolderIndexSearchFrame { Done = true, NotIndexedFolders = notIndexed }).ConfigureAwait(false);
                return;
            }
            UserSpaceFolderIndexSearch.Live live = await Task.Run(() => UserSpaceFolderIndexSearch.Live.Open(set, all, prefixes, options, CancellationToken.None), linked.Token).ConfigureAwait(false);
            live.IsStreaming = true;   // before it is kept: a full list never closes a search about to stream
            KeepLive(live);
            await Task.Run(() => UserSpaceFolderIndexSearch.RunAsync(live, notIndexed, emit, linked.Token), linked.Token).ConfigureAwait(false);
        }
    }

    /// <summary>What the indexes hold now under <paramref name="folders"/>, as a search's first frame gives it
    /// (<see cref="UserSpaceFolderIndexSearchFrame.IndexStamp"/>): a restored tab keeps its results while it is the same. "" when no
    /// connected index holds any of them.</summary>
    public async Task<string> StampAsync(IReadOnlyList<string> folders, CancellationToken token)
    {
        await Opened().ConfigureAwait(false);
        (List<UserSpaceFolderIndexEntry> involved, List<string> prefixes, _) = Involved(folders, LocalVolumeWatcher.CheckNow());
        if (involved.All(e => e.IsRemoved)) return "";
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(token, _shutdown.Token);
        (IDisposable reading, UserSpaceIndexSet set, _) = await ReadSetAsync(linked.Token).ConfigureAwait(false);
        using (reading)
            return await Task.Run(() => UserSpaceFolderIndexSearch.ContentStamp(set.Documents(), set.BooksUnder(prefixes)), linked.Token).ConfigureAwait(false);
    }

    /// <summary>
    /// The places of PDF hits the page shows as page strips: each hit's page and its matched word positions. FAST: the index's line
    /// sources and the asked lines' postings only, no text read - a PDF snippet costs its page's text (~0.1 s a page), which a strip
    /// does not need (it boxes the words at these positions as it draws).
    /// </summary>
    public async Task<UserSpaceFolderIndexHitPlacesResult> HitPlacesAsync(UserSpaceFolderIndexHitPlacesRequest request, CancellationToken token)
    {
        await Opened().ConfigureAwait(false);
        if (request.LineIdHighs.Length != request.LineIdLows.Length) throw new ArgumentException("The line id halves differ in length.");
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(token, _shutdown.Token);
        (IDisposable reading, UserSpaceIndexSet set, List<UserSpaceFolderIndexEntry> all) = await ReadSetAsync(linked.Token).ConfigureAwait(false);
        using (reading)
        {
            var ids = new List<long>(request.LineIdHighs.Length);
            for (int i = 0; i < request.LineIdHighs.Length; i++) ids.Add(((long)request.LineIdHighs[i] << 32) | (uint)request.LineIdLows[i]);
            IReadOnlyList<UserLineSource?> sources = await Task.Run(() => set.LineSources(ids), linked.Token).ConfigureAwait(false);
            var pages = new int[ids.Count];
            for (int i = 0; i < pages.Length; i++)
            {
                UserLineSource? source = sources[i];
                pages[i] = source is not null && (source.Stored || UserSpaceFolderIndexPass.IsPdf(source.Path)) ? (int)source.Locator : -1;
            }
            int[]?[] positions = new int[]?[ids.Count];
            UserSpaceFolderIndexSearch.Live? live;
            lock (_lives) live = request.SearchId == 0 ? null : _lives.FirstOrDefault(l => l.Id == request.SearchId);
            // a file changed since it was indexed: its page now is another one, so no strip of it is drawn (its snippet says it changed)
            await Task.Run(() =>
            {
                UserSpaceFolderIndexSearch.OpenDocuments documents = live?.Documents ?? FileReads(all);
                foreach (var file in Enumerable.Range(0, ids.Count).Where(i => pages[i] > 0)
                             .GroupBy(i => UserSpaceFolderIndexPaths.WindowsForm(sources[i]!.Path), StringComparer.OrdinalIgnoreCase).ToList())
                    if (documents.IsFileChanged(file.Key)) foreach (int i in file) pages[i] = -1;
            }, linked.Token).ConfigureAwait(false);
            if (live is not null)
            {
                // a file that cannot be reached to compare: its positions may number another text's words, so its strips box by the
                // query's words instead
                var asIndexed = new Dictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
                bool Current(int i)
                {
                    string path = UserSpaceFolderIndexPaths.WindowsForm(sources[i]!.Path);
                    if (!asIndexed.TryGetValue(path, out bool same)) asIndexed[path] = same = live.Documents.IsFileAsIndexed(path);
                    return same;
                }
                var pdfIds = new List<long>();
                var wanted = new List<int>();
                await Task.Run(() => { for (int i = 0; i < ids.Count; i++) if (pages[i] > 0 && Current(i)) { pdfIds.Add(ids[i]); wanted.Add(i); } }, linked.Token).ConfigureAwait(false);
                int[]?[] found = await Task.Run(() => { lock (live.Lock) return live.Disposed ? new int[]?[pdfIds.Count] : live.Session.HitPositions(pdfIds); }, linked.Token).ConfigureAwait(false);
                for (int k = 0; k < wanted.Count; k++) positions[wanted[k]] = found[k];
            }
            var ends = new int[ids.Count];
            var words = new List<int>();
            for (int i = 0; i < ids.Count; i++) { if (positions[i] is { } p) words.AddRange(p); ends[i] = words.Count; }
            return new UserSpaceFolderIndexHitPlacesResult { Pages = pages, PositionEnds = ends, Positions = words.ToArray() };
        }
    }

    /// <summary>
    /// The TOC paths of indexed files' hits (FastDocView formats): the headings over each hit's block. FAST: the headings come with
    /// the file's kept FastDocView index (opened once and kept a while), no text is read.
    /// </summary>
    public async Task<UserSpaceFolderIndexTocPathsResult> TocPathsAsync(UserSpaceFolderIndexTocPathsRequest request, CancellationToken token)
    {
        await Opened().ConfigureAwait(false);
        if (request.Paths.Length != request.Blocks.Length) throw new ArgumentException("Paths and Blocks differ in length.");
        IReadOnlyList<LocalVolume> pathVolumes = LocalVolumeWatcher.Volumes;
        request.Paths = request.Paths.Select(p => Internal(p, pathVolumes)).ToArray();
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(token, _shutdown.Token);
        (IDisposable reading, UserSpaceIndexSet set, List<UserSpaceFolderIndexEntry> all) = await ReadSetAsync(linked.Token).ConfigureAwait(false);
        using (reading)
        {
            // FAST: the newest search over this set has the files of its rows open already (their snippets): read the headings
            // there; a file it has not opened (or a search closed meanwhile) goes to the reads kept for TOC paths and previews
            UserSpaceFolderIndexSearch.OpenDocuments? searchDocuments = NewestLiveDocuments(set);
            var result = new UserSpaceFolderIndexTocPathsResult { Paths = new string[]?[request.Paths.Length] };
            await Task.Run(() =>
            {
                foreach (var file in Enumerable.Range(0, request.Paths.Length).GroupBy(i => request.Paths[i], StringComparer.OrdinalIgnoreCase))
                {
                    int[] rows = file.ToArray();
                    int[] blocks = rows.Select(i => request.Blocks[i]).ToArray();
                    string[][]? paths = searchDocuments is not null && searchDocuments.IsOpen(file.Key) ? searchDocuments.TocPaths(file.Key, blocks) : null;
                    paths ??= ReadFromFileReads(all, reads => reads.TocPaths(file.Key, blocks));
                    // null = not readable now: the page asks again with the row
                    for (int k = 0; k < rows.Length; k++) result.Paths[rows[k]] = paths?[k];
                }
            }, linked.Token).ConfigureAwait(false);
            return result;
        }
    }

    /// <summary>A range of a result file's blocks (the result row's preview scrolls through the file with them): an indexed file's
    /// as indexed, another file's read from the file itself (no folder index needs to exist).</summary>
    public async Task<UserSpaceFolderIndexBlocksResult> BlocksAsync(UserSpaceFolderIndexBlocksRequest request, CancellationToken token)
    {
        if (!request.Indexed) return await Task.Run(() => ReadUnindexedBlocks(request, token), token).ConfigureAwait(false);
        await Opened().ConfigureAwait(false);
        request.Path = Internal(request.Path, LocalVolumeWatcher.Volumes);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(token, _shutdown.Token);
        (IDisposable reading, _, List<UserSpaceFolderIndexEntry> all) = await ReadSetAsync(linked.Token).ConfigureAwait(false);
        using (reading)
        {
            var read = await Task.Run(() => ReadFromFileReads(all, reads => reads.Blocks(request.Path, request.From, request.Count)), linked.Token).ConfigureAwait(false);
            return read is { } got ? new UserSpaceFolderIndexBlocksResult { Texts = got.Texts, BlockCount = got.BlockCount } : new UserSpaceFolderIndexBlocksResult { BlockCount = -1 };
        }
    }

    private static UserSpaceFolderIndexBlocksResult ReadUnindexedBlocks(UserSpaceFolderIndexBlocksRequest request, CancellationToken token)
    {
        try
        {
            (string[] texts, int blockCount) = UserSpaceFolderIndexFastDocViewText.ReadUnindexedBlockRange(request.Path, request.From, request.Count, token);
            return new UserSpaceFolderIndexBlocksResult { Texts = texts, BlockCount = blockCount };
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            HandledErrorLog.Report($"Folder search: could not read blocks {request.From}+{request.Count} of {request.Path}", exception);
            return new UserSpaceFolderIndexBlocksResult { BlockCount = -1 };
        }
    }

    /// <summary>Reads through the kept file reads; when they were closed during the read (a pass re-indexed a file, the idle
    /// timer) - not when the file is unreadable - once more through fresh ones. Trims them after.</summary>
    private T? ReadFromFileReads<T>(List<UserSpaceFolderIndexEntry> all, Func<UserSpaceFolderIndexSearch.OpenDocuments, T?> read)
    {
        for (int attempt = 0; ; attempt++)
        {
            UserSpaceFolderIndexSearch.OpenDocuments reads = FileReads(all);
            T? got = read(reads);
            if (got is not null || !reads.IsDisposed || attempt == 1)
            {
                reads.Trim();
                return got;
            }
        }
    }

    /// <summary>The open documents of the newest kept search over <paramref name="set"/> (null = none).</summary>
    private UserSpaceFolderIndexSearch.OpenDocuments? NewestLiveDocuments(UserSpaceIndexSet set)
    {
        lock (_lives)
            for (int i = _lives.Count - 1; i >= 0; i--)
                if (_lives[i].Set == set) return _lives[i].Documents;
        return null;
    }

    private UserSpaceFolderIndexSearch.OpenDocuments FileReads(List<UserSpaceFolderIndexEntry> all)
    {
        UserSpaceFolderIndexSearch.OpenDocuments? stale = null;
        UserSpaceFolderIndexSearch.OpenDocuments reads;
        lock (_setLock)
        {
            if (_fileReads is null || !all.SequenceEqual(_fileReadEntries))
            {
                stale = _fileReads;
                _fileReads = new UserSpaceFolderIndexSearch.OpenDocuments(all, rememberFailedOpens: false);
                _fileReadEntries = all;
                _fileReadsIdle ??= new Timer(_ => DropIdleFileReads(), null, FileReadsIdleMs, FileReadsIdleMs);
            }
            _fileReadsUsed = Environment.TickCount64;
            reads = _fileReads;
        }
        stale?.Dispose();   // outside the lock: it waits for a read in progress
        return reads;
    }

    private void DropIdleFileReads()
    {
        lock (_setLock) if (Environment.TickCount64 - _fileReadsUsed < FileReadsIdleMs) return;
        DropFileReads();
    }

    /// <summary>Closes the files opened for TOC paths and previews (the next call opens what it needs again).</summary>
    private void DropFileReads()
    {
        UserSpaceFolderIndexSearch.OpenDocuments? closing;
        lock (_setLock) closing = DetachFileReadsLocked();
        closing?.Dispose();   // outside the lock: it waits for a read in progress
    }

    /// <summary>Takes the file reads out (under <see cref="_setLock"/>); the caller disposes them after leaving the lock.</summary>
    private UserSpaceFolderIndexSearch.OpenDocuments? DetachFileReadsLocked()
    {
        UserSpaceFolderIndexSearch.OpenDocuments? closing = _fileReads;
        _fileReads = null;
        _fileReadEntries = [];
        _fileReadsIdle?.Dispose();
        _fileReadsIdle = null;
        return closing;
    }

    /// <summary>
    /// The snippets of hits the page shows (its rows on screen), from the live search when <paramref name="request"/> names it; else
    /// (a restored tab, or a search since) the request's options and folders open a new live search for them (its id is returned).
    /// A hit whose text cannot be read now comes back with an empty text, one whose file changed marked so.
    /// </summary>
    public async Task<UserSpaceFolderIndexSnippetsResult> SnippetsAsync(UserSpaceFolderIndexSnippetsRequest request, CancellationToken token)
    {
        await Opened().ConfigureAwait(false);
        if (request.HitIndexes.Length != request.LineIdHighs.Length || request.HitIndexes.Length != request.LineIdLows.Length)
            throw new ArgumentException("HitIndexes and the line id halves differ in length.");
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(token, _shutdown.Token);
        (IDisposable reading, UserSpaceIndexSet set, List<UserSpaceFolderIndexEntry> all) = await ReadSetAsync(linked.Token).ConfigureAwait(false);
        using (reading)
        {
            long[] lineIds = Enumerable.Range(0, request.HitIndexes.Length).Select(request.LineId).ToArray();
            long searchId = request.SearchId;
            for (int attempt = 0; ; attempt++)
            {
                UserSpaceFolderIndexSearch.Live? live;
                lock (_lives) live = _lives.FirstOrDefault(l => l.Id == searchId);
                if (live is null)
                {
                    // a restored tab (or one whose search fell out): its search again, kept like a new one
                    (List<UserSpaceFolderIndexEntry> involved, List<string> prefixes, _) = Involved(request.Folders);
                    if (involved.All(e => e.IsRemoved)) return new UserSpaceFolderIndexSnippetsResult();
                    live = await Task.Run(() => UserSpaceFolderIndexSearch.Live.Open(set, all, prefixes, request.Options, CancellationToken.None), linked.Token).ConfigureAwait(false);
                    KeepLive(live);
                }
                UserSpaceFolderIndexSearch.Live chosen = live;
                // the files are read outside the search's lock: requests of one search (the window, the rows ahead) run side by side
                UserSpaceFolderTextSearchChunk? chunk = await Task.Run(() => UserSpaceFolderIndexSearch.Snippets(chosen, request.HitIndexes, lineIds), linked.Token).ConfigureAwait(false);
                if (chunk is not null)
                {
                    // the changed files' indexes take them in now, so the search the row offers finds them as they are
                    if (chunk.Flags.Any(f => (f & UserSpaceFolderTextSearchChunk.FlagFileChanged) != 0)) QueueUpdatesForSearch(Involved(request.Folders).Involved);
                    ExternalPaths(chunk, LocalVolumeWatcher.Volumes);
                    return new UserSpaceFolderIndexSnippetsResult { SearchId = chosen.Id, Chunk = chunk };
                }
                // closed meanwhile (it fell out of the kept searches): opened again, once
                if (attempt > 0) throw new InvalidOperationException("The folder search was closed while its snippets were read, twice.");
                searchId = 0;
            }
        }
    }

    /// <summary>
    /// The read side of the gate with the shared set over every open index, rebuilt first when the indexes changed since it was built.
    /// The rebuild needs no exclusive turn: only a REMOVAL takes indexes out of the set, and it detaches the set itself under the write
    /// side (<see cref="RemoveFolderAsync"/>); otherwise the new set holds every index of the old (same lead, more peers), so the kept
    /// searches go on reading through it.
    /// </summary>
    private async Task<(IDisposable Reading, UserSpaceIndexSet Set, List<UserSpaceFolderIndexEntry> All)> ReadSetAsync(CancellationToken token)
    {
        IDisposable reading = await _searchGate.ReadAsync(token).ConfigureAwait(false);
        UserSpaceFolderIndexSearch.OpenDocuments? closingReads = null;
        try
        {
            lock (_setLock)
            {
                List<UserSpaceFolderIndexEntry> all = Entries().Where(e => !e.IsRemoved).ToList();
                if (all.Count == 0) throw new InvalidOperationException("No folder index is open.");
                if (_set is null || !all.SequenceEqual(_setEntries))
                {
                    // the lead stays the first index and the order is kept: the old set's indexes are a prefix of the new one's
                    bool grows = _set is not null && _setEntries.Count <= all.Count && _setEntries.SequenceEqual(all.Take(_setEntries.Count));
                    if (_set is not null && !grows) { CloseLives(); closingReads = DetachFileReadsLocked(); }   // not reached outside a removal (which detached already); safe anyway
                    _set = new UserSpaceIndexSet(all.Select(e => e.Engine).ToList());
                    _setEntries = all;
                }
                return (reading, _set, all);
            }
        }
        catch
        {
            reading.Dispose();
            throw;
        }
        finally
        {
            closingReads?.Dispose();   // outside the lock: it waits for a read in progress
        }
    }

    /// <summary>Forgets the shared set (its lead's attachments are cleared by the caller as needed). Under the write side.</summary>
    private void DetachSet()
    {
        lock (_setLock) DetachSetLocked();
    }

    private void DetachSetLocked()
    {
        if (_set is not null) foreach (UserSpaceFolderIndexEntry entry in _setEntries) if (!entry.IsRemoved) UserSpaceIndex.AttachTo(entry.Engine.Index, Array.Empty<UserSpaceIndex>());
        _set = null;
        _setEntries = new();
    }

    /// <summary>Keeps a new search for its rows' snippets; the oldest that is not streaming is closed past <see cref="LivesKept"/>.</summary>
    private void KeepLive(UserSpaceFolderIndexSearch.Live live)
    {
        var closing = new List<UserSpaceFolderIndexSearch.Live>();
        lock (_lives)
        {
            _lives.Add(live);
            while (_lives.Count > LivesKept && _lives.FirstOrDefault(l => !l.IsStreaming) is { } oldest)
            {
                _lives.Remove(oldest);
                closing.Add(oldest);
            }
        }
        foreach (UserSpaceFolderIndexSearch.Live old in closing) old.Dispose();
    }

    /// <summary>The indexes holding <paramref name="folders"/> (and indexed folders inside them), the path prefixes to filter by, and
    /// the folders no index covers.</summary>
    private (List<UserSpaceFolderIndexEntry> Involved, List<string> Prefixes, List<string> NotIndexed) Involved(IReadOnlyList<string> folders,
        IReadOnlyList<LocalVolume>? known = null)
    {
        var prefixes = new List<string>();
        var involved = new List<UserSpaceFolderIndexEntry>();
        var notIndexed = new List<string>();
        IReadOnlyList<LocalVolume> volumes = known ?? LocalVolumeWatcher.Volumes;
        // an index whose drive is not connected is never searched: its files are hidden
        List<UserSpaceFolderIndexEntry> all = Entries().Where(e => IsConnected(e, volumes)).ToList();
        foreach (string folder in folders.Where(f => !string.IsNullOrWhiteSpace(f) && Path.IsPathRooted(f)))
        {
            string shown = UserSpaceFolderIndexPaths.RealCasing(folder);
            // the index holding the folder, and indexed folders inside it (their files are in their own indexes), each compared in
            // its own form; the filter gets the folder in every form an involved index stores
            List<UserSpaceFolderIndexEntry> holding = all.Where(e => IsInside(shown, e, volumes) || Holds(shown, e, volumes)).ToList();
            if (holding.Count == 0) { notIndexed.Add(shown); continue; }
            foreach (string form in holding.Select(e => UserSpaceFolderIndexPaths.EngineForm(FormOf(shown, e, volumes))).Distinct(StringComparer.Ordinal))
                if (!prefixes.Contains(form)) prefixes.Add(form);
            foreach (UserSpaceFolderIndexEntry entry in holding) if (!involved.Contains(entry)) involved.Add(entry);
        }
        return (involved, prefixes, notIndexed);
    }

    /// <summary>Closes every kept search. Under the write side.</summary>
    private void CloseLives()
    {
        List<UserSpaceFolderIndexSearch.Live> closing;
        lock (_lives)
        {
            closing = _lives.ToList();
            _lives.Clear();
        }
        foreach (UserSpaceFolderIndexSearch.Live live in closing) live.Dispose();
    }

    /// <summary>The index holding <paramref name="path"/> (a file just written there, e.g. a downloaded book) takes in its changed files
    /// in the background queue. Nothing when no index holds it, or while the indexes are still opening (opening queues every pass).</summary>
    public void QueueUpdate(string path)
    {
        Task? opening;
        lock (_gate) opening = _opening;
        if (opening is null || !opening.IsCompletedSuccessfully || string.IsNullOrWhiteSpace(path)) return;
        string held = Internal(path, LocalVolumeWatcher.Volumes);
        QueueUpdatesForSearch(Entries().Where(e => UserSpaceFolderIndexPaths.IsSameOrUnder(held, e.Folder)).ToList());
    }

    /// <summary>
    /// The index holding <paramref name="path"/> takes in its changed files, and this returns once that is over: a pass that began after
    /// the call has ended and, for a PDF, its page texts are in (the pass takes its old text out). It returns all the same when the file
    /// could not be read, the index is paused, removed or its drive is gone: the search after it then shows the row as it is.
    /// </summary>
    public async Task UpdateFileAsync(string path, CancellationToken token)
    {
        await Opened().ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(path)) return;
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(token, _shutdown.Token);
        IReadOnlyList<LocalVolume> volumes = LocalVolumeWatcher.CheckNow();
        // of nested indexes the innermost holds the file
        UserSpaceFolderIndexEntry? entry = Entries().Where(e => !e.IsRemoved && IsConnected(e, volumes) && IsInside(path, e, volumes))
            .OrderByDescending(e => External(e.Folder, volumes).Length).FirstOrDefault();
        if (entry is null) return;
        string held = FormOf(path, entry, volumes);
        var channel = System.Threading.Channels.Channel.CreateBounded<bool>(
            new System.Threading.Channels.BoundedChannelOptions(1) { FullMode = System.Threading.Channels.BoundedChannelFullMode.DropWrite });
        lock (_statusSubscribers) _statusSubscribers.Add(channel);
        try
        {
            // the number is read before the pass is queued: a pass running now may have passed the file already
            long pass;
            lock (entry.State) pass = entry.PassesStarted + 1;
            QueuePass(entry);
            NotifyStatus();
            while (!entry.IsRemoved)
            {
                bool passed;
                lock (entry.State) passed = entry.PassesEnded >= pass;
                // asked after the pass: it queued its PDFs before it ended. Nothing busy = nothing that could still bring the text
                if (passed && (!_pdfText.IsBusy || !IsConnected(entry))) return;
                lock (entry.State) if (passed && (entry.Meta.Paused || !entry.Meta.PdfsWaitingForText.Contains(held))) return;
                await channel.Reader.ReadAsync(linked.Token).ConfigureAwait(false);
            }
        }
        finally
        {
            lock (_statusSubscribers) _statusSubscribers.Remove(channel);
        }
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

    /// <summary>The files under <paramref name="folder"/> (in any index holding them) a search does not find: indexed with no text,
    /// or PDFs whose text is not read yet. Walks the index's documents: asked when the page lists the folder, not per change.</summary>
    public async Task<UserSpaceFolderIndexUnsearchableFiles> UnsearchableFilesAsync(string folder)
    {
        await Opened().ConfigureAwait(false);
        var result = new UserSpaceFolderIndexUnsearchableFiles();
        if (string.IsNullOrWhiteSpace(folder)) return result;
        IReadOnlyList<LocalVolume> volumes = LocalVolumeWatcher.Volumes;
        folder = Internal(folder, volumes);
        foreach (UserSpaceFolderIndexEntry entry in Entries())
        {
            if (entry.IsRemoved || !(UserSpaceFolderIndexPaths.IsSameOrUnder(folder, entry.Folder) || UserSpaceFolderIndexPaths.IsSameOrUnder(entry.Folder, folder)))
                continue;
            HashSet<string> pending;
            lock (entry.State) pending = new HashSet<string>(entry.Meta.PdfsWaitingForText, StringComparer.OrdinalIgnoreCase);
            foreach (UserDocumentInfo document in entry.Engine.Documents())
            {
                string path = UserSpaceFolderIndexPaths.WindowsForm(document.Path);
                if (document.Lines > 0)
                {
                    pending.Remove(path);   // waits to be read again, and is searched by the text it has until then
                    continue;
                }
                if (!pending.Contains(path) && UserSpaceFolderIndexPaths.IsSameOrUnder(path, folder)) result.NoText.Add(External(path, volumes));
            }
            foreach (string path in pending)
                if (UserSpaceFolderIndexPaths.IsSameOrUnder(path, folder)) result.TextPending.Add(External(path, volumes));
        }
        return result;
    }

    private UserSpaceFolderIndexStatus Snapshot()
    {
        var status = new UserSpaceFolderIndexStatus();
        IReadOnlyList<LocalVolume> volumes = LocalVolumeWatcher.Volumes;
        foreach (UserSpaceFolderIndexEntry entry in Entries())
        {
            UserSpaceFolderIndexState state = entry.Snapshot();
            // a folder kept by identity: under its drive's current letter; while not connected, where it was last seen (never the
            // letter-free alias; the page removes it by that path)
            state.Connected = IsConnected(entry, volumes);
            state.Folder = state.Connected ? External(state.Folder, volumes)
                : entry.Meta.LastMountPath.Length > 0 ? entry.Meta.LastMountPath : entry.Meta.VolumeLabel;
            state.VolumeLabel = entry.Meta.VolumeLabel ?? "";
            state.IsHebrewBooks = UserSpaceFolderIndexLocations.Of(entry.Meta) == UserSpaceFolderIndexLocations.HebrewBooks;
            status.Indexes.Add(state);
        }
        lock (_gate)
            foreach ((string folder, string directory, string location, string error) in _unopenable)
                status.Indexes.Add(new UserSpaceFolderIndexState
                {
                    Folder = folder.Length > 0 ? folder : directory, Phase = "failed", Error = error,
                    IsHebrewBooks = location == UserSpaceFolderIndexLocations.HebrewBooks,
                });
        return status;
    }

    /// <summary>The current status at once, then a fresh one on every change, until no index is queued or building and no PDF waits for its text (or the caller leaves).</summary>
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
            while (last.Indexes.Any(i => i.Phase is "queued" or "building" or "opening" || i.PdfsWaitingForText > 0) || _pdfText.IsBusy)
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
        // a pass re-indexed a file: the opened files' stamps and kept indexes are of the last version. Only then - a report of
        // files checked, a phase or a PDF's text changes nothing the reads hold, and closing them would fail reads in progress
        long indexed = 0;
        foreach (UserSpaceFolderIndexEntry entry in Entries()) lock (entry.State) indexed += entry.State.FilesIndexed;
        if (Interlocked.Exchange(ref _filesIndexedSeen, indexed) != indexed) DropFileReads();
        lock (_statusSubscribers)
            foreach (var channel in _statusSubscribers) channel.Writer.TryWrite(true);
    }

    /// <summary>Stops the passes (what each committed stays; an interrupted build resumes next start) and closes every index.</summary>
    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) == 1) return;   // the host's stop and the container both dispose it
        LocalVolumeWatcher.Changed -= OnVolumesChanged;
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
        _searchGate.WriteAsync(CancellationToken.None).GetAwaiter().GetResult();   // held to the end: nothing reads after the shutdown
        CloseLives();
        DropFileReads();
        DetachSet();
        foreach (UserSpaceFolderIndexEntry entry in entries) UserSpaceIndex.AttachTo(entry.Engine.Index, Array.Empty<UserSpaceIndex>());
        foreach (UserSpaceFolderIndexEntry entry in entries)
        {
            entry.CloseWriter();   // its gate is held above
            entry.Engine.Dispose();
        }
    }
}
