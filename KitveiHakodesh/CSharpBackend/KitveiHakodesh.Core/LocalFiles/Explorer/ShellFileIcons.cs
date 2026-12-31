#nullable enable
using System;
using System.IO;
using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>The icon Windows shows for a file, a folder or a drive, as PNG. On a <see cref="ShellStaThread"/>.</summary>
public static unsafe class ShellFileIcons
{
    [DllImport("shell32.dll")] private static extern int SHCreateItemFromParsingName(char* name, nint bindContext, Guid* iid, nint* result);
    [DllImport("gdi32.dll")] private static extern int DeleteObject(nint handle);

    [StructLayout(LayoutKind.Sequential)]
    private struct Size { public int Width, Height; }

    /// <summary>Paths with the same key have the same icon: one per file type, one for ordinary folders, one each for a drive or a folder with an icon of its own.</summary>
    public static string KeyOf(string path, bool isFolder)
    {
        if (!isFolder) return "ext:" + Path.GetExtension(path).ToLowerInvariant();
        int index = ShellFileInfo.IconIndex(path);
        return index < 0 || index == ShellFileInfo.PlainFolderIconIndex() ? "folder" : "own:" + index;
    }

    /// <summary>Null when Windows gives none.</summary>
    public static byte[]? Png(string path, int pixels)
    {
        Guid iid = new("bcc18b79-ba16-442f-80c4-8a59c30c463b");   // IShellItemImageFactory
        nint factory = 0, bitmap = 0;
        try
        {
            fixed (char* name = path) if (SHCreateItemFromParsingName(name, 0, &iid, &factory) < 0) return null;
            var size = new Size { Width = pixels, Height = pixels };
            const int IconOnly = 0x4;   // never a picture of the file's first page
            if (((delegate* unmanaged[Stdcall]<nint, Size, int, nint*, int>)(*(nint**)factory)[3])(factory, size, IconOnly, &bitmap) < 0) return null;
            return ShellBitmapPng.From(bitmap);
        }
        finally
        {
            if (bitmap != 0) DeleteObject(bitmap);
            if (factory != 0) ((delegate* unmanaged[Stdcall]<nint, uint>)(*(nint**)factory)[2])(factory);
        }
    }
}
