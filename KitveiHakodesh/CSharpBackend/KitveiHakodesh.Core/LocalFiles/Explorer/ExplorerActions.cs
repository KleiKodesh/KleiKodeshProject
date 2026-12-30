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
    /// <summary>menuOpen, menuSub, menuRun, verb, rename, newFolder, transfer, paste, delete, undo, redo, holdsOther, watch.</summary>
    public string Kind = "";
    public string Folder = "";
    /// <summary>The items chosen; none = the folder itself.</summary>
    public List<string> Paths = new();
    /// <summary>The verb, or the new name.</summary>
    public string Text = "";
    public int MenuId, Id;
    /// <summary>transfer: copy. menuOpen: with Shift. delete: for good.</summary>
    public bool Flag;
}

public sealed class ExplorerAnswer
{
    public bool Ok;
    public string? Text;
    public int MenuId;
    /// <summary>watch: the folder's version.</summary>
    public int Version;
    public List<ShellMenuItem> Items = new();
}

/// <summary>What the page does to files: the Windows menu and its commands, and Windows' own file operations. Each open menu has a thread of
/// its own, so a command that waits for the user holds up nothing else.</summary>
public static class ExplorerActions
{
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();

    private const int MenuLimitMs = 15_000, HoldsLimitMs = 5_000, MenusKept = 6;

    private sealed class OpenMenu { public int Id; public ShellStaThread Thread = null!; public ShellContextMenu Menu = null!; public int Running; }
    private static readonly List<OpenMenu> Menus = new();
    private static int _lastId;
    private static readonly ShellStaThread Files = new("explorer-files");

    public static async Task<ExplorerAnswer> Do(ExplorerAction a)
    {
        nint owner = GetForegroundWindow();
        switch (a.Kind)
        {
            case "menuOpen":
            {
                var open = await Open(a.Folder, a.Paths, a.Flag).ConfigureAwait(false);
                return new ExplorerAnswer { Ok = true, MenuId = open.Id, Items = open.Menu.Items };
            }
            case "menuSub":
            {
                var open = Find(a.MenuId);
                return open == null ? new ExplorerAnswer() : new ExplorerAnswer { Ok = true, Items = await open.Thread.Run(() => open.Menu.OpenSubmenu(a.Id), MenuLimitMs).ConfigureAwait(false) };
            }
            case "menuRun":
            {
                var open = Find(a.MenuId);
                if (open == null) return new ExplorerAnswer();
                await Run(open, a.Id, owner).ConfigureAwait(false);
                return new ExplorerAnswer { Ok = true };
            }
            // A toolbar button: the same command as in the menu, found by its language-free name.
            case "verb":
            {
                var open = await Open(a.Folder, a.Paths, false).ConfigureAwait(false);
                var item = open.Menu.Items.FirstOrDefault(i => string.Equals(i.Verb, a.Text, StringComparison.OrdinalIgnoreCase));
                if (item == null || item.Disabled || item.Id == 0) return new ExplorerAnswer { Text = "noCommand" };
                await Run(open, item.Id, owner).ConfigureAwait(false);
                return new ExplorerAnswer { Ok = true };
            }
            case "rename": return new ExplorerAnswer { Ok = await Files.Run(() => ExplorerFileOperations.Rename(a.Paths[0], a.Text, owner), Timeout.Infinite).ConfigureAwait(false) };
            case "newFolder":
            {
                string? made = await Files.Run(() => ExplorerFileOperations.NewFolder(a.Folder, a.Text, owner), Timeout.Infinite).ConfigureAwait(false);
                return new ExplorerAnswer { Ok = made != null, Text = made };
            }
            case "transfer": return new ExplorerAnswer { Ok = await Files.Run(() => ExplorerFileOperations.Transfer(a.Paths, a.Folder, a.Flag, owner), Timeout.Infinite).ConfigureAwait(false) };
            case "delete": return new ExplorerAnswer { Ok = await Files.Run(() => ExplorerFileOperations.Delete(a.Paths, a.Flag, owner), Timeout.Infinite).ConfigureAwait(false) };
            case "paste": return await Files.Run(() => { bool ok = ExplorerFileOperations.Paste(a.Folder, owner, out bool none); return new ExplorerAnswer { Ok = ok, Text = none ? "nothing" : null }; }, Timeout.Infinite).ConfigureAwait(false);
            case "undo" or "redo":
            {
                string left = await Files.Run(() => ExplorerHistory.Back(a.Kind == "redo", owner), Timeout.Infinite).ConfigureAwait(false);
                return new ExplorerAnswer { Ok = left.Length == 0, Text = left };
            }
            case "holdsOther": return new ExplorerAnswer { Ok = true, Text = await Task.Run(() => ExplorerFileOperations.HoldsOtherFiles(a.Paths, HoldsLimitMs)).ConfigureAwait(false) };
            case "watch": return new ExplorerAnswer { Ok = true, Version = await ExplorerFolderWatch.Next(a.Folder, a.Id).ConfigureAwait(false) };
            default: throw new ArgumentException("unknown file explorer action: " + a.Kind);
        }
    }

    private static OpenMenu? Find(int id) { lock (Menus) return Menus.Find(m => m.Id == id); }

    private static async Task<OpenMenu> Open(string folder, List<string> paths, bool extended)
    {
        var thread = new ShellStaThread("explorer-menu");
        ShellContextMenu menu;
        try { menu = await thread.Run(() => ShellContextMenu.Open(folder, paths, extended), MenuLimitMs).ConfigureAwait(false); }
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
                _ = old.Thread.Run(() => { old.Menu.Dispose(); return 0; }, Timeout.Infinite);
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
