#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>Rename, new folder, move and copy, done by Windows itself (IFileOperation): its own progress, questions about files of the same
/// name, administrator approval and error messages. On a <see cref="ShellStaThread"/>.</summary>
public static unsafe class ExplorerFileOperations
{
    [DllImport("ole32.dll")] private static extern int CoCreateInstance(Guid* clsid, nint outer, uint context, Guid* iid, nint* result);
    [DllImport("shell32.dll")] private static extern int SHCreateItemFromParsingName(char* name, nint bindContext, Guid* iid, nint* result);

    // IFileOperation's vtable slots
    private const int SetFlags = 5, SetOwner = 9, RenameItem = 12, MoveItem = 14, CopyItem = 16, NewItem = 20, Perform = 21, AnyAborted = 22;
    private const uint AllowUndo = 0x40, NoConfirmMakeFolder = 0x200;

    private static nint Vtbl(nint obj, int slot) => (*(nint**)obj)[slot];
    private static void Release(nint obj) { if (obj != 0) ((delegate* unmanaged[Stdcall]<nint, uint>)Vtbl(obj, 2))(obj); }
    private static void Check(int hr) { if (hr < 0) Marshal.ThrowExceptionForHR(hr); }

    private static nint Item(string path)
    {
        Guid iid = new("43826d1e-e718-42ee-bc55-a1e261c37bfe");
        nint item = 0;
        fixed (char* name = path) Check(SHCreateItemFromParsingName(name, 0, &iid, &item));
        return item;
    }

    /// <summary>False: the user stopped it, or Windows could not and said so itself.</summary>
    private static bool Run(nint owner, Action<nint> plan)
    {
        Guid clsid = new("3ad05575-8857-4850-9277-11b85bdb8e09"), iid = new("947aab5f-0a5c-4c13-b4d6-4bf7836fc9f8");
        nint operation = 0;
        Check(CoCreateInstance(&clsid, 0, 0x17, &iid, &operation));
        try
        {
            Check(((delegate* unmanaged[Stdcall]<nint, uint, int>)Vtbl(operation, SetFlags))(operation, AllowUndo | NoConfirmMakeFolder));
            if (owner != 0) ((delegate* unmanaged[Stdcall]<nint, nint, int>)Vtbl(operation, SetOwner))(operation, owner);
            plan(operation);
            int done = ((delegate* unmanaged[Stdcall]<nint, int>)Vtbl(operation, Perform))(operation);
            int aborted = 0;
            ((delegate* unmanaged[Stdcall]<nint, int*, int>)Vtbl(operation, AnyAborted))(operation, &aborted);
            return done >= 0 && aborted == 0;
        }
        finally { Release(operation); }
    }

    public static bool Rename(string path, string newName, nint owner) => Run(owner, operation =>
    {
        nint item = Item(path);
        try { fixed (char* name = newName) Check(((delegate* unmanaged[Stdcall]<nint, nint, char*, nint, int>)Vtbl(operation, RenameItem))(operation, item, name, 0)); }
        finally { Release(item); }
    });

    /// <summary>Makes a folder named <paramref name="name"/>, or "name (2)"... when that is taken. Its path; null when it was not made.</summary>
    public static string? NewFolder(string folder, string name, nint owner)
    {
        string free = name;
        for (int i = 2; Directory.Exists(Path.Combine(folder, free)) || File.Exists(Path.Combine(folder, free)); i++) free = name + " (" + i + ")";
        bool made = Run(owner, operation =>
        {
            nint into = Item(folder);
            try
            {
                fixed (char* text = free)
                    Check(((delegate* unmanaged[Stdcall]<nint, nint, uint, char*, char*, nint, int>)Vtbl(operation, NewItem))(operation, into, 0x10 /* directory */, text, null, 0));
            }
            finally { Release(into); }
        });
        return made ? Path.Combine(folder, free) : null;
    }

    /// <summary>Moves or copies into <paramref name="folder"/>.</summary>
    public static bool Transfer(IReadOnlyList<string> paths, string folder, bool copy, nint owner) => Run(owner, operation =>
    {
        nint into = Item(folder);
        try
        {
            foreach (string path in paths)
            {
                nint item = Item(path);
                try { Check(((delegate* unmanaged[Stdcall]<nint, nint, nint, char*, nint, int>)Vtbl(operation, copy ? CopyItem : MoveItem))(operation, item, into, null, 0)); }
                finally { Release(item); }
            }
        }
        finally { Release(into); }
    });

    /// <summary>A folder among <paramref name="paths"/> holds files the page does not show: "yes", "no", or "unknown" when looking took too long.</summary>
    public static string HoldsOtherFiles(IReadOnlyList<string> paths, int limitMs)
    {
        var clock = System.Diagnostics.Stopwatch.StartNew();
        var folders = new Stack<string>();
        foreach (string path in paths) if (Directory.Exists(path)) folders.Push(path);
        bool unread = false;
        while (folders.Count > 0)
        {
            try
            {
                foreach (var entry in new DirectoryInfo(folders.Pop()).EnumerateFileSystemInfos())
                {
                    if (clock.ElapsedMilliseconds > limitMs) return "unknown";
                    if (entry is DirectoryInfo)
                    {
                        // A link to another place: deleting it leaves what is there.
                        if ((entry.Attributes & FileAttributes.ReparsePoint) == 0) folders.Push(entry.FullName);
                    }
                    else if (!IsWindowsOwn(entry.Name) && ((entry.Attributes & (FileAttributes.Hidden | FileAttributes.System)) != 0 || !LocalFileOpenRules.IsSupported(entry.FullName, out _)))
                        return "yes";
                }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { unread = true; }
        }
        return unread ? "unknown" : "no";
    }

    private static bool IsWindowsOwn(string name) => name.Equals("desktop.ini", StringComparison.OrdinalIgnoreCase) || name.Equals("thumbs.db", StringComparison.OrdinalIgnoreCase);
}
