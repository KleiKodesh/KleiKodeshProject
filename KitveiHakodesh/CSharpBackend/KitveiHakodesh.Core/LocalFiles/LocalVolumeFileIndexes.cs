using System.Collections.Concurrent;
using System.Globalization;
using System.Text;
using KitveiHakodesh.Core.Common;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>A user-space folder on a volume tracked by identity (wire shape of the page's computer roots).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class LocalVolumeFolder
{
    /// <summary>The volume GUID ("{...}", lower case).</summary>
    public string VolumeId { get; set; } = "";
    public long VolumeSerial { get; set; }
    public string VolumeLabel { get; set; } = "";
    /// <summary>The folder below the volume's root ("" = the whole drive), '\' separated, no leading separator.</summary>
    public string RelativePath { get; set; } = "";

    /// <summary>A volume GUID ("{8-4-4-4-12}") and a relative path with no line break and no ".." segment: anything else is refused.</summary>
    public bool IsValid() =>
        Guid.TryParseExact(VolumeId ?? "", "B", out _)
        && (RelativePath ?? "").IndexOfAny(['\r', '\n', '\0']) < 0
        && !(RelativePath ?? "").Split('\\', '/').Any(s => s == "..");
}

/// <summary>
/// The file-name index of the user-space folders on volumes the shared file index does not crawl (removable and other hot-pluggable
/// drives - an external USB disk too - and fixed drives that are not NTFS): ONE small index per volume, beside the app
/// (<see cref="IndexesRoot"/>/&lt;volume GUID&gt;), searched only while that volume is connected. Only the folders the user added are
/// crawled, never the rest of the drive.
/// <list type="bullet">
/// <item><b>Letter-free.</b> Paths are stored under the volume's alias root ("\\?\Volume{GUID}\..."), a real path whatever the letter;
/// hits are spelled under the current letter on the way out, so a stick that comes back as another letter needs no re-index, and two
/// sticks that had the same letter never mix (each has its own index, found by its GUID / serial + label).</item>
/// <item><b>Kept current.</b> On connect (and at service start for a hot-pluggable volume: it may have changed elsewhere), one job per
/// volume on one background thread. With the NTFS change journal (administrator, NTFS; the volume opened by its GUID) the changes since
/// the saved cursor, worked out by <see cref="LocalFileIndexJournalBatch"/>; the first time, and when the journal was recreated or wrapped, a new pass
/// of the resumable walk. Without it, the low-priority resumable walk (<see cref="LocalFileIndex.WalkDriveResumable"/>, fair per-drive
/// gate, checkpoints): a pass cut short (unplugged mid-walk) resumes; else a new pass on reconnect, or after a day. A fixed, not
/// hot-pluggable volume also gets the folder watcher while connected; a hot-pluggable one gets none (its open handle would block "Safely
/// remove"): it catches up on each reconnect and on searches that read it (the journal at most once a minute; without it a walk at most once in
/// 5 minutes, stopped after 2 at its checkpoint). While a job runs it holds a
/// DBT_DEVTYP_HANDLE notice: "Safely remove" cancels it and closes the handle.</item>
/// <item><b>Never deletes on a whim.</b> Documents leave only when the user's folder list for the volume changed (persisted until the
/// delete is done), against the configured folders, and only while the volume root is readable - an unplug or an I/O error is never a
/// deletion.</item>
/// <item><b>Hidden, not deleted.</b> A disconnected volume's index is closed (once no search reads it) and not searched; its files come
/// back on reconnect. The writer is open only during a job.</item>
/// </list>
/// </summary>
public sealed class LocalVolumeFileIndexes : IDisposable
{
    public static string IndexesRoot => Path.Combine(AppFileLocator.DataRoot, "VolumeFileIndexes");

    /// <summary>Selftests: the indexes' folder instead of <see cref="IndexesRoot"/>.</summary>
    internal static string? TestIndexesRoot;
    private static string Root => TestIndexesRoot ?? IndexesRoot;

    /// <summary>The fixed letter the walk state of a per-volume index is kept under (its folder is the volume's own).</summary>
    private const char StateLetter = 'V';
    private const string VolumeFileHeader = "volume-index-v2";
    private const string CursorFileName = "usn_cursor.txt";
    /// <summary>Present while a new pass of the walk is owed (a journal that could not answer, the first time, folders added) until
    /// one completes: a pass cut short can never lose the changes the journal cursor already moved past.</summary>
    private const string WalkNeededFileName = "walk_needed";
    private const string AliasLinePrefix = "alias ";
    /// <summary>With the change journal: how often a search may queue a catch-up of a hot-pluggable volume.</summary>
    private static readonly TimeSpan SearchCatchUpEvery = TimeSpan.FromMinutes(1);
    /// <summary>Without the journal (FAT / exFAT, or no administrator): how often a search may queue a walk of a plugged-in volume,
    /// and for how long that walk runs before it stops at its checkpoint (the next one resumes).</summary>
    private static readonly TimeSpan SearchWalkEvery = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan SearchWalkFor = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan DisposeJoin = TimeSpan.FromSeconds(10);

    private sealed class VolumeIndex
    {
        public required string Id;
        /// <summary>The GUID whose alias ("\\?\Volume{GUID}\") the stored paths are under (persisted). It differs from the GUID the
        /// volume has now when the same stick was indexed on another computer: then the index is re-keyed and not searched until it is.</summary>
        public string AliasId = "";
        public uint Serial;
        public string Label = "";
        public List<string> Relative = new();
        /// <summary>The folder list changed since the index last dropped what is outside it (persisted).</summary>
        public bool FoldersChanged;
        public required string Directory;
        /// <summary>Connected (and not covered by the shared index): the volume as it is mounted now; null = closed or closing.</summary>
        public LocalVolume? Volume;
        public LocalFileIndex? Index;
        public LocalFileIndexFolderWatcher? Watcher;
        public CancellationTokenSource? Stop;
        public bool Queued, Running, NewPassWanted, Opening;
        /// <summary>The next job is a search's walk: it runs at most <see cref="SearchWalkFor"/>.</summary>
        public bool TimeLimited;
        /// <summary>The last job found no change journal it could read (FAT / exFAT, no administrator).</summary>
        public bool NoJournal;
        public int Searches;
        public long LastCatchUpTicks;
    }

    private readonly object _gate = new();
    private readonly Dictionary<string, VolumeIndex> _byId = new(StringComparer.OrdinalIgnoreCase);
    private readonly BlockingCollection<VolumeIndex> _queue = new();
    private readonly CancellationTokenSource _shutdown = new();
    private Thread? _worker;
    private bool _started;

    /// <summary>Loads the per-volume folder lists, opens the connected volumes' indexes (a hot-pluggable one catches up: it may have
    /// changed while the service was not running) and starts watching volumes. Idempotent.</summary>
    public void Start()
    {
        lock (_gate)
        {
            if (_started) return;
            _worker = new Thread(RunJobs) { IsBackground = true, Priority = ThreadPriority.BelowNormal, Name = "volume file indexes" };
            _worker.Start();
            _started = true;
            if (Directory.Exists(Root))
                foreach (string directory in Directory.EnumerateDirectories(Root))
                {
                    try
                    {
                        VolumeIndex? loaded = ReadVolumeFile(directory);
                        if (loaded is null) { HandledErrorLog.Report($"Volume index: no readable volume file in {directory}", new InvalidDataException(directory)); continue; }
                        _byId[loaded.Id] = loaded;
                    }
                    catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
                    {
                        HandledErrorLog.Report($"Volume index: could not read {directory}", exception);
                    }
                }
        }
        LocalVolumeWatcher.Changed += OnVolumesChanged;
        LocalVolumeWatcher.Start();
        Refresh(startup: true);
    }

    private void OnVolumesChanged() => Refresh(startup: false);

    /// <summary>Adds user-space folders kept by drive identity (folders already there are kept; nothing is removed here - a removal
    /// is <see cref="RemoveFolder"/>, one folder at a time, so a page that could not read its list never empties the indexes).</summary>
    public void AddFolders(IReadOnlyList<LocalVolumeFolder> folders)
    {
        lock (_gate)
        {
            foreach (var group in folders.Where(f => f.IsValid()).GroupBy(f => f.VolumeId.ToLowerInvariant()))
            {
                LocalVolumeFolder first = group.First();
                if (!_byId.TryGetValue(group.Key, out VolumeIndex? entry))
                {
                    entry = new VolumeIndex { Id = group.Key, AliasId = group.Key, Directory = Path.Combine(Root, DirectoryName(group.Key)) };
                    _byId[group.Key] = entry;
                }
                var relative = TopFolders(entry.Relative.Concat(group.Select(f => NormalizeRelative(f.RelativePath))));
                bool rootsChanged = !entry.Relative.SequenceEqual(relative, StringComparer.OrdinalIgnoreCase);
                bool identityChanged = entry.Serial != (uint)first.VolumeSerial || entry.Label != (first.VolumeLabel ?? "");
                if (!rootsChanged && !identityChanged) continue;
                entry.Serial = (uint)first.VolumeSerial;
                entry.Label = first.VolumeLabel ?? "";
                if (rootsChanged)
                {
                    entry.Relative = relative;
                    entry.FoldersChanged = true;
                    entry.NewPassWanted = true;
                }
                WriteVolumeFile(entry);
                if (rootsChanged && entry.Volume is not null) QueueLocked(entry);
            }
        }
        Refresh(startup: false);
    }

    /// <summary>Removes one user-space folder kept by drive identity. The volume's last folder takes its index with it.</summary>
    public void RemoveFolder(LocalVolumeFolder folder)
    {
        if (!folder.IsValid()) return;
        VolumeIndex? gone = null;
        lock (_gate)
        {
            if (!_byId.TryGetValue(folder.VolumeId, out VolumeIndex? entry)) return;
            string relative = NormalizeRelative(folder.RelativePath);
            var left = entry.Relative.Where(r => !string.Equals(r, relative, StringComparison.OrdinalIgnoreCase)).ToList();
            if (left.Count == entry.Relative.Count) return;
            if (left.Count == 0)
            {
                _byId.Remove(entry.Id);
                gone = entry;
            }
            else
            {
                entry.Relative = left;
                entry.FoldersChanged = true;   // done on the next job (now, or at the next connect)
                WriteVolumeFile(entry);
                if (entry.Volume is not null) QueueLocked(entry);
            }
        }
        if (gone is not null) Close(gone, deleteDirectory: true);
    }

    /// <summary>Compares the volumes now with the open indexes: a volume connected opens (and catches up), one gone closes, one
    /// under another letter is spelled under it from now on. The index is opened outside the lock.</summary>
    private void Refresh(bool startup)
    {
        IReadOnlyList<LocalVolume> volumes = LocalVolumeWatcher.Volumes;
        var closing = new List<VolumeIndex>();
        var opening = new List<(VolumeIndex Entry, LocalVolume Volume)>();
        lock (_gate)
        {
            if (!_started) return;
            foreach (VolumeIndex entry in _byId.Values)
            {
                LocalVolume? volume = LocalVolumes.Find(volumes, entry.Id, entry.Serial, entry.Label);
                bool usable = volume is not null && !IsCoveredBySharedIndex(volume);
                if (usable && entry.Volume is null && !entry.Opening && !entry.Running)
                {
                    entry.Opening = true;
                    opening.Add((entry, volume!));
                }
                else if (usable && entry.Volume is not null && !string.Equals(entry.Volume.MountRoot, volume!.MountRoot, StringComparison.OrdinalIgnoreCase))
                {
                    entry.Volume = volume;   // another letter: hits are spelled under it; the stored alias paths stay as they are
                    StopWatcherLocked(entry);
                    StartWatcherLocked(entry);
                    QueueLocked(entry);
                }
                else if (!usable && entry.Volume is not null)
                {
                    entry.Volume = null;
                    entry.Stop?.Cancel();
                    StopWatcherLocked(entry);
                    closing.Add(entry);
                }
            }
        }
        foreach (VolumeIndex entry in closing) CloseWhenIdle(entry);
        foreach ((VolumeIndex entry, LocalVolume volume) in opening)
        {
            LocalFileIndex? index = null;
            try { index = entry.Index ?? new LocalFileIndex(entry.Directory); }
            catch (Exception exception) { HandledErrorLog.Report($"Volume index {entry.Id}: could not open {entry.Directory}", exception); }
            lock (_gate)
            {
                entry.Opening = false;
                if (index is null) continue;
                if (!_byId.TryGetValue(entry.Id, out VolumeIndex? listed) || !ReferenceEquals(listed, entry)) { index.Dispose(); continue; }
                entry.Index = index;
                entry.Volume = volume;
                entry.Stop = new CancellationTokenSource();
                if (!string.Equals(volume.Id, entry.AliasId, StringComparison.OrdinalIgnoreCase))
                {
                    // the stored paths are under another GUID's alias (the same stick indexed on another computer - found here by
                    // serial + label, or back on the first computer after the other one re-keyed it): re-keyed by a new pass over the
                    // folders. What is under the old alias leaves (never searched meanwhile: no unmappable path reaches a search);
                    // the old walk checkpoint and journal cursor are of the other alias / volume handle and are dropped. The alias id
                    // moves to this GUID once the old paths are gone, so each computer re-keys once per switch, never in a loop.
                    entry.FoldersChanged = true;
                    TryDelete(LocalFileIndex.WalkStatePath(entry.Directory, StateLetter));
                    TryDelete(Path.Combine(entry.Directory, CursorFileName));
                    WriteVolumeFile(entry);
                }
                // plugged in now, or found at service start on a drive that can be pulled out (it may have changed elsewhere)
                if (!startup || volume.IsHotPluggable) entry.NewPassWanted = true;
                StartWatcherLocked(entry);
                QueueLocked(entry);
            }
        }
    }

    /// <summary>What the shared file index crawls whole (<see cref="LocalFileIndexMftCrawler.GetNtfsDrives"/>): fixed, not
    /// hot-pluggable NTFS drives. Their user-space folders are searched there, under their current letter.</summary>
    public static bool IsCoveredBySharedIndex(LocalVolume volume) =>
        volume.IsSystem || (volume.Type == DriveType.Fixed && volume.IsNtfs && !volume.IsHotPluggable);

    // ── search ────────────────────────────────────────────────────────────

    /// <summary>Files under any of <paramref name="mountFolders"/> (paths under a connected volume's current letter) in the
    /// per-volume indexes, ranked as the shared index ranks (<see cref="LocalFileIndex.SearchUnderFolders"/>), spelled under the
    /// current letter (lower case, as the shared index returns them). Folders on no open volume index match nothing here.</summary>
    public List<PathEntry> SearchUnderFolders(string query, IReadOnlyCollection<string> mountFolders)
    {
        var result = new List<PathEntry>();
        if (string.IsNullOrWhiteSpace(query) || mountFolders.Count == 0) return result;
        foreach ((VolumeIndex entry, LocalVolume volume, LocalFileIndex index) in EnterSearches())
        {
            try
            {
                var aliasFolders = new List<string>();
                foreach (string folder in mountFolders)
                {
                    if (!LocalVolumes.IsUnderRoot(folder, volume.MountRoot)) continue;
                    string? relative = LocalVolumes.RelativePath(volume, folder);
                    if (relative is not null) aliasFolders.Add(LocalVolumes.AliasPath(volume, relative).ToLowerInvariant());
                }
                if (aliasFolders.Count == 0) continue;
                QueueSearchCatchUp(entry);
                foreach (PathEntry hit in index.SearchUnderFolders(query, null, aliasFolders, null, 0, out _)) result.Add(ToMount(volume, hit));
            }
            finally { LeaveSearch(entry); }
        }
        return result;
    }

    /// <summary>The unscoped search (the general file search) over every open per-volume index: the best <paramref name="limit"/>
    /// of each (0 = all), with the full match count.</summary>
    public List<PathEntry> Search(string query, int limit, out int total)
    {
        total = 0;
        var result = new List<PathEntry>();
        if (string.IsNullOrWhiteSpace(query)) return result;
        foreach ((VolumeIndex entry, LocalVolume volume, LocalFileIndex index) in EnterSearches())
        {
            try
            {
                QueueSearchCatchUp(entry);
                List<PathEntry> found = index.SearchUnderFolders(query, null, null!, null, limit, out int count);
                foreach (PathEntry hit in found) result.Add(ToMount(volume, hit));
                total += count;   // the full match count, whatever the window
            }
            finally { LeaveSearch(entry); }
        }
        return result;
    }

    /// <summary>True when at least one per-volume index is open (a connected volume with user-space folders).</summary>
    public bool AnyOpen
    {
        get { lock (_gate) return _byId.Values.Any(e => e.Volume is not null && e.Index is not null); }
    }

    /// <summary>The open indexes, each counted as read until <see cref="LeaveSearch"/>: none is closed under a search.</summary>
    private List<(VolumeIndex, LocalVolume, LocalFileIndex)> EnterSearches()
    {
        lock (_gate)
        {
            // an index still being re-keyed holds paths under another GUID's alias: not searched until they are gone
            var open = _byId.Values.Where(e => e.Volume is not null && e.Index is not null
                    && string.Equals(e.AliasId, e.Volume.Id, StringComparison.OrdinalIgnoreCase)).Select(e => (e, e.Volume!, e.Index!)).ToList();
            foreach ((VolumeIndex e, _, _) in open) e.Searches++;
            return open;
        }
    }

    private void LeaveSearch(VolumeIndex entry)
    {
        bool close;
        lock (_gate)
        {
            entry.Searches--;
            close = entry.Volume is null && entry.Searches == 0 && !entry.Running;
        }
        if (close) CloseWhenIdle(entry);
    }

    private static PathEntry ToMount(LocalVolume volume, PathEntry hit) =>
        new(LocalVolumes.ToMount(new[] { volume }, hit.Path), hit.DateMs, hit.AddinName) { Keys = hit.Keys };

    // ── jobs ──────────────────────────────────────────────────────────────

    private void QueueSearchCatchUp(VolumeIndex entry)
    {
        lock (_gate)
        {
            // a hot-pluggable volume has no folder watcher: a search that reads it catches it up - with the journal (cheap) at most
            // once a minute; without it (FAT / exFAT, no administrator) a low-priority walk at most once in 5 minutes, stopped after
            // 2 minutes at its checkpoint (the next one resumes), so files copied onto a stick show without plugging it in again
            if (entry.Volume is null || !entry.Volume.IsHotPluggable) return;
            bool walk = !entry.Volume.IsNtfs || entry.NoJournal;
            if (DateTime.UtcNow.Ticks - entry.LastCatchUpTicks < (walk ? SearchWalkEvery : SearchCatchUpEvery).Ticks) return;
            entry.LastCatchUpTicks = DateTime.UtcNow.Ticks;
            if (walk && !entry.Queued && !entry.Running) { entry.NewPassWanted = true; entry.TimeLimited = true; }
            QueueLocked(entry);
        }
    }

    private void QueueLocked(VolumeIndex entry)
    {
        if (entry.Queued) return;
        entry.Queued = true;
        try { _queue.Add(entry); }
        catch (InvalidOperationException) when (_queue.IsAddingCompleted) { entry.Queued = false; }
    }

    private void RunJobs()
    {
        try
        {
            foreach (VolumeIndex entry in _queue.GetConsumingEnumerable(_shutdown.Token))
            {
                LocalVolume? volume;
                LocalFileIndex? index;
                CancellationTokenSource? stop;
                bool newPass, foldersChanged, timeLimited;
                List<string> relative;
                lock (_gate)
                {
                    entry.Queued = false;
                    volume = entry.Volume;
                    index = entry.Index;
                    stop = entry.Stop;
                    if (volume is null || index is null || stop is null) continue;
                    entry.Running = true;
                    newPass = entry.NewPassWanted;
                    entry.NewPassWanted = false;
                    timeLimited = entry.TimeLimited;
                    entry.TimeLimited = false;
                    foldersChanged = entry.FoldersChanged;
                    entry.LastCatchUpTicks = DateTime.UtcNow.Ticks;
                    relative = entry.Relative.ToList();
                }
                IDisposable? removalNotice = null;
                try
                {
                    // this job's own stop: "Safely remove" cancels the job, never the volume's connection token - a removal that is
                    // vetoed or cancelled leaves the next job free to run (an unplug that does happen closes the entry as usual)
                    using var linked = CancellationTokenSource.CreateLinkedTokenSource(stop.Token, _shutdown.Token);
                    // the user is removing it right now: the job skips (it runs again on the next connect / search)
                    if (LocalVolumeWatcher.IsRemovalPending(volume.AliasRoot))
                    {
                        lock (_gate) entry.NewPassWanted |= newPass;   // what it was asked to do stays asked
                        continue;
                    }
                    removalNotice = LocalVolumeWatcher.RegisterRemovalNotice(volume.AliasRoot, () => { try { linked.Cancel(); } catch (ObjectDisposedException) { } });
                    LocalVolume jobVolume = volume;
                    CatchUp(entry, volume, index, relative, newPass, foldersChanged, timeLimited, linked.Token, onFoldersApplied: () =>
                    {
                        // the stored paths are now those of this folder list, under this volume's alias
                        lock (_gate)
                        {
                            entry.AliasId = jobVolume.Id;
                            if (entry.Relative.SequenceEqual(relative, StringComparer.OrdinalIgnoreCase)) entry.FoldersChanged = false;
                            WriteVolumeFile(entry);
                        }
                    });
                }
                catch (OperationCanceledException) { }   // unplugged or shutting down: the checkpoint stays, the next connect resumes
                catch (Exception exception)
                {
                    // unplugged in the middle shows as an I/O error: not a failure, the next connect resumes
                    bool gone;
                    lock (_gate) gone = entry.Volume is null;
                    if (!gone) HandledErrorLog.Report($"Volume index {entry.Id} ({volume.MountRoot}): catching up failed", exception);
                }
                finally
                {
                    removalNotice?.Dispose();
                    try { index.ReleaseWriter(); }   // the writer is open only for a job
                    catch (Exception exception) { HandledErrorLog.Report($"Volume index {entry.Id}: closing the writer failed", exception); }
                    bool close;
                    lock (_gate)
                    {
                        entry.Running = false;
                        close = entry.Volume is null && entry.Searches == 0;
                        Monitor.PulseAll(_gate);
                    }
                    if (close) CloseWhenIdle(entry);
                }
            }
        }
        catch (OperationCanceledException) { }
    }

    /// <summary>One catch-up of a connected volume's index with its folders.</summary>
    private void CatchUp(VolumeIndex entry, LocalVolume volume, LocalFileIndex index, List<string> relative, bool newPass,
        bool foldersChanged, bool timeLimited, CancellationToken token, Action onFoldersApplied)
    {
        // nothing is written - least of all deleted - unless the volume itself answers now
        if (!Directory.Exists(volume.AliasRoot)) return;
        token.ThrowIfCancellationRequested();
        var roots = relative.Select(r => LocalVolumes.AliasPath(volume, r).ToLowerInvariant().TrimEnd('\\')).ToList();
        string walkNeededFile = Path.Combine(entry.Directory, WalkNeededFileName);
        if (foldersChanged)
        {
            // the user's folder list changed (or the index is re-keyed to this volume's GUID): a new pass over the folders is owed
            // (marked first: a pass cut short later still owes it), then what is outside the configured folders - under them as
            // this volume's alias spells them - leaves (never because a folder could not be read)
            MarkWalkNeeded(walkNeededFile);
            TryDelete(LocalFileIndex.WalkStatePath(entry.Directory, StateLetter));   // a pass of the old list never resumes
            index.DeleteOutsideFolders(roots);
            onFoldersApplied();
        }
        if (roots.Count == 0) { TryDelete(walkNeededFile); return; }
        bool walkOwed = File.Exists(walkNeededFile);

        if (volume.IsNtfs)
        {
            JournalOutcome journal = TryJournalCatchUp(entry, volume, index, roots, walkNeededFile, token);
            lock (_gate) entry.NoJournal = journal == JournalOutcome.Unavailable;
            // the journal answered and no pass is owed: done (a reconnect's new pass is the journal's changes)
            if (journal == JournalOutcome.Done && !walkOwed) return;
            if (journal == JournalOutcome.WalkNeeded) walkOwed = true;
        }
        else lock (_gate) entry.NoJournal = true;

        // a pass cut short (unplugged mid-walk, a search's time limit) resumes from its checkpoint; else a new pass when owed (folders
        // added, a journal that could not answer), asked (reconnect, lost watcher events, a search) or due (a day)
        LocalFileIndex.DriveWalkNeed need = index.WalkNeedOf(StateLetter, index.Count() == 0);
        if (need == LocalFileIndex.DriveWalkNeed.None && (newPass || walkOwed)) need = LocalFileIndex.DriveWalkNeed.NewPass;
        if (need == LocalFileIndex.DriveWalkNeed.None) return;
        char letter = volume.Letter;
        // a search's walk runs at most SearchWalkFor once it has the drive - never when a pass is owed (folders changed, a journal
        // that could not answer): that one runs to the end
        TimeSpan? budget = timeLimited && !foldersChanged && !walkOwed ? SearchWalkFor : null;
        LastWalkFiles = index.WalkDriveResumable(StateLetter, need == LocalFileIndex.DriveWalkNeed.NewPass, null, WalkProgressForTest, token,
            roots: roots, gateDrive: letter != '\0' ? letter : StateLetter, gateKey: volume.Id, budget: budget);
        TryDelete(walkNeededFile);   // the pass completed (a cut-short one throws before this)
    }

    private static void MarkWalkNeeded(string path)
    {
        if (!File.Exists(path)) File.WriteAllText(path, "");
    }

    private enum JournalOutcome { Done, Unavailable, WalkNeeded }

    /// <summary>
    /// The NTFS change journal path (administrator, NTFS; the volume opened by its GUID, never by its letter): the records since the
    /// saved cursor, worked out by <see cref="LocalFileIndexJournalBatch"/> (only the folders above what changed are looked up, and a
    /// moved folder is listed; also one above a chosen folder: when that is renamed, the files of the chosen folder go). Unavailable without
    /// rights. WalkNeeded the first time (no cursor) and when the journal was recreated or wrapped past the cursor: the walk owed
    /// is marked (<paramref name="walkNeededFile"/>) BEFORE a fresh cursor is saved, so a walk cut short is resumed or redone, and
    /// the caller walks it - the windowed walk, never the volume's whole MFT in memory.
    /// </summary>
    private static JournalOutcome TryJournalCatchUp(VolumeIndex entry, LocalVolume volume, LocalFileIndex index, List<string> aliasRoots,
        string walkNeededFile, CancellationToken token)
    {
        string device = volume.AliasRoot;
        if (!LocalVolumes.IsAliasPath(device)) return JournalOutcome.Unavailable;   // a simulated volume (selftests)
        LocalVolumeUsnJournal.Cursor? now;
        try { now = LocalVolumeUsnJournal.Capture(device); }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or IOException or UnauthorizedAccessException) { now = null; }
        if (now is null) return JournalOutcome.Unavailable;   // no rights (or no journal): the walk

        string cursorFile = Path.Combine(entry.Directory, CursorFileName);
        LocalVolumeUsnJournal.Cursor? saved = ReadCursor(cursorFile);
        if (saved is null || !LocalVolumeUsnJournal.TryRead(device, saved.Value, out List<LocalVolumeUsnJournal.Change> records, out LocalVolumeUsnJournal.Cursor next))
        {
            // the first time, or recreated / wrapped past the cursor: a new pass of the walk lists the folders (owed until it completes);
            // the journal answers from this cursor on
            MarkWalkNeeded(walkNeededFile);
            WriteCursor(cursorFile, now.Value);
            return JournalOutcome.WalkNeeded;
        }
        bool walkOwed = false;
        var changes = ToFileIndex(records);
        if (changes.Count > 0)
        {
            LocalVolumeUsnJournal.Cursor end = next;
            try
            {
                index.ApplyVolumeJournalChanges(device, aliasRoots, changes, () => LocalVolumeUsnJournal.TryRead(device, end, out var later, out _)
                    ? ToFileIndex(later)
                    : throw new InvalidOperationException($"{device}: the USN journal cannot be read on"), () => { MarkWalkNeeded(walkNeededFile); walkOwed = true; }, token);
            }
            catch (InvalidOperationException exception) when (exception is not ObjectDisposedException)   // (that one: closed meanwhile)   the drive and its journal do not agree: the walk is right whatever the index holds
            {
                HandledErrorLog.Report($"Volume index {entry.Id}: the changes could not be worked out from the journal", exception);
                MarkWalkNeeded(walkNeededFile);
                WriteCursor(cursorFile, now.Value);
                return JournalOutcome.WalkNeeded;
            }
        }
        WriteCursor(cursorFile, next);
        return walkOwed ? JournalOutcome.WalkNeeded : JournalOutcome.Done;
    }

    /// <summary>The records of folders and of files that are indexed, as the file index's own journal reader gives them. Those of a file
    /// that was only written to are among them: its date is in the index.</summary>
    private static List<LocalFileIndexUsnJournal.ChangeRecord> ToFileIndex(List<LocalVolumeUsnJournal.Change> records)
    {
        var changes = new List<LocalFileIndexUsnJournal.ChangeRecord>();
        foreach (LocalVolumeUsnJournal.Change record in records)
            if (record.IsDirectory || LocalFileIndexMftCrawler.IsAllowedExtension(record.Name))
                changes.Add(LocalFileIndexUsnJournal.RecordOf(record.Frn, record.ParentFrn, record.Name, record.IsDirectory, record.Reason));
        return changes;
    }

    // ── folder watcher (fixed, not hot-pluggable volumes) ─────────────────

    private void StartWatcherLocked(VolumeIndex entry)
    {
        LocalVolume? volume = entry.Volume;
        if (volume is null || volume.IsHotPluggable || volume.Type != DriveType.Fixed || volume.Letter == '\0' || entry.Index is null || entry.Stop is null) return;
        LocalFileIndex index = entry.Index;
        try
        {
            entry.Watcher = new LocalFileIndexFolderWatcher(volume.Letter, (changes, ct) =>
            {
                List<string> mountRoots;
                lock (_gate)
                {
                    if (entry.Volume is null) return;
                    mountRoots = entry.Relative.Select(r => LocalVolumes.MountPath(entry.Volume, r)).ToList();
                }
                var mine = changes.Where(c => mountRoots.Any(r => LocalVolumes.IsUnderRoot(c.Path, r)))
                    .Select(c => new LocalFileIndexFolderWatcher.Change(c.Kind, LocalVolumes.ToAlias(new[] { volume }, c.Path) ?? c.Path)).ToList();
                if (mine.Count > 0) index.ApplyFolderChanges(mine, ct);
            }, (_, _) =>
            {
                lock (_gate) { entry.NewPassWanted = true; QueueLocked(entry); }   // lost events: a new pass
            }, entry.Stop.Token, (what, exception) => HandledErrorLog.Report($"Volume index {entry.Id}: {what}", exception ?? new IOException(what)));
        }
        catch (Exception exception)
        {
            HandledErrorLog.Report($"Volume index {entry.Id}: the folder watcher on {volume.MountRoot} could not start", exception);
        }
    }

    private static void StopWatcherLocked(VolumeIndex entry)
    {
        entry.Watcher?.Dispose();
        entry.Watcher = null;
    }

    /// <summary>Closes a disconnected entry's index once no job runs and no search reads it (the last one out closes it).</summary>
    private void CloseWhenIdle(VolumeIndex entry)
    {
        LocalFileIndex? index;
        lock (_gate)
        {
            if (entry.Running || entry.Searches > 0 || entry.Volume is not null) return;
            index = entry.Index;
            entry.Index = null;
        }
        index?.Dispose();
    }

    /// <summary>Closes an entry the user removed: its job is cancelled; the last of its job and searches closes the index; its folder
    /// is deleted once closed.</summary>
    private void Close(VolumeIndex entry, bool deleteDirectory)
    {
        lock (_gate)
        {
            entry.Volume = null;
            entry.Stop?.Cancel();
            StopWatcherLocked(entry);
            while (entry.Running || entry.Searches > 0) Monitor.Wait(_gate, 200);
        }
        CloseWhenIdle(entry);
        if (deleteDirectory && Directory.Exists(entry.Directory))
        {
            try { Directory.Delete(entry.Directory, recursive: true); }
            catch (Exception exception) when (exception is IOException or UnauthorizedAccessException)
            {
                HandledErrorLog.Report($"Volume index: could not delete {entry.Directory}", exception);
            }
        }
    }

    // ── files beside the app ──────────────────────────────────────────────

    private static void TryDelete(string path)
    {
        try { File.Delete(path); }
        catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) { HandledErrorLog.Report($"Volume index: could not delete {path}", exception); }
    }

    private static string DirectoryName(string id)
    {
        var sb = new StringBuilder();
        foreach (char c in id) if (char.IsAsciiLetterOrDigit(c) || c == '-') sb.Append(char.ToLowerInvariant(c));
        return sb.Length > 0 ? sb.ToString() : "volume";
    }

    private static string NormalizeRelative(string? relative) => (relative ?? "").Replace('/', '\\').Trim('\\');

    /// <summary>The folders, without those inside another (their files are under it already), sorted.</summary>
    private static List<string> TopFolders(IEnumerable<string> relative)
    {
        var all = relative.Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(r => r.Length).ToList();
        var top = new List<string>();
        foreach (string r in all)
            if (!top.Any(t => t.Length == 0 || string.Equals(t, r, StringComparison.OrdinalIgnoreCase) || r.StartsWith(t + "\\", StringComparison.OrdinalIgnoreCase)))
                top.Add(r);
        top.Sort(StringComparer.OrdinalIgnoreCase);
        return top;
    }

    private static void WriteVolumeFile(VolumeIndex entry)
    {
        Directory.CreateDirectory(entry.Directory);
        string path = Path.Combine(entry.Directory, "volume.txt");
        var sb = new StringBuilder();
        sb.Append(VolumeFileHeader).Append('\n').Append(entry.Id).Append('\n')
          .Append(entry.Serial.ToString(CultureInfo.InvariantCulture)).Append('\n').Append(entry.Label.Replace('\n', ' ')).Append('\n')
          .Append(entry.FoldersChanged ? "folders-changed" : "folders-applied").Append('\n')
          .Append(AliasLinePrefix).Append(entry.AliasId).Append('\n');
        foreach (string r in entry.Relative) sb.Append('>').Append(r).Append('\n');
        File.WriteAllText(path + ".new", sb.ToString(), new UTF8Encoding(false));
        File.Move(path + ".new", path, overwrite: true);
    }

    private static VolumeIndex? ReadVolumeFile(string directory)
    {
        string path = Path.Combine(directory, "volume.txt");
        if (!File.Exists(path)) return null;
        string[] lines = File.ReadAllLines(path, Encoding.UTF8);
        if (lines.Length < 5 || lines[0] != VolumeFileHeader) return null;
        uint.TryParse(lines[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out uint serial);
        string? alias = lines.Skip(5).FirstOrDefault(l => l.StartsWith(AliasLinePrefix, StringComparison.Ordinal))?[AliasLinePrefix.Length..];
        return new VolumeIndex
        {
            Id = lines[1],
            AliasId = string.IsNullOrEmpty(alias) ? lines[1] : alias,   // written before the alias line: the paths are under its own GUID
            Serial = serial,
            Label = lines[3],
            FoldersChanged = lines[4] != "folders-applied",
            Relative = lines.Skip(5).Where(l => l.StartsWith('>')).Select(l => l[1..]).ToList(),
            Directory = directory,
        };
    }

    private static LocalVolumeUsnJournal.Cursor? ReadCursor(string path)
    {
        try
        {
            if (!File.Exists(path)) return null;
            string[] lines = File.ReadAllLines(path);
            if (lines.Length < 2 || !ulong.TryParse(lines[0], NumberStyles.Integer, CultureInfo.InvariantCulture, out ulong journal)
                || !long.TryParse(lines[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out long next)) return null;
            return new LocalVolumeUsnJournal.Cursor(journal, next);
        }
        catch (IOException) { return null; }
    }

    private static void WriteCursor(string path, LocalVolumeUsnJournal.Cursor cursor)
    {
        File.WriteAllText(path + ".new", cursor.JournalId.ToString(CultureInfo.InvariantCulture) + "\n" + cursor.NextUsn.ToString(CultureInfo.InvariantCulture) + "\n");
        File.Move(path + ".new", path, overwrite: true);
    }

    // ── selftest seams (internal; KitveiHakodeshService.Tests sees them) ─

    /// <summary>Selftests: the files the last walk wrote (a resumed walk writes only the rest).</summary>
    internal static long LastWalkFiles;

    /// <summary>Selftests: called with the files the walk wrote so far (on the walk's thread).</summary>
    internal static Action<long>? WalkProgressForTest;

    /// <summary>Selftests: lowers the walk's checkpoint to see a resume on a small tree.</summary>
    internal static void SetWalkCheckpointForTest(int files) => LocalFileIndex.WalkCommitEveryFiles = files;

    /// <summary>Selftests: waits until no job is queued or running.</summary>
    internal void WaitIdle()
    {
        lock (_gate)
            while (_byId.Values.Any(e => e.Queued || e.Running || e.Opening) || _queue.Count > 0) Monitor.Wait(_gate, 100);
    }

    /// <summary>Selftests: the next search may queue its catch-up at once.</summary>
    internal void AllowSearchCatchUpForTest()
    {
        lock (_gate) foreach (VolumeIndex entry in _byId.Values) entry.LastCatchUpTicks = 0;
    }

    /// <summary>Selftests: the volume list changed (simulated volumes).</summary>
    internal void RefreshForTest(bool reconnect) => Refresh(startup: !reconnect);

    public void Dispose()
    {
        LocalVolumeWatcher.Changed -= OnVolumesChanged;
        _shutdown.Cancel();
        _queue.CompleteAdding();
        if (_worker is not null && !_worker.Join(DisposeJoin))
            HandledErrorLog.Report("Volume file indexes: the job did not stop in time; its index is left open", new TimeoutException());
        List<VolumeIndex> all;
        lock (_gate) all = _byId.Values.ToList();
        foreach (VolumeIndex entry in all)
        {
            LocalFileIndex? index;
            lock (_gate)
            {
                entry.Volume = null;
                StopWatcherLocked(entry);
                if (entry.Running) continue;
                index = entry.Index;
                entry.Index = null;
            }
            try { index?.Dispose(); }
            catch (Exception exception) { HandledErrorLog.Report($"Volume index {entry.Id}: closing failed", exception); }
        }
    }
}
