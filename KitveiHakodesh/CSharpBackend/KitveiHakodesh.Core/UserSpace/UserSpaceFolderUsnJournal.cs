using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>
/// The NTFS change journal of one volume, read for the folder search: which files were written, created, renamed or deleted since a
/// cursor taken earlier. Opening a volume needs administrator rights; without them (or without a journal, on a non-NTFS volume, or
/// after the journal was recreated or overwritten) every call says "not available" and the caller falls back to file times
/// (<see cref="UserSpaceFolderChangeScan"/>).
/// </summary>
internal static class UserSpaceFolderUsnJournal
{
    /// <summary>A position in a volume's journal: the journal's identity (a recreated journal is another one) and the next record.</summary>
    internal readonly record struct Cursor(ulong JournalId, long NextUsn);

    /// <summary>One changed entry. <see cref="Reason"/> is the raw USN reason flags.</summary>
    internal readonly record struct Change(ulong Frn, ulong ParentFrn, string Name, bool IsDirectory, uint Reason);

    internal const uint ReasonDataOverwrite = 0x1, ReasonDataExtend = 0x2, ReasonDataTruncation = 0x4;
    internal const uint ReasonFileCreate = 0x100, ReasonFileDelete = 0x200, ReasonRenameOldName = 0x1000, ReasonRenameNewName = 0x2000;
    private const uint ReasonMask = ReasonDataOverwrite | ReasonDataExtend | ReasonDataTruncation | ReasonFileCreate | ReasonFileDelete
        | ReasonRenameOldName | ReasonRenameNewName;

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
    internal static Cursor? Capture(char drive)
    {
        using SafeFileHandle volume = OpenVolume(drive);
        if (volume.IsInvalid) return null;
        JournalData? data = Query(volume);
        return data is null ? null : new Cursor(data.Value.JournalId, data.Value.NextUsn);
    }

    /// <summary>The changes since <paramref name="cursor"/> and the cursor at their end; false when they cannot be known (no rights,
    /// the journal was recreated, or it wrapped past the cursor).</summary>
    internal static bool TryRead(char drive, Cursor cursor, out List<Change> changes, out Cursor next)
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
    internal static string? PathOf(char drive, ulong frn)
    {
        using SafeFileHandle hint = CreateFileW($@"{drive}:\", 0, ShareReadWrite | 4, IntPtr.Zero, OpenExisting, BackupSemantics, IntPtr.Zero);
        if (hint.IsInvalid) return null;
        var id = new FileIdDescriptor { Size = (uint)Marshal.SizeOf<FileIdDescriptor>(), Type = 0, FileId = unchecked((long)frn) };
        // FILE_READ_ATTRIBUTES: enough to ask for the name, and no sharing conflict with a program writing the file
        using SafeFileHandle handle = OpenFileById(hint, ref id, 0x80, ShareReadWrite | 4, IntPtr.Zero, BackupSemantics);
        if (handle.IsInvalid) return null;
        var buffer = new char[1024];
        uint length = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Length, 0);
        if (length == 0) return null;
        if (length > buffer.Length)
        {
            buffer = new char[length + 1];
            length = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Length, 0);
            if (length == 0 || length > buffer.Length) return null;
        }
        string path = new string(buffer, 0, (int)length);
        return path.StartsWith(@"\\?\", StringComparison.Ordinal) ? path[4..] : path;
    }

    private static SafeFileHandle OpenVolume(char drive) =>
        CreateFileW($@"\\.\{char.ToUpperInvariant(drive)}:", GenericRead, ShareReadWrite, IntPtr.Zero, OpenExisting, BackupSemantics, IntPtr.Zero);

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
