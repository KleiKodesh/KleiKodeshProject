using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>
/// One NTFS drive's files and folders by their number, one at a time: the name and the folder of an entry as they are now, and what
/// is directly in a folder. An entry is read through the volume handle (administrator), so the file itself is never opened and its
/// access rights do not matter. Listing a folder does open it: one that this account may not list says so.
/// </summary>
internal sealed class LocalFileIndexNtfsEntries : IDisposable
{
    private const uint GenericRead = 0x80000000, ShareAll = 7, OpenExisting = 3, BackupSemantics = 0x02000000, OpenReparsePoint = 0x00200000, ListDirectory = 1;
    private const uint FsctlEnumUsnData = 0x000900B3, FsctlGetNtfsFileRecord = 0x00090068;
    private const uint Directory = 0x10, RecallOnOpen = 0x00040000, ReadAttributes = 0x80, VolumeNameGuid = 1;
    private const ulong Extend = 11;   // the number of NTFS's own folder $Extend
    private const int ErrorHandleEof = 38, ErrorNoMoreFiles = 18, FileIdBothDirectoryInfo = 10;

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DeviceIoControl(SafeFileHandle device, uint code, byte[] input, int inputSize, byte[] output, int outputSize, out int returned, IntPtr overlapped);

    [StructLayout(LayoutKind.Sequential)]
    private struct FileIdDescriptor { public uint Size; public uint Type; public ulong FileId; public ulong Padding; }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeFileHandle OpenFileById(SafeFileHandle volumeHint, ref FileIdDescriptor id, uint access, uint share, IntPtr security, uint flags);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int what, byte[] output, int outputSize);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, char[] path, uint size, uint flags);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr FindFirstFileW(string path, byte[] findData);

    [DllImport("kernel32.dll")]
    private static extern bool FindClose(IntPtr find);

    /// <summary>Entries read since the program started (selftests: the work of a change does not grow with the drive).</summary>
    internal static long Lookups;

    private readonly string _device;
    private readonly SafeFileHandle _volume;
    private readonly byte[] _number = new byte[8];
    private readonly byte[] _range = new byte[24];
    private readonly byte[] _record = new byte[16 + 4096];
    // the next entry's number, then one entry with the longest name (584 bytes together): more only makes the drive read on
    private readonly byte[] _entry = new byte[600];
    // the folders seen in a listing, and whether their contents are only online
    private readonly Dictionary<ulong, bool> _onlineOnly = new();

    /// <param name="device">"\\.\C:", or a volume by its GUID, "\\?\Volume{...}" (no trailing separator).</param>
    public LocalFileIndexNtfsEntries(string device)
    {
        _device = device;
        _volume = CreateFileW(device, GenericRead, 3, IntPtr.Zero, OpenExisting, BackupSemantics, IntPtr.Zero);
        if (_volume.IsInvalid) throw Failed("opening the volume");
        BitConverter.TryWriteBytes(_range.AsSpan(16), long.MaxValue);   // changed at any time
    }

    public void Dispose() => _volume.Dispose();

    private Win32Exception Failed(string what)
    {
        int error = Marshal.GetLastWin32Error();
        return new Win32Exception(error, $"{_device}: {what}: error {error}");
    }

    /// <summary>The entry with exactly this number (its sequence part included), or null when it is gone. One of NTFS's own that the
    /// enumeration leaves out ($Extend\$Deleted, for one) is said to be in $Extend, without a name.</summary>
    public LocalFileIndexJournalBatch.Entry? Now(ulong frn)
    {
        Interlocked.Increment(ref Lookups);
        // Is the number in use? The record that comes back is the nearest one in use, downwards. Asked first because the
        // enumeration below goes on over unused numbers until one is in use, however many there are.
        BitConverter.TryWriteBytes(_number, frn);
        if (!DeviceIoControl(_volume, FsctlGetNtfsFileRecord, _number, _number.Length, _record, _record.Length, out _, IntPtr.Zero)) throw Failed("FSCTL_GET_NTFS_FILE_RECORD");
        if ((BitConverter.ToUInt64(_record, 0) & LocalFileIndexMftCrawler.RecordNumber) != (frn & LocalFileIndexMftCrawler.RecordNumber)) return null;

        BitConverter.TryWriteBytes(_range, frn);
        if (!DeviceIoControl(_volume, FsctlEnumUsnData, _range, _range.Length, _entry, _entry.Length, out int returned, IntPtr.Zero))
        {
            if (Marshal.GetLastWin32Error() != ErrorHandleEof) throw Failed("FSCTL_ENUM_USN_DATA");
            returned = 0;
        }
        // FILE_RECORD_SEGMENT_HEADER at 12 (after the number and the length): the sequence at 16 in it
        bool there = BitConverter.ToUInt16(_record, 12 + 16) == (ushort)(frn >> 48);
        // USN_RECORD_V2 after the next number: the entry's number at 8, its folder's at 16, the name's length at 56 and place at 58
        const int At = 8;
        if (returned < At + 60 || BitConverter.ToUInt64(_entry, At + 8) != frn)
            return there ? new LocalFileIndexJournalBatch.Entry("", Extend) : null;   // null: used again by another file
        return new LocalFileIndexJournalBatch.Entry(
            Encoding.Unicode.GetString(_entry, At + BitConverter.ToUInt16(_entry, At + 58), BitConverter.ToUInt16(_entry, At + 56)),
            BitConverter.ToUInt64(_entry, At + 16));
    }

    /// <summary>What is directly in the folder; null when it cannot be opened or read. A link to another folder has nothing of its
    /// own (it is opened itself, not followed). No file is opened.</summary>
    public IReadOnlyList<LocalFileIndexJournalBatch.Child>? ChildrenNow(ulong folder)
    {
        var id = new FileIdDescriptor { Size = (uint)Marshal.SizeOf<FileIdDescriptor>(), Type = 0, FileId = folder };
        using SafeFileHandle handle = OpenFileById(_volume, ref id, ListDirectory, ShareAll, IntPtr.Zero, BackupSemantics | OpenReparsePoint);
        if (handle.IsInvalid) return null;
        var children = new List<LocalFileIndexJournalBatch.Child>();
        var output = new byte[64 * 1024];
        while (GetFileInformationByHandleEx(handle, FileIdBothDirectoryInfo, output, output.Length))
        {
            // FILE_ID_BOTH_DIR_INFO: the attributes at 56, the name's length at 60, the number at 96, the name at 104
            for (int at = 0; ;)
            {
                string name = Encoding.Unicode.GetString(output, at + 104, BitConverter.ToInt32(output, at + 60));
                uint attributes = BitConverter.ToUInt32(output, at + 56);
                if (name is not ("." or ".."))
                {
                    ulong frn = BitConverter.ToUInt64(output, at + 96);
                    if ((attributes & Directory) != 0) _onlineOnly[frn] = (attributes & RecallOnOpen) != 0;
                    children.Add(new LocalFileIndexJournalBatch.Child(frn, name, (attributes & Directory) != 0));
                }
                int next = BitConverter.ToInt32(output, at);
                if (next == 0) break;
                at += next;
            }
        }
        return Marshal.GetLastWin32Error() == ErrorNoMoreFiles ? children : null;
    }

    /// <summary>A folder of a cloud drive (OneDrive) whose contents are not on the computer: listing it may ask the cloud for them (Cloud Files API,
    /// CF_POPULATION_POLICY_FULL). Only a listing of the folder it is in tells that (File Attribute Constants: RECALL_ON_OPEN "only appears in directory
    /// enumeration classes"), so one that was not met in a listing here is asked for there by its name. Not to be told for certain: true.</summary>
    public bool IsOnlineOnly(ulong folder)
    {
        if (_onlineOnly.TryGetValue(folder, out bool known)) return known;
        var id = new FileIdDescriptor { Size = (uint)Marshal.SizeOf<FileIdDescriptor>(), Type = 0, FileId = folder };
        using SafeFileHandle handle = OpenFileById(_volume, ref id, ReadAttributes, ShareAll, IntPtr.Zero, BackupSemantics | OpenReparsePoint);
        if (handle.IsInvalid) return false;   // gone, or not ours to open: its listing says so
        var path = new char[33_000];
        var found = new byte[592];            // WIN32_FIND_DATAW: the attributes first
        for (int tries = 0; tries < 3; tries++)   // (renamed between the two: its name again)
        {
            uint length = GetFinalPathNameByHandleW(handle, path, (uint)path.Length, VolumeNameGuid);
            if (length == 0 || length >= path.Length) return true;
            IntPtr find = FindFirstFileW(new string(path, 0, (int)length), found);
            if (find == new IntPtr(-1)) continue;
            FindClose(find);
            return (BitConverter.ToUInt32(found, 0) & RecallOnOpen) != 0;
        }
        return true;
    }
}
