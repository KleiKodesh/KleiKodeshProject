using System.Runtime.InteropServices;
using KitveiHakodesh.Core.LocalFiles.Explorer;

namespace KitveiHakodeshService.Tests;

/// <summary>The real Windows context menu read and run (--shell-menu-selftest; --shell-menu-print PATH prints one), on files of its own.</summary>
internal static class ShellContextMenuCheck
{
    [DllImport("user32.dll")] private static extern int OpenClipboard(nint owner);
    [DllImport("user32.dll")] private static extern int CloseClipboard();
    [DllImport("user32.dll")] private static extern nint GetClipboardData(uint format);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] private static extern uint DragQueryFileW(nint drop, uint index, char[]? name, uint size);

    private static int _failures;
    private static void Check(bool ok, string name)
    {
        Console.WriteLine((ok ? "  PASS " : "  FAIL ") + name);
        if (!ok) _failures++;
    }

    public static int Run()
    {
        _failures = 0;
        string dir = Path.Combine(AppContext.BaseDirectory, "shell-menu-check");
        if (Directory.Exists(dir)) Directory.Delete(dir, true);
        string sub = Directory.CreateDirectory(Path.Combine(dir, "sub")).FullName;
        string hebrew = Path.Combine(dir, "\u05E1\u05E4\u05E8 & \u05E2\u05D5\u05D3.pdf"), second = Path.Combine(dir, "b.docx");
        File.WriteAllText(hebrew, "x"); File.WriteAllText(second, "x");
        using var sta = new ShellStaThread("shell-menu-check");
        T On<T>(Func<T> work) => sta.Run(work, 30_000).GetAwaiter().GetResult();
        try
        {
            Check(ShellContextMenu.CleanLabel("&Copy\tCtrl+C") == "Copy" && ShellContextMenu.CleanLabel("A && B") == "A & B", "label: keys removed, a real & kept");

            var file = On(() => ShellContextMenu.Open(dir, new[] { hebrew }, false));
            foreach (string verb in new[] { "copy", "cut", "delete", "rename", "properties" }) Check(file.Items.Any(i => i.Verb == verb), "file: " + verb);
            Check(file.Items.All(i => i.Separator || i.Label.Length > 0), "no blank labels");
            Check(file.Items.Any(i => i.HasSubmenu), "file: a submenu exists");
            Check(On(() => file.Items.Where(i => i.HasSubmenu).ToList().Any(i => file.OpenSubmenu(i.SubmenuKey).Count > 1)), "a submenu is filled when opened");

            var two = On(() => ShellContextMenu.Open(dir, new[] { hebrew, second }, false));
            Check(two.Items.Any(i => i.Verb == "copy"), "two files: copy");
            var folder = On(() => ShellContextMenu.Open(dir, new[] { sub }, false));
            Check(folder.Items.Any(i => i.Verb == "copy"), "folder: copy");
            var empty = On(() => ShellContextMenu.Open(dir, Array.Empty<string>(), false));
            Check(empty.Items.Any(i => i.HasSubmenu), "empty space: a submenu exists");

            // "Create shortcut" shows that a command really runs, on the very file.
            int link = file.Items.First(i => i.Verb == "link").Id;
            On(() => { file.Invoke(link, 0); return 0; });
            for (int i = 0; i < 50 && Directory.GetFiles(dir, "*.lnk").Length == 0; i++) Thread.Sleep(100);
            Check(Directory.GetFiles(dir, "*.lnk").Length == 1, "create shortcut ran");

            // The clipboard belongs to whoever sits at the computer: only on the CI machine.
            if (Environment.GetEnvironmentVariable("GITHUB_ACTIONS") == "true")
            {
                int copy = file.Items.First(i => i.Verb == "copy").Id;
                Check(On(() => { file.Invoke(copy, 0); return ClipboardFiles(); }).SequenceEqual(new[] { hebrew }), "copy puts the exact path on the clipboard");
            }
            else Console.WriteLine("  SKIP copy to the clipboard (CI only)");

            On(() => { file.Dispose(); two.Dispose(); folder.Dispose(); empty.Dispose(); return 0; });
            bool timedOut = false;
            try { sta.Run(() => { Thread.Sleep(5000); return 0; }, 300).GetAwaiter().GetResult(); } catch (TimeoutException) { timedOut = true; }
            Check(timedOut, "stuck work times out");
            Check(sta.Run(() => 1, 2000).GetAwaiter().GetResult() == 1, "work goes on after a timeout");
        }
        catch (Exception ex) { Check(false, ex.ToString()); }
        try { Directory.Delete(dir, true); } catch (IOException) { }
        Console.WriteLine(_failures == 0 ? "shell menu selftest: PASS" : $"shell menu selftest: {_failures} FAILED");
        return _failures;
    }

    private static List<string> ClipboardFiles()
    {
        var files = new List<string>();
        if (OpenClipboard(0) == 0) return files;
        try
        {
            nint drop = GetClipboardData(15);   // CF_HDROP
            uint count = drop == 0 ? 0 : DragQueryFileW(drop, 0xFFFFFFFF, null, 0);
            for (uint i = 0; i < count; i++)
            {
                var name = new char[DragQueryFileW(drop, i, null, 0) + 1];
                DragQueryFileW(drop, i, name, (uint)name.Length);
                files.Add(new string(name, 0, name.Length - 1));
            }
        }
        finally { CloseClipboard(); }
        return files;
    }

    /// <summary>Prints the menu of a file or folder, submenus included, and how long it took.</summary>
    public static int Print(string path)
    {
        Console.OutputEncoding = System.Text.Encoding.UTF8;
        using var sta = new ShellStaThread("shell-menu-print");
        var clock = System.Diagnostics.Stopwatch.StartNew();
        sta.Run(() =>
        {
            using var menu = ShellContextMenu.Open(Path.GetDirectoryName(path)!, new[] { path }, false);
            Console.WriteLine($"{path}: {menu.Items.Count} lines, {clock.ElapsedMilliseconds} ms");
            foreach (var item in menu.Items)
            {
                Console.WriteLine(item.Separator ? "  ---" : $"  {item.Label} [{item.Verb}]{(item.IconPng != null ? " icon" : "")}{(item.Disabled ? " disabled" : "")}");
                if (item.HasSubmenu) foreach (var inner in menu.OpenSubmenu(item.SubmenuKey)) Console.WriteLine(inner.Separator ? "      ---" : $"      {inner.Label} [{inner.Verb}]{(inner.IconPng != null ? " icon" : "")}");
            }
            return 0;
        }, 60_000).GetAwaiter().GetResult();
        return 0;
    }
}
