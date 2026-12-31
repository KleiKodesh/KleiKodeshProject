using KitveiHakodesh.Core.FastDocView;
using KitveiHakodesh.Core.LocalFiles;
using global::FastDocView;
using MessagePack;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>One volume's change-journal position, as the page stores it with a search's results.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderVolumeCursor
{
    public string Drive { get; set; } = "";
    /// <summary>The volume's GUID: the cursor is found by it first, so it still answers after the drive comes back under another
    /// letter ("" in markers stored before; those match by <see cref="Drive"/>).</summary>
    public string VolumeId { get; set; } = "";
    /// <summary>Decimal text: these are 64-bit numbers, more than the page's numbers hold exactly.</summary>
    public string JournalId { get; set; } = "0";
    public string NextUsn { get; set; } = "0";
}

/// <summary>"The moment the files were read": the journal positions (where the journal can be read) and the time. Taken BEFORE a
/// search starts, so a file written while it runs is found again by the next scan.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderChangeMarker
{
    public List<UserSpaceFolderVolumeCursor> Cursors { get; set; } = new();
    /// <summary>Unix milliseconds.</summary>
    public long UtcMs { get; set; }
    /// <summary>FastDocView's text version the files were read with (<see cref="WordDocumentIndexing.TextVersion"/>; 0 in markers stored
    /// before): the files a newer one reads differently - other block numbers, more text - count as changed in the next scan.</summary>
    public int TextVersion { get; set; }
    /// <summary>The same for PDFs (<see cref="PdfText.PdfiumTextExtractor.TextVersion"/>).</summary>
    public int PdfTextVersion { get; set; }
}

/// <summary>What changed under the folders since a marker, and the marker to scan from next time.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderChanges
{
    /// <summary>Files written or created (and files renamed to a searchable name) since the marker: to be searched again.</summary>
    public List<string> Changed { get; set; } = new();
    /// <summary>Files that held hits and are gone (deleted, or renamed away).</summary>
    public List<string> Deleted { get; set; } = new();
    public UserSpaceFolderChangeMarker Marker { get; set; } = new();
    /// <summary>The NTFS change journal answered for at least one volume (the rest was found by file times).</summary>
    public bool UsedJournal { get; set; }
}

/// <summary>
/// Finds the files that changed since a search read them, so a stored search is brought up to date by reading only those. Per volume
/// the NTFS change journal tells it at once (it needs administrator rights); where the journal cannot be read - no rights, not NTFS,
/// recreated or wrapped, or a folder was created, moved or deleted - the files under the folders are listed and those written or
/// created after the marker's time are the changed ones. The files of a type FastDocView has come to read differently since the marker
/// (<see cref="UserSpaceFolderChangeMarker.TextVersion"/>) are changed ones too: found by listing the folders once, only those are read again.
/// </summary>
public static class UserSpaceFolderChangeScan
{
    /// <summary>Clock and file-time granularity: a file written just before the marker's time is read again rather than missed.</summary>
    private static readonly long SlackTicks = TimeSpan.FromSeconds(2).Ticks;

    private static UserSpaceFolderChangeMarker NewMarker() => new()
    {
        UtcMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
        TextVersion = WordDocumentIndexing.TextVersion,
        PdfTextVersion = PdfText.PdfiumTextExtractor.TextVersion,
    };

    public static UserSpaceFolderChangeMarker Capture(IReadOnlyList<string> folders)
    {
        UserSpaceFolderChangeMarker marker = NewMarker();
        IReadOnlyList<LocalVolume> volumes = LocalVolumeWatcher.Volumes;
        foreach (string drive in DevicesOf(folders, volumes))
        {
            LocalVolumeUsnJournal.Cursor? cursor = CaptureCursor(drive);
            if (cursor is { } c) marker.Cursors.Add(NewCursor(drive, c, volumes));
        }
        return marker;
    }

    /// <param name="knownPaths">The files the stored results have hits in: the ones that no longer exist are reported deleted.</param>
    /// <param name="isScannedFile">Which files count (by path); null = every file FastDocView reads (<see cref="FastDocViewFileTypes"/>).</param>
    /// <param name="differsFromStored">Without the journal (listed by file times): also a changed file, a known one whose size or write time differs
    /// from what the caller stored. A file copied over another keeps its source's old write time and creation time, so the times alone miss it.</param>
    public static UserSpaceFolderChanges Scan(IReadOnlyList<string> folders, IReadOnlyCollection<string> skipped,
        UserSpaceFolderChangeMarker marker, IReadOnlyCollection<string> knownPaths, CancellationToken token = default,
        Func<string, bool>? isScannedFile = null, Func<string, FileInfo, bool>? differsFromStored = null)
    {
        isScannedFile ??= FastDocViewFileTypes.IsSupported;
        UserSpaceFolderChangeMarker next = NewMarker();
        bool arePdfsReadDifferently = marker.PdfTextVersion < PdfText.PdfiumTextExtractor.TextVersion && isScannedFile("a.pdf");
        bool IsReadDifferently(string path) => WordDocumentIndexing.TextVersionOf(path) > marker.TextVersion
            || arePdfsReadDifferently && UserSpaceFolderIndexPass.IsPdf(path);
        var changed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var deleted = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var fullFolders = folders.Where(f => !string.IsNullOrWhiteSpace(f) && Path.IsPathRooted(f)).Select(f => Path.GetFullPath(f).TrimEnd('\\', '/')).ToList();
        var fullSkipped = skipped.Where(p => !string.IsNullOrWhiteSpace(p)).Select(p => Path.GetFullPath(p).TrimEnd('\\', '/')).ToList();
        bool InScope(string path) => UserSpaceFolderTextSearch.IsInScope(path, fullFolders, fullSkipped);
        bool Searchable(string name) => isScannedFile(name) && !name.StartsWith("~$", StringComparison.Ordinal);

        var timeScanDrives = new List<string>();
        bool usedJournal = false;
        IReadOnlyList<LocalVolume> volumes = LocalVolumeWatcher.Volumes;
        foreach (string drive in DevicesOf(folders, volumes))
        {
            token.ThrowIfCancellationRequested();
            // by the volume first (the same drive under another letter), else by the letter (markers stored before)
            string volumeId = VolumeIdOf(drive, volumes);
            UserSpaceFolderVolumeCursor? stored = volumeId.Length > 0 ? marker.Cursors.FirstOrDefault(c => string.Equals(c.VolumeId, volumeId, StringComparison.OrdinalIgnoreCase)) : null;
            stored ??= drive.Length == 2 ? marker.Cursors.FirstOrDefault(c => c.VolumeId.Length == 0 && c.Drive.Length == 1 && char.ToUpperInvariant(c.Drive[0]) == drive[0]) : null;
            // the journal's paths under the letter; a folder kept by identity is compared under its volume's alias
            string ToScope(string path) => ScopeForm(path, fullFolders, volumes);
            if (stored is not null
                && LocalVolumeUsnJournal.TryRead(drive, new LocalVolumeUsnJournal.Cursor(ulong.Parse(stored.JournalId), long.Parse(stored.NextUsn)), out var records, out var after)
                && ReadJournal(drive, records, InScope, Searchable, changed, deleted, ToScope))
            {
                next.Cursors.Add(NewCursor(drive, after, volumes));
                usedJournal = true;
                continue;
            }
            // from now on the journal answers (when it can): the position is taken BEFORE the listing below, so nothing slips between them
            LocalVolumeUsnJournal.Cursor? fresh = CaptureCursor(drive);
            if (fresh is { } f) next.Cursors.Add(NewCursor(drive, f, volumes));
            timeScanDrives.Add(drive);
        }

        if (timeScanDrives.Count > 0 || folders.Any(f => DeviceOf(f, volumes).Length == 0))
        {
            long since = DateTimeOffset.FromUnixTimeMilliseconds(marker.UtcMs).UtcDateTime.Ticks - SlackTicks;
            // folders without a drive letter (network shares) have no journal here: they are always listed
            var scoped = folders.Where(f => DeviceOf(f, volumes) is var d && (d.Length == 0 || timeScanDrives.Contains(d))).ToList();
            foreach (string path in UserSpaceFolderTextSearch.ListFiles(scoped, skipped, token, isListedFile: isScannedFile))
            {
                var info = new FileInfo(path);
                if (Math.Max(info.LastWriteTimeUtc.Ticks, info.CreationTimeUtc.Ticks) >= since || differsFromStored?.Invoke(path, info) == true) changed.Add(path);
            }
        }

        // also the ones without hits: a text read only now may hold the words
        if (marker.TextVersion < WordDocumentIndexing.TextVersion || arePdfsReadDifferently)
            foreach (string path in UserSpaceFolderTextSearch.ListFiles(folders, skipped, token, isListedFile: path => isScannedFile(path) && IsReadDifferently(path)))
                changed.Add(path);

        foreach (string path in knownPaths)
            if (!File.Exists(path)) deleted.Add(path);
        changed.ExceptWith(deleted);
        return new UserSpaceFolderChanges { Changed = changed.ToList(), Deleted = deleted.ToList(), Marker = next, UsedJournal = usedJournal };
    }

    /// <summary>Sorts a volume's journal records into changed and deleted files inside the scope. False when a FOLDER was created, moved
    /// or deleted: the files under it changed paths without a record each, so the volume is listed by file times instead.</summary>
    private static bool ReadJournal(string drive, List<LocalVolumeUsnJournal.Change> records, Func<string, bool> inScope, Func<string, bool> searchable,
        HashSet<string> changed, HashSet<string> deleted, Func<string, string> toScope)
    {
        const uint Structural = LocalVolumeUsnJournal.ReasonFileCreate | LocalVolumeUsnJournal.ReasonFileDelete
            | LocalVolumeUsnJournal.ReasonRenameOldName | LocalVolumeUsnJournal.ReasonRenameNewName;
        var parentPaths = new Dictionary<ulong, string?>();
        string? ParentPath(ulong frn)
        {
            if (!parentPaths.TryGetValue(frn, out string? path)) parentPaths[frn] = path = LocalVolumeUsnJournal.PathOf(drive, frn);
            return path;
        }

        var seenFrn = new HashSet<ulong>();
        var gone = new List<string>();
        var here = new List<string>();
        foreach (LocalVolumeUsnJournal.Change record in records)
        {
            if (record.IsDirectory)
            {
                if ((record.Reason & Structural) != 0) return false;
                continue;
            }
            if (!searchable(record.Name)) continue;
            if ((record.Reason & (LocalVolumeUsnJournal.ReasonFileDelete | LocalVolumeUsnJournal.ReasonRenameOldName)) != 0)
            {
                string? parent = ParentPath(record.ParentFrn);
                if (parent is not null) gone.Add(Path.Combine(parent, record.Name));
            }
            else if (seenFrn.Add(record.Frn))
            {
                string? path = LocalVolumeUsnJournal.PathOf(drive, record.Frn);
                if (path is not null) here.Add(path);
            }
        }
        foreach (string path in gone.Select(toScope)) if (inScope(path) && !File.Exists(path)) deleted.Add(path);
        foreach (string path in here.Select(toScope)) if (inScope(path)) changed.Add(path);
        return true;
    }

    private static LocalVolumeUsnJournal.Cursor? CaptureCursor(string drive)
    {
        try { return LocalVolumeUsnJournal.Capture(drive); }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static UserSpaceFolderVolumeCursor NewCursor(string drive, LocalVolumeUsnJournal.Cursor cursor, IReadOnlyList<LocalVolume> volumes) => new()
    {
        Drive = drive.Length == 2 ? drive[..1] : "",
        VolumeId = VolumeIdOf(drive, volumes),
        JournalId = cursor.JournalId.ToString(),
        NextUsn = cursor.NextUsn.ToString(),
    };

    /// <summary>The GUID of the volume a journal device names ("E:" or an alias root), "" when not connected.</summary>
    private static string VolumeIdOf(string drive, IReadOnlyList<LocalVolume> volumes) =>
        (drive.Length == 2 ? volumes.FirstOrDefault(v => v.Letter == char.ToUpperInvariant(drive[0])) : LocalVolumes.Containing(volumes, drive))?.Id ?? "";

    /// <summary>A journal path (under the drive letter) as the folders spell it: under the volume's alias when a folder on that
    /// volume is kept by identity.</summary>
    private static string ScopeForm(string path, List<string> folders, IReadOnlyList<LocalVolume> volumes)
    {
        string? alias = LocalVolumes.ToAlias(volumes, path);
        return alias is not null && folders.Any(f => UserSpaceFolderTextSearch.IsSameOrUnder(alias, f)) ? alias : path;
    }

    private static IEnumerable<string> DevicesOf(IReadOnlyList<string> folders, IReadOnlyList<LocalVolume> volumes) =>
        folders.Select(f => DeviceOf(f, volumes)).Where(d => d.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase);

    /// <summary>The volume a folder's journal is read from: "E:" for a path under a letter, the volume's alias root for a folder kept
    /// by identity (opened by its GUID, never by a letter that may be stale; its journal paths then come back under the alias), or ""
    /// (a network path, or a drive not connected: no change journal here).</summary>
    private static string DeviceOf(string path, IReadOnlyList<LocalVolume> volumes)
    {
        if (path.Length >= 2 && path[1] == ':' && char.IsAsciiLetter(path[0])) return char.ToUpperInvariant(path[0]) + ":";
        return LocalVolumes.IsAliasPath(path) && LocalVolumes.Containing(volumes, path) is { } volume ? volume.AliasRoot : "";
    }
}
