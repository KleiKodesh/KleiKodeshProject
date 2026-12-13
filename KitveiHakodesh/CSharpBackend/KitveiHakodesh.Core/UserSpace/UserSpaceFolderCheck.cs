using KitveiHakodesh.Core.LocalFiles;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>Result of checking a folder the user wants as a UserSpace root
/// (checkUserSpaceFolder wire shape).</summary>
[MessagePack.MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderCheckResult
{
    /// <summary>True when the file index covers the folder, so its files can be searched.</summary>
    public bool Covered { get; set; }
    /// <summary>"" when covered; else "notFound", "notIndexedDrive", "excluded" or "systemFolder".</summary>
    public string Reason { get; set; } = "";
    /// <summary>The folder's volume when it is not the system drive: the root is kept by this identity (found whatever letter the
    /// drive gets, hidden while it is not connected). Null on the system drive (kept by its path).</summary>
    public LocalVolumeFolder? Volume { get; set; }
    /// <summary>The folder's path as Windows spells it now (real casing).</summary>
    public string Folder { get; set; } = "";
}

/// <summary>
/// Whether the local file index covers a folder: it exists, sits on a drive the index crawls
/// (NTFS), is not under one of the user's excluded folders, and has no segment the crawler
/// skips (system folders). Same rules the index itself applies, read from the same places.
/// </summary>
public static class UserSpaceFolderCheck
{
    public static UserSpaceFolderCheckResult Check(string folder, IList<string> excludedFolders)
    {
        string full;
        try
        {
            if (string.IsNullOrWhiteSpace(folder) || !Path.IsPathRooted(folder)) return NotCovered("notFound");
            full = Path.GetFullPath(folder).TrimEnd('\\', '/');
            if (!Directory.Exists(full)) return NotCovered("notFound");
        }
        catch
        {
            return NotCovered("notFound");
        }

        string root = Path.GetPathRoot(full) ?? "";
        LocalVolumeFolder? identity = null;
        bool onOwnVolumeIndex = false;
        IReadOnlyList<LocalVolume> volumes = LocalVolumeWatcher.CheckNow();
        if (LocalVolumes.Containing(volumes, full) is { IsSystem: false } volume)
        {
            identity = new LocalVolumeFolder
            {
                VolumeId = volume.Id, VolumeSerial = volume.Serial, VolumeLabel = volume.Label,
                RelativePath = LocalVolumes.RelativePath(volume, full) ?? "",
            };
            // a drive the shared index does not crawl (removable, or not NTFS): the folder gets its own per-volume index
            onOwnVolumeIndex = !LocalVolumeFileIndexes.IsCoveredBySharedIndex(volume);
            root = volume.MountRoot;
        }
        var result = Covered(full, root, onOwnVolumeIndex, excludedFolders);
        result.Volume = result.Covered ? identity : null;
        result.Folder = full;
        return result;
    }

    private static UserSpaceFolderCheckResult Covered(string full, string root, bool onOwnVolumeIndex, IList<string> excludedFolders)
    {
        bool onIndexedDrive = onOwnVolumeIndex;
        foreach (var drive in LocalFileIndexMftCrawler.GetNtfsDrives())
            if (string.Equals(drive.Name.TrimEnd('\\'), root.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
            { onIndexedDrive = true; break; }
        if (!onIndexedDrive) return NotCovered("notIndexedDrive");

        if (LocalFileIndexExcludedFolders.IsExcluded(full, excludedFolders)) return NotCovered("excluded");

        // Every segment below the drive root, the folder's own name included.
        foreach (var segment in (full.Length > root.Length ? full.Substring(root.Length) : "").Split(['\\', '/'], StringSplitOptions.RemoveEmptyEntries))
            if (LocalFileIndexMftCrawler.IsSkippedDirectoryName(segment)) return NotCovered("systemFolder");

        return new UserSpaceFolderCheckResult { Covered = true };
    }

    private static UserSpaceFolderCheckResult NotCovered(string reason) => new() { Reason = reason };
}
