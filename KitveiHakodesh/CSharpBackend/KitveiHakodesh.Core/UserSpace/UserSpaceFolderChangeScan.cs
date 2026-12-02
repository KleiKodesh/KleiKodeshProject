using KitveiHakodesh.Core.FastDocView;
using MessagePack;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>One volume's change-journal position, as the page stores it with a search's results.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderVolumeCursor
{
    public string Drive { get; set; } = "";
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
/// created after the marker's time are the changed ones.
/// </summary>
public static class UserSpaceFolderChangeScan
{
    /// <summary>Clock and file-time granularity: a file written just before the marker's time is read again rather than missed.</summary>
    private static readonly long SlackTicks = TimeSpan.FromSeconds(2).Ticks;

    public static UserSpaceFolderChangeMarker Capture(IReadOnlyList<string> folders)
    {
        var marker = new UserSpaceFolderChangeMarker { UtcMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() };
        foreach (char drive in DrivesOf(folders))
        {
            UserSpaceFolderUsnJournal.Cursor? cursor = CaptureCursor(drive);
            if (cursor is { } c) marker.Cursors.Add(new UserSpaceFolderVolumeCursor { Drive = drive.ToString(), JournalId = c.JournalId.ToString(), NextUsn = c.NextUsn.ToString() });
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
        var next = new UserSpaceFolderChangeMarker { UtcMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() };
        var changed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var deleted = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var fullFolders = folders.Where(f => !string.IsNullOrWhiteSpace(f) && Path.IsPathRooted(f)).Select(f => Path.GetFullPath(f).TrimEnd('\\', '/')).ToList();
        var fullSkipped = skipped.Where(p => !string.IsNullOrWhiteSpace(p)).Select(p => Path.GetFullPath(p).TrimEnd('\\', '/')).ToList();
        bool InScope(string path) => fullFolders.Any(f => UserSpaceFolderTextSearch.IsSameOrUnder(path, f)) && !fullSkipped.Any(s => UserSpaceFolderTextSearch.IsSameOrUnder(path, s));
        bool Searchable(string name) => isScannedFile(name) && !name.StartsWith("~$", StringComparison.Ordinal);

        var timeScanDrives = new List<char>();
        bool usedJournal = false;
        foreach (char drive in DrivesOf(folders))
        {
            token.ThrowIfCancellationRequested();
            UserSpaceFolderVolumeCursor? stored = marker.Cursors.FirstOrDefault(c => c.Drive.Length == 1 && char.ToUpperInvariant(c.Drive[0]) == drive);
            if (stored is not null
                && UserSpaceFolderUsnJournal.TryRead(drive, new UserSpaceFolderUsnJournal.Cursor(ulong.Parse(stored.JournalId), long.Parse(stored.NextUsn)), out var records, out var after)
                && ReadJournal(drive, records, InScope, Searchable, changed, deleted))
            {
                next.Cursors.Add(new UserSpaceFolderVolumeCursor { Drive = drive.ToString(), JournalId = after.JournalId.ToString(), NextUsn = after.NextUsn.ToString() });
                usedJournal = true;
                continue;
            }
            // from now on the journal answers (when it can): the position is taken BEFORE the listing below, so nothing slips between them
            UserSpaceFolderUsnJournal.Cursor? fresh = CaptureCursor(drive);
            if (fresh is { } f) next.Cursors.Add(new UserSpaceFolderVolumeCursor { Drive = drive.ToString(), JournalId = f.JournalId.ToString(), NextUsn = f.NextUsn.ToString() });
            timeScanDrives.Add(drive);
        }

        if (timeScanDrives.Count > 0 || folders.Any(f => DriveOf(f) == '\0'))
        {
            long since = DateTimeOffset.FromUnixTimeMilliseconds(marker.UtcMs).UtcDateTime.Ticks - SlackTicks;
            // folders without a drive letter (network shares) have no journal here: they are always listed
            var scoped = folders.Where(f => DriveOf(f) == '\0' || timeScanDrives.Contains(DriveOf(f))).ToList();
            foreach (string path in UserSpaceFolderTextSearch.ListFiles(scoped, skipped, token, isListedFile: isScannedFile))
            {
                var info = new FileInfo(path);
                if (Math.Max(info.LastWriteTimeUtc.Ticks, info.CreationTimeUtc.Ticks) >= since || differsFromStored?.Invoke(path, info) == true) changed.Add(path);
            }
        }

        foreach (string path in knownPaths)
            if (!File.Exists(path)) deleted.Add(path);
        changed.ExceptWith(deleted);
        return new UserSpaceFolderChanges { Changed = changed.ToList(), Deleted = deleted.ToList(), Marker = next, UsedJournal = usedJournal };
    }

    /// <summary>Sorts a volume's journal records into changed and deleted files inside the scope. False when a FOLDER was created, moved
    /// or deleted: the files under it changed paths without a record each, so the volume is listed by file times instead.</summary>
    private static bool ReadJournal(char drive, List<UserSpaceFolderUsnJournal.Change> records, Func<string, bool> inScope, Func<string, bool> searchable,
        HashSet<string> changed, HashSet<string> deleted)
    {
        const uint Structural = UserSpaceFolderUsnJournal.ReasonFileCreate | UserSpaceFolderUsnJournal.ReasonFileDelete
            | UserSpaceFolderUsnJournal.ReasonRenameOldName | UserSpaceFolderUsnJournal.ReasonRenameNewName;
        var parentPaths = new Dictionary<ulong, string?>();
        string? ParentPath(ulong frn)
        {
            if (!parentPaths.TryGetValue(frn, out string? path)) parentPaths[frn] = path = UserSpaceFolderUsnJournal.PathOf(drive, frn);
            return path;
        }

        var seenFrn = new HashSet<ulong>();
        var gone = new List<string>();
        var here = new List<string>();
        foreach (UserSpaceFolderUsnJournal.Change record in records)
        {
            if (record.IsDirectory)
            {
                if ((record.Reason & Structural) != 0) return false;
                continue;
            }
            if (!searchable(record.Name)) continue;
            if ((record.Reason & (UserSpaceFolderUsnJournal.ReasonFileDelete | UserSpaceFolderUsnJournal.ReasonRenameOldName)) != 0)
            {
                string? parent = ParentPath(record.ParentFrn);
                if (parent is not null) gone.Add(Path.Combine(parent, record.Name));
            }
            else if (seenFrn.Add(record.Frn))
            {
                string? path = UserSpaceFolderUsnJournal.PathOf(drive, record.Frn);
                if (path is not null) here.Add(path);
            }
        }
        foreach (string path in gone) if (inScope(path) && !File.Exists(path)) deleted.Add(path);
        foreach (string path in here) if (inScope(path)) changed.Add(path);
        return true;
    }

    private static UserSpaceFolderUsnJournal.Cursor? CaptureCursor(char drive)
    {
        try { return UserSpaceFolderUsnJournal.Capture(drive); }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static IEnumerable<char> DrivesOf(IReadOnlyList<string> folders) =>
        folders.Select(DriveOf).Where(d => d != '\0').Distinct();

    /// <summary>The drive letter of a local path, or NUL (a network path has no change journal here).</summary>
    private static char DriveOf(string path) =>
        path.Length >= 2 && path[1] == ':' && char.IsAsciiLetter(path[0]) ? char.ToUpperInvariant(path[0]) : '\0';
}
