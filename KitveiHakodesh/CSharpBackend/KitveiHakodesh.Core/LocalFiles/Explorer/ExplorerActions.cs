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
    /// <summary>menuOpen, menuSub, menuRun, verb, rename, newFolder, transfer, paste, delete, undo, redo, holdsOther, watch, entries.</summary>
    public string Kind = "";
    public string Folder = "";
    /// <summary>The items chosen; none = the folder itself.</summary>
    public List<string> Paths = new();
    /// <summary>The verb, or the new name.</summary>
    public string Text = "";
    public int MenuId, Id;
    /// <summary>transfer: copy. menuOpen: with Shift. delete: for good. undo, redo: also a folder holding files not shown.</summary>
    public bool Flag;
}

public sealed class ExplorerAnswer
{
    public bool Ok;
    public string? Text;
    public int MenuId;
    /// <summary>watch: the folder's version, and whether all of it is to be read. watch, entries: the names that changed.</summary>
    public int Version;
    public bool IsWhole;
    public List<ExplorerChanged> Names = new();
    public List<ShellMenuItem> Items = new();
}

/// <summary>What the page does to files: the Windows menu and its commands, and Windows' own file operations. Each open menu has a thread of
/// its own, so a command that waits for the user holds up nothing else.</summary>
public static class ExplorerActions
{
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    /// <summary>What a menu's Copy put on the clipboard stays there after its thread ends.</summary>
    [DllImport("ole32.dll")] private static extern int OleFlushClipboard();

    private const int MenuLimitMs = 15_000, HoldsLimitMs = 5_000, MenusKept = 6;

    private sealed class OpenMenu { public int Id; public ShellStaThread Thread = null!; public ShellContextMenu Menu = null!; public int Running; public readonly Dictionary<int, string> Verbs = new(); }
    private static readonly List<OpenMenu> Menus = new();
    private static int _lastId;

    /// <summary>A file operation, on a thread of its own: a long copy, or a question left open, holds up no other.</summary>
    private static async Task<T> OnFiles<T>(Func<T> work)
    {
        using var thread = new ShellStaThread("explorer-files");
        return await thread.Run(work, Timeout.Infinite).ConfigureAwait(false);
    }
    /// <summary>Windows' own commands that make files; those of its "New" menu are named by their type (".txt").</summary>
    private static bool ChangesFiles(string verb) => verb.StartsWith(".", StringComparison.Ordinal) || verb.ToLowerInvariant() is "link" or "pastelink" or "newlink";

    public static async Task<ExplorerAnswer> Do(ExplorerAction a)
    {
        nint owner = GetForegroundWindow();
        switch (a.Kind)
        {
            case "menuOpen":
            {
                var open = await Open(() => ShellContextMenu.Open(a.Folder, a.Paths, a.Flag)).ConfigureAwait(false);
                return new ExplorerAnswer { Ok = true, MenuId = open.Id, Items = open.Menu.Items };
            }
            case "menuSub":
            {
                var open = Find(a.MenuId);
                if (open == null) return new ExplorerAnswer();
                try
                {
                    var items = await open.Thread.Run(() => open.Menu.OpenSubmenu(a.Id), MenuLimitMs).ConfigureAwait(false);
                    lock (Menus) foreach (var item in items) open.Verbs[item.Id] = item.Verb;
                    return new ExplorerAnswer { Ok = true, Items = items };
                }
                // Its thread is stuck in a program's code: the menu is lost with it.
                catch (TimeoutException) { lock (Menus) Menus.Remove(open); throw; }
            }
            case "menuRun":
            {
                var open = Find(a.MenuId);
                if (open == null) return new ExplorerAnswer();
                await Run(open, a.Id, owner).ConfigureAwait(false);
                string verb;
                lock (Menus) verb = open.Verbs.TryGetValue(a.Id, out var known) ? known : open.Menu.Items.FirstOrDefault(i => i.Id == a.Id)?.Verb ?? "";
                if (ChangesFiles(verb)) ExplorerHistory.DoneElsewhere();
                return new ExplorerAnswer { Ok = true };
            }
            // A toolbar button: the same command as in the menu, found by its language-free name.
            case "verb":
            {
                var open = await Open(() => ShellContextMenu.ForVerb(a.Folder, a.Paths, a.Text)).ConfigureAwait(false);
                var item = open.Menu.Items.FirstOrDefault(i => string.Equals(i.Verb, a.Text, StringComparison.OrdinalIgnoreCase));
                if (item == null || item.Disabled || item.Id == 0) return new ExplorerAnswer { Text = "noCommand" };
                await Run(open, item.Id, owner).ConfigureAwait(false);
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
            // Paths: names in the folder.
            case "entries": return new ExplorerAnswer { Ok = true, Names = await Task.Run(() => ExplorerFolderListing.Now(a.Folder, a.Paths.Select(name => new KeyValuePair<string, bool>(name, true)))).ConfigureAwait(false) };
            default: throw new ArgumentException("unknown file explorer action: " + a.Kind);
        }
    }

    private static OpenMenu? Find(int id) { lock (Menus) return Menus.Find(m => m.Id == id); }

    private static async Task<OpenMenu> Open(Func<ShellContextMenu> read)
    {
        var thread = new ShellStaThread("explorer-menu");
        ShellContextMenu menu;
        try { menu = await thread.Run(read, MenuLimitMs).ConfigureAwait(false); }
        catch { thread.Dispose(); throw; }
        var open = new OpenMenu { Thread = thread, Menu = menu };
        lock (Menus)
        {
            open.Id = ++_lastId;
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

    private static async Task Run(OpenMenu open, int id, nint owner)
    {
        lock (Menus) open.Running++;
        try { await open.Thread.Run(() => { open.Menu.Invoke(id, owner); return 0; }, Timeout.Infinite).ConfigureAwait(false); }
        finally { lock (Menus) open.Running--; }
    }
}
