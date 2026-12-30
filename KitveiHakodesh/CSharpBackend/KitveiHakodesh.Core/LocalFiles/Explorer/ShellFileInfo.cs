#nullable enable
using System.Collections.Concurrent;
using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>What Windows calls a file's type, a drive, and which icon it gives a path (SHGetFileInfo).</summary>
internal static unsafe class ShellFileInfo
{
    [DllImport("shell32.dll")] private static extern nint SHGetFileInfoW(char* path, uint attributes, Info* info, uint size, uint flags);

    [StructLayout(LayoutKind.Sequential)]
    private struct Info { public nint Icon; public int IconIndex; public uint Attributes; public fixed char DisplayName[260]; public fixed char TypeName[80]; }

    private const uint ByAttributes = 0x10, WantType = 0x400, WantName = 0x200, WantIconIndex = 0x4000;
    private const uint FileAttribute = 0x80, FolderAttribute = 0x10;
    private static readonly ConcurrentDictionary<string, string> Types = new();

    /// <summary>"PDF Document", "File folder": asked once per extension, the disk is not touched.</summary>
    public static string TypeName(string extension, bool isFolder) => Types.GetOrAdd(isFolder ? "\\" : extension.ToLowerInvariant(), key =>
    {
        Info info;
        fixed (char* name = isFolder ? "folder" : "file" + key)
            return SHGetFileInfoW(name, isFolder ? FolderAttribute : FileAttribute, &info, (uint)sizeof(Info), WantType | ByAttributes) == 0 ? "" : new string(info.TypeName);
    });

    /// <summary>The name Explorer shows ("Local Disk (C:)"); empty when there is none.</summary>
    public static string DisplayName(string path)
    {
        Info info;
        fixed (char* name = path) return SHGetFileInfoW(name, 0, &info, (uint)sizeof(Info), WantName) == 0 ? "" : new string(info.DisplayName);
    }

    /// <summary>The number of the icon Windows gives this folder or drive; -1 when it cannot be read.</summary>
    public static int IconIndex(string path)
    {
        Info info;
        fixed (char* name = path) return SHGetFileInfoW(name, 0, &info, (uint)sizeof(Info), WantIconIndex) == 0 ? -1 : info.IconIndex;
    }

    /// <summary>The number of the ordinary folder icon.</summary>
    public static int PlainFolderIconIndex()
    {
        Info info;
        fixed (char* name = "folder") return SHGetFileInfoW(name, FolderAttribute, &info, (uint)sizeof(Info), WantIconIndex | ByAttributes) == 0 ? -1 : info.IconIndex;
    }
}
