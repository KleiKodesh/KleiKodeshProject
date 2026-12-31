using KitveiHakodesh.Core.Common;
using KitveiHakodesh.Core.LocalFiles;
using KitveiHakodesh.Search;
using KitveiHakodesh.SeforimDbReading.SeforimDbFullTextSearch;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>Importing an index built by another installation or computer (the files: <see cref="UserSpaceFolderIndexImport"/>).</summary>
public sealed partial class UserSpaceFolderIndexes
{
    private readonly SemaphoreSlim _importGate = new(1, 1);
    /// <summary>Imports running or waiting: work that closing the app must not cut short (<see cref="IsBusy"/>).</summary>
    private int _importsRunning;

    /// <summary>The indexes in a folder the user picked, without the ones in use here.</summary>
    public async Task<UserSpaceFolderIndexFoundList> FindImportableAsync(string picked)
    {
        await Opened().ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(picked) || !Directory.Exists(picked)) throw new DirectoryNotFoundException($"Not a folder on this computer: {picked}");
        return await Task.Run(() => new UserSpaceFolderIndexFoundList
        {
            Indexes = UserSpaceFolderIndexImport.Search(picked).Where(f => !IsOwn(f.Directory))
                .Select(f => UserSpaceFolderIndexImport.Describe(f.Directory, f.Meta)).ToList(),
        }).ConfigureAwait(false);
    }

    private bool IsOwn(string directory)
    {
        lock (_gate)
            return _entries.Concat(_resetting).Any(e => UserSpaceFolderIndexLocations.SamePath(e.Directory, directory))
                || _unopenable.Any(u => UserSpaceFolderIndexLocations.SamePath(u.Directory, directory));
    }

    /// <summary>
    /// Copies the index in <paramref name="source"/> here as the index of <paramref name="folder"/>, which holds the same files, wherever
    /// they were there. It can be searched at once, and a pass reads the files that differ. The copy is made and checked beside its place
    /// first: until it is ready the folder's present index stays in use, and one that cannot be taken in changes nothing.
    /// </summary>
    /// <param name="replace">The folder's present index may go.</param>
    public async Task<UserSpaceFolderIndexImportResult> ImportAsync(string source, string folder, bool replace)
    {
        await Opened().ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(folder) || !Path.IsPathRooted(folder) || !Directory.Exists(folder))
            throw new DirectoryNotFoundException($"Not a folder on this computer: {folder}");
        UserSpaceFolderIndexMeta from = UserSpaceFolderIndexMeta.TryRead(source) ?? throw new InvalidDataException($"No folder index in {source}");
        if (IsOwn(source)) throw new InvalidOperationException($"The index in {source} is already in use here.");
        string location = UserSpaceFolderIndexImport.PlaceOf(source, from);
        IReadOnlyList<LocalVolume> volumes = LocalVolumeWatcher.Volumes;
        string real = UserSpaceFolderIndexPaths.RealCasing(folder);
        LocalVolume? volume = null;
        if (LocalVolumes.ToAlias(volumes, real) is { } alias)
        {
            volume = LocalVolumes.Containing(volumes, real);
            real = alias;
        }
        UserSpaceFolderIndexImportResult Result(string outcome, string shown) => new() { Outcome = outcome, Folder = External(shown, volumes) };

        Interlocked.Increment(ref _importsRunning);
        try { await _importGate.WaitAsync().ConfigureAwait(false); }
        catch { Interlocked.Decrement(ref _importsRunning); throw; }
        try
        {
            if (Refusal() is { } early) return early;
            string directory = UserSpaceFolderIndexPaths.DirectoryOf(UserSpaceFolderIndexLocations.Root(location), real);
            string copy = directory + ".import" + UserSpaceFolderIndexLocations.MovingSuffix;   // one left by a crash is deleted at the next start; not a move's own name
            bool taken = false;
            try
            {
                bool usable = await Task.Run(() =>
                {
                    if (Directory.Exists(copy)) Directory.Delete(copy, recursive: true);
                    UserSpaceFolderIndexImport.Copy(source, copy);
                    if (!UserSpaceFolderIndexImport.Relocate(copy, from.Folder, real)) return false;
                    // no marker: the pass lists the whole folder and compares every file's stamp. The PDFs that still waited for
                    // their text have no document, so it finds them too
                    new UserSpaceFolderIndexMeta
                    {
                        Folder = real, Location = location, LastPassUtcMs = from.LastPassUtcMs,
                        VolumeId = volume?.Id ?? "", VolumeSerial = volume?.Serial ?? 0, VolumeLabel = volume?.Label ?? "",
                        LastMountPath = volume is null ? "" : LocalVolumes.ToMount(volumes, real),
                    }.Write(copy);
                    return true;
                }).ConfigureAwait(false);
                if (!usable) return Result(UserSpaceFolderIndexImportResult.OlderLayout, real);

                await _membershipGate.WaitAsync().ConfigureAwait(false);
                try
                {
                    if (Refusal() is { } late) return late;   // an index was added while the copy was made
                    if (!UserSpaceFolderIndexLocations.SamePath(Path.GetDirectoryName(directory)!, UserSpaceFolderIndexLocations.Root(location)))
                        throw new InvalidOperationException("The folder the indexes are kept in was changed meanwhile.");
                    DropHeldElsewhere(copy, real, volumes);
                    await TakeInAsync(copy, directory, real, volumes).ConfigureAwait(false);
                    taken = true;
                }
                finally { _membershipGate.Release(); }
                NotifyStatus();
                return Result(UserSpaceFolderIndexImportResult.Imported, real);
            }
            finally { if (!taken) DeleteDirectoryReporting(copy); }
        }
        finally
        {
            _importGate.Release();
            Interlocked.Decrement(ref _importsRunning);
        }

        // one whose meta file cannot be read has no folder: it is known by its directory
        bool IsBrokenOf(string brokenFolder, string brokenDirectory) => string.Equals(brokenFolder, real, StringComparison.OrdinalIgnoreCase)
            || UserSpaceFolderIndexLocations.SamePath(brokenDirectory, UserSpaceFolderIndexPaths.DirectoryOf(UserSpaceFolderIndexLocations.Root(location), real));

        // why the folder does not get this index; null = it does
        UserSpaceFolderIndexImportResult? Refusal()
        {
            UserSpaceFolderIndexEntry? holder = Entries().Where(e => IsInside(real, e, volumes)).MaxBy(e => e.Folder.Length);
            if (holder is not null && !Holds(real, holder, volumes)) return Result(UserSpaceFolderIndexImportResult.Inside, holder.Folder);
            bool broken;
            lock (_gate) broken = _unopenable.Any(u => IsBrokenOf(u.Folder, u.Directory));
            return !replace && (holder is not null || broken) ? Result(UserSpaceFolderIndexImportResult.Exists, real) : null;
        }
    }

    /// <summary>Takes out of the copy the files of indexed folders inside its folder (they stay in theirs), and refuses it when a document
    /// of it is in another open index still: the indexes are searched as one, in which a document's number may be there once.</summary>
    private void DropHeldElsewhere(string copy, string real, IReadOnlyList<LocalVolume> volumes)
    {
        List<UserSpaceFolderIndexEntry> others = Entries().Where(e => !(Holds(real, e, volumes) && IsInside(real, e, volumes))).ToList();
        List<UserSpaceFolderIndexEntry> inner = others.Where(e => Holds(real, e, volumes)).ToList();
        using UserSpaceIndex index = UserSpaceIndex.Open(UserSpaceFolderIndexPaths.EngineDirectory(copy));
        Dictionary<long, UserDocumentInfo> kept = index.Documents().ToDictionary(d => d.BookId);
        var dropped = new List<string>();
        void Drop(UserDocumentInfo document) { kept.Remove(document.BookId); dropped.Add(document.Path); }
        foreach (UserDocumentInfo document in kept.Values.Where(d => inner.Any(e => IsInside(UserSpaceFolderIndexPaths.WindowsForm(d.Path), e, volumes))).ToList()) Drop(document);
        foreach (UserSpaceFolderIndexEntry other in others)
            foreach (UserDocumentInfo theirs in other.Engine.Documents())
            {
                if (!kept.TryGetValue(theirs.BookId, out UserDocumentInfo? ours)) continue;
                // a number is made from the path and the stamp: the same stamp is the same document, another one met it by chance -
                // that file is left to the pass, which gives it a free number
                if (theirs.Stamp == ours.Stamp) throw new InvalidOperationException($"This index is already in use here, for {External(other.Folder, volumes)}.");
                Drop(ours);
            }
        if (dropped.Count == 0) return;
        using UserSpaceWriter writer = index.OpenWriter(0);
        writer.DeleteDocuments(dropped);
        writer.Commit();
    }

    /// <summary>Puts the finished copy in its place and opens it. The folder's present index steps aside for it, and comes back when it cannot be opened.</summary>
    private async Task TakeInAsync(string copy, string directory, string real, IReadOnlyList<LocalVolume> volumes)
    {
        UserSpaceFolderIndexEntry? old;
        (string Folder, string Directory, string Location, string Error) broken;
        lock (_gate)
        {
            old = _entries.FirstOrDefault(e => Holds(real, e, volumes) && IsInside(real, e, volumes));
            broken = _unopenable.FirstOrDefault(u => string.Equals(u.Folder, real, StringComparison.OrdinalIgnoreCase)
                || UserSpaceFolderIndexLocations.SamePath(u.Directory, directory));
            if (old is not null)
            {
                _entries.Remove(old);
                _resetting = [old];   // a pass of an outer folder meanwhile still leaves its files out
            }
        }
        string? oldDirectory = old?.Directory ?? broken.Directory;
        // not the suffix the next start deletes: after a crash in the middle, that start opens the index from here
        string aside = directory + ".old-" + Guid.NewGuid().ToString("N");
        bool isAside = false;
        try
        {
            if (old is not null) await CloseEntryAsync(old).ConfigureAwait(false);
            UserSpaceFolderIndexEntry entry;
            try
            {
                if (oldDirectory is not null && UserSpaceFolderIndexLocations.SamePath(oldDirectory, directory))
                {
                    Directory.Move(directory, aside);
                    isAside = true;
                }
                else if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true);   // a leftover no meta file claims
                Directory.Move(copy, directory);
                entry = OpenEntry(directory, UserSpaceFolderIndexMeta.TryRead(directory)!, volumes);
            }
            catch
            {
                string at = oldDirectory ?? "";
                if (isAside)
                {
                    DeleteDirectoryReporting(directory);
                    try { Directory.Move(aside, directory); }
                    catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                    {
                        HandledErrorLog.Report($"Folder index import: the index of {real} stays in {aside}", e);
                        at = aside;
                    }
                }
                if (old is not null)
                {
                    try
                    {
                        UserSpaceFolderIndexEntry back = OpenEntry(at, old.Meta, volumes);
                        lock (_gate) _entries.Add(back);
                        QueuePass(back);
                    }
                    catch (Exception e)
                    {
                        HandledErrorLog.Report($"Folder index import: could not open the index of {real} again ({at})", e);
                        lock (_gate) _unopenable.Add((old.Folder, at, UserSpaceFolderIndexLocations.Of(old.Meta), e.ToString()));
                    }
                }
                else if (at == aside)
                    lock (_gate) { _unopenable.Remove(broken); _unopenable.Add((broken.Folder, at, broken.Location, broken.Error)); }
                throw;
            }
            lock (_gate)
            {
                if (broken.Directory is not null) _unopenable.Remove(broken);
                _entries.Add(entry);
            }
            if (isAside) DeleteDirectoryReporting(aside);
            else if (oldDirectory is not null) DeleteDirectoryReporting(oldDirectory);
            QueuePass(entry);
        }
        finally { lock (_gate) _resetting = new(); }
    }
}
