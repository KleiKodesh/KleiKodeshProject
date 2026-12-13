using System.Runtime.InteropServices;
using System.Text;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>One mounted volume with a drive letter, by its identity (not by its letter).</summary>
public sealed class LocalVolume
{
    /// <summary>The volume GUID, lower case with braces ("{1b2c...}"): stays the same when the letter changes.</summary>
    public string Id { get; init; } = "";
    /// <summary>The file system's serial number (the cross-check of <see cref="Id"/>; 0 = unknown).</summary>
    public uint Serial { get; init; }
    public string Label { get; init; } = "";
    /// <summary>"NTFS", "FAT32", "exFAT"...</summary>
    public string Format { get; init; } = "";
    public DriveType Type { get; init; }
    /// <summary>Where it is mounted now, e.g. "E:\" (always one trailing separator).</summary>
    public string MountRoot { get; init; } = "";
    /// <summary>Its letter-free path, e.g. "\\?\Volume{1b2c...}\" (always one trailing separator): a real path that reads the same
    /// files whatever letter the volume has.</summary>
    public string AliasRoot { get; init; } = "";
    /// <summary>The Windows system drive: kept by its letter, never by identity.</summary>
    public bool IsSystem { get; init; }
    /// <summary>Can be pulled out while running: removable media, or a disk on a USB / FireWire / SD / MMC bus or a hot-plug port
    /// (an external USB hard disk or SSD reports DriveType.Fixed and is hot-pluggable all the same).</summary>
    public bool IsHotPluggable { get; init; }
    public bool IsNtfs => string.Equals(Format, "NTFS", StringComparison.OrdinalIgnoreCase);
    /// <summary>The drive letter of <see cref="MountRoot"/> (upper case), or NUL for a simulated volume.</summary>
    public char Letter => MountRoot.Length >= 2 && MountRoot[1] == ':' && char.IsAsciiLetter(MountRoot[0]) ? char.ToUpperInvariant(MountRoot[0]) : '\0';
}

/// <summary>
/// The volumes mounted now, read from Windows each time (GetVolumeNameForVolumeMountPoint + GetVolumeInformation: microseconds per
/// drive, nothing kept), and the mapping between a path under a volume's letter and the same path under its letter-free alias.
/// A volume is found by its GUID (with the serial as a cross-check), else by serial + label (the same stick on another
/// computer gets another GUID). Two volumes that had the same letter never mix: nothing here is keyed by a letter.
/// </summary>
public static class LocalVolumes
{
    /// <summary>Selftests: the volumes to report instead of the real ones (simulated volumes whose alias root is a scratch
    /// folder and whose mount root is a junction to it).</summary>
    internal static Func<IReadOnlyList<LocalVolume>>? TestVolumes;

    private const string AliasPrefix = @"\\?\Volume{";

    /// <summary>Selftests run on simulated volumes (<see cref="TestVolumes"/>).</summary>
    internal static bool IsSimulated => TestVolumes is not null;

    /// <summary>The letter-free root of the volume with GUID <paramref name="id"/> ("{...}"): "\\?\Volume{...}\".</summary>
    public static string AliasRootOf(string id) => @"\\?\Volume" + id + "\\";

    /// <summary>LIVE, for this one volume only: its root answers GetVolumeInformation and can be read now (an unplugged or dying
    /// drive does not). Simulated volumes (selftests): the folder only.</summary>
    public static bool AnswersNow(string aliasRoot)
    {
        if (!IsSimulated)
        {
            SetThreadErrorMode(SEM_FAILCRITICALERRORS, out uint oldMode);
            try { if (!GetVolumeInformationW(aliasRoot, null, 0, out _, out _, out _, null, 0)) return false; }
            finally { SetThreadErrorMode(oldMode, out _); }
        }
        return Directory.Exists(aliasRoot);
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool GetVolumeNameForVolumeMountPointW(string mountPoint, StringBuilder volumeName, int length);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool GetVolumeInformationW(string rootPath, StringBuilder? volumeName, int volumeNameLength,
        out uint serialNumber, out uint maxComponentLength, out uint fileSystemFlags, StringBuilder? fileSystemName, int fileSystemNameLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetThreadErrorMode(uint mode, out uint oldMode);
    private const uint SEM_FAILCRITICALERRORS = 0x0001;

    /// <summary>Every ready volume with a drive letter (network drives have no volume identity and are left out). The bus of a
    /// volume (<see cref="IsHotPluggable(string)"/>, a device open + ioctl) is read only for a volume not in <paramref name="previous"/>
    /// (same GUID, letter and serial): the watcher passes its last list, so the ioctls run only when the volume list changed.</summary>
    public static IReadOnlyList<LocalVolume> Current(IReadOnlyList<LocalVolume>? previous = null)
    {
        if (TestVolumes is { } test) return test();
        var list = new List<LocalVolume>();
        string systemRoot = Path.GetPathRoot(Environment.SystemDirectory) ?? "C:\\";
        // an empty card reader must not raise a "insert a disk" box
        // this thread only (SetErrorMode would change the whole process's mode under its other threads)
        SetThreadErrorMode(SEM_FAILCRITICALERRORS, out uint oldMode);
        try
        {
            foreach (DriveInfo drive in DriveInfo.GetDrives())
            {
                if (drive.DriveType is DriveType.Network or DriveType.NoRootDirectory or DriveType.Unknown) continue;
                string root = drive.Name;   // "E:\"
                var guid = new StringBuilder(64);
                if (!GetVolumeNameForVolumeMountPointW(root, guid, guid.Capacity)) continue;
                var label = new StringBuilder(261);
                var format = new StringBuilder(261);
                if (!GetVolumeInformationW(root, label, label.Capacity, out uint serial, out _, out _, format, format.Capacity)) continue;   // not ready
                string alias = guid.ToString();
                if (!alias.EndsWith('\\')) alias += "\\";
                string id = IdOfAlias(alias);
                LocalVolume? same = previous?.FirstOrDefault(v => v.Id == id && v.Serial == serial && string.Equals(v.MountRoot, root, StringComparison.OrdinalIgnoreCase));
                list.Add(new LocalVolume
                {
                    Id = id,
                    Serial = serial,
                    Label = label.ToString(),
                    Format = format.ToString(),
                    Type = drive.DriveType,
                    MountRoot = root,
                    AliasRoot = alias,
                    IsSystem = string.Equals(root, systemRoot, StringComparison.OrdinalIgnoreCase),
                    IsHotPluggable = same?.IsHotPluggable ?? (drive.DriveType is DriveType.Removable or DriveType.CDRom || IsHotPluggable(root)),
                });
            }
        }
        finally { SetThreadErrorMode(oldMode, out _); }
        return list;
    }

    // ── hot-plug: the storage bus, read from the device (IOCTL_STORAGE_QUERY_PROPERTY, IOCTL_STORAGE_GET_HOTPLUG_INFO) ──

    private const uint IOCTL_STORAGE_QUERY_PROPERTY = 0x002D1400, IOCTL_STORAGE_GET_HOTPLUG_INFO = 0x002D0C14;
    private const int BusType1394 = 4, BusTypeUsb = 7, BusTypeSd = 0xC, BusTypeMmc = 0xD;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DeviceIoControl(Microsoft.Win32.SafeHandles.SafeFileHandle device, uint code, byte[]? inBuffer, int inSize,
        byte[] outBuffer, int outSize, out int returned, IntPtr overlapped);

    /// <summary>True when the drive at <paramref name="root"/> ("E:\\") is removable media or sits on a hot-pluggable bus (USB,
    /// FireWire, SD, MMC) or port. Opens the device with no access rights (no administrator needed, no disk read).</summary>
    public static bool IsHotPluggable(string root)
    {
        if (root.Length < 2 || root[1] != ':') return false;
        using var device = CreateFileW(@"\\.\" + root[..2], 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
        if (device.IsInvalid) return false;
        // STORAGE_PROPERTY_QUERY { PropertyId = StorageDeviceProperty (0), QueryType = PropertyStandardQuery (0) }
        var query = new byte[12];
        var descriptor = new byte[1024];
        if (DeviceIoControl(device, IOCTL_STORAGE_QUERY_PROPERTY, query, query.Length, descriptor, descriptor.Length, out int got, IntPtr.Zero) && got >= 32)
        {
            bool removableMedia = descriptor[10] != 0;                 // STORAGE_DEVICE_DESCRIPTOR.RemovableMedia
            int bus = BitConverter.ToInt32(descriptor, 28);            // STORAGE_DEVICE_DESCRIPTOR.BusType
            if (removableMedia || bus is BusTypeUsb or BusType1394 or BusTypeSd or BusTypeMmc) return true;
        }
        var hotplug = new byte[8];   // STORAGE_HOTPLUG_INFO { Size, MediaRemovable, MediaHotplug, DeviceHotplug, WriteCacheEnableOverride }
        return DeviceIoControl(device, IOCTL_STORAGE_GET_HOTPLUG_INFO, null, 0, hotplug, hotplug.Length, out int hotGot, IntPtr.Zero)
               && hotGot >= 7 && (hotplug[4] != 0 || hotplug[6] != 0);
    }

    /// <summary>Each folder kept by drive identity under its drive's current letter ("E:\\" for a whole drive), "" while not connected.
    /// Compares the volumes first (<see cref="LocalVolumeWatcher.CheckNow"/>), so a change the notices missed is seen now.</summary>
    public static List<string> Resolve(IReadOnlyList<LocalVolumeFolder> folders)
    {
        IReadOnlyList<LocalVolume> now = LocalVolumeWatcher.CheckNow();
        var paths = new List<string>(folders.Count);
        foreach (LocalVolumeFolder f in folders)
        {
            LocalVolume? volume = f.IsValid() ? Find(now, f.VolumeId, (uint)f.VolumeSerial, f.VolumeLabel ?? "") : null;
            paths.Add(volume is null ? "" : MountPath(volume, f.RelativePath ?? ""));
        }
        return paths;
    }

    /// <summary>"{guid}" of "\\?\Volume{guid}\" (lower case).</summary>
    private static string IdOfAlias(string alias)
    {
        int open = alias.IndexOf('{');
        int close = alias.IndexOf('}');
        return open >= 0 && close > open ? alias[open..(close + 1)].ToLowerInvariant() : alias.ToLowerInvariant();
    }

    /// <summary>The volume with this identity among <paramref name="volumes"/>, or null (not connected).</summary>
    public static LocalVolume? Find(IReadOnlyList<LocalVolume> volumes, string id, uint serial, string label)
    {
        foreach (LocalVolume v in volumes)
            if (string.Equals(v.Id, id, StringComparison.OrdinalIgnoreCase) && (serial == 0 || v.Serial == 0 || v.Serial == serial)) return v;
        // another computer gives the same stick another GUID: the file system's own serial and label tell it
        if (serial != 0)
            foreach (LocalVolume v in volumes)
                if (v.Serial == serial && string.Equals(v.Label, label, StringComparison.Ordinal)) return v;
        return null;
    }

    /// <summary>The volume with exactly this GUID, or null: for stores keyed by the GUID's alias path (a full-text index), a volume found
    /// only by serial + label (the same stick on another computer has another GUID) would not hold those paths.</summary>
    public static LocalVolume? FindExact(IReadOnlyList<LocalVolume> volumes, string id) =>
        volumes.FirstOrDefault(v => string.Equals(v.Id, id, StringComparison.OrdinalIgnoreCase));

    /// <summary>The volume a path is on, by its mount root or its alias root (the longest match), or null.</summary>
    public static LocalVolume? Containing(IReadOnlyList<LocalVolume> volumes, string path)
    {
        LocalVolume? best = null;
        int bestLength = -1;
        foreach (LocalVolume v in volumes)
        {
            foreach (string root in new[] { v.MountRoot, v.AliasRoot })
                if (root.Length > bestLength && IsUnderRoot(path, root)) { best = v; bestLength = root.Length; }
        }
        return best;
    }

    /// <summary>True for a path under the letter-free root of a real volume ("\\?\Volume{...}\").</summary>
    public static bool IsAliasPath(string path) => path.StartsWith(AliasPrefix, StringComparison.OrdinalIgnoreCase);

    /// <summary>The path relative to the volume's root (no leading separator, "" for the root itself), by mount or alias root;
    /// null when the path is not on the volume.</summary>
    public static string? RelativePath(LocalVolume volume, string path)
    {
        foreach (string root in new[] { volume.AliasRoot, volume.MountRoot })
            if (IsUnderRoot(path, root)) return path.Length <= root.Length ? "" : path[root.Length..].Trim('\\', '/');
        return null;
    }

    /// <summary>The path under the volume's current letter.</summary>
    public static string MountPath(LocalVolume volume, string relative) => Join(volume.MountRoot, relative);

    /// <summary>The path under the volume's letter-free alias.</summary>
    public static string AliasPath(LocalVolume volume, string relative) => Join(volume.AliasRoot, relative);

    /// <summary>A path under an alias root, spelled under the volume's current letter; the same text when it is not under any
    /// connected volume's alias. Case is kept (an index's lower-cased path stays lower-cased).</summary>
    public static string ToMount(IReadOnlyList<LocalVolume> volumes, string path)
    {
        foreach (LocalVolume v in volumes)
            if (IsUnderRoot(path, v.AliasRoot))
            {
                string rest = path.Length <= v.AliasRoot.Length ? "" : path[v.AliasRoot.Length..].TrimStart('\\', '/');
                // an index's lower-cased path stays lower-cased
                string mount = string.Equals(path, path.ToLowerInvariant(), StringComparison.Ordinal) ? v.MountRoot.ToLowerInvariant() : v.MountRoot;
                return rest.Length == 0 ? mount : mount + rest;   // the root keeps its separator ("E:\\", "\\?\Volume{...}\\")
            }
        return path;
    }

    /// <summary>A path under a non-system volume's current letter, spelled under its alias (case kept); null when the path is on
    /// the system drive or on no connected volume.</summary>
    public static string? ToAlias(IReadOnlyList<LocalVolume> volumes, string path)
    {
        foreach (LocalVolume v in volumes)
            if (!v.IsSystem && IsUnderRoot(path, v.MountRoot) && !IsUnderRoot(path, v.AliasRoot))
            {
                string rest = path.Length <= v.MountRoot.TrimEnd('\\').Length ? "" : path[v.MountRoot.TrimEnd('\\').Length..].TrimStart('\\', '/');
                string alias = string.Equals(path, path.ToLowerInvariant(), StringComparison.Ordinal) ? v.AliasRoot.ToLowerInvariant() : v.AliasRoot;
                return rest.Length == 0 ? alias : alias + rest;   // the root keeps its separator: "\\?\Volume{...}" alone is not a path
            }
        return null;
    }

    /// <summary>The root itself keeps its separator ("E:\\", "\\?\Volume{...}\\"): without it "E:" is the drive's current folder and
    /// "\\?\Volume{...}" is not a path Windows opens.</summary>
    private static string Join(string root, string relative) =>
        relative.Trim('\\', '/').Length == 0 ? root : root + relative.Trim('\\', '/').Replace('/', '\\');

    /// <summary>True when <paramref name="path"/> is <paramref name="root"/> or under it (case ignored).</summary>
    public static bool IsUnderRoot(string path, string root)
    {
        if (root.Length == 0) return false;
        string bare = root.TrimEnd('\\');
        if (path.Length < bare.Length || !path.StartsWith(bare, StringComparison.OrdinalIgnoreCase)) return false;
        return path.Length == bare.Length || path[bare.Length] is '\\' or '/';
    }
}
