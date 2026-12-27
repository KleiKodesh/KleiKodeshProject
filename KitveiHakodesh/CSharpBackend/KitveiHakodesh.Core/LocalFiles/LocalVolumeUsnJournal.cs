using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace KitveiHakodesh.Core.LocalFiles;

/// <summary>
/// The NTFS change journal of one volume, read for the folder search and the per-volume file indexes: which files were written,
/// created, renamed or deleted since a cursor taken earlier. A volume is named by its letter ("E:") or by its letter-free alias root
/// ("\\?\Volume{GUID}\"): a drive kept by identity is always opened by the alias, never by a letter that may be stale; its paths then
/// come back under the alias too. Opening a volume needs administrator rights; without them (or without a journal, on a non-NTFS volume, or
/// after the journal was recreated or overwritten) every call says "not available" and the caller falls back to file times
/// (<see cref="UserSpace.UserSpaceFolderChangeScan"/>).
/// </summary>
internal static class LocalVolumeUsnJournal
{
    /// <summary>A position in a volume's journal: the journal's identity (a recreated journal is another one) and the next record.</summary>
    internal readonly record struct Cursor(ulong JournalId, long NextUsn);

    /// <summary>One changed entry. <see cref="Reason"/> is the raw USN reason flags.</summary>
    internal readonly record struct Change(ulong Frn, ulong ParentFrn, string Name, bool IsDirectory, uint Reason);

    internal const uint ReasonDataOverwrite = 0x1, ReasonDataExtend = 0x2, ReasonDataTruncation = 0x4;
    internal const uint ReasonFileCreate = 0x100, ReasonFileDelete = 0x200, ReasonRenameOldName = 0x1000, ReasonRenameNewName = 0x2000, ReasonHardLinkChange = 0x10000;
    private const uint ReasonMask = ReasonDataOverwrite | ReasonDataExtend | ReasonDataTruncation | ReasonFileCreate | ReasonFileDelete
        | ReasonRenameOldName | ReasonRenameNewName | ReasonHardLinkChange;

    private const uint GenericRead = 0x80000000, ShareReadWrite = 3, OpenExisting = 3, BackupSemantics = 0x02000000;
    private const uint FsctlQueryUsnJournal = 0x000900F4, FsctlReadUsnJournal = 0x000900BB;
    private const int ErrorHandleEof = 38;

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DeviceIoControl(SafeFileHandle device, uint code, IntPtr inBuffer, uint inSize, IntPtr outBuffer, uint outSize,
        out uint returned, IntPtr overlapped);

    [StructLayout(LayoutKind.Sequential)]
    private struct JournalData { public ulong JournalId; public long FirstUsn, NextUsn, LowestValidUsn, MaxUsn; public ulong MaximumSize, AllocationDelta; }

    [StructLayout(LayoutKind.Sequential)]
    private struct ReadRequest { public long StartUsn; public uint ReasonMask, ReturnOnlyOnClose; public ulong Timeout, BytesToWaitFor, JournalId; }

    [StructLayout(LayoutKind.Sequential)]
    private struct FileIdDescriptor { public uint Size; public uint Type; public long FileId; public long Padding; }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeFileHandle OpenFileById(SafeFileHandle volumeHint, ref FileIdDescriptor id, uint access, uint share, IntPtr security, uint flags);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, [Out] char[] path, uint size, uint flags);

    /// <summary>The journal's current end (what a search started now has not seen yet), or null when the journal cannot be read.</summary>
    internal static Cursor? Capture(char drive) => Capture(drive + ":");

    internal static bool TryRead(char drive, Cursor cursor, out List<Change> changes, out Cursor next) => TryRead(drive + ":", cursor, out changes, out next);

    internal static string? PathOf(char drive, ulong frn) => PathOf(drive + ":", frn);

    /// <summary>The journal's current end of the volume <paramref name="drive"/> ("E:" or an alias root), or null when it cannot be read.</summary>
    internal static Cursor? Capture(string drive)
    {
        using SafeFileHandle volume = OpenVolume(drive);
        if (volume.IsInvalid) return null;
        JournalData? data = Query(volume);
        return data is null ? null : new Cursor(data.Value.JournalId, data.Value.NextUsn);
    }

    /// <summary>The changes since <paramref name="cursor"/> and the cursor at their end; false when they cannot be known (no rights,
    /// the journal was recreated, or it wrapped past the cursor).</summary>
    internal static bool TryRead(string drive, Cursor cursor, out List<Change> changes, out Cursor next)
    {
        changes = new List<Change>();
        next = cursor;
        using SafeFileHandle volume = OpenVolume(drive);
        if (volume.IsInvalid) return false;
        JournalData? data = Query(volume);
        if (data is null || data.Value.JournalId != cursor.JournalId || cursor.NextUsn < data.Value.FirstUsn) return false;

        const int BufferBytes = 512 * 1024;
        IntPtr output = Marshal.AllocHGlobal(BufferBytes);
        IntPtr input = Marshal.AllocHGlobal(Marshal.SizeOf<ReadRequest>());
        try
        {
            var request = new ReadRequest { StartUsn = cursor.NextUsn, ReasonMask = ReasonMask, JournalId = cursor.JournalId };
            long advanced = cursor.NextUsn;
            for (;;)
            {
                Marshal.StructureToPtr(request, input, false);
                if (!DeviceIoControl(volume, FsctlReadUsnJournal, input, (uint)Marshal.SizeOf<ReadRequest>(), output, BufferBytes, out uint returned, IntPtr.Zero))
                {
                    if (Marshal.GetLastWin32Error() == ErrorHandleEof) break;
                    return false;
                }
                if (returned < 8) break;
                advanced = Marshal.ReadInt64(output, 0);
                if (returned == 8) break;
                request.StartUsn = advanced;
                int offset = 8;
                while (offset + 60 <= (int)returned)
                {
                    int length = Marshal.ReadInt32(output, offset);
                    if (length < 60) break;
                    uint reason = (uint)Marshal.ReadInt32(output, offset + 40);
                    uint attributes = (uint)Marshal.ReadInt32(output, offset + 52);
                    short nameBytes = Marshal.ReadInt16(output, offset + 56);
                    short nameOffset = Marshal.ReadInt16(output, offset + 58);
                    if (nameBytes > 0 && nameOffset + nameBytes <= length)
                    {
                        string name = Marshal.PtrToStringUni(IntPtr.Add(output, offset + nameOffset), nameBytes / 2);
                        changes.Add(new Change((ulong)Marshal.ReadInt64(output, offset + 8), (ulong)Marshal.ReadInt64(output, offset + 16), name, (attributes & 0x10) != 0, reason));
                    }
                    offset += length;
                }
            }
            next = new Cursor(cursor.JournalId, advanced);
            return true;
        }
        finally
        {
            Marshal.FreeHGlobal(input);
            Marshal.FreeHGlobal(output);
        }
    }

    /// <summary>The path an entry has now, or null when it is gone (deleted since) or cannot be opened.</summary>
    internal static string? PathOf(string drive, ulong frn)
    {
        bool alias = LocalVolumes.IsAliasPath(drive);
        string hintPath = alias ? drive.TrimEnd('\\') + "\\" : drive.TrimEnd('\\', ':') + ":\\";
        using SafeFileHandle hint = CreateFileW(hintPath, 0, ShareReadWrite | 4, IntPtr.Zero, OpenExisting, BackupSemantics, IntPtr.Zero);
        if (hint.IsInvalid) return null;
        var id = new FileIdDescriptor { Size = (uint)Marshal.SizeOf<FileIdDescriptor>(), Type = 0, FileId = unchecked((long)frn) };
        // FILE_READ_ATTRIBUTES: enough to ask for the name, and no sharing conflict with a program writing the file
        using SafeFileHandle handle = OpenFileById(hint, ref id, 0x80, ShareReadWrite | 4, IntPtr.Zero, BackupSemantics);
        if (handle.IsInvalid) return null;
        var buffer = new char[1024];
        // a drive kept by identity: the path under its GUID (VOLUME_NAME_GUID), never under a letter
        uint flags = alias ? 1u : 0u;
        uint length = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Length, flags);
        if (length == 0) return null;
        if (length > buffer.Length)
        {
            buffer = new char[length + 1];
            length = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Length, flags);
            if (length == 0 || length > buffer.Length) return null;
        }
        string path = new string(buffer, 0, (int)length);
        if (alias) return path;
        return path.StartsWith(@"\\?\", StringComparison.Ordinal) ? path[4..] : path;
    }

    /// <summary>"E:" opens "\\.\E:"; an alias root opens "\\?\Volume{GUID}" (no trailing separator: the volume, not its root folder).</summary>
    private static SafeFileHandle OpenVolume(string drive) =>
        CreateFileW(LocalVolumes.IsAliasPath(drive) ? drive.TrimEnd('\\') : $@"\\.\{char.ToUpperInvariant(drive[0])}:",
            GenericRead, ShareReadWrite, IntPtr.Zero, OpenExisting, BackupSemantics, IntPtr.Zero);

    private static JournalData? Query(SafeFileHandle volume)
    {
        int size = Marshal.SizeOf<JournalData>();
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try
        {
            return DeviceIoControl(volume, FsctlQueryUsnJournal, IntPtr.Zero, 0, buffer, (uint)size, out _, IntPtr.Zero)
                ? Marshal.PtrToStructure<JournalData>(buffer)
                : null;
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }
}
