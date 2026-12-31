#nullable enable
using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;

namespace KitveiHakodesh.Core.LocalFiles.Explorer;

public sealed class ExplorerAction
{
    /// <summary>verb, rename, newFolder, transfer, paste, cutPaths, delete, undo, redo, holdsOther, watch, watchDrives, entries.</summary>
    public string Kind = "";
    public string Folder = "";
    /// <summary>The items meant; verb: one.</summary>
    public List<string> Paths = new();
    /// <summary>The verb, or the new name.</summary>
    public string Text = "";
    /// <summary>watch, watchDrives: the version known.</summary>
    public int Id;
    /// <summary>transfer: copy. delete: for good. undo, redo: also a folder holding files not shown.</summary>
    public bool Flag;
}

public sealed class ExplorerAnswer
{
    public bool Ok;
    public string? Text;
    /// <summary>watch: the folder's version, and whether all of it is to be read. watch, entries: the names that changed.</summary>
    public int Version;
    public bool IsWhole;
    public List<ExplorerChanged> Names = new();
}

/// <summary>What the dialog does to files: commands of the Windows menu, and Windows' own file operations. Each command has a thread of
/// its own, so a command that waits for the user holds up nothing else.</summary>
public static class ExplorerActions
{
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    /// <summary>What a Copy put on the clipboard stays there after its thread ends.</summary>
    [DllImport("ole32.dll")] private static extern int OleFlushClipboard();

    private const int MenuLimitMs = 15_000, HoldsLimitMs = 5_000, MenusKept = 6;

    private sealed class OpenMenu { public ShellStaThread Thread = null!; public ShellContextMenu Menu = null!; public int Running; }
    private static readonly List<OpenMenu> Menus = new();

    /// <summary>A file operation, on a thread of its own: a long copy, or a question left open, holds up no other.</summary>
    private static async Task<T> OnFiles<T>(Func<T> work)
    {
        using var thread = new ShellStaThread("explorer-files");
        return await thread.Run(work, Timeout.Infinite).ConfigureAwait(false);
    }

    public static async Task<ExplorerAnswer> Do(ExplorerAction a)
    {
        nint owner = GetForegroundWindow();
        switch (a.Kind)
        {
            // A command of Windows' own menu, found by its language-free name.
            case "verb":
            {
                if (a.Paths.Count != 1) throw new ArgumentException("a command runs on one file or folder");
                var open = await Open(() => ShellContextMenu.ForVerb(a.Folder, a.Paths[0], a.Text)).ConfigureAwait(false);
                if (open.Menu.Command == 0) return new ExplorerAnswer { Text = "noCommand" };
                await Run(open, owner).ConfigureAwait(false);
                return new ExplorerAnswer { Ok = true };
            }
            case "rename": return new ExplorerAnswer { Ok = await OnFiles(() => ExplorerFileOperations.Rename(a.Paths[0], a.Text, owner)).ConfigureAwait(false) };
            case "newFolder":
            {
                string? made = await OnFiles(() => ExplorerFileOperations.NewFolder(a.Folder, a.Text, owner)).ConfigureAwait(false);
                return new ExplorerAnswer { Ok = made != null, Text = made };
            }
            case "transfer": return new ExplorerAnswer { Ok = await OnFiles(() => ExplorerFileOperations.Transfer(a.Paths, a.Folder, a.Flag, owner)).ConfigureAwait(false) };
            case "delete": return new ExplorerAnswer { Ok = await OnFiles(() => ExplorerFileOperations.Delete(a.Paths, a.Flag, owner)).ConfigureAwait(false) };
            case "paste": return await OnFiles(() => { bool ok = ExplorerFileOperations.Paste(a.Folder, owner, out bool none); return new ExplorerAnswer { Ok = ok, Text = none ? "nothing" : null }; }).ConfigureAwait(false);
            // The cut files, waiting to be moved: the page shows them dim. One path in a line.
            case "cutPaths": return new ExplorerAnswer { Ok = true, Text = await OnFiles(() => string.Join("\n", ExplorerFileOperations.CutPaths())).ConfigureAwait(false) };
            case "undo" or "redo":
            {
                string left = await OnFiles(() => ExplorerHistory.Back(a.Kind == "redo", a.Flag, owner)).ConfigureAwait(false);
                return new ExplorerAnswer { Ok = left.Length == 0, Text = left };
            }
            case "holdsOther": return new ExplorerAnswer { Ok = true, Text = await Task.Run(() => ExplorerFileOperations.HoldsOtherFiles(a.Paths, HoldsLimitMs)).ConfigureAwait(false) };
            case "watch":
            {
                var change = await ExplorerFolderWatch.Next(a.Folder, a.Id).ConfigureAwait(false);
                return new ExplorerAnswer { Ok = true, Version = change.Version, IsWhole = change.IsWhole, Names = change.Names };
            }
            case "watchDrives": return new ExplorerAnswer { Ok = true, Version = await ExplorerDriveWatch.Next(a.Id).ConfigureAwait(false) };
            // Paths: names in the folder.
            case "entries": return new ExplorerAnswer { Ok = true, Names = await Task.Run(() => ExplorerFolderListing.Now(a.Folder, a.Paths.Select(name => new KeyValuePair<string, bool>(name, true)))).ConfigureAwait(false) };
            default: throw new ArgumentException("unknown file explorer action: " + a.Kind);
        }
    }

    private static async Task<OpenMenu> Open(Func<ShellContextMenu> read)
    {
        var thread = new ShellStaThread("explorer-menu");
        ShellContextMenu menu;
        try { menu = await thread.Run(read, MenuLimitMs).ConfigureAwait(false); }
        catch { thread.Dispose(); throw; }
        var open = new OpenMenu { Thread = thread, Menu = menu };
        lock (Menus)
        {
            Menus.Add(open);
            // The last few stay: a command may go on by itself after it returned (a paste, a properties window).
            for (int i = 0; i < Menus.Count - 1 && Menus.Count > MenusKept; )
            {
                var old = Menus[i];
                if (old.Running > 0) { i++; continue; }
                Menus.RemoveAt(i);
                _ = old.Thread.Run(() => { old.Menu.Dispose(); OleFlushClipboard(); return 0; }, Timeout.Infinite);
                old.Thread.Dispose();
            }
        }
        return open;
    }

    private static async Task Run(OpenMenu open, nint owner)
    {
        lock (Menus) open.Running++;
        try { await open.Thread.Run(() => { open.Menu.Invoke(owner); return 0; }, Timeout.Infinite).ConfigureAwait(false); }
        finally { lock (Menus) open.Running--; }
    }
}
