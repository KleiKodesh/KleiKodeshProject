using System.Runtime.InteropServices;
using KitveiHakodesh.Core.LocalFiles.Explorer;

namespace KitveiHakodeshService.Tests;

/// <summary>Commands of the real Windows context menu found and run (--shell-menu-selftest), on files of its own.</summary>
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
        string hebrew = Path.Combine(dir, "\u05E1\u05E4\u05E8 & \u05E2\u05D5\u05D3.pdf");
        File.WriteAllText(hebrew, "x");
        using var sta = new ShellStaThread("shell-menu-check");
        T On<T>(Func<T> work) => sta.Run(work, 30_000).GetAwaiter().GetResult();
        try
        {
            ShellContextMenu For(string verb, string path) => On(() => ShellContextMenu.ForVerb(dir, path, verb));
            foreach (string verb in new[] { "copy", "cut", "properties" })
                foreach (var (name, path) in new[] { ("a file", hebrew), ("a folder", sub) })
                    using (var menu = For(verb, path)) Check(menu.Command != 0, name + ": " + verb);
            using (var none = For("no such", hebrew)) Check(none.Command == 0, "an unknown command is not found");

            // "Create shortcut" shows that a command really runs, on the very file.
            var link = For("link", hebrew);
            On(() => { link.Invoke(0); return 0; });
            for (int i = 0; i < 50 && Directory.GetFiles(dir, "*.lnk").Length == 0; i++) Thread.Sleep(100);
            Check(Directory.GetFiles(dir, "*.lnk").Length == 1, "create shortcut ran");

            // The clipboard belongs to whoever sits at the computer: only on the CI machine.
            if (Environment.GetEnvironmentVariable("GITHUB_ACTIONS") == "true")
            {
                var copy = For("copy", hebrew);
                Check(On(() => { copy.Invoke(0); return ClipboardFiles(); }).SequenceEqual(new[] { hebrew }), "copy puts the exact path on the clipboard");
            }
            else Console.WriteLine("  SKIP copy to the clipboard (CI only)");

            On(() => { link.Dispose(); return 0; });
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
}
