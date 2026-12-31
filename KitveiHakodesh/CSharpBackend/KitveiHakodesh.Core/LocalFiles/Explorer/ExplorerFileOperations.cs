#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

/// <summary>Rename, new folder, move, copy, paste and delete, done by Windows itself (IFileOperation): its own progress, questions about files of the same
/// name, administrator approval and error messages. On a <see cref="ShellStaThread"/>.</summary>
public static unsafe class ExplorerFileOperations
{
    [DllImport("ole32.dll")] private static extern int CoCreateInstance(Guid* clsid, nint outer, uint context, Guid* iid, nint* result);
    [DllImport("shell32.dll")] private static extern int SHCreateItemFromParsingName(char* name, nint bindContext, Guid* iid, nint* result);

    [DllImport("shell32.dll")] private static extern int SHCreateItemFromIDList(byte* pidl, Guid* iid, nint* result);
    [DllImport("shell32.dll")] private static extern uint DragQueryFileW(nint drop, uint index, char* name, uint size);
    [DllImport("user32.dll")] private static extern int OpenClipboard(nint owner);
    [DllImport("user32.dll")] private static extern int CloseClipboard();
    [DllImport("user32.dll")] private static extern int EmptyClipboard();
    [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] private static extern nint GetClipboardData(uint format);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern uint RegisterClipboardFormatW(string name);
    [DllImport("kernel32.dll")] private static extern nint GlobalLock(nint memory);
    [DllImport("kernel32.dll")] private static extern int GlobalUnlock(nint memory);

    // IFileOperation's vtable slots
    private const int Advise = 3, SetFlags = 5, SetOwner = 9, RenameItem = 12, MoveItem = 14, CopyItem = 16, DeleteItem = 18, NewItem = 20, Perform = 21, AnyAborted = 22;
    private const uint RenameOnCollision = 0x8, AllowUndo = 0x40, NoConfirmMakeFolder = 0x200, WarnIfNotRecycled = 0x4000;

    private static nint Vtbl(nint obj, int slot) => (*(nint**)obj)[slot];
    private static void Release(nint obj) { if (obj != 0) ((delegate* unmanaged[Stdcall]<nint, uint>)Vtbl(obj, 2))(obj); }
    private static void Check(int hr) { if (hr < 0) Marshal.ThrowExceptionForHR(hr); }

    private static readonly Guid IShellItem = new("43826d1e-e718-42ee-bc55-a1e261c37bfe");
    private static nint Item(string path)
    {
        Guid iid = IShellItem;
        nint item = 0;
        fixed (char* name = path) Check(SHCreateItemFromParsingName(name, 0, &iid, &item));
        return item;
    }
    private static nint Item(byte[] idList)
    {
        Guid iid = IShellItem;
        nint item = 0;
        fixed (byte* pidl = idList) Check(SHCreateItemFromIDList(pidl, &iid, &item));
        return item;
    }

    private enum Act { Move, Copy, Rename, Delete, NewFolder }
    /// <summary>One thing to do to <see cref="Source"/> (all but a new folder), into <see cref="Folder"/> (all but a delete).</summary>
    private sealed class Step { public Act Act; public string? Source; public byte[]? BinItem; public string? Folder; public string? Name; }

    /// <summary>The folder a file or folder is in. A drive or a network share is in none: it is never renamed, moved or deleted here.</summary>
    private static string FolderOf(string path) => Path.GetDirectoryName(path) ?? throw new ArgumentException("a drive or a network share, not a file or folder: " + path);

    /// <summary>All the steps as one operation of Windows'. <paramref name="finished"/> false: the user stopped it, or Windows could not and said so itself.</summary>
    private static ExplorerOperationSink Run(IReadOnlyList<Step> steps, uint flags, nint owner, out bool finished)
    {
        var taken = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var step in steps)
        {
            if (step.Source != null) FolderOf(step.Source);
            if (step.Folder == null) continue;
            string to = Path.Combine(step.Folder, step.Name ?? Path.GetFileName(step.Source!));
            // Only its letters' case changes: it is not in its own way.
            if (!string.Equals(to, step.Source, StringComparison.OrdinalIgnoreCase) && ExplorerOperationSink.Exists(to)) taken.Add(to);
        }
        Guid clsid = new("3ad05575-8857-4850-9277-11b85bdb8e09"), iid = new("947aab5f-0a5c-4c13-b4d6-4bf7836fc9f8");
        nint operation = 0;
        Check(CoCreateInstance(&clsid, 0, 0x17, &iid, &operation));
        var sink = new ExplorerOperationSink(taken);
        try
        {
            Check(((delegate* unmanaged[Stdcall]<nint, uint, int>)Vtbl(operation, SetFlags))(operation, NoConfirmMakeFolder | flags));
            if (owner != 0) ((delegate* unmanaged[Stdcall]<nint, nint, int>)Vtbl(operation, SetOwner))(operation, owner);
            uint cookie;
            Check(((delegate* unmanaged[Stdcall]<nint, nint, uint*, int>)Vtbl(operation, Advise))(operation, sink.Pointer, &cookie));
            foreach (var step in steps) Plan(operation, step, sink);
            int done = ((delegate* unmanaged[Stdcall]<nint, int>)Vtbl(operation, Perform))(operation);
            int aborted = 0;
            ((delegate* unmanaged[Stdcall]<nint, int*, int>)Vtbl(operation, AnyAborted))(operation, &aborted);
            finished = done >= 0 && aborted == 0;
        }
        catch { Release(operation); operation = 0; sink.Dispose(); throw; }
        finally { Release(operation); }
        return sink;
    }

    private static void Plan(nint operation, Step step, ExplorerOperationSink sink)
    {
        nint item = 0, into = 0;
        try
        {
            if (step.Source != null) item = step.BinItem != null ? Item(step.BinItem) : Item(step.Source);
            sink.Ask(item);
            if (step.Folder != null) into = Item(step.Folder);
            fixed (char* name = step.Name)
            {
                if (step.Act == Act.NewFolder) Check(((delegate* unmanaged[Stdcall]<nint, nint, uint, char*, char*, nint, int>)Vtbl(operation, NewItem))(operation, into, 0x10 /* directory */, name, null, 0));
                else if (step.Act == Act.Delete) Check(((delegate* unmanaged[Stdcall]<nint, nint, nint, int>)Vtbl(operation, DeleteItem))(operation, item, 0));
                else if (step.Act == Act.Rename) Check(((delegate* unmanaged[Stdcall]<nint, nint, char*, nint, int>)Vtbl(operation, RenameItem))(operation, item, name, 0));
                else Check(((delegate* unmanaged[Stdcall]<nint, nint, nint, char*, nint, int>)Vtbl(operation, step.Act == Act.Copy ? CopyItem : MoveItem))(operation, item, into, name, 0));
            }
        }
        finally { Release(item); Release(into); }
    }

    private static bool SamePath(string? a, string? b) => string.Equals(a?.TrimEnd('\\'), b?.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);

    private static IEnumerable<string> Sources(IReadOnlyList<Step> steps) { foreach (var step in steps) if (step.Source != null && step.Act != Act.Copy) yield return step.Source; }

    /// <summary>Does the steps and keeps them for undo.</summary>
    private static bool Do(IReadOnlyList<Step> steps, uint flags, nint owner)
    {
        ExplorerFolderWatch.Release(Sources(steps));
        using var sink = Run(steps, flags, owner, out bool finished);
        ExplorerHistory.Done(sink);
        return finished;
    }

    public static bool Rename(string path, string newName, nint owner) => Do(new[] { new Step { Act = Act.Rename, Source = path, Folder = FolderOf(path), Name = newName } }, AllowUndo, owner);

    /// <summary>Makes a folder named <paramref name="name"/>, or "name (2)"... when that is taken. Its path; null when it was not made.</summary>
    public static string? NewFolder(string folder, string name, nint owner)
    {
        string free = name;
        for (int i = 2; ExplorerOperationSink.Exists(Path.Combine(folder, free)); i++) free = name + " (" + i + ")";
        return Do(new[] { new Step { Act = Act.NewFolder, Folder = folder, Name = free } }, AllowUndo, owner) ? Path.Combine(folder, free) : null;
    }

    /// <summary>Moves or copies into <paramref name="folder"/>. A copy beside its original gets a name of its own from Windows ("x - Copy").</summary>
    public static bool Transfer(IReadOnlyList<string> paths, string folder, bool copy, nint owner)
    {
        var steps = new List<Step>();
        bool beside = false;
        foreach (string path in paths)
        {
            bool here = SamePath(FolderOf(path), folder);
            if (here && !copy) continue;
            beside |= here;
            steps.Add(new Step { Act = copy ? Act.Copy : Act.Move, Source = path, Folder = folder });
        }
        return steps.Count == 0 || Do(steps, AllowUndo | (beside ? RenameOnCollision : 0), owner);
    }

    /// <summary>To the Recycle Bin; Windows asks first where there is none. <paramref name="forGood"/>: past it, after Windows' own question.</summary>
    public static bool Delete(IReadOnlyList<string> paths, bool forGood, nint owner)
    {
        var steps = new List<Step>();
        foreach (string path in paths) steps.Add(new Step { Act = Act.Delete, Source = path });
        return Do(steps, forGood ? 0 : AllowUndo | WarnIfNotRecycled, owner);
    }

    /// <summary>What was made goes to the Recycle Bin, what was moved, renamed or deleted goes back.</summary>
    internal static ExplorerOperationSink Opposite(IReadOnlyList<ExplorerChange> changes, nint owner, out bool finished)
    {
        var steps = new List<Step>();
        foreach (var change in changes)
            steps.Add(change.From == null
                ? new Step { Act = Act.Delete, Source = change.To }
                : new Step
                {
                    Act = change.BinItem == null && SamePath(Path.GetDirectoryName(change.To), Path.GetDirectoryName(change.From)) ? Act.Rename : Act.Move,
                    Source = change.To, BinItem = change.BinItem, Folder = Path.GetDirectoryName(change.From), Name = Path.GetFileName(change.From),
                });
        var sink = Run(steps, AllowUndo | WarnIfNotRecycled, owner, out finished);
        // Out of the Recycle Bin: its opposite is to delete it again, not to move it to the bin's folder.
        foreach (var done in sink.Changes)
            if (done.BinItem == null && done.From != null && steps.Exists(s => s.BinItem != null && SamePath(s.Source, done.From))) done.From = null;
        return sink;
    }

    /// <summary>Puts the clipboard's files into the folder: moved when they were cut. False with <paramref name="none"/>: there are no files on it.</summary>
    public static bool Paste(string folder, nint owner, out bool none)
    {
        uint read = GetClipboardSequenceNumber();
        var (paths, cut) = ClipboardFiles();
        none = paths.Count == 0;
        if (none || !Transfer(paths, folder, !cut, owner)) return false;
        // Cut files are pasted once. Something copied while a long move went on stays.
        if (cut && GetClipboardSequenceNumber() == read && OpenClipboard(0) != 0) { EmptyClipboard(); CloseClipboard(); }
        return true;
    }

    /// <summary>The files on the clipboard, when a paste would move them.</summary>
    public static List<string> CutPaths()
    {
        var (paths, cut) = ClipboardFiles();
        return cut ? paths : new List<string>();
    }

    private static (List<string> Paths, bool Cut) ClipboardFiles()
    {
        var paths = new List<string>();
        bool cut = false;
        // Another program may be holding it for a moment.
        for (int i = 0; OpenClipboard(0) == 0; i++)
        {
            if (i == 10) throw new IOException("the clipboard is in use by another program");
            System.Threading.Thread.Sleep(30);
        }
        try
        {
            nint drop = GetClipboardData(15 /* CF_HDROP */);
            uint count = drop == 0 ? 0 : DragQueryFileW(drop, 0xFFFFFFFF, null, 0);
            for (uint i = 0; i < count; i++)
            {
                var name = new char[DragQueryFileW(drop, i, null, 0) + 1];
                fixed (char* text = name) DragQueryFileW(drop, i, text, (uint)name.Length);
                paths.Add(new string(name, 0, name.Length - 1));
            }
            nint effect = GetClipboardData(RegisterClipboardFormatW("Preferred DropEffect"));
            nint bits = effect == 0 ? 0 : GlobalLock(effect);
            if (bits != 0) { cut = (*(uint*)bits & 3) == 2 /* move, not copy */; GlobalUnlock(effect); }
        }
        finally { CloseClipboard(); }
        return (paths, cut);
    }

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
